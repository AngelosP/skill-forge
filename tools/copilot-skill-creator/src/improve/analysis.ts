import path from "node:path";
import type { FailedCheck, RunStatus, TrialResult, Verdict } from "../evals/analytics.ts";
import { type LoadedBenchmark, readTrialTranscript } from "../evals/artifacts.ts";
import { parseFinalAnswer } from "../evals/transcript.ts";
import type { BaselineArm, BenchmarkKind, CaseKind, RunRecord } from "../schemas/run.ts";
import type { Diagnostic, Severity } from "../skills/frontmatter.ts";
import { validateSkillDir } from "../skills/validator.ts";
import { errorMessage } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";

export const ANALYSIS_SCHEMA_VERSION = 1;

/**
 * Why a case of the with-skill arm fell short, decided from the record alone, in this order of
 * precedence. Only the evidence a run records is used; what the skill should have said is left to
 * `needs-judgement`.
 */
export const CASE_CAUSES = [
  "not-scored",
  "nonactivation",
  "false-activation",
  "permission-tool",
  "flaky",
  "suspect-evaluator",
  "needs-judgement",
] as const;

/**
 * A taste check rejected the answer as not the reviewer's style. It is counted only in analyses
 * that include taste checks, so an analysis without them stays exactly as it was.
 */
export const STYLE_DISAGREEMENT = "style-disagreement";

/** Every cause in order of precedence, including `style-disagreement` (after `permission-tool`). */
export const CASE_CAUSES_WITH_TASTE = [
  "not-scored",
  "nonactivation",
  "false-activation",
  "permission-tool",
  STYLE_DISAGREEMENT,
  "flaky",
  "suspect-evaluator",
  "needs-judgement",
] as const;
export type CaseCause = (typeof CASE_CAUSES_WITH_TASTE)[number];
type BaseCaseCause = (typeof CASE_CAUSES)[number];

/** What each cause means and what to test next, for a reader of the report. */
export const CAUSE_GUIDANCE: Readonly<Record<CaseCause, { meaning: string; next: string }>> = {
  "not-scored": {
    meaning: "No trial of the case could be scored.",
    next: "Fix why its trials were invalid (`skillforge doctor` checks the setup), then run the case again.",
  },
  nonactivation: {
    meaning:
      "The skill was not used in the trials that failed; for a trigger case, it should have been and was not.",
    next: "Check that the description covers requests like this prompt; `skillforge optimize description` searches for one that does.",
  },
  "false-activation": {
    meaning: "The skill was used for a request it should have left alone.",
    next: "Narrow the description so it no longer claims requests like this one, and keep this case as a should-not-invoke check.",
  },
  "permission-tool": {
    meaning:
      "Every failing trial was refused a command, network or MCP request, or had a tool call fail where the passing trials had none.",
    next: "Read the refused requests and failed tool calls in the trial cards, and change the skill so it does not depend on them.",
  },
  [STYLE_DISAGREEMENT]: {
    meaning:
      "A taste check rejected the answer in every failing trial: it is not the style wanted.",
    next: "Read the taste reasons and compare the answer with the liked examples; `skillforge improve` revises the instructions from these failures.",
  },
  flaky: {
    meaning: "The case both passed and failed with the skill in use.",
    next: "Run more repeats to measure how often it fails, and compare a passing trial's transcript with a failing one.",
  },
  "suspect-evaluator": {
    meaning: "A check failed in every scored trial of both arms, so the check itself may be wrong.",
    next: "Review the check in the suite before changing the skill; skillforge never changes a check.",
  },
  "needs-judgement": {
    meaning: "The fault lies in what the skill tells the model, or in the case itself.",
    next: "Compare the failed checks with the final answer and the skill's instructions; `skillforge improve` revises the instructions from these failures.",
  },
};

/** Read requests are refused often and harmlessly, so only other kinds count as evidence. */
const WEAK_REJECTION_KINDS = new Set(["read"]);
/** How many distinct reasons an explanation quotes. */
const MAX_REASONS = 3;

export interface TrialEvidence {
  trial: number;
  status: RunStatus;
  verdict: Verdict;
  result: "passed" | "failed" | "not-scored";
  /** Why the trial was not scored; null when it was. */
  reason: string | null;
  /** The checks that failed in this trial, with the grader's message. */
  failedChecks: Array<{ id: string; type: string; message: string }>;
  rejections: RunRecord["permissions"]["rejections"];
  failedToolCalls: number;
}

export interface CaseFinding {
  caseId: string;
  kind: CaseKind;
  prompt: string;
  /** What a trigger case expects; null for an execution case. */
  shouldInvoke: boolean | null;
  cause: CaseCause;
  explanation: string;
  trials: number;
  scored: number;
  passed: number;
  /** Execution cases: every check that failed in a scored trial, most often first. */
  failedChecks: FailedCheck[];
  /** The trials that failed or could not be scored, in trial order. */
  evidence: TrialEvidence[];
}

export interface SkillFinding {
  cause: "missing-resource";
  code: string;
  severity: Severity;
  file: string | null;
  line: number | null;
  message: string;
}

export type SuggestionAction = "optimize-description" | "improve" | "review-checks" | "rerun";

export interface Suggestion {
  action: SuggestionAction;
  cases: string[];
  text: string;
}

export interface Analysis {
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  benchmarkId: string;
  benchmarkKind: BenchmarkKind;
  skill: string;
  activationMode: "auto" | "forced";
  baselineArm: BaselineArm | null;
  /** Cases with at least one with-skill trial on record. */
  cases: number;
  /** Cases whose scored with-skill trials all passed. */
  passing: string[];
  /** One per case that failed or could not be scored, in suite order. */
  findings: CaseFinding[];
  /** Has a `style-disagreement` count only when the analysis includes taste checks. */
  counts: Record<BaseCaseCause, number> & { [STYLE_DISAGREEMENT]?: number };
  skillFindings: SkillFinding[];
  suggestions: Suggestion[];
  notes: string[];
}

export interface AnalyzeOptions {
  /** The validator's diagnostics for the skill the benchmark ran, when it was checked. */
  diagnostics?: readonly Diagnostic[];
}

export function countedCaseCauses(analysis: Analysis): CaseCause[] {
  return CASE_CAUSES_WITH_TASTE.filter((cause) => (analysis.counts[cause] ?? 0) > 0);
}

interface Scored {
  trial: TrialResult;
  passed: boolean;
}

function scoredOf(trial: TrialResult): Scored | null {
  if (!trial.run.validForScoring) return null;
  const { grading } = trial;
  if (grading.kind === "execution") {
    return grading.graded && grading.passed !== null ? { trial, passed: grading.passed } : null;
  }
  if (!grading.graded) return null;
  return { trial, passed: grading.outcome === "TP" || grading.outcome === "TN" };
}

function usedSkill(trial: TrialResult): boolean {
  const verdict = trial.run.activation.verdict;
  return verdict === "invoked" || verdict === "forced";
}

/**
 * The taste checks that rejected a scored trial's answer. A taste result enters the assertions only
 * once its label is current, so a pending or unverified one is never a rejection.
 */
function rejectedTaste(trial: TrialResult): Array<{ id: string; message: string }> {
  const { grading } = trial;
  if (grading.kind !== "execution" || !grading.graded) return [];
  return grading.assertions.filter((check) => check.type === "taste" && !check.passed);
}

/** Whether the benchmark has taste checks: in its suite, or in any trial's grading. */
function hasTasteChecks(loaded: LoadedBenchmark): boolean {
  return (
    loaded.suite.cases.some(
      (testCase) =>
        testCase.kind === "execution" && testCase.assertions.some((a) => a.type === "taste"),
    ) ||
    loaded.trials.some(
      ({ grading }) =>
        grading.kind === "execution" &&
        (grading.taste !== undefined || grading.assertions.some((a) => a.type === "taste")),
    )
  );
}

/** Whether a refused request is evidence of a permission or tool problem. */
export function isStrongRejection(rejection: { kind: string }): boolean {
  return !WEAK_REJECTION_KINDS.has(rejection.kind);
}

function strongRejections(trial: TrialResult): RunRecord["permissions"]["rejections"] {
  return trial.run.permissions.rejections.filter(isStrongRejection);
}

function notScoredReason(trial: TrialResult): string {
  const reasons = [...trial.run.invalidReasons];
  const { grading } = trial;
  if (grading.kind === "execution" && grading.modelGrader?.usable === false) {
    reasons.push("the rubric grader gave no usable verdict");
  }
  if (reasons.length === 0 && grading.skippedReason) reasons.push(grading.skippedReason);
  return reasons.join("; ") || `the run ended as ${trial.run.status}`;
}

function evidenceOf(trial: TrialResult, scored: Scored | null): TrialEvidence {
  const { run, grading } = trial;
  return {
    trial: run.trial,
    status: run.status,
    verdict: run.activation.verdict,
    result: scored === null ? "not-scored" : scored.passed ? "passed" : "failed",
    reason: scored === null ? notScoredReason(trial) : null,
    failedChecks:
      scored !== null && grading.kind === "execution"
        ? grading.assertions
            .filter((check) => !check.passed)
            .map((check) => ({ id: check.id, type: check.type, message: check.message }))
        : [],
    rejections: run.permissions.rejections,
    failedToolCalls: run.toolCalls.failed,
  };
}

function failedChecksOf(scored: readonly Scored[]): FailedCheck[] {
  const checks = new Map<string, FailedCheck>();
  for (const { trial } of scored) {
    if (trial.grading.kind !== "execution") continue;
    for (const check of trial.grading.assertions) {
      const entry = checks.get(check.id) ?? { id: check.id, type: check.type, failures: 0, of: 0 };
      entry.of += 1;
      if (!check.passed) entry.failures += 1;
      checks.set(check.id, entry);
    }
  }
  return [...checks.values()]
    .filter((entry) => entry.failures > 0)
    .sort((a, b) => b.failures - a.failures || a.id.localeCompare(b.id));
}

function quoted(values: readonly string[]): string {
  const all = [...new Set(values)];
  const shown = all.slice(0, MAX_REASONS);
  const more = all.length - shown.length;
  return `${shown.join("; ")}${more > 0 ? `; and ${plural(more, "other reason")}` : ""}`;
}

function checkList(checks: readonly FailedCheck[]): string {
  return checks.map((check) => `${check.id} (${check.failures} of ${check.of})`).join(", ");
}

/** The checks that failed in every scored trial of an arm. */
function alwaysFailing(scored: readonly Scored[]): Set<string> {
  const result = new Set<string>();
  if (scored.length === 0) return result;
  for (const check of failedChecksOf(scored)) {
    if (check.failures === scored.length) result.add(check.id);
  }
  return result;
}

interface Classified {
  cause: CaseCause;
  explanation: string;
}

function notScored(trials: readonly TrialResult[]): Classified {
  return {
    cause: "not-scored",
    explanation: `None of the ${plural(trials.length, "trial")} could be scored: ${quoted(trials.map(notScoredReason))}.`,
  };
}

function classifyTrigger(
  shouldInvoke: boolean,
  trials: readonly TrialResult[],
  scored: readonly Scored[],
): Classified {
  if (scored.length === 0) return notScored(trials);
  const wrong = scored.filter((s) => !s.passed).length;
  return shouldInvoke
    ? {
        cause: "nonactivation",
        explanation: `The request should use the skill, but the model did not use it in ${wrong} of ${plural(scored.length, "scored trial")}.`,
      }
    : {
        cause: "false-activation",
        explanation: `The request should not use the skill, but the model used it in ${wrong} of ${plural(scored.length, "scored trial")}.`,
      };
}

function classifyExecution(
  trials: readonly TrialResult[],
  scored: readonly Scored[],
  baseline: readonly Scored[],
  baselineArm: BaselineArm | null,
): Classified {
  if (scored.length === 0) return notScored(trials);
  const failing = scored.filter((s) => !s.passed);
  const passing = scored.filter((s) => s.passed);
  const checks = failedChecksOf(scored);

  if (failing.every((s) => s.trial.run.activation.verdict === "not_invoked")) {
    const passedNote =
      passing.length > 0
        ? ` It passed in ${plural(passing.length, "trial")}${passing.some((s) => usedSkill(s.trial)) ? " where the skill was used" : ""}.`
        : "";
    return {
      cause: "nonactivation",
      explanation: `The skill was not used in any of the ${plural(failing.length, "failing trial")}, so the model never saw its instructions.${passedNote} Copilot picks a skill from its description.`,
    };
  }

  const refused = (s: Scored) => strongRejections(s.trial).length > 0;
  const toolFailed = (s: Scored) => s.trial.run.toolCalls.failed > 0;
  const byRefusal = failing.every(refused) && !passing.some(refused);
  // A failed tool call is common and often harmless, so it counts only against clean passes.
  const byToolFailure =
    passing.length > 0 && failing.every(toolFailed) && !passing.some(toolFailed);
  if (byRefusal || byToolFailure) {
    const refusals = failing.flatMap((s) =>
      strongRejections(s.trial).map((r) => `${r.kind}: ${r.reason}`),
    );
    const failedCalls = failing.reduce((sum, s) => sum + s.trial.run.toolCalls.failed, 0);
    const parts = [
      ...(refusals.length > 0 ? [`refused requests (${quoted(refusals)})`] : []),
      ...(failedCalls > 0 ? [plural(failedCalls, "failed tool call")] : []),
    ];
    return {
      cause: "permission-tool",
      explanation: `Every failing trial ran into ${parts.join(" and ")}, and no passing trial did. Evaluations allow file tools inside the workspace only; a skill that relies on commands, the network or MCP tools cannot pass here.`,
    };
  }

  const usedAndFailed = failing.filter((s) => usedSkill(s.trial)).length;
  const tasteRejected = failing.filter((s) => rejectedTaste(s.trial).length > 0);
  if (tasteRejected.length === failing.length) {
    const reasons = failing.flatMap((s) => rejectedTaste(s.trial).map((check) => check.message));
    const others = checks.filter((check) => check.type !== "taste");
    return {
      cause: STYLE_DISAGREEMENT,
      explanation: `A taste check rejected the answer in ${failing.length} of ${plural(scored.length, "scored trial")}: ${quoted(reasons)}.${others.length > 0 ? ` Other failed checks: ${checkList(others)}.` : ""} The answer is not the style wanted; the liked examples show what is.`,
    };
  }
  if (passing.some((s) => usedSkill(s.trial)) && usedAndFailed > 0) {
    return {
      cause: "flaky",
      explanation: `With the skill in use it passed in ${passing.length} of ${plural(scored.length, "scored trial")}, so the result changes from run to run.${checks.length > 0 ? ` Failed checks: ${checkList(checks)}.` : ""} The instructions may leave a decisive step open, or a check may depend on wording.`,
    };
  }

  if (baselineArm !== null && baseline.length > 0) {
    const inBaseline = alwaysFailing(baseline);
    const suspects = [...alwaysFailing(scored)].filter((id) => inBaseline.has(id)).sort();
    if (suspects.length > 0) {
      const one = suspects.length === 1;
      return {
        cause: "suspect-evaluator",
        explanation: `${one ? "Check" : "Checks"} ${suspects.join(", ")} failed in every scored trial of both with_skill and ${baselineArm}. ${one ? "It" : "They"} may expect something no answer produces; review ${one ? "it" : "them"} before changing the skill.`,
      };
    }
  }

  return {
    cause: "needs-judgement",
    explanation: `The case failed in ${failing.length} of ${plural(scored.length, "scored trial")}${usedAndFailed === failing.length ? " with the skill in use" : ""}.${checks.length > 0 ? ` Failed checks: ${checkList(checks)}.` : ""} The cause lies in what the skill tells the model or in the case itself; the failed checks and final answers show which.`,
  };
}

const SUGGESTION_ORDER: readonly SuggestionAction[] = [
  "optimize-description",
  "improve",
  "review-checks",
  "rerun",
];

const ACTION_OF: Record<CaseCause, SuggestionAction> = {
  nonactivation: "optimize-description",
  "false-activation": "optimize-description",
  "permission-tool": "improve",
  [STYLE_DISAGREEMENT]: "improve",
  flaky: "improve",
  "needs-judgement": "improve",
  "suspect-evaluator": "review-checks",
  "not-scored": "rerun",
};

function suggestionText(action: SuggestionAction, missingFiles: boolean): string {
  switch (action) {
    case "optimize-description":
      return "Copilot picks a skill from its description. `skillforge optimize description` searches for a description that is used for these requests and not for others.";
    case "improve":
      return `${missingFiles ? "SKILL.md links to bundled files that are missing. " : ""}\`skillforge improve\` revises the skill's instructions from these failures and keeps a revision only when it measures better.`;
    case "review-checks":
      return "These checks failed for every arm. Review them in the suite before changing the skill; skillforge never changes a check.";
    case "rerun":
      return "These cases have no scored trial. Fix the cause (`skillforge doctor` checks the setup) and run the benchmark again.";
  }
}

/**
 * Classifies every case of a benchmark's with-skill arm that failed or could not be scored. It
 * reads the record only and starts no session, so it gives the same answer for the same benchmark.
 */
export function analyzeBenchmark(loaded: LoadedBenchmark, options: AnalyzeOptions = {}): Analysis {
  const { manifest, suite } = loaded;
  const baselineArm = manifest.arms.find((arm): arm is BaselineArm => arm !== "with_skill") ?? null;
  const causes = hasTasteChecks(loaded) ? CASE_CAUSES_WITH_TASTE : CASE_CAUSES;
  const counts = Object.fromEntries(causes.map((cause) => [cause, 0])) as Analysis["counts"];
  const passing: string[] = [];
  const findings: CaseFinding[] = [];
  let cases = 0;

  for (const testCase of suite.cases) {
    const trials = loaded.trials
      .filter((t) => t.run.evalId === testCase.id && t.run.arm === "with_skill")
      .sort((a, b) => a.run.trial - b.run.trial);
    if (trials.length === 0) continue;
    cases += 1;
    const scoredByTrial = trials.map(scoredOf);
    const scored = scoredByTrial.filter((s): s is Scored => s !== null);
    if (scored.length > 0 && scored.every((s) => s.passed)) {
      passing.push(testCase.id);
      continue;
    }
    const baseline =
      baselineArm === null
        ? []
        : loaded.trials
            .filter((t) => t.run.evalId === testCase.id && t.run.arm === baselineArm)
            .map(scoredOf)
            .filter((s): s is Scored => s !== null);
    const classified =
      testCase.kind === "trigger"
        ? classifyTrigger(testCase.shouldInvoke, trials, scored)
        : classifyExecution(trials, scored, baseline, baselineArm);
    counts[classified.cause] = (counts[classified.cause] ?? 0) + 1;
    findings.push({
      caseId: testCase.id,
      kind: testCase.kind,
      prompt: testCase.prompt,
      shouldInvoke: testCase.kind === "trigger" ? testCase.shouldInvoke : null,
      cause: classified.cause,
      explanation: classified.explanation,
      trials: trials.length,
      scored: scored.length,
      passed: scored.filter((s) => s.passed).length,
      failedChecks: testCase.kind === "execution" ? failedChecksOf(scored) : [],
      evidence: trials.flatMap((trial, index) => {
        const s = scoredByTrial[index] ?? null;
        return s?.passed ? [] : [evidenceOf(trial, s)];
      }),
    });
  }

  const skillFindings: SkillFinding[] = (options.diagnostics ?? [])
    .filter((d) => d.code === "RESOURCE_MISSING" || d.code === "RESOURCE_UNSAFE")
    .map((d) => ({
      cause: "missing-resource",
      code: d.code,
      severity: d.severity,
      file: d.file ?? null,
      line: d.line ?? null,
      message: d.message,
    }));

  const byAction = new Map<SuggestionAction, string[]>();
  for (const f of findings) {
    const action = ACTION_OF[f.cause];
    byAction.set(action, [...(byAction.get(action) ?? []), f.caseId]);
  }
  if (skillFindings.length > 0 && !byAction.has("improve")) byAction.set("improve", []);
  const suggestions: Suggestion[] = SUGGESTION_ORDER.flatMap((action) => {
    const ids = byAction.get(action);
    return ids === undefined
      ? []
      : [{ action, cases: ids, text: suggestionText(action, skillFindings.length > 0) }];
  });

  const notes: string[] = [];
  if (loaded.interrupted.length > 0) {
    notes.push(
      `${plural(loaded.interrupted.length, "trial")} did not finish and ${loaded.interrupted.length === 1 ? "is" : "are"} left out.`,
    );
  }
  notes.push(...loaded.warnings);

  return {
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    benchmarkId: manifest.benchmarkId,
    benchmarkKind: manifest.kind,
    skill: manifest.skill.name,
    activationMode: manifest.activationMode ?? "auto",
    baselineArm,
    cases,
    passing,
    findings,
    counts,
    skillFindings,
    suggestions,
    notes,
  };
}

/**
 * `analyzeBenchmark`, with the benchmark's copy of the skill checked for files its SKILL.md
 * mentions and does not have. A copy that cannot be checked is noted rather than fatal.
 */
export async function analyzeRecordedBenchmark(loaded: LoadedBenchmark): Promise<Analysis> {
  const { skill } = loaded.manifest;
  let diagnostics: Diagnostic[] = [];
  let note: string | null = null;
  try {
    diagnostics = (await validateSkillDir(path.join(loaded.dir, skill.snapshotDir, skill.name)))
      .diagnostics;
  } catch (error) {
    note = `The skill snapshot could not be checked for missing files: ${errorMessage(error)}`;
  }
  const analysis = analyzeBenchmark(loaded, { diagnostics });
  if (note !== null) analysis.notes.push(note);
  return analysis;
}

/** Large enough that the answer, which ends a transcript, is never cut off. */
const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;

/** A trial's final answer as its transcript shows it; null when there is none to read. */
export async function readFinalAnswer(
  benchmarkDir: string,
  run: Pick<RunRecord, "evalId" | "arm" | "trial">,
): Promise<string | null> {
  const transcript = await readTrialTranscript(benchmarkDir, run, MAX_TRANSCRIPT_BYTES);
  if (transcript === null || transcript.truncated) return null;
  return parseFinalAnswer(transcript.text);
}
