import { constants } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  MAX_OUTPUT_FILE_BYTES,
  MAX_OUTPUT_FILES,
  MAX_OUTPUT_TOTAL_BYTES,
} from "../runtime/isolation/workspace.ts";
import { isToolSidePath } from "../skills/validator.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { copyTreeSafe, walkTree } from "../utils/fs-safe.ts";

const MIB = 1024 * 1024;
/** The model's workspace holds the skill and what the model writes; leave it room to write. */
export const MAX_SEED_FILES = MAX_OUTPUT_FILES - 100;
export const MAX_SEED_BYTES = MAX_OUTPUT_TOTAL_BYTES - 10 * MIB;

export interface SourceSize {
  /** What the model is given: the skill without its tool-side files. */
  files: number;
  bytes: number;
  /** Tool-side files, such as evals/, that are kept from the model and carried over. */
  carried: number;
}

/**
 * Refuses a skill that would not fit in a model's workspace, before a session is paid for: the
 * workspace refuses to hand back more than it can check, and the model needs room to write.
 */
export async function measureSource(source: { dir: string; name: string }): Promise<SourceSize> {
  const seen = await walkTree(source.dir, {
    exclude: isToolSidePath,
    maxFiles: MAX_SEED_FILES,
    maxTotalBytes: MAX_SEED_BYTES,
  }).catch((error: unknown) => {
    if (error instanceof SkillforgeError && error.code === "OUTPUT_TOO_LARGE") {
      throw new SkillforgeError(
        "POLICY_REFUSED",
        `"${source.name}" has more than ${MAX_SEED_FILES} files or ${MAX_SEED_BYTES / MIB} MiB outside evals/, more than a model session can work with. Nothing was started.`,
      );
    }
    throw error;
  });
  const large = seen.files.find((file) => file.bytes > MAX_OUTPUT_FILE_BYTES);
  if (large) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `${large.relativePath} in "${source.name}" is ${large.bytes} bytes; a model session takes files of at most ${MAX_OUTPUT_FILE_BYTES / MIB} MiB. Nothing was started.`,
    );
  }
  const carried = await walkTree(source.dir, { exclude: (relative) => !isToolSidePath(relative) });
  return {
    files: seen.files.length,
    bytes: seen.files.reduce((sum, file) => sum + file.bytes, 0),
    carried: carried.files.length,
  };
}

/**
 * The model's skill with the tool-side files of the source put back, at `dest`. The model never
 * had them, so they are the source's own bytes. Returns the carried files' relative paths.
 */
export async function composeCandidate(
  skillDir: string,
  sourceCopy: string,
  dest: string,
): Promise<string[]> {
  await copyTreeSafe(skillDir, dest);
  const carried = await walkTree(sourceCopy, { exclude: (relative) => !isToolSidePath(relative) });
  for (const dir of carried.directories) {
    await mkdir(path.join(dest, ...dir.split("/")), { recursive: true });
  }
  for (const file of carried.files) {
    const target = path.join(dest, ...file.relativePath.split("/"));
    await copyFile(file.absolutePath, target, constants.COPYFILE_EXCL);
  }
  return carried.files.map((file) => file.relativePath);
}
