import { link, mkdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shellPath } from "../../src/cli/options.ts";
import { compileJsonSchema } from "../../src/evals/json-schema.ts";
import { loadSuite, validateSuiteFile } from "../../src/evals/suite.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const trigger = (id: string, prompt: string, shouldInvoke: boolean, extra = {}) => ({
  id,
  kind: "trigger",
  prompt,
  shouldInvoke,
  ...extra,
});

const execution = (id: string, extra = {}) => ({
  id,
  kind: "execution",
  prompt: "Produce the report.",
  fixture: "fixtures/data.csv",
  expectedArtifacts: ["report.json"],
  assertions: [{ id: "has-report", type: "file-exists", path: "report.json" }],
  ...extra,
});

const goodSuite = (cases: unknown[] = []) => ({
  schemaVersion: 1,
  skillName: "stock-level-report",
  cases: [
    trigger("which-low", "Which items are running low?", true),
    trigger("table-only", "Make a Markdown table from the csv.", false),
    execution("report"),
    ...cases,
  ],
});

async function suiteDir(suite: unknown, files: Record<string, string> = {}): Promise<string> {
  const dir = await temp.make("suite");
  await writeTree(dir, { "evals.json": JSON.stringify(suite, null, 2), ...files });
  return dir;
}

const codes = (result: { diagnostics: { code: string }[] }) =>
  result.diagnostics.map((d) => d.code);

const messages = (result: { diagnostics: { message: string }[] }) =>
  result.diagnostics.map((d) => d.message).join("\n");

describe("validateSuiteFile", () => {
  it("accepts a well-formed suite and exposes what the executor needs", async () => {
    const dir = await suiteDir(goodSuite(), { "fixtures/data.csv": "sku,n\nA,1\n" });
    const file = path.join(dir, "evals.json");
    const result = await validateSuiteFile(file, { skillName: "stock-level-report" });
    expect(result.ok).toBe(true);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const loaded = result.loaded;
    expect(loaded).not.toBeNull();
    if (!loaded) return;
    expect(loaded.id).toBe("stock-level-report");
    expect(loaded.triggerCases.map((c) => c.id)).toEqual(["which-low", "table-only"]);
    expect(loaded.executionCases.map((c) => c.id)).toEqual(["report"]);
    const first = loaded.executionCases[0];
    expect(first).toBeDefined();
    if (!first) return;
    const fixture = loaded.fixtureOf(first);
    expect(fixture?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fixture?.files.map((f) => f.relativePath)).toEqual(["data.csv"]);
    const trig = loaded.triggerCases[0];
    expect(trig).toBeDefined();
    if (!trig) return;
    expect(loaded.fixtureOf(trig)).toBeNull();
  });

  it("hashes the exact bytes of the suite file", async () => {
    const dir = await suiteDir(goodSuite(), { "fixtures/data.csv": "x" });
    const loaded = await loadSuite(path.join(dir, "evals.json"));
    expect(loaded.sha256).toBe(sha256Hex(Buffer.from(loaded.rawText, "utf8")));
  });

  it("applies defaults for tags, artifacts and the json-equals pointer", async () => {
    const suite = {
      schemaVersion: 1,
      skillName: "s",
      cases: [
        trigger("t", "Do the thing", true),
        {
          id: "e",
          kind: "execution",
          prompt: "p",
          assertions: [{ id: "a", type: "json-equals", path: "o.json", expected: null }],
        },
      ],
    };
    const dir = await suiteDir(suite);
    const loaded = await loadSuite(path.join(dir, "evals.json"));
    const t = loaded.triggerCases[0];
    const e = loaded.executionCases[0];
    expect(t?.tags).toEqual([]);
    expect(e?.expectedArtifacts).toEqual([]);
    expect(e?.assertions[0]).toMatchObject({ pointer: "", expected: null });
  });

  it("tolerates a UTF-8 byte-order mark", async () => {
    const dir = await temp.make("bom");
    await writeTree(dir, {
      "evals.json": `\uFEFF${JSON.stringify(goodSuite())}`,
      "fixtures/data.csv": "x",
    });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(true);
  });

  it("takes a case description of up to 2,000 characters, and a suite description of up to 500", async () => {
    const files = { "fixtures/data.csv": "x" };
    const validate = async (suite: unknown) =>
      validateSuiteFile(path.join(await suiteDir(suite, files), "evals.json"));
    const withCase = (description: string) => goodSuite([execution("described", { description })]);

    expect((await validate(withCase("d".repeat(2000)))).ok).toBe(true);
    const tooLong = await validate(withCase("d".repeat(2001)));
    expect(tooLong.ok).toBe(false);
    expect(messages(tooLong)).toMatch(/described.*description/s);
    expect((await validate({ ...goodSuite(), description: "d".repeat(500) })).ok).toBe(true);
    expect((await validate({ ...goodSuite(), description: "d".repeat(501) })).ok).toBe(false);
  });

  it("reports a missing file and invalid JSON", async () => {
    const dir = await temp.make("bad");
    const missing = await validateSuiteFile(path.join(dir, "nope.json"));
    expect(codes(missing)).toEqual(["SUITE_NOT_FOUND"]);
    await writeTree(dir, { "broken.json": '{ "schemaVersion": 1, ' });
    const broken = await validateSuiteFile(path.join(dir, "broken.json"));
    expect(codes(broken)).toEqual(["SUITE_JSON"]);
    expect(broken.ok).toBe(false);
  });

  it("names eval import for Anthropic's evals.json or trigger eval set, in place of schema errors", async () => {
    const skillDir = await temp.make("skill");
    const triggerFile = path.join(skillDir, "my evals", "trigger.json");
    const otherFile = path.join(skillDir, "other.json");
    await writeTree(skillDir, {
      "evals/evals.json": JSON.stringify({
        skill_name: "stock-level-report",
        evals: [{ id: 1, prompt: "p", expectations: ["e"] }],
      }),
      "my evals/trigger.json": JSON.stringify([{ query: "q", should_trigger: true }]),
      "other.json": JSON.stringify({ skill_name: "stock-level-report", evals: [] }),
    });

    const inPlace = await validateSuiteFile(path.join(skillDir, "evals", "evals.json"), {
      skillDir,
    });
    const elsewhere = await validateSuiteFile(otherFile);
    const triggerSet = await validateSuiteFile(triggerFile, { skillDir });

    expect(codes(inPlace)).toEqual(["SUITE_ANTHROPIC_EVALS"]);
    expect(messages(inPlace)).toMatch(/Anthropic's skill-creator, not a skillforge suite/);
    expect(messages(inPlace).endsWith(`skillforge eval import ${shellPath(skillDir)}`)).toBe(true);
    expect(codes(elsewhere)).toEqual(["SUITE_ANTHROPIC_EVALS"]);
    expect(messages(elsewhere)).toContain(
      `skillforge eval import <skilldir> --from ${shellPath(otherFile)}`,
    );
    expect(codes(triggerSet)).toEqual(["SUITE_ANTHROPIC_TRIGGER_SET"]);
    expect(messages(triggerSet)).toContain(
      `skillforge eval import ${shellPath(skillDir)} --trigger-set ${shellPath(triggerFile)}`,
    );
  });

  it("names the case and assertion an error belongs to", async () => {
    const suite = goodSuite([
      execution("bad-one", {
        assertions: [{ id: "oops", type: "file-exists", path: "../escape.txt" }],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
    const text = messages(result);
    expect(text).toContain('cases[3] "bad-one"');
    expect(text).toContain('assertions[0] "oops"');
    expect(text).toContain("'..'");
  });

  it("collects every schema problem rather than stopping at the first", async () => {
    const suite = {
      schemaVersion: 1,
      skillName: "Bad Name",
      cases: [
        { id: "UPPER", kind: "trigger", prompt: "p", shouldInvoke: "yes" },
        { id: "ok", kind: "trigger", prompt: "  ", shouldInvoke: true, extra: 1 },
        { id: "e", kind: "execution", prompt: "p" },
      ],
    };
    const dir = await suiteDir(suite);
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
    const text = messages(result);
    expect(text).toContain("skillName");
    expect(text).toContain("must be 1-64 characters");
    expect(text).toContain("shouldInvoke");
    expect(text).toContain("must not be empty");
    expect(text).toContain('Unrecognized key: "extra"');
    expect(text).toContain("needs at least one assertion or expected artifact");
    expect(
      result.diagnostics.filter((d) => d.code === "SUITE_SCHEMA").length,
    ).toBeGreaterThanOrEqual(5);
  });

  it("refuses case, assertion, suite and skill names that Windows reserves as device names", async () => {
    const suite = {
      ...goodSuite([
        trigger("nul", "Which items are running low today?", true),
        trigger("com1", "Turn the csv into a wiki table.", false),
        execution("con", {
          assertions: [{ id: "aux", type: "file-exists", path: "report.json" }],
        }),
      ]),
      skillName: "con",
      id: "prn",
    };
    const dir = await suiteDir(suite, { "fixtures/data.csv": "sku,n\nA,1\n" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
    expect(codes(result).filter((code) => code === "SUITE_SCHEMA")).toHaveLength(6);
    const lines = messages(result).split("\n");
    // `goodSuite` puts three cases of its own first, so the three added above are numbered 3 to 5.
    for (const where of [
      "id:",
      "skillName:",
      'cases[3] "nul" > id:',
      'cases[4] "com1" > id:',
      'cases[5] "con" > id:',
      'cases[5] "con" > assertions[0] "aux" > id:',
    ]) {
      expect(
        lines.find((line) => line.startsWith(where)),
        where,
      ).toContain("not a reserved Windows device name such as con, nul or com1");
    }
  });

  it("accepts ids that only look like device names", async () => {
    const suite = goodSuite([
      trigger("nul-report", "Which items are running low today?", true),
      trigger("com10", "Turn the csv into a wiki table.", false),
      execution("console", {
        assertions: [{ id: "nullable", type: "file-exists", path: "report.json" }],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "sku,n\nA,1\n" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("rejects unknown assertion types and unknown fields", async () => {
    const suite = goodSuite([
      execution("typed", {
        assertions: [{ id: "x", type: "file-has-vibes", path: "a" }],
      }),
      execution("typo", {
        assertions: [{ id: "y", type: "file-exists", path: "a", pth: "b" }],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
    const text = messages(result);
    expect(text).toContain("Invalid discriminator value");
    expect(text).toContain('Unrecognized key: "pth"');
  });

  it("reports each taste check as unsupported, even on a case with no file checks", async () => {
    const suite = {
      schemaVersion: 1,
      skillName: "stock-level-report",
      cases: [
        execution("refund", {
          expectedArtifacts: [],
          assertions: [{ id: "sounds-like-me", type: "taste", description: "Match my tone." }],
        }),
        execution("delay", { assertions: [{ id: "tone", type: "taste" }] }),
      ],
    };
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });
    const file = path.join(dir, "evals.json");
    const result = await validateSuiteFile(file);

    expect(result).toMatchObject({ ok: false, loaded: null });
    expect(result.diagnostics).toEqual(
      ['case "refund" assertion "sounds-like-me"', 'case "delay" assertion "tone"'].map(
        (label) => ({
          severity: "error",
          code: "TASTE_NOT_SUPPORTED",
          message: `${label}: taste checks are not supported yet in this version of Skillforge`,
          file,
          hint: "Remove this check to run the suite.",
        }),
      ),
    );
    await expect(loadSuite(file)).rejects.toMatchObject({
      code: "INVALID_SUITE",
      exitCode: 3,
      message: expect.stringContaining("[TASTE_NOT_SUPPORTED]"),
    });
  });

  it("rejects a second taste check in the same execution case", async () => {
    const suite = goodSuite([
      execution("two-taste-checks", {
        assertions: [
          { id: "first", type: "taste" },
          { id: "second", type: "taste" },
        ],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));

    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(["SUITE_SCHEMA"]);
    expect(messages(result)).toBe(
      'cases[3] "two-taste-checks" > assertions: at most one taste check is allowed per case',
    );
  });

  it("rejects a taste check on a trigger case", async () => {
    const suite = goodSuite([
      trigger("trigger-taste", "Write the reply.", true, {
        assertions: [{ id: "sounds-like-me", type: "taste" }],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));

    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(["SUITE_SCHEMA"]);
    expect(messages(result)).toMatch(/"trigger-taste".*Unrecognized key: "assertions"/);
  });

  it("accepts a rubric criterion, which names no file, beside the file checks", async () => {
    const suite = goodSuite([
      execution("judged", {
        assertions: [
          { id: "has-report", type: "file-exists", path: "report.json" },
          {
            id: "explains-gaps",
            type: "rubric",
            criterion: "The summary names every SKU whose quantity is below 5.",
            description: "Graded by a model.",
          },
        ],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });

    const result = await validateSuiteFile(path.join(dir, "evals.json"));

    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const judged = result.loaded?.executionCases.find((c) => c.id === "judged");
    expect(judged?.assertions[1]).toEqual({
      id: "explains-gaps",
      type: "rubric",
      criterion: "The summary names every SKU whose quantity is below 5.",
      description: "Graded by a model.",
    });
  });

  it("refuses a rubric criterion that is blank, too long, or names a file", async () => {
    const suite = goodSuite([
      execution("blank", { assertions: [{ id: "a", type: "rubric", criterion: "  \n " }] }),
      execution("long", { assertions: [{ id: "b", type: "rubric", criterion: "x".repeat(2001) }] }),
      execution("pathy", {
        assertions: [{ id: "c", type: "rubric", criterion: "Fine.", path: "report.json" }],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });

    const result = await validateSuiteFile(path.join(dir, "evals.json"));

    expect(result.ok).toBe(false);
    const text = messages(result);
    expect(text).toContain("must not be empty");
    expect(text).toContain("must be at most 2,000 characters");
    expect(text).toContain('Unrecognized key: "path"');
  });

  it("requires exactly one of match or regex, and flags only with regex", async () => {
    const suite = goodSuite([
      execution("both", {
        assertions: [{ id: "a", type: "file-contains", path: "r.txt", match: "x", regex: "y" }],
      }),
      execution("neither", {
        assertions: [{ id: "b", type: "file-contains", path: "r.txt" }],
      }),
      execution("flags-only", {
        assertions: [{ id: "c", type: "file-contains", path: "r.txt", match: "x", flags: "i" }],
      }),
      execution("bad-flags", {
        assertions: [{ id: "d", type: "file-contains", path: "r.txt", regex: "x", flags: "g" }],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    const text = messages(result);
    expect(text.match(/exactly one of 'match'/g)).toHaveLength(2);
    expect(text).toContain("'flags' only applies to 'regex'");
    expect(text).toContain("may only contain i, m, s and u");
  });

  it("flags duplicate case ids, duplicate assertion ids, a bad regex and a bad schema", async () => {
    const suite = goodSuite([
      execution("report", {
        assertions: [
          { id: "dup", type: "file-exists", path: "a" },
          { id: "dup", type: "file-exists", path: "b" },
          { id: "re", type: "file-contains", path: "a", regex: "(" },
          { id: "sch", type: "json-schema", path: "a.json", schema: { type: "notatype" } },
          { id: "kw", type: "json-schema", path: "a.json", schema: { bogusKeyword: 1 } },
        ],
      }),
    ]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual(
      expect.arrayContaining([
        "DUPLICATE_CASE_ID",
        "DUPLICATE_ASSERTION_ID",
        "INVALID_REGEX",
        "INVALID_JSON_SCHEMA",
      ]),
    );
    expect(codes(result).filter((c) => c === "INVALID_JSON_SCHEMA")).toHaveLength(2);
  });

  it("rejects a suite written for another skill", async () => {
    const dir = await suiteDir(goodSuite(), { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"), { skillName: "other" });
    expect(codes(result)).toContain("SKILL_NAME_MISMATCH");
  });

  it("rejects an invalid explicit suite id", async () => {
    const dir = await suiteDir({ ...goodSuite(), id: "Not Valid!" }, { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
  });
});

describe("suite fixtures", () => {
  it("reports a fixture that does not exist", async () => {
    const dir = await suiteDir(goodSuite());
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(codes(result)).toContain("FIXTURE_NOT_FOUND");
  });

  it("refuses a fixture outside the suite folder", async () => {
    const outer = await temp.make("outer");
    await writeTree(outer, { "secret.txt": "host file" });
    const dir = path.join(outer, "suite");
    await mkdir(dir);
    await writeTree(dir, {
      "evals.json": JSON.stringify(goodSuite([execution("up", { fixture: "../secret.txt" })])),
      "fixtures/data.csv": "x",
    });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
    expect(messages(result)).toContain("'..'");
  });

  it("refuses an absolute fixture path", async () => {
    const outer = await temp.make("abs");
    await writeTree(outer, { "secret.txt": "host file" });
    const suite = goodSuite([execution("abs", { fixture: path.join(outer, "secret.txt") })]);
    const dir = await suiteDir(suite, { "fixtures/data.csv": "x" });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
  });

  it("refuses a link that leaves the suite folder", async () => {
    const outer = await temp.make("link-outer");
    await writeTree(outer, { "host/secret.txt": "host file" });
    const dir = await suiteDir(goodSuite([execution("linked", { fixture: "inside" })]), {
      "fixtures/data.csv": "x",
    });
    if (!(await tryLinkDir(path.join(outer, "host"), path.join(dir, "inside")))) return;
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
    expect(codes(result)).toContain("FIXTURE_OUTSIDE_SUITE");
  });

  it("refuses a link inside a fixture folder", async () => {
    const outer = await temp.make("inner-outer");
    await writeTree(outer, { "host/secret.txt": "host file" });
    const dir = await suiteDir(goodSuite([execution("folder", { fixture: "tree" })]), {
      "fixtures/data.csv": "x",
      "tree/real.txt": "ok",
    });
    if (!(await tryLinkDir(path.join(outer, "host"), path.join(dir, "tree", "escape")))) return;
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    expect(result.ok).toBe(false);
    expect(codes(result).some((c) => c.startsWith("FIXTURE_"))).toBe(true);
  });

  it("hashes a directory fixture over all its files and detects changes", async () => {
    const suite = goodSuite([execution("folder", { fixture: "tree" })]);
    const dir = await suiteDir(suite, {
      "fixtures/data.csv": "x",
      "tree/a.txt": "1",
      "tree/b/c.txt": "2",
    });
    const first = await loadSuite(path.join(dir, "evals.json"));
    const folderCase = first.executionCases.find((c) => c.id === "folder");
    expect(folderCase).toBeDefined();
    if (!folderCase) return;
    const before = first.fixtureOf(folderCase);
    expect(before?.files.map((f) => f.relativePath)).toEqual(["a.txt", "b/c.txt"]);
    await writeTree(dir, { "tree/b/c.txt": "changed" });
    const second = await loadSuite(path.join(dir, "evals.json"));
    const sameCase = second.executionCases.find((c) => c.id === "folder");
    expect(sameCase).toBeDefined();
    if (!sameCase) return;
    expect(second.fixtureOf(sameCase)?.sha256).not.toBe(before?.sha256);
  });
});

describe("a fixture must not expose labelled examples", () => {
  const rawExamples = "Not valid JSON, but still private.\r\n";

  it("refuses a directory fixture containing the store, even without a taste check", async () => {
    const dir = await suiteDir(goodSuite([execution("private", { fixture: "skill/evals" })]), {
      "fixtures/data.csv": "x",
      "skill/evals/examples.json": rawExamples,
    });

    const result = await validateSuiteFile(path.join(dir, "evals.json"), {
      skillDir: path.join(dir, "skill"),
    });

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "FIXTURE_CONTAINS_EXAMPLES",
        severity: "error",
        message: expect.stringContaining('fixture "skill/evals"'),
        hint: expect.stringContaining("workspace the AI can read"),
      }),
    );
  });

  it("cannot check fixtures if a store exists behind a junction", async ({ skip }) => {
    const dir = await suiteDir(goodSuite([execution("copy", { fixture: "tree" })]), {
      "fixtures/data.csv": "x",
      "tree/input.txt": rawExamples,
      "skill/SKILL.md": "# Skill\n",
      "private/examples.json": rawExamples,
    });
    const skillDir = path.join(dir, "skill");
    if (!(await tryLinkDir(path.join(dir, "private"), path.join(skillDir, "evals"))))
      skip("cannot create a directory link here");

    const result = await validateSuiteFile(path.join(dir, "evals.json"), { skillDir });

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "FIXTURE_EXAMPLES_LINKED",
        severity: "error",
        message:
          "Cannot check fixtures for copies of the private examples store (evals/examples.json): evals/ and examples.json must be inside the skill folder and not be links.",
      }),
    );
  });

  it("refuses a single-file fixture hard-linked to the store", async () => {
    const dir = await suiteDir(goodSuite([execution("linked", { fixture: "linked.txt" })]), {
      "fixtures/data.csv": "x",
      "skill/evals/examples.json": rawExamples,
    });
    const skillDir = path.join(dir, "skill");
    await link(path.join(skillDir, "evals", "examples.json"), path.join(dir, "linked.txt"));

    const result = await validateSuiteFile(path.join(dir, "evals.json"), { skillDir });

    expect(result.ok).toBe(false);
    expect(codes(result)).toContain("FIXTURE_CONTAINS_EXAMPLES");
  });

  it.each([
    ["a byte copy of the store", rawExamples, rawExamples, false],
    ["a different file beside an invalid store", rawExamples, "fixture data", true],
    ["the same bytes when the skill has no store", null, rawExamples, true],
    ["an empty file beside an empty store", "", "", true],
  ] as const)("validates a fixture with %s", async (_label, store, fixture, ok) => {
    const dir = await suiteDir(goodSuite([execution("copy", { fixture: "tree" })]), {
      "fixtures/data.csv": "x",
      "tree/input.txt": fixture,
      "skill/SKILL.md": "# Skill\n",
      ...(store === null ? {} : { "skill/evals/examples.json": store }),
    });

    const result = await validateSuiteFile(path.join(dir, "evals.json"), {
      skillDir: path.join(dir, "skill"),
    });

    expect(result.ok).toBe(ok);
    if (!ok) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "FIXTURE_CONTAINS_EXAMPLES",
          severity: "error",
          message: expect.stringContaining('"input.txt"'),
        }),
      );
    }
  });
});

describe("a suite must not hand the model its own answer key", () => {
  it.each([".", "./"])(
    "refuses the fixture %j, which is the suite's own folder",
    async (fixture) => {
      const dir = await suiteDir(goodSuite([execution("whole", { fixture })]), {
        "fixtures/data.csv": "x",
      });

      const result = await validateSuiteFile(path.join(dir, "evals.json"));

      expect(result.ok).toBe(false);
      expect(codes(result)).toContain("FIXTURE_CONTAINS_SUITE");
      expect(messages(result)).toContain('case "whole"');
    },
  );

  it("refuses a single-file fixture that is the suite file itself", async () => {
    const dir = await suiteDir(goodSuite([execution("itself", { fixture: "evals.json" })]), {
      "fixtures/data.csv": "x",
    });

    const result = await validateSuiteFile(path.join(dir, "evals.json"));

    expect(result.ok).toBe(false);
    expect(codes(result)).toContain("FIXTURE_CONTAINS_SUITE");
  });

  it("names a shared fixture once, however many cases use it", async () => {
    const dir = await suiteDir(
      goodSuite([execution("first", { fixture: "." }), execution("second", { fixture: "." })]),
      { "fixtures/data.csv": "x" },
    );

    const result = await validateSuiteFile(path.join(dir, "evals.json"));

    expect(codes(result).filter((code) => code === "FIXTURE_CONTAINS_SUITE")).toHaveLength(1);
    expect(messages(result)).toContain('case "first"');
  });

  it("accepts a fixture folder that sits beside the suite file", async () => {
    const dir = await suiteDir(goodSuite([execution("tree", { fixture: "tree" })]), {
      "fixtures/data.csv": "x",
      "tree/a.txt": "1",
    });

    const result = await validateSuiteFile(path.join(dir, "evals.json"));

    expect(result.ok).toBe(true);
    expect(codes(result)).not.toContain("FIXTURE_CONTAINS_SUITE");
  });

  it("refuses the suite's own folder as a fixture when the suite is named through a link", async () => {
    const dir = await suiteDir(goodSuite([execution("whole", { fixture: "." })]), {
      "fixtures/data.csv": "x",
    });
    const linked = path.join(await temp.make("holder"), "linked-suite");
    if (!(await tryLinkDir(dir, linked))) return;

    const result = await validateSuiteFile(path.join(linked, "evals.json"));

    expect(result.ok).toBe(false);
    expect(codes(result)).toContain("FIXTURE_CONTAINS_SUITE");
  });
});

describe("where the suite lives relative to the skill", () => {
  const skillFolder = async (files: Record<string, string>): Promise<string> => {
    const dir = await temp.make("skill");
    await writeTree(dir, {
      "SKILL.md": "---\nname: stock-level-report\ndescription: d\n---\n# Skill\n",
      ...files,
    });
    return dir;
  };

  it("refuses a suite inside the skill folder but outside evals/, where the model could read it", async () => {
    const skillDir = await skillFolder({
      "suite.json": JSON.stringify(goodSuite()),
      "fixtures/data.csv": "x",
    });

    const result = await validateSuiteFile(path.join(skillDir, "suite.json"), { skillDir });

    expect(result.ok).toBe(false);
    expect(codes(result)).toContain("SUITE_INSIDE_SKILL");
    expect(messages(result)).toContain('"suite.json"');
  });

  it.each(["evals/evals.json", "EVALS/evals.json", "evals/deep/er/evals.json"])(
    "accepts the suite at %s, which a snapshot leaves out",
    async (suiteRelative) => {
      const suiteFolder = path.posix.dirname(suiteRelative);
      const skillDir = await skillFolder({
        [suiteRelative]: JSON.stringify(goodSuite()),
        [`${suiteFolder}/fixtures/data.csv`]: "x",
      });

      const result = await validateSuiteFile(path.join(skillDir, suiteRelative), { skillDir });

      expect(result.ok).toBe(true);
      expect(codes(result)).not.toContain("SUITE_INSIDE_SKILL");
    },
  );

  it("accepts a suite that is not inside the skill folder at all", async () => {
    const skillDir = await skillFolder({});
    const dir = await suiteDir(goodSuite(), { "fixtures/data.csv": "x" });

    const result = await validateSuiteFile(path.join(dir, "evals.json"), { skillDir });

    expect(result.ok).toBe(true);
    expect(codes(result)).not.toContain("SUITE_INSIDE_SKILL");
  });

  describe("when a link is in the way", () => {
    const strayInSkill = async () => {
      const skillDir = await skillFolder({
        "suite.json": JSON.stringify(goodSuite()),
        "fixtures/data.csv": "x",
      });
      const linked = path.join(await temp.make("holder"), "linked-skill");
      return { skillDir, linked, linkMade: await tryLinkDir(skillDir, linked) };
    };

    it("finds the suite when the skill folder is named through the link", async () => {
      const { skillDir, linked, linkMade } = await strayInSkill();
      if (!linkMade) return;

      const result = await validateSuiteFile(path.join(skillDir, "suite.json"), {
        skillDir: linked,
      });

      expect(codes(result)).toContain("SUITE_INSIDE_SKILL");
    });

    it("finds the suite when the suite file is named through the link", async () => {
      const { skillDir, linked, linkMade } = await strayInSkill();
      if (!linkMade) return;

      const result = await validateSuiteFile(path.join(linked, "suite.json"), { skillDir });

      expect(codes(result)).toContain("SUITE_INSIDE_SKILL");
    });
  });
});

describe("suite lints", () => {
  const lints = async (cases: unknown[], files: Record<string, string> = {}) => {
    const suite = { schemaVersion: 1, skillName: "stock-level-report", cases };
    const dir = await suiteDir(suite, { "fixtures/data.csv": "sku,n\nA,1\n", ...files });
    const result = await validateSuiteFile(path.join(dir, "evals.json"));
    return { result, codes: codes(result) };
  };

  it("warns when a trigger prompt names the skill or starts with a slash", async () => {
    const { result, codes: found } = await lints([
      trigger("names", "Please use stock-level-report on this", true),
      trigger("slash", "/stock-level-report go", true),
      trigger("neg", "Convert the csv to a table", false),
    ]);
    expect(result.ok).toBe(true);
    expect(found).toContain("PROMPT_NAMES_SKILL");
    expect(found).toContain("PROMPT_IS_SLASH_COMMAND");
  });

  it("does not count the name read with spaces, or inside a longer name, as naming the skill", async () => {
    const { codes: found } = await lints([
      trigger("spaced", "Write the stock level report for inventory.csv", true),
      trigger("longer", "Merge the old stock-level-reports into one", false),
    ]);
    expect(found).not.toContain("PROMPT_NAMES_SKILL");
  });

  it("warns about duplicate prompts regardless of case and spacing", async () => {
    const { codes: found } = await lints([
      trigger("a", "Which items are low?", true),
      trigger("b", "which   items are LOW?", true),
      trigger("c", "Make a table", false),
    ]);
    expect(found).toContain("DUPLICATE_PROMPT");
  });

  it("warns when there are no positive or no negative trigger cases", async () => {
    const onlyPositive = await lints([trigger("a", "Which items are low?", true)]);
    expect(onlyPositive.codes).toContain("NO_NEGATIVE_TRIGGER_CASES");
    expect(onlyPositive.codes).not.toContain("NO_POSITIVE_TRIGGER_CASES");
    const onlyNegative = await lints([trigger("a", "Make a table", false)]);
    expect(onlyNegative.codes).toContain("NO_POSITIVE_TRIGGER_CASES");
  });

  it("notes a small trigger set but does not fail it", async () => {
    const { result, codes: found } = await lints([
      trigger("a", "Which items are low?", true),
      trigger("b", "Make a table", false),
    ]);
    expect(result.ok).toBe(true);
    expect(found).toContain("FEW_TRIGGER_CASES");
    expect(result.diagnostics.find((d) => d.code === "FEW_TRIGGER_CASES")?.severity).toBe("info");
  });

  it("warns when an assertion checks a file that is part of the fixture", async () => {
    const { result, codes: found } = await lints([
      trigger("a", "Which items are low?", true),
      trigger("b", "Make a table", false),
      execution("vacuous", {
        assertions: [{ id: "csv-there", type: "file-exists", path: "data.csv" }],
      }),
    ]);
    expect(result.ok).toBe(true);
    expect(found).toContain("ASSERTS_ON_FIXTURE");
  });

  it("does not take a rubric criterion for a check on a fixture file", async () => {
    const { result, codes: found } = await lints([
      trigger("a", "Which items are low?", true),
      trigger("b", "Make a table", false),
      execution("judged", {
        assertions: [
          { id: "has-report", type: "file-exists", path: "report.json" },
          { id: "reads-csv", type: "rubric", criterion: "The report reflects data.csv." },
        ],
      }),
    ]);
    expect(result.ok).toBe(true);
    expect(found).not.toContain("ASSERTS_ON_FIXTURE");
  });

  it("is quiet about a clean, balanced suite", async () => {
    const { result } = await lints([
      trigger("a", "Which items are low?", true),
      trigger("b", "Make a table", false),
      execution("fine"),
    ]);
    expect(result.diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
  });
});

describe("loadSuite", () => {
  it("throws NOT_FOUND for a missing file and INVALID_SUITE with every error otherwise", async () => {
    const dir = await temp.make("load");
    await expect(loadSuite(path.join(dir, "nope.json"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await writeTree(dir, {
      "evals.json": JSON.stringify({ schemaVersion: 1, skillName: "s", cases: [{ id: "x" }] }),
    });
    const error = await loadSuite(path.join(dir, "evals.json")).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "INVALID_SUITE" });
    expect((error as Error).message).toContain("Suite ");
  });
});

describe("compileJsonSchema", () => {
  it("validates data and reports each violation with its location", () => {
    const check = compileJsonSchema({
      type: "object",
      required: ["a"],
      properties: { a: { type: "integer" }, b: { type: "string" } },
      additionalProperties: false,
    });
    expect(check({ a: 1 })).toEqual([]);
    const problems = check({ a: "x", c: 1 });
    expect(problems.some((p) => p.includes("/a"))).toBe(true);
    expect(problems.some((p) => p.includes('"c"'))).toBe(true);
    expect(check("not an object").length).toBeGreaterThan(0);
  });

  it("supports draft-07 when asked and draft 2020-12 by default", () => {
    const draft07 = compileJsonSchema({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "array",
      items: { type: "number" },
    });
    expect(draft07([1, 2])).toEqual([]);
    expect(draft07([1, "x"]).length).toBeGreaterThan(0);
    const modern = compileJsonSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "array",
      prefixItems: [{ type: "string" }],
    });
    expect(modern(["a"])).toEqual([]);
    expect(modern([1]).length).toBeGreaterThan(0);
  });

  it("rejects unknown dialects, unknown keywords and invalid schemas", () => {
    expect(() => compileJsonSchema({ $schema: "http://json-schema.org/draft-04/schema#" })).toThrow(
      /unsupported \$schema/,
    );
    expect(() => compileJsonSchema({ bogusKeyword: true })).toThrow(/not a valid JSON Schema/);
    expect(() => compileJsonSchema({ type: "nonsense" })).toThrow(/not a valid JSON Schema/);
  });

  it("does not fail a schema for an unknown format, and does not validate formats", () => {
    const check = compileJsonSchema({ type: "string", format: "date-time" });
    expect(check("definitely not a date")).toEqual([]);
  });

  it("caps how many violations it reports", () => {
    const check = compileJsonSchema({ type: "array", items: { type: "string" } });
    const problems = check(Array.from({ length: 50 }, () => 1));
    expect(problems.length).toBe(9);
    expect(problems.at(-1)).toMatch(/more$/);
  });
});
