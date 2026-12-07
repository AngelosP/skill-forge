import type {
  ActivatedSkill,
  ActivationMode,
  ActivationVerdict,
  MediationReport,
  RunStatus,
} from "../runtime/copilot/types.ts";
import { describeOutsideCalls } from "../runtime/isolation/mediation.ts";
import type { OutputFile } from "../runtime/isolation/workspace.ts";
import {
  ARTIFACT_SCHEMA_VERSION,
  type Arm,
  type CaseKind,
  type ExecutionGrading,
  type ModelGrader,
  type TriggerGrading,
  type TriggerOutcome,
  type TriggerRule,
} from "../schemas/run.ts";
import type { ExecutionCase, TriggerCase } from "../schemas/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";
import {
  evaluateAssertion,
  evaluateExpectedArtifact,
  type FinalWorkspace,
  workspaceOf,
} from "./assertions.ts";

/** What the validity rules need to know about one finished trial. */
export interface TrialFacts {
  arm: Arm;
  caseKind: CaseKind;
  /** With first-tool, even a negative can be decided before the run ends. */
  triggerRule?: TriggerRule;
  /** How the run asked for the skill: chosen by the model, or injected as `/name` would. */
  activationMode: ActivationMode;
  status: RunStatus;
  verdict: ActivationVerdict;
  activationReason: string;
  /** Every activation the runtime reported, with its path-based match to this arm's snapshot. */
  activations: readonly Pick<ActivatedSkill, "name" | "path" | "matchesExpected">[];
  catalogOk: boolean;
  /** False when the tools or MCP servers broke the isolation policy; null when it could not be read. */
  surfaceOk: boolean | null;
  sourceFixtureUnchanged: boolean | null;
  snapshotUnchanged: boolean | null;
  /** The file-tool calls the permission policy was never asked about, by where they went. */
  mediation: MediationReport;
  /** Failures of the harness itself (collecting outputs, writing artifacts), as messages. */
  executorErrors: readonly string[];
}

export interface TrialValidity {
  validForScoring: boolean;
  invalidReasons: string[];
}

/** What became of a run, as a sentence for a report. */
export function describeEnd(status: RunStatus): string {
  return ENDED[status];
}

const ENDED: Record<RunStatus, string> = {
  completed: "the run completed",
  failed: "the run failed",
  timed_out: "the run timed out",
  cancelled: "the run was cancelled",
  blocked: "the run was blocked",
};

/**
 * Decides whether a trial may be scored, and says why not when it may not. An invalid trial is
 * reported but never counted as a failure of the skill or the model.
 *
 * A trigger observation can be conclusive even if the run did not finish: an actual activation
 * under either rule, or a decided first call under first-tool. Under any-time, an unfinished
 * run without an activation is not a negative. An unfinished run also needs a verified surface.
 */
export function assessTrial(facts: TrialFacts): TrialValidity {
  const reasons: string[] = [];
  for (const error of facts.executorErrors) reasons.push(`harness error: ${error}`);
  if (!facts.catalogOk) reasons.push("the runtime's skill catalog was not the expected set");
  if (facts.surfaceOk === false) {
    reasons.push("the tools or MCP servers the runtime offered broke the isolation policy");
  }
  if (facts.sourceFixtureUnchanged === false) {
    reasons.push("the source fixture changed while the trial ran");
  }
  if (facts.snapshotUnchanged === false) {
    const label = facts.arm === "previous_skill" ? "baseline" : "candidate";
    reasons.push(`the ${label} snapshot changed while the trial ran`);
  }
  if (facts.mediation.unmediated.outside > 0) reasons.push(describeOutsideCalls(facts.mediation));

  if (facts.arm === "without_skill") {
    if (facts.activations.length > 0) {
      reasons.push(
        `the baseline was contaminated: skill ${facts.activations.map((skill) => skill.name).join(", ")} was activated in a run that should have none`,
      );
    }
    if (facts.status !== "completed") reasons.push(describeEnd(facts.status));
    return finish(reasons);
  }

  const unexpected = facts.activations.find((skill) => !skill.matchesExpected);
  if (unexpected !== undefined) {
    reasons.push(
      `an unexpected skill "${unexpected.name}" was activated (${unexpected.path || "no path reported"})`,
    );
  }

  const observedActivation = facts.verdict === "invoked" || facts.verdict === "forced";
  const triggerEvidence =
    facts.caseKind === "trigger" &&
    (observedActivation || (facts.triggerRule === "first-tool" && facts.verdict === "not_invoked"));
  if (facts.status !== "completed") {
    if (!triggerEvidence) reasons.push(describeEnd(facts.status));
    else if (facts.surfaceOk === null) {
      reasons.push(`${describeEnd(facts.status)} and its tool surface was not verified`);
    }
  }
  if (unexpected === undefined && facts.verdict === "unknown" && facts.status === "completed") {
    reasons.push(`activation could not be determined: ${facts.activationReason}`);
  }
  // A forced trial measures the skill once in use; one without the injection measures something else.
  if (
    facts.activationMode === "forced" &&
    facts.status === "completed" &&
    (facts.verdict === "invoked" || facts.verdict === "not_invoked")
  ) {
    reasons.push(
      `the skill was to be injected, and the runtime reported no injection (verdict ${facts.verdict})`,
    );
  }
  return finish(reasons);
}

function finish(reasons: string[]): TrialValidity {
  return { validForScoring: reasons.length === 0, invalidReasons: reasons };
}

/** A model grader's judgment of one rubric criterion. */
export interface RubricVerdict {
  id: string;
  passed: boolean;
  evidence: string;
}

/** The verdicts a grader session returned, and the record of that session. */
export interface RubricGrading {
  verdicts: readonly RubricVerdict[];
  grader: ModelGrader;
}

/**
 * Grades an execution trial; call it only for a trial that is valid for scoring. A case with rubric
 * criteria needs `rubric`, the verdicts a grader session gave for them.
 */
export async function gradeExecution(
  testCase: ExecutionCase,
  outputs: readonly OutputFile[],
  rubric: RubricGrading | null = null,
  taste?: ExecutionGrading["taste"],
): Promise<ExecutionGrading> {
  const workspace: FinalWorkspace = workspaceOf(outputs);
  const assertions = [
    ...testCase.expectedArtifacts.map((artifact) => evaluateExpectedArtifact(artifact, workspace)),
  ];
  for (const assertion of testCase.assertions) {
    if (assertion.type === "taste") {
      if (taste?.state === "current" && taste.label !== null) {
        assertions.push({
          id: assertion.id,
          type: "taste",
          passed: taste.label === "liked",
          message: taste.reasons.join("; ") || `${taste.mode} taste: ${taste.label}`,
        });
      }
      continue;
    }
    if (assertion.type !== "rubric") {
      assertions.push(await evaluateAssertion(assertion, workspace));
      continue;
    }
    const verdict = rubric?.verdicts.find((v) => v.id === assertion.id);
    if (verdict === undefined) {
      throw new SkillforgeError(
        "INTERNAL",
        `Rubric criterion "${assertion.id}" has no verdict from the model grader.`,
      );
    }
    assertions.push({
      id: assertion.id,
      type: "rubric",
      passed: verdict.passed,
      message: verdict.evidence,
    });
  }
  const passedCount = assertions.filter((a) => a.passed).length;
  const pending =
    testCase.assertions.some((a) => a.type === "taste") &&
    (taste?.state !== "current" || taste.label === null);
  return {
    schemaVersion: ARTIFACT_SCHEMA_VERSION,
    kind: "execution",
    graded: !pending,
    skippedReason: pending
      ? taste?.mode === "human"
        ? "human taste pending"
        : "judge unverified"
      : null,
    passed: pending ? null : passedCount === assertions.length,
    passedCount,
    totalCount: assertions.length,
    assertions,
    ...(rubric === null ? {} : { modelGrader: rubric.grader }),
    ...(taste === undefined ? {} : { taste }),
  };
}

/** Reconciles a taste decision without discarding deterministic evidence or changing raw grades. */
export function applyTaste(
  grading: ExecutionGrading,
  id: string,
  taste: NonNullable<ExecutionGrading["taste"]>,
): ExecutionGrading {
  const assertions = grading.assertions.filter((assertion) => assertion.type !== "taste");
  const known = taste.state === "current" && taste.label !== null;
  if (known)
    assertions.push({
      id,
      type: "taste",
      passed: taste.label === "liked",
      message: taste.reasons.join("; ") || `${taste.mode} taste: ${taste.label}`,
    });
  const passedCount = assertions.filter((assertion) => assertion.passed).length;
  return {
    ...grading,
    taste,
    assertions,
    passedCount,
    totalCount: assertions.length,
    graded: known,
    passed: known ? passedCount === assertions.length : null,
    skippedReason: known
      ? null
      : taste.mode === "human"
        ? "human taste pending"
        : "judge unverified",
  };
}

/**
 * The grading of an execution trial that was not scored; it keeps the planned check count, and the
 * record of a grader session when one ran.
 */
export function skipExecution(
  testCase: ExecutionCase,
  reason: string,
  grader: ModelGrader | null = null,
): ExecutionGrading {
  return {
    schemaVersion: ARTIFACT_SCHEMA_VERSION,
    kind: "execution",
    graded: false,
    skippedReason: reason,
    passed: null,
    passedCount: 0,
    totalCount: testCase.expectedArtifacts.length + testCase.assertions.length,
    assertions: [],
    ...(grader === null ? {} : { modelGrader: grader }),
  };
}

export function triggerOutcome(shouldInvoke: boolean, verdict: ActivationVerdict): TriggerOutcome {
  if (verdict === "invoked") return shouldInvoke ? "TP" : "FP";
  if (verdict === "not_invoked") return shouldInvoke ? "FN" : "TN";
  return verdict === "forced" ? "forced" : "invalid";
}

interface VerdictWithReason {
  verdict: ActivationVerdict;
  reason: string;
}

/**
 * Absence of a grading rule means historical any-time, even if a separate first-tool observation
 * is present. Never substitute any-time evidence for missing evidence under an explicit first-tool rule.
 */
export function scoredVerdict(
  caseKind: CaseKind,
  activation: VerdictWithReason & { firstToolVerdict?: VerdictWithReason | undefined },
  rule: TriggerRule = "any-time",
): VerdictWithReason {
  const chosen =
    caseKind === "trigger" && rule === "first-tool"
      ? (activation.firstToolVerdict ?? {
          verdict: "unknown" as const,
          reason: "No first-tool verdict was recorded.",
        })
      : activation;
  return { verdict: chosen.verdict, reason: chosen.reason };
}

/** Grades a trigger trial from the verdict selected under `rule` (see `scoredVerdict`). */
export function gradeTrigger(
  testCase: TriggerCase,
  verdict: ActivationVerdict,
  validity: TrialValidity,
  rule: TriggerRule = "any-time",
): TriggerGrading {
  const base: Pick<TriggerGrading, "schemaVersion" | "kind" | "rule" | "expected"> = {
    schemaVersion: ARTIFACT_SCHEMA_VERSION,
    kind: "trigger",
    rule,
    expected: testCase.shouldInvoke,
  };
  if (!validity.validForScoring) {
    return {
      ...base,
      graded: false,
      skippedReason: validity.invalidReasons.join("; "),
      observed: null,
      outcome: "invalid",
    };
  }
  const outcome = triggerOutcome(testCase.shouldInvoke, verdict);
  if (outcome === "forced") {
    return {
      ...base,
      graded: false,
      skippedReason:
        "the skill was injected rather than chosen by the model, so it is counted apart from the trigger metrics",
      observed: null,
      outcome,
    };
  }
  if (outcome === "invalid") {
    return {
      ...base,
      graded: false,
      skippedReason: "the activation verdict was unknown",
      observed: null,
      outcome,
    };
  }
  return {
    ...base,
    graded: true,
    skippedReason: null,
    observed: verdict === "invoked",
    outcome,
  };
}
