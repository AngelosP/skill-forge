import { buildPlan } from "../evals/plan.ts";
import type { LoadedSuite } from "../evals/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";

export const DEFAULT_ITERATIONS = 2;
export const MAX_ITERATIONS = 5;
/** Iterations in a row without a promotion after which the loop stops. */
export const PATIENCE = 2;
export const DEFAULT_MAX_REPAIRS = 2;
export const MAX_REPAIRS = 5;

export interface ImprovementPlan {
  repeats: number;
  iterations: number;
  maxRepairs: number;
  /** In suite order: what the original and every candidate are run on. */
  executionCases: string[];
  /** In suite order: run once for the original and once for the winner, if there is one. */
  triggerCases: string[];
  /** Trials in one evaluation of the execution cases. */
  evaluationTrials: number;
  /** The most grading sessions in one evaluation, for the cases with rubric criteria. */
  graderSessions: number;
  /** Every session one evaluation may start: its trials and grading sessions. */
  evaluationSessions: number;
  /** Trials in one trigger check. */
  triggerTrials: number;
  /** Every model session the run may start, if no iteration ends early. */
  maxSessions: number;
}

export interface ImprovePlanSettings {
  repeats: number;
  iterations: number;
  maxRepairs: number;
  seed: number;
  maxRuns: number;
}

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

function checkRange(flag: string, value: number, low: number, high: number): void {
  if (!Number.isInteger(value) || value < low || value > high) {
    throw usage(`${flag} must be a whole number from ${low} to ${high}, not ${value}.`);
  }
}

/**
 * Counts the most sessions the improvement may start. The count is the worst case, in which
 * every iteration spends its whole repair budget, and it must fit in --max-runs before anything
 * is spent.
 */
export function planImprovement(
  suite: Pick<LoadedSuite, "triggerCases" | "executionCases">,
  settings: ImprovePlanSettings,
): ImprovementPlan {
  checkRange("--iterations", settings.iterations, 1, MAX_ITERATIONS);
  checkRange("--max-repairs", settings.maxRepairs, 0, MAX_REPAIRS);
  if (!Number.isInteger(settings.maxRuns) || settings.maxRuns < 1) {
    throw usage(`--max-runs must be a positive whole number, not ${settings.maxRuns}.`);
  }
  if (suite.executionCases.length === 0) {
    throw usage(
      "The suite has no execution cases, so there are no failures to learn from. Add execution cases with checks to the suite, " +
        'or use "skillforge optimize description" if the skill is not being used when it should be.',
    );
  }
  // The counts come from the benchmark's own planner, so they match what it will run.
  const count = { seed: settings.seed, maxRuns: Number.MAX_SAFE_INTEGER };
  const none = { caseIds: [], tags: [] };
  const evaluation = buildPlan(suite, {
    ...count,
    kind: "eval",
    repeats: settings.repeats,
    arms: ["with_skill"],
    selection: none,
  });
  const triggers =
    suite.triggerCases.length === 0
      ? null
      : buildPlan(suite, {
          ...count,
          kind: "trigger",
          repeats: settings.repeats,
          arms: ["with_skill"],
          selection: none,
        });
  const evaluationSessions = evaluation.sessions;
  const triggerTrials = triggers?.trials.length ?? 0;
  const sessionsPerIteration = 1 + settings.maxRepairs + evaluationSessions;
  const maxSessions =
    evaluationSessions + settings.iterations * sessionsPerIteration + 2 * triggerTrials;
  if (maxSessions > settings.maxRuns) {
    const triggerPart =
      triggerTrials === 0
        ? ""
        : `, and ${triggerTrials} trigger trials each for the original and the winner`;
    throw usage(
      `The improvement may start up to ${maxSessions} model sessions: ${evaluationSessions} to evaluate the original skill, ` +
        `${plural(settings.iterations, "iteration")} of up to ${1 + settings.maxRepairs} improvement sessions and ${evaluationSessions} to evaluate the candidate${triggerPart}. ` +
        `That is more than --max-runs ${settings.maxRuns}. Lower --iterations, --repeats or --max-repairs, or pass --max-runs ${maxSessions} to allow it.`,
    );
  }
  return {
    repeats: settings.repeats,
    iterations: settings.iterations,
    maxRepairs: settings.maxRepairs,
    executionCases: evaluation.cases.map((testCase) => testCase.id),
    triggerCases: triggers?.cases.map((testCase) => testCase.id) ?? [],
    evaluationTrials: evaluation.trials.length,
    graderSessions: evaluation.graderSessions,
    evaluationSessions,
    triggerTrials,
    maxSessions,
  };
}
