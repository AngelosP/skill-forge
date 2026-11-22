import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OPTIMIZE_HELP } from "../../src/cli/commands/optimize.ts";
import { main } from "../../src/cli/main.ts";
import { shellPath } from "../../src/cli/options.ts";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { cliHarness } from "../support/cli.ts";
import { ALL_POSITIVE, OPTIMIZE_SUITE, scriptedOptimizer } from "../support/optimize.ts";
import { listDir, makeProject, type Project } from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const NAME = "demo-skill";

/** Optimizes <root>/skills/demo-skill into <root>/better/demo-skill, small enough for the default --max-runs. */
function optimizeArgs(project: Project, extra: string[] = []): string[] {
  return [
    "optimize",
    "description",
    path.join("skills", NAME),
    "--out",
    path.join("better", NAME),
    "--record",
    "record",
    "--sandbox-root",
    project.sandboxRoot,
    "--seed",
    "11",
    "--repeats",
    "1",
    "--iterations",
    "2",
    ...extra,
  ];
}

function outDir(project: Project): string {
  return path.join(project.root, "better", NAME);
}

async function exists(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null)) !== null;
}

describe("skillforge optimize description", () => {
  it("places a winner confirmed on the holdout and leaves the source alone", async () => {
    const project = await makeProject(temp, { suite: OPTIMIZE_SUITE });
    const before = await hashTree(project.skillDir);
    const fake = scriptedOptimizer([{ description: ALL_POSITIVE }]);
    const h = cliHarness(project, { runtime: { script: fake.script } });

    const code = await main(optimizeArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect((await hashTree(project.skillDir)).sha256).toBe(before.sha256);
    const placed = await readFile(path.join(outDir(project), "SKILL.md"), "utf8");
    expect(parseSkillMd(placed).frontmatter?.description).toBe(ALL_POSITIVE);
    expect(await exists(path.join(outDir(project), "evals", "evals.json"))).toBe(true);

    const stdout = h.stdout();
    expect(stdout).toContain("Stopped: perfect.");
    expect(stdout).toMatch(/^ {2}1\. promoted: dev accuracy /m);
    expect(stdout).toContain(`Winner (iteration 1) placed in ${outDir(project)}`);
    expect(stdout).toContain("the winner did at least as well as the original");
    expect(stdout).toContain(
      `skillforge apply ${shellPath(outDir(project))} --to ${shellPath(project.skillDir)}`,
    );
    // Progress names each evaluation, and the record keeps the run.
    expect(h.stderr()).toContain("Benchmark 00-original:");
    expect(h.stderr()).toContain("Benchmark holdout-winner:");
    const [record] = await listDir(path.join(project.root, "record"));
    expect(await exists(path.join(project.root, "record", record ?? "", "optimization.json"))).toBe(
      true,
    );
  });

  it("writes nothing to --out when no description beats the original", async () => {
    const project = await makeProject(temp, { suite: OPTIMIZE_SUITE });
    const fake = scriptedOptimizer([
      { raw: "not json" },
      { raw: "{}" },
      { raw: "[]" },
      { raw: "" },
    ]);
    const h = cliHarness(project, { runtime: { script: fake.script } });

    const code = await main([...optimizeArgs(project), "--json"], h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(await exists(outDir(project))).toBe(false);
    const result = JSON.parse(h.stdout()) as {
      exitCode: number;
      out: string | null;
      optimization: { stop: { reason: string }; winner: unknown; iterations: unknown[] };
    };
    expect(result.exitCode).toBe(ExitCode.Ok);
    expect(result.out).toBeNull();
    expect(result.optimization.stop.reason).toBe("patience");
    expect(result.optimization.winner).toBeNull();
    expect(result.optimization.iterations).toHaveLength(2);
  });

  it("exits 5 on cancellation and does not place the best candidate", async () => {
    const project = await makeProject(temp, { suite: OPTIMIZE_SUITE });
    const controller = new AbortController();
    const fake = scriptedOptimizer([{ description: ALL_POSITIVE }], (description) => {
      if (description === ALL_POSITIVE) controller.abort();
    });
    const h = cliHarness(project, { runtime: { script: fake.script }, signal: controller.signal });

    const code = await main(optimizeArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Incomplete);
    expect(await exists(outDir(project))).toBe(false);
    expect(h.stdout()).toContain("Stopped: cancelled.");
    expect(h.stderr()).toMatch(/^skillforge: .*cancelled/m);
  });

  it("shows the split and the most sessions in a dry run, without loading the runtime", async () => {
    const project = await makeProject(temp, { suite: OPTIMIZE_SUITE });
    const h = cliHarness(project);

    const code = await main([...optimizeArgs(project), "--dry-run", "--json"], h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.loads()).toBe(0);
    const plan = JSON.parse(h.stdout()) as {
      split: { seed: number; train: string[]; dev: string[]; holdout: string[] };
      maxSessions: number;
    };
    expect(plan.split.seed).toBe(11);
    expect([...plan.split.train, ...plan.split.dev, ...plan.split.holdout].toSorted()).toEqual(
      OPTIMIZE_SUITE.cases.map((testCase) => testCase.id).toSorted(),
    );
    // 9 search trials for the original, 2 x (2 proposer sessions + 9 trials), 2 x 3 holdout trials.
    expect(plan.maxSessions).toBe(9 + 2 * (2 + 9) + 2 * 3);
    expect(await exists(path.join(project.root, "record"))).toBe(false);
  });

  it("names the seed to pass when a dry run drew one at random", async () => {
    const project = await makeProject(temp, { suite: OPTIMIZE_SUITE });
    const args = optimizeArgs(project, ["--dry-run"]);
    const unseeded = args.filter((_, i) => args[i] !== "--seed" && args[i - 1] !== "--seed");

    const drawn = cliHarness(project);
    expect(await main(unseeded, drawn.ctx)).toBe(ExitCode.Ok);
    const seed = /seed (\d+): /.exec(drawn.stdout())?.[1];
    expect(drawn.stdout()).toContain(`(drawn at random; pass --seed ${seed} to run this split)`);

    const given = cliHarness(project);
    expect(await main(args, given.ctx)).toBe(ExitCode.Ok);
    expect(given.stdout()).toContain("seed 11: ");
    expect(given.stdout()).not.toContain("drawn at random");
  });

  it.each([
    {
      why: "a plan larger than --max-runs",
      extra: ["--repeats", "3"],
      message: "pass --max-runs",
    },
    {
      why: "a record inside the skill",
      extra: ["--record", path.join("skills", NAME, "record")],
      message: "--record",
    },
    { why: "a bad --time-limit", extra: ["--time-limit", "0"], message: "--time-limit" },
  ])("refuses $why before anything starts", async ({ extra, message }) => {
    const project = await makeProject(temp, { suite: OPTIMIZE_SUITE });
    const h = cliHarness(project);

    const code = await main([...optimizeArgs(project), ...extra], h.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain(message);
    expect(h.loads()).toBe(0);
  });

  it("refuses a suite with too few trigger cases of a kind", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    const code = await main([...optimizeArgs(project), "--dry-run"], h.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain("at least 3 of each");
    expect(h.loads()).toBe(0);
  });

  it("prints its help, and is listed under the optimize group", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project);
    expect(await main(["optimize", "description", "--help"], h.ctx)).toBe(ExitCode.Ok);
    expect(h.stdout()).toBe(OPTIMIZE_HELP);

    const group = cliHarness(project);
    expect(await main(["optimize", "--help"], group.ctx)).toBe(ExitCode.Ok);
    expect(group.stdout()).toContain("optimize description");
  });
});
