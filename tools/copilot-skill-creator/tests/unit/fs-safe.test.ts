import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  copyTreeSafe,
  hashTree,
  readTextLimited,
  removeDirRobust,
  removeDirSync,
  stableStringify,
  walkTree,
  writeDerivedFile,
  writeFileImmutable,
  writeJsonImmutable,
} from "../../src/utils/fs-safe.ts";
import { sha256Hex, treeDigest } from "../../src/utils/hash.ts";
import { samePath } from "../../src/utils/paths.ts";
import { TempDirs, tryLinkDir, tryLinkFile, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

describe("hashing", () => {
  it("matches the known SHA-256 of a string", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("treeDigest does not depend on file order", () => {
    const a = { relativePath: "a.txt", sha256: sha256Hex("1"), bytes: 1 };
    const b = { relativePath: "b/c.txt", sha256: sha256Hex("2"), bytes: 1 };
    expect(treeDigest([a, b])).toBe(treeDigest([b, a]));
  });

  it("treeDigest changes when a path or a content hash changes", () => {
    const base = { relativePath: "a.txt", sha256: sha256Hex("1"), bytes: 1 };
    expect(treeDigest([base])).not.toBe(treeDigest([{ ...base, relativePath: "b.txt" }]));
    expect(treeDigest([base])).not.toBe(treeDigest([{ ...base, sha256: sha256Hex("2") }]));
  });
});

describe("walkTree", () => {
  it("lists files sorted with forward-slash relative paths", async () => {
    const root = await temp.make("walk");
    await writeTree(root, { "b.txt": "b", "a/z.txt": "z", "a/y.txt": "yy", "empty/.keep": "" });
    const walked = await walkTree(root);
    expect(walked.files.map((f) => f.relativePath)).toEqual([
      "a/y.txt",
      "a/z.txt",
      "b.txt",
      "empty/.keep",
    ]);
    expect(walked.files.find((f) => f.relativePath === "a/y.txt")?.bytes).toBe(2);
    expect(walked.directories).toEqual(["a", "empty"]);
  });

  it("prunes excluded entries without inspecting them", async () => {
    const root = await temp.make("walk");
    await writeTree(root, { "keep/a.txt": "a", "skip/b.txt": "b", "skip/deeper/c.txt": "c" });
    const linked = await tryLinkDir(path.join(root, "keep"), path.join(root, "skip", "link"));
    const walked = await walkTree(root, { exclude: (p) => p === "skip" });
    expect(walked.files.map((f) => f.relativePath)).toEqual(["keep/a.txt"]);
    expect(walked.directories).toEqual(["keep"]);
    // The link sits inside the pruned folder, so it is not refused; outside it, it still is.
    if (linked) await expect(walkTree(root)).rejects.toMatchObject({ code: "LINK_REFUSED" });
  });

  it("throws NOT_FOUND for a missing root", async () => {
    const root = await temp.make("walk");
    await expect(walkTree(path.join(root, "missing"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses a directory junction inside the tree", async () => {
    const root = await temp.make("walk");
    const outside = await temp.make("outside");
    await writeTree(outside, { "secret.txt": "nope" });
    await writeTree(root, { "ok.txt": "ok" });
    expect(await tryLinkDir(outside, path.join(root, "linked"))).toBe(true);
    await expect(walkTree(root)).rejects.toMatchObject({ code: "LINK_REFUSED" });
  });

  it("refuses a file symlink inside the tree when symlinks can be created", async () => {
    const root = await temp.make("walk");
    const outside = await temp.make("outside");
    await writeTree(outside, { "secret.txt": "nope" });
    const created = await tryLinkFile(
      path.join(outside, "secret.txt"),
      path.join(root, "secret-link.txt"),
    );
    if (!created) return; // Windows without developer mode cannot create file symlinks.
    await expect(walkTree(root)).rejects.toMatchObject({ code: "LINK_REFUSED" });
  });

  it("accepts a link given as the root and walks its real target", async () => {
    const real = await temp.make("real");
    await writeTree(real, { "a.txt": "a" });
    const holder = await temp.make("holder");
    const link = path.join(holder, "root-link");
    expect(await tryLinkDir(real, link)).toBe(true);
    const walked = await walkTree(link);
    expect(walked.files.map((f) => f.relativePath)).toEqual(["a.txt"]);
    expect(samePath(walked.root, real)).toBe(true);
  });

  it("enforces file-count and byte limits", async () => {
    const root = await temp.make("walk");
    await writeTree(root, { "1.txt": "x", "2.txt": "x", "3.txt": "x" });
    await expect(walkTree(root, { maxFiles: 2 })).rejects.toMatchObject({
      code: "OUTPUT_TOO_LARGE",
    });
    await expect(walkTree(root, { maxTotalBytes: 2 })).rejects.toMatchObject({
      code: "OUTPUT_TOO_LARGE",
    });
  });
});

describe("hashTree", () => {
  it("is identical for identical content regardless of creation order and timestamps", async () => {
    const one = await temp.make("h1");
    const two = await temp.make("h2");
    await writeTree(one, { "a.txt": "A", "dir/b.txt": "B" });
    await writeTree(two, { "dir/b.txt": "B", "a.txt": "A" });
    await utimes(path.join(two, "a.txt"), new Date(2001, 1, 1), new Date(2001, 1, 1));
    expect((await hashTree(one)).sha256).toBe((await hashTree(two)).sha256);
  });

  it("changes when content changes, a file is renamed, or a file is added", async () => {
    const root = await temp.make("h");
    await writeTree(root, { "a.txt": "A" });
    const before = (await hashTree(root)).sha256;
    await writeFile(path.join(root, "a.txt"), "A2");
    const edited = (await hashTree(root)).sha256;
    expect(edited).not.toBe(before);
    await writeFile(path.join(root, "a.txt"), "A");
    expect((await hashTree(root)).sha256).toBe(before);
    await writeFile(path.join(root, "extra.txt"), "");
    expect((await hashTree(root)).sha256).not.toBe(before);
  });

  it("hashes a single file, keyed by its name", async () => {
    const root = await temp.make("h");
    await writeTree(root, { "inventory.csv": "sku\n1\n" });
    const result = await hashTree(path.join(root, "inventory.csv"));
    expect(result.files).toEqual([
      { relativePath: "inventory.csv", sha256: sha256Hex("sku\n1\n"), bytes: 6 },
    ]);
  });

  it("throws NOT_FOUND for a missing target", async () => {
    const root = await temp.make("h");
    await expect(hashTree(path.join(root, "nope"))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("copyTreeSafe", () => {
  it("copies a tree and reports verified digests", async () => {
    const src = await temp.make("src");
    const dest = path.join(await temp.make("dest"), "out");
    await writeTree(src, { "a.txt": "A", "sub/b.txt": "B" });
    const digests = await copyTreeSafe(src, dest);
    expect(digests.map((d) => d.relativePath)).toEqual(["a.txt", "sub/b.txt"]);
    expect(await readFile(path.join(dest, "sub", "b.txt"), "utf8")).toBe("B");
    expect((await hashTree(dest)).sha256).toBe((await hashTree(src)).sha256);
  });

  it("copies a single file into the destination directory", async () => {
    const src = await temp.make("src");
    const dest = path.join(await temp.make("dest"), "ws");
    await writeTree(src, { "inventory.csv": "x" });
    const digests = await copyTreeSafe(path.join(src, "inventory.csv"), dest);
    expect(digests).toHaveLength(1);
    expect(await readFile(path.join(dest, "inventory.csv"), "utf8")).toBe("x");
  });

  it("refuses to copy into a destination that already has content", async () => {
    const src = await temp.make("src");
    const dest = await temp.make("dest");
    await writeTree(src, { "a.txt": "A" });
    await writeTree(dest, { "existing.txt": "keep" });
    await expect(copyTreeSafe(src, dest)).rejects.toMatchObject({ code: "ARTIFACT_EXISTS" });
    expect(await readFile(path.join(dest, "existing.txt"), "utf8")).toBe("keep");
  });

  it("refuses a source tree that contains a link and leaves no linked content behind", async () => {
    const src = await temp.make("src");
    const outside = await temp.make("outside");
    await writeTree(outside, { "secret.txt": "nope" });
    await writeTree(src, { "a.txt": "A" });
    expect(await tryLinkDir(outside, path.join(src, "linked"))).toBe(true);
    const dest = path.join(await temp.make("dest"), "out");
    await expect(copyTreeSafe(src, dest)).rejects.toMatchObject({ code: "LINK_REFUSED" });
    await expect(stat(path.join(dest, "linked", "secret.txt"))).rejects.toThrow();
  });
});

describe("immutable and derived writes", () => {
  it("never overwrites an artifact", async () => {
    const root = await temp.make("w");
    const file = path.join(root, "deep", "run.json");
    await writeFileImmutable(file, "first");
    await expect(writeFileImmutable(file, "second")).rejects.toMatchObject({
      code: "ARTIFACT_EXISTS",
    });
    expect(await readFile(file, "utf8")).toBe("first");
  });

  it("writes pretty JSON with a trailing newline", async () => {
    const root = await temp.make("w");
    const file = path.join(root, "x.json");
    await writeJsonImmutable(file, { a: 1 });
    expect(await readFile(file, "utf8")).toBe('{\n  "a": 1\n}\n');
  });

  it("lets derived files be regenerated, whole, leaving nothing else behind", async () => {
    const root = await temp.make("w");
    const file = path.join(root, "benchmark.md");
    await writeDerivedFile(file, "one");
    await writeDerivedFile(file, "two");
    expect(await readFile(file, "utf8")).toBe("two");
    expect(await readdir(root)).toEqual(["benchmark.md"]);
  });

  it("refuses to write a derived file through a link, and leaves the target alone", async ({
    skip,
  }) => {
    const root = await temp.make("w");
    const elsewhere = await temp.make("elsewhere");
    const victim = path.join(elsewhere, "keep.txt");
    await writeFile(victim, "precious");
    const link = path.join(root, "review.html");
    if (!(await tryLinkFile(victim, link))) skip("file symlinks need privilege on this machine");
    await expect(writeDerivedFile(link, "overwritten")).rejects.toMatchObject({
      code: "LINK_REFUSED",
    });
    expect(await readFile(victim, "utf8")).toBe("precious");
    expect(await readdir(root)).toEqual(["review.html"]);
  });

  it("refuses to replace a link to a folder or a real folder", async () => {
    const root = await temp.make("w");
    const elsewhere = await temp.make("elsewhere");
    const linked = path.join(root, "linked.md");
    expect(await tryLinkDir(elsewhere, linked)).toBe(true);
    await expect(writeDerivedFile(linked, "x")).rejects.toMatchObject({ code: "LINK_REFUSED" });
    await mkdir(path.join(root, "folder.md"));
    await expect(writeDerivedFile(path.join(root, "folder.md"), "x")).rejects.toMatchObject({
      code: "LINK_REFUSED",
    });
    expect(await readdir(elsewhere)).toEqual([]);
  });
});

describe("readTextLimited", () => {
  it("reports truncation without reading the whole file", async () => {
    const root = await temp.make("r");
    const file = path.join(root, "big.txt");
    await writeFile(file, "x".repeat(100));
    const limited = await readTextLimited(file, 10);
    expect(limited).toEqual({ text: "x".repeat(10), bytes: 100, truncated: true });
    const whole = await readTextLimited(file, 1000);
    expect(whole.truncated).toBe(false);
    expect(whole.text).toHaveLength(100);
  });

  it("handles an empty file", async () => {
    const root = await temp.make("r");
    const file = path.join(root, "empty.txt");
    await writeFile(file, "");
    expect(await readTextLimited(file, 10)).toEqual({ text: "", bytes: 0, truncated: false });
  });
});

describe("stableStringify", () => {
  it("is independent of key order at every depth", () => {
    expect(stableStringify({ b: 1, a: { d: 1, c: [{ z: 1, y: 2 }] } })).toBe(
      stableStringify({ a: { c: [{ y: 2, z: 1 }], d: 1 }, b: 1 }),
    );
  });
});

describe("removeDirRobust", () => {
  it("removes a populated tree and tolerates a missing one", async () => {
    const root = await temp.make("rm");
    const dir = path.join(root, "x");
    await mkdir(path.join(dir, "deep"), { recursive: true });
    await writeFile(path.join(dir, "deep", "f.txt"), "f");
    await removeDirRobust(dir);
    await expect(stat(dir)).rejects.toThrow();
    await expect(removeDirRobust(dir)).resolves.toBeUndefined();
  });
});

describe("removeDirSync", () => {
  it("waits for a process that is just leaving the folder it was working in", async () => {
    const dir = path.join(await temp.make("rm-sync"), "held");
    await mkdir(dir);
    await writeFile(path.join(dir, "f.txt"), "f");
    // Windows will not remove a folder that a running process has as its working directory. The
    // child leaves about 100 ms after it says it is ready, and then prints when it left.
    const child = spawn(
      process.execPath,
      [
        "-e",
        "process.stdout.write('ready\\n'); setTimeout(() => process.stdout.write(String(Date.now())), 100)",
      ],
      { cwd: dir, stdio: ["ignore", "pipe", "ignore"] },
    );
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    const closed = once(child, "close");
    await once(child.stdout, "data");

    const started = Date.now();
    try {
      removeDirSync(dir);
    } finally {
      await closed;
    }

    // The removal began while the child was still in the folder, so a first refusal had to be outlasted.
    expect(started).toBeLessThan(Number(out.split("\n")[1]));
    await expect(stat(dir)).rejects.toThrow();
  });
});
