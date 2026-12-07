import type { TasteJudge } from "../schemas/run.ts";
import type { BenchmarkSummary } from "./analytics.ts";
import { emptyTasteCounts, type TasteCertainty, type TasteCounts } from "./taste-summary.ts";

/** How one run judged taste, and how sure it was. */
export interface TasteSide {
  mode: TasteJudge["mode"];
  /** The AI judge's model; null for human review. */
  model: string | null;
  /** The AI judge's certainty states and reasons; null for human review. */
  certainty: TasteCertainty | null;
  /** Every planned taste output in the run. */
  totals: TasteCounts;
}

/**
 * How a shared case's with-skill taste outputs changed, by the share of approved outputs when
 * every output on both sides is known. `regression` means a smaller share of outputs is approved
 * than before; `unknown` means at least one output on either side has no known verdict, so
 * nothing is claimed either way.
 */
export type TasteChangeKind = "regression" | "better" | "same" | "unknown";

/** Why a case's taste change is unknown. */
export type TasteUnknownReason = "pending" | "unverified" | "missing" | "invalid";

export interface TasteCaseChange {
  caseId: string;
  checkId: string;
  /** The with-skill outputs' statuses, grouped by label rather than matched by trial number. */
  before: TasteCounts;
  after: TasteCounts;
  change: TasteChangeKind;
  /** Empty unless the change is unknown. */
  unknownBecause: TasteUnknownReason[];
}

export interface TasteComparison {
  /** Null when that run has no taste checks. */
  before: TasteSide | null;
  after: TasteSide | null;
  /** Why the per-case comparison is withheld; null when the two runs' judges are compatible. */
  withheld: string | null;
  /** Shared, same-task cases with a taste check; empty when withheld. */
  cases: TasteCaseChange[];
}

const UNKNOWN_REASONS: readonly TasteUnknownReason[] = [
  "pending",
  "unverified",
  "missing",
  "invalid",
];

function sideOf(judge: TasteJudge | undefined, summary: BenchmarkSummary): TasteSide | null {
  if (judge === undefined || summary.taste === null) return null;
  return {
    mode: judge.mode,
    model: judge.mode === "ai" ? judge.model : null,
    certainty: summary.taste.certainty,
    totals: summary.taste.totals,
  };
}

/** Why the two runs' taste results cannot be compared, or null when they can. */
function incompatibility(
  before: TasteJudge | undefined,
  after: TasteJudge | undefined,
): string | null {
  if (before === undefined || after === undefined) {
    return `only the ${before === undefined ? "after" : "before"} run has taste checks`;
  }
  if (before.mode !== after.mode) {
    return `the before run was judged by ${before.mode === "human" ? "human review" : "an AI judge"} and the after run by ${after.mode === "human" ? "human review" : "an AI judge"}, so a difference is a change of judge, never a regression`;
  }
  if (before.mode === "ai" && after.mode === "ai") {
    if (before.model !== after.model) {
      return `the AI judges used different models (${before.model} before, ${after.model} after)`;
    }
    if (before.promptSha256 !== after.promptSha256) {
      return "the AI judges used different judge prompts";
    }
    if (before.examples.sha256 !== after.examples.sha256) {
      return "the AI judges were anchored on different examples";
    }
  }
  return null;
}

/** Classifies one case from its with-skill outputs' statuses on each side. */
export function classifyTaste(
  before: TasteCounts,
  after: TasteCounts,
): Pick<TasteCaseChange, "change" | "unknownBecause"> {
  const unknownBecause = UNKNOWN_REASONS.filter(
    (reason) => before[reason] > 0 || after[reason] > 0,
  );
  const known = (counts: TasteCounts) => counts.approved + counts.rejected;
  if (unknownBecause.length > 0 || known(before) === 0 || known(after) === 0) {
    return {
      change: "unknown",
      unknownBecause: unknownBecause.length > 0 ? unknownBecause : ["missing"],
    };
  }
  // Both sides are fully known: compare the share of approved outputs, not trial by trial.
  const share = (counts: TasteCounts) => counts.approved / known(counts);
  const [a, b] = [share(before), share(after)];
  if (b < a) return { change: "regression", unknownBecause };
  if (b > a) return { change: "better", unknownBecause };
  return { change: "same", unknownBecause };
}

/**
 * Compares the taste results of the shared, same-task cases of two runs, read from their effective
 * grading; null when neither run has taste checks. Runs whose judges differ are not compared.
 */
export function compareTaste(
  judges: { before: TasteJudge | undefined; after: TasteJudge | undefined },
  before: BenchmarkSummary,
  after: BenchmarkSummary,
  sharedCaseIds: readonly string[],
): TasteComparison | null {
  if (judges.before === undefined && judges.after === undefined) return null;
  const sides = { before: sideOf(judges.before, before), after: sideOf(judges.after, after) };
  const withheld = incompatibility(judges.before, judges.after);
  if (withheld !== null) return { ...sides, withheld, cases: [] };
  const checksBefore = new Map((before.taste?.checks ?? []).map((check) => [check.evalId, check]));
  const checksAfter = new Map((after.taste?.checks ?? []).map((check) => [check.evalId, check]));
  const cases: TasteCaseChange[] = [];
  for (const caseId of sharedCaseIds) {
    const a = checksBefore.get(caseId);
    const b = checksAfter.get(caseId);
    if (a === undefined || b === undefined) continue;
    const countsBefore = a.arms.with_skill ?? emptyTasteCounts();
    const countsAfter = b.arms.with_skill ?? emptyTasteCounts();
    cases.push({
      caseId,
      checkId: b.checkId,
      before: countsBefore,
      after: countsAfter,
      ...classifyTaste(countsBefore, countsAfter),
    });
  }
  return { ...sides, withheld: null, cases };
}
