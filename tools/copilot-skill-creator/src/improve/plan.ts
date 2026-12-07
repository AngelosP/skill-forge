import type { HoldoutSplit } from "../evals/holdout.ts";
import { buildPlan } from "../evals/plan.ts";
import type { LoadedSuite } from "../evals/suite.ts";
import type { TasteJudgeMode } from "../evals/taste-judge.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";
import { anyTaste } from "./taste.ts";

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
  /** With taste checks only: the held-aside cases every version is also run on. */
  holdout?: HoldoutPlan;
  /** With taste checks only: the most AI taste sessions in one training evaluation. */
  tasteSessions?: number;
}

export interface HoldoutPlan {
  seed: string;
  /** In suite order. */
  cases: string[];
  trials: number;
  /** Every session one held-aside evaluation may start, its taste sessions included. */
  sessions: number;
  tasteSessions: number;
}

export interface ImprovePlanSettings {
  repeats: number;
  iterations: number;
  maxRepairs: number;
  seed: number;
  maxRuns: number;
  /** With taste checks: who judges taste, and the cases held aside from every session. */
  taste?: { judge: TasteJudgeMode; split: HoldoutSplit };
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
  if (settings.taste !== undefined) return planTasteImprovement(suite, settings, settings.taste);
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

/**
 * With taste checks every version is run twice: on the training cases, whose failures the
 * improvement sessions see, and on the held-aside cases, which no session ever sees.
 */
function planTasteImprovement(
  suite: Pick<LoadedSuite, "triggerCases" | "executionCases">,
  settings: ImprovePlanSettings,
  taste: { judge: TasteJudgeMode; split: HoldoutSplit },
): ImprovementPlan {
  const count = { seed: settings.seed, maxRuns: Number.MAX_SAFE_INTEGER };
  const part = (caseIds: readonly string[]) =>
    buildPlan(suite, {
      ...count,
      kind: "eval",
      repeats: settings.repeats,
      arms: ["with_skill"],
      selection: { caseIds, tags: [] },
      ...(anyTaste(suite, caseIds) ? { tasteJudge: taste.judge } : {}),
    });
  const train = part(taste.split.train);
  const held = part(taste.split.holdout);
  const triggers =
    suite.triggerCases.length === 0
      ? null
      : buildPlan(suite, {
          ...count,
          kind: "trigger",
          repeats: settings.repeats,
          arms: ["with_skill"],
          selection: { caseIds: [], tags: [] },
        });
  const triggerTrials = triggers?.trials.length ?? 0;
  const perVersion = train.sessions + held.sessions;
  const maxSessions =
    perVersion * (1 + settings.iterations) +
    settings.iterations * (1 + settings.maxRepairs) +
    2 * triggerTrials;
  if (maxSessions > settings.maxRuns) {
    const triggerPart =
      triggerTrials === 0
        ? ""
        : `, and ${triggerTrials} trigger trials each for the original and the winner`;
    const judgePart =
      train.tasteSessions + held.tasteSessions === 0
        ? ""
        : ` (${train.tasteSessions + held.tasteSessions} of them taste judge sessions)`;
    throw usage(
      `The improvement may start up to ${maxSessions} model sessions: ${perVersion} to evaluate each version on its training and held-aside cases${judgePart}, ` +
        `for the original and ${plural(settings.iterations, "candidate")}, and up to ${1 + settings.maxRepairs} improvement sessions per iteration${triggerPart}. ` +
        `That is more than --max-runs ${settings.maxRuns}. Lower --iterations, --repeats or --max-repairs, or pass --max-runs ${maxSessions} to allow it.`,
    );
  }
  return {
    repeats: settings.repeats,
    iterations: settings.iterations,
    maxRepairs: settings.maxRepairs,
    executionCases: train.cases.map((testCase) => testCase.id),
    triggerCases: triggers?.cases.map((testCase) => testCase.id) ?? [],
    evaluationTrials: train.trials.length,
    graderSessions: train.graderSessions,
    evaluationSessions: train.sessions,
    triggerTrials,
    maxSessions,
    tasteSessions: train.tasteSessions,
    holdout: {
      seed: taste.split.seed,
      cases: held.cases.map((testCase) => testCase.id),
      trials: held.trials.length,
      sessions: held.sessions,
      tasteSessions: held.tasteSessions,
    },
  };
}
