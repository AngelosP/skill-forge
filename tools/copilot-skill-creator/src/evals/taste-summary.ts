import type { Arm, Manifest, TasteJudge } from "../schemas/run.ts";
import { isTaste, type Suite } from "../schemas/suite.ts";
import type { TrialResult } from "./analytics.ts";

interface TasteReasons {
  mode: "ai" | "human";
  label: string | null;
  reasons: string[];
}

/**
 * An AI taste result's reasons without the judge's own rationale. The trial writes the judge's
 * free-text evidence last, and only when the judge gave a label; readers insert their own
 * reasons before it. The rationale may paraphrase private examples, so summaries leave it out.
 */
export function certaintyReasonsOf(taste: TasteReasons): string[] {
  return taste.mode === "ai" && taste.label !== null
    ? taste.reasons.slice(0, -1)
    : [...taste.reasons];
}

/** Where a reader adds a reason to an AI taste result: before the judge's rationale, if any. */
export function addCertaintyReason(taste: TasteReasons, reason: string): void {
  const at =
    taste.mode === "ai" && taste.label !== null ? taste.reasons.length - 1 : taste.reasons.length;
  taste.reasons.splice(Math.max(at, 0), 0, reason);
}

/**
 * Where one planned output stands on its taste check. Only `approved` and `rejected` are known;
 * `pending` (human) and `unverified` (AI judge) are neither pass nor fail. `invalid` outputs were
 * recorded but are left out of every rate, and `missing` ones were planned but never recorded.
 */
export type TasteStatus =
  | "approved"
  | "rejected"
  | "pending"
  | "unverified"
  | "invalid"
  | "missing";

export type TasteCounts = Record<TasteStatus, number>;

/** A taste check's outputs in one case, per arm and in total. */
export interface TasteCheckSummary {
  evalId: string;
  checkId: string;
  arms: Partial<Record<Arm, TasteCounts>>;
  totals: TasteCounts;
}

/** Why an AI judge's labels could or could not be used: its certainty states and their reasons. */
export interface TasteCertainty {
  /** Recorded valid outputs per certainty state; only `current` labels count. */
  states: Record<string, number>;
  /** The distinct reasons given for every state that is not `current`. */
  reasons: string[];
}

/** The AI taste judge sessions that ran, as the runtime reported their cost. */
export interface TasteJudgeSessions {
  sessions: number;
  /** Sessions that returned a usable label. */
  usable: number;
  /** Not part of the trials' cost; null when no session reported it. */
  premiumRequests: number | null;
  sessionsReporting: number;
}

export interface TasteSummary {
  judge: { mode: "human" } | { mode: "ai"; model: string };
  /** Null for human review, which has no certainty bar. */
  certainty: TasteCertainty | null;
  /** The AI judge's sessions and what they cost, apart from the trials; null for human review. */
  sessions: TasteJudgeSessions | null;
  totals: TasteCounts;
  /** True when no recorded valid output is pending or unverified; missing outputs do not count. */
  reviewComplete: boolean;
  checks: TasteCheckSummary[];
}

/** The most distinct reasons a summary keeps; a report only needs to say why, not every time. */
const MAX_REASONS = 10;

export function emptyTasteCounts(): TasteCounts {
  return { approved: 0, rejected: 0, pending: 0, unverified: 0, invalid: 0, missing: 0 };
}

/** The taste status of a recorded output, read from its effective grading. */
export function tasteStatusOf(trial: TrialResult, mode: TasteJudge["mode"]): TasteStatus {
  if (!trial.run.validForScoring) return "invalid";
  const taste = trial.grading.kind === "execution" ? trial.grading.taste : undefined;
  if (taste?.state === "current" && taste.label !== null) {
    return taste.label === "liked" ? "approved" : "rejected";
  }
  return mode === "human" ? "pending" : "unverified";
}

function key(evalId: string, arm: string, trial: number): string {
  return JSON.stringify([evalId, arm, trial]);
}

/**
 * What a run's taste checks found, from its effective grading (saved verdicts and verified AI
 * evidence already applied); null when the run has no taste checks. It is pure and generic, so
 * any caller that has a manifest, suite and trials can use it.
 */
export function summarizeTaste(
  manifest: Manifest,
  suite: Suite,
  trials: readonly TrialResult[],
): TasteSummary | null {
  const judge = manifest.tasteJudge;
  if (judge === undefined) return null;
  const checks = new Map<string, string>();
  for (const testCase of suite.cases) {
    if (testCase.kind !== "execution") continue;
    const check = testCase.assertions.find(isTaste);
    if (check) checks.set(testCase.id, check.id);
  }
  const recorded = new Map(
    trials.map((trial) => [key(trial.run.evalId, trial.run.arm, trial.run.trial), trial]),
  );
  const totals = emptyTasteCounts();
  const byCase = new Map<string, TasteCheckSummary>();
  const states: Record<string, number> = {};
  const reasons = new Set<string>();
  for (const entry of manifest.plan) {
    const checkId = checks.get(entry.evalId);
    if (checkId === undefined) continue;
    const trial = recorded.get(key(entry.evalId, entry.arm, entry.trial));
    const status = trial === undefined ? "missing" : tasteStatusOf(trial, judge.mode);
    let summary = byCase.get(entry.evalId);
    if (summary === undefined) {
      summary = { evalId: entry.evalId, checkId, arms: {}, totals: emptyTasteCounts() };
      byCase.set(entry.evalId, summary);
    }
    const arm = summary.arms[entry.arm] ?? emptyTasteCounts();
    summary.arms[entry.arm] = arm;
    arm[status] += 1;
    summary.totals[status] += 1;
    totals[status] += 1;
    if (judge.mode !== "ai" || trial === undefined || status === "invalid") continue;
    const taste = trial.grading.kind === "execution" ? trial.grading.taste : undefined;
    const state = taste?.state ?? "missing";
    states[state] = (states[state] ?? 0) + 1;
    if (state === "current") continue;
    for (const reason of taste
      ? certaintyReasonsOf(taste)
      : ["No taste judge evidence was saved."]) {
      if (reasons.size < MAX_REASONS) reasons.add(reason);
    }
  }
  const sessions: TasteJudgeSessions = {
    sessions: 0,
    usable: 0,
    premiumRequests: null,
    sessionsReporting: 0,
  };
  for (const { grading } of trials) {
    const session = grading.kind === "execution" ? grading.taste?.session : null;
    if (!session) continue;
    sessions.sessions += 1;
    if (session.usable) sessions.usable += 1;
    if (session.premiumRequests !== null) {
      sessions.premiumRequests = (sessions.premiumRequests ?? 0) + session.premiumRequests;
      sessions.sessionsReporting += 1;
    }
  }
  return {
    judge: judge.mode === "ai" ? { mode: "ai", model: judge.model } : { mode: "human" },
    certainty: judge.mode === "ai" ? { states, reasons: [...reasons] } : null,
    sessions: judge.mode === "ai" ? sessions : null,
    totals,
    reviewComplete: totals.pending === 0 && totals.unverified === 0,
    checks: [...byCase.values()],
  };
}
