import type {
  Arm,
  BaselineArm,
  BenchmarkKind,
  CaseKind,
  Comparison,
  ExecutionGrading,
  Grading,
  Manifest,
  RunRecord,
  TriggerGrading,
  TriggerOutcome,
} from "../schemas/run.ts";
import { ARMS, TRIGGER_RULE } from "../schemas/run.ts";
import type { Suite, SuiteCase } from "../schemas/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";
import { describeEnd, scoredVerdict } from "./grader.ts";
import { summarizeTaste, type TasteSummary } from "./taste-summary.ts";

/**
 * 2: the comparison names its baseline arm, which may be an earlier version of the skill, and the
 * summary reports model grading and blind comparison.
 */
export const SUMMARY_SCHEMA_VERSION = 2;

/** Fewer repeats than this is a smoke check; the brief asks for at least three for any comparison. */
export const MIN_REPEATS_FOR_COMPARISON = 3;
/** About twenty mixed positive and negative prompts is what the brief recommends for trigger testing. */
export const RECOMMENDED_TRIGGER_CASES = 20;

export const STATISTICS_NOTE =
  "These are observed counts. No confidence intervals or significance tests are computed, and trials of one case are repeats of the same prompt, not independent samples.";

export type RunStatus = RunRecord["status"];
export type Verdict = RunRecord["activation"]["verdict"];

/** A trial as it was recorded on disk: the run, and the grading written with it. */
export interface TrialResult {
  run: RunRecord;
  grading: Grading;
}

export function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** The sample standard deviation (n - 1); undefined for fewer than two values. */
export function sampleStdDev(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const center = mean(values) ?? 0;
  let squares = 0;
  for (const value of values) squares += (value - center) ** 2;
  return Math.sqrt(squares / (values.length - 1));
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

function increment(record: Record<string, number>, key: string, by = 1): void {
  record[key] = (record[key] ?? 0) + by;
}

function countKinds(rejections: readonly { kind: string }[]): Record<string, number> {
  const kinds: Record<string, number> = {};
  for (const rejection of rejections) increment(kinds, rejection.kind);
  return kinds;
}

function invalid(runId: string, message: string): SkillforgeError {
  return new SkillforgeError("INVALID_ARTIFACT", `${runId}: ${message}`);
}

function triggerGradingOf(trial: TrialResult): TriggerGrading {
  if (trial.grading.kind !== "trigger") {
    throw invalid(trial.run.runId, `a trigger trial carries ${trial.grading.kind} grading`);
  }
  return trial.grading;
}

/** A late load is an observation, independent of which rule determined the grade. */
function isLateLoad(run: RunRecord): boolean {
  return (
    run.activation.verdict === "invoked" &&
    run.activation.firstToolVerdict?.verdict === "not_invoked"
  );
}

function executionGradingOf(trial: TrialResult): ExecutionGrading {
  if (trial.grading.kind !== "execution") {
    throw invalid(trial.run.runId, `an execution trial carries ${trial.grading.kind} grading`);
  }
  return trial.grading;
}

// ---------------------------------------------------------------------------------------------
// Trigger testing
// ---------------------------------------------------------------------------------------------

export interface ConfusionMatrix {
  TP: number;
  FN: number;
  FP: number;
  TN: number;
}

export interface TriggerMetrics {
  precision: number | null;
  recall: number | null;
  specificity: number | null;
  f1: number | null;
}

/**
 * Each metric is null where its denominator is zero, because a rate over nothing is not a rate.
 * F1 needs positive cases: with none, recall is undefined and so is F1. With positive cases but a
 * skill that never fired, precision is undefined while recall and F1 are both 0.
 */
export function triggerMetrics(matrix: ConfusionMatrix): TriggerMetrics {
  const { TP, FN, FP, TN } = matrix;
  const recall = ratio(TP, TP + FN);
  return {
    precision: ratio(TP, TP + FP),
    recall,
    specificity: ratio(TN, TN + FP),
    f1: recall === null ? null : ratio(2 * TP, 2 * TP + FP + FN),
  };
}

export type Consistency = "always" | "never" | "mixed" | "no_data";

export interface TriggerCaseSummary {
  caseId: string;
  prompt: string;
  tags: string[];
  expected: boolean;
  trials: number;
  /** Trials that count toward the confusion matrix: TP + FN + FP + TN. */
  graded: number;
  invoked: number;
  notInvoked: number;
  forced: number;
  invalid: number;
  /** The share of graded trials in which the skill was used; the per-query invocation probability. */
  invocationRate: number | null;
  /** How many graded trials did what the suite expected. */
  matchedExpectation: number;
  consistency: Consistency;
  /** Graded trials counted as not invoked although the model loaded the skill after another tool call. */
  lateLoads: number;
}

/**
 * The rule recorded with the grading. Pre-rule gradings count any-time invocation.
 */
export type TriggerRuleUsed = typeof TRIGGER_RULE | "any-time" | "mixed" | "no-data";

export interface TriggerArmSummary {
  trials: number;
  graded: number;
  /** From actual plan entries, not repeats multiplied by cases. */
  progress?: BenchmarkSummary["progress"];
  rule: TriggerRuleUsed;
  /** Graded trials where the skill was loaded, but not by the model's first tool call. */
  lateLoads: number;
  /** Matched observations only: old records without a first-tool verdict are never inferred. */
  observedActivation?: { trials: number; firstTool: number; anyTime: number };
  confusion: ConfusionMatrix;
  metrics: TriggerMetrics;
  /** Trials where the skill was injected rather than chosen; kept out of the matrix. */
  forced: number;
  invalid: number;
  invalidByStatus: Partial<Record<RunStatus, number>>;
  cases: TriggerCaseSummary[];
}

/** The original fields always describe the candidate, including in a version comparison. */
export interface TriggerSummary extends TriggerArmSummary {
  previous_skill?: TriggerArmSummary;
}

export function summarizeTriggers(
  trials: readonly TrialResult[],
  cases: ReadonlyMap<string, SuiteCase>,
  caseIds: readonly string[],
  arms: readonly Arm[] = ["with_skill"],
  plan?: Manifest["plan"],
): TriggerSummary | null {
  const mine = trials.filter((trial) => trial.run.caseKind === "trigger");
  const planned = caseIds.filter((id) => cases.get(id)?.kind === "trigger");
  if (mine.length === 0 && planned.length === 0) return null;

  const forArm = (arm: Arm) => {
    const stats = summarizeTriggerArm(
      mine.filter((trial) => trial.run.arm === arm),
      cases,
      planned,
    );
    if (plan) {
      const slots = plan.filter(
        (entry) => entry.caseKind === "trigger" && entry.arm === arm,
      ).length;
      stats.progress = { planned: slots, recorded: stats.trials, missing: slots - stats.trials };
    }
    return stats;
  };
  const candidate = forArm("with_skill");
  return arms.includes("previous_skill")
    ? { ...candidate, previous_skill: forArm("previous_skill") }
    : candidate;
}

function summarizeTriggerArm(
  mine: readonly TrialResult[],
  cases: ReadonlyMap<string, SuiteCase>,
  planned: readonly string[],
): TriggerArmSummary {
  const byCase = groupBy(mine, (trial) => trial.run.evalId);
  for (const id of byCase.keys()) {
    if (!planned.includes(id)) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `trigger results exist for unplanned case "${id}"`,
      );
    }
  }

  const confusion: ConfusionMatrix = { TP: 0, FN: 0, FP: 0, TN: 0 };
  const invalidByStatus: Partial<Record<RunStatus, number>> = {};
  const rules = new Set<string>();
  let forced = 0;
  let invalidCount = 0;
  let lateLoads = 0;
  const observed = { trials: 0, firstTool: 0, anyTime: 0 };
  const summaries: TriggerCaseSummary[] = [];

  for (const id of planned) {
    const definition = cases.get(id);
    if (definition?.kind !== "trigger") continue;
    const own = byCase.get(id) ?? [];
    const tally = { TP: 0, FN: 0, FP: 0, TN: 0, forced: 0, invalid: 0 };
    let caseLateLoads = 0;
    for (const trial of own) {
      const grading = triggerGradingOf(trial);
      rules.add(grading.rule ?? "any-time");
      const outcome: TriggerOutcome = grading.outcome;
      tally[outcome] += 1;
      if (outcome === "invalid") {
        invalidCount += 1;
        increment(invalidByStatus as Record<string, number>, trial.run.status);
      } else if (outcome === "forced") {
        forced += 1;
      } else {
        confusion[outcome] += 1;
        if (isLateLoad(trial.run)) caseLateLoads += 1;
        const { verdict, firstToolVerdict } = trial.run.activation;
        if (
          (verdict === "invoked" || verdict === "not_invoked") &&
          (firstToolVerdict?.verdict === "invoked" || firstToolVerdict?.verdict === "not_invoked")
        ) {
          observed.trials++;
          if (verdict === "invoked") observed.anyTime++;
          if (firstToolVerdict.verdict === "invoked") observed.firstTool++;
        }
      }
    }
    const invoked = tally.TP + tally.FP;
    const graded = invoked + tally.FN + tally.TN;
    lateLoads += caseLateLoads;
    summaries.push({
      caseId: id,
      prompt: definition.prompt,
      tags: definition.tags,
      expected: definition.shouldInvoke,
      trials: own.length,
      graded,
      invoked,
      notInvoked: tally.FN + tally.TN,
      forced: tally.forced,
      invalid: tally.invalid,
      invocationRate: ratio(invoked, graded),
      matchedExpectation: tally.TP + tally.TN,
      consistency:
        graded === 0
          ? "no_data"
          : invoked === graded
            ? "always"
            : invoked === 0
              ? "never"
              : "mixed",
      lateLoads: caseLateLoads,
    });
  }

  const [only] = rules;
  return {
    trials: mine.length,
    graded: confusion.TP + confusion.FN + confusion.FP + confusion.TN,
    rule:
      rules.size > 1
        ? "mixed"
        : only === undefined
          ? "no-data"
          : only === "any-time"
            ? "any-time"
            : TRIGGER_RULE,
    lateLoads,
    ...(observed.trials ? { observedActivation: observed } : {}),
    confusion,
    metrics: triggerMetrics(confusion),
    forced,
    invalid: invalidCount,
    invalidByStatus,
    cases: summaries,
  };
}

// ---------------------------------------------------------------------------------------------
// Task execution, candidate and reference
// ---------------------------------------------------------------------------------------------

interface ScoredTrial {
  run: RunRecord;
  grading: ExecutionGrading;
  passed: boolean;
  /** The share of this trial's checks that passed. */
  score: number;
}

function scoreOf(trial: TrialResult): ScoredTrial | null {
  const grading = executionGradingOf(trial);
  if (!trial.run.validForScoring || !grading.graded || grading.passed === null) return null;
  return {
    run: trial.run,
    grading,
    passed: grading.passed,
    score: ratio(grading.passedCount, grading.totalCount) ?? (grading.passed ? 1 : 0),
  };
}

export interface FailedCheck {
  id: string;
  type: string;
  failures: number;
  of: number;
}

export interface CaseArmSummary {
  trials: number;
  scored: number;
  invalid: number;
  passed: number;
  passRate: number | null;
  meanScore: number | null;
  /** Checks that failed at least once, most often failed first. */
  failedChecks: FailedCheck[];
}

function ungradedTaste(trial: TrialResult): boolean {
  return (
    trial.run.validForScoring &&
    trial.grading.kind === "execution" &&
    !trial.grading.graded &&
    trial.grading.taste !== undefined
  );
}

/** Preserve the legacy JSON keys and only add previous_skill when that arm was planned. */
type ArmSummaries<T> = Record<Exclude<Arm, "previous_skill">, T | null> & { previous_skill?: T };

export interface ExecutionCaseSummary {
  caseId: string;
  prompt: string;
  tags: string[];
  arms: ArmSummaries<CaseArmSummary>;
  /** Candidate pass rate minus reference pass rate; null unless both have scored trials. */
  passRateDelta: number | null;
}

export interface ArmSummary {
  arm: Arm;
  trials: number;
  scored: number;
  invalid: number;
  invalidByStatus: Partial<Record<RunStatus, number>>;
  passed: number;
  passRate: number | null;
  meanScore: number | null;
  scoreStdDev: number | null;
  /** Over scored trials only: a timed-out trial's wall time is the timeout, not a measurement. */
  wallTimeMs: { mean: number | null; stdDev: number | null };
  tokens: {
    trialsReporting: number;
    meanInput: number | null;
    meanOutput: number | null;
    meanTotal: number | null;
  };
  /** Over every trial, scored or not, since an invalid trial still costs what it costs. */
  premiumRequests: { total: number | null; trialsReporting: number };
  /** Activation verdicts over every trial of the arm. */
  verdicts: Record<Verdict, number>;
  /** Whether the skill was advertised as intended: the runtime's catalog matched the expected one. */
  catalog: { ok: number; notOk: number };
  skillFilesRead: { trials: number; files: { path: string; trials: number }[] };
  /** Task success by how the skill was activated, over scored trials. */
  activationQuality: Record<
    "invoked" | "forced" | "not_invoked",
    { passed: number; failed: number }
  >;
  sideEffects: {
    trialsWithPermissionDenials: number;
    permissionDenials: number;
    deniedByKind: Record<string, number>;
    trialsDeletingFixtureFiles: number;
    deletedFixtureFiles: number;
  };
}

export interface PairedComparison {
  /** (case, trial) pairs in which both arms were scored. */
  pairs: number;
  withSkillOnlyPassed: number;
  /** Only the reference passed; the field name is kept for compatibility. */
  withoutSkillOnlyPassed: number;
  bothPassed: number;
  bothFailed: number;
  /** (case, trial) pairs in which at least one arm has no scored result. */
  unpaired: number;
}

/** The skill against its baseline; every delta is the skill's value minus the baseline's. */
export interface ArmComparison {
  /** Absent in legacy comparisons, where the reference is without_skill. */
  referenceArm?: "previous_skill";
  nWithSkill: number;
  /** Scored trials in the reference arm; the field name is kept for compatibility. */
  nWithoutSkill: number;
  passRateDelta: number | null;
  meanScoreDelta: number | null;
  wallTimeMeanDeltaMs: number | null;
  meanTotalTokensDelta: number | null;
  paired: PairedComparison;
}

export interface ExecutionSummary {
  arms: ArmSummaries<ArmSummary>;
  cases: ExecutionCaseSummary[];
  /** What the skill was compared with: no skill or an earlier version; null when only it ran. */
  baselineArm: BaselineArm | null;
  /** Present only when the skill and a baseline were planned. */
  comparison: ArmComparison | null;
}

/** The planned baseline arm, if there is one; a benchmark plans at most one. */
export function baselineArmOf(arms: readonly Arm[]): BaselineArm | null {
  return arms.find((arm): arm is BaselineArm => arm !== "with_skill") ?? null;
}

function zeroVerdicts(): Record<Verdict, number> {
  return { invoked: 0, not_invoked: 0, forced: 0, unknown: 0 };
}

function summarizeArm(arm: Arm, trials: readonly TrialResult[]): ArmSummary {
  const scored = trials.map(scoreOf).filter((trial): trial is ScoredTrial => trial !== null);
  const invalidByStatus: Partial<Record<RunStatus, number>> = {};
  const verdicts = zeroVerdicts();
  const catalog = { ok: 0, notOk: 0 };
  const deniedByKind: Record<string, number> = {};
  const fileReaders = new Map<string, number>();
  let trialsReadingSkillFiles = 0;
  let premiumTotal = 0;
  let premiumReporting = 0;
  let denialTrials = 0;
  let denials = 0;
  let deletionTrials = 0;
  let deletedFiles = 0;

  for (const trial of trials) {
    const run = trial.run;
    verdicts[run.activation.verdict] += 1;
    if (run.catalog.ok) catalog.ok += 1;
    else catalog.notOk += 1;
    const premium = run.tokenUsage?.premiumRequests;
    if (premium !== null && premium !== undefined) {
      premiumTotal += premium;
      premiumReporting += 1;
    }
    if (run.permissions.rejected > 0) {
      denialTrials += 1;
      denials += run.permissions.rejected;
      for (const rejection of run.permissions.rejections) increment(deniedByKind, rejection.kind);
    }
    if (run.deletedFixtureFiles.length > 0) {
      deletionTrials += 1;
      deletedFiles += run.deletedFixtureFiles.length;
    }
    if (!scoreOf(trial) && !ungradedTaste(trial)) {
      increment(invalidByStatus as Record<string, number>, run.status);
    }
  }

  const activationQuality: ArmSummary["activationQuality"] = {
    invoked: { passed: 0, failed: 0 },
    forced: { passed: 0, failed: 0 },
    not_invoked: { passed: 0, failed: 0 },
  };
  for (const trial of scored) {
    const verdict = trial.run.activation.verdict;
    if (verdict === "invoked" || verdict === "forced" || verdict === "not_invoked") {
      activationQuality[verdict][trial.passed ? "passed" : "failed"] += 1;
    }
    const files = new Set(trial.run.skillFilesRead);
    if (files.size > 0) trialsReadingSkillFiles += 1;
    for (const file of files) fileReaders.set(file, (fileReaders.get(file) ?? 0) + 1);
  }

  const usages = scored.flatMap((trial) => (trial.run.tokenUsage ? [trial.run.tokenUsage] : []));
  const numbers = (pick: (u: (typeof usages)[number]) => number | null) =>
    usages.flatMap((usage) => {
      const value = pick(usage);
      return value === null ? [] : [value];
    });
  const times = scored.map((trial) => trial.run.wallTimeMs);
  const scores = scored.map((trial) => trial.score);

  return {
    arm,
    trials: trials.length,
    scored: scored.length,
    invalid: trials.length - scored.length - trials.filter(ungradedTaste).length,
    invalidByStatus,
    passed: scored.filter((trial) => trial.passed).length,
    passRate: ratio(scored.filter((trial) => trial.passed).length, scored.length),
    meanScore: mean(scores),
    scoreStdDev: sampleStdDev(scores),
    wallTimeMs: { mean: mean(times), stdDev: sampleStdDev(times) },
    tokens: {
      trialsReporting: usages.length,
      meanInput: mean(numbers((usage) => usage.input)),
      meanOutput: mean(numbers((usage) => usage.output)),
      meanTotal: mean(numbers((usage) => usage.total)),
    },
    premiumRequests: {
      total: premiumReporting === 0 ? null : premiumTotal,
      trialsReporting: premiumReporting,
    },
    verdicts,
    catalog,
    skillFilesRead: {
      trials: trialsReadingSkillFiles,
      files: [...fileReaders]
        .map(([path, count]) => ({ path, trials: count }))
        .sort((a, b) => b.trials - a.trials || a.path.localeCompare(b.path)),
    },
    activationQuality,
    sideEffects: {
      trialsWithPermissionDenials: denialTrials,
      permissionDenials: denials,
      deniedByKind,
      trialsDeletingFixtureFiles: deletionTrials,
      deletedFixtureFiles: deletedFiles,
    },
  };
}

function summarizeCaseArm(trials: readonly TrialResult[]): CaseArmSummary {
  const scored = trials.map(scoreOf).filter((trial): trial is ScoredTrial => trial !== null);
  const failures = new Map<string, FailedCheck>();
  for (const trial of scored) {
    for (const check of trial.grading.assertions) {
      const entry = failures.get(check.id) ?? {
        id: check.id,
        type: check.type,
        failures: 0,
        of: 0,
      };
      entry.of += 1;
      if (!check.passed) entry.failures += 1;
      failures.set(check.id, entry);
    }
  }
  const passed = scored.filter((trial) => trial.passed).length;
  return {
    trials: trials.length,
    scored: scored.length,
    invalid: trials.length - scored.length - trials.filter(ungradedTaste).length,
    passed,
    passRate: ratio(passed, scored.length),
    meanScore: mean(scored.map((trial) => trial.score)),
    failedChecks: [...failures.values()]
      .filter((entry) => entry.failures > 0)
      .sort((a, b) => b.failures - a.failures || a.id.localeCompare(b.id)),
  };
}

function difference(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a - b;
}

function pairKey(run: RunRecord): string {
  return `${run.evalId}\u0000${run.trial}`;
}

function compareArms(
  candidate: ArmSummary,
  reference: ArmSummary,
  candidateTrials: readonly TrialResult[],
  referenceTrials: readonly TrialResult[],
): ArmComparison {
  const byPair = new Map(referenceTrials.map((trial) => [pairKey(trial.run), trial]));
  const paired: PairedComparison = {
    pairs: 0,
    withSkillOnlyPassed: 0,
    withoutSkillOnlyPassed: 0,
    bothPassed: 0,
    bothFailed: 0,
    unpaired: 0,
  };
  const seen = new Set<string>();
  for (const trial of candidateTrials) {
    const key = pairKey(trial.run);
    seen.add(key);
    const a = scoreOf(trial);
    const counterpart = byPair.get(key);
    const b = counterpart ? scoreOf(counterpart) : null;
    if (!a || !b) {
      paired.unpaired += 1;
      continue;
    }
    paired.pairs += 1;
    if (a.passed && b.passed) paired.bothPassed += 1;
    else if (a.passed) paired.withSkillOnlyPassed += 1;
    else if (b.passed) paired.withoutSkillOnlyPassed += 1;
    else paired.bothFailed += 1;
  }
  for (const key of byPair.keys()) if (!seen.has(key)) paired.unpaired += 1;

  return {
    ...(reference.arm === "previous_skill" ? { referenceArm: reference.arm } : {}),
    nWithSkill: candidate.scored,
    nWithoutSkill: reference.scored,
    passRateDelta: difference(candidate.passRate, reference.passRate),
    meanScoreDelta: difference(candidate.meanScore, reference.meanScore),
    wallTimeMeanDeltaMs: difference(candidate.wallTimeMs.mean, reference.wallTimeMs.mean),
    meanTotalTokensDelta: difference(candidate.tokens.meanTotal, reference.tokens.meanTotal),
    paired,
  };
}

export function summarizeExecution(
  trials: readonly TrialResult[],
  cases: ReadonlyMap<string, SuiteCase>,
  caseIds: readonly string[],
  arms: readonly Arm[],
): ExecutionSummary | null {
  const mine = trials.filter((trial) => trial.run.caseKind === "execution");
  const planned = caseIds.filter((id) => cases.get(id)?.kind === "execution");
  if (mine.length === 0 && planned.length === 0) return null;

  const byCase = groupBy(mine, (trial) => trial.run.evalId);
  for (const id of byCase.keys()) {
    if (!planned.includes(id)) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `execution results exist for unplanned case "${id}"`,
      );
    }
  }
  const inArm = (arm: Arm, list: readonly TrialResult[]) => list.filter((t) => t.run.arm === arm);

  const orderedArms = ARMS.filter((arm) => arms.includes(arm));
  const armSummaries: ArmSummaries<ArmSummary> = { with_skill: null, without_skill: null };
  for (const arm of orderedArms) {
    armSummaries[arm] = summarizeArm(arm, inArm(arm, mine));
  }
  const baselineArm = baselineArmOf(arms);

  const referenceArm = arms.includes("previous_skill") ? "previous_skill" : "without_skill";
  const caseSummaries: ExecutionCaseSummary[] = [];
  for (const id of planned) {
    const definition = cases.get(id);
    if (definition?.kind !== "execution") continue;
    const own = byCase.get(id) ?? [];
    const perArm: ArmSummaries<CaseArmSummary> = { with_skill: null, without_skill: null };
    for (const arm of orderedArms) {
      perArm[arm] = summarizeCaseArm(inArm(arm, own));
    }
    caseSummaries.push({
      caseId: id,
      prompt: definition.prompt,
      tags: definition.tags,
      arms: perArm,
      passRateDelta: difference(
        perArm.with_skill?.passRate ?? null,
        perArm[referenceArm]?.passRate ?? null,
      ),
    });
  }

  const candidate = armSummaries.with_skill;
  const reference = armSummaries[referenceArm];
  const comparison =
    candidate && reference
      ? compareArms(candidate, reference, inArm("with_skill", mine), inArm(referenceArm, mine))
      : null;

  return { arms: armSummaries, cases: caseSummaries, baselineArm, comparison };
}

// ---------------------------------------------------------------------------------------------
// The whole benchmark
// ---------------------------------------------------------------------------------------------

export interface TrialRow {
  evalId: string;
  caseKind: CaseKind;
  arm: Arm;
  trial: number;
  runId: string;
  status: RunStatus;
  valid: boolean;
  invalidReasons: string[];
  /** For trigger trials, the verdict they were scored by: the first-tool rule when it was recorded. */
  verdict: Verdict;
  activationReason: string;
  /** A trigger trial scored as not invoked, in which the model loaded the skill after another tool call. */
  lateLoad: boolean;
  triggerRule?: NonNullable<TriggerGrading["rule"]>;
  firstToolVerdict?: Verdict;
  anyTimeVerdict?: Verdict;
  /** The runtime's skill catalog was the expected one: the skill was offered as intended. */
  catalogOk: boolean;
  /** The runtime's `skill.invoked` events: the evidence behind the verdict. */
  activationEvidence: {
    name: string;
    trigger: string;
    eventId: string;
    invokedAtTurn: number | null;
    matchesExpected: boolean;
  }[];
  /** Trigger trials only. */
  outcome: TriggerOutcome | null;
  /** Execution trials only; null when the trial was not scored. */
  passed: boolean | null;
  score: number | null;
  failedChecks: string[];
  wallTimeMs: number;
  totalTokens: number | null;
  premiumRequests: number | null;
  permissionDenials: number;
  /** Denied permission requests by kind, so a harmless read probe reads differently from a denied write. */
  deniedKinds: Record<string, number>;
  skillFilesRead: string[];
  filesCreated: number;
  filesModified: number;
  deletedFixtureFiles: number;
  /** The runtime was not confirmed stopped, so a copilot process may still be running. */
  runtimeNotStopped: boolean;
  /** The trial's temporary workspace could not be removed and is still on disk. */
  sandboxNotRemoved: boolean;
}

export type CaveatCode =
  | "INCOMPLETE"
  | "NO_VALID_TRIALS"
  | "INVALID_TRIALS"
  | "LOW_REPEATS"
  | "FORCED_TRIALS"
  | "FORCED_ACTIVATION"
  | "PERMISSION_DENIALS"
  | "DELETED_FIXTURE_FILES"
  | "CLEANUP_FAILED"
  | "FEW_TRIGGER_CASES"
  | "NO_POSITIVE_TRIGGER_TRIALS"
  | "NO_NEGATIVE_TRIGGER_TRIALS"
  | "MIXED_TRIGGER_RULE"
  | "UNPAIRED_TRIALS"
  | "MODEL_GRADED"
  | "BLIND_COMPARED"
  | "TASTE_JUDGE_UNVERIFIED"
  | "TASTE_HUMAN_REVIEWED"
  | "TASTE_PENDING";

export interface Caveat {
  code: CaveatCode;
  severity: "info" | "warning";
  message: string;
}

export interface BenchmarkInput {
  manifest: Manifest;
  suite: Suite;
  /** Every trial that has a recorded result. */
  trials: readonly TrialResult[];
  /** Every blind comparison that has a record; none when omitted. */
  comparisons?: readonly Comparison[];
  generatedAt: string;
}

/** The sessions that graded rubric criteria, apart from the trials they graded. */
export interface ModelGradingSummary {
  model: string;
  /** Grading sessions that ran: one per trial that was graded, or tried to be. */
  sessions: number;
  /** Sessions whose verdicts were used; in any other, the trial was not scored. */
  usable: number;
  premiumRequests: number | null;
  sessionsReporting: number;
  /** Rubric verdicts in scored trials, and how many of them passed. */
  verdicts: number;
  passed: number;
}

/** What blind comparisons preferred; none of it changes pass or fail. */
export interface BlindComparisonCounts {
  /** Comparisons that gave an answer. */
  compared: number;
  withSkillPreferred: number;
  baselinePreferred: number;
  ties: number;
  /** Comparisons that gave no usable answer. */
  failed: number;
}

export interface BlindComparisonCase extends BlindComparisonCounts {
  evalId: string;
}

/** One pair's blind comparison, as a report lists it. */
export interface BlindComparisonRow {
  evalId: string;
  trial: number;
  /** The arm whose output was shown as A; the other was B. */
  shownFirst: Arm;
  /** The arm whose output was preferred, or `tie`; null when the comparison gave no usable answer. */
  preferred: Arm | "tie" | null;
  reasoning: string | null;
  /** Why it gave no usable answer; null when it gave one. */
  error: string | null;
  /** The comparator session's record, relative to the benchmark folder; null when none started. */
  record: string | null;
}

/** The blind comparisons of the two arms' outputs, apart from the trials they compared. */
export interface BlindComparisonSummary extends BlindComparisonCounts {
  model: string;
  baselineArm: BaselineArm;
  /** (case, trial) pairs scored in both arms: each was due a comparison. */
  eligible: number;
  /** Pairs that were due a comparison and have none: the run stopped first, or one failed to start. */
  notCompared: number;
  sessions: number;
  premiumRequests: number | null;
  sessionsReporting: number;
  /** The cases with a comparison, in plan order. */
  cases: BlindComparisonCase[];
  rows: BlindComparisonRow[];
}

export interface BenchmarkSummary {
  schemaVersion: 1 | typeof SUMMARY_SCHEMA_VERSION;
  benchmarkId: string;
  kind: BenchmarkKind;
  /** The tool and version that ran the benchmark. */
  tool: Manifest["tool"];
  /** When the benchmark started. */
  startedAt: string;
  generatedAt: string;
  /** `incomplete` while any planned trial has no recorded result. */
  status: "complete" | "incomplete";
  progress: { planned: number; recorded: number; missing: number };
  skill: Manifest["skill"];
  baseline?: NonNullable<Manifest["baseline"]>;
  suite: { id: string; sha256: string };
  model: string;
  runtime: Manifest["runtime"];
  settings: {
    repeats: number;
    seed: number;
    concurrency: number;
    timeoutMs: number;
    arms: Arm[];
    /** "forced" when the skill was injected into every trial that was offered it. */
    activationMode: RunRecord["activationMode"];
    selection: Manifest["selection"];
  };
  trigger: TriggerSummary | null;
  execution: ExecutionSummary | null;
  /** What the benchmark spent, as the runtime reported it. */
  cost: {
    premiumRequests: number | null;
    trialsReporting: number;
    trials: number;
    /** Only with an AI taste judge: its sessions' premium requests, not in `premiumRequests`. */
    tasteJudge?: number | null;
    /**
     * Only with an AI taste judge: trials + model grading + blind comparison + taste judge, each
     * counted once; null when none reported a cost.
     */
    total?: number | null;
  };
  /** Null unless the benchmark graded rubric criteria; their cost is not in `cost`. */
  modelGrading: ModelGradingSummary | null;
  /** Null unless the benchmark compared the arms' outputs blind; their cost is not in `cost`. */
  blindComparison: BlindComparisonSummary | null;
  /** Null unless the run has taste checks; pending and unverified outputs are neither pass nor fail. */
  taste: TasteSummary | null;
  trials: TrialRow[];
  caveats: Caveat[];
  statisticsNote: string;
}

function trialId(evalId: string, arm: string, trial: number): string {
  return `${evalId}\u0000${arm}\u0000${trial}`;
}

function checkConsistency(input: BenchmarkInput, cases: ReadonlyMap<string, SuiteCase>): void {
  const { manifest, trials } = input;
  const planned = new Set(manifest.plan.map((p) => trialId(p.evalId, p.arm, p.trial)));
  for (const entry of manifest.plan) {
    if (!cases.has(entry.evalId)) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `the plan names case "${entry.evalId}", which is not in the suite snapshot`,
      );
    }
    if (cases.get(entry.evalId)?.kind !== entry.caseKind) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `the plan says case "${entry.evalId}" is a ${entry.caseKind} case, but the suite says otherwise`,
      );
    }
  }
  const seen = new Set<string>();
  for (const { run } of trials) {
    const key = trialId(run.evalId, run.arm, run.trial);
    if (run.benchmarkId !== manifest.benchmarkId) {
      throw invalid(
        run.runId,
        `it belongs to benchmark "${run.benchmarkId}", not "${manifest.benchmarkId}"`,
      );
    }
    if (!planned.has(key)) {
      throw invalid(run.runId, "it is not part of the benchmark's plan");
    }
    if (seen.has(key)) throw invalid(run.runId, "it appears more than once");
    seen.add(key);
    if (cases.get(run.evalId)?.kind !== run.caseKind) {
      throw invalid(run.runId, `its case kind (${run.caseKind}) does not match the suite`);
    }
  }
}

function rowOf(trial: TrialResult): TrialRow {
  const { run, grading } = trial;
  const scored = grading.kind === "execution" ? scoreOf(trial) : null;
  const rule = grading.kind === "trigger" ? (grading.rule ?? "any-time") : undefined;
  const activation = scoredVerdict(run.caseKind, run.activation, rule);
  const outcome = grading.kind === "trigger" ? grading.outcome : null;
  return {
    evalId: run.evalId,
    caseKind: run.caseKind,
    arm: run.arm,
    trial: run.trial,
    runId: run.runId,
    status: run.status,
    valid: run.validForScoring,
    invalidReasons: run.invalidReasons,
    verdict: activation.verdict,
    activationReason: activation.reason,
    lateLoad: grading.kind === "trigger" && grading.graded && isLateLoad(run),
    ...(rule === undefined ? {} : { triggerRule: rule }),
    ...(run.activation.firstToolVerdict === undefined
      ? {}
      : {
          firstToolVerdict: run.activation.firstToolVerdict.verdict,
          anyTimeVerdict: run.activation.verdict,
        }),
    catalogOk: run.catalog.ok,
    activationEvidence: run.activatedSkills.map((skill) => ({
      name: skill.name,
      trigger: skill.trigger,
      eventId: skill.eventId,
      invokedAtTurn: skill.invokedAtTurn,
      matchesExpected: skill.matchesExpected,
    })),
    outcome,
    passed: scored ? scored.passed : null,
    score: scored ? scored.score : null,
    failedChecks:
      grading.kind === "execution"
        ? grading.assertions.filter((a) => !a.passed).map((a) => a.id)
        : [],
    wallTimeMs: run.wallTimeMs,
    totalTokens: run.tokenUsage?.total ?? null,
    premiumRequests: run.tokenUsage?.premiumRequests ?? null,
    permissionDenials: run.permissions.rejected,
    deniedKinds: countKinds(run.permissions.rejections),
    skillFilesRead: run.skillFilesRead,
    filesCreated: run.outputs.filter((o) => o.status === "created").length,
    filesModified: run.outputs.filter((o) => o.status === "modified").length,
    deletedFixtureFiles: run.deletedFixtureFiles.length,
    runtimeNotStopped: run.cleanup.stopped === false,
    sandboxNotRemoved: run.cleanup.sandboxRemoved === false,
  };
}

function describeCounts(counts: Record<string, number>): string {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, count]) => `${key} \u00d7${count}`)
    .join(", ");
}

/** The most trials the leftover caveat names; the rest are counted. */
const MAX_LEFTOVERS_LISTED = 5;

/**
 * Says which trials left a runtime running or a workspace on disk, and only the advice that
 * applies. It names no path: the sandboxes are random folders, and a report may be shared.
 */
function describeLeftBehind(rows: readonly TrialRow[]): string {
  const named = rows.slice(0, MAX_LEFTOVERS_LISTED).map((row) => {
    const what = [
      ...(row.runtimeNotStopped ? ["a copilot process may still be running"] : []),
      ...(row.sandboxNotRemoved ? ["its temporary workspace is still on disk"] : []),
    ];
    return `${row.evalId} ${row.arm} #${row.trial} (${what.join(" and ")})`;
  });
  const more = rows.length - named.length;
  const advice = [
    ...(rows.some((row) => row.runtimeNotStopped)
      ? ["Check Task Manager for a leftover copilot-runtime process and end it if one remains."]
      : []),
    ...(rows.some((row) => row.sandboxNotRemoved)
      ? [
          "Delete the leftover folders, which have random 8-character names, under the sandbox root.",
        ]
      : []),
  ];
  const measured = `It does not change what ${rows.length === 1 ? "that trial" : "they"} measured.`;
  return `${plural(rows.length, "trial")} left something behind: ${named.join("; ")}${
    more > 0 ? `; and ${more} more` : ""
  }. ${advice.join(" ")} ${measured}`;
}

function buildCaveats(
  summary: Pick<
    BenchmarkSummary,
    "progress" | "settings" | "trigger" | "execution" | "modelGrading" | "blindComparison" | "taste"
  >,
  rows: readonly TrialRow[],
  skillName: string,
): Caveat[] {
  const caveats: Caveat[] = [];
  const add = (code: CaveatCode, severity: Caveat["severity"], message: string) =>
    caveats.push({ code, severity, message });

  if (summary.progress.missing > 0) {
    add(
      "INCOMPLETE",
      "warning",
      `Incomplete: ${summary.progress.recorded} of ${summary.progress.planned} planned trials have results. The numbers below cover only those.`,
    );
  }

  const invalidRows = rows.filter((row) => !row.valid);
  if (rows.length > 0 && invalidRows.length === rows.length) {
    add("NO_VALID_TRIALS", "warning", "Every trial was invalid, so nothing could be scored.");
  } else if (invalidRows.length > 0) {
    const reasons: Record<string, number> = {};
    for (const row of invalidRows) {
      const reason = row.invalidReasons[0] ?? describeEnd(row.status);
      increment(reasons, reason);
    }
    const single = invalidRows.length === 1;
    add(
      "INVALID_TRIALS",
      "warning",
      `${invalidRows.length} of ${rows.length} trials ${single ? "was" : "were"} invalid and ${single ? "is" : "are"} left out of every rate (${describeCounts(reasons)}). ${single ? "It says" : "They say"} nothing about the skill or the model.`,
    );
  }

  if (summary.settings.repeats < MIN_REPEATS_FOR_COMPARISON) {
    const repeats = summary.trigger?.previous_skill
      ? `The plan calls for ${plural(summary.settings.repeats, "repeat")} per case and version`
      : `Each case ran ${plural(summary.settings.repeats, "time")}`;
    add(
      "LOW_REPEATS",
      "info",
      `${repeats}. That is a smoke check; use --repeats ${MIN_REPEATS_FOR_COMPARISON} or more before comparing anything.`,
    );
  }

  const forcedRows = rows.filter((row) => row.verdict === "forced");
  if (summary.settings.activationMode === "forced") {
    const injectedInto = summary.settings.arms.includes("previous_skill")
      ? "every with-skill and earlier-version trial"
      : "every with-skill trial";
    add(
      "FORCED_ACTIVATION",
      "info",
      `The skill was injected into ${injectedInto} before the case prompt, as /${skillName} would inject it. This run measures what the skill does once it is in use, not whether the model picks it; trigger test measures that.`,
    );
  } else if (forcedRows.length > 0) {
    add(
      "FORCED_TRIALS",
      "warning",
      `${plural(forcedRows.length, "trial")} had the skill injected rather than chosen by the model. They are not automatic triggering and are counted apart from the trigger metrics.`,
    );
  }

  const denied = rows.filter((row) => row.permissionDenials > 0);
  if (denied.length > 0) {
    const kinds: Record<string, number> = {};
    for (const row of denied) {
      for (const [kind, count] of Object.entries(row.deniedKinds)) increment(kinds, kind, count);
    }
    const detail = Object.keys(kinds).length > 0 ? ` (${describeCounts(kinds)})` : "";
    add(
      "PERMISSION_DENIALS",
      "warning",
      `${plural(denied.length, "trial")} had permission requests denied${detail}. A denial does not invalidate a trial; read the transcripts to see whether it changed the result.`,
    );
  }

  const deleting = rows.filter((row) => row.deletedFixtureFiles > 0);
  if (deleting.length > 0) {
    add(
      "DELETED_FIXTURE_FILES",
      "warning",
      `${plural(deleting.length, "trial")} deleted files that were part of the fixture.`,
    );
  }

  const leftBehind = rows.filter((row) => row.runtimeNotStopped || row.sandboxNotRemoved);
  if (leftBehind.length > 0) add("CLEANUP_FAILED", "warning", describeLeftBehind(leftBehind));

  const trigger = summary.trigger;
  if (trigger) {
    if (trigger.cases.length < RECOMMENDED_TRIGGER_CASES) {
      add(
        "FEW_TRIGGER_CASES",
        "info",
        `Only ${plural(trigger.cases.length, "trigger case")}; about ${RECOMMENDED_TRIGGER_CASES} mixed positive and negative prompts are recommended.`,
      );
    }
    const checkMatrix = (matrix: ConfusionMatrix, prefix: string) => {
      const noTrials = `${prefix}No ${trigger.previous_skill ? "graded" : "valid"} trial`;
      if (matrix.TP + matrix.FN === 0) {
        add(
          "NO_POSITIVE_TRIGGER_TRIALS",
          "warning",
          `${noTrials} expected the skill to fire, so recall and F1 are undefined.`,
        );
      }
      if (matrix.TN + matrix.FP === 0) {
        add(
          "NO_NEGATIVE_TRIGGER_TRIALS",
          "warning",
          `${noTrials} expected the skill to stay quiet, so specificity is undefined.`,
        );
      }
    };
    checkMatrix(trigger.confusion, trigger.previous_skill ? "New version: " : "");
    if (trigger.previous_skill) checkMatrix(trigger.previous_skill.confusion, "Previous version: ");
    const previous = trigger.previous_skill?.rule;
    if (
      trigger.rule === "mixed" ||
      previous === "mixed" ||
      (previous &&
        previous !== "no-data" &&
        trigger.rule !== "no-data" &&
        previous !== trigger.rule)
    ) {
      add(
        "MIXED_TRIGGER_RULE",
        "warning",
        "Trigger trials were graded by different rules: first-tool counts only the first call, while any-time counts a load at any point. Do not compare or pool these rates.",
      );
    }
  }

  const comparison = summary.execution?.comparison;
  if (comparison && comparison.paired.unpaired > 0) {
    add(
      "UNPAIRED_TRIALS",
      "info",
      `${plural(comparison.paired.unpaired, "(case, trial) pair")} ${comparison.paired.unpaired === 1 ? "has" : "have"} no scored result in one of the arms, so the paired comparison covers ${plural(comparison.paired.pairs, "pair")}.`,
    );
  }

  const grading = summary.modelGrading;
  if (grading !== null && grading.sessions > 0) {
    const unusable = grading.sessions - grading.usable;
    add(
      "MODEL_GRADED",
      "info",
      `${plural(grading.verdicts, "rubric verdict")} ${grading.verdicts === 1 ? "was" : "were"} given by ${grading.model}, not checked by a program, and count toward pass or fail. They are estimates: the grader was not told which arm did the work, but it can be wrong, and it may guess.${
        unusable > 0
          ? ` ${plural(unusable, "grading session")} gave no usable verdict, so ${unusable === 1 ? "that trial was" : "those trials were"} not scored.`
          : ""
      }`,
    );
  }

  const blind = summary.blindComparison;
  if (blind !== null && (blind.rows.length > 0 || blind.notCompared > 0)) {
    add("BLIND_COMPARED", "info", describeBlindComparison(blind));
  }

  const taste = summary.taste;
  if (taste !== null) {
    const { totals } = taste;
    if (taste.judge.mode === "ai" && totals.unverified > 0) {
      const states = Object.entries(taste.certainty?.states ?? {})
        .filter(([state]) => state !== "current")
        .map(([state, count]) => `${state} \u00d7${count}`)
        .join(", ");
      add(
        "TASTE_JUDGE_UNVERIFIED",
        "warning",
        `Taste judge unverified for ${plural(totals.unverified, "output")} (${states}): ${taste.judge.model} has no current certainty for this run, so ${totals.unverified === 1 ? "that taste check is" : "those taste checks are"} neither passed nor failed and ${totals.unverified === 1 ? "its trial is" : "their trials are"} not scored.`,
      );
    }
    if (taste.judge.mode === "human" && totals.approved + totals.rejected > 0) {
      add(
        "TASTE_HUMAN_REVIEWED",
        "info",
        `Taste results are human-reviewed: ${totals.approved} approved and ${totals.rejected} rejected ${totals.approved + totals.rejected === 1 ? "output counts" : "outputs count"} toward pass or fail.`,
      );
    }
    if (taste.judge.mode === "human" && totals.pending > 0) {
      add(
        "TASTE_PENDING",
        "warning",
        `${plural(totals.pending, "output")} still ${totals.pending === 1 ? "awaits" : "await"} a human taste verdict and ${totals.pending === 1 ? "is" : "are"} neither passed nor failed. Review them on the review page, then run skillforge review load <run> --from <verdicts.json>, then skillforge report <run>.`,
      );
    }
  }
  return caveats;
}

function describeBlindComparison(blind: BlindComparisonSummary): string {
  const [mine, theirs] =
    blind.baselineArm === "previous_skill"
      ? ["this version", "the earlier version"]
      : ["the output with the skill", "the one without"];
  const sentences =
    blind.compared > 0
      ? [
          `${plural(blind.compared, "pair")} of outputs ${blind.compared === 1 ? "was" : "were"} compared blind by ${blind.model}, which preferred ${mine} in ${blind.withSkillPreferred}, ${theirs} in ${blind.baselinePreferred}, and called it a tie in ${blind.ties}.`,
          "A blind comparison is an estimate and does not change pass or fail: the comparator saw the two outputs only as A and B, in a seeded order, but it can be wrong, and it may guess.",
        ]
      : [`No pair of outputs was compared blind by ${blind.model}.`];
  if (blind.failed > 0) {
    sentences.push(`${plural(blind.failed, "comparison")} gave no usable answer.`);
  }
  if (blind.notCompared > 0) {
    const one = blind.notCompared === 1;
    sentences.push(
      `${plural(blind.notCompared, "pair")} scored in both arms ${one ? "was" : "were"} not compared: the run stopped first, or ${one ? "its" : "their"} outputs could not be gathered.`,
    );
  }
  return sentences.join(" ");
}

/** What the grading sessions recorded on the trials they graded; null when none were planned. */
function summarizeModelGrading(
  manifest: Manifest,
  trials: readonly TrialResult[],
): ModelGradingSummary | null {
  if (manifest.modelGrading === undefined) return null;
  const summary: ModelGradingSummary = {
    model: manifest.modelGrading.model,
    sessions: 0,
    usable: 0,
    premiumRequests: null,
    sessionsReporting: 0,
    verdicts: 0,
    passed: 0,
  };
  for (const { grading } of trials) {
    if (grading.kind !== "execution") continue;
    const grader = grading.modelGrader;
    if (grader === undefined) continue;
    summary.sessions += 1;
    if (grader.usable) summary.usable += 1;
    if (grader.premiumRequests !== null) {
      summary.premiumRequests = (summary.premiumRequests ?? 0) + grader.premiumRequests;
      summary.sessionsReporting += 1;
    }
    if (!grading.graded) continue;
    for (const check of grading.assertions) {
      if (check.type !== "rubric") continue;
      summary.verdicts += 1;
      if (check.passed) summary.passed += 1;
    }
  }
  return summary;
}

function blindCounts(): BlindComparisonCounts {
  return { compared: 0, withSkillPreferred: 0, baselinePreferred: 0, ties: 0, failed: 0 };
}

function tallyPreference(counts: BlindComparisonCounts, preferred: Comparison["preferred"]): void {
  if (preferred === null) counts.failed += 1;
  else {
    counts.compared += 1;
    if (preferred === "tie") counts.ties += 1;
    else if (preferred === "with_skill") counts.withSkillPreferred += 1;
    else counts.baselinePreferred += 1;
  }
}

/**
 * What the blind comparisons preferred; null when none were planned. A comparison is only ever of
 * a pair scored in both arms, so one of any other pair means the records do not belong together.
 */
function summarizeBlindComparison(
  manifest: Manifest,
  trials: readonly TrialResult[],
  comparisons: readonly Comparison[],
  caseOrder: ReadonlyMap<string, number>,
): BlindComparisonSummary | null {
  if (manifest.blindComparison === undefined) {
    if (comparisons.length > 0) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        "the benchmark has blind comparisons, but its manifest planned no blind comparison",
      );
    }
    return null;
  }
  const baselineArm = baselineArmOf(manifest.arms);
  if (baselineArm === null) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      "the manifest plans a blind comparison, but the benchmark ran no baseline to compare with",
    );
  }
  const scored = new Set(
    trials
      .filter((trial) => trial.run.caseKind === "execution" && scoreOf(trial) !== null)
      .map(({ run }) => trialId(run.evalId, run.arm, run.trial)),
  );
  const pairOf = (evalId: string, trial: number) => `${evalId}\u0000${trial}`;
  const eligible = new Set(
    manifest.plan
      .filter(
        (entry) =>
          entry.arm === "with_skill" &&
          entry.caseKind === "execution" &&
          scored.has(trialId(entry.evalId, "with_skill", entry.trial)) &&
          scored.has(trialId(entry.evalId, baselineArm, entry.trial)),
      )
      .map((entry) => pairOf(entry.evalId, entry.trial)),
  );

  const summary: BlindComparisonSummary = {
    model: manifest.blindComparison.model,
    baselineArm,
    eligible: eligible.size,
    ...blindCounts(),
    notCompared: 0,
    sessions: 0,
    premiumRequests: null,
    sessionsReporting: 0,
    cases: [],
    rows: [],
  };
  const byCase = new Map<string, BlindComparisonCase>();
  const seen = new Set<string>();
  const ordered = [...comparisons].sort(
    (a, b) => (caseOrder.get(a.evalId) ?? 0) - (caseOrder.get(b.evalId) ?? 0) || a.trial - b.trial,
  );
  for (const record of ordered) {
    const which = `trial ${record.trial} of ${record.evalId}`;
    const pair = pairOf(record.evalId, record.trial);
    const shown = [record.labels.A, record.labels.B];
    if (!shown.includes("with_skill") || !shown.includes(baselineArm)) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `a blind comparison of ${which} compares ${shown.join(" and ")}, not the benchmark's two arms`,
      );
    }
    if (!eligible.has(pair)) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `a blind comparison compares ${which}, which was not scored in both arms`,
      );
    }
    if (seen.has(pair)) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `a blind comparison compares ${which} more than once`,
      );
    }
    seen.add(pair);

    let perCase = byCase.get(record.evalId);
    if (perCase === undefined) {
      perCase = { evalId: record.evalId, ...blindCounts() };
      byCase.set(record.evalId, perCase);
      summary.cases.push(perCase);
    }
    tallyPreference(summary, record.preferred);
    tallyPreference(perCase, record.preferred);
    const comparator = record.comparator;
    if (comparator !== null) {
      summary.sessions += 1;
      if (comparator.premiumRequests !== null) {
        summary.premiumRequests = (summary.premiumRequests ?? 0) + comparator.premiumRequests;
        summary.sessionsReporting += 1;
      }
    }
    summary.rows.push({
      evalId: record.evalId,
      trial: record.trial,
      shownFirst: record.labels.A,
      preferred: record.preferred,
      reasoning: record.reasoning,
      error: record.error?.message ?? null,
      record: comparator?.record ?? null,
    });
  }
  summary.notCompared = eligible.size - seen.size;
  return summary;
}

/** Adds the reported parts; null when none of them reported a cost. */
export function sumReported(parts: readonly (number | null)[]): number | null {
  const known = parts.filter((part): part is number => part !== null);
  return known.length === 0 ? null : known.reduce((sum, part) => sum + part, 0);
}

function costOf(
  premiumRows: readonly TrialRow[],
  trials: number,
  modelGrading: ModelGradingSummary | null,
  blindComparison: BlindComparisonSummary | null,
  taste: TasteSummary | null,
): BenchmarkSummary["cost"] {
  const premiumRequests =
    premiumRows.length === 0
      ? null
      : premiumRows.reduce((sum, row) => sum + (row.premiumRequests ?? 0), 0);
  const cost = { premiumRequests, trialsReporting: premiumRows.length, trials };
  if (taste?.sessions == null) return cost;
  // Taste judge sessions are recorded on their trials' grading, never in the trials' own usage.
  const tasteJudge = taste.sessions.premiumRequests;
  return {
    ...cost,
    tasteJudge,
    total: sumReported([
      premiumRequests,
      modelGrading?.premiumRequests ?? null,
      blindComparison?.premiumRequests ?? null,
      tasteJudge,
    ]),
  };
}

/**
 * Turns a benchmark's recorded trials into the numbers a report shows. It is pure: the executor's
 * end-of-run summary and `skillforge report` both call it on trials read from disk, so a report
 * can never disagree with the artifacts it describes.
 */
export function summarizeBenchmark(input: BenchmarkInput): BenchmarkSummary {
  const { manifest, suite, trials } = input;
  const cases = new Map(suite.cases.map((c) => [c.id, c] as const));
  checkConsistency(input, cases);

  const caseIds = [...new Set(manifest.plan.map((p) => p.evalId))];
  const caseOrder = new Map(caseIds.map((id, index) => [id, index] as const));
  const armOrder = new Map(
    ARMS.filter((arm) => manifest.arms.includes(arm)).map((arm, index) => [arm, index] as const),
  );

  const rows = trials
    .map(rowOf)
    .sort(
      (a, b) =>
        (caseOrder.get(a.evalId) ?? 0) - (caseOrder.get(b.evalId) ?? 0) ||
        a.trial - b.trial ||
        (armOrder.get(a.arm) ?? 0) - (armOrder.get(b.arm) ?? 0),
    );

  const trigger = summarizeTriggers(trials, cases, caseIds, manifest.arms, manifest.plan);
  const execution = summarizeExecution(trials, cases, caseIds, manifest.arms);
  const modelGrading = summarizeModelGrading(manifest, trials);
  const blindComparison = summarizeBlindComparison(
    manifest,
    trials,
    input.comparisons ?? [],
    caseOrder,
  );
  const taste = summarizeTaste(manifest, suite, trials);

  const premiumRows = rows.filter((row) => row.premiumRequests !== null);
  const progress = {
    planned: manifest.plan.length,
    recorded: trials.length,
    missing: manifest.plan.length - trials.length,
  };
  const settings = {
    repeats: manifest.repeats,
    seed: manifest.seed,
    concurrency: manifest.concurrency,
    timeoutMs: manifest.timeoutMs,
    arms: manifest.arms,
    activationMode: manifest.activationMode ?? "auto",
    selection: manifest.selection,
  };

  return {
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    benchmarkId: manifest.benchmarkId,
    kind: manifest.kind,
    tool: manifest.tool,
    startedAt: manifest.createdAt,
    generatedAt: input.generatedAt,
    status: progress.missing === 0 ? "complete" : "incomplete",
    progress,
    skill: manifest.skill,
    ...(manifest.baseline === undefined ? {} : { baseline: manifest.baseline }),
    suite: { id: manifest.suite.id, sha256: manifest.suite.sha256 },
    model: manifest.model,
    runtime: manifest.runtime,
    settings,
    trigger,
    execution,
    cost: costOf(premiumRows, rows.length, modelGrading, blindComparison, taste),
    modelGrading,
    blindComparison,
    taste,
    trials: rows,
    caveats: buildCaveats(
      { progress, settings, trigger, execution, modelGrading, blindComparison, taste },
      rows,
      manifest.skill.name,
    ),
    statisticsNote: STATISTICS_NOTE,
  };
}
