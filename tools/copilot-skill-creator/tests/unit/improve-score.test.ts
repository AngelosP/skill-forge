import { describe, expect, it } from "vitest";
import type { ExecutionCaseSummary, TriggerCaseSummary } from "../../src/evals/analytics.ts";
import { MAX_ITERATIONS, MAX_REPAIRS, planImprovement } from "../../src/improve/plan.ts";
import {
  type ExecCaseResult,
  executionResults,
  improvementDecision,
  isPerfectExecution,
  scoreExecution,
  scoreTriggers,
  triggerCheck,
} from "../../src/improve/score.ts";
import type { ExecutionCase, SuiteCase } from "../../src/schemas/suite.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { executionCase, triggerCase } from "../support/records.ts";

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

function judged(id: string): ExecutionCase {
  return {
    ...executionCase(id),
    assertions: [{ id: "clear", type: "rubric", criterion: "The answer is clear." }],
  };
}

function suiteOf(cases: SuiteCase[]) {
  return {
    executionCases: cases.filter((c): c is ExecutionCase => c.kind === "execution"),
    triggerCases: cases.filter((c) => c.kind === "trigger"),
  };
}

const SUITE = suiteOf([
  executionCase("exec-1"),
  judged("exec-2"),
  triggerCase("pos-1", true),
  triggerCase("pos-2", true),
  triggerCase("neg-1", false),
  triggerCase("neg-2", false),
]);

const SETTINGS = { repeats: 3, iterations: 2, maxRepairs: 2, seed: 7, maxRuns: 60 };

describe("planImprovement", () => {
  it("counts the original, each iteration's sessions and evaluation, and both trigger checks", () => {
    const plan = planImprovement(SUITE, SETTINGS);
    expect(plan.executionCases).toEqual(["exec-1", "exec-2"]);
    expect(plan.triggerCases).toEqual(["pos-1", "pos-2", "neg-1", "neg-2"]);
    // One evaluation: 2 cases x 3 trials, and a grading session for each trial of exec-2.
    expect(plan.evaluationTrials).toBe(6);
    expect(plan.graderSessions).toBe(3);
    expect(plan.evaluationSessions).toBe(9);
    expect(plan.triggerTrials).toBe(12);
    // 9 + 2 x (1 + 2 + 9) + 2 x 12
    expect(plan.maxSessions).toBe(57);
  });

  it("plans no trigger check for a suite without trigger cases", () => {
    const plan = planImprovement(suiteOf([executionCase("exec-1")]), SETTINGS);
    expect(plan.triggerCases).toEqual([]);
    expect(plan.triggerTrials).toBe(0);
    expect(plan.maxSessions).toBe(3 + 2 * (1 + 2 + 3));
  });

  it("refuses a plan above --max-runs and names the number that would allow it", () => {
    const error = usageError(() => planImprovement(SUITE, { ...SETTINGS, maxRuns: 56 }));
    expect(error.message).toContain("up to 57 model sessions");
    expect(error.message).toContain("--max-runs 57");
  });

  it("needs execution cases, and settings in range", () => {
    const triggersOnly = suiteOf([triggerCase("pos-1", true)]);
    expect(usageError(() => planImprovement(triggersOnly, SETTINGS)).message).toContain(
      "skillforge optimize description",
    );
    expect(
      usageError(() => planImprovement(SUITE, { ...SETTINGS, iterations: MAX_ITERATIONS + 1 }))
        .message,
    ).toContain(`--iterations must be a whole number from 1 to ${MAX_ITERATIONS}`);
    expect(
      usageError(() => planImprovement(SUITE, { ...SETTINGS, maxRepairs: MAX_REPAIRS + 1 }))
        .message,
    ).toContain(`--max-repairs must be a whole number from 0 to ${MAX_REPAIRS}`);
    expect(usageError(() => planImprovement(SUITE, { ...SETTINGS, repeats: 0 })).message).toContain(
      "--repeats",
    );
    expect(usageError(() => planImprovement(SUITE, { ...SETTINGS, maxRuns: 0 })).message).toContain(
      "--max-runs must be a positive whole number",
    );
  });
});

function execSummary(
  caseId: string,
  withSkill: { trials: number; scored: number; passed: number } | null,
): ExecutionCaseSummary {
  return {
    caseId,
    prompt: `prompt for ${caseId}`,
    tags: [],
    arms: {
      with_skill:
        withSkill === null
          ? null
          : {
              ...withSkill,
              invalid: withSkill.trials - withSkill.scored,
              passRate: withSkill.scored === 0 ? null : withSkill.passed / withSkill.scored,
              meanScore: null,
              failedChecks: [],
            },
      without_skill: null,
    },
    passRateDelta: null,
  };
}

function results(...rows: Array<[string, number, number]>): ExecCaseResult[] {
  return rows.map(([id, scored, passed]) => ({ id, trials: 3, scored, passed }));
}

describe("execution scores", () => {
  it("reads the with_skill arm of each case, and counts a case without it as unscored", () => {
    const read = executionResults([
      execSummary("exec-1", { trials: 3, scored: 3, passed: 2 }),
      execSummary("exec-2", { trials: 3, scored: 0, passed: 0 }),
      execSummary("exec-3", null),
    ]);
    expect(read).toEqual([
      { id: "exec-1", trials: 3, scored: 3, passed: 2 },
      { id: "exec-2", trials: 3, scored: 0, passed: 0 },
      { id: "exec-3", trials: 0, scored: 0, passed: 0 },
    ]);
    expect(scoreExecution(read)).toEqual({
      cases: 3,
      scored: 3,
      passed: 2,
      unscored: ["exec-2", "exec-3"],
    });
  });

  it("is perfect only when every case was scored and passed every scored trial", () => {
    expect(isPerfectExecution(results(["a", 3, 3], ["b", 2, 2]))).toBe(true);
    expect(isPerfectExecution(results(["a", 3, 3], ["b", 3, 2]))).toBe(false);
    expect(isPerfectExecution(results(["a", 3, 3], ["b", 0, 0]))).toBe(false);
    expect(isPerfectExecution([])).toBe(false);
  });
});

describe("improvementDecision", () => {
  const incumbent = results(["a", 3, 3], ["b", 3, 1], ["c", 3, 0]);

  it("promotes a strictly higher pass rate", () => {
    const decision = improvementDecision(results(["a", 3, 3], ["b", 3, 3], ["c", 3, 1]), incumbent);
    expect(decision).toEqual({
      promoted: true,
      reason: "Promoted: passed 7 of 9 scored trials, up from 4 of 9.",
    });
  });

  it("keeps the incumbent on a tie, and compares rates rather than counts", () => {
    const tie = improvementDecision(results(["a", 3, 3], ["b", 3, 0], ["c", 3, 1]), incumbent);
    expect(tie.promoted).toBe(false);
    expect(tie.reason).toBe(
      "Not promoted: it passed 4 of 9 scored trials, which is not a higher share than the best so far, 4 of 9.",
    );
    // 4 of 8 is a higher share than 4 of 9, though no more trials passed.
    const fewer = improvementDecision(results(["a", 3, 3], ["b", 2, 0], ["c", 3, 1]), incumbent);
    expect(fewer.promoted).toBe(true);
  });

  it("refuses a candidate that broke a case the incumbent passed every time", () => {
    const decision = improvementDecision(results(["a", 3, 0], ["b", 3, 3], ["c", 3, 3]), incumbent);
    expect(decision.promoted).toBe(false);
    expect(decision.reason).toBe(
      "Not promoted: its pass rate rose to 6 of 9, but it failed every trial of a, which passed every trial before.",
    );
  });

  it("refuses a candidate with a case it could not score", () => {
    const decision = improvementDecision(results(["a", 3, 3], ["b", 0, 0], ["c", 3, 3]), incumbent);
    expect(decision.promoted).toBe(false);
    expect(decision.reason).toBe(
      "Not promoted: 1 case had no scored trial (b), so it cannot be compared fairly.",
    );
  });
});

function triggerSummary(
  caseId: string,
  expected: boolean,
  graded: number,
  invoked: number,
): TriggerCaseSummary {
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
    consistency: graded === 0 ? "no_data" : "mixed",
    lateLoads: 0,
  };
}

describe("triggerCheck", () => {
  const original = scoreTriggers([
    triggerSummary("pos", true, 3, 2),
    triggerSummary("neg", false, 3, 1),
  ]);

  it("scores accuracy and false positives over the scored trials", () => {
    expect(original).toEqual({
      cases: 2,
      graded: 6,
      correct: 4,
      negativeGraded: 3,
      falsePositives: 1,
      unscored: [],
    });
  });

  it("holds when accuracy did not fall and false positives did not rise", () => {
    const same = scoreTriggers([
      triggerSummary("pos", true, 3, 3),
      triggerSummary("neg", false, 3, 1),
    ]);
    expect(triggerCheck(same, original)).toEqual({
      holds: true,
      reason:
        "Trigger accuracy 5 of 6 (the original: 4 of 6); false positives in 1 of 3 negative trials (the original: 1 of 3).",
    });
  });

  it("fails when accuracy fell or false positives rose", () => {
    const worse = scoreTriggers([
      triggerSummary("pos", true, 3, 1),
      triggerSummary("neg", false, 3, 1),
    ]);
    expect(triggerCheck(worse, original)).toEqual({
      holds: false,
      reason: "Trigger accuracy fell from 4 of 6 to 3 of 6.",
    });
    const noisier = scoreTriggers([
      triggerSummary("pos", true, 3, 3),
      triggerSummary("neg", false, 3, 2),
    ]);
    expect(triggerCheck(noisier, original)).toEqual({
      holds: false,
      reason:
        "The skill was used in 2 of 3 negative trials, more often than the original's 1 of 3.",
    });
  });

  it("cannot tell when either side has no scored trial", () => {
    const blank = scoreTriggers([triggerSummary("pos", true, 0, 0)]);
    const check = triggerCheck(blank, original);
    expect(check.holds).toBeNull();
    expect(check.reason).toContain("could not be scored");
  });
});
