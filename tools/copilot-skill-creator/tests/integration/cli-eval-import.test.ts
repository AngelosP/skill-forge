import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { EVAL_IMPORT_HELP } from "../../src/cli/commands/eval-import.ts";
import { main } from "../../src/cli/main.ts";
import { shellPath } from "../../src/cli/options.ts";
import { loadSuite } from "../../src/evals/suite.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { toPosix } from "../../src/utils/paths.ts";
import { cliHarness } from "../support/cli.ts";
import { makeProject, type Project } from "../support/project.ts";
import { makeTasteProject } from "../support/taste.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

/** Lets one test make the last step of an import fail, to see the import undone. */
const failures = vi.hoisted(() => ({ rename: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const rename: typeof actual.rename = async (from, to) => {
    if (failures.rename) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    return actual.rename(from, to);
  };
  return { ...actual, rename, default: { ...actual, rename } };
});

const temp = new TempDirs();
afterAll(() => temp.cleanup());

/** Anthropic's evals.json: an eval whose file is under evals/, one with two files elsewhere, one with no expectations. */
const ANTHROPIC = {
  skill_name: "demo-skill",
  evals: [
    {
      id: 1,
      prompt: "Build the demo report from data.csv.",
      expected_output: "report.json with a total of 2",
      files: ["evals/files/data.csv"],
      expectations: ["report.json exists", "The total in report.json is 2"],
    },
    {
      id: 2,
      prompt: "Summarise the sales by region.",
      expected_output: "",
      files: ["assets/sales.csv", "assets/regions.txt"],
      expectations: ["The summary names both regions."],
    },
    { id: 3, prompt: "Tell me about the report.", expectations: [] },
  ],
};

const TRIGGER_SET = [
  { query: "Build me the demo report from this CSV export", should_trigger: true },
  { query: "What is the capital of France?", should_trigger: false },
];

interface AnthropicProject extends Project {
  /** Anthropic's evals.json as written, byte for byte. */
  original: string;
  movedFile: string;
}

/** The demo skill with Anthropic's evals.json where its suite was, and the files the evals name. */
async function anthropicProject(evals: unknown = ANTHROPIC): Promise<AnthropicProject> {
  const project = await makeProject(temp);
  const original = `${JSON.stringify(evals, null, 2)}\n`;
  await writeFile(project.suiteFile, original);
  await writeTree(project.skillDir, {
    "evals/files/data.csv": "sku,qty\nA,1\nB,2\n",
    "assets/sales.csv": "region,total\nnorth,3\nsouth,4\n",
    "assets/regions.txt": "north\nsouth\n",
  });
  return {
    ...project,
    original,
    movedFile: path.join(project.skillDir, "evals", "anthropic-evals.json"),
  };
}

async function importEvals(project: Project, args: string[]) {
  const harness = cliHarness(project);
  const code = await main(["eval", "import", "skills/demo-skill", ...args], harness.ctx);
  return { code, out: harness.stdout(), err: harness.stderr(), loads: harness.loads() };
}

/** Every file and folder under `dir`, with each file's text, to show that nothing changed. */
async function tree(dir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    const relative = toPosix(path.relative(dir, full));
    if (entry.isSymbolicLink()) result[relative] = "<link>";
    else result[relative] = entry.isDirectory() ? "<dir>" : await readFile(full, "utf8");
  }
  return result;
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

describe("skillforge eval import", () => {
  it("moves Anthropic's evals.json aside, writes a suite in its place and copies the input files", async () => {
    const project = await anthropicProject();

    const { code, out, err, loads } = await importEvals(project, []);

    expect(code).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(loads).toBe(0);
    expect(await readFile(project.movedFile, "utf8")).toBe(project.original);

    const suite = await readJson(project.suiteFile);
    expect(suite).toMatchObject({ schemaVersion: 1, skillName: "demo-skill" });
    expect(suite.cases).toEqual([
      {
        id: "eval-1",
        kind: "execution",
        description: "report.json with a total of 2",
        prompt: "Build the demo report from data.csv.\n\nInput files: data.csv",
        fixture: "files/data.csv",
        assertions: [
          { id: "expectation-1", type: "rubric", criterion: "report.json exists" },
          { id: "expectation-2", type: "rubric", criterion: "The total in report.json is 2" },
        ],
      },
      {
        id: "eval-2",
        kind: "execution",
        prompt: "Summarise the sales by region.\n\nInput files: sales.csv, regions.txt",
        fixture: "fixtures/eval-2",
        assertions: [
          { id: "expectation-1", type: "rubric", criterion: "The summary names both regions." },
        ],
      },
    ]);
    const copies = path.join(project.skillDir, "evals", "fixtures", "eval-2");
    expect(await tree(copies)).toEqual({
      "sales.csv": "region,total\nnorth,3\nsouth,4\n",
      "regions.txt": "north\nsouth\n",
    });
    expect(await readFile(path.join(project.skillDir, "assets", "sales.csv"), "utf8")).toContain(
      "north",
    );

    const loaded = await loadSuite(project.suiteFile, { skillName: "demo-skill" });
    expect(loaded.executionCases.map((c) => c.id)).toEqual(["eval-1", "eval-2"]);

    expect(out).toContain('Imported Anthropic\'s evals for "demo-skill"');
    expect(out).toContain(project.movedFile);
    expect(out).toContain("[ANTHROPIC_NO_EXPECTATIONS] eval 3 has no expectations");
    expect(out).toContain("eval-3");
    expect(out).toContain('[ok]   "demo-skill" is a valid suite');
    expect(out).toContain("rubric criterion");
    expect(out).toContain('"Input files:"');
    expect(out).toContain("skillforge eval run");
    expect(out).not.toContain("skillforge trigger test");
  });

  it("adds a trigger eval set as trigger cases", async () => {
    const project = await anthropicProject();
    await writeFile(path.join(project.root, "trigger_eval.json"), JSON.stringify(TRIGGER_SET));

    const { code, out } = await importEvals(project, ["--trigger-set", "trigger_eval.json"]);

    expect(code).toBe(ExitCode.Ok);
    const loaded = await loadSuite(project.suiteFile, { skillName: "demo-skill" });
    expect(loaded.triggerCases).toEqual([
      expect.objectContaining({ id: "trigger-1", shouldInvoke: true }),
      expect.objectContaining({ id: "trigger-2", shouldInvoke: false }),
    ]);
    expect(loaded.executionCases).toHaveLength(2);
    expect(out).toContain("skillforge trigger test");
  });

  it("writes a suite of trigger cases alone when the skill has no evals.json", async () => {
    const project = await makeProject(temp);
    await rm(project.suiteFile);
    await writeFile(path.join(project.root, "trigger_eval.json"), JSON.stringify(TRIGGER_SET));

    const { code, out } = await importEvals(project, ["--trigger-set", "trigger_eval.json"]);

    expect(code).toBe(ExitCode.Ok);
    const loaded = await loadSuite(project.suiteFile, { skillName: "demo-skill" });
    expect(loaded.triggerCases.map((c) => c.prompt)).toEqual(TRIGGER_SET.map((q) => q.query));
    expect(loaded.executionCases).toEqual([]);
    expect(await tree(path.join(project.skillDir, "evals"))).not.toHaveProperty(
      "anthropic-evals.json",
    );
    expect(out).toContain("skillforge trigger test");
  });

  it("leaves a file named with --from where it is", async () => {
    const project = await anthropicProject();
    await rm(project.suiteFile);
    const source = path.join(project.root, "from-anthropic", "evals.json");
    await writeTree(path.dirname(source), { "evals.json": project.original });

    const { code } = await importEvals(project, ["--from", "from-anthropic/evals.json"]);

    expect(code).toBe(ExitCode.Ok);
    expect(await readFile(source, "utf8")).toBe(project.original);
    const loaded = await loadSuite(project.suiteFile, { skillName: "demo-skill" });
    expect(loaded.executionCases).toHaveLength(2);
    expect(await tree(path.join(project.skillDir, "evals"))).not.toHaveProperty(
      "anthropic-evals.json",
    );
  });

  it("warns when the file named with --from is inside the skill, where every benchmark shows it", async () => {
    const project = await anthropicProject();
    await rm(project.suiteFile);
    await writeFile(path.join(project.skillDir, "anthropic.json"), project.original);

    const { code, out } = await importEvals(project, [
      "--from",
      "skills/demo-skill/anthropic.json",
    ]);

    expect(code).toBe(ExitCode.Ok);
    expect(out).toContain("[ANTHROPIC_SOURCE_VISIBLE]");
  });

  it("refuses --from when the skill already has evals/evals.json, and changes nothing", async () => {
    const project = await anthropicProject();
    await writeTree(path.join(project.root, "elsewhere"), { "evals.json": project.original });
    const before = await tree(project.skillDir);

    const { code, err } = await importEvals(project, ["--from", "elsewhere/evals.json"]);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain(project.suiteFile);
    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("shows the plan with --dry-run and writes nothing", async () => {
    const project = await anthropicProject();
    const before = await tree(project.skillDir);

    const { code, out, loads } = await importEvals(project, ["--dry-run"]);

    expect(code).toBe(ExitCode.Ok);
    expect(loads).toBe(0);
    expect(out).toContain("skillforge eval import (dry run)");
    expect(out).toContain(project.movedFile);
    expect(out).toContain("[ANTHROPIC_NO_EXPECTATIONS]");
    expect(out).toContain("Nothing was written.");
    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("prints the result as JSON with --json", async () => {
    const project = await anthropicProject();

    const { code, out } = await importEvals(project, ["--json"]);

    expect(code).toBe(ExitCode.Ok);
    const result = JSON.parse(out) as Record<string, unknown>;
    expect(result).toMatchObject({
      schemaVersion: 1,
      command: "eval import",
      exitCode: 0,
      dryRun: false,
      name: "demo-skill",
      source: project.suiteFile,
      triggerSet: null,
      suiteFile: project.suiteFile,
      moved: project.movedFile,
      skipped: ["eval-3"],
      counts: { execution: 2, rubricCriteria: 3, trigger: 0, positive: 0, negative: 0 },
      validation: { ok: true },
    });
    const fixtures = path.join(project.skillDir, "evals", "fixtures", "eval-2");
    expect(result.copies).toEqual([
      {
        from: path.join(project.skillDir, "assets", "sales.csv"),
        to: path.join(fixtures, "sales.csv"),
      },
      {
        from: path.join(project.skillDir, "assets", "regions.txt"),
        to: path.join(fixtures, "regions.txt"),
      },
    ]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "ANTHROPIC_NO_EXPECTATIONS" }),
    ]);
  });

  it("refuses to replace a skillforge suite", async () => {
    const project = await makeProject(temp);
    const before = await tree(project.skillDir);

    const { code, err } = await importEvals(project, []);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain("already a skillforge suite");
    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("never creates a taste check, even from an expectation about taste", async () => {
    const project = await anthropicProject({
      skill_name: "demo-skill",
      evals: [
        { id: 1, prompt: "Reply to a late delivery.", expectations: ["taste: sounds like me"] },
      ],
    });

    const { code } = await importEvals(project, []);

    expect(code).toBe(ExitCode.Ok);
    const suite = await readJson(project.suiteFile);
    expect(JSON.stringify(suite)).not.toContain('"type":"taste"');
    expect(suite.cases).toMatchObject([
      { assertions: [{ type: "rubric", criterion: "taste: sounds like me" }] },
    ]);
  });

  it("refuses a skillforge suite with taste checks, as it refuses any skillforge suite", async () => {
    const project = await makeTasteProject(temp);
    const before = await tree(project.skillDir);
    const harness = cliHarness(project);

    const code = await main(["eval", "import", project.skillDir], harness.ctx);

    expect(code).toBe(ExitCode.Refused);
    expect(harness.stderr()).toContain("already a skillforge suite");
    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("says where to point it when the skill has no evals.json", async () => {
    const project = await makeProject(temp);
    await rm(project.suiteFile);

    const { code, err } = await importEvals(project, []);

    expect(code).toBe(ExitCode.Invalid);
    expect(err).toContain("--from <file>");
    expect(err).toContain("--trigger-set <file>");
  });

  it("refuses when anthropic-evals.json is already there, and changes nothing", async () => {
    const project = await anthropicProject();
    await writeFile(project.movedFile, "{}");
    const before = await tree(project.skillDir);

    const { code, err } = await importEvals(project, []);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain(project.movedFile);
    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("refuses when a case's fixture folder is already there, and changes nothing", async () => {
    const project = await anthropicProject();
    await mkdir(path.join(project.skillDir, "evals", "fixtures", "eval-2"), { recursive: true });
    const before = await tree(project.skillDir);

    const { code, err } = await importEvals(project, []);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain(path.join("fixtures", "eval-2"));
    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("reports an input file that is missing and writes nothing, in a dry run too", async () => {
    const project = await anthropicProject();
    await rm(path.join(project.skillDir, "assets", "regions.txt"));
    const before = await tree(project.skillDir);

    for (const args of [[], ["--dry-run"]]) {
      const { code, out } = await importEvals(project, args);

      expect(code).toBe(ExitCode.Invalid);
      expect(out).toContain("[ANTHROPIC_FILE_MISSING]");
      expect(out).toContain("assets/regions.txt");
      expect(out).toContain("Nothing was written.");
    }
    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("reports evals written for another skill and writes nothing", async () => {
    const project = await anthropicProject({ ...ANTHROPIC, skill_name: "other-skill" });
    const before = await tree(project.skillDir);

    const { code, out } = await importEvals(project, []);

    expect(code).toBe(ExitCode.Invalid);
    expect(out).toContain("[ANTHROPIC_SKILL_NAME]");
    expect(out).toContain("Nothing was written.");
    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("refuses an input file that a link leads out of the skill", async () => {
    const outside = await temp.make("outside");
    await writeFile(path.join(outside, "data.csv"), "secret\n");
    const project = await anthropicProject({
      skill_name: "demo-skill",
      evals: [{ id: 1, prompt: "p", files: ["evals/linked/data.csv"], expectations: ["e"] }],
    });
    expect(await tryLinkDir(outside, path.join(project.skillDir, "evals", "linked"))).toBe(true);
    const before = await readFile(project.suiteFile, "utf8");

    const { code, err } = await importEvals(project, []);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain("evals/linked/data.csv");
    expect(await readFile(project.suiteFile, "utf8")).toBe(before);
    expect(await tree(path.join(project.skillDir, "evals"))).not.toHaveProperty(
      "anthropic-evals.json",
    );
  });

  it("undoes everything it did when the last step fails", async () => {
    const project = await anthropicProject();
    const before = await tree(project.skillDir);

    failures.rename = true;
    try {
      const { code, err } = await importEvals(project, []);
      expect(code).toBe(ExitCode.Failure);
      expect(err).toContain("disk full");
    } finally {
      failures.rename = false;
    }

    expect(await tree(project.skillDir)).toEqual(before);
  });

  it("explains itself with --help and is listed with the other commands", async () => {
    const project = await makeProject(temp);

    const help = await importEvals(project, ["--help"]);
    const harness = cliHarness(project);
    await main(["eval", "--help"], harness.ctx);

    expect(help.code).toBe(ExitCode.Ok);
    expect(help.out).toBe(EVAL_IMPORT_HELP);
    expect(EVAL_IMPORT_HELP).toContain("anthropic-evals.json");
    expect(harness.stdout()).toContain("eval import");
  });

  it("needs exactly one skill folder", async () => {
    const project = await makeProject(temp);
    const harness = cliHarness(project);

    const code = await main(["eval", "import"], harness.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(harness.stderr()).toContain("skillforge eval import <skilldir>");
  });

  it("is what validate and the benchmark commands suggest for Anthropic's evals.json", async () => {
    const project = await anthropicProject();
    const suggestion = `skillforge eval import ${shellPath(project.skillDir)}`;

    const validate = cliHarness(project);
    const validateCode = await main(["validate", "skills/demo-skill"], validate.ctx);
    const evalRun = cliHarness(project);
    const evalRunCode = await main(["eval", "run", "skills/demo-skill", "--dry-run"], evalRun.ctx);

    expect(validateCode).toBe(ExitCode.Invalid);
    expect(validate.stdout()).toContain("SUITE_ANTHROPIC_EVALS");
    expect(validate.stdout()).toContain(suggestion);
    expect(evalRunCode).toBe(ExitCode.Invalid);
    expect(evalRun.stderr()).toContain(suggestion);
    expect(evalRun.loads()).toBe(0);
  });
});
