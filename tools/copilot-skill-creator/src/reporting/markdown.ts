import type {
  ArmSummary,
  BenchmarkSummary,
  BlindComparisonSummary,
  ExecutionSummary,
  TrialRow,
} from "../evals/analytics.ts";
import type { TasteSummary } from "../evals/taste-summary.ts";
import type { Arm } from "../schemas/run.ts";
import { oneLine, plural } from "../utils/text.ts";
import { buildAxes } from "./axes.ts";
import { comparisonText } from "./comparison.ts";
import {
  armLabel,
  BLIND_COMPARISON_METHOD,
  blindComparisonText,
  decimal,
  executionTableArms,
  failedCheckText,
  fraction,
  gradingSessionsText,
  kindLabel,
  percent,
  points,
  preferredText,
  premium,
  seconds,
  shortHash,
  signedDecimal,
  signedSeconds,
  signedWhole,
  type TriggerSection,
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

/** What reading the benchmark folder turned up that the summary itself cannot carry. */
export interface ReportNotes {
  /** Trial folders with no `run.json`: the trial started and never finished. */
  interrupted: readonly string[];
  /** Things worth knowing that did not stop the report. */
  warnings: readonly string[];
}

/** Untrusted text as safe Markdown: one line, controls visible, every markup character escaped. */
export function esc(text: string, max = 200): string {
  return oneLine(text, max).replace(/[\\`*_[\]<>&|~]/g, (char) => `\\${char}`);
}

/** An identifier as a code span. A backtick would end the span, so it becomes an apostrophe. */
export function codeSpan(text: string, max = 200): string {
  return `\`${oneLine(text, max).replaceAll("`", "'")}\``;
}

/**
 * A code span in a table cell, where a pipe would end the cell and so needs a backslash. A code
 * span cannot escape a backslash that sits just before that pipe, and parsers then disagree about
 * where the cell ends, so text holding both is written as escaped text instead.
 */
export function code(text: string, max = 200): string {
  const span = codeSpan(text, max);
  return span.includes("\\|") ? esc(text, max) : span.replaceAll("|", "\\|");
}

export function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

function setup(summary: BenchmarkSummary): string {
  const { baseline, settings, runtime } = summary;
  const status =
    summary.status === "complete"
      ? `complete: ${plural(summary.progress.recorded, "trial")} recorded`
      : `**INCOMPLETE**: ${summary.progress.recorded} of ${summary.progress.planned} planned trials recorded, ${summary.progress.missing} missing`;
  const selection = [
    settings.selection.caseIds.length > 0 ? `cases ${settings.selection.caseIds.join(", ")}` : "",
    settings.selection.tags.length > 0 ? `tags ${settings.selection.tags.join(", ")}` : "",
  ].filter((part) => part !== "");
  const spent =
    summary.cost.premiumRequests === null
      ? "not reported by the runtime"
      : `${premium(summary.cost.premiumRequests)} (reported by ${summary.cost.trialsReporting} of ${summary.cost.trials} trials)`;
  const rows = [
    ["Kind", kindLabel(summary.kind)],
    ["Status", status],
    [
      baseline ? "New version" : "Skill",
      `${code(summary.skill.name)}, SKILL.md sha256 ${code(shortHash(summary.skill.skillMdSha256))}`,
    ],
    ...(baseline
      ? [
          [
            "Previous version",
            `${code(baseline.name)}${baseline.storeSnapshotId === null ? "" : `, store snapshot ${code(baseline.storeSnapshotId)}`}, snapshot sha256 ${code(shortHash(baseline.snapshotSha256))}`,
          ],
        ]
      : []),
    ["Suite", `${code(summary.suite.id)}, sha256 ${code(shortHash(summary.suite.sha256))}`],
    ["Model", code(summary.model)],
    [
      "Runtime",
      `SDK ${esc(runtime.sdkVersion)}, runtime ${esc(runtime.runtimeVersion ?? "unknown")}, protocol ${esc(String(runtime.protocolVersion ?? "unknown"))}`,
    ],
    [
      "Settings",
      `${plural(settings.repeats, "repeat")}, seed ${settings.seed}, concurrency ${settings.concurrency}, timeout ${seconds(settings.timeoutMs)}, arms ${esc(settings.arms.join(", "))}${settings.activationMode === "forced" ? ", activation forced" : ""}, selection ${selection.length > 0 ? esc(selection.join("; ")) : "all cases"}`,
    ],
    ["Premium requests", summary.cost.total === undefined ? spent : `trials: ${spent}`],
    ...(summary.modelGrading === null
      ? []
      : ([
          [
            "Model grading",
            `${code(summary.modelGrading.model)}: ${esc(gradingSessionsText(summary.modelGrading), 400)}`,
          ],
        ] as [string, string][])),
    ...(summary.blindComparison === null
      ? []
      : ([
          [
            "Blind comparison",
            `${code(summary.blindComparison.model)}: ${esc(blindComparisonText(summary.blindComparison), 400)}`,
          ],
        ] as [string, string][])),
    ...(summary.taste === null
      ? []
      : ([
          [
            "Taste judge",
            summary.taste.judge.mode === "ai" && summary.taste.sessions !== null
              ? `${code(summary.taste.judge.model)}: ${esc(tasteSessionsText(summary.taste.sessions), 400)}`
              : esc(tasteJudgeText(summary.taste)),
          ],
        ] as [string, string][])),
    ...(totalCostText(summary) === null
      ? []
      : ([["Total premium requests", esc(totalCostText(summary) ?? "")]] as [string, string][])),
    ["Started", esc(summary.startedAt)],
    ["Report generated", esc(summary.generatedAt)],
    ["Tool", `${esc(summary.tool.name)} ${esc(summary.tool.version)}`],
  ];
  return table(["", ""], rows);
}

function readThisFirst(summary: BenchmarkSummary, notes: ReportNotes): string {
  const items = [
    ...summary.caveats.map(
      (c) => `- **${c.severity === "warning" ? "Warning" : "Note"}:** ${esc(c.message, 500)}`,
    ),
    ...notes.interrupted.map(
      (folder) =>
        `- **Warning:** the trial in ${codeSpan(folder)} started but never finished, so it is not counted.`,
    ),
    ...notes.warnings.map((w) => `- **Note:** ${esc(w, 500)}`),
  ];
  return [
    "## Read this first",
    items.length > 0 ? items.join("\n") : "No caveats were raised.",
  ].join("\n\n");
}

function questions(summary: BenchmarkSummary): string {
  const rows = buildAxes(summary).map((axis) => [
    esc(axis.question),
    esc(axis.answer, 600),
    esc(axis.evidence, 400),
  ]);
  return [
    "## Six separate questions",
    "These are answered one by one and are deliberately not combined into a single quality score.",
    table(["Question", "Answer", "Basis and limits"], rows),
  ].join("\n\n");
}

const CONSISTENCY: Record<string, string> = {
  always: "always invoked",
  never: "never invoked",
  mixed: "mixed",
  no_data: "no graded trials",
};

function triggerSection(
  { stats: trigger, title, f1Basis }: TriggerSection,
  archival: boolean,
): string {
  const { confusion: c, metrics: m } = trigger;
  const observations = triggerObservationText(trigger);
  const metrics = table(
    ["Metric", "Value", "Basis"],
    [
      ["Precision", percent(m.precision), `TP / (TP + FP) = ${c.TP} / ${c.TP + c.FP}`],
      ["Recall", percent(m.recall), `TP / (TP + FN) = ${c.TP} / ${c.TP + c.FN}`],
      ["Specificity", percent(m.specificity), `TN / (TN + FP) = ${c.TN} / ${c.TN + c.FP}`],
      ["F1", percent(m.f1), f1Basis],
    ],
  );
  const matrix = table(
    ["", "Skill invoked", "Skill not invoked"],
    [
      ["Should invoke", `TP ${c.TP}`, `FN ${c.FN}`],
      ["Should not invoke", `FP ${c.FP}`, `TN ${c.TN}`],
    ],
  );
  const cases = table(
    [
      "Case",
      "Should invoke",
      "Invoked",
      "Not invoked",
      "Forced",
      "Invalid",
      "As expected",
      "Pattern",
      "Prompt",
    ],
    trigger.cases.map((c) => [
      code(c.caseId),
      c.expected ? "yes" : "no",
      String(c.invoked),
      String(c.notInvoked),
      String(c.forced),
      String(c.invalid),
      `${c.matchedExpectation}/${c.graded}`,
      CONSISTENCY[c.consistency] ?? c.consistency,
      esc(c.prompt, 120),
    ]),
  );
  return [
    `## ${title}`,
    `${trigger.graded} of ${plural(trigger.trials, "trial")} were graded. Forced trials (${trigger.forced}) and invalid trials (${trigger.invalid}) are reported but never enter the matrix. A metric shows n/a where its denominator is zero.`,
    ...(archival ? [] : [triggerRuleText(trigger)]),
    ...(observations ? [observations] : []),
    metrics,
    matrix,
    "### By case",
    cases,
  ].join("\n\n");
}

function armColumn(arm: ArmSummary | null): string[] {
  if (arm === null) return Array.from({ length: 9 }, () => "\u2013");
  const v = arm.verdicts;
  return [
    String(arm.trials),
    String(arm.scored),
    String(arm.invalid),
    fraction(arm.passed, arm.scored),
    decimal(arm.meanScore),
    seconds(arm.wallTimeMs.mean),
    whole(arm.tokens.meanTotal),
    premium(arm.premiumRequests.total),
    `invoked ${v.invoked}, not invoked ${v.not_invoked}, forced ${v.forced}, unknown ${v.unknown}`,
  ];
}

const ARM_ROWS = [
  "Trials",
  "Scored (valid)",
  "Invalid, not scored",
  "Passed every check",
  "Mean score (share of checks passed)",
  "Mean wall time (scored trials)",
  "Mean tokens (trials reporting)",
  "Premium requests (all trials)",
  "Skill activation (all trials)",
];

function executionSection(execution: ExecutionSummary, arms: readonly Arm[]): string {
  const previous = arms.includes("previous_skill");
  const tableArms = executionTableArms(arms);
  const armHeaders = tableArms.map((arm) => armLabel(arm, arms));
  const columns = tableArms.map((arm) => armColumn(execution.arms[arm] ?? null));
  const armTable = table(
    ["", ...armHeaders],
    ARM_ROWS.map((label, index) => [label, ...columns.map((column) => column[index] ?? "\u2013")]),
  );
  const parts = ["## Evaluation results", armTable];

  const cmp = execution.comparison;
  if (cmp !== null) {
    const { heading, subtraction, tally } = comparisonText(cmp);
    parts.push(
      `### ${heading}`,
      table(
        ["", `Difference (${subtraction})`],
        [
          ["Pass rate", points(cmp.passRateDelta)],
          ["Mean score", signedDecimal(cmp.meanScoreDelta)],
          ["Mean wall time", signedSeconds(cmp.wallTimeMeanDeltaMs)],
          ["Mean tokens", signedWhole(cmp.meanTotalTokensDelta)],
          [
            "Paired (case, trial) comparisons",
            `${cmp.paired.pairs} pairs: ${tally}; ${cmp.paired.unpaired} could not be paired`,
          ],
        ],
      ),
    );
  }

  const withSkill = execution.arms.with_skill;
  if (withSkill !== null) {
    const q = withSkill.activationQuality;
    parts.push(
      `With ${previous ? "the new version" : "the skill"}, by how it was activated: invoked, ${q.invoked.passed} passed and ${q.invoked.failed} failed; not invoked, ${q.not_invoked.passed} passed and ${q.not_invoked.failed} failed; forced, ${q.forced.passed} passed and ${q.forced.failed} failed.`,
    );
  }

  parts.push(
    "### By case",
    table(
      [
        "Case",
        ...armHeaders,
        "Difference",
        `Checks that failed (${previous ? "new version" : "with skill"})`,
        "Prompt",
      ],
      execution.cases.map((c) => {
        const failed = c.arms.with_skill?.failedChecks ?? [];
        return [
          code(c.caseId),
          ...tableArms.map((arm) => {
            const stats = c.arms[arm];
            return stats ? fraction(stats.passed, stats.scored) : "\u2013";
          }),
          points(c.passRateDelta),
          failed.length > 0 ? esc(failed.map(failedCheckText).join(", "), 300) : "none",
          esc(c.prompt, 120),
        ];
      }),
    ),
  );
  return parts.join("\n\n");
}

function blindComparisonSection(blind: BlindComparisonSummary): string {
  return [
    "## Blind comparison",
    `The comparator, ${codeSpan(blind.model)}, ${BLIND_COMPARISON_METHOD} ${esc(blindComparisonText(blind), 400)}.`,
    "### Preferences by case",
    table(
      ["Case", "With skill", armLabel(blind.baselineArm), "Tie", "No usable answer"],
      blind.cases.map((c) => [
        code(c.evalId),
        String(c.withSkillPreferred),
        String(c.baselinePreferred),
        String(c.ties),
        String(c.failed),
      ]),
    ),
    "### Every pair compared",
    table(
      ["Case", "Trial", "Shown as A", "Preferred", "Reasoning or error", "Session record"],
      blind.rows.map((row) => [
        code(row.evalId),
        String(row.trial),
        armLabel(row.shownFirst),
        preferredText(row.preferred),
        esc(row.reasoning ?? row.error ?? "", 400),
        row.record === null ? "\u2013" : code(row.record),
      ]),
    ),
  ].join("\n\n");
}

function tasteSection(summary: BenchmarkSummary, taste: TasteSummary): string {
  const certainty = tasteCertaintyText(taste);
  const reasons = taste.certainty?.reasons ?? [];
  const [header = [], ...rows] = tasteRows(taste, summary.settings.arms);
  return [
    "## Taste",
    `Judged by ${esc(tasteJudgeText(taste))}. Approved and rejected outputs count toward pass or fail; pending and unverified outputs are neither passed nor failed, and their trials are not scored. Missing outputs were planned but never recorded.`,
    ...(certainty === null ? [] : [`Certainty: ${esc(certainty, 400)}`]),
    ...(reasons.length === 0 ? [] : [reasons.map((reason) => `- ${esc(reason, 400)}`).join("\n")]),
    `All outputs: ${esc(tasteCountsText(taste.totals))}.${taste.reviewComplete ? "" : " Not every recorded output has a known verdict yet."}`,
    table(
      header,
      rows.map(([evalId = "", checkId = "", ...cells]) => [code(evalId), code(checkId), ...cells]),
    ),
  ].join("\n\n");
}

function resultOf(row: TrialRow): string {
  if (!row.valid) return "invalid, not scored";
  if (row.outcome !== null) return row.outcome;
  if (row.passed === null) return "not scored";
  return row.passed ? "passed every check" : `failed ${esc(row.failedChecks.join(", "), 120)}`;
}

function trialsSection(rows: readonly TrialRow[], arms: readonly Arm[]): string {
  const invalid = rows.filter((row) => !row.valid);
  const parts = ["## Trials"];
  if (invalid.length > 0) {
    parts.push(
      "### Invalid trials",
      "These could not be scored, so they are not counted as failures of the skill.",
      table(
        ["Case", "Arm", "Trial", "Run status", "Why"],
        invalid.map((row) => [
          code(row.evalId),
          armLabel(row.arm, arms),
          String(row.trial),
          esc(row.status),
          esc(row.invalidReasons.join("; ") || "no reason recorded", 400),
        ]),
      ),
    );
  }
  parts.push(
    "### Every trial",
    table(
      ["Case", "Arm", "Trial", "Run status", "Skill activation", "Result", "Wall time", "Tokens"],
      rows.map((row) => [
        code(row.evalId),
        armLabel(row.arm, arms),
        String(row.trial),
        esc(row.status),
        row.verdict.replace("_", " "),
        resultOf(row),
        seconds(row.wallTimeMs),
        whole(row.totalTokens),
      ]),
    ),
  );
  return parts.join("\n\n");
}

/** The report as Markdown, for a terminal pager, an editor or a pull request. */
export function renderMarkdown(summary: BenchmarkSummary, notes: ReportNotes): string {
  const blind = summary.blindComparison;
  const blocks = [
    `# Skillforge benchmark ${codeSpan(summary.benchmarkId)}`,
    setup(summary),
    readThisFirst(summary, notes),
    questions(summary),
    ...triggerSections(summary.trigger).map((section) =>
      triggerSection(section, summary.schemaVersion === 1),
    ),
    ...(summary.execution ? [executionSection(summary.execution, summary.settings.arms)] : []),
    ...(summary.taste === null ? [] : [tasteSection(summary, summary.taste)]),
    ...(blind !== null && blind.rows.length > 0 ? [blindComparisonSection(blind)] : []),
    trialsSection(summary.trials, summary.settings.arms),
    [
      "## About these numbers",
      esc(summary.statisticsNote, 600),
      `This report is derived from the run artifacts in the same folder (\`manifest.json\`, and each trial's \`run.json\` and \`grading.json\`${blind === null ? "" : ", and each pair's `comparison.json`"}). \`skillforge report <run-folder>\` regenerates it.`,
    ].join("\n\n"),
  ];
  return `${blocks.join("\n\n")}\n`;
}
