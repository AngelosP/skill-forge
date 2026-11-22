import { summarizeBenchmark, type TrialResult } from "../../src/evals/analytics.ts";
import type { LoadedBenchmark } from "../../src/evals/artifacts.ts";
import {
  type BenchmarkComparison,
  type CompareInput,
  compareBenchmarks,
  type RunToCompare,
} from "../../src/evals/compare.ts";
import type { Arm, Manifest } from "../../src/schemas/run.ts";
import type { SuiteCase } from "../../src/schemas/suite.ts";
import type { TreeDiff } from "../../src/skills/diff.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { execTrial, HASH_A, HASH_C, makeManifest, makeSuite, planOf, SKILL } from "./records.ts";

/** Two benchmarks of one skill, before and after an edit, built in memory for `compareBenchmarks`. */

export const BEFORE_ID = "2026-11-15-demo-skill-before";
export const AFTER_ID = "2026-11-16-demo-skill-after";
export const AT = "2026-11-16T12:00:00.000Z";
export const AFTER_SKILL = {
  name: SKILL,
  skillMdSha256: "e".repeat(64),
  snapshotSha256: "d".repeat(64),
  snapshotDir: "candidate.snapshot" as const,
};

export interface RunSetup {
  cases: SuiteCase[];
  arms?: Arm[];
  repeats?: number;
  /** Whether a with-skill trial passes; baseline trials always fail. Every trial passes by default. */
  passes?: (evalId: string, trial: number) => boolean;
  /** Replaces the default trial; null leaves the trial unrecorded. */
  trial?: (evalId: string, arm: Arm, trial: number) => TrialResult | null;
  manifest?: Partial<Manifest>;
  description?: string | null;
  warnings?: string[];
  interrupted?: string[];
}

export function runOf(benchmarkId: string, setup: RunSetup): RunToCompare {
  const arms = setup.arms ?? ["with_skill", "without_skill"];
  const repeats = setup.repeats ?? 3;
  const suite = makeSuite(setup.cases);
  const plan = planOf(suite.cases, arms, repeats);
  const make =
    setup.trial ??
    ((evalId: string, arm: Arm, trial: number) =>
      execTrial({
        evalId,
        arm,
        trial,
        passed: arm === "with_skill" && (setup.passes?.(evalId, trial) ?? true),
      }));
  const trials = plan.flatMap((entry) => {
    const made = make(entry.evalId, entry.arm, entry.trial);
    return made === null ? [] : [{ ...made, run: { ...made.run, benchmarkId } }];
  });
  const manifest = makeManifest({
    benchmarkId,
    plan,
    arms,
    repeats,
    suite: {
      id: suite.id ?? SKILL,
      sha256: sha256Hex(JSON.stringify(suite)),
      snapshotFile: "suite.snapshot.json",
    },
    ...setup.manifest,
  });
  const loaded: LoadedBenchmark = {
    dir: `C:/runs/${benchmarkId}`,
    manifest,
    suite,
    trials,
    comparisons: [],
    interrupted: setup.interrupted ?? [],
    warnings: setup.warnings ?? [],
  };
  return {
    loaded,
    summary: summarizeBenchmark({ manifest, suite, trials, generatedAt: AT }),
    description:
      setup.description === undefined
        ? "Use when the user asks for a demo report."
        : setup.description,
  };
}

export const beforeRun = (setup: RunSetup): RunToCompare => runOf(BEFORE_ID, setup);
export const afterRun = (setup: RunSetup): RunToCompare =>
  runOf(AFTER_ID, {
    ...setup,
    manifest: { createdAt: "2026-11-16T09:00:00.000Z", skill: AFTER_SKILL, ...setup.manifest },
  });

export const SKILL_MD_CHANGED: TreeDiff = {
  before: "C:/runs/before/candidate.snapshot/demo-skill",
  after: "C:/runs/after/candidate.snapshot/demo-skill",
  identical: false,
  counts: { added: 1, removed: 0, modified: 1, unchanged: 2 },
  changes: [
    {
      path: "SKILL.md",
      status: "modified",
      toolSide: false,
      before: { sha256: HASH_A, bytes: 120 },
      after: { sha256: HASH_C, bytes: 140 },
      content: { kind: "text", added: 2, removed: 1, hunks: [], notes: [] },
    },
    {
      path: "evals/evals.json",
      status: "added",
      toolSide: true,
      before: null,
      after: { sha256: HASH_A, bytes: 300 },
      content: { kind: "text", added: 12, removed: 0, hunks: [], notes: [] },
    },
  ],
};

export function compareRuns(
  a: RunToCompare,
  b: RunToCompare,
  files: CompareInput["files"] = SKILL_MD_CHANGED,
): BenchmarkComparison {
  return compareBenchmarks({ before: a, after: b, files, generatedAt: AT });
}
