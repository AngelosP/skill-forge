import type {
  BlindComparisonSummary,
  FailedCheck,
  ModelGradingSummary,
  TriggerArmSummary,
  TriggerSummary,
} from "../evals/analytics.ts";
import { rejectTasteAssertion } from "../evals/assertions.ts";
import { ARMS, type Arm } from "../schemas/run.ts";
import { plural } from "../utils/text.ts";

const UNKNOWN = "n/a";

/** Rounding a tiny negative number prints "-0", "-0.0" or "-0.00"; that is just zero. */
function noNegativeZero(text: string): string {
  return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text;
}

/** A rate as a whole percentage; null (a denominator of zero) is shown as n/a, never as 0%. */
export function percent(value: number | null): string {
  return value === null ? UNKNOWN : `${Math.round(value * 100)}%`;
}

/** `2/3 (67%)`, or just `0/0` when there is nothing to divide. */
export function fraction(count: number, total: number): string {
  return total === 0 ? `${count}/${total}` : `${count}/${total} (${percent(count / total)})`;
}

/** The difference between two rates in percentage points, with its sign. */
export function points(delta: number | null): string {
  if (delta === null) return UNKNOWN;
  const value = Math.round(delta * 100);
  return `${value > 0 ? "+" : ""}${value} pp`;
}

export function seconds(ms: number | null): string {
  return ms === null ? UNKNOWN : `${noNegativeZero((ms / 1000).toFixed(1))} s`;
}

/** The sign follows the rounded value, so a difference of a few milliseconds is `0.0 s`. */
export function signedSeconds(ms: number | null): string {
  if (ms === null) return UNKNOWN;
  const text = noNegativeZero((ms / 1000).toFixed(1));
  return `${Number(text) > 0 ? "+" : ""}${text} s`;
}

/** A count with thousands separators; the locale is fixed so a report reads the same anywhere. */
export function whole(value: number | null): string {
  return value === null ? UNKNOWN : noNegativeZero(Math.round(value).toLocaleString("en-US"));
}

export function signedWhole(value: number | null): string {
  if (value === null) return UNKNOWN;
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${whole(rounded)}`;
}

export function decimal(value: number | null, digits = 2): string {
  return value === null ? UNKNOWN : noNegativeZero(value.toFixed(digits));
}

/** The sign follows the rounded value, like the other signed forms. */
export function signedDecimal(value: number | null, digits = 2): string {
  if (value === null) return UNKNOWN;
  const text = decimal(value, digits);
  return `${Number(text) > 0 ? "+" : ""}${text}`;
}

/** Premium requests are billed in fractions (0.33 each), so 3 x 0.33 must print as 0.99. */
export function premium(value: number | null): string {
  return value === null ? "not reported" : String(Number(value.toFixed(2)));
}

export function shortHash(hash: string | null): string {
  return hash === null ? UNKNOWN : hash.slice(0, 12);
}

/** A failed check and how often it failed; a rubric criterion says that a model judged it. */
export function failedCheckText(check: FailedCheck): string {
  rejectTasteAssertion(check);
  return `${check.id} (${check.type === "rubric" ? "model-graded, " : ""}${check.failures}/${check.of})`;
}

/** What a set of judge sessions cost, as the runtime reported it. */
function sessionsCost(premiumRequests: number | null, reporting: number, sessions: number): string {
  return premiumRequests === null
    ? "premium requests not reported"
    : `${premium(premiumRequests)} premium requests (reported by ${reporting} of ${sessions} sessions)`;
}

/** What the grading sessions did and cost; each report puts the grader model's name before it. */
export function gradingSessionsText(grading: ModelGradingSummary): string {
  const cost = sessionsCost(grading.premiumRequests, grading.sessionsReporting, grading.sessions);
  return `${plural(grading.sessions, "grading session")}, ${grading.usable} with a usable verdict; ${cost}, not counted in the trials' cost`;
}

/** How the trigger trials were scored, and how many loaded the skill too late to count. */
export function triggerRuleText(trigger: TriggerArmSummary): string {
  const progress = trigger.progress;
  const missing = progress?.missing
    ? ` ${progress.missing} of ${progress.planned} planned slots have no result; these are missing, not invalid trials.`
    : "";
  if (trigger.rule === "no-data") return `No trigger grading recorded.${missing}`;
  if (trigger.rule === "mixed") {
    return `Some trials were graded by the first-tool rule and others by the any-time rule, so invoked does not mean one thing here.${missing}`;
  }
  if (trigger.rule === "any-time") {
    return `These trials were graded by the any-time rule: the skill counted as invoked if it was loaded at any point.${missing}`;
  }
  const late =
    trigger.lateLoads === 0
      ? ""
      : ` In ${plural(trigger.lateLoads, "graded trial")} the model loaded the skill only after another tool call; ${trigger.lateLoads === 1 ? "it counts" : "they count"} as not invoked.`;
  return `A trial counts as invoked only when the model's first tool call loaded the skill.${late}${missing}`;
}

export function triggerObservationText(trigger: TriggerArmSummary): string | null {
  const observed = trigger.observedActivation;
  return observed
    ? `Among ${plural(observed.trials, "graded trial")} with both observations, first-tool invocation: ${fraction(observed.firstTool, observed.trials)}; any-time invocation: ${fraction(observed.anyTime, observed.trials)}.`
    : null;
}

/** Which pairs were compared blind and what that cost; each report puts the model's name before it. */
export function blindComparisonText(blind: BlindComparisonSummary): string {
  const parts = [`${blind.compared} compared`];
  if (blind.failed > 0) parts.push(`${blind.failed} with no usable answer`);
  if (blind.notCompared > 0) parts.push(`${blind.notCompared} not compared`);
  const sessions =
    blind.sessions === 0
      ? "no comparison session ran"
      : `${plural(blind.sessions, "comparison session")}, ${sessionsCost(blind.premiumRequests, blind.sessionsReporting, blind.sessions)}, not counted in the trials' cost`;
  return `${plural(blind.eligible, "pair")} scored in both arms: ${parts.join(", ")}; ${sessions}`;
}

/** How the comparator saw each pair; each report puts the model's name before it. */
export const BLIND_COMPARISON_METHOD =
  "was shown the final answer and finished folder of both runs in each pair as A and B, in a seeded order, without being told which arm produced which, and chose the one that does the task better, or a tie. A preference is an estimate and does not change pass or fail.";

/** What a blind comparison preferred, as a table cell. */
export function preferredText(preferred: Arm | "tie" | null): string {
  if (preferred === null) return "no usable answer";
  return preferred === "tie" ? "tie" : armLabel(preferred);
}

export function kindLabel(kind: "trigger" | "eval"): string {
  return kind === "trigger" ? "Trigger test" : "A/B evaluation";
}

export function armLabel(arm: Arm, arms: readonly Arm[] = []): string {
  if (arm === "previous_skill") return "Previous version";
  if (arm === "without_skill") return "Without skill";
  return arms.includes("previous_skill") ? "New version" : "With skill";
}

export interface TriggerSection {
  title: string;
  stats: TriggerArmSummary;
  f1Basis: string;
}

export function triggerSections(trigger: TriggerSummary | null): TriggerSection[] {
  if (!trigger) return [];
  const section = (title: string, stats: TriggerArmSummary): TriggerSection => {
    const { TP, FN, FP } = stats.confusion;
    const f1Basis =
      trigger.previous_skill && TP + FN === 0
        ? "No graded positive trials; F1 requires a defined recall."
        : `2 TP / (2 TP + FP + FN) = ${2 * TP} / ${2 * TP + FP + FN}`;
    return { title, stats, f1Basis };
  };
  if (!trigger.previous_skill) return [section("Trigger results", trigger)];
  return [
    section("Trigger results: New version", trigger),
    section("Trigger results: Previous version", trigger.previous_skill),
  ];
}

/** A single-arm evaluation keeps the empty Without skill column from version 1 reports. */
export function executionTableArms(arms: readonly Arm[]): Arm[] {
  const legacyPlaceholder = arms.length === 1 && arms[0] === "with_skill";
  return ARMS.filter((arm) => arms.includes(arm) || (legacyPlaceholder && arm === "without_skill"));
}
