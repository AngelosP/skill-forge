import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findCopiedPassages,
  MAX_COPY_FILE_BYTES,
  MAX_COPY_HITS,
  scanCopiedPassages,
} from "../../src/authoring/copy-guard.ts";
import { copyGuardWarnings } from "../../src/cli/authoring-output.ts";
import type { Example } from "../../src/schemas/examples.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { stubFsPromises } from "../support/fs-stub.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());
const phrase = "one two three four five six seven eight nine ten eleven twelve";
const example: Example = {
  id: "private-example",
  task: "A request whose wording must not be matched.",
  output: phrase,
  verdict: "liked",
};

describe("example copy matching", () => {
  it("does not flag eleven words, but flags twelve with UTF-16 positions", () => {
    expect(findCopiedPassages(phrase.slice(0, phrase.lastIndexOf(" ")), [example]).hits).toEqual(
      [],
    );
    const text = `😀 ${phrase}!`;
    expect(findCopiedPassages(text, [example])).toEqual({
      truncated: false,
      hits: [
        {
          exampleId: example.id,
          verdict: "liked",
          matchedWords: 12,
          positions: {
            fileStart: 3,
            fileEnd: text.length - 1,
            exampleStart: 0,
            exampleEnd: phrase.length,
          },
        },
      ],
    });
  });

  it("ignores case and punctuation and matches Unicode letters and numbers for both verdicts", () => {
    const output = "Été 東京 русский １２ naïve zwölf mañana λόγος 𐐀 42 café fin";
    const text = "e\u0301te\u0301, 東京! РУССКИЙ; １２: NAÏVE / ZWÖLF — MAÑANA λόγος 𐐨 42 CAFÉ FIN";
    const result = findCopiedPassages(text, [
      { ...example, output },
      { ...example, id: "negative", verdict: "not-me", output },
    ]);
    expect(result.hits.map((hit) => hit.verdict)).toEqual(["liked", "not-me"]);
    expect(result.hits[0]?.positions).toEqual({
      fileStart: 0,
      fileEnd: text.length,
      exampleStart: 0,
      exampleEnd: output.length,
    });
  });

  it("matches outputs only, not a task or note", () => {
    const withPrivateNotes: Example = {
      ...example,
      output: "short",
      task: phrase,
      note: phrase,
    };
    expect(findCopiedPassages(phrase, [withPrivateNotes]).hits).toEqual([]);
  });

  it("caps overlapping matches deterministically and explicitly reports omitted hits", () => {
    const output = "word ".repeat(12);
    const text = "word ".repeat(MAX_COPY_HITS + 12);
    const first = findCopiedPassages(text, [{ ...example, output }]);
    expect(first.hits).toHaveLength(MAX_COPY_HITS);
    expect(first.truncated).toBe(true);
    expect(findCopiedPassages(text, [{ ...example, output }])).toEqual(first);
    expect(
      findCopiedPassages("word ".repeat(MAX_COPY_HITS + 11), [{ ...example, output }]).truncated,
    ).toBe(false);
  });
});

describe("copy scan", () => {
  it.each(["open", "readdir"])(
    "discloses an expected filesystem failure from %s",
    async (operation) => {
      const root = await temp.make();
      await writeTree(root, { "SKILL.md": phrase });
      const restore = stubFsPromises(operation, () => async () => {
        throw Object.assign(new Error("read refused"), { code: "EACCES" });
      });
      try {
        await expect(scanCopiedPassages(root, [example])).resolves.toMatchObject({
          complete: false,
          limitations: [
            {
              file: operation === "open" ? "SKILL.md" : null,
              reason: operation === "open" ? "unreadable" : "tree-refused",
            },
          ],
        });
      } finally {
        restore();
      }
    },
  );

  it.each(["NOT_FOUND", "LINK_REFUSED", "OUTPUT_TOO_LARGE"] as const)(
    "discloses the expected %s walk refusal",
    async (code) => {
      const root = await temp.make();
      const restore = stubFsPromises("readdir", () => async () => {
        throw new SkillforgeError(code, "walk refused");
      });
      try {
        await expect(scanCopiedPassages(root, [example])).resolves.toMatchObject({
          complete: false,
          limitations: [{ file: null, reason: "tree-refused" }],
        });
      } finally {
        restore();
      }
    },
  );

  it.each(["open", "readdir"])("does not hide programming errors from %s", async (operation) => {
    const root = await temp.make();
    await writeTree(root, { "SKILL.md": phrase });
    for (const failure of [
      new SkillforgeError("INTERNAL", "internal failure"),
      Object.assign(new TypeError("invalid argument"), { code: "ERR_INVALID_ARG_TYPE" }),
    ]) {
      const restore = stubFsPromises(operation, () => async () => {
        throw failure;
      });
      try {
        await expect(scanCopiedPassages(root, [example])).rejects.toBe(failure);
      } finally {
        restore();
      }
    }
  });

  it("scans text resources of every extension, excludes evals, and never quotes private phrases", async () => {
    const root = await temp.make();
    await writeTree(root, {
      "SKILL.md": "No matching passage here.",
      "assets/config.json": JSON.stringify({ text: phrase }),
      "references/example.txt": phrase,
      "scripts/helper.py": `# ${phrase}`,
      "fixtures/response.csv": phrase,
      "evals/examples.json": phrase,
    });
    const scan = await scanCopiedPassages(root, [example]);
    expect(scan.complete).toBe(true);
    expect(scan.scannedFiles).toBe(5);
    expect(scan.hits.map((hit) => hit.file)).toEqual([
      "assets/config.json",
      "fixtures/response.csv",
      "references/example.txt",
      "scripts/helper.py",
    ]);
    const warnings = copyGuardWarnings(scan);
    expect(warnings).toHaveLength(4);
    expect(warnings.join("\n")).toContain(example.id);
    expect(warnings.join("\n")).not.toContain(phrase);
    expect(JSON.stringify(scan)).not.toContain(phrase);
  });

  it("reports oversized and non-text files instead of claiming a complete scan", async () => {
    const root = await temp.make();
    await writeTree(root, {
      "big.txt": "x".repeat(MAX_COPY_FILE_BYTES + 1),
      "binary.bin": "\u0000",
      "SKILL.md": phrase,
    });
    await writeFile(path.join(root, "invalid.txt"), Buffer.from([0xff, 0xfe]));
    const scan = await scanCopiedPassages(root, [example]);
    expect(scan.complete).toBe(false);
    expect(scan.hits).toHaveLength(1);
    expect(scan.limitations).toEqual([
      { file: "big.txt", reason: "file-too-large" },
      { file: "binary.bin", reason: "not-utf8-text" },
      { file: "invalid.txt", reason: "not-utf8-text" },
    ]);
    expect(copyGuardWarnings(scan).join("\n")).toContain("No clean result is claimed");
  });

  it("caps across files, in sorted path order", async () => {
    const root = await temp.make();
    await writeTree(root, {
      "a.txt": "word ".repeat(MAX_COPY_HITS + 11),
      "b.txt": "word ".repeat(12),
    });
    const scan = await scanCopiedPassages(root, [{ ...example, output: "word ".repeat(12) }]);
    expect(scan.hits).toHaveLength(MAX_COPY_HITS);
    expect(scan.hits.every((hit) => hit.file === "a.txt")).toBe(true);
    expect(scan.truncated).toBe(true);
    expect(scan.complete).toBe(false);
    expect(copyGuardWarnings(scan).at(-1)).toContain("100-hit cap");
  });

  it("discloses refused trees, including links", async (ctx) => {
    const root = await temp.make();
    const outside = await temp.make();
    await mkdir(path.join(outside, "target"));
    if (!(await tryLinkDir(path.join(outside, "target"), path.join(root, "linked")))) {
      ctx.skip();
      return;
    }
    const scan = await scanCopiedPassages(root, [example]);
    expect(scan).toMatchObject({
      complete: false,
      hits: [],
      limitations: [{ file: null, reason: "tree-refused" }],
    });
    expect(copyGuardWarnings(scan).join("\n")).not.toContain(outside);
  });
});
