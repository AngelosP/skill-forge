import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  gatherMaterial,
  MAX_EVIDENCE_CHARS,
  type MaterialFile,
  parseVerdict,
  rubricPrompt,
} from "../../src/evals/model-grader.ts";
import type { OutputFile } from "../../src/runtime/isolation/workspace.ts";
import type { RubricAssertion } from "../../src/schemas/suite.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const CRITERIA: RubricAssertion[] = [
  { id: "accurate", type: "rubric", criterion: "The total in report.json matches data.csv." },
  { id: "explains", type: "rubric", criterion: "The answer says\nwhat was written." },
];

async function outputsIn(
  files: Record<string, string | Buffer>,
  statuses: Record<string, OutputFile["status"]> = {},
): Promise<OutputFile[]> {
  const dir = await temp.make("material");
  const outputs: OutputFile[] = [];
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = path.join(dir, ...relativePath.split("/"));
    if (typeof content === "string") await writeTree(dir, { [relativePath]: content });
    else await writeFile(absolutePath, content);
    outputs.push({
      relativePath,
      absolutePath,
      sha256: "0".repeat(64),
      bytes: Buffer.byteLength(content),
      status: statuses[relativePath] ?? "created",
    });
  }
  return outputs;
}

const same = (text: string) => text;

describe("gatherMaterial", () => {
  it("shows what the run created or changed first, then the files it left alone", async () => {
    const outputs = await outputsIn(
      { "data.csv": "sku,qty\nA,1\n", "z.md": "# Z\n", "b/report.json": '{"total":2}' },
      { "data.csv": "unchanged", "z.md": "modified" },
    );

    const material = await gatherMaterial(outputs, same);

    expect(material).toEqual<MaterialFile[]>([
      { path: "b/report.json", status: "created", text: '{"total":2}', note: null },
      { path: "z.md", status: "modified", text: "# Z\n", note: null },
      { path: "data.csv", status: "unchanged", text: "sku,qty\nA,1\n", note: null },
    ]);
  });

  it("cleans the text it shows, as the records are cleaned", async () => {
    const outputs = await outputsIn({ "log.txt": "wrote C:\\Users\\me\\x" });

    const material = await gatherMaterial(outputs, (text) =>
      text.replace("C:\\Users\\me", "<home>"),
    );

    expect(material[0]?.text).toBe("wrote <home>\\x");
  });

  it("cuts a long file and says so, and stops showing files once the budget is spent", async () => {
    const outputs = await outputsIn({
      "a.txt": "a".repeat(30),
      "b.txt": "b".repeat(15),
      "c.txt": "c".repeat(5),
    });

    const material = await gatherMaterial(outputs, same, { fileChars: 20, totalChars: 30 });

    expect(material).toEqual([
      {
        path: "a.txt",
        status: "created",
        text: "a".repeat(20),
        note: "Only the first 20 characters are shown; the rest was cut.",
      },
      {
        path: "b.txt",
        status: "created",
        text: "b".repeat(10),
        note: "Only the first 10 characters are shown; the rest was cut.",
      },
      {
        path: "c.txt",
        status: "created",
        text: null,
        note: "Not shown: the limit on how much text is shown was reached.",
      },
    ]);
  });

  it("names a file that is not text without showing it", async () => {
    const outputs = await outputsIn({
      "image.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
      "latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9]),
      "ok.txt": "caf\u00e9 \u{1f600}",
    });

    const material = await gatherMaterial(outputs, same);

    expect(material).toEqual([
      {
        path: "image.png",
        status: "created",
        text: null,
        note: "Not shown: it is not UTF-8 text.",
      },
      {
        path: "latin1.txt",
        status: "created",
        text: null,
        note: "Not shown: it is not UTF-8 text.",
      },
      { path: "ok.txt", status: "created", text: "caf\u00e9 \u{1f600}", note: null },
    ]);
  });

  it("does not split a character when it cuts a file", async () => {
    const outputs = await outputsIn({ "e.txt": "\u{1f600}".repeat(4) });

    const material = await gatherMaterial(outputs, same, { fileChars: 3, totalChars: 100 });

    expect(material[0]?.text).toBe("\u{1f600}");
  });
});

describe("rubricPrompt", () => {
  const files: MaterialFile[] = [
    { path: "report.json", status: "created", text: '{"total":2}', note: null },
    { path: "notes.md", status: "modified", text: "has ``` fences", note: null },
    {
      path: "big.txt",
      status: "created",
      text: "xx",
      note: "Only the first 2 characters are shown; the rest was cut.",
    },
    { path: "image.png", status: "created", text: null, note: "Not shown: it is not UTF-8 text." },
    { path: "data.csv", status: "unchanged", text: "sku,qty", note: null },
  ];

  it("lays out the task, the answer, the files and the criteria as fenced material", async () => {
    const prompt = await rubricPrompt({
      task: "Produce the report from data.csv.",
      finalAnswer: "I wrote report.json.",
      files,
      deleted: ["old.txt"],
      criteria: CRITERIA,
    });

    expect(prompt).toContain("```text\nProduce the report from data.csv.\n```");
    expect(prompt).toContain("```text\nI wrote report.json.\n```");
    expect(prompt).toContain('### `report.json` (created)\n\n```text\n{"total":2}\n```');
    expect(prompt).toContain("### `notes.md` (modified)\n\n````text\nhas ``` fences\n````");
    expect(prompt).toContain("Only the first 2 characters are shown; the rest was cut.");
    expect(prompt).toContain("### `image.png` (created)\n\nNot shown: it is not UTF-8 text.");
    expect(prompt).toContain("### `data.csv` (unchanged from the starting folder)");
    expect(prompt).toContain("deleted these files from the starting folder: `old.txt`");
    expect(prompt).toContain(
      "### `accurate`\n\nThe total in report.json matches data.csv.\n\n### `explains`\n\nThe answer says\nwhat was written.",
    );
    expect(prompt).toContain("`verdict.json`");
    expect(prompt).not.toMatch(/\{\{[A-Za-z]/);
  });

  it("says when there was no answer and no file", async () => {
    const prompt = await rubricPrompt({
      task: "Do it.",
      finalAnswer: null,
      files: [],
      deleted: [],
      criteria: CRITERIA,
    });

    expect(prompt).toContain("The agent gave no final answer.");
    expect(prompt).toContain("The agent's folder was empty when it finished.");
  });

  it("never tells the grader about skills or which configuration ran", async () => {
    const prompt = await rubricPrompt({
      task: "Do it.",
      finalAnswer: "Done.",
      files,
      deleted: [],
      criteria: CRITERIA,
    });

    expect(prompt).not.toMatch(/skill|baseline|\barms?\b|version/i);
  });

  it("keeps a path that carries backticks or a line break on one line", async () => {
    const prompt = await rubricPrompt({
      task: "t",
      finalAnswer: null,
      files: [{ path: "we`ird\nname.txt", status: "created", text: "x", note: null }],
      deleted: [],
      criteria: CRITERIA,
    });

    expect(prompt).toContain("### `we'ird name.txt` (created)");
  });
});

function problemOf(run: () => unknown): SkillforgeError {
  try {
    run();
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("expected the verdict to be refused");
}

describe("parseVerdict", () => {
  const verdict = (criteria: unknown) => JSON.stringify({ criteria });

  it("returns one verdict per criterion, in the suite's order", () => {
    const parsed = parseVerdict(
      verdict([
        { id: "explains", passed: false, evidence: "The answer is empty." },
        { id: "accurate", passed: true, evidence: "total is 2." },
      ]),
      CRITERIA,
    );

    expect(parsed).toEqual([
      { id: "accurate", passed: true, evidence: "total is 2." },
      { id: "explains", passed: false, evidence: "The answer is empty." },
    ]);
  });

  it("shortens long evidence rather than refusing the verdict", () => {
    const [first] = parseVerdict(
      verdict([
        { id: "accurate", passed: true, evidence: "e".repeat(MAX_EVIDENCE_CHARS + 50) },
        { id: "explains", passed: true, evidence: "ok" },
      ]),
      CRITERIA,
    );

    expect(first?.evidence).toHaveLength(MAX_EVIDENCE_CHARS);
    expect(first?.evidence.endsWith("\u2026")).toBe(true);
  });

  it.each([
    [null, "The grader did not write verdict.json."],
    ["{not json", "The grader's verdict.json is not valid JSON"],
    [JSON.stringify({ criteria: [], extra: 1 }), 'Unrecognized key: "extra"'],
    [verdict([{ id: "accurate", passed: "yes", evidence: "x" }]), "criteria.0.passed"],
    [verdict([{ id: "accurate", passed: true, evidence: "  " }]), "criteria.0.evidence"],
    [
      verdict([{ id: "accurate", passed: true, evidence: "x" }]),
      'The grader gave no verdict for "explains".',
    ],
    [
      verdict([
        { id: "accurate", passed: true, evidence: "x" },
        { id: "explains", passed: true, evidence: "x" },
        { id: "invented", passed: true, evidence: "x" },
      ]),
      'The grader gave a verdict for "invented", which is not one of the criteria.',
    ],
    [
      verdict([
        { id: "accurate", passed: true, evidence: "x" },
        { id: "accurate", passed: false, evidence: "y" },
        { id: "explains", passed: true, evidence: "x" },
      ]),
      'The grader gave more than one verdict for "accurate".',
    ],
  ])("refuses a verdict that is missing or malformed (%#)", (text, message) => {
    const problem = problemOf(() => parseVerdict(text, CRITERIA));

    expect(problem.code).toBe("INVALID_ARTIFACT");
    expect(problem.message).toContain(message);
  });
});
