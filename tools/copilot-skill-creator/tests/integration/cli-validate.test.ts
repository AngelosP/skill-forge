import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { VALIDATE_HELP } from "../../src/cli/commands/validate.ts";
import { main } from "../../src/cli/main.ts";
import { locationText } from "../../src/cli/output.ts";
import type { Diagnostic } from "../../src/skills/frontmatter.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { cliHarness } from "../support/cli.ts";
import { DEMO_SUITE, makeProject, type Project } from "../support/project.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());

const DESCRIPTION = "Use when the user asks for a demo report built from a CSV export.";

function skillMd(frontmatter: string, body = "# Demo\n"): string {
  return `---\n${frontmatter}\n---\n${body}`;
}

async function validate(project: Project, args: string[]) {
  const harness = cliHarness(project);
  const code = await main(["validate", ...args], harness.ctx);
  return { code, out: harness.stdout(), err: harness.stderr(), loads: harness.loads() };
}

/** `makeProject` only accepts a suite that loads, so a broken one is written afterwards. */
async function writeSuite(project: Project, suite: unknown): Promise<void> {
  await writeFile(project.suiteFile, JSON.stringify(suite));
}

const SKILL = ["skills/demo-skill"];

/** A suite whose first trigger case has no `shouldInvoke`, which is an error. */
const BROKEN_SUITE = {
  ...DEMO_SUITE,
  cases: [{ id: "t-pos", kind: "trigger", prompt: "p" }],
};

/** A suite whose first trigger prompt names the skill, which is a warning and not an error. */
const NAMING_SUITE = {
  ...DEMO_SUITE,
  cases: [
    { id: "t-pos", kind: "trigger", prompt: "Please use demo-skill now", shouldInvoke: true },
    { id: "t-neg", kind: "trigger", prompt: "What is the capital of France?", shouldInvoke: false },
  ],
};

describe("skillforge validate", () => {
  it("accepts a good skill and its suite without starting a model session", async () => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await validate(project, SKILL);

    expect(code).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(loads).toBe(0);
    expect(out).toContain(`Skill: ${project.skillDir}\n`);
    expect(out).toContain('[ok]   "demo-skill" is a valid skill (1 file)');
    expect(out).toContain(`Suite: ${project.suiteFile}\n`);
    expect(out).toContain('"demo-suite" is a valid suite (2 trigger cases, 1 execution case)');
    expect(out).toContain("Valid (0 errors, 0 warnings, 1 note).");
    expect(out).not.toContain("--strict");
  });

  it("names the suite's file once, in its heading, and not on every line under it", async () => {
    const project = await makeProject(temp);

    const { out } = await validate(project, SKILL);

    expect(out.split(project.suiteFile)).toHaveLength(2);
    expect(out).toContain("[info] [FEW_TRIGGER_CASES]");
  });

  describe("which suite it checks", () => {
    it("keeps text and JSON unchanged when the skill has no suite or examples", async () => {
      const project = await makeProject(temp, { suiteOutsideSkill: true });

      const text = await validate(project, SKILL);
      const json = await validate(project, [...SKILL, "--json"]);

      expect(text.code).toBe(ExitCode.Ok);
      expect(text.out).toBe(
        [
          "skillforge validate",
          "",
          `Skill: ${project.skillDir}`,
          '  [ok]   "demo-skill" is a valid skill (1 file)',
          "",
          "Valid (0 errors, 0 warnings, 0 notes).",
          "",
        ].join("\n"),
      );
      expect(json.code).toBe(ExitCode.Ok);
      const bytes = (await stat(path.join(project.skillDir, "SKILL.md"))).size;
      const expected = {
        schemaVersion: 1,
        ok: true,
        strict: false,
        counts: { errors: 0, warnings: 0, notes: 0 },
        skill: {
          path: project.skillDir,
          ok: true,
          name: "demo-skill",
          description: `${DESCRIPTION} Writes report.json.`,
          stats: { files: 1, bytes, scriptFiles: 0, bodyLines: 4 },
          diagnostics: [],
        },
        suite: null,
      };
      expect(json.out).toBe(`${JSON.stringify(expected, null, 2)}\n`);
    });

    it("checks the suite --suite names, wherever it is", async () => {
      const project = await makeProject(temp, { suiteOutsideSkill: true });

      const { code, out } = await validate(project, [...SKILL, "--suite", project.suiteFile]);

      expect(code).toBe(ExitCode.Ok);
      expect(out).toContain(`Suite: ${project.suiteFile}\n`);
      expect(out).toContain('"demo-suite" is a valid suite');
    });

    it("fails when the suite --suite names is not there", async () => {
      const project = await makeProject(temp);
      const missing = path.join(project.root, "nope.json");

      const { code, out } = await validate(project, [...SKILL, "--suite", "nope.json"]);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).toContain(`Suite: ${missing}\n`);
      expect(out).toContain("[FAIL] [SUITE_NOT_FOUND]");
      expect(out).toContain("Not valid (1 error, 0 warnings, 0 notes).");
    });

    it("validates runnable taste suites without choosing or starting a judge", async () => {
      const project = await makeProject(temp);
      await writeSuite(project, {
        ...DEMO_SUITE,
        cases: [
          {
            id: "explain-delay",
            kind: "execution",
            prompt: "Explain the delay.",
            assertions: [{ id: "sounds-like-me", type: "taste" }],
          },
        ],
      });

      const { code, out, loads } = await validate(project, SKILL);

      expect(code).toBe(ExitCode.Ok);
      expect(out).toContain('"demo-suite" is a valid suite');
      expect(out).not.toContain("TASTE_NOT_SUPPORTED");
      expect(loads).toBe(0);
    });

    it("checks a suite for another skill against this one", async () => {
      const project = await makeProject(temp);
      await writeSuite(project, { ...DEMO_SUITE, skillName: "another-skill" });

      const { code, out } = await validate(project, SKILL);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).toContain("[FAIL] [SKILL_NAME_MISMATCH]");
    });

    it("fails a suite kept inside the skill folder but outside evals/", async () => {
      const project = await makeProject(temp);
      const strayFile = path.join(project.skillDir, "suite.json");
      await writeFile(strayFile, JSON.stringify(DEMO_SUITE));

      const { code, out } = await validate(project, [...SKILL, "--suite", strayFile]);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).toContain("[FAIL] [SUITE_INSIDE_SKILL]");
    });
  });

  describe("which examples it checks", () => {
    it("fails with examples diagnostics in text and JSON even when there is no suite", async () => {
      const project = await makeProject(temp, { suiteOutsideSkill: true });
      await writeTree(project.skillDir, { "evals/examples.json": "{" });

      const text = await validate(project, SKILL);
      const json = await validate(project, [...SKILL, "--json"]);

      expect(text.code).toBe(ExitCode.Invalid);
      expect(text.out).toContain("[FAIL] [EXAMPLES_INVALID_JSON]");
      expect(text.out).toContain("Not valid (1 error, 0 warnings, 0 notes).");
      expect(json.code).toBe(ExitCode.Invalid);
      expect(JSON.parse(json.out)).toMatchObject({
        ok: false,
        counts: { errors: 1, warnings: 0, notes: 0 },
        suite: null,
        examples: {
          file: path.join(project.skillDir, "evals", "examples.json"),
          ok: false,
          diagnostics: [
            { severity: "error", code: "EXAMPLES_INVALID_JSON", file: "evals/examples.json" },
          ],
        },
      });
    });

    it("checks examples from the skill, not next to the explicit suite, and honors --strict", async () => {
      const project = await makeProject(temp, { suiteOutsideSkill: true });
      await writeTree(project.skillDir, {
        "evals/examples.json": JSON.stringify({
          schemaVersion: 1,
          skillName: "demo-skill",
          examples: [],
        }),
      });
      await writeFile(path.join(path.dirname(project.suiteFile), "examples.json"), "{");

      const { code, out } = await validate(project, [
        ...SKILL,
        "--suite",
        project.suiteFile,
        "--json",
        "--strict",
      ]);

      expect(code).toBe(ExitCode.Invalid);
      expect(JSON.parse(out)).toMatchObject({
        ok: false,
        counts: { errors: 0, warnings: 1, notes: 1 },
        suite: { ok: true },
        examples: { ok: true, diagnostics: [{ severity: "warning", code: "EXAMPLES_EMPTY" }] },
      });
    });
  });

  describe("what is wrong", () => {
    it("exits 3 for a skill that does not exist", async () => {
      const project = await makeProject(temp);

      const { code, out } = await validate(project, ["skills/nope"]);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).toContain("[FAIL] [SKILL_DIR_MISSING]");
      expect(out).toContain("Not valid (1 error, 0 warnings, 0 notes).");
    });

    it("shows where in a file the problem is", async () => {
      const project = await makeProject(temp);
      await writeFile(
        path.join(project.skillDir, "SKILL.md"),
        skillMd("name: demo-skill\ndescription: [unclosed", "body"),
      );

      const { code, out } = await validate(project, SKILL);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).toMatch(
        /\[FAIL\] \[FRONTMATTER_YAML\] Invalid YAML in frontmatter: .+ \(SKILL\.md:3:\d+\)\n/,
      );
    });

    it("lists errors before warnings before notes, with the advice under the problem", async () => {
      const project = await makeProject(temp);
      await writeFile(
        path.join(project.skillDir, "SKILL.md"),
        skillMd("name: demo-skill\ndescription: Short.", "See [the notes](missing.md).\n"),
      );
      await writeFile(path.join(project.skillDir, "run.sh"), "echo hi\n");

      const { code, out } = await validate(project, SKILL);

      expect(code).toBe(ExitCode.Invalid);
      const lines = out.split("\n");
      const at = (marker: string) => lines.findIndex((line) => line.includes(marker));
      const [error, warning, note] = [
        at("[FAIL] [RESOURCE_MISSING]"),
        at("[warn] [DESCRIPTION_SHORT]"),
        at("[info] [SCRIPTS_BUNDLED]"),
      ];
      expect(error).toBeGreaterThan(-1);
      expect(warning, "a warning comes after the error").toBeGreaterThan(error);
      expect(note, "a note comes after the warning").toBeGreaterThan(warning);
      expect(out).toMatch(
        /\[FAIL\] \[RESOURCE_MISSING\].*\(SKILL\.md:\d+\)\n {9}-> Fix the link or add the file\./,
      );
      expect(out).toContain("Not valid (1 error, 1 warning, 2 notes).");
    });

    it("reports a suite that is not valid", async () => {
      const project = await makeProject(temp);
      await writeSuite(project, BROKEN_SUITE);

      const { code, out } = await validate(project, SKILL);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).toContain('[FAIL] [SUITE_SCHEMA] cases[0] "t-pos" > shouldInvoke');
      expect(out).not.toContain("is a valid suite");
      expect(out.split(project.suiteFile)).toHaveLength(2);
    });

    it("shows text from the files it checks as one safe line", async () => {
      const project = await makeProject(temp);
      await writeFile(
        path.join(project.skillDir, "SKILL.md"),
        skillMd(`name: "bad\\x1b[31m\\nname\\x07"\ndescription: ${DESCRIPTION}`),
      );

      const { code, out } = await validate(project, SKILL);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).not.toContain("\u001b");
      expect(out).not.toContain("\u0007");
      expect(out).toContain('"bad\\u{1b}[31m name\\u{7}" must be 1-64 lowercase letters');
      for (const line of out.split("\n").filter((l) => l !== "")) {
        expect(line, "every line is a heading, a finding, its advice or the verdict").toMatch(
          /^(skillforge validate|Skill: |Suite: | {2}\[(?:FAIL|warn|info|ok)\]| {9}-> |Valid |Not valid )/,
        );
      }
    });
  });

  describe("warnings", () => {
    it("are valid, with a pointer to --strict", async () => {
      const project = await makeProject(temp, { suite: NAMING_SUITE });

      const { code, out } = await validate(project, SKILL);

      expect(code).toBe(ExitCode.Ok);
      expect(out).toContain('[warn] [PROMPT_NAMES_SKILL] trigger case "t-pos"');
      expect(out).toContain(
        "Valid (0 errors, 1 warning, 1 note). Pass --strict to treat warnings as failures.",
      );
    });

    it("fail the check under --strict", async () => {
      const project = await makeProject(temp, { suite: NAMING_SUITE });

      const { code, out } = await validate(project, [...SKILL, "--strict"]);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).toContain("Not valid under --strict (0 errors, 1 warning, 1 note).");
      expect(out).not.toContain("Pass --strict");
    });

    it("leave --strict satisfied when there are none", async () => {
      const project = await makeProject(temp);

      const { code, out } = await validate(project, [...SKILL, "--strict"]);

      expect(code).toBe(ExitCode.Ok);
      expect(out).toContain("Valid (0 errors, 0 warnings, 1 note).");
    });
  });

  describe("--json", () => {
    it("prints one document with the skill, the suite and the counts", async () => {
      const project = await makeProject(temp);

      const { code, out, err } = await validate(project, [...SKILL, "--json"]);

      expect(code).toBe(ExitCode.Ok);
      expect(err).toBe("");
      expect(out.endsWith("\n")).toBe(true);
      expect(JSON.parse(out)).toMatchObject({
        schemaVersion: 1,
        ok: true,
        strict: false,
        counts: { errors: 0, warnings: 0, notes: 1 },
        skill: {
          path: path.resolve(project.skillDir),
          ok: true,
          name: "demo-skill",
          description:
            "Use when the user asks for a demo report built from a CSV export. Writes report.json.",
          stats: { files: 1, scriptFiles: 0 },
          diagnostics: [],
        },
        suite: {
          file: path.resolve(project.suiteFile),
          ok: true,
          id: "demo-suite",
          cases: { trigger: 2, execution: 1 },
        },
      });
    });

    it("says what is wrong, with no suite id or case counts for a suite that did not load", async () => {
      const project = await makeProject(temp);
      await writeSuite(project, BROKEN_SUITE);

      const { code, out } = await validate(project, [...SKILL, "--json"]);

      expect(code).toBe(ExitCode.Invalid);
      const result = JSON.parse(out);
      expect(result).toMatchObject({
        ok: false,
        counts: { errors: 1 },
        suite: { ok: false, id: null, cases: null },
      });
      expect(result.suite.diagnostics[0]).toMatchObject({
        severity: "error",
        code: "SUITE_SCHEMA",
      });
    });

    it("fails a warning under --strict, and records that it did", async () => {
      const project = await makeProject(temp, { suite: NAMING_SUITE });

      const { code, out } = await validate(project, [...SKILL, "--json", "--strict"]);

      expect(code).toBe(ExitCode.Invalid);
      expect(JSON.parse(out)).toMatchObject({ ok: false, strict: true, counts: { warnings: 1 } });
    });
  });

  describe("the command line", () => {
    it.each([
      [[], "Give exactly one skill folder: skillforge validate <skilldir>."],
      [["skills/demo-skill", "skills/other"], "Give exactly one skill folder"],
      [["skills/demo-skill", "--bogus"], "Unknown option '--bogus'"],
      [["skills/demo-skill", "--suite"], "Option '--suite"],
    ])("rejects %j as a usage error", async (args, message) => {
      const project = await makeProject(temp);

      const { code, out, err, loads } = await validate(project, args);

      expect(code).toBe(ExitCode.Usage);
      expect(out).toBe("");
      expect(err).toContain(message);
      expect(loads).toBe(0);
    });

    it("prints its help on stdout and exits 0", async () => {
      const project = await makeProject(temp);

      const { code, out, err } = await validate(project, ["--help"]);

      expect(code).toBe(ExitCode.Ok);
      expect(out).toBe(VALIDATE_HELP);
      expect(out).toContain("It also checks evals/examples.json when present.");
      expect(out).toContain("3 invalid skill, suite, or examples store");
      expect(err).toBe("");
      for (const option of ["--suite", "--strict", "--json", "--help"]) {
        expect(out).toContain(option);
      }
    });

    it("reads relative paths from the folder it is run in", async () => {
      const project = await makeProject(temp);
      const harness = cliHarness(project, { cwd: path.join(project.root, "skills") });

      const code = await main(["validate", "demo-skill"], harness.ctx);

      expect(code).toBe(ExitCode.Ok);
      expect(harness.stdout()).toContain(`Skill: ${project.skillDir}\n`);
    });
  });
});

describe("locationText", () => {
  const diagnostic = (overrides: Partial<Diagnostic>): Diagnostic => ({
    severity: "error",
    code: "X",
    message: "m",
    ...overrides,
  });
  const SECTION = "/suite/evals.json";

  it("names another file, with the line and column when it has them", () => {
    expect(locationText(diagnostic({ file: "SKILL.md" }), undefined)).toBe(" (SKILL.md)");
    expect(locationText(diagnostic({ file: "SKILL.md", line: 7 }), undefined)).toBe(
      " (SKILL.md:7)",
    );
    expect(locationText(diagnostic({ file: "SKILL.md", line: 7, column: 3 }), SECTION)).toBe(
      " (SKILL.md:7:3)",
    );
  });

  it("does not repeat the file the section is already about, but keeps the position", () => {
    expect(locationText(diagnostic({ file: SECTION }), SECTION)).toBe("");
    expect(locationText(diagnostic({ file: SECTION, line: 4 }), SECTION)).toBe(" (line 4)");
    expect(locationText(diagnostic({ file: SECTION, line: 4, column: 2 }), SECTION)).toBe(
      " (line 4, column 2)",
    );
  });

  it("keeps the position of a finding that names no file", () => {
    expect(locationText(diagnostic({}), SECTION)).toBe("");
    expect(locationText(diagnostic({ line: 4, column: 2 }), SECTION)).toBe(" (line 4, column 2)");
    expect(locationText(diagnostic({ line: 4 }), undefined)).toBe(" (line 4)");
  });

  it("shows a file name from untrusted input as one safe line", () => {
    const shown = locationText(diagnostic({ file: "a\u001b[31m\nb.md", line: 1 }), undefined);
    expect(shown).toBe(" (a\\u{1b}[31m b.md:1)");
  });
});
