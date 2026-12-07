import type { ProgressEvent } from "../evals/executor.ts";
import { armLabel, seconds } from "../reporting/format.ts";
import type { Arm, TriggerOutcome } from "../schemas/run.ts";
import type { Diagnostic, Severity } from "../skills/frontmatter.ts";
import { oneLine, plural } from "../utils/text.ts";

/** `label  value` rows with the values lined up. */
export function labelled(rows: readonly (readonly [string, string])[], indent = "  "): string {
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows
    .map(([label, value]) => `${indent}${label.padEnd(width)}  ${value}`.trimEnd())
    .join("\n");
}

/**
 * One warning as the line printed on stderr. The limit leaves room for what a leftover tells the
 * person to do, which comes last and must not be cut off.
 */
export function warningLine(text: string): string {
  return `warning: ${oneLine(text, 1200)}\n`;
}

const TRIGGER_TEXT: Record<TriggerOutcome, string> = {
  TP: "skill invoked, as it should be",
  TN: "skill not invoked, as it should be",
  FN: "skill NOT invoked, but it should have been",
  FP: "skill invoked, but it should not have been",
  forced: "skill forced on, so this does not measure discovery",
  invalid: "not scored",
};

type TrialDone = Extract<ProgressEvent, { type: "trial-done" }>;
type CompareDone = Extract<ProgressEvent, { type: "compare-done" }>;

function trialDetail(event: TrialDone): string {
  if (!event.valid) {
    return event.status === "completed"
      ? "not scored (the report says why)"
      : `not scored (${event.status.replaceAll("_", " ")})`;
  }
  if (event.outcome !== null) return TRIGGER_TEXT[event.outcome];
  if (event.passed === true) return "passed every check";
  if (event.passed === false) return "failed a check";
  return "recorded, not graded";
}

function comparisonDetail(event: CompareDone, arms: readonly Arm[]): string {
  if (event.preferred === null) return "no usable answer (the report says why)";
  if (event.preferred === "tie") return "a tie";
  return `${armLabel(event.preferred, arms).toLowerCase()} preferred`;
}

const counter = (finished: number, total: number) =>
  `[${String(finished).padStart(String(total).length)}/${total}]`;

/**
 * One line of progress for a benchmark that is running, or null for events that need none.
 * `finished` counts what is done of the event's kind (trials, or comparisons), not the position
 * in the plan, because work that runs side by side does not finish in plan order.
 */
export function formatProgress(
  event: ProgressEvent,
  finished: number,
  arms: readonly Arm[] = [],
): string | null {
  if (event.type === "plan") {
    const judge = event.graderModel;
    return [
      `Benchmark ${event.benchmarkId}: ${plural(event.total, "trial")} (${plural(event.cases, "case")} x ${plural(event.repeats, "repeat")} x ${plural(event.arms.length, "arm")})`,
      ...(event.activationMode === "forced"
        ? [
            "The skill is injected into every trial that is offered it, before the case prompt (--activation forced)",
          ]
        : []),
      ...(judge === null || event.graderSessions === 0
        ? []
        : [
            `Rubric criteria are graded by ${judge}, in up to ${plural(event.graderSessions, "more session")}`,
          ]),
      ...(judge === null || event.comparisonSessions === 0
        ? []
        : [
            `The two arms' outputs are compared blind by ${judge}, in up to ${plural(event.comparisonSessions, "more session")}`,
          ]),
      ...(judge === null || (event.tasteSessions ?? 0) === 0
        ? []
        : [
            `Final answers are taste-judged by ${judge}, in up to ${plural(event.tasteSessions ?? 0, "more session")}`,
          ]),
      `Results folder: ${event.runDir}`,
    ].join("\n");
  }
  if (event.type === "trial-start") return null;
  if (event.type === "compare-start") {
    return event.index === 1
      ? `Comparing ${plural(event.total, "pair")} of outputs blind, after the trials`
      : null;
  }
  if (event.type === "compare-done") {
    return `${counter(finished, event.total)} blind comparison, ${event.evalId}, trial ${event.trial}: ${comparisonDetail(event, arms)} (${seconds(event.wallTimeMs)})`;
  }
  return `${counter(finished, event.total)} ${event.evalId}, ${armLabel(event.arm, arms).toLowerCase()}, trial ${event.trial}: ${trialDetail(event)} (${seconds(event.wallTimeMs)})`;
}

export interface Counts {
  errors: number;
  warnings: number;
  notes: number;
}

export function tally(diagnostics: readonly Diagnostic[]): Counts {
  const count = (severity: Severity) => diagnostics.filter((d) => d.severity === severity).length;
  return { errors: count("error"), warnings: count("warning"), notes: count("info") };
}

export function countsText(counts: Counts): string {
  return `${plural(counts.errors, "error")}, ${plural(counts.warnings, "warning")}, ${plural(counts.notes, "note")}`;
}

const MARKER: Record<Severity, string> = { error: "[FAIL]", warning: "[warn]", info: "[info]" };
const RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
export const OK_MARKER = "[ok]  ";

/** The section header already names its own file, so only other files are repeated. */
export function locationText(d: Diagnostic, sectionFile: string | undefined): string {
  const column = d.column === undefined ? "" : `:${d.column}`;
  if (d.file !== undefined && d.file !== sectionFile) {
    return ` (${oneLine(d.file, 200)}${d.line === undefined ? "" : `:${d.line}${column}`})`;
  }
  if (d.line === undefined) return "";
  return ` (line ${d.line}${d.column === undefined ? "" : `, column ${d.column}`})`;
}

/** Everything here can come from the files being checked, so it is shown as one safe line. */
export function diagnosticLines(
  diagnostics: readonly Diagnostic[],
  sectionFile?: string,
): string[] {
  return diagnostics
    .toSorted((a, b) => RANK[a.severity] - RANK[b.severity])
    .flatMap((d) => {
      const where = locationText(d, sectionFile);
      const lines = [`  ${MARKER[d.severity]} [${d.code}] ${oneLine(d.message, 600)}${where}`];
      if (d.hint) lines.push(`         -> ${oneLine(d.hint, 600)}`);
      return lines;
    });
}
