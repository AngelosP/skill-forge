import { describe, expect, it } from "vitest";
import {
  anthropicJson,
  anthropicToNative,
  looksLikeAnthropicEvals,
  looksLikeAnthropicTriggerSet,
  nativeToAnthropic,
} from "../../src/interop/anthropic.ts";
import { type Suite, type SuiteCase, suiteSchema } from "../../src/schemas/suite.ts";

const SKILL = "stock-level-report";

const anthropicEvals = (evals: unknown[], extra: Record<string, unknown> = {}) => ({
  skill_name: SKILL,
  evals,
  ...extra,
});

const evalItem = (id: unknown, extra: Record<string, unknown> = {}) => ({
  id,
  prompt: `Task ${String(id)}`,
  expected_output: "",
  files: [],
  expectations: ["The answer is right"],
  ...extra,
});

const codes = (result: { diagnostics: { code: string }[] }) =>
  result.diagnostics.map((d) => d.code);

const errorCodes = (result: { diagnostics: { code: string; severity: string }[] }) =>
  result.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);

function imported(input: Parameters<typeof anthropicToNative>[0]) {
  const result = anthropicToNative(input);
  expect(errorCodes(result)).toEqual([]);
  expect(result.suite).not.toBeNull();
  if (!result.suite) throw new Error("no suite");
  return { ...result, suite: result.suite };
}

/** The skill-relative files of a case, as the export command works them out on disk. */
function filesFrom(copies: { from: string; to: string }[]) {
  return (testCase: SuiteCase): string[] => {
    if (testCase.fixture === undefined) return [];
    const copied = copies.filter((c) => c.to.startsWith(`${testCase.fixture}/`));
    return copied.length > 0 ? copied.map((c) => `evals/${c.to}`) : [`evals/${testCase.fixture}`];
  };
}

describe("importing Anthropic's evals.json", () => {
  it("never creates a taste check, even from an expectation about taste", () => {
    const { suite } = imported({
      skillName: SKILL,
      evals: anthropicEvals([evalItem(1, { expectations: ["taste: sounds like me"] })]),
    });
    expect(suite.cases[0]).toMatchObject({
      assertions: [{ id: "expectation-1", type: "rubric", criterion: "taste: sounds like me" }],
    });
  });
  it("makes each eval an execution case with one rubric criterion per expectation", () => {
    const { suite, copies } = imported({
      skillName: SKILL,
      evals: anthropicEvals([
        evalItem(1, {
          prompt: "Which items are low?",
          expected_output: "A table of the items below their reorder point.",
          expectations: ["Lists every low item", "Gives the shortfall"],
        }),
      ]),
    });
    expect(() => suiteSchema.parse(suite)).not.toThrow();
    expect(suite.skillName).toBe(SKILL);
    expect(copies).toEqual([]);
    expect(suite.cases).toEqual([
      {
        id: "eval-1",
        kind: "execution",
        description: "A table of the items below their reorder point.",
        prompt: "Which items are low?",
        tags: [],
        expectedArtifacts: [],
        assertions: [
          { id: "expectation-1", type: "rubric", criterion: "Lists every low item" },
          { id: "expectation-2", type: "rubric", criterion: "Gives the shortfall" },
        ],
      },
    ]);
  });

  it("points a case at its one input file under evals/ and names the file in the prompt", () => {
    const { suite, copies, folders } = imported({
      skillName: SKILL,
      evals: anthropicEvals([evalItem(2, { files: ["evals/files/stock.csv"] })]),
    });
    expect(suite.cases[0]).toMatchObject({
      fixture: "files/stock.csv",
      prompt: "Task 2\n\nInput files: stock.csv",
    });
    expect(copies).toEqual([]);
    expect(folders).toEqual([]);
  });

  it("copies several input files, or one outside evals/, into a folder of the case's own", () => {
    const { suite, copies, folders } = imported({
      skillName: SKILL,
      evals: anthropicEvals([
        evalItem(3, { files: ["evals/files/a.csv", "./assets/b.txt"] }),
        evalItem(4, { files: ["assets\\sample.pdf"] }),
      ]),
    });
    expect(suite.cases[0]).toMatchObject({
      fixture: "fixtures/eval-3",
      prompt: "Task 3\n\nInput files: a.csv, b.txt",
    });
    expect(suite.cases[1]).toMatchObject({
      fixture: "fixtures/eval-4",
      prompt: "Task 4\n\nInput files: sample.pdf",
    });
    expect(copies).toEqual([
      { from: "evals/files/a.csv", to: "fixtures/eval-3/a.csv" },
      { from: "assets/b.txt", to: "fixtures/eval-3/b.txt" },
      { from: "assets/sample.pdf", to: "fixtures/eval-4/sample.pdf" },
    ]);
    expect(folders).toEqual(["fixtures/eval-3", "fixtures/eval-4"]);
  });

  it("turns a trigger eval set into trigger cases, beside the evals", () => {
    const { suite } = imported({
      skillName: SKILL,
      evals: anthropicEvals([evalItem(1)]),
      triggerSet: [
        { query: "Which stock is running low?", should_trigger: true },
        { query: "Convert this CSV to Markdown.", should_trigger: false },
      ],
    });
    expect(suite.cases.map((c) => c.id)).toEqual(["eval-1", "trigger-1", "trigger-2"]);
    expect(suite.cases[2]).toEqual({
      id: "trigger-2",
      kind: "trigger",
      prompt: "Convert this CSV to Markdown.",
      shouldInvoke: false,
      tags: [],
    });
  });

  it("imports a trigger eval set on its own", () => {
    const { suite } = imported({
      skillName: SKILL,
      triggerSet: [{ query: "Which stock is low?", should_trigger: true }],
    });
    expect(suite.cases).toHaveLength(1);
  });

  it("leaves out an eval with no expectations, and says so", () => {
    const result = imported({
      skillName: SKILL,
      evals: anthropicEvals([
        evalItem(1),
        evalItem(2, { expectations: [] }),
        evalItem(3, { expectations: ["  "] }),
      ]),
    });
    expect(result.suite.cases.map((c) => c.id)).toEqual(["eval-1"]);
    expect(result.skipped).toEqual(["eval-2", "eval-3"]);
    expect(codes(result)).toEqual(["ANTHROPIC_NO_EXPECTATIONS", "ANTHROPIC_NO_EXPECTATIONS"]);
  });

  it("numbers an eval that has no usable id after the highest one, and says so", () => {
    const result = imported({
      skillName: SKILL,
      evals: anthropicEvals([evalItem(5), evalItem("x"), evalItem(undefined), evalItem(-1)]),
    });
    expect(result.suite.cases.map((c) => c.id)).toEqual(["eval-5", "eval-6", "eval-7", "eval-8"]);
    expect(codes(result)).toEqual(["ANTHROPIC_ID", "ANTHROPIC_ID", "ANTHROPIC_ID"]);
  });

  it("warns once about each field it does not carry over", () => {
    const result = imported({
      skillName: SKILL,
      evals: anthropicEvals([evalItem(1, { weight: 2 }), evalItem(2, { weight: 1, owner: "a" })], {
        version: 3,
      }),
      triggerSet: [{ query: "q", should_trigger: true, note: "n" }],
    });
    const unknown = result.diagnostics.filter((d) => d.code === "ANTHROPIC_UNKNOWN_FIELD");
    expect(unknown.map((d) => d.message)).toEqual([
      expect.stringContaining('"version"'),
      expect.stringMatching(/"weight" \(2 evals\).*"owner" \(1 eval\)/),
      expect.stringContaining('"note"'),
    ]);
    expect(unknown.every((d) => d.severity === "warning")).toBe(true);
  });

  it("uses the skill's own name when evals.json gives none", () => {
    const result = imported({ skillName: SKILL, evals: { evals: [evalItem(1)] } });
    expect(result.suite.skillName).toBe(SKILL);
  });

  it.each([
    [
      "an input file outside the skill folder",
      [evalItem(1, { files: ["../shared/x.csv"] })],
      "ANTHROPIC_FILE",
    ],
    ["an absolute input file", [evalItem(1, { files: ["/etc/passwd"] })], "ANTHROPIC_FILE"],
    ["an input file on a drive", [evalItem(1, { files: ["C:\\data\\x.csv"] })], "ANTHROPIC_FILE"],
    [
      "the eval file itself as input",
      [evalItem(1, { files: ["evals/evals.json"] })],
      "ANTHROPIC_FILE",
    ],
    [
      "two input files with one name",
      [evalItem(1, { files: ["evals/a/x.csv", "assets/X.csv"] })],
      "ANTHROPIC_FILE_NAMES",
    ],
    ["two evals with one id", [evalItem(1), evalItem(1)], "ANTHROPIC_DUPLICATE_ID"],
    [
      "an expected_output over 2,000 characters",
      [evalItem(1, { expected_output: "d".repeat(2001) })],
      "ANTHROPIC_TOO_LONG",
    ],
    [
      "an expectation over 2,000 characters",
      [evalItem(1, { expectations: ["e".repeat(2001)] })],
      "ANTHROPIC_TOO_LONG",
    ],
    ["an empty prompt", [evalItem(1, { prompt: " " })], "SUITE_SCHEMA"],
  ])("refuses %s", (_label, evals, code) => {
    const result = anthropicToNative({ skillName: SKILL, evals: anthropicEvals(evals) });
    expect(result.suite).toBeNull();
    expect(errorCodes(result)).toContain(code);
  });

  it("refuses evals.json written for another skill, a malformed file, and nothing to import", () => {
    const other = anthropicToNative({
      skillName: SKILL,
      evals: { skill_name: "pdf", evals: [evalItem(1)] },
    });
    expect(errorCodes(other)).toEqual(["ANTHROPIC_SKILL_NAME"]);
    const malformed = anthropicToNative({
      skillName: SKILL,
      evals: anthropicEvals([{ id: 1, prompt: 5 }]),
      triggerSet: [{ query: "q" }],
    });
    expect(errorCodes(malformed)).toEqual(["ANTHROPIC_SCHEMA", "ANTHROPIC_SCHEMA"]);
    expect(malformed.diagnostics.map((d) => d.message).join("\n")).toMatch(/evals\[0\] > prompt/);
    const empty = anthropicToNative({
      skillName: SKILL,
      evals: anthropicEvals([evalItem(1, { expectations: [] })]),
    });
    expect(empty.suite).toBeNull();
    expect(errorCodes(empty)).toEqual(["ANTHROPIC_NOTHING"]);
  });
});

describe("recognising Anthropic's formats", () => {
  it("tells evals.json and an eval set from a skillforge suite", () => {
    expect(looksLikeAnthropicEvals(anthropicEvals([]))).toBe(true);
    expect(looksLikeAnthropicEvals({ schemaVersion: 1, skillName: SKILL, evals: [] })).toBe(false);
    expect(looksLikeAnthropicEvals({ schemaVersion: 1, skillName: SKILL, cases: [] })).toBe(false);
    expect(looksLikeAnthropicTriggerSet([{ query: "q", should_trigger: true }])).toBe(true);
    expect(looksLikeAnthropicTriggerSet([])).toBe(false);
    expect(looksLikeAnthropicTriggerSet(anthropicEvals([]))).toBe(false);
  });
});

describe("writing JSON for Anthropic's scripts", () => {
  it("escapes everything outside ASCII as Python's json.dump does by default", () => {
    const value = { e: "caf\u00e9 \u201dq\u201d \u{1F600} \x7f \x01 \u2028" };

    // What Python 3.13 printed for json.dumps(value, indent=2).
    expect(anthropicJson(value)).toBe(
      `{\n  "e": "caf\\u00e9 \\u201dq\\u201d \\ud83d\\ude00 \\u007f \\u0001 \\u2028"\n}\n`,
    );
    expect(JSON.parse(anthropicJson(value))).toEqual(value);
  });
});

describe("exporting to Anthropic's formats", () => {
  const nativeSuite = (cases: unknown[], extra: Record<string, unknown> = {}): Suite =>
    suiteSchema.parse({ schemaVersion: 1, skillName: SKILL, cases, ...extra });

  it("writes execution cases as evals and trigger cases as an eval set", () => {
    const suite = nativeSuite([
      { id: "low", kind: "trigger", prompt: "Which items are low?", shouldInvoke: true },
      {
        id: "report",
        kind: "execution",
        prompt: "Produce the report.",
        description: "A JSON report",
        fixture: "fixtures/stock.csv",
        expectedArtifacts: ["report.json"],
        assertions: [
          { id: "exists", type: "file-exists", path: "report.json" },
          { id: "says-low", type: "file-contains", path: "report.md", match: 'LOW "A"' },
          { id: "dated", type: "file-contains", path: "report.md", regex: "^20\\d\\d", flags: "m" },
          { id: "shape", type: "json-schema", path: "report.json", schema: { type: "object" } },
          { id: "count", type: "json-equals", path: "report.json", pointer: "/low/0", expected: 3 },
          { id: "whole", type: "json-equals", path: "o.json", expected: null },
          { id: "clear", type: "rubric", criterion: "The summary is clear" },
        ],
      },
      {
        id: "eval-9",
        kind: "execution",
        prompt: "p",
        assertions: [{ id: "r", type: "rubric", criterion: "c" }],
      },
    ]);
    const result = nativeToAnthropic(suite, (c) =>
      c.fixture === undefined ? [] : [`evals/${c.fixture}`],
    );
    expect(result.triggerSet).toEqual([{ query: "Which items are low?", should_trigger: true }]);
    expect(result.evals).toEqual({
      skill_name: SKILL,
      evals: [
        {
          id: 10,
          prompt: "Produce the report.",
          expected_output: "A JSON report",
          files: ["evals/fixtures/stock.csv"],
          expectations: [
            'The run creates or changes the file "report.json".',
            'The file "report.json" exists.',
            'The file "report.md" contains the text "LOW \\"A\\"".',
            'The file "report.md" matches the regular expression /^20\\d\\d/m.',
            'The file "report.json" is JSON that matches this JSON Schema: {"type":"object"}.',
            'In the JSON file "report.json", the value at "/low/0" is 3.',
            'The file "o.json" is JSON equal to null.',
            "The summary is clear",
          ],
        },
        { id: 9, prompt: "p", expected_output: "", files: [], expectations: ["c"] },
      ],
    });
    expect(codes(result)).toEqual(["ANTHROPIC_RENUMBERED", "ANTHROPIC_CHECKS_AS_TEXT"]);
    expect(result.diagnostics[0]?.message).toMatch(/"report".*eval 10/);
    expect(result.diagnostics[1]?.message).toMatch(/^7 checks/);
  });

  it("leaves out an empty half, and warns about what the format cannot hold", () => {
    const suite = nativeSuite(
      [
        {
          id: "low",
          kind: "trigger",
          prompt: "q",
          shouldInvoke: true,
          tags: ["core"],
          description: "d",
          fixture: "fixtures/a.csv",
        },
      ],
      { id: "main", description: "The main suite" },
    );
    const result = nativeToAnthropic(suite, () => ["evals/fixtures/a.csv"]);
    expect(result.evals).toBeNull();
    expect(result.triggerSet).toHaveLength(1);
    expect(codes(result)).toEqual(["ANTHROPIC_NOT_EXPORTED"]);
    expect(result.diagnostics[0]?.message).toMatch(
      /the suite's id and description.*tags \(1 case\).*trigger case descriptions \(1\).*trigger case fixtures \(1\)/,
    );
  });

  it("refuses a case whose only check is a taste check", () => {
    const suite = nativeSuite([
      {
        id: "refund",
        kind: "execution",
        prompt: "Write a reply about a late refund.",
        assertions: [{ id: "sounds-like-me", type: "taste" }],
      },
    ]);
    expect(() => nativeToAnthropic(suite, () => [])).toThrow(
      expect.objectContaining({
        code: "INVALID_SUITE",
        message: expect.stringContaining('case "refund" has only a taste check'),
      }),
    );
  });

  it("leaves taste checks out of the expectations with a warning naming each", () => {
    const suite = nativeSuite([
      {
        id: "refund",
        kind: "execution",
        prompt: "Write a reply about a late refund.",
        assertions: [
          { id: "polite", type: "rubric", criterion: "The reply is polite." },
          { id: "sounds-like-me", type: "taste" },
        ],
      },
    ]);
    const result = nativeToAnthropic(suite, () => []);
    expect(result.evals?.evals[0]?.expectations).toEqual(["The reply is polite."]);
    expect(codes(result)).toContain("ANTHROPIC_TASTE_LEFT_OUT");
    expect(result.diagnostics.find((d) => d.code === "ANTHROPIC_TASTE_LEFT_OUT")).toMatchObject({
      severity: "warning",
      message: expect.stringContaining('case "refund" check "sounds-like-me"'),
    });
  });

  it("warns about an input file outside the skill folder", () => {
    const suite = nativeSuite([
      {
        id: "eval-1",
        kind: "execution",
        prompt: "p",
        fixture: "x.csv",
        assertions: [{ id: "r", type: "rubric", criterion: "c" }],
      },
    ]);
    const result = nativeToAnthropic(suite, () => ["../x.csv"]);
    expect(result.evals?.evals[0]?.files).toEqual(["../x.csv"]);
    expect(codes(result)).toEqual(["ANTHROPIC_FILE_OUTSIDE"]);
  });

  it('takes off an "Input files:" line that names the fixture\'s files in any order, and keeps its order', () => {
    const suite = nativeSuite([
      {
        id: "eval-1",
        kind: "execution",
        prompt: "Compare them.\n\nInput files: b.txt, a.csv",
        fixture: "fixtures/eval-1",
        assertions: [{ id: "r", type: "rubric", criterion: "c" }],
      },
      {
        id: "eval-2",
        kind: "execution",
        prompt: "Read it.\n\nInput files: a.csv, other.txt",
        fixture: "fixtures/eval-2",
        assertions: [{ id: "r", type: "rubric", criterion: "c" }],
      },
    ]);
    const result = nativeToAnthropic(suite, (c) => [
      `evals/${c.fixture}/a.csv`,
      `evals/${c.fixture}/b.txt`,
    ]);
    expect(result.evals?.evals.map(({ prompt, files }) => ({ prompt, files }))).toEqual([
      {
        prompt: "Compare them.",
        files: ["evals/fixtures/eval-1/b.txt", "evals/fixtures/eval-1/a.csv"],
      },
      {
        prompt: "Read it.\n\nInput files: a.csv, other.txt",
        files: ["evals/fixtures/eval-2/a.csv", "evals/fixtures/eval-2/b.txt"],
      },
    ]);
  });

  it("gives back what it imported", () => {
    const items = [
      evalItem(1, {
        prompt: "Which items are low?",
        expected_output: "A table of low items",
        expectations: ["Lists every low item", "Gives the shortfall"],
      }),
      evalItem(2, { files: ["evals/files/stock.csv"], expectations: ["Reads the csv"] }),
      evalItem(7, { files: ["evals/files/a.csv", "assets/b.txt"] }),
    ];
    const triggerSet = [
      { query: "Which stock is low?", should_trigger: true },
      { query: "Plot this csv", should_trigger: false },
    ];
    const { suite, copies } = imported({
      skillName: SKILL,
      evals: anthropicEvals(items),
      triggerSet,
    });
    const back = nativeToAnthropic(suite, filesFrom(copies));
    expect(back.diagnostics).toEqual([]);
    expect(back.triggerSet).toEqual(triggerSet);
    expect(back.evals).toEqual(
      anthropicEvals(
        items.map((e) =>
          e.id === 7
            ? { ...e, files: ["evals/fixtures/eval-7/a.csv", "evals/fixtures/eval-7/b.txt"] }
            : e,
        ),
      ),
    );
  });
});
