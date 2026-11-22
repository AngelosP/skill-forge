import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type OptimizeDeps,
  type OptimizeResult,
  type OptimizeSettings,
  optimizeDescription,
} from "../../src/optimize/optimizer.ts";
import { type QuerySplit, splitTriggerCases } from "../../src/optimize/split.ts";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import {
  ALL_POSITIVE,
  KEYWORDS,
  OPTIMIZE_SUITE,
  type Scripted,
  scriptedOptimizer as scripted,
} from "../support/optimize.ts";
import {
  DEMO_MODEL,
  executeDeps,
  fakeRuntime,
  listDir,
  makeProject,
  type Project,
} from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const SEED = 11;
const SUITE = OPTIMIZE_SUITE;

function settings(project: Project, overrides: Partial<OptimizeSettings> = {}): OptimizeSettings {
  return {
    model: DEMO_MODEL,
    repeats: 1,
    iterations: 3,
    seed: SEED,
    concurrency: 2,
    trialTimeoutMs: 5_000,
    sessionTimeoutMs: 5_000,
    maxRuns: 500,
    sandboxRoot: project.sandboxRoot,
    timeLimitMs: null,
    ...overrides,
  };
}

async function optimize(
  project: Project,
  fake: Scripted,
  overrides: Partial<OptimizeSettings> = {},
  extraDeps: Partial<OptimizeDeps> = {},
): Promise<OptimizeResult> {
  const { runner } = fakeRuntime({ script: fake.script });
  // A benchmark's progress callback takes events; the optimizer's takes lines of text.
  const { onProgress: _events, ...base } = executeDeps(project, runner);
  return optimizeDescription(
    {
      sourceDir: project.skillDir,
      name: "demo-skill",
      suite: project.suite,
      recordBase: path.join(project.root, "optimize"),
      settings: settings(project, overrides),
    },
    { ...base, ...extraDeps },
  );
}

function splitOf(project: Project): QuerySplit {
  return splitTriggerCases(project.suite.triggerCases, SEED);
}

function promptsOf(project: Project, ids: readonly string[]): string[] {
  return project.suite.triggerCases
    .filter((testCase) => ids.includes(testCase.id))
    .map((testCase) => testCase.prompt);
}

/** A description that names the positive keywords among these case ids, and nothing else. */
function describing(ids: readonly string[]): string {
  const keywords = ids.filter((id) => id.startsWith("pos-")).map((id) => id.slice(4));
  return `Use for the ${keywords.join(", ")} demo reports built from a CSV export.`;
}

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) found.push(path.join(entry.parentPath, entry.name));
  }
  return found;
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

describe("optimizeDescription", () => {
  it("promotes a better description, checks it on the holdout, and keeps the holdout from the proposer", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    const fake = scripted([{ description: ALL_POSITIVE, rationale: "Name every report kind." }]);
    const result = await optimize(project, fake);

    expect(result.error).toBeNull();
    expect(result.record.stop.reason).toBe("perfect");
    expect(result.record.iterations).toHaveLength(1);
    const [first] = result.record.iterations;
    expect(first?.outcome).toBe("promoted");
    expect(first?.rationale).toBe("Name every report kind.");
    expect(result.record.winner).toMatchObject({ iteration: 1, description: ALL_POSITIVE });
    expect(result.winner?.description).toBe(ALL_POSITIVE);

    // The holdout ran once for each, and the winner did at least as well.
    expect(result.record.holdout?.confirms).toBe(true);
    expect(await listDir(path.join(result.dir, "benchmarks"))).toEqual([
      "00-original",
      "01-candidate",
      "holdout-original",
      "holdout-winner",
    ]);
    const grades = (await filesUnder(path.join(result.dir, "benchmarks"))).filter(
      (file) => path.basename(file) === "grading.json",
    );
    expect(grades.length).toBeGreaterThan(0);
    for (const file of grades) expect((await readJson(file)).rule, file).toBe("first-tool");

    // The candidate differs from the source in its description and nothing else.
    const winnerDir = result.winner?.dir ?? "";
    const skillMd = await readFile(path.join(winnerDir, "SKILL.md"), "utf8");
    expect(parseSkillMd(skillMd).frontmatter?.description).toBe(ALL_POSITIVE);
    const others = async (dir: string) =>
      (await hashTree(dir)).files
        .filter((file) => file.relativePath !== "SKILL.md")
        .map((file) => `${file.relativePath} ${file.sha256}`);
    const carried = await others(winnerDir);
    expect(carried).toEqual(await others(project.skillDir));
    expect(carried.some((line) => line.startsWith("evals/evals.json "))).toBe(true);

    // The proposer saw train requests, and no dev or holdout request anywhere.
    const split = splitOf(project);
    const hidden = promptsOf(project, [...split.dev, ...split.holdout]);
    const shown = promptsOf(project, split.train);
    expect(fake.proposerPrompts).toHaveLength(1);
    expect(shown.some((prompt) => fake.proposerPrompts[0]?.includes(prompt))).toBe(true);
    for (const prompt of hidden) {
      for (const proposerPrompt of fake.proposerPrompts)
        expect(proposerPrompt).not.toContain(prompt);
    }
    for (const file of await filesUnder(path.join(result.dir, "proposals"))) {
      const text = await readFile(file, "utf8");
      for (const prompt of hidden) expect(text, file).not.toContain(prompt);
    }

    // The record is complete and its report was rendered.
    const saved = await readJson(path.join(result.dir, "optimization.json"));
    expect(saved).toMatchObject({
      schemaVersion: 1,
      skill: "demo-skill",
      split: { seed: SEED, train: split.train, dev: split.dev, holdout: split.holdout },
      stop: { reason: "perfect" },
    });
    // Paths in the record are relative to it, so it holds no folder of this machine.
    const escaped = (dir: string) => JSON.stringify(dir).slice(1, -1);
    expect(JSON.stringify(saved)).not.toContain(escaped(project.root));
    expect(JSON.stringify(saved)).not.toContain(escaped(project.home));
    const report = await readFile(path.join(result.dir, "report.md"), "utf8");
    expect(report).toContain(ALL_POSITIVE);
    expect(report).toContain("holdout");
  });

  it("refuses a candidate that buys accuracy with false positives, and stops when nothing improves", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    const split = splitOf(project);
    const devNegative = split.dev.find((id) => id.startsWith("neg-"))?.slice(4) ?? "";
    expect(devNegative).not.toBe("");
    const greedy = `${ALL_POSITIVE} Also for ${devNegative} trips.`;
    const everything = `Use for anything about ${KEYWORDS.join(", ")}.`;
    const fake = scripted([
      { description: project.skill.description },
      { description: greedy },
      { description: everything },
    ]);
    const result = await optimize(project, fake);

    expect(result.error).toBeNull();
    expect(result.record.stop.reason).toBe("patience");
    expect(result.record.stop.message).toMatch(
      /^The last 2 candidates did not beat the dev accuracy of the original description, \d+ of \d+\.$/,
    );
    expect(result.record.iterations.map((iteration) => iteration.outcome)).toEqual([
      "not-promoted",
      "not-promoted",
    ]);
    expect(result.record.iterations[0]?.reason).toContain("false positive");
    // The first proposal repeated the current description, so a repair session asked again.
    expect(result.record.iterations[0]?.sessions).toBe(2);
    expect(fake.proposerPrompts[1]).toContain("already been tried");
    // The second iteration still improves on the original, and is shown the rejected attempt.
    expect(fake.proposerPrompts[2]).toContain(greedy);
    expect(result.record.winner).toBeNull();
    expect(result.winner).toBeNull();
    expect(result.record.holdout).toBeNull();
    expect(await listDir(path.join(result.dir, "benchmarks"))).toEqual([
      "00-original",
      "01-candidate",
      "02-candidate",
    ]);
  });

  it("counts an unusable or failed proposal as an iteration without promotion", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    const fake = scripted(["hang", { raw: "not json" }, { raw: "{}" }]);
    const result = await optimize(project, fake, { sessionTimeoutMs: 300 });

    expect(result.error).toBeNull();
    expect(result.record.stop.reason).toBe("patience");
    expect(result.record.iterations.map((iteration) => iteration.outcome)).toEqual([
      "no-proposal",
      "no-proposal",
    ]);
    expect(result.record.iterations[0]?.reason).toMatch(/time/i);
    expect(result.record.iterations[1]?.sessions).toBe(2);
    expect(await listDir(path.join(result.dir, "benchmarks"))).toEqual(["00-original"]);
    expect(await listDir(path.join(result.dir, "candidates"))).toEqual([]);
  });

  it("stops before proposing anything when the original is already right on train and dev", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    const skillMd = path.join(project.skillDir, "SKILL.md");
    const text = await readFile(skillMd, "utf8");
    await writeFile(skillMd, text.replace(/^description: .*$/m, `description: ${ALL_POSITIVE}`));
    const fake = scripted([]);
    const result = await optimize(project, fake);

    expect(result.record.stop.reason).toBe("perfect");
    expect(result.record.iterations).toEqual([]);
    expect(fake.proposerPrompts).toEqual([]);
    expect(result.record.holdout).toBeNull();
    expect(result.winner).toBeNull();
  });

  it("stops before proposing anything when the original is right on dev but not on train", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    const devOnly = describing(splitOf(project).dev);
    const skillMd = path.join(project.skillDir, "SKILL.md");
    const text = await readFile(skillMd, "utf8");
    await writeFile(skillMd, text.replace(/^description: .*$/m, `description: ${devOnly}`));
    const fake = scripted([]);
    const result = await optimize(project, fake);

    expect(result.record.stop.reason).toBe("dev-perfect");
    expect(result.record.stop.message).toContain("no iteration could win");
    expect(result.record.iterations).toEqual([]);
    expect(fake.proposerPrompts).toEqual([]);
    expect(result.record.holdout).toBeNull();
    expect(result.winner).toBeNull();
  });

  it("stops once a promoted description is right on dev, and still checks it on the holdout", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    const devOnly = describing(splitOf(project).dev);
    const fake = scripted([{ description: devOnly }, { description: ALL_POSITIVE }]);
    const result = await optimize(project, fake);

    expect(result.record.stop.reason).toBe("dev-perfect");
    expect(result.record.stop.message).toContain("iteration 1");
    expect(result.record.iterations.map((iteration) => iteration.outcome)).toEqual(["promoted"]);
    expect(fake.proposerPrompts).toHaveLength(1);
    expect(result.record.holdout).not.toBeNull();
    expect(result.winner?.description).toBe(devOnly);
  });

  it("stops starting iterations once the time limit has passed", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1) + 600_000 * tick++);
    const fake = scripted([{ description: ALL_POSITIVE }]);
    const result = await optimize(project, fake, { timeLimitMs: 60_000 }, { now });

    expect(result.record.stop.reason).toBe("time");
    expect(result.record.iterations).toEqual([]);
    expect(fake.proposerPrompts).toEqual([]);
  });

  it("on cancellation keeps the record, skips the holdout and offers no winner", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    const controller = new AbortController();
    const fake = scripted([{ description: ALL_POSITIVE }], (description) => {
      if (description === ALL_POSITIVE) controller.abort();
    });
    const result = await optimize(project, fake, { concurrency: 1 }, { signal: controller.signal });

    expect(result.record.stop.reason).toBe("cancelled");
    expect(result.error?.code).toBe("CANCELLED");
    expect(result.winner).toBeNull();
    expect(result.record.holdout).toBeNull();
    expect(await listDir(path.join(result.dir, "benchmarks"))).toEqual([
      "00-original",
      "01-candidate",
    ]);
    const saved = await readJson(path.join(result.dir, "optimization.json"));
    expect(saved).toMatchObject({ stop: { reason: "cancelled" } });
  });

  it("stops when the original cannot be scored on every dev case", async () => {
    const project = await makeProject(temp, { suite: SUITE });
    const brokenId = splitOf(project).dev[0] ?? "";
    const [broken] = promptsOf(project, [brokenId]);
    const fake = scripted([], (_description, prompt) => {
      if (prompt === broken) throw new Error("the runtime fell over");
    });
    const result = await optimize(project, fake);

    expect(result.record.stop.reason).toBe("unscored");
    expect(result.record.stop.message).toContain(brokenId);
    expect(result.record.iterations).toEqual([]);
    expect(fake.proposerPrompts).toEqual([]);
  });
});
