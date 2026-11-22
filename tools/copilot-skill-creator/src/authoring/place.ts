import { randomBytes } from "node:crypto";
import { mkdir, readdir, rename, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { copyTreeSafe, hashTree, removeDirRobust, type WalkLimits } from "../utils/fs-safe.ts";

export interface PlacedTree {
  dir: string;
  treeSha256: string;
  files: number;
  bytes: number;
}

export interface PlaceOptions extends WalkLimits {
  /** Stands in for `fs.rename`, so a test can make a move fail at a chosen step. */
  rename?: (from: string, to: string) => Promise<void>;
}

/** Windows reports these while an indexer or scanner briefly holds a handle on a new folder. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);

/** Renames, retrying briefly while Windows reports a transient lock on a new folder. */
export async function renameWithRetry(
  from: string,
  to: string,
  move: NonNullable<PlaceOptions["rename"]>,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await move(from, to);
      return;
    } catch (error) {
      if (attempt >= 6 || !TRANSIENT.has(errorCode(error) ?? "")) throw error;
      await sleep(40 * attempt);
    }
  }
}

function tempSibling(target: string, tag: string): string {
  return path.join(
    path.dirname(target),
    `.${path.basename(target)}.${tag}-${randomBytes(4).toString("hex")}`,
  );
}

/** The path must be free: absent, or an empty folder that the caller is welcome to replace. */
export async function assertFree(target: string): Promise<"absent" | "empty-folder"> {
  const info = await stat(target).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (info === null) return "absent";
  if (!info.isDirectory()) {
    throw new SkillforgeError("ARTIFACT_EXISTS", `${target} already exists and is not a folder.`);
  }
  if ((await readdir(target)).length > 0) {
    throw new SkillforgeError(
      "ARTIFACT_EXISTS",
      `${target} already exists and is not empty. Nothing was changed.`,
    );
  }
  return "empty-folder";
}

/**
 * Copies `source` to `destination` so that the destination either appears complete and verified
 * or does not appear at all. The copy is made beside the destination, compared by content hash
 * with the source, and only then renamed into place.
 */
export async function placeTree(
  source: string,
  destination: string,
  options: PlaceOptions = {},
): Promise<PlacedTree> {
  const { rename: move = rename, ...limits } = options;
  const target = path.resolve(destination);
  await assertFree(target);
  const expected = await hashTree(source, limits);
  const temporary = tempSibling(target, "skillforge-new");
  try {
    await mkdir(path.dirname(target), { recursive: true });
    await copyTreeSafe(source, temporary, limits);
    const copy = await hashTree(temporary, limits);
    if (copy.sha256 !== expected.sha256) {
      throw new SkillforgeError("INTERNAL", `The copy for ${target} does not match its source.`);
    }
    if ((await assertFree(target)) === "empty-folder") await rmdir(target);
    await renameWithRetry(temporary, target, move);
    return {
      dir: target,
      treeSha256: copy.sha256,
      files: copy.files.length,
      bytes: copy.files.reduce((sum, file) => sum + file.bytes, 0),
    };
  } catch (error) {
    if (error instanceof SkillforgeError) throw error;
    throw new SkillforgeError("ENVIRONMENT", `Could not create ${target}: ${errorMessage(error)}`, {
      cause: error,
    });
  } finally {
    await removeDirRobust(temporary).catch(() => undefined);
  }
}

/**
 * Replaces the folder at `target` with a verified copy of `source`. The old folder is renamed
 * aside first and put back if anything fails, so the target is never left half-replaced. Returns
 * the new tree's hash; the caller compares it with what it meant to write.
 */
export async function replaceTree(
  source: string,
  target: string,
  options: PlaceOptions = {},
): Promise<PlacedTree> {
  const { rename: move = rename, ...limits } = options;
  const destination = path.resolve(target);
  const expected = await hashTree(source, limits);
  const incoming = tempSibling(destination, "skillforge-new");
  const outgoing = tempSibling(destination, "skillforge-old");
  let movedAside = false;
  try {
    await copyTreeSafe(source, incoming, limits);
    const copy = await hashTree(incoming, limits);
    if (copy.sha256 !== expected.sha256) {
      throw new SkillforgeError(
        "INTERNAL",
        `The copy for ${destination} does not match its source.`,
      );
    }
    await renameWithRetry(destination, outgoing, move);
    movedAside = true;
    await renameWithRetry(incoming, destination, move);
    movedAside = false;
    await removeDirRobust(outgoing).catch(() => undefined);
    return {
      dir: destination,
      treeSha256: copy.sha256,
      files: copy.files.length,
      bytes: copy.files.reduce((sum, file) => sum + file.bytes, 0),
    };
  } catch (error) {
    if (movedAside) {
      await renameWithRetry(outgoing, destination, move).catch((restoreError: unknown) => {
        throw new SkillforgeError(
          "ENVIRONMENT",
          `Could not replace ${destination}, and could not put the original back: ${errorMessage(restoreError)}. The original is at ${outgoing}.`,
          { cause: error },
        );
      });
    }
    if (error instanceof SkillforgeError) throw error;
    throw new SkillforgeError(
      "ENVIRONMENT",
      `Could not replace ${destination}: ${errorMessage(error)}. The original was left as it was.`,
      { cause: error },
    );
  } finally {
    await removeDirRobust(incoming).catch(() => undefined);
  }
}
