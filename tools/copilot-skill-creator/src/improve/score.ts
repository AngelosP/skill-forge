import type { ExecutionCaseSummary, TriggerCaseSummary } from "../evals/analytics.ts";
import { type Decision, ratioText } from "../optimize/score.ts";
import { plural } from "../utils/text.ts";

/** How one version of the skill did on one execution case, in its with_skill trials. */
export interface ExecCaseResult {
  id: string;
  trials: number;
  /** Trials that could be scored. */
  scored: number;
  /** Scored trials that passed every check. */
  passed: number;
}

export interface ExecScore {
  cases: number;
  scored: number;
  passed: number;
  /** Cases with no scored trial. */
  unscored: string[];
}

export interface TriggerScore {
  cases: number;
  graded: number;
  correct: number;
  /** Scored trials of the cases that should not use the skill. */
  negativeGraded: number;
  /** Of those, the trials that used it anyway. */
  falsePositives: number;
  unscored: string[];
}

export function executionResults(cases: readonly ExecutionCaseSummary[]): ExecCaseResult[] {
  return cases.map((testCase) => {
    const arm = testCase.arms.with_skill;
    return {
      id: testCase.caseId,
      trials: arm?.trials ?? 0,
      scored: arm?.scored ?? 0,
      passed: arm?.passed ?? 0,
    };
  });
}

export function scoreExecution(results: readonly ExecCaseResult[]): ExecScore {
  return {
    cases: results.length,
    scored: results.reduce((total, result) => total + result.scored, 0),
    passed: results.reduce((total, result) => total + result.passed, 0),
    unscored: results.filter((result) => result.scored === 0).map((result) => result.id),
  };
}

/** Every case was scored, and passed in every scored trial. */
export function isPerfectExecution(results: readonly ExecCaseResult[]): boolean {
  return (
    results.length > 0 &&
    results.every((result) => result.scored > 0 && result.passed === result.scored)
  );
}

/** a/b > c/d, compared without division so equal rates are exactly equal. */
function higher(a: number, b: number, c: number, d: number): boolean {
  return a * d > c * b;
}

/**
 * Whether a candidate replaces the best version so far. Every case must be scored, the share of
 * scored trials that passed must be strictly higher, so a tie keeps the incumbent, and no case
 * the incumbent passed every time may now fail every time: a gain elsewhere does not pay for a
 * task the skill used to do and no longer can.
 */
export function improvementDecision(
  candidate: readonly ExecCaseResult[],
  incumbent: readonly ExecCaseResult[],
): Decision {
  const score = scoreExecution(candidate);
  const best = scoreExecution(incumbent);
  if (score.unscored.length > 0 || score.scored === 0) {
    return {
      promoted: false,
      reason: `Not promoted: ${plural(score.unscored.length, "case")} had no scored trial (${score.unscored.join(", ")}), so it cannot be compared fairly.`,
    };
  }
  const passed = ratioText(score.passed, score.scored);
  const bestPassed = ratioText(best.passed, best.scored);
  if (best.scored > 0 && !higher(score.passed, score.scored, best.passed, best.scored)) {
    return {
      promoted: false,
      reason: `Not promoted: it passed ${passed} scored trials, which is not a higher share than the best so far, ${bestPassed}.`,
    };
  }
  const before = new Map(incumbent.map((result) => [result.id, result]));
  const broken = candidate
    .filter((result) => {
      const old = before.get(result.id);
      return (
        old !== undefined && old.scored > 0 && old.passed === old.scored && result.passed === 0
      );
    })
    .map((result) => result.id);
  if (broken.length > 0) {
    return {
      promoted: false,
      reason: `Not promoted: its pass rate rose to ${passed}, but it failed every trial of ${broken.join(", ")}, which passed every trial before.`,
    };
  }
  return {
    promoted: true,
    reason: `Promoted: passed ${passed} scored trials, up from ${bestPassed}.`,
  };
}

export function scoreTriggers(cases: readonly TriggerCaseSummary[]): TriggerScore {
  const negatives = cases.filter((testCase) => !testCase.expected);
  return {
    cases: cases.length,
    graded: cases.reduce((total, testCase) => total + testCase.graded, 0),
    correct: cases.reduce((total, testCase) => total + testCase.matchedExpectation, 0),
    negativeGraded: negatives.reduce((total, testCase) => total + testCase.graded, 0),
    falsePositives: negatives.reduce((total, testCase) => total + testCase.invoked, 0),
    unscored: cases.filter((testCase) => testCase.graded === 0).map((testCase) => testCase.caseId),
  };
}

/**
 * Whether the winner still activates as well as the original: its trigger accuracy did not
 * fall, and it was not used more often where it should not be. Null when either side has no
 * scored trigger trial, so there is nothing to compare.
 */
export function triggerCheck(
  winner: TriggerScore,
  original: TriggerScore,
): { holds: boolean | null; reason: string } {
  if (winner.graded === 0 || original.graded === 0) {
    return {
      holds: null,
      reason:
        "The trigger cases could not be scored for both versions, so whether the winner is still used when it should be is unknown.",
    };
  }
  const accuracy = ratioText(winner.correct, winner.graded);
  const originalAccuracy = ratioText(original.correct, original.graded);
  if (higher(original.correct, original.graded, winner.correct, winner.graded)) {
    return {
      holds: false,
      reason: `Trigger accuracy fell from ${originalAccuracy} to ${accuracy}.`,
    };
  }
  const falsePositives = `${winner.falsePositives} of ${plural(winner.negativeGraded, "negative trial")}`;
  const originalFalsePositives = `${original.falsePositives} of ${original.negativeGraded}`;
  const rose =
    original.negativeGraded === 0
      ? winner.falsePositives > 0
      : higher(
          winner.falsePositives,
          winner.negativeGraded,
          original.falsePositives,
          original.negativeGraded,
        );
  if (rose) {
    return {
      holds: false,
      reason: `The skill was used in ${falsePositives}, more often than the original's ${originalFalsePositives}.`,
    };
  }
  return {
    holds: true,
    reason: `Trigger accuracy ${accuracy} (the original: ${originalAccuracy}); false positives in ${falsePositives} (the original: ${originalFalsePositives}).`,
  };
}
