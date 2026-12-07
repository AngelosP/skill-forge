import type { Arm, BenchmarkKind, CaseKind, PlannedTrial } from "../schemas/run.ts";
import { isTaste, rubricCriteriaOf, type SuiteCase } from "../schemas/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";
import { plural } from "../utils/text.ts";
import type { LoadedSuite } from "./suite.ts";
import { chooseTasteJudge, type TasteJudgeMode } from "./taste-judge.ts";

export const DEFAULT_REPEATS = 3;
export const MAX_REPEATS = 100;

/**
 * Every trial is a model session and costs premium requests, so a plan larger than this must be
 * confirmed by passing `--max-runs` explicitly. It stops a typo from spending more than intended.
 */
export const DEFAULT_MAX_RUNS = 60;

export interface Selection {
  /** Run only these cases. Empty means every case of the benchmark's kind. */
  caseIds: readonly string[];
  /** Run only cases carrying at least one of these tags (case-insensitive). Empty means no filter. */
  tags: readonly string[];
}

export interface PlanSettings {
  kind: BenchmarkKind;
  repeats: number;
  /** Both commands may pair `with_skill` with `previous_skill`; only eval may use `without_skill`. */
  arms: readonly Arm[];
  seed: number;
  selection: Selection;
  maxRuns: number;
  /** Compare the two arms' outputs blind, in one extra session per (case, trial) pair. */
  blindCompare?: boolean;
  tasteJudge?: TasteJudgeMode;
}

export interface BuiltPlan {
  /** The selected cases, in suite order. */
  cases: SuiteCase[];
  trials: PlannedTrial[];
  /**
   * The most sessions that grade rubric criteria: one per trial of a case that has any. A trial
   * that cannot be scored is not graded, so the real number can be lower.
   */
  graderSessions: number;
  tasteSessions: number;
  /**
   * The most blind comparison sessions: one per (case, trial) pair when asked for and there are
   * two arms. A pair is compared only when both of its trials were scored.
   */
  comparisonSessions: number;
  /** Every model session the plan may start: the trials, the grader and comparison sessions. */
  sessions: number;
}

const COMMAND: Record<BenchmarkKind, string> = { trigger: "trigger test", eval: "eval run" };
const CASE_KIND: Record<BenchmarkKind, CaseKind> = { trigger: "trigger", eval: "execution" };

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

function listIds(ids: readonly string[], limit = 12): string {
  const shown = ids.slice(0, limit).join(", ");
  return ids.length > limit ? `${shown}, and ${ids.length - limit} more` : shown;
}

/** Picks the suite cases a benchmark of `kind` runs, always in suite order. */
export function selectCases(
  suite: Pick<LoadedSuite, "triggerCases" | "executionCases">,
  kind: BenchmarkKind,
  selection: Selection,
): SuiteCase[] {
  const wantedKind = CASE_KIND[kind];
  const pool: readonly SuiteCase[] = kind === "trigger" ? suite.triggerCases : suite.executionCases;
  if (pool.length === 0) {
    throw usage(
      `The suite has no ${wantedKind} cases, so "${COMMAND[kind]}" has nothing to run. ` +
        `Add some, or use "${COMMAND[kind === "trigger" ? "eval" : "trigger"]}" for the other kind.`,
    );
  }

  const everyCase: readonly SuiteCase[] = [...suite.triggerCases, ...suite.executionCases];
  const known = new Map(everyCase.map((c) => [c.id, c]));
  const requested = [...new Set(selection.caseIds)];
  for (const id of requested) {
    const found = known.get(id);
    if (!found) {
      throw usage(
        `Case "${id}" is not in the suite. The ${wantedKind} cases are: ${listIds(pool.map((c) => c.id))}.`,
      );
    }
    if (found.kind !== wantedKind) {
      throw usage(
        `Case "${id}" is a ${found.kind} case, but "${COMMAND[kind]}" runs ${wantedKind} cases. ` +
          `Use "${COMMAND[kind === "trigger" ? "eval" : "trigger"]}" for it.`,
      );
    }
  }

  let chosen = [...pool];
  if (requested.length > 0) {
    const wanted = new Set(requested);
    chosen = chosen.filter((c) => wanted.has(c.id));
  }
  if (selection.tags.length > 0) {
    const wanted = new Set(selection.tags.map((tag) => tag.toLowerCase()));
    chosen = chosen.filter((c) => c.tags.some((tag) => wanted.has(tag.toLowerCase())));
    if (chosen.length === 0) {
      const present = [...new Set(pool.flatMap((c) => c.tags))].sort();
      throw usage(
        requested.length > 0
          ? `None of the selected cases carries any of the tags: ${selection.tags.join(", ")}.`
          : `No ${wantedKind} case carries any of the tags: ${selection.tags.join(", ")}. ` +
              `Tags in use: ${present.length > 0 ? listIds(present) : "none"}.`,
      );
    }
  }
  return chosen;
}

/**
 * The order the arms run in for one trial of one case. The first arm is a seeded choice per case,
 * and each repeat rotates it, so with two arms the order alternates (ABA, BAB) and neither arm
 * always runs first. The choice depends only on the seed and the case id, so selecting other
 * cases does not change it.
 */
export function armOrder(arms: readonly Arm[], seed: number, evalId: string, trial: number): Arm[] {
  if (arms.length < 2) return [...arms];
  const offset = Number.parseInt(sha256Hex(`${seed}\u0000${evalId}`).slice(0, 8), 16);
  const shift = (offset + trial - 1) % arms.length;
  return [...arms.slice(shift), ...arms.slice(0, shift)];
}

function checkSettings(settings: PlanSettings): void {
  const { repeats, arms, seed, maxRuns, kind } = settings;
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS) {
    throw usage(`--repeats must be a whole number from 1 to ${MAX_REPEATS}, not ${repeats}.`);
  }
  if (!Number.isSafeInteger(seed) || seed < 0) {
    throw usage(`--seed must be a non-negative whole number, not ${seed}.`);
  }
  if (!Number.isInteger(maxRuns) || maxRuns < 1) {
    throw usage(`--max-runs must be a positive whole number, not ${maxRuns}.`);
  }
  if (new Set(arms).size !== arms.length || !arms.includes("with_skill")) {
    throw usage("A benchmark needs the with_skill arm, and no arm may be listed twice.");
  }
  if (kind === "trigger" && arms.some((arm) => arm !== "with_skill" && arm !== "previous_skill")) {
    throw usage("A trigger test cannot use without_skill: there is no skill to trigger.");
  }
  if (arms.length > 2) {
    throw usage("An evaluation can use without_skill or previous_skill, but not both.");
  }
}

/**
 * Lays out every trial: repeat by repeat, and within a repeat case by case, so an interrupted
 * benchmark still has a full first pass over the suite rather than every repeat of its first few
 * cases. The two arms of a pair run back to back.
 */
export function buildPlan(
  suite: Pick<LoadedSuite, "triggerCases" | "executionCases">,
  settings: PlanSettings,
): BuiltPlan {
  checkSettings(settings);
  const cases = selectCases(suite, settings.kind, settings.selection);
  chooseTasteJudge(settings.tasteJudge, cases);
  const judged = new Set<string>();
  const tasted = new Set<string>();
  for (const testCase of cases) {
    if (testCase.kind !== "execution") continue;
    if (rubricCriteriaOf(testCase).length > 0) judged.add(testCase.id);
    if (testCase.assertions.some(isTaste)) tasted.add(testCase.id);
  }
  if (settings.tasteJudge === "human" && (judged.size > 0 || settings.blindCompare)) {
    throw usage(
      "Human taste cannot be combined with rubric criteria or --blind-compare: human mode never starts judge sessions.",
    );
  }
  const caseKind = CASE_KIND[settings.kind];
  const trials: PlannedTrial[] = [];
  for (let trial = 1; trial <= settings.repeats; trial += 1) {
    for (const testCase of cases) {
      for (const arm of armOrder(settings.arms, settings.seed, testCase.id, trial)) {
        trials.push({ evalId: testCase.id, caseKind, arm, trial });
      }
    }
  }
  const graderSessions = trials.filter((t) => judged.has(t.evalId)).length;
  const tasteSessions =
    settings.tasteJudge === "ai" ? trials.filter((t) => tasted.has(t.evalId)).length : 0;
  const comparisonSessions =
    settings.blindCompare === true && settings.kind === "eval" && settings.arms.length === 2
      ? cases.length * settings.repeats
      : 0;
  const sessions = trials.length + graderSessions + tasteSessions + comparisonSessions;
  if (sessions > settings.maxRuns) {
    const shape = [
      plural(cases.length, "case"),
      plural(settings.repeats, "repeat"),
      plural(settings.arms.length, "arm"),
    ].join(" \u00d7 ");
    const extras = judgeSessionsText({ graderSessions, comparisonSessions, tasteSessions });
    const breakdown =
      extras === null ? shape : `${plural(trials.length, "trial")}: ${shape}, ${extras}`;
    throw usage(
      `That plan is ${sessions} model sessions (${breakdown}), ` +
        `above --max-runs ${settings.maxRuns}. Narrow it with --case or --tags, lower --repeats, ` +
        `or pass --max-runs ${sessions} to confirm the spend.`,
    );
  }
  return { cases, trials, graderSessions, tasteSessions, comparisonSessions, sessions };
}

/**
 * The sessions a plan may start besides its trials, as words that follow its shape: "and up to 4
 * grading sessions", or "up to 4 grading sessions, and up to 2 comparison sessions". Null when
 * there are none.
 */
export function judgeSessionsText(
  plan: Pick<BuiltPlan, "graderSessions" | "comparisonSessions"> & { tasteSessions?: number },
): string | null {
  const extras = [
    ...((plan.tasteSessions ?? 0) === 0
      ? []
      : [`up to ${plural(plan.tasteSessions ?? 0, "taste session")}`]),
    ...(plan.graderSessions === 0
      ? []
      : [`up to ${plural(plan.graderSessions, "grading session")}`]),
    ...(plan.comparisonSessions === 0
      ? []
      : [`up to ${plural(plan.comparisonSessions, "comparison session")}`]),
  ];
  return extras.length === 0 ? null : listWords(extras);
}

/** Joins the sessions planned beyond the trials: "and x", or "x, and y". */
function listWords(items: readonly string[]): string {
  if (items.length <= 1) return `and ${items.join("")}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}
