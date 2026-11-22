import type { TrialResult } from "../../src/evals/analytics.ts";
import type { LoadedBenchmark } from "../../src/evals/artifacts.ts";
import {
  ARTIFACT_SCHEMA_VERSION,
  type Arm,
  BASELINE_SNAPSHOT_DIR,
  type ExecutionGrading,
  type Manifest,
  type RunRecord,
  SKILL_SNAPSHOT_DIR,
  TRIGGER_RULE,
  type TriggerGrading,
  type TriggerOutcome,
} from "../../src/schemas/run.ts";
import type { ExecutionCase, Suite, SuiteCase, TriggerCase } from "../../src/schemas/suite.ts";

export const SKILL = "demo-skill";
export const BENCHMARK = "2026-11-15-demo-skill-abc123";
export const HASH_A = "a".repeat(64);
export const HASH_B = "b".repeat(64);
export const HASH_C = "c".repeat(64);

type Verdict = RunRecord["activation"]["verdict"];

/** A complete, schema-valid run record for a clean, completed with-skill trial. */
export function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  const evalId = overrides.evalId ?? "case";
  const arm = overrides.arm ?? "with_skill";
  const trial = overrides.trial ?? 1;
  const verdict: Verdict = overrides.activation?.verdict ?? "invoked";
  const hasSkill = arm !== "without_skill";
  const previous = arm === "previous_skill";
  const baseline = previous ? makeBaseline() : null;
  const skillPath = `${previous ? BASELINE_SNAPSHOT_DIR : SKILL_SNAPSHOT_DIR}/${SKILL}/SKILL.md`;
  return {
    schemaVersion: ARTIFACT_SCHEMA_VERSION,
    runId: `${BENCHMARK}/${evalId}/${arm}/trial-${String(trial).padStart(3, "0")}`,
    benchmarkId: BENCHMARK,
    suiteId: "demo-suite",
    evalId,
    caseKind: "execution",
    arm,
    trial,
    status: "completed",
    validForScoring: true,
    invalidReasons: [],
    model: "claude-haiku-4.5",
    sdkVersion: "1.0.34",
    runtimeVersion: "1.0.112",
    protocolVersion: 3,
    skillName: hasSkill ? SKILL : null,
    skillSha256: hasSkill ? (baseline?.snapshotSha256 ?? HASH_A) : null,
    skillMdSha256: hasSkill ? (baseline?.skillMdSha256 ?? HASH_B) : null,
    fixtureSha256: null,
    promptSha256: HASH_C,
    startedAt: "2026-11-15T10:00:00.000Z",
    finishedAt: "2026-11-15T10:00:10.000Z",
    wallTimeMs: 10_000,
    startupMs: 170,
    activationMode: "auto",
    activation: { verdict, reason: "The model invoked the skill on its own." },
    activatedSkills:
      verdict === "invoked" || verdict === "forced"
        ? [
            {
              name: SKILL,
              path: skillPath,
              contentSha256: baseline?.skillMdSha256 ?? HASH_B,
              timestamp: "2026-11-15T10:00:03.000Z",
              trigger: verdict === "forced" ? "user-invoked" : "agent-invoked",
              source: "project",
              eventId: "evt-1",
              invokedAtTurn: 1,
              matchesExpected: true,
            },
          ]
        : [],
    activationCrossCheck: { agrees: true, rpcSkills: hasSkill ? [SKILL] : [] },
    skillFilesRead: [],
    catalog: {
      ok: true,
      expected: hasSkill ? [{ name: SKILL, path: skillPath }] : [],
      actual: hasSkill
        ? [
            {
              name: SKILL,
              path: skillPath,
              source: "project",
              enabled: true,
            },
          ]
        : [],
      problems: [],
    },
    surface: { ok: true, tools: ["glob", "grep", "view"], mcpServers: [], problems: [] },
    tokenUsage: {
      input: 1000,
      output: 200,
      total: 1200,
      cacheRead: 0,
      cacheWrite: 0,
      apiCalls: 4,
      premiumRequests: 0.33,
      models: ["claude-haiku-4.5"],
    },
    permissionsProfile: { policy: "sandboxed-write", toolsProfile: "read-write" },
    permissions: { total: 3, approved: 3, rejected: 0, rejections: [] },
    toolCalls: { total: 3, failed: 0, byTool: { view: 2, create: 1 } },
    environment: {
      os: "win32",
      node: "v26.13.1",
      isolation: "per-run workspace with a permission callback (not an operating-system sandbox)",
    },
    isolation: { sourceFixtureUnchanged: true, snapshotUnchanged: hasSkill ? true : null },
    outputs: [],
    deletedFixtureFiles: [],
    errors: [],
    warnings: [],
    cleanup: {
      disconnected: true,
      sessionDeleted: true,
      stopped: true,
      forced: false,
      errors: [],
      sandboxRemoved: true,
    },
    eventsFile: "events.jsonl",
    eventCount: 12,
    eventsRedacted: true,
    ...overrides,
  };
}

export interface ExecTrialOptions {
  evalId?: string;
  arm?: Arm;
  trial?: number;
  /** Whether every check passed. Ignored when `valid` is false. */
  passed?: boolean;
  passedCount?: number;
  totalCount?: number;
  valid?: boolean;
  status?: RunRecord["status"];
  verdict?: Verdict;
  failedChecks?: string[];
  run?: Partial<RunRecord>;
}

/** An execution trial with its grading, consistent with the validity it claims. */
export function execTrial(options: ExecTrialOptions = {}): TrialResult {
  const arm = options.arm ?? "with_skill";
  const valid = options.valid ?? true;
  const passed = options.passed ?? true;
  const total = options.totalCount ?? 2;
  const passedCount = options.passedCount ?? (passed ? total : 0);
  const verdict: Verdict = options.verdict ?? (arm === "without_skill" ? "not_invoked" : "invoked");
  const failed = new Set(options.failedChecks ?? []);
  const assertions = Array.from({ length: total }, (_, index) => {
    const id = index === 0 ? "artifact:report.json" : `check-${index}`;
    const ok = failed.size > 0 ? !failed.has(id) : index < passedCount;
    return { id, type: index === 0 ? "expected-artifact" : "file-exists", passed: ok, message: id };
  });
  const run = makeRun({
    evalId: options.evalId ?? "case",
    arm,
    trial: options.trial ?? 1,
    status: options.status ?? "completed",
    validForScoring: valid,
    invalidReasons: valid ? [] : ["the run ended as timed_out"],
    activation: { verdict, reason: "test" },
    ...options.run,
  });
  const grading: ExecutionGrading = valid
    ? {
        schemaVersion: ARTIFACT_SCHEMA_VERSION,
        kind: "execution",
        graded: true,
        skippedReason: null,
        passed: assertions.every((a) => a.passed),
        passedCount: assertions.filter((a) => a.passed).length,
        totalCount: total,
        assertions,
      }
    : {
        schemaVersion: ARTIFACT_SCHEMA_VERSION,
        kind: "execution",
        graded: false,
        skippedReason: "not scored",
        passed: null,
        passedCount: 0,
        totalCount: total,
        assertions: [],
      };
  return { run, grading };
}

export interface TriggerTrialOptions {
  evalId?: string;
  trial?: number;
  expected?: boolean;
  outcome: TriggerOutcome;
  status?: RunRecord["status"];
  run?: Partial<RunRecord>;
  /** Written before the first-tool rule: no first-tool verdict and no rule in the grading. */
  anyTime?: boolean;
  /** Scored not invoked (FN or TN), although the model loaded the skill after another tool call. */
  lateLoad?: boolean;
}

/** A trigger trial whose verdict and validity follow from the outcome it claims. */
export function triggerTrial(options: TriggerTrialOptions): TrialResult {
  const { outcome } = options;
  const verdict: Verdict =
    outcome === "TP" || outcome === "FP"
      ? "invoked"
      : outcome === "FN" || outcome === "TN"
        ? "not_invoked"
        : outcome === "forced"
          ? "forced"
          : "unknown";
  if (options.lateLoad && verdict !== "not_invoked") {
    throw new Error("a late load is scored as not invoked: give FN or TN");
  }
  const valid = outcome !== "invalid";
  const activation: RunRecord["activation"] = options.anyTime
    ? { verdict, reason: "test" }
    : options.lateLoad
      ? {
          verdict: "invoked",
          reason: "test",
          firstToolCall: { tool: "glob", skill: null },
          firstToolVerdict: { verdict, reason: "late" },
        }
      : {
          verdict,
          reason: "test",
          firstToolCall: verdict === "invoked" ? { tool: "skill", skill: SKILL } : null,
          firstToolVerdict: { verdict, reason: "test" },
        };
  const run = makeRun({
    evalId: options.evalId ?? "trigger-case",
    caseKind: "trigger",
    trial: options.trial ?? 1,
    status: options.status ?? (valid ? "completed" : "timed_out"),
    validForScoring: valid,
    invalidReasons: valid ? [] : ["the run ended as timed_out"],
    activation,
    ...options.run,
  });
  const graded = outcome !== "invalid" && outcome !== "forced";
  const grading: TriggerGrading = {
    schemaVersion: ARTIFACT_SCHEMA_VERSION,
    kind: "trigger",
    ...(options.anyTime ? {} : { rule: TRIGGER_RULE }),
    graded,
    skippedReason: graded ? null : "not scored",
    expected: options.expected ?? (outcome === "TP" || outcome === "FN"),
    observed: graded ? verdict === "invoked" : null,
    outcome,
  };
  return { run, grading };
}

export function triggerCase(
  id: string,
  shouldInvoke: boolean,
  prompt = `prompt for ${id}`,
): TriggerCase {
  return { id, kind: "trigger", prompt, shouldInvoke, tags: [] };
}

export function executionCase(id: string, prompt = `prompt for ${id}`): ExecutionCase {
  return {
    id,
    kind: "execution",
    prompt,
    tags: [],
    expectedArtifacts: ["report.json"],
    assertions: [{ id: "check-1", type: "file-exists", path: "report.json" }],
  };
}

export function makeSuite(cases: SuiteCase[]): Suite {
  return { schemaVersion: 1, id: "demo-suite", skillName: SKILL, cases };
}

/** Every case in every arm for each repeat, in suite order. */
export function planOf(
  cases: readonly { id: string; kind: "trigger" | "execution" }[],
  arms: readonly Arm[],
  repeats: number,
): Manifest["plan"] {
  return cases.flatMap((c) =>
    Array.from({ length: repeats }, (_, index) =>
      arms.map((arm) => ({ evalId: c.id, caseKind: c.kind, arm, trial: index + 1 })),
    ).flat(),
  );
}

type Baseline = NonNullable<Manifest["baseline"]>;

export function makeBaseline(overrides: Partial<Baseline> = {}): Baseline {
  return {
    name: SKILL,
    skillMdSha256: HASH_A,
    snapshotSha256: HASH_C,
    snapshotDir: BASELINE_SNAPSHOT_DIR,
    storeSnapshotId: null,
    ...overrides,
  };
}

export function makeManifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    schemaVersion: ARTIFACT_SCHEMA_VERSION,
    benchmarkId: BENCHMARK,
    kind: "eval",
    createdAt: "2026-11-15T09:59:00.000Z",
    tool: { name: "skillforge", version: "0.1.0" },
    skill: {
      name: SKILL,
      skillMdSha256: HASH_B,
      snapshotSha256: HASH_A,
      snapshotDir: "candidate.snapshot",
    },
    suite: { id: "demo-suite", sha256: HASH_C, snapshotFile: "suite.snapshot.json" },
    model: "claude-haiku-4.5",
    repeats: 3,
    seed: 7,
    concurrency: 1,
    timeoutMs: 180_000,
    maxRuns: 60,
    arms: ["with_skill", "without_skill"],
    selection: { caseIds: [], tags: [] },
    runtime: { sdkVersion: "1.0.34", runtimeVersion: "1.0.112", protocolVersion: 3 },
    environment: { os: "win32", node: "v26.13.1" },
    plan: [],
    ...overrides,
  };
}

/**
 * A benchmark as `readBenchmark` returns it, from its trials alone: each case is made from the
 * first trial that names it, with the prompt from `prompts` when one is given.
 */
export function loadedBenchmark(
  trials: TrialResult[],
  manifest: Partial<Manifest> = {},
  prompts: Readonly<Record<string, string>> = {},
): LoadedBenchmark {
  const cases: SuiteCase[] = [];
  for (const { run, grading } of trials) {
    if (cases.some((c) => c.id === run.evalId)) continue;
    const prompt = prompts[run.evalId];
    cases.push(
      grading.kind === "trigger"
        ? triggerCase(run.evalId, grading.expected, prompt)
        : executionCase(run.evalId, prompt),
    );
  }
  return {
    dir: "C:/bench",
    manifest: makeManifest({ arms: ["with_skill"], ...manifest }),
    suite: makeSuite(cases),
    trials,
    comparisons: [],
    interrupted: [],
    warnings: [],
  };
}
