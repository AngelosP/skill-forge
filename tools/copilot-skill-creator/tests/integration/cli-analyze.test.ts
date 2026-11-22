import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ANALYZE_HELP } from "../../src/cli/commands/analyze.ts";
import { main } from "../../src/cli/main.ts";
import { executeBenchmark } from "../../src/evals/executor.ts";
import type { Analysis } from "../../src/improve/analysis.ts";
import { readFinalAnswer } from "../../src/improve/analysis.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { produceBenchmark } from "../support/benchmark.ts";
import { cliHarness } from "../support/cli.ts";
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

/** Uses the skill and writes a report whose total is wrong, so one check fails every time. */
const wrongTotal: FakeScript = async (ctx) => {
  ctx.usage();
  ctx.invokeSkill("demo-skill");
  await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: 0 }));
  ctx.assistantSays("I counted no rows, so the total is 0.");
  return undefined;
};

/** Never uses the skill, so the positive trigger case is missed. */
const neverInvokes: FakeScript = async (ctx) => {
  ctx.usage();
  ctx.assistantSays("ok");
  return undefined;
};

async function analyze(project: Project, args: string[]) {
  const harness = cliHarness(project);
  const code = await main(["analyze", ...args], harness.ctx);
  return { code, out: harness.stdout(), err: harness.stderr(), loads: harness.loads() };
}

const failingEvaluation = () =>
  produceBenchmark(temp, {
    script: wrongTotal,
    options: { arms: ["with_skill"], repeats: 2, selection: { caseIds: ["exec-1"], tags: [] } },
  });

describe("skillforge analyze", () => {
  it("explains a failing case from the record alone, and changes nothing", async () => {
    const { project, runDir } = await failingEvaluation();
    const before = await listDir(runDir);

    const { code, out, err, loads } = await analyze(project, [runDir]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(loads).toBe(0);
    expect(out).toMatch(/^Analysis of benchmark .+: demo-skill \(evaluation\)\n/);
    expect(out).toContain("exec-1  needs-judgement");
    expect(out).toContain("total-is-two (2 of 2)");
    expect(out).toContain("Prompt: Produce the demo report from data.csv.");
    expect(out).toContain("cases/exec-1/with_skill/");
    expect(out).toContain("skillforge improve");
    expect(await listDir(runDir)).toEqual(before);
  });

  it("prints the analysis as JSON, and the final answers can be read back", async () => {
    const { project, runDir } = await failingEvaluation();

    const { code, out, err } = await analyze(project, [runDir, "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    const analysis = JSON.parse(out) as Analysis;
    expect(analysis.schemaVersion).toBe(1);
    expect(analysis.skill).toBe("demo-skill");
    expect(analysis.findings.map((f) => [f.caseId, f.cause, f.evidence.length])).toEqual([
      ["exec-1", "needs-judgement", 2],
    ]);
    expect(analysis.suggestions.map((s) => s.action)).toEqual(["improve"]);
    expect(await readFinalAnswer(runDir, { evalId: "exec-1", arm: "with_skill", trial: 1 })).toBe(
      "I counted no rows, so the total is 0.",
    );
    expect(
      await readFinalAnswer(runDir, { evalId: "exec-1", arm: "with_skill", trial: 9 }),
    ).toBeNull();
  });

  it("points a missed trigger case at the description optimizer", async () => {
    const { project, runDir } = await produceBenchmark(temp, {
      script: neverInvokes,
      options: { kind: "trigger", arms: ["with_skill"], repeats: 1 },
    });

    const { code, out, err } = await analyze(project, [runDir]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(out).toContain("(trigger test)");
    expect(out).toContain("t-pos  nonactivation");
    expect(out).not.toContain("t-neg  ");
    expect(out).toContain("skillforge optimize description");
  });

  it("reports a bundled file the skill links to but does not have", async () => {
    const project = await makeProject(temp);
    await writeFile(
      path.join(project.skillDir, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Use when the user asks for a demo report built from a CSV export.\n---\n# Demo\n\nFollow the rules in references/rules.md and write report.json.\n",
    );
    const skill = await loadSkill(project.skillDir);
    const { runner } = fakeRuntime({ script: wrongTotal });
    const result = await executeBenchmark(
      executeOptions(project, {
        skill,
        arms: ["with_skill"],
        selection: { caseIds: ["exec-1"], tags: [] },
      }),
      executeDeps(project, runner),
    );

    const { code, out, err } = await analyze(project, [result.runDir, "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    const analysis = JSON.parse(out) as Analysis;
    expect(analysis.skillFindings).toHaveLength(1);
    expect(analysis.skillFindings[0]).toMatchObject({
      code: "RESOURCE_MISSING",
      severity: "warning",
      file: "SKILL.md",
    });
    expect(analysis.skillFindings[0]?.message).toContain("references/rules.md");
    expect(analysis.suggestions.map((s) => s.action)).toEqual(["improve"]);
  });

  it("says when every case passed", async () => {
    const { project, runDir } = await produceBenchmark(temp, {
      script: async (ctx) => {
        ctx.usage();
        ctx.invokeSkill("demo-skill");
        await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: 2 }));
        ctx.assistantSays("Done.");
        return undefined;
      },
      options: { arms: ["with_skill"], selection: { caseIds: ["exec-1"], tags: [] } },
    });

    const { code, out } = await analyze(project, [runDir]);

    expect(code).toBe(ExitCode.Ok);
    expect(out).toContain("Every case passed in every scored trial.");
    expect(out).not.toContain("Next steps");
  });

  it("shows its help, and rejects a missing or wrong folder", async () => {
    const project = await makeProject(temp);
    const help = await analyze(project, ["--help"]);
    expect(help.code).toBe(ExitCode.Ok);
    expect(help.out).toBe(ANALYZE_HELP);

    const none = await analyze(project, []);
    expect(none.code).toBe(ExitCode.Usage);
    expect(none.err).toContain("skillforge analyze <run-dir>");

    const missing = await analyze(project, [path.join(project.root, "nowhere")]);
    expect(missing.code).toBe(ExitCode.Invalid);

    const notBenchmark = await analyze(project, [project.skillDir]);
    expect(notBenchmark.code).toBe(ExitCode.Invalid);
    expect(notBenchmark.err).toContain("not a benchmark folder");
  });
});
