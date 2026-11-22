import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMPARE_HELP } from "../../src/cli/commands/compare.ts";
import { main } from "../../src/cli/main.ts";
import { CASES_DIR } from "../../src/evals/artifacts.ts";
import type { BenchmarkComparison } from "../../src/evals/compare.ts";
import { type ExecuteOptions, executeBenchmark } from "../../src/evals/executor.ts";
import { loadSuite } from "../../src/evals/suite.ts";
import { SKILL_SNAPSHOT_DIR } from "../../src/schemas/run.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { type CliHarnessOptions, cliHarness } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import {
  executeDeps,
  executeOptions,
  fakeRuntime,
  listDir,
  makeProject,
  type Project,
} from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());

/** Uses the skill and writes a report whose total is wrong. */
const wrongTotal: FakeScript = async (ctx) => {
  ctx.usage();
  ctx.invokeSkill("demo-skill");
  await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: 0 }));
  ctx.assistantSays("The total is 0.");
  return undefined;
};

/** Uses the skill and writes the right total. */
const rightTotal: FakeScript = async (ctx) => {
  ctx.usage();
  ctx.invokeSkill("demo-skill");
  await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: 2 }));
  ctx.assistantSays("The total is 2.");
  return undefined;
};

const neverInvokes: FakeScript = async (ctx) => {
  ctx.usage();
  ctx.assistantSays("ok");
  return undefined;
};

const EXEC_ONLY: Partial<ExecuteOptions> = {
  arms: ["with_skill"],
  repeats: 2,
  selection: { caseIds: ["exec-1"], tags: [] },
};

const CLEARER_SKILL_MD = `---
name: demo-skill
description: Builds the demo report from a CSV export. Use when asked for the demo report.
---
# Demo

Read data.csv and write report.json. Set total to the number of data rows, not counting the header.
`;

async function runOnce(
  project: Project,
  script: FakeScript,
  options: Partial<ExecuteOptions>,
): Promise<string> {
  const { runner } = fakeRuntime({ script });
  const result = await executeBenchmark(
    executeOptions(project, options),
    executeDeps(project, runner),
  );
  return result.runDir;
}

interface Pair {
  project: Project;
  beforeDir: string;
  afterDir: string;
}

/**
 * Runs the suite, changes the skill (and with `changeFixture`, the fixture), and runs it again:
 * the before run fails its check and the after run passes it.
 */
async function beforeAndAfter(
  options: Partial<ExecuteOptions> = EXEC_ONLY,
  scripts: { before: FakeScript; after: FakeScript } = { before: wrongTotal, after: rightTotal },
  changeFixture = false,
): Promise<Pair> {
  const project = await makeProject(temp);
  const beforeDir = await runOnce(project, scripts.before, options);
  await writeFile(path.join(project.skillDir, "SKILL.md"), CLEARER_SKILL_MD);
  if (changeFixture) {
    await writeFile(path.join(project.fixtureDir, "data.csv"), "sku,qty\nA,1\nB,2\nC,3\n");
  }
  const afterDir = await runOnce(project, scripts.after, {
    ...options,
    skill: await loadSkill(project.skillDir),
    suite: await loadSuite(project.suiteFile, { skillName: "demo-skill" }),
  });
  return { project, beforeDir, afterDir };
}

async function compare(project: Project, args: string[], options: CliHarnessOptions = {}) {
  const harness = cliHarness(project, options);
  const code = await main(["compare", ...args], harness.ctx);
  return {
    code,
    out: harness.stdout(),
    err: harness.stderr(),
    loads: harness.loads(),
    opened: harness.opened(),
  };
}

describe("skillforge compare", () => {
  let pair: Pair;
  beforeAll(async () => {
    pair = await beforeAndAfter();
  });

  it("compares an evaluation before and after a change to the skill, and changes neither run", async () => {
    const { project, beforeDir, afterDir } = pair;
    const listed = { before: await listDir(beforeDir), after: await listDir(afterDir) };

    const { code, out, err, loads } = await compare(project, [beforeDir, afterDir]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(loads).toBe(0);
    expect(out).toMatch(/^Skillforge comparison of two A\/B evaluations: demo-skill\n/);
    expect(out).toContain("What changed in the skill");
    expect(out).toContain("SKILL.md");
    expect(out).toContain("Results (only cases that are the same task in both runs)");
    expect(out).toContain("exec-1");
    expect(out).not.toContain("\nComparison\n");
    expect(await listDir(beforeDir)).toEqual(listed.before);
    expect(await listDir(afterDir)).toEqual(listed.after);
  });

  it("prints the comparison as JSON", async () => {
    const { project, beforeDir, afterDir } = pair;

    const { code, out, err } = await compare(project, [beforeDir, afterDir, "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    const json = JSON.parse(out) as BenchmarkComparison & { outputFiles: unknown };
    expect(json).toMatchObject({
      schemaVersion: 1,
      kind: "eval",
      outputFiles: null,
      trigger: null,
    });
    expect(json.before.runDir).toBe(beforeDir);
    expect(json.after.runDir).toBe(afterDir);
    expect(json.after.skill.description).toBe(
      "Builds the demo report from a CSV export. Use when asked for the demo report.",
    );
    expect(json.skill.sameFiles).toBe(false);
    expect(json.skill.description.changed).toBe(true);
    expect(json.skill.files?.changes).toEqual([
      expect.objectContaining({ path: "SKILL.md", status: "modified" }),
    ]);
    expect(json.execution?.shared).toMatchObject({
      cases: 1,
      scoredInBoth: 1,
      before: { scored: 2, passed: 0 },
      after: { scored: 2, passed: 2 },
      direction: "higher",
      better: ["exec-1"],
      fixed: ["exec-1"],
      broken: [],
    });
    const codes = json.caveats.map((c) => c.code);
    expect(codes).not.toContain("SAME_SKILL");
    expect(codes).not.toContain("TASKS_CHANGED");
    expect(codes).toContain("LOW_REPEATS");
  });

  it("does not describe a missing snapshot definition as a change made to the skill", async () => {
    const { project, beforeDir, afterDir } = await beforeAndAfter();
    await unlink(path.join(beforeDir, SKILL_SNAPSHOT_DIR, project.skill.name, "SKILL.md"));

    const { code, out, err } = await compare(project, [beforeDir, afterDir, "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    const json = JSON.parse(out) as BenchmarkComparison;
    expect(json.skill.files).toBeNull();
    expect(json.skill.filesProblem).toMatch(/snapshot|SKILL\.md/i);
    expect(json.execution?.shared.scoredInBoth).toBe(1);
  });

  it("writes compare.json, compare.md and compare.html with --out, opens the page, and never overwrites them", async () => {
    const { project, beforeDir, afterDir } = pair;
    const out = path.join(project.root, "comparisons", "first");

    const first = await compare(project, [beforeDir, afterDir, "--out", out, "--open"]);

    expect(first.code, first.err).toBe(ExitCode.Ok);
    expect(await listDir(out)).toEqual(["compare.html", "compare.json", "compare.md"]);
    const html = path.join(out, "compare.html");
    expect(first.opened).toEqual([html]);
    expect(first.out).toContain("\nComparison\n");
    expect(first.out).toContain(html);
    const json = JSON.parse(await readFile(path.join(out, "compare.json"), "utf8"));
    expect(json).toMatchObject({ schemaVersion: 1, kind: "eval" });
    expect(json).not.toHaveProperty("outputFiles");
    expect(await readFile(path.join(out, "compare.md"), "utf8")).toMatch(
      /^# Skillforge comparison: demo-skill/,
    );
    const page = await readFile(html, "utf8");
    expect(page).toContain("Content-Security-Policy");
    expect(page).not.toMatch(/<script/i);

    const written = await readFile(path.join(out, "compare.json"), "utf8");
    const again = await compare(project, [beforeDir, afterDir, "--out", out]);
    expect(again.code).toBe(ExitCode.Refused);
    expect(again.err).toContain("not empty");
    expect(await readFile(path.join(out, "compare.json"), "utf8")).toBe(written);
  });

  it("writes into an existing empty folder, and still succeeds when the page cannot be opened", async () => {
    const { project, beforeDir, afterDir } = pair;
    const out = path.join(project.root, "comparisons", "empty");
    await mkdir(out, { recursive: true });

    const {
      code,
      err,
      out: printed,
    } = await compare(project, [beforeDir, afterDir, "--out", out, "--open"], {
      open: async () => {
        throw new Error("no browser here");
      },
    });

    expect(code, err).toBe(ExitCode.Ok);
    expect(printed).toContain("Skillforge comparison");
    expect(err).toContain("warning: could not open the comparison (no browser here)");
    expect(await listDir(out)).toEqual(["compare.html", "compare.json", "compare.md"]);
  });

  it("refuses to write inside a run's recorded trials, and writes nothing there", async () => {
    const { project, beforeDir, afterDir } = pair;
    const listed = await listDir(afterDir);
    const inside = path.join(afterDir, CASES_DIR, "comparison");

    const { code, err } = await compare(project, [beforeDir, afterDir, "--out", inside]);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain(`inside ${CASES_DIR}/`);
    expect(await listDir(afterDir)).toEqual(listed);
  });

  it("rejects anything but two different benchmark folders", async () => {
    const { project, beforeDir, afterDir } = pair;
    const help = await compare(project, ["--help"]);
    expect(help.code).toBe(ExitCode.Ok);
    expect(help.out).toBe(COMPARE_HELP);

    const none = await compare(project, []);
    expect(none.code).toBe(ExitCode.Usage);
    expect(none.err).toContain("skillforge compare <before-run> <after-run>");
    expect((await compare(project, [beforeDir])).code).toBe(ExitCode.Usage);
    expect((await compare(project, [beforeDir, afterDir, afterDir])).code).toBe(ExitCode.Usage);

    const twice = await compare(project, [beforeDir, `${beforeDir}${path.sep}`]);
    expect(twice.code).toBe(ExitCode.Usage);
    expect(twice.err).toContain("Both arguments name");

    const openOnly = await compare(project, [beforeDir, afterDir, "--open"]);
    expect(openOnly.code).toBe(ExitCode.Usage);
    expect(openOnly.err).toContain("--out");
    expect((await compare(project, [beforeDir, afterDir, "--out", ""])).code).toBe(ExitCode.Usage);
    const file = path.join(project.root, "a-file.txt");
    await writeFile(file, "x");
    const outFile = await compare(project, [beforeDir, afterDir, "--out", file]);
    expect(outFile.code).toBe(ExitCode.Usage);
    expect(outFile.err).toContain("is not a folder");

    const missing = await compare(project, [beforeDir, path.join(project.root, "nowhere")]);
    expect(missing.code).toBe(ExitCode.Invalid);
    const notBenchmark = await compare(project, [beforeDir, project.skillDir]);
    expect(notBenchmark.code).toBe(ExitCode.Invalid);
    expect(notBenchmark.err).toContain("not a benchmark folder");
  });

  it("refuses to compare a trigger test with an evaluation", async () => {
    const { project, beforeDir } = pair;
    const triggerDir = await runOnce(project, rightTotal, {
      kind: "trigger",
      arms: ["with_skill"],
    });

    const { code, err } = await compare(project, [beforeDir, triggerDir]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain("compare two runs of the same kind");
  });

  it("compares two trigger tests", async () => {
    const { project, beforeDir, afterDir } = await beforeAndAfter(
      { kind: "trigger", arms: ["with_skill"], repeats: 1 },
      { before: neverInvokes, after: rightTotal },
    );

    const { code, out, err } = await compare(project, [beforeDir, afterDir, "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    const json = JSON.parse(out) as BenchmarkComparison;
    expect(json.kind).toBe("trigger");
    expect(json.execution).toBeNull();
    const cases = json.trigger?.cases.map((c) => [c.caseId, c.change]);
    expect(cases).toEqual([
      ["t-pos", "better"],
      ["t-neg", "worse"],
    ]);
    expect(json.trigger?.recall).toEqual({ before: 0, after: 1, delta: 1 });

    const text = await compare(project, [beforeDir, afterDir]);
    expect(text.out).toMatch(/^Skillforge comparison of two trigger tests: demo-skill\n/);
  });

  it("leaves a case out of the results when its fixture changed between the runs", async () => {
    const { project, beforeDir, afterDir } = await beforeAndAfter(
      EXEC_ONLY,
      { before: wrongTotal, after: rightTotal },
      true,
    );

    const { code, out, err } = await compare(project, [beforeDir, afterDir, "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    const json = JSON.parse(out) as BenchmarkComparison;
    expect(json.execution?.cases).toEqual([
      expect.objectContaining({ caseId: "exec-1", change: "task-changed" }),
    ]);
    expect(json.execution?.cases[0]?.taskChange).toMatch(/fixture/i);
    expect(json.execution?.shared).toMatchObject({ cases: 0, scoredInBoth: 0, direction: null });
    const codes = json.caveats.map((c) => c.code);
    expect(codes).toContain("TASKS_CHANGED");
    expect(codes).toContain("NO_SHARED_CASES");

    const text = await compare(project, [beforeDir, afterDir]);
    expect(text.out).toContain("different task");
  });
});
