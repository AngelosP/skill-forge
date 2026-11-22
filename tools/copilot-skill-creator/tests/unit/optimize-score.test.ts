import { describe, expect, it } from "vitest";
import type { TriggerCaseSummary } from "../../src/evals/analytics.ts";
import { MAX_ITERATIONS, planOptimization } from "../../src/optimize/plan.ts";
import {
  type CaseResult,
  caseResults,
  holdoutVerdict,
  isPerfect,
  type PartScore,
  promotionDecision,
  scorePart,
} from "../../src/optimize/score.ts";
import type { QuerySplit } from "../../src/optimize/split.ts";
import type { TriggerCase } from "../../src/schemas/suite.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { triggerCase } from "../support/records.ts";

function suiteCases(positives: number, negatives: number): TriggerCase[] {
  const made: TriggerCase[] = [];
  for (let i = 0; i < positives; i += 1) made.push(triggerCase(`pos-${i}`, true));
  for (let i = 0; i < negatives; i += 1) made.push(triggerCase(`neg-${i}`, false));
  return made;
}

function usageError(run: () => unknown): SkillforgeError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SkillforgeError);
    expect((error as SkillforgeError).code).toBe("USAGE");
    return error as SkillforgeError;
  }
  throw new Error("expected a usage error");
}

describe("planOptimization", () => {
  it("counts every session the run may start: the original, each iteration, and the holdout", () => {
    // 20 cases: 10 train, 5 dev, 5 holdout. Train and dev are evaluated together.
    const plan = planOptimization(suiteCases(10, 10), {
      repeats: 3,
      iterations: 3,
      seed: 7,
      maxRuns: 1000,
    });
    expect(plan.split.train).toHaveLength(10);
    expect(plan.searchCases).toHaveLength(15);
    expect(plan.searchTrials).toBe(45);
    expect(plan.holdoutTrials).toBe(15);
    // 45 for the original, 3 x (2 proposer sessions + 45 trials), and 15 for each holdout run.
    expect(plan.maxSessions).toBe(45 + 3 * 47 + 2 * 15);
  });

  it("lists the evaluated cases in suite order, without the holdout", () => {
    const cases = suiteCases(6, 6);
    const plan = planOptimization(cases, { repeats: 1, iterations: 1, seed: 3, maxRuns: 1000 });
    const order = cases.map((testCase) => testCase.id);
    expect(plan.searchCases).toEqual(
      order.filter((id) => plan.split.train.includes(id) || plan.split.dev.includes(id)),
    );
    expect(plan.searchCases.some((id) => plan.split.holdout.includes(id))).toBe(false);
  });

  it("refuses a run that may start more sessions than --max-runs, and names the number to pass", () => {
    const error = usageError(() =>
      planOptimization(suiteCases(10, 10), { repeats: 3, iterations: 3, seed: 7, maxRuns: 60 }),
    );
    expect(error.message).toContain("216");
    expect(error.message).toContain("--max-runs 216");
  });

  it("allows a run whose worst case is exactly --max-runs", () => {
    const plan = planOptimization(suiteCases(10, 10), {
      repeats: 3,
      iterations: 3,
      seed: 7,
      maxRuns: 216,
    });
    expect(plan.maxSessions).toBe(216);
  });

  it("refuses iterations and repeats outside their range", () => {
    const cases = suiteCases(6, 6);
    const base = { repeats: 1, iterations: 1, seed: 1, maxRuns: 1000 };
    expect(usageError(() => planOptimization(cases, { ...base, iterations: 0 })).message).toContain(
      "--iterations",
    );
    expect(
      usageError(() => planOptimization(cases, { ...base, iterations: MAX_ITERATIONS + 1 }))
        .message,
    ).toContain("--iterations");
    expect(usageError(() => planOptimization(cases, { ...base, repeats: 0 })).message).toContain(
      "--repeats",
    );
  });
});

function result(
  id: string,
  part: CaseResult["part"],
  shouldInvoke: boolean,
  graded: number,
  invoked: number,
): CaseResult {
  return {
    id,
    part,
    shouldInvoke,
    graded,
    invoked,
    correct: shouldInvoke ? invoked : graded - invoked,
  };
}

function score(overrides: Partial<PartScore>): PartScore {
  return {
    cases: 4,
    graded: 12,
    correct: 6,
    negativeGraded: 6,
    falsePositives: 1,
    unscored: [],
    ...overrides,
  };
}

describe("scorePart", () => {
  it("adds up one part's trials and counts false positives on its negative cases", () => {
    const results = [
      result("p1", "dev", true, 3, 2),
      result("n1", "dev", false, 3, 1),
      result("n2", "dev", false, 2, 0),
      result("p2", "train", true, 3, 0),
    ];
    expect(scorePart(results, "dev")).toEqual({
      cases: 3,
      graded: 8,
      correct: 6,
      negativeGraded: 5,
      falsePositives: 1,
      unscored: [],
    });
  });

  it("names the cases of the part that have no scored trial", () => {
    const results = [result("p1", "dev", true, 0, 0), result("n1", "dev", false, 3, 0)];
    expect(scorePart(results, "dev").unscored).toEqual(["p1"]);
  });
});

describe("isPerfect", () => {
  it("holds only when every case of the parts is scored and always right", () => {
    const right = [result("p1", "train", true, 3, 3), result("n1", "dev", false, 3, 0)];
    expect(isPerfect(right, ["train", "dev"])).toBe(true);
    expect(isPerfect([...right, result("p2", "dev", true, 3, 2)], ["train", "dev"])).toBe(false);
    expect(isPerfect([...right, result("p3", "dev", true, 0, 0)], ["train", "dev"])).toBe(false);
    // A miss in the holdout is not looked at.
    expect(isPerfect([...right, result("h1", "holdout", true, 3, 0)], ["train", "dev"])).toBe(true);
  });
});

describe("promotionDecision", () => {
  const original = score({ correct: 6, graded: 12, falsePositives: 1, negativeGraded: 6 });

  it("promotes a candidate whose dev accuracy is strictly higher", () => {
    const decision = promotionDecision({
      candidate: score({ correct: 9, graded: 12, falsePositives: 1 }),
      best: original,
      original,
    });
    expect(decision.promoted).toBe(true);
    expect(decision.reason).toContain("9 of 12");
  });

  it("keeps the incumbent on a tie, comparing rates rather than counts", () => {
    // 5 of 10 is the same rate as 6 of 12, though fewer trials were scored.
    const decision = promotionDecision({
      candidate: score({ correct: 5, graded: 10, falsePositives: 0 }),
      best: original,
      original,
    });
    expect(decision.promoted).toBe(false);
    expect(decision.reason).toContain("not higher");
  });

  it("compares with the best so far, not with the original", () => {
    const best = score({ correct: 10, graded: 12, falsePositives: 0 });
    const decision = promotionDecision({
      candidate: score({ correct: 9, graded: 12, falsePositives: 0 }),
      best,
      original,
    });
    expect(decision.promoted).toBe(false);
  });

  it("refuses a candidate that is more accurate but uses the skill more often where it should not", () => {
    const decision = promotionDecision({
      candidate: score({ correct: 10, graded: 12, falsePositives: 2, negativeGraded: 6 }),
      best: original,
      original,
    });
    expect(decision.promoted).toBe(false);
    expect(decision.reason).toContain("false positive");
  });

  it("measures the false-positive rate against the original's, even after a promotion", () => {
    const best = score({ correct: 9, graded: 12, falsePositives: 0 });
    // One false positive in six matches the original's rate, so it is allowed.
    const decision = promotionDecision({
      candidate: score({ correct: 11, graded: 12, falsePositives: 1 }),
      best,
      original,
    });
    expect(decision.promoted).toBe(true);
  });

  it("requires no false positive at all when the original had none", () => {
    const clean = score({ correct: 6, graded: 12, falsePositives: 0 });
    const decision = promotionDecision({
      candidate: score({ correct: 11, graded: 12, falsePositives: 1 }),
      best: clean,
      original: clean,
    });
    expect(decision.promoted).toBe(false);
  });

  it("refuses a candidate with a dev case it could not score", () => {
    const decision = promotionDecision({
      candidate: score({ correct: 12, graded: 12, falsePositives: 0, unscored: ["p1"] }),
      best: original,
      original,
    });
    expect(decision.promoted).toBe(false);
    expect(decision.reason).toContain("p1");
  });
});

describe("holdoutVerdict", () => {
  it("confirms a winner that does at least as well as the original on the holdout", () => {
    const original = score({ correct: 6, graded: 12 });
    expect(holdoutVerdict(score({ correct: 8, graded: 12 }), original)).toBe(true);
    expect(holdoutVerdict(score({ correct: 5, graded: 10 }), original)).toBe(true);
    expect(holdoutVerdict(score({ correct: 5, graded: 12 }), original)).toBe(false);
  });

  it("gives no verdict when either side has no scored trial", () => {
    expect(holdoutVerdict(score({ correct: 0, graded: 0 }), score({}))).toBeNull();
    expect(holdoutVerdict(score({}), score({ correct: 0, graded: 0 }))).toBeNull();
  });
});

function summaryCase(caseId: string, expected: boolean, graded: number, invoked: number) {
  return {
    caseId,
    prompt: `prompt for ${caseId}`,
    tags: [],
    expected,
    trials: graded,
    graded,
    invoked,
    notInvoked: graded - invoked,
    forced: 0,
    invalid: 0,
    invocationRate: graded === 0 ? null : invoked / graded,
    matchedExpectation: expected ? invoked : graded - invoked,
    consistency: "consistent",
  } as unknown as TriggerCaseSummary;
}

describe("caseResults", () => {
  const split: QuerySplit = { seed: 1, train: ["a"], dev: ["b"], holdout: ["c"] };

  it("labels each case with its part and keeps no prompt text", () => {
    const results = caseResults(
      [summaryCase("a", true, 3, 2), summaryCase("b", false, 3, 1)],
      split,
    );
    expect(results).toEqual([
      { id: "a", part: "train", shouldInvoke: true, graded: 3, invoked: 2, correct: 2 },
      { id: "b", part: "dev", shouldInvoke: false, graded: 3, invoked: 1, correct: 2 },
    ]);
  });

  it("refuses a case the split does not know", () => {
    expect(() => caseResults([summaryCase("z", true, 1, 1)], split)).toThrow(/z/);
  });
});
