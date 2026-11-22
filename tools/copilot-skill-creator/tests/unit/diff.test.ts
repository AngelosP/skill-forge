import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  diffLines,
  diffPatchLines,
  diffStatLines,
  diffSummary,
  diffTrees,
  hunkHeader,
  hunks,
  type LineOp,
  splitText,
} from "../../src/skills/diff.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

function kinds(ops: readonly LineOp[]): string {
  return ops
    .map((op) => `${op.kind === "same" ? " " : op.kind === "del" ? "-" : "+"}${op.text}`)
    .join("|");
}

function numbered(count: number, prefix = "l"): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
}

describe("splitText", () => {
  it("reads lines, the final newline, the line endings and a byte-order mark", () => {
    expect(splitText("")).toEqual({ lines: [], finalNewline: false, eol: "none", bom: false });
    expect(splitText("a")).toEqual({ lines: ["a"], finalNewline: false, eol: "none", bom: false });
    expect(splitText("a\nb\n")).toEqual({
      lines: ["a", "b"],
      finalNewline: true,
      eol: "lf",
      bom: false,
    });
    expect(splitText("a\r\nb\r\n")).toEqual({
      lines: ["a", "b"],
      finalNewline: true,
      eol: "crlf",
      bom: false,
    });
    expect(splitText("a\r\nb\n").eol).toBe("mixed");
    expect(splitText("\n")).toEqual({ lines: [""], finalNewline: true, eol: "lf", bom: false });
    expect(splitText("\uFEFFa\n")).toEqual({
      lines: ["a"],
      finalNewline: true,
      eol: "lf",
      bom: true,
    });
  });

  it("keeps a carriage return that does not end a line", () => {
    expect(splitText("a\rb\n").lines).toEqual(["a\rb"]);
  });
});

describe("diffLines", () => {
  it("finds nothing to change between equal texts", () => {
    const ops = diffLines(["a", "b"], ["a", "b"]);
    expect(kinds(ops ?? [])).toBe(" a| b");
  });

  it("puts the removed lines of a replaced block before the added ones", () => {
    const ops = diffLines(["a", "b", "c"], ["a", "x", "y", "c"]);
    expect(kinds(ops ?? [])).toBe(" a|-b|+x|+y| c");
  });

  it("keeps the longest common run of lines", () => {
    const before = ["a", "b", "c", "a", "b", "b", "a"];
    const after = ["c", "b", "a", "b", "a", "c"];
    const ops = diffLines(before, after) ?? [];
    expect(ops.filter((op) => op.kind === "same")).toHaveLength(4);
    expect(ops.filter((op) => op.kind === "del")).toHaveLength(3);
    expect(ops.filter((op) => op.kind === "add")).toHaveLength(2);
    expect(ops.filter((op) => op.kind !== "add").map((op) => op.text)).toEqual(before);
    expect(ops.filter((op) => op.kind !== "del").map((op) => op.text)).toEqual(after);
  });

  it("does not count a line twice when the shared start and end overlap", () => {
    expect(kinds(diffLines(["x"], ["x", "x"]) ?? [])).toBe(" x|+x");
    expect(kinds(diffLines(["x", "x"], ["x"]) ?? [])).toBe(" x|-x");
  });

  it("numbers each line by its place in the text it comes from", () => {
    const ops = diffLines(["a", "b", "c"], ["a", "x", "c"]) ?? [];
    expect(ops).toEqual([
      { kind: "same", text: "a", a: 1, b: 1 },
      { kind: "del", text: "b", a: 2 },
      { kind: "add", text: "x", b: 2 },
      { kind: "same", text: "c", a: 3, b: 3 },
    ]);
  });

  it("gives up on a comparison too large to make, but not when only the ends match", () => {
    const before = [...numbered(50), "old", ...numbered(50, "m")];
    const after = [...numbered(50), "new", ...numbered(50, "m")];
    // The shared start and end are set aside first, so only one line against one is compared.
    expect(diffLines(before, after, 1)).not.toBeNull();
    expect(diffLines(numbered(3, "a"), numbered(3, "b"), 9)).not.toBeNull();
    expect(diffLines(numbered(3, "a"), numbered(3, "b"), 8)).toBeNull();
  });
});

describe("hunks", () => {
  it("shows a change with three lines around it", () => {
    const before = numbered(10);
    const after = before.map((line) => (line === "l5" ? "L5" : line));
    const found = hunks(diffLines(before, after) ?? []);
    expect(found).toHaveLength(1);
    const [hunk] = found;
    expect(hunk && hunkHeader(hunk)).toBe("@@ -2,7 +2,7 @@");
    expect(kinds(hunk?.ops ?? [])).toBe(" l2| l3| l4|-l5|+L5| l6| l7| l8");
  });

  it("joins two changes six lines apart and splits two changes seven lines apart", () => {
    const six = numbered(20).map((line) => (line === "l5" || line === "l12" ? `${line}!` : line));
    expect(hunks(diffLines(numbered(20), six) ?? [])).toHaveLength(1);
    const seven = numbered(20).map((line) => (line === "l5" || line === "l13" ? `${line}!` : line));
    const split = hunks(diffLines(numbered(20), seven) ?? []);
    expect(split.map(hunkHeader)).toEqual(["@@ -2,7 +2,7 @@", "@@ -10,7 +10,7 @@"]);
  });

  it("numbers an added file, a removed file and an insertion at the top", () => {
    expect(hunks(diffLines([], ["a", "b"]) ?? []).map(hunkHeader)).toEqual(["@@ -0,0 +1,2 @@"]);
    expect(hunks(diffLines(["a", "b"], []) ?? []).map(hunkHeader)).toEqual(["@@ -1,2 +0,0 @@"]);
    expect(hunks(diffLines(["a", "b"], ["x", "a", "b"]) ?? []).map(hunkHeader)).toEqual([
      "@@ -1,2 +1,3 @@",
    ]);
  });

  it("names the line before an insertion when no context is shown, and omits a length of one", () => {
    const ops = diffLines(["a", "b", "c"], ["a", "b", "X", "c"]) ?? [];
    expect(hunks(ops, 0).map(hunkHeader)).toEqual(["@@ -2,0 +3 @@"]);
    const removed = diffLines(["a", "b", "c"], ["a", "c"]) ?? [];
    expect(hunks(removed, 0).map(hunkHeader)).toEqual(["@@ -2 +1,0 @@"]);
  });

  it("makes no hunk when nothing changed", () => {
    expect(hunks(diffLines(["a"], ["a"]) ?? [])).toEqual([]);
  });
});

describe("diffTrees", () => {
  async function twoTrees(
    before: Record<string, string | Buffer>,
    after: Record<string, string | Buffer>,
  ): Promise<{ a: string; b: string }> {
    const root = await temp.make("diff");
    const a = path.join(root, "a", "demo");
    const b = path.join(root, "b", "demo");
    for (const [dir, files] of [
      [a, before],
      [b, after],
    ] as const) {
      await mkdir(dir, { recursive: true });
      for (const [relative, content] of Object.entries(files)) {
        const target = path.join(dir, ...relative.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content);
      }
    }
    return { a, b };
  }

  it("reports two equal folders as identical", async () => {
    const { a, b } = await twoTrees({ "SKILL.md": "x\n" }, { "SKILL.md": "x\n" });
    const diff = await diffTrees(a, b);
    expect(diff.identical).toBe(true);
    expect(diff.counts).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 1 });
    expect(diff.changes).toEqual([]);
    expect(diffSummary(diff)).toBe("No differences (1 file).");
  });

  it("lists added, removed and modified files in path order, and marks the tool's own files", async () => {
    const { a, b } = await twoTrees(
      {
        "SKILL.md": "one\ntwo\n",
        "references/old.md": "old\n",
        "evals/evals.json": "{}\n",
        "same.txt": "same\n",
      },
      {
        "SKILL.md": "one\nTWO\n",
        "references/new.md": "new\n",
        "evals/evals.json": "{ }\n",
        "same.txt": "same\n",
      },
    );
    const diff = await diffTrees(a, b);
    expect(diff.identical).toBe(false);
    expect(diff.counts).toEqual({ added: 1, removed: 1, modified: 2, unchanged: 1 });
    expect(diff.changes.map((c) => [c.path, c.status, c.toolSide])).toEqual([
      ["SKILL.md", "modified", false],
      ["evals/evals.json", "modified", true],
      ["references/new.md", "added", false],
      ["references/old.md", "removed", false],
    ]);
    const skill = diff.changes[0];
    expect(skill?.before?.bytes).toBe(8);
    expect(skill?.after?.bytes).toBe(8);
    expect(skill?.content).toMatchObject({ kind: "text", added: 1, removed: 1, notes: [] });
    expect(diff.changes[2]?.before).toBeNull();
    expect(diff.changes[3]?.after).toBeNull();
    expect(diffSummary(diff)).toBe("4 files changed: 1 added, 1 removed, 2 modified; 1 unchanged.");
  });

  it("does not compare files that are not text line by line", async () => {
    const { a, b } = await twoTrees(
      {
        "assets/logo.bin": Buffer.from([0, 1, 2]),
        "assets/latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9]),
        "big.md": "a\n".repeat(40),
      },
      {
        "assets/logo.bin": Buffer.from([0, 1, 3]),
        "assets/latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe8]),
        "big.md": "b\n".repeat(40),
      },
    );
    const diff = await diffTrees(a, b, { maxTextBytes: 64 });
    expect(diff.changes.map((c) => [c.path, c.content.kind])).toEqual([
      ["assets/latin1.txt", "binary"],
      ["assets/logo.bin", "binary"],
      ["big.md", "too-large"],
    ]);
  });

  it("says when files differ only in line endings, the final newline or a byte-order mark", async () => {
    const { a, b } = await twoTrees(
      { "crlf.md": "a\r\nb\r\n", "end.md": "a\nb\n", "bom.md": "\uFEFFa\n" },
      { "crlf.md": "a\nb\n", "end.md": "a\nb", "bom.md": "a\n" },
    );
    const diff = await diffTrees(a, b);
    const notes = Object.fromEntries(
      diff.changes.map((c) => [c.path, c.content.kind === "text" ? c.content : null]),
    );
    expect(notes["crlf.md"]).toMatchObject({ hunks: [], notes: ["line endings: CRLF -> LF"] });
    expect(notes["end.md"]).toMatchObject({
      hunks: [],
      notes: ["the final newline was removed"],
    });
    expect(notes["bom.md"]).toMatchObject({
      hunks: [],
      notes: ["the byte-order mark was removed"],
    });
  });

  it("notes only what a reader cannot see in the lines, and treats one binary side as binary", async () => {
    const { a, b } = await twoTrees(
      {
        "first-end.md": "a",
        "was-empty.md": "",
        "mixed.md": "a\r\nb\n",
        "became-binary.md": "a\n",
      },
      {
        "first-end.md": "a\r\n",
        "was-empty.md": "a\n",
        "mixed.md": "a\nb\r\n",
        "became-binary.md": Buffer.from([0, 1]),
      },
    );
    const diff = await diffTrees(a, b);
    const content = Object.fromEntries(diff.changes.map((c) => [c.path, c.content]));
    // A file with no line ending has no line-ending style to compare against.
    expect(content["first-end.md"]).toMatchObject({
      hunks: [],
      notes: ["the final newline was added"],
    });
    expect(content["was-empty.md"]).toMatchObject({ kind: "text", added: 1, notes: [] });
    expect(content["mixed.md"]).toMatchObject({
      hunks: [],
      notes: ["the bytes differ, but not in a way this line view shows"],
    });
    expect(content["became-binary.md"]).toEqual({ kind: "binary" });
  });

  it("refuses a link inside either folder", async () => {
    const { a, b } = await twoTrees({ "SKILL.md": "x\n" }, { "SKILL.md": "x\n" });
    const elsewhere = await temp.make("elsewhere");
    await writeTree(elsewhere, { "secret.txt": "s\n" });
    if (!(await tryLinkDir(elsewhere, path.join(b, "linked")))) return;
    await expect(diffTrees(a, b)).rejects.toMatchObject({ code: "LINK_REFUSED" });
  });

  it("refuses a path that is not a folder", async () => {
    const { a } = await twoTrees({ "SKILL.md": "x\n" }, {});
    await expect(diffTrees(a, path.join(a, "SKILL.md"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(diffTrees(path.join(a, "missing"), a)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("rendering a diff", () => {
  it("lists each change with its line counts", async () => {
    const root = await temp.make("render");
    await writeTree(path.join(root, "a"), {
      "SKILL.md": "one\ntwo\n",
      "gone.md": "g\n",
      "evals/evals.json": "{}\n",
      "logo.bin": "\0a",
    });
    await writeTree(path.join(root, "b"), {
      "SKILL.md": "one\nTWO\nthree\n",
      "evals/evals.json": "{ }\n",
      "logo.bin": "\0b",
      "new.md": "n1\nn2\n",
    });
    const diff = await diffTrees(path.join(root, "a"), path.join(root, "b"));
    expect(diffStatLines(diff)).toEqual([
      "  M SKILL.md  +2 -1",
      "  M evals/evals.json  +1 -1  (evals: never shown to the model)",
      "  D gone.md  -1",
      "  M logo.bin  (binary)",
      "  A new.md  +2",
    ]);
  });

  it("prints a unified diff, escaping control characters from the files", async () => {
    const root = await temp.make("patch");
    await writeTree(path.join(root, "a"), { "SKILL.md": "keep\nold\n" });
    await writeTree(path.join(root, "b"), {
      "SKILL.md": "keep\nnew \u001b[31mred\n",
      "added.md": "x\n",
    });
    const diff = await diffTrees(path.join(root, "a"), path.join(root, "b"));
    const { lines, hidden } = diffPatchLines(diff);
    expect(hidden).toBe(0);
    expect(lines).toEqual([
      "--- a/SKILL.md",
      "+++ b/SKILL.md",
      "@@ -1,2 +1,2 @@",
      " keep",
      "-old",
      "+new \\u{1b}[31mred",
      "--- /dev/null",
      "+++ b/added.md",
      "@@ -0,0 +1 @@",
      "+x",
    ]);
  });

  it("stops at the line limit and says how many lines it left out", async () => {
    const root = await temp.make("limit");
    await mkdir(path.join(root, "a"));
    await writeTree(path.join(root, "b"), { "long.md": `${numbered(20).join("\n")}\n` });
    const diff = await diffTrees(path.join(root, "a"), path.join(root, "b"));
    const { lines, hidden } = diffPatchLines(diff, 5);
    expect(lines).toHaveLength(5);
    expect(hidden).toBe(18);
  });

  it("names a binary file and a note instead of lines", async () => {
    const root = await temp.make("notes");
    await writeTree(path.join(root, "a"), { "logo.bin": "\0a", "crlf.md": "a\r\n" });
    await writeTree(path.join(root, "b"), { "logo.bin": "\0b", "crlf.md": "a\n" });
    const diff = await diffTrees(path.join(root, "a"), path.join(root, "b"));
    expect(diffPatchLines(diff).lines).toEqual([
      "--- a/crlf.md",
      "+++ b/crlf.md",
      "(line endings: CRLF -> LF)",
      "--- a/logo.bin",
      "+++ b/logo.bin",
      "(binary: not compared line by line)",
    ]);
  });
});
