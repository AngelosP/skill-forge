import { mkdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertFree,
  type PlaceOptions,
  placeTree,
  replaceTree,
} from "../../src/authoring/place.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { listDir } from "../support/project.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

type Move = NonNullable<PlaceOptions["rename"]>;

interface MoveCall {
  from: string;
  to: string;
  failed: boolean;
}

/** A rename that fails with `code` whenever `when` matches (up to `times`), and otherwise renames. */
function flaky(
  when: (from: string, to: string) => boolean,
  code: string,
  times = Number.POSITIVE_INFINITY,
): { move: Move; calls: MoveCall[] } {
  const calls: MoveCall[] = [];
  let failures = 0;
  const move: Move = async (from, to) => {
    const failed = when(from, to) && failures < times;
    calls.push({ from, to, failed });
    if (failed) {
      failures += 1;
      throw Object.assign(new Error(`simulated ${code}`), { code });
    }
    await rename(from, to);
  };
  return { move, calls };
}

// The helpers name their siblings `.<folder>.skillforge-new-<hex>` and `.<folder>.skillforge-old-<hex>`.
const isNewCopy = (from: string): boolean => path.basename(from).includes(".skillforge-new-");
const isOldCopy = (name: string): boolean => path.basename(name).includes(".skillforge-old-");

async function failureOf(promise: Promise<unknown>): Promise<SkillforgeError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("expected the call to fail");
}

async function treeIn(files: Record<string, string>, label: string): Promise<string> {
  const dir = await temp.make(label);
  await writeTree(dir, files);
  return dir;
}

const SKILL = {
  "SKILL.md":
    "---\nname: demo\ndescription: A demo skill used for placement tests.\n---\n\n# Demo\n",
  "references/guide.md": "guide\n",
  "evals/evals.json": "{}\n",
};

describe("assertFree", () => {
  it("accepts a path that does not exist and a folder with nothing in it", async () => {
    const root = await temp.make("free");
    const empty = path.join(root, "empty");
    await mkdir(empty);

    expect(await assertFree(path.join(root, "absent"))).toBe("absent");
    expect(await assertFree(empty)).toBe("empty-folder");
  });

  it("refuses a folder that has anything in it, and a plain file", async () => {
    const root = await temp.make("busy");
    await writeTree(root, { "full/keep.txt": "x", "file.txt": "y" });

    const folder = await failureOf(assertFree(path.join(root, "full")));
    const file = await failureOf(assertFree(path.join(root, "file.txt")));

    expect(folder.code).toBe("ARTIFACT_EXISTS");
    expect(folder.message).toContain("not empty");
    expect(file.code).toBe("ARTIFACT_EXISTS");
    expect(file.message).toContain("not a folder");
  });
});

describe("placeTree", () => {
  it("creates the destination and its parents with exactly the source's content", async () => {
    const source = await treeIn(SKILL, "place-src");
    const sourceHash = (await hashTree(source)).sha256;
    const root = await temp.make("place-dest");
    const destination = path.join(root, "out", "nested", "demo");

    const placed = await placeTree(source, destination);

    expect(placed.dir).toBe(path.resolve(destination));
    expect(placed.files).toBe(3);
    expect(placed.bytes).toBe(
      Object.values(SKILL).reduce((sum, text) => sum + Buffer.byteLength(text), 0),
    );
    expect(placed.treeSha256).toBe(sourceHash);
    expect((await hashTree(destination)).sha256).toBe(sourceHash);
    expect(await readFile(path.join(destination, "evals", "evals.json"), "utf8")).toBe("{}\n");
    expect(await listDir(path.dirname(destination))).toEqual(["demo"]);
    expect((await hashTree(source)).sha256).toBe(sourceHash);
  });

  it("takes over an empty folder the user already made", async () => {
    const source = await treeIn(SKILL, "place-src");
    const root = await temp.make("place-empty");
    const destination = path.join(root, "demo");
    await mkdir(destination);

    const placed = await placeTree(source, destination);

    expect((await hashTree(destination)).sha256).toBe(placed.treeSha256);
    expect(await listDir(root)).toEqual(["demo"]);
  });

  it("refuses a destination that already has content, and leaves it exactly as it was", async () => {
    const source = await treeIn(SKILL, "place-src");
    const root = await temp.make("place-busy");
    const destination = path.join(root, "demo");
    await writeTree(destination, { "mine.md": "keep me" });
    const before = (await hashTree(destination)).sha256;

    const error = await failureOf(placeTree(source, destination));

    expect(error.code).toBe("ARTIFACT_EXISTS");
    expect((await hashTree(destination)).sha256).toBe(before);
    expect(await listDir(root)).toEqual(["demo"]);
  });

  it("places nothing when the source holds a link", async ({ skip }) => {
    const source = await treeIn(SKILL, "place-link-src");
    const elsewhere = await treeIn({ "secret.txt": "outside" }, "place-link-out");
    if (!(await tryLinkDir(elsewhere, path.join(source, "shortcut")))) {
      skip("cannot create a directory link here");
    }
    const root = await temp.make("place-link-dest");

    const error = await failureOf(placeTree(source, path.join(root, "demo")));

    expect(error.code).toBe("LINK_REFUSED");
    expect(await listDir(root)).toEqual([]);
  });

  it("applies the caller's limits and places nothing when the source is over them", async () => {
    const source = await treeIn(SKILL, "place-big-src");
    const root = await temp.make("place-big-dest");

    const error = await failureOf(placeTree(source, path.join(root, "demo"), { maxFiles: 2 }));

    expect(error.code).toBe("OUTPUT_TOO_LARGE");
    expect(await listDir(root)).toEqual([]);
  });

  it("removes its temporary copy and says so when the final move fails for good", async () => {
    const source = await treeIn(SKILL, "place-fail-src");
    const root = await temp.make("place-fail-dest");
    const { move, calls } = flaky(() => true, "ENOSPC");

    const error = await failureOf(placeTree(source, path.join(root, "demo"), { rename: move }));

    expect(error.code).toBe("ENVIRONMENT");
    expect(error.message).toContain("Could not create");
    expect(calls).toHaveLength(1);
    expect(await listDir(root)).toEqual([]);
  });

  it("retries a move that Windows refuses for a moment", async () => {
    const source = await treeIn(SKILL, "place-retry-src");
    const root = await temp.make("place-retry-dest");
    const destination = path.join(root, "demo");
    const { move, calls } = flaky(() => true, "EPERM", 2);

    const placed = await placeTree(source, destination, { rename: move });

    expect(calls.map((call) => call.failed)).toEqual([true, true, false]);
    expect((await hashTree(destination)).sha256).toBe(placed.treeSha256);
    expect(await listDir(root)).toEqual(["demo"]);
  });

  it("gives up after six attempts at a move that never succeeds", async () => {
    const source = await treeIn(SKILL, "place-giveup-src");
    const root = await temp.make("place-giveup-dest");
    const { move, calls } = flaky(() => true, "EBUSY");

    const error = await failureOf(placeTree(source, path.join(root, "demo"), { rename: move }));

    expect(error.code).toBe("ENVIRONMENT");
    expect(calls).toHaveLength(6);
    expect(await listDir(root)).toEqual([]);
  });
});

describe("replaceTree", () => {
  const OLD = {
    "SKILL.md": "old body\n",
    "old-only.md": "old\n",
    "evals/evals.json": '{"old":true}\n',
  };
  const NEW = { "SKILL.md": "new body\n", "new-only.md": "new\n" };

  async function setup(): Promise<{
    root: string;
    target: string;
    source: string;
    before: string;
  }> {
    const root = await temp.make("replace");
    const target = path.join(root, "demo");
    await writeTree(target, OLD);
    const source = await treeIn(NEW, "replace-src");
    return { root, target, source, before: (await hashTree(target)).sha256 };
  }

  it("swaps in the new content, drops everything the old folder had, and leaves no temporaries", async () => {
    const { root, target, source } = await setup();

    const placed = await replaceTree(source, target);

    expect(placed.treeSha256).toBe((await hashTree(source)).sha256);
    expect((await hashTree(target)).sha256).toBe(placed.treeSha256);
    expect(await listDir(target)).toEqual(["SKILL.md", "new-only.md"]);
    expect(await listDir(root)).toEqual(["demo"]);
  });

  it("puts the original back, byte for byte, when the new folder cannot be moved in", async () => {
    const { root, target, source, before } = await setup();
    const { move, calls } = flaky(isNewCopy, "ENOSPC");

    const error = await failureOf(replaceTree(source, target, { rename: move }));

    expect(error.code).toBe("ENVIRONMENT");
    expect(error.message).toContain("The original was left as it was");
    expect(calls.map((call) => call.failed)).toEqual([false, true, false]);
    expect(calls[2]?.to).toBe(path.resolve(target));
    expect((await hashTree(target)).sha256).toBe(before);
    expect(await listDir(root)).toEqual(["demo"]);
  });

  it("keeps the original reachable, and says where, when it cannot be put back either", async () => {
    const { root, target, source, before } = await setup();
    const { move } = flaky((from) => isNewCopy(from) || isOldCopy(from), "ENOSPC");

    const error = await failureOf(replaceTree(source, target, { rename: move }));

    expect(error.code).toBe("ENVIRONMENT");
    expect(error.message).toContain("could not put the original back");
    const names = await listDir(root);
    expect(names).toHaveLength(1);
    const aside = path.join(root, names[0] ?? "");
    expect(isOldCopy(aside)).toBe(true);
    expect(error.message).toContain(aside);
    expect((await hashTree(aside)).sha256).toBe(before);
  });

  it("does not touch the target when it cannot be moved aside", async () => {
    const { root, target, source, before } = await setup();
    const { move, calls } = flaky((_from, to) => isOldCopy(to), "ENOSPC");

    const error = await failureOf(replaceTree(source, target, { rename: move }));

    expect(error.code).toBe("ENVIRONMENT");
    expect(error.message).toContain("The original was left as it was");
    expect(calls).toHaveLength(1);
    expect((await hashTree(target)).sha256).toBe(before);
    expect(await listDir(root)).toEqual(["demo"]);
  });

  it("completes after a brief refusal of the final move", async () => {
    const { root, target, source } = await setup();
    const { move, calls } = flaky(isNewCopy, "EPERM", 2);

    const placed = await replaceTree(source, target, { rename: move });

    expect(calls.map((call) => call.failed)).toEqual([false, true, true, false]);
    expect((await hashTree(target)).sha256).toBe(placed.treeSha256);
    expect(await listDir(root)).toEqual(["demo"]);
  });

  it("refuses a source that holds a link before it touches the target", async ({ skip }) => {
    const { root, target, before } = await setup();
    const source = await treeIn(NEW, "replace-link-src");
    const elsewhere = await treeIn({ "secret.txt": "outside" }, "replace-link-out");
    if (!(await tryLinkDir(elsewhere, path.join(source, "shortcut")))) {
      skip("cannot create a directory link here");
    }

    const error = await failureOf(replaceTree(source, target));

    expect(error.code).toBe("LINK_REFUSED");
    expect((await hashTree(target)).sha256).toBe(before);
    expect(await listDir(root)).toEqual(["demo"]);
  });
});
