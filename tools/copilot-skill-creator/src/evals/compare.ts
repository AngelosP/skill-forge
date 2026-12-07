import { buildAxes } from "../reporting/axes.ts";
import type { ActivationMode } from "../runtime/copilot/types.ts";
import type { Arm, BaselineArm, BenchmarkKind, Manifest } from "../schemas/run.ts";
import { ARMS } from "../schemas/run.ts";
import type { SuiteCase } from "../schemas/suite.ts";
import type { FileChange, TreeDiff } from "../skills/diff.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { jsonDeepEqual } from "../utils/json.ts";
import { plural } from "../utils/text.ts";
import {
  type ArmSummary,
  type BenchmarkSummary,
  type ConfusionMatrix,
  MIN_REPEATS_FOR_COMPARISON,
  STATISTICS_NOTE,
  sumReported,
  type TriggerRuleUsed,
} from "./analytics.ts";
import type { LoadedBenchmark } from "./artifacts.ts";
import { compareTaste, type TasteComparison, type TasteUnknownReason } from "./taste-compare.ts";

export const COMPARISON_SCHEMA_VERSION = 1;

/** One benchmark folder, read back and summarized, with the description of the version it tested. */
export interface RunToCompare {
  loaded: LoadedBenchmark;
  summary: BenchmarkSummary;
  /** The tested version's description; null when its SKILL.md has none or could not be read. */
  description: string | null;
}

export interface CompareInput {
  before: RunToCompare;
  after: RunToCompare;
  /** The two tested versions' files compared, or why they could not be. */
  files: TreeDiff | { problem: string };
  generatedAt: string;
}

/** A figure in each run; the delta is after minus before, and null unless both are known. */
export interface Change {
  before: number | null;
  after: number | null;
  delta: number | null;
}

export interface ComparedRun {
  runDir: string;
  benchmarkId: string;
  startedAt: string;
  status: BenchmarkSummary["status"];
  progress: BenchmarkSummary["progress"];
  skill: {
    name: string;
    skillMdSha256: string;
    snapshotSha256: string;
    description: string | null;
  };
  suite: BenchmarkSummary["suite"];
  model: string;
  activationMode: ActivationMode;
  repeats: number;
  arms: Arm[];
  runtime: Manifest["runtime"];
  tool: Manifest["tool"];
  /** The run's own warnings, which its report explains, and what reading its folder turned up. */
  caveats: string[];
}

export type CompareCaveatCode =
  | "SAME_BENCHMARK"
  | "SAME_SKILL"
  | "DIFFERENT_SKILL"
  | "AFTER_STARTED_FIRST"
  | "DIFFERENT_SUITE"
  | "TASKS_CHANGED"
  | "CASES_ADDED_OR_REMOVED"
  | "UNSCORED_CASES"
  | "NO_SHARED_CASES"
  | "DIFFERENT_MODEL"
  | "DIFFERENT_ACTIVATION"
  | "DIFFERENT_TRIGGER_RULE"
  | "DIFFERENT_BASELINE"
  | "DIFFERENT_REPEATS"
  | "DIFFERENT_RUNTIME"
  | "INCOMPLETE"
  | "LOW_REPEATS"
  | "DIFFERENT_TASTE_JUDGE"
  | "TASTE_REGRESSION"
  | "TASTE_UNKNOWN";

export interface CompareCaveat {
  code: CompareCaveatCode;
  severity: "info" | "warning";
  message: string;
}

/** With-skill trials of one case: scored, and passed. For a trigger case, graded and as expected. */
export interface CaseTally {
  scored: number;
  passed: number;
}

export type CaseChangeKind =
  | "better"
  | "worse"
  | "same"
  | "unscored"
  | "task-changed"
  | "removed"
  | "added";

export interface CaseChange {
  caseId: string;
  /** The after run's prompt, or the before run's when only it has the case. */
  prompt: string;
  /** Whether the skill should be used, for a trigger case; null for an execution case. */
  shouldInvoke: boolean | null;
  /** Null when the run does not have the case. */
  before: CaseTally | null;
  after: CaseTally | null;
  change: CaseChangeKind;
  /** Why a case both runs have is a different task in each; null otherwise. */
  taskChange: string | null;
}

export type Direction = "higher" | "lower" | "equal";

/** The cases both runs have as the same task, which are the only ones compared. */
export interface SharedResult {
  cases: number;
  /** Those scored in both runs, which the totals count. */
  scoredInBoth: number;
  before: CaseTally;
  after: CaseTally;
  /** The after run's share of passed trials against the before run's; null when nothing was scored in both. */
  direction: Direction | null;
  better: string[];
  worse: string[];
  same: string[];
  unscored: string[];
  /** Passed in every scored trial before, and in none after. */
  broken: string[];
  /** Passed in no scored trial before, and in every one after. */
  fixed: string[];
}

export interface ArmChange {
  arm: Arm;
  /** Null for a run that did not have the arm. */
  scored: { before: number | null; after: number | null };
  passed: { before: number | null; after: number | null };
  passRate: Change;
  meanScore: Change;
  wallTimeMs: Change;
  meanTotalTokens: Change;
  premiumRequests: Change;
}

export interface ExecutionComparison {
  /** Over every case each run had; when the suites differ, `shared` is the fair comparison. */
  arms: ArmChange[];
  baselineArm: { before: BaselineArm | null; after: BaselineArm | null };
  /** The skill's pass rate minus its baseline's in each run; the delta needs the same baseline. */
  lift: Change;
  cases: CaseChange[];
  shared: SharedResult;
}

export interface TriggerComparison {
  /** Candidate metrics only; the previous-version arm of either run is never pooled in. */
  rules: { before: TriggerRuleUsed; after: TriggerRuleUsed };
  confusion: { before: ConfusionMatrix; after: ConfusionMatrix };
  precision: Change;
  recall: Change;
  specificity: Change;
  f1: Change;
  cases: CaseChange[];
  shared: SharedResult;
  /** On the shared cases that should not use the skill: graded trials, and those that used it. */
  falsePositives: {
    before: { graded: number; invoked: number };
    after: { graded: number; invoked: number };
    direction: Direction | null;
  };
}

export interface SkillChange {
  /** The tested snapshots hash the same (the hash leaves out evals/). */
  sameFiles: boolean;
  name: { before: string; after: string };
  description: { before: string | null; after: string | null; changed: boolean };
  files: {
    counts: TreeDiff["counts"];
    changes: Pick<FileChange, "path" | "status" | "toolSide">[];
  } | null;
  /** Why the files could not be compared, when they could not. */
  filesProblem: string | null;
}

/** One of the six questions, answered for each run; never folded into one score. */
export interface AxisChange {
  question: string;
  before: string;
  after: string;
}

export interface BenchmarkComparison {
  schemaVersion: typeof COMPARISON_SCHEMA_VERSION;
  kind: BenchmarkKind;
  generatedAt: string;
  before: ComparedRun;
  after: ComparedRun;
  caveats: CompareCaveat[];
  skill: SkillChange;
  axes: AxisChange[];
  execution: ExecutionComparison | null;
  trigger: TriggerComparison | null;
  /** Taste checks of shared cases; absent when neither run has taste checks. */
  taste?: TasteComparison;
  /**
   * Premium requests as each runtime reported them. The taste judge and the total appear only when
   * either run used an AI taste judge.
   */
  cost: {
    trials: Change;
    modelGrading: Change;
    blindComparison: Change;
    tasteJudge?: Change;
    total?: Change;
  };
  statisticsNote: string;
}

export const COMPARISON_STATISTICS_NOTE = `${STATISTICS_NOTE} Two runs of the same version also differ by chance; running a version twice shows how much.`;

function change(before: number | null, after: number | null): Change {
  return { before, after, delta: before === null || after === null ? null : after - before };
}

/** a/b against c/d without division, so equal shares are exactly equal. */
function directionOf(a: number, b: number, c: number, d: number): Direction | null {
  if (b === 0 || d === 0) return null;
  const left = a * d;
  const right = c * b;
  return left > right ? "higher" : left < right ? "lower" : "equal";
}

const KIND_WORDS: Record<BenchmarkKind, string> = {
  eval: "an A/B evaluation",
  trigger: "a trigger test",
};

/** What a case asks of the run: its description and tags only label it, so they are left out. */
function taskOf(testCase: SuiteCase): unknown {
  return testCase.kind === "trigger"
    ? {
        kind: testCase.kind,
        prompt: testCase.prompt,
        shouldInvoke: testCase.shouldInvoke,
        fixture: testCase.fixture ?? null,
      }
    : {
        kind: testCase.kind,
        prompt: testCase.prompt,
        fixture: testCase.fixture ?? null,
        expectedArtifacts: testCase.expectedArtifacts,
        assertions: testCase.assertions,
      };
}

/** The fixture hashes a run's trials of a case recorded. */
function fixtureHashes(loaded: LoadedBenchmark, caseId: string): Set<string> {
  const hashes = new Set<string>();
  for (const { run } of loaded.trials) {
    if (run.evalId === caseId && run.fixtureSha256 !== null) hashes.add(run.fixtureSha256);
  }
  return hashes;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((value) => b.has(value));
}

/** Why the two runs' versions of a case are different tasks, or null when they are the same. */
function taskChangeOf(before: RunToCompare, after: RunToCompare, caseId: string): string | null {
  const a = before.loaded.suite.cases.find((c) => c.id === caseId);
  const b = after.loaded.suite.cases.find((c) => c.id === caseId);
  if (a === undefined || b === undefined || !jsonDeepEqual(taskOf(a), taskOf(b))) {
    return "its definition changed (prompt, expected answer, fixture path, expected files or checks)";
  }
  const fixturesBefore = fixtureHashes(before.loaded, caseId);
  const fixturesAfter = fixtureHashes(after.loaded, caseId);
  if (
    fixturesBefore.size > 0 &&
    fixturesAfter.size > 0 &&
    !sameSet(fixturesBefore, fixturesAfter)
  ) {
    return "its fixture files changed";
  }
  return null;
}

interface CaseRow {
  caseId: string;
  prompt: string;
  shouldInvoke: boolean | null;
  tally: CaseTally;
}

function classify(before: CaseTally, after: CaseTally): CaseChangeKind {
  const direction = directionOf(after.passed, after.scored, before.passed, before.scored);
  if (direction === null) return "unscored";
  return direction === "higher" ? "better" : direction === "lower" ? "worse" : "same";
}

/** Every case either run has, the before run's first, each with how it changed. */
function compareCases(
  before: RunToCompare,
  after: RunToCompare,
  rowsBefore: readonly CaseRow[],
  rowsAfter: readonly CaseRow[],
): { cases: CaseChange[]; shared: SharedResult } {
  const afterById = new Map(rowsAfter.map((row) => [row.caseId, row]));
  const beforeIds = new Set(rowsBefore.map((row) => row.caseId));
  const cases: CaseChange[] = [];
  const shared: SharedResult = {
    cases: 0,
    scoredInBoth: 0,
    before: { scored: 0, passed: 0 },
    after: { scored: 0, passed: 0 },
    direction: null,
    better: [],
    worse: [],
    same: [],
    unscored: [],
    broken: [],
    fixed: [],
  };
  for (const row of rowsBefore) {
    const other = afterById.get(row.caseId);
    if (other === undefined) {
      cases.push({
        caseId: row.caseId,
        prompt: row.prompt,
        shouldInvoke: row.shouldInvoke,
        before: row.tally,
        after: null,
        change: "removed",
        taskChange: null,
      });
      continue;
    }
    const taskChange = taskChangeOf(before, after, row.caseId);
    const kind = taskChange === null ? classify(row.tally, other.tally) : "task-changed";
    cases.push({
      caseId: row.caseId,
      prompt: other.prompt,
      shouldInvoke: other.shouldInvoke,
      before: row.tally,
      after: other.tally,
      change: kind,
      taskChange,
    });
    if (taskChange !== null) continue;
    shared.cases += 1;
    if (kind === "unscored") {
      shared.unscored.push(row.caseId);
      continue;
    }
    shared.scoredInBoth += 1;
    shared.before.scored += row.tally.scored;
    shared.before.passed += row.tally.passed;
    shared.after.scored += other.tally.scored;
    shared.after.passed += other.tally.passed;
    shared[kind === "better" ? "better" : kind === "worse" ? "worse" : "same"].push(row.caseId);
    if (row.tally.passed === row.tally.scored && other.tally.passed === 0) {
      shared.broken.push(row.caseId);
    }
    if (row.tally.passed === 0 && other.tally.passed === other.tally.scored) {
      shared.fixed.push(row.caseId);
    }
  }
  for (const row of rowsAfter) {
    if (beforeIds.has(row.caseId)) continue;
    cases.push({
      caseId: row.caseId,
      prompt: row.prompt,
      shouldInvoke: row.shouldInvoke,
      before: null,
      after: row.tally,
      change: "added",
      taskChange: null,
    });
  }
  shared.direction = directionOf(
    shared.after.passed,
    shared.after.scored,
    shared.before.passed,
    shared.before.scored,
  );
  return { cases, shared };
}

function executionRows(summary: BenchmarkSummary): CaseRow[] {
  return (summary.execution?.cases ?? []).map((testCase) => ({
    caseId: testCase.caseId,
    prompt: testCase.prompt,
    shouldInvoke: null,
    tally: {
      scored: testCase.arms.with_skill?.scored ?? 0,
      passed: testCase.arms.with_skill?.passed ?? 0,
    },
  }));
}

function triggerRows(summary: BenchmarkSummary): CaseRow[] {
  return (summary.trigger?.cases ?? []).map((testCase) => ({
    caseId: testCase.caseId,
    prompt: testCase.prompt,
    shouldInvoke: testCase.expected,
    tally: { scored: testCase.graded, passed: testCase.matchedExpectation },
  }));
}

function armChange(arm: Arm, a: ArmSummary | null, b: ArmSummary | null): ArmChange {
  return {
    arm,
    scored: { before: a?.scored ?? null, after: b?.scored ?? null },
    passed: { before: a?.passed ?? null, after: b?.passed ?? null },
    passRate: change(a?.passRate ?? null, b?.passRate ?? null),
    meanScore: change(a?.meanScore ?? null, b?.meanScore ?? null),
    wallTimeMs: change(a?.wallTimeMs.mean ?? null, b?.wallTimeMs.mean ?? null),
    meanTotalTokens: change(a?.tokens.meanTotal ?? null, b?.tokens.meanTotal ?? null),
    premiumRequests: change(a?.premiumRequests.total ?? null, b?.premiumRequests.total ?? null),
  };
}

function compareExecution(before: RunToCompare, after: RunToCompare): ExecutionComparison {
  const a = before.summary.execution;
  const b = after.summary.execution;
  const arms = ARMS.filter(
    (arm) => (a?.arms[arm] ?? null) !== null || (b?.arms[arm] ?? null) !== null,
  ).map((arm) => armChange(arm, a?.arms[arm] ?? null, b?.arms[arm] ?? null));
  const baselineArm = { before: a?.baselineArm ?? null, after: b?.baselineArm ?? null };
  const liftBefore = a?.comparison?.passRateDelta ?? null;
  const liftAfter = b?.comparison?.passRateDelta ?? null;
  const lift =
    baselineArm.before === baselineArm.after
      ? change(liftBefore, liftAfter)
      : { before: liftBefore, after: liftAfter, delta: null };
  return {
    arms,
    baselineArm,
    lift,
    ...compareCases(before, after, executionRows(before.summary), executionRows(after.summary)),
  };
}

function compareTrigger(before: RunToCompare, after: RunToCompare): TriggerComparison {
  const empty: ConfusionMatrix = { TP: 0, FN: 0, FP: 0, TN: 0 };
  const a = before.summary.trigger;
  const b = after.summary.trigger;
  const rules = { before: a?.rule ?? "no-data", after: b?.rule ?? "no-data" } as const;
  const metric = (key: keyof NonNullable<typeof a>["metrics"]): Change => {
    const result = change(a?.metrics[key] ?? null, b?.metrics[key] ?? null);
    if (rules.before !== rules.after || rules.before === "mixed") result.delta = null;
    return result;
  };
  const { cases, shared } = compareCases(
    before,
    after,
    triggerRows(before.summary),
    triggerRows(after.summary),
  );
  const comparable = new Set([...shared.better, ...shared.worse, ...shared.same]);
  const negatives = (summary: BenchmarkSummary) => {
    const rows = (summary.trigger?.cases ?? []).filter(
      (testCase) => !testCase.expected && comparable.has(testCase.caseId),
    );
    return {
      graded: rows.reduce((total, testCase) => total + testCase.graded, 0),
      invoked: rows.reduce((total, testCase) => total + testCase.invoked, 0),
    };
  };
  const fpBefore = negatives(before.summary);
  const fpAfter = negatives(after.summary);
  return {
    rules,
    confusion: { before: a?.confusion ?? empty, after: b?.confusion ?? empty },
    precision: metric("precision"),
    recall: metric("recall"),
    specificity: metric("specificity"),
    f1: metric("f1"),
    cases,
    shared,
    falsePositives: {
      before: fpBefore,
      after: fpAfter,
      direction: directionOf(fpAfter.invoked, fpAfter.graded, fpBefore.invoked, fpBefore.graded),
    },
  };
}

function comparedRun(run: RunToCompare): ComparedRun {
  const { summary, loaded } = run;
  return {
    runDir: loaded.dir,
    benchmarkId: summary.benchmarkId,
    startedAt: summary.startedAt,
    status: summary.status,
    progress: summary.progress,
    skill: {
      name: summary.skill.name,
      skillMdSha256: summary.skill.skillMdSha256,
      snapshotSha256: summary.skill.snapshotSha256,
      description: run.description,
    },
    suite: summary.suite,
    model: summary.model,
    activationMode: summary.settings.activationMode,
    repeats: summary.settings.repeats,
    arms: summary.settings.arms,
    runtime: summary.runtime,
    tool: summary.tool,
    caveats: [
      ...loaded.warnings,
      ...loaded.interrupted.map(
        (folder) => `The trial in ${folder} started but never finished, so it is not counted.`,
      ),
      ...summary.caveats.filter((c) => c.severity === "warning").map((c) => c.message),
    ],
  };
}

function skillChange(input: CompareInput): SkillChange {
  const { before, after, files } = input;
  return {
    sameFiles: before.summary.skill.snapshotSha256 === after.summary.skill.snapshotSha256,
    name: { before: before.summary.skill.name, after: after.summary.skill.name },
    description: {
      before: before.description,
      after: after.description,
      changed: before.description !== after.description,
    },
    files:
      "problem" in files
        ? null
        : {
            counts: files.counts,
            changes: files.changes.map(({ path, status, toolSide }) => ({
              path,
              status,
              toolSide,
            })),
          },
    filesProblem: "problem" in files ? files.problem : null,
  };
}

function axesOf(before: BenchmarkSummary, after: BenchmarkSummary): AxisChange[] {
  const a = buildAxes(before);
  const b = buildAxes(after);
  return b.map((axis, index) => {
    const earlier = a[index];
    const question =
      earlier === undefined || earlier.question === axis.question
        ? axis.question
        : `${earlier.question} / ${axis.question}`;
    return { question, before: earlier?.answer ?? "", after: axis.answer };
  });
}

function times(count: number): string {
  return count === 1 ? "once" : count === 2 ? "twice" : `${count} times`;
}

function baselineWords(arm: BaselineArm | null, first: boolean): string {
  if (arm === null) return "ran the skill alone";
  const what = arm === "previous_skill" ? "an earlier version" : "no skill";
  return `compared ${first ? "the skill" : "it"} with ${what}`;
}

function activationWords(mode: ActivationMode, first: boolean): string {
  return mode === "forced"
    ? `injected ${first ? "the skill" : "it"}`
    : `let the model choose ${first ? "the skill" : "it"}`;
}

function versionText(runtime: Manifest["runtime"]): string {
  return `SDK ${runtime.sdkVersion}, runtime ${runtime.runtimeVersion ?? "unknown"}`;
}

function ruleWords(rule: TriggerRuleUsed): string {
  if (rule === "no-data") return "no recorded grading";
  if (rule === "mixed") return "a mix of rules";
  return rule === "any-time" ? "the skill loaded at any point" : "the model's first tool call";
}

function caveatsOf(
  input: CompareInput,
  cases: readonly CaseChange[],
  shared: SharedResult,
  baselines: ExecutionComparison["baselineArm"] | null,
  taste: TasteComparison | null,
): CompareCaveat[] {
  const a = input.before.summary;
  const b = input.after.summary;
  const caveats: CompareCaveat[] = [];
  const add = (code: CompareCaveatCode, severity: CompareCaveat["severity"], message: string) =>
    caveats.push({ code, severity, message });
  const list = (ids: readonly string[]) => ids.join(", ");

  if (a.benchmarkId === b.benchmarkId) {
    add(
      "SAME_BENCHMARK",
      "warning",
      `Both folders hold benchmark ${a.benchmarkId}, so one is a copy of the other and they cannot show a change.`,
    );
  }
  if (a.skill.snapshotSha256 === b.skill.snapshotSha256) {
    add(
      "SAME_SKILL",
      "info",
      "Both runs tested the same skill files, so any difference between them is run-to-run variation, not a change to the skill.",
    );
  }
  if (a.skill.name !== b.skill.name) {
    add(
      "DIFFERENT_SKILL",
      "warning",
      `The runs tested different skills (${a.skill.name} before, ${b.skill.name} after).`,
    );
  }
  if (Date.parse(b.startedAt) < Date.parse(a.startedAt)) {
    add(
      "AFTER_STARTED_FIRST",
      "warning",
      "The after run started before the before run; check that the folders are in the order you meant.",
    );
  }
  if (a.suite.sha256 !== b.suite.sha256) {
    add(
      "DIFFERENT_SUITE",
      "warning",
      `The runs used different suites (${a.suite.id} sha256 ${a.suite.sha256.slice(0, 12)} before, ${b.suite.id} sha256 ${b.suite.sha256.slice(0, 12)} after). Only cases that are the same task in both are compared.`,
    );
  }
  const changed = cases.filter((c) => c.change === "task-changed").map((c) => c.caseId);
  if (changed.length > 0) {
    const one = changed.length === 1;
    add(
      "TASKS_CHANGED",
      "warning",
      `${plural(changed.length, "case")} ${one ? "is" : "are"} in both runs but ${one ? "is" : "are"} a different task in each, so ${one ? "it is" : "they are"} not compared: ${list(changed)}.`,
    );
  }
  const removed = cases.filter((c) => c.change === "removed").map((c) => c.caseId);
  const added = cases.filter((c) => c.change === "added").map((c) => c.caseId);
  if (removed.length + added.length > 0) {
    const parts = [
      removed.length > 0 ? `only the before run has ${list(removed)}` : "",
      added.length > 0 ? `only the after run has ${list(added)}` : "",
    ].filter((part) => part !== "");
    const sentence = parts.join(", and ");
    add(
      "CASES_ADDED_OR_REMOVED",
      "info",
      `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}. ${removed.length + added.length === 1 ? "It is" : "They are"} listed but not compared.`,
    );
  }
  if (shared.cases === 0) {
    add(
      "NO_SHARED_CASES",
      "warning",
      "No case is the same task in both runs, so nothing can be compared case by case.",
    );
  }
  if (shared.unscored.length > 0) {
    const one = shared.unscored.length === 1;
    const trials =
      input.before.summary.kind === "eval" ? "scored with-skill trial" : "scored trial";
    add(
      "UNSCORED_CASES",
      "warning",
      `${plural(shared.unscored.length, "shared case")} ${one ? "has" : "have"} no ${trials} in one of the runs, so the totals leave ${one ? "it" : "them"} out: ${list(shared.unscored)}.`,
    );
  }
  if (a.model !== b.model) {
    add(
      "DIFFERENT_MODEL",
      "warning",
      `The runs used different models (${a.model} before, ${b.model} after), so a difference may come from the model rather than the skill.`,
    );
  }
  if (a.settings.activationMode !== b.settings.activationMode) {
    add(
      "DIFFERENT_ACTIVATION",
      "warning",
      `The before run ${activationWords(a.settings.activationMode, true)} and the after run ${activationWords(b.settings.activationMode, false)}, so their activation is not comparable.`,
    );
  }
  if (
    a.trigger !== null &&
    b.trigger !== null &&
    (a.trigger.rule !== b.trigger.rule || a.trigger.rule === "mixed")
  ) {
    add(
      "DIFFERENT_TRIGGER_RULE",
      "warning",
      `The trigger grading rules are not comparable (${ruleWords(a.trigger.rule)} before, ${ruleWords(b.trigger.rule)} after). Rate deltas are withheld; case counts and directions describe recorded grades, not a change in skill quality. Rerun both with the same --trigger-rule.`,
    );
  }
  if (baselines !== null && baselines.before !== baselines.after) {
    add(
      "DIFFERENT_BASELINE",
      "warning",
      `The before run ${baselineWords(baselines.before, true)} and the after run ${baselineWords(baselines.after, false)}, so their lifts are not compared.`,
    );
  }
  if (a.settings.repeats !== b.settings.repeats) {
    add(
      "DIFFERENT_REPEATS",
      "info",
      `The runs repeated each case a different number of times (${a.settings.repeats} before, ${b.settings.repeats} after), so their counts are compared as shares.`,
    );
  }
  if (
    a.runtime.sdkVersion !== b.runtime.sdkVersion ||
    a.runtime.runtimeVersion !== b.runtime.runtimeVersion ||
    a.runtime.protocolVersion !== b.runtime.protocolVersion
  ) {
    add(
      "DIFFERENT_RUNTIME",
      "info",
      `The runs used different Copilot versions (${versionText(a.runtime)} before; ${versionText(b.runtime)} after).`,
    );
  }
  const incomplete = [a, b].filter((summary) => summary.status === "incomplete");
  if (incomplete.length > 0) {
    const counts = (summary: BenchmarkSummary) =>
      `${summary.progress.recorded} of ${summary.progress.planned} planned trials recorded`;
    add(
      "INCOMPLETE",
      "warning",
      incomplete.length === 2
        ? `Both runs are incomplete (${counts(a)} before, ${counts(b)} after), so they may be missing results.`
        : `The ${incomplete[0] === a ? "before" : "after"} run is incomplete (${counts(incomplete[0] ?? a)}), so it may be missing results.`,
    );
  }
  const low = [a, b].filter((summary) => summary.settings.repeats < MIN_REPEATS_FOR_COMPARISON);
  if (low.length > 0) {
    add(
      "LOW_REPEATS",
      "warning",
      low.length === 2
        ? `Both runs repeated each case fewer than the ${MIN_REPEATS_FOR_COMPARISON} times a comparison needs (${a.settings.repeats} before, ${b.settings.repeats} after); treat any difference as a smoke check.`
        : `The ${low[0] === a ? "before" : "after"} run repeated each case ${times(low[0]?.settings.repeats ?? 0)}, fewer than the ${MIN_REPEATS_FOR_COMPARISON} a comparison needs; treat any difference as a smoke check.`,
    );
  }
  if (taste !== null) tasteCaveats(taste, add, tastedSharedCases(input, cases));
  return caveats;
}

const UNKNOWN_WORDS: Record<TasteUnknownReason, string> = {
  pending: "human verdicts pending",
  unverified: "AI judge unverified",
  missing: "outputs missing",
  invalid: "invalid trials",
};

/** Shared, same-task cases that have a taste check in either run. */
function tastedSharedCases(
  input: CompareInput,
  cases: readonly { caseId: string; change: string }[],
): string[] {
  const tasted = new Set(
    [input.before, input.after].flatMap((run) =>
      (run.summary.taste?.checks ?? []).map((check) => check.evalId),
    ),
  );
  return cases
    .filter((c) => c.change !== "task-changed" && c.change !== "removed" && c.change !== "added")
    .map((c) => c.caseId)
    .filter((id) => tasted.has(id));
}

function tasteCaveats(
  taste: TasteComparison,
  add: (code: CompareCaveatCode, severity: CompareCaveat["severity"], message: string) => void,
  tasted: readonly string[],
): void {
  if (taste.withheld !== null) {
    add(
      "DIFFERENT_TASTE_JUDGE",
      "warning",
      `Taste results are not compared because ${taste.withheld}. Rerun both with the same taste judge settings to compare them.${
        tasted.length === 0
          ? ""
          : ` Known taste results still count toward pass or fail, so an execution change in ${plural(tasted.length, "case")} with a taste check may come from the judge change alone: ${tasted.join(", ")}.`
      }`,
    );
    return;
  }
  const regressed = taste.cases.filter((c) => c.change === "regression").map((c) => c.caseId);
  if (regressed.length > 0) {
    add(
      "TASTE_REGRESSION",
      "warning",
      `Taste got worse in ${plural(regressed.length, "case")}: a smaller share of outputs is approved than before, so previously approved outputs are now worse (${regressed.join(", ")}).`,
    );
  }
  const unknown = taste.cases.filter((c) => c.change === "unknown");
  if (unknown.length > 0) {
    add(
      "TASTE_UNKNOWN",
      "info",
      `The taste change is unknown, not a regression, in ${plural(unknown.length, "case")}: ${unknown.map((c) => `${c.caseId} (${c.unknownBecause.map((reason) => UNKNOWN_WORDS[reason]).join(", ")})`).join(", ")}.`,
    );
  }
}

/**
 * Compares two benchmarks of the same kind, usually the same suite before and after a change to
 * the skill. Cases are matched by id and compared only when both runs ran the same task; every
 * figure is an observed count, and no difference is called significant.
 */
export function compareBenchmarks(input: CompareInput): BenchmarkComparison {
  const { before, after } = input;
  const kind = before.summary.kind;
  if (after.summary.kind !== kind) {
    throw new SkillforgeError(
      "USAGE",
      `The before run is ${KIND_WORDS[kind]} and the after run is ${KIND_WORDS[after.summary.kind]}; compare two runs of the same kind.`,
    );
  }
  const execution = kind === "eval" ? compareExecution(before, after) : null;
  const trigger = kind === "trigger" ? compareTrigger(before, after) : null;
  const { cases, shared } = execution ?? trigger ?? { cases: [], shared: null };
  if (shared === null)
    throw new Error("unreachable: a benchmark is an evaluation or a trigger test");
  const a = before.summary;
  const b = after.summary;
  const taste = compareTaste(
    { before: before.loaded.manifest.tasteJudge, after: after.loaded.manifest.tasteJudge },
    a,
    b,
    cases
      .filter((c) => c.change !== "task-changed" && c.change !== "removed" && c.change !== "added")
      .map((c) => c.caseId),
  );
  const tasteCost = a.cost.total !== undefined || b.cost.total !== undefined;
  return {
    schemaVersion: COMPARISON_SCHEMA_VERSION,
    kind,
    generatedAt: input.generatedAt,
    before: comparedRun(before),
    after: comparedRun(after),
    caveats: caveatsOf(input, cases, shared, execution?.baselineArm ?? null, taste),
    skill: skillChange(input),
    axes: axesOf(a, b),
    execution,
    trigger,
    ...(taste === null ? {} : { taste }),
    cost: {
      trials: change(a.cost.premiumRequests, b.cost.premiumRequests),
      modelGrading: change(
        a.modelGrading?.premiumRequests ?? null,
        b.modelGrading?.premiumRequests ?? null,
      ),
      blindComparison: change(
        a.blindComparison?.premiumRequests ?? null,
        b.blindComparison?.premiumRequests ?? null,
      ),
      ...(tasteCost
        ? {
            tasteJudge: change(a.cost.tasteJudge ?? null, b.cost.tasteJudge ?? null),
            total: change(totalOf(a), totalOf(b)),
          }
        : {}),
    },
    statisticsNote: COMPARISON_STATISTICS_NOTE,
  };
}

/** Every premium request a run reported, whether or not it used an AI taste judge. */
function totalOf(summary: BenchmarkSummary): number | null {
  if (summary.cost.total !== undefined) return summary.cost.total;
  return sumReported([
    summary.cost.premiumRequests,
    summary.modelGrading?.premiumRequests ?? null,
    summary.blindComparison?.premiumRequests ?? null,
  ]);
}
