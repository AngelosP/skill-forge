import { MAX_REPEATS } from "../evals/plan.ts";
import type { TriggerCase } from "../schemas/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";
import { type QuerySplit, splitTriggerCases } from "./split.ts";

export const DEFAULT_ITERATIONS = 3;
export const MAX_ITERATIONS = 10;
/** Iterations in a row without a promotion after which the search stops. */
export const PATIENCE = 2;
/** The most proposer sessions in one iteration: a proposal and one repair. */
export const PROPOSER_SESSIONS = 2;

export interface OptimizationPlan {
  split: QuerySplit;
  repeats: number;
  iterations: number;
  /** Train and dev cases, in suite order: what the original and every candidate are run on. */
  searchCases: string[];
  /** Trials in one evaluation of train and dev. */
  searchTrials: number;
  /** Trials in one holdout evaluation; the holdout is run twice, for the original and the winner. */
  holdoutTrials: number;
  /** Every model session the run may start, if no iteration ends early. */
  maxSessions: number;
}

export interface PlanSettings {
  repeats: number;
  iterations: number;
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
 * Splits the trigger cases and counts the most sessions the optimization may start. The count is
 * the worst case, in which every iteration needs a repair session, and it must fit in --max-runs
 * before anything is spent.
 */
export function planOptimization(
  cases: readonly TriggerCase[],
  settings: PlanSettings,
): OptimizationPlan {
  checkRange("--iterations", settings.iterations, 1, MAX_ITERATIONS);
  checkRange("--repeats", settings.repeats, 1, MAX_REPEATS);
  if (!Number.isInteger(settings.maxRuns) || settings.maxRuns < 1) {
    throw usage(`--max-runs must be a positive whole number, not ${settings.maxRuns}.`);
  }
  const split = splitTriggerCases(cases, settings.seed);
  const searched = new Set([...split.train, ...split.dev]);
  const searchCases = cases.map((testCase) => testCase.id).filter((id) => searched.has(id));
  const searchTrials = searchCases.length * settings.repeats;
  const holdoutTrials = split.holdout.length * settings.repeats;
  const maxSessions =
    searchTrials + settings.iterations * (PROPOSER_SESSIONS + searchTrials) + 2 * holdoutTrials;
  if (maxSessions > settings.maxRuns) {
    throw usage(
      `The optimization may start up to ${maxSessions} model sessions: ${searchTrials} trials of the original description, ` +
        `${plural(settings.iterations, "iteration")} of up to ${PROPOSER_SESSIONS} proposer sessions and ${searchTrials} trials, ` +
        `and ${holdoutTrials} holdout trials each for the original and the winner. That is more than --max-runs ${settings.maxRuns}. ` +
        `Lower --iterations or --repeats, or pass --max-runs ${maxSessions} to allow it.`,
    );
  }
  return {
    split,
    repeats: settings.repeats,
    iterations: settings.iterations,
    searchCases,
    searchTrials,
    holdoutTrials,
    maxSessions,
  };
}
