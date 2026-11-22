import type { TriggerCaseSummary } from "../evals/analytics.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";
import type { QuerySplit, SplitPart } from "./split.ts";

/** How one description did on one case. Prompts are left out: they stay with the suite. */
export interface CaseResult {
  id: string;
  part: SplitPart;
  shouldInvoke: boolean;
  /** Trials that could be scored. */
  graded: number;
  /** Scored trials in which the skill was used. */
  invoked: number;
  /** Scored trials that did what the suite expects. */
  correct: number;
}

export interface PartScore {
  cases: number;
  graded: number;
  correct: number;
  /** Scored trials of the cases that should not use the skill. */
  negativeGraded: number;
  /** Of those, the trials that used it anyway. */
  falsePositives: number;
  /** Cases of the part that have no scored trial. */
  unscored: string[];
}

export interface Decision {
  promoted: boolean;
  reason: string;
}

/** Labels a benchmark's trigger cases with their part of the split. */
export function caseResults(cases: readonly TriggerCaseSummary[], split: QuerySplit): CaseResult[] {
  const parts = new Map<string, SplitPart>();
  for (const part of ["train", "dev", "holdout"] as const) {
    for (const id of split[part]) parts.set(id, part);
  }
  return cases.map((testCase) => {
    const part = parts.get(testCase.caseId);
    if (part === undefined) {
      throw new SkillforgeError(
        "INTERNAL",
        `The benchmark ran case "${testCase.caseId}", which is not in the split.`,
      );
    }
    return {
      id: testCase.caseId,
      part,
      shouldInvoke: testCase.expected,
      graded: testCase.graded,
      invoked: testCase.invoked,
      correct: testCase.matchedExpectation,
    };
  });
}

export function scorePart(results: readonly CaseResult[], part: SplitPart): PartScore {
  const members = results.filter((result) => result.part === part);
  const negatives = members.filter((result) => !result.shouldInvoke);
  const sum = (list: readonly CaseResult[], pick: (result: CaseResult) => number) =>
    list.reduce((total, result) => total + pick(result), 0);
  return {
    cases: members.length,
    graded: sum(members, (result) => result.graded),
    correct: sum(members, (result) => result.correct),
    negativeGraded: sum(negatives, (result) => result.graded),
    falsePositives: sum(negatives, (result) => result.invoked),
    unscored: members.filter((result) => result.graded === 0).map((result) => result.id),
  };
}

/** Every case of the parts was scored, and every scored trial did what was expected. */
export function isPerfect(results: readonly CaseResult[], parts: readonly SplitPart[]): boolean {
  const members = results.filter((result) => parts.includes(result.part));
  return (
    members.length > 0 &&
    members.every((result) => result.graded > 0 && result.correct === result.graded)
  );
}

/** "7 of 9", for messages. */
export function ratioText(correct: number, graded: number): string {
  return `${correct} of ${graded}`;
}

/** a/b > c/d, compared without division so equal rates are exactly equal. */
function higher(a: number, b: number, c: number, d: number): boolean {
  return a * d > c * b;
}

/**
 * Whether a candidate replaces the best description so far. Its dev accuracy must be strictly
 * higher than the best's, so a tie keeps the incumbent, and its rate of false positives on dev
 * must be no higher than the original description's, so that gains cannot be bought by using
 * the skill everywhere. A candidate with a dev case it could not score is never promoted.
 */
export function promotionDecision(scores: {
  candidate: PartScore;
  best: PartScore;
  original: PartScore;
}): Decision {
  const { candidate, best, original } = scores;
  if (candidate.unscored.length > 0 || candidate.graded === 0) {
    return {
      promoted: false,
      reason: `Not promoted: ${plural(candidate.unscored.length, "dev case")} had no scored trial (${candidate.unscored.join(", ")}), so it cannot be compared fairly.`,
    };
  }
  const accuracy = ratioText(candidate.correct, candidate.graded);
  const bestAccuracy = ratioText(best.correct, best.graded);
  if (best.graded > 0 && !higher(candidate.correct, candidate.graded, best.correct, best.graded)) {
    return {
      promoted: false,
      reason: `Not promoted: dev accuracy ${accuracy} is not higher than the best so far, ${bestAccuracy}.`,
    };
  }
  const falsePositives = `${candidate.falsePositives} of ${plural(candidate.negativeGraded, "negative dev trial")}`;
  const originalFalsePositives = `${original.falsePositives} of ${original.negativeGraded}`;
  const regressed =
    original.negativeGraded === 0
      ? candidate.falsePositives > 0
      : higher(
          candidate.falsePositives,
          candidate.negativeGraded,
          original.falsePositives,
          original.negativeGraded,
        );
  if (regressed) {
    return {
      promoted: false,
      reason: `Not promoted: dev accuracy rose to ${accuracy}, but it used the skill in ${falsePositives}, a higher false positive rate than the original's ${originalFalsePositives}.`,
    };
  }
  return {
    promoted: true,
    reason: `Promoted: dev accuracy ${accuracy}, up from ${bestAccuracy}; false positives in ${falsePositives} (the original: ${originalFalsePositives}).`,
  };
}

/**
 * Whether the holdout bears out the choice: the winner is at least as accurate there as the
 * original. Null when either has no scored holdout trial, so there is nothing to compare.
 */
export function holdoutVerdict(winner: PartScore, original: PartScore): boolean | null {
  if (winner.graded === 0 || original.graded === 0) return null;
  return !higher(original.correct, original.graded, winner.correct, winner.graded);
}
