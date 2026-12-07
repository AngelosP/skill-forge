import type {
  ArmSummary,
  BenchmarkSummary,
  ExecutionSummary,
  TriggerArmSummary,
} from "../evals/analytics.ts";
import { oneLine, plural, showControls } from "../utils/text.ts";
import { buildAxes } from "./axes.ts";
import { comparisonText } from "./comparison.ts";
import {
  armLabel,
  blindComparisonText,
  executionTableArms,
  failedCheckText,
  fraction,
  gradingSessionsText,
  kindLabel,
  percent,
  points,
  premium,
  seconds,
  shortHash,
  tasteCertaintyText,
  tasteCountsText,
  tasteJudgeText,
  tasteRows,
  tasteSessionsText,
  totalCostText,
  triggerObservationText,
  triggerRuleText,
  triggerSections,
  whole,
} from "./format.ts";
import type { ReportNotes } from "./markdown.ts";

export interface ConsoleOptions {
  notes: ReportNotes;
  /** Where the report files were written, so the reader can open them. */
  files?: { json: string; markdown: string; html: string };
}

/** Left-aligned columns, two spaces apart, with no trailing spaces. */
export function columns(rows: readonly (readonly string[])[], indent = "  "): string {
  const widths: number[] = [];
  for (const row of rows) {
    for (const [index, cell] of row.entries()) {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    }
  }
  return rows
    .map((row) =>
      `${indent}${row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ")}`.trimEnd(),
    )
    .join("\n");
}

function heading(text: string): string {
  return `\n${text}`;
}

function header(summary: BenchmarkSummary): string[] {
  const { baseline, settings, runtime } = summary;
  const progress =
    summary.status === "complete"
      ? `${summary.progress.recorded} of ${summary.progress.planned} trials recorded`
      : `INCOMPLETE: ${summary.progress.recorded} of ${summary.progress.planned} trials recorded`;
  const spent =
    summary.cost.premiumRequests === null
      ? "not reported by the runtime"
      : `${premium(summary.cost.premiumRequests)} premium requests (reported by ${summary.cost.trialsReporting} of ${summary.cost.trials} trials)`;
  return [
    `Skillforge ${kindLabel(summary.kind).toLowerCase()}: ${oneLine(summary.skill.name, 80)}`,
    columns([
      ["benchmark", oneLine(summary.benchmarkId, 120)],
      ...(baseline
        ? [
            [
              "baseline",
              `${oneLine(baseline.name, 80)}${baseline.storeSnapshotId === null ? "" : `, store snapshot ${oneLine(baseline.storeSnapshotId, 120)}`}, snapshot sha256 ${shortHash(baseline.snapshotSha256)}`,
            ],
          ]
        : []),
      ["model", oneLine(summary.model, 80)],
      [
        "runtime",
        `SDK ${oneLine(runtime.sdkVersion, 40)}, runtime ${oneLine(runtime.runtimeVersion ?? "unknown", 40)}`,
      ],
      [
        "settings",
        `${plural(settings.repeats, "repeat")}, concurrency ${settings.concurrency}, timeout ${seconds(settings.timeoutMs)}, seed ${settings.seed}${settings.activationMode === "forced" ? ", activation forced" : ""}`,
      ],
      ["trials", progress],
      [summary.cost.total === undefined ? "cost" : "trial cost", spent],
      ...(summary.modelGrading === null
        ? []
        : [
            [
              "grading",
              `${oneLine(summary.modelGrading.model, 80)}: ${gradingSessionsText(summary.modelGrading)}`,
            ],
          ]),
      ...(summary.blindComparison === null
        ? []
        : [
            [
              "blind comparison",
              `${oneLine(summary.blindComparison.model, 80)}: ${blindComparisonText(summary.blindComparison)}`,
            ],
          ]),
      ...(summary.taste?.sessions == null || summary.taste.judge.mode !== "ai"
        ? []
        : [
            [
              "taste judge",
              `${oneLine(summary.taste.judge.model, 80)}: ${tasteSessionsText(summary.taste.sessions)}`,
            ],
          ]),
      ...(totalCostText(summary) === null ? [] : [["total cost", totalCostText(summary) ?? ""]]),
    ]),
  ];
}

function tasteLines(summary: BenchmarkSummary): string[] {
  const taste = summary.taste;
  if (taste === null) return [];
  const certainty = tasteCertaintyText(taste);
  return [
    heading("Taste (pending and unverified outputs are neither passed nor failed)"),
    `  judge: ${oneLine(tasteJudgeText(taste), 120)}`,
    ...(certainty === null ? [] : [`  certainty: ${oneLine(certainty, 300)}`]),
    ...(taste.certainty?.reasons ?? []).map((reason) => `    - ${oneLine(reason, 300)}`),
    `  outputs: ${tasteCountsText(taste.totals)}${taste.reviewComplete ? "" : "; not every recorded output has a known verdict"}`,
    "",
    columns(
      tasteRows(taste, summary.settings.arms).map((row, index) =>
        index === 0
          ? row.map((cell) => cell.toUpperCase())
          : row.map((cell, column) => (column < 2 ? oneLine(cell, 40) : cell)),
      ),
    ),
  ];
}

function caveats(summary: BenchmarkSummary, notes: ReportNotes): string[] {
  const lines = [
    ...summary.caveats.map(
      (c) => `${c.severity === "warning" ? "!" : "-"} ${oneLine(c.message, 400)}`,
    ),
    ...notes.interrupted.map((f) => `! ${oneLine(f, 200)} started but never finished`),
    ...notes.warnings.map((w) => `- ${oneLine(w, 400)}`),
  ];
  return lines.length === 0 ? [] : [heading("Read this first"), ...lines.map((l) => `  ${l}`)];
}

function triggerLines(trigger: TriggerArmSummary, title: string, archival: boolean): string[] {
  const { metrics: m, confusion: c } = trigger;
  return [
    heading(title),
    `  precision ${percent(m.precision)}   recall ${percent(m.recall)}   specificity ${percent(m.specificity)}   F1 ${percent(m.f1)}`,
    `  TP ${c.TP}  FN ${c.FN}  FP ${c.FP}  TN ${c.TN}   (forced ${trigger.forced} and invalid ${trigger.invalid} are not in the matrix)`,
    ...(archival ? [] : [`  ${triggerRuleText(trigger)}`]),
    "",
    columns([
      ["CASE", "SHOULD", "INVOKED", "NOT", "FORCED", "INVALID", "PATTERN"],
      ...trigger.cases.map((c) => [
        oneLine(c.caseId, 40),
        c.expected ? "yes" : "no",
        String(c.invoked),
        String(c.notInvoked),
        String(c.forced),
        String(c.invalid),
        c.consistency.replace("_", " "),
      ]),
    ]),
  ];
}

function armCells(arm: ArmSummary | null): string[] {
  if (arm === null) return ["-", "-", "-", "-", "-", "-", "-"];
  return [
    String(arm.scored),
    String(arm.invalid),
    fraction(arm.passed, arm.scored),
    percent(arm.meanScore),
    seconds(arm.wallTimeMs.mean),
    whole(arm.tokens.meanTotal),
    premium(arm.premiumRequests.total),
  ];
}

/** The candidate's failed checks, per case: what a pass rate alone does not say. */
function failedCheckLines(execution: ExecutionSummary, previous: boolean): string[] {
  const lines = execution.cases.flatMap((c) => {
    const failed = c.arms.with_skill?.failedChecks ?? [];
    if (failed.length === 0) return [];
    const checks = failed.map(failedCheckText).join(", ");
    return [`    ${oneLine(c.caseId, 40)}: ${oneLine(checks, 300)}`];
  });
  return lines.length === 0
    ? []
    : [
        "",
        `  checks that failed with ${previous ? "the new version" : "the skill"} (trials failed/trials scored)`,
        ...lines,
      ];
}

function executionLines(summary: BenchmarkSummary): string[] {
  const execution = summary.execution;
  if (execution === null) return [];
  const { arms } = summary.settings;
  const tableArms = executionTableArms(arms);
  const armHeaders = tableArms.map((arm) => armLabel(arm, arms).toUpperCase());
  const cells = tableArms.map((arm) => armCells(execution.arms[arm] ?? null));
  const labels = [
    "scored",
    "invalid",
    "passed every check",
    "mean share of checks passed",
    "mean wall time",
    "mean tokens",
    "premium requests",
  ];
  const lines = [
    heading("Evaluation results"),
    columns([
      ["", ...armHeaders],
      ...labels.map((label, index) => [label, ...cells.map((c) => c[index] ?? "-")]),
    ]),
  ];
  const cmp = execution.comparison;
  if (cmp !== null) {
    const { subtraction, tally } = comparisonText(cmp);
    const { paired } = cmp;
    const pairTally =
      cmp.referenceArm === "previous_skill"
        ? tally
        : `only the skill passed ${paired.withSkillOnlyPassed}, only the baseline ${paired.withoutSkillOnlyPassed}, both ${paired.bothPassed}, neither ${paired.bothFailed}`;
    lines.push(
      "",
      `  pass rate difference (${subtraction}): ${points(cmp.passRateDelta)}`,
      `  paired comparisons: ${paired.pairs}; ${pairTally}`,
    );
  }
  lines.push(
    "",
    columns([
      ["CASE", ...armHeaders, "DIFFERENCE"],
      ...execution.cases.map((c) => [
        oneLine(c.caseId, 40),
        ...tableArms.map((arm) => {
          const stats = c.arms[arm];
          return stats ? fraction(stats.passed, stats.scored) : "-";
        }),
        points(c.passRateDelta),
      ]),
    ]),
    ...failedCheckLines(execution, arms.includes("previous_skill")),
  );
  return lines;
}

function blindComparisonLines(summary: BenchmarkSummary): string[] {
  const blind = summary.blindComparison;
  if (blind === null || blind.rows.length === 0) return [];
  const baseline = armLabel(blind.baselineArm);
  return [
    heading("Blind comparison (an estimate; it does not change pass or fail)"),
    `  ${oneLine(blind.model, 80)} preferred: with skill ${blind.withSkillPreferred}, ${baseline.toLowerCase()} ${blind.baselinePreferred}, tie ${blind.ties}; no usable answer ${blind.failed}`,
    "",
    columns([
      ["CASE", "WITH SKILL", baseline.toUpperCase(), "TIE", "NO ANSWER"],
      ...blind.cases.map((c) => [
        oneLine(c.evalId, 40),
        String(c.withSkillPreferred),
        String(c.baselinePreferred),
        String(c.ties),
        String(c.failed),
      ]),
    ]),
  ];
}

function invalidLines(summary: BenchmarkSummary): string[] {
  const { arms } = summary.settings;
  const previous = arms.includes("previous_skill");
  const invalid = summary.trials.filter((row) => !row.valid);
  if (invalid.length === 0) return [];
  return [
    heading("Invalid trials (not scored, and not counted as failures of the skill)"),
    ...invalid.map(
      (row) =>
        `  ${oneLine(row.evalId, 40)} ${previous ? armLabel(row.arm, arms) : row.arm} #${row.trial} [${row.status}]: ${oneLine(row.invalidReasons.join("; ") || "no reason recorded", 300)}`,
    ),
  ];
}

/** The summary printed at the end of a run: counts, never a single quality score. */
export function renderConsole(summary: BenchmarkSummary, options: ConsoleOptions): string {
  const questions = buildAxes(summary).flatMap((axis) => [
    `  ${oneLine(axis.question)}`,
    `    ${oneLine(axis.answer, 600)}`,
  ]);
  const lines = [
    ...header(summary),
    ...caveats(summary, options.notes),
    ...triggerSections(summary.trigger).flatMap(({ stats, title }) =>
      triggerLines(stats, title, summary.schemaVersion === 1),
    ),
    ...triggerSections(summary.trigger).flatMap(({ stats, title }) => {
      const observation = triggerObservationText(stats);
      return observation
        ? [heading(title.replace("Trigger results", "Activation observations")), `  ${observation}`]
        : [];
    }),
    ...executionLines(summary),
    ...tasteLines(summary),
    ...blindComparisonLines(summary),
    ...invalidLines(summary),
    heading("Six separate questions (not combined into one score)"),
    ...questions,
    heading(oneLine(summary.statisticsNote, 600)),
  ];
  if (options.files) {
    lines.push(
      heading("Report"),
      columns([
        ["open in a browser", showControls(options.files.html)],
        ["markdown", showControls(options.files.markdown)],
        ["data", showControls(options.files.json)],
      ]),
    );
  }
  return `${lines.join("\n")}\n`;
}
