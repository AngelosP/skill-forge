import type {
  ArmComparison,
  ArmSummary,
  BenchmarkSummary,
  ExecutionSummary,
  TrialResult,
  TrialRow,
} from "../evals/analytics.ts";
import type { TranscriptText } from "../evals/artifacts.ts";
import { CASES_DIR, OUTPUTS_DIR, recordedArmFolder, trialLabel } from "../evals/artifacts.ts";
import { rejectTasteAssertion } from "../evals/assertions.ts";
import type { Arm, RunRecord, TriggerOutcome } from "../schemas/run.ts";
import type { SuiteCase } from "../schemas/suite.ts";
import { plural } from "../utils/text.ts";
import { buildAxes } from "./axes.ts";
import { comparisonText } from "./comparison.ts";
import {
  armLabel,
  decimal,
  executionTableArms,
  failedCheckText,
  fraction,
  percent,
  points,
  premium,
  seconds,
  shortHash,
  signedDecimal,
  signedSeconds,
  signedWhole,
  type TriggerSection,
  triggerObservationText,
  triggerRuleText,
  whole,
} from "./format.ts";
import { MAX_PREVIEW_BYTES, type OutputPreview } from "./review-data.ts";
import { type Fragment, html, joinHtml, type SafeHtml } from "./safe-html.ts";

export const C = (text: string): SafeHtml => html`<code>${text}</code>`;

export function tableOf(
  header: readonly string[],
  rows: readonly (readonly Fragment[])[],
): SafeHtml {
  return html`<table><thead><tr>${header.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${rows.map(
    (cells) => html`<tr>${cells.map((cell) => html`<td>${cell}</td>`)}</tr>`,
  )}</tbody></table>`;
}

export function pill(label: string, tone: "good" | "bad" | "warn" | "plain" = "plain"): SafeHtml {
  return html`<span class="${tone === "plain" ? "pill" : `pill ${tone}`}">${label}</span>`;
}

const OUTCOME_TEXT: Record<TriggerOutcome, string> = {
  TP: "TP: the skill was expected and was invoked",
  FN: "FN: the skill was expected but was not invoked",
  FP: "FP: the skill was not expected but was invoked",
  TN: "TN: the skill was not expected and was not invoked",
  forced: "forced: the skill was injected, so this is not a trigger measurement",
  invalid: "invalid: the trial could not be scored",
};

export function questionsSection(summary: BenchmarkSummary): SafeHtml {
  return html`
<h2 id="questions">Six separate questions</h2>
<p class="muted">Each is answered on its own and they are deliberately not combined into one quality score.</p>
${tableOf(
  ["Question", "Answer", "Basis and limits"],
  buildAxes(summary).map((axis) => [
    html`<strong>${axis.question}</strong>`,
    axis.answer,
    html`<span class="muted">${axis.evidence}</span>`,
  ]),
)}`;
}

export function triggerResults(
  { stats: trigger, title, f1Basis }: TriggerSection,
  enhanced: boolean,
): SafeHtml {
  const { confusion: c, metrics: m } = trigger;
  const observations = triggerObservationText(trigger);
  return html`
<h3>${title}</h3>
<p>${trigger.graded} of ${plural(trigger.trials, "trial")} were graded. Forced trials (${trigger.forced}) and invalid trials (${trigger.invalid}) are reported but never enter the matrix. A metric shows n/a where its denominator is zero.</p>${
    enhanced
      ? html`
<p>${triggerRuleText(trigger)}</p>${observations ? html`<p>${observations}</p>` : null}`
      : null
  }
${tableOf(
  ["Metric", "Value", "Basis"],
  [
    ["Precision", percent(m.precision), `TP / (TP + FP) = ${c.TP} / ${c.TP + c.FP}`],
    ["Recall", percent(m.recall), `TP / (TP + FN) = ${c.TP} / ${c.TP + c.FN}`],
    ["Specificity", percent(m.specificity), `TN / (TN + FP) = ${c.TN} / ${c.TN + c.FP}`],
    ["F1", percent(m.f1), f1Basis],
  ],
)}
${tableOf(
  ["", "Skill invoked", "Skill not invoked"],
  [
    ["Should invoke", `TP ${c.TP}`, `FN ${c.FN}`],
    ["Should not invoke", `FP ${c.FP}`, `TN ${c.TN}`],
  ],
)}
${tableOf(
  [
    "Case",
    "Should invoke",
    "Invoked",
    "Not invoked",
    "Forced",
    "Invalid",
    "As expected",
    "Pattern",
  ],
  trigger.cases.map((row) => [
    C(row.caseId),
    row.expected ? "yes" : "no",
    String(row.invoked),
    String(row.notInvoked),
    String(row.forced),
    String(row.invalid),
    `${row.matchedExpectation}/${row.graded}`,
    row.consistency.replace("_", " "),
  ]),
)}`;
}

function armValues(arm: ArmSummary | null): string[] {
  if (arm === null) return Array.from({ length: 8 }, () => "\u2013");
  const v = arm.verdicts;
  return [
    String(arm.trials),
    String(arm.scored),
    String(arm.invalid),
    fraction(arm.passed, arm.scored),
    decimal(arm.meanScore),
    seconds(arm.wallTimeMs.mean),
    whole(arm.tokens.meanTotal),
    `invoked ${v.invoked}, not invoked ${v.not_invoked}, forced ${v.forced}, unknown ${v.unknown}`,
  ];
}

const ARM_LABELS = [
  "Trials",
  "Scored (valid)",
  "Invalid, not scored",
  "Passed every check",
  "Mean score (share of checks passed)",
  "Mean wall time (scored trials)",
  "Mean tokens (trials reporting)",
  "Skill activation (all trials)",
];

export function executionResults(execution: ExecutionSummary, arms: readonly Arm[]): SafeHtml {
  const tableArms = executionTableArms(arms);
  const armHeaders = tableArms.map((arm) => armLabel(arm, arms));
  const columns = tableArms.map((arm) => armValues(execution.arms[arm] ?? null));
  const cmp = execution.comparison;
  const previous = arms.includes("previous_skill");
  const comparison = cmp === null ? null : comparisonResults(cmp);
  return html`
<h3>Evaluation results</h3>
${tableOf(
  ["", ...armHeaders],
  ARM_LABELS.map((label, index) => [label, ...columns.map((column) => column[index] ?? "\u2013")]),
)}
${comparison}
${tableOf(
  [
    "Case",
    ...armHeaders,
    "Difference",
    `Checks that failed (${previous ? "new version" : "with skill"})`,
  ],
  execution.cases.map((c) => {
    const failed = c.arms.with_skill?.failedChecks ?? [];
    return [
      C(c.caseId),
      ...tableArms.map((arm) => {
        const stats = c.arms[arm];
        return stats ? fraction(stats.passed, stats.scored) : "\u2013";
      }),
      points(c.passRateDelta),
      failed.length > 0 ? failed.map(failedCheckText).join(", ") : "none",
    ];
  }),
)}`;
}

function comparisonResults(cmp: ArmComparison): SafeHtml {
  const { heading, subtraction, tally } = comparisonText(cmp);
  return html`<h3>${heading}</h3>${tableOf(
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
  )}`;
}

export function invalidTrials(rows: readonly TrialRow[], arms: readonly Arm[]): SafeHtml | null {
  const invalid = rows.filter((row) => !row.valid);
  if (invalid.length === 0) return null;
  return html`
<h3>Invalid trials</h3>
<p>These could not be scored, so they are not counted as failures of the skill.</p>
${tableOf(
  ["Case", "Arm", "Trial", "Run status", "Why"],
  invalid.map((row) => [
    C(row.evalId),
    armLabel(row.arm, arms),
    String(row.trial),
    row.status,
    row.invalidReasons.join("; ") || "no reason recorded",
  ]),
)}`;
}

export function expectation(testCase: SuiteCase): SafeHtml {
  if (testCase.kind === "trigger") {
    return html`<p><strong>Expected:</strong> the skill ${testCase.shouldInvoke ? "should" : "should not"} be invoked.</p>`;
  }
  const items: SafeHtml[] = [
    ...testCase.expectedArtifacts.map((path) => html`<li>produces ${C(path)}</li>`),
    ...testCase.assertions.map((a) => {
      rejectTasteAssertion(a);
      const note = a.description ? html` <span class="muted">${a.description}</span>` : null;
      return a.type === "rubric"
        ? html`<li>${C(a.id)} (rubric, model-graded): ${a.criterion}${note}</li>`
        : html`<li>${C(a.id)} (${a.type}) on ${C(a.path)}${note}</li>`;
    }),
  ];
  return html`<p><strong>Expected:</strong> the run produces the files below, and every check passes.</p><ul>${items}</ul>`;
}

/**
 * The saved copy of an output as a link relative to review.html, which sits in the benchmark
 * folder. Null when a part of the path could not be a plain folder or file name.
 */
function outputHref(run: RunRecord, outputPath: string): string | null {
  const segments = [
    CASES_DIR,
    run.evalId,
    recordedArmFolder(run),
    trialLabel(run.trial),
    OUTPUTS_DIR,
    ...outputPath.split("/"),
  ];
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === ".." || /[\\/]/.test(segment),
    )
  ) {
    return null;
  }
  return segments.map(encodeURIComponent).join("/");
}

function previewBlock(file: string, preview: OutputPreview, budget: { left: number }): SafeHtml {
  if (preview.kind === "none") {
    return html`<p class="muted">No preview of ${C(file)}: ${preview.reason}.</p>`;
  }
  const body =
    preview.kind === "image"
      ? html`<img src="data:${preview.mime};base64,${preview.base64}" alt="${file}">`
      : html`<pre>${preview.text}</pre>`;
  if (body.value.length > budget.left) {
    return html`<p class="muted">The preview of ${C(file)} is not embedded because this report reached its size limit; open the saved copy.</p>`;
  }
  budget.left -= body.value.length;
  const notes =
    preview.kind === "text"
      ? [
          preview.truncated ? `Only the first ${MAX_PREVIEW_BYTES / 1024} KiB is shown.` : "",
          preview.validJson === true ? "The file is valid JSON." : "",
          preview.validJson === false ? "The file is not valid JSON." : "",
        ].filter((note) => note !== "")
      : [];
  return html`<details><summary>Preview of ${C(file)}${preview.kind === "text" ? ` (${preview.format})` : null}</summary>${body}${
    notes.length > 0 ? html`<p class="muted">${notes.join(" ")}</p>` : null
  }</details>`;
}

function resultFacts(row: TrialRow, result: TrialResult): [string, Fragment][] {
  const { grading } = result;
  if (!row.valid) return [["Result", "not scored: the trial is invalid"]];
  if (grading.kind === "trigger") {
    return [["Result", grading.outcome === null ? "not graded" : OUTCOME_TEXT[grading.outcome]]];
  }
  if (!grading.graded)
    return [["Result", `not graded: ${grading.skippedReason ?? "no reason recorded"}`]];
  return [["Result", `${grading.passedCount} of ${plural(grading.totalCount, "check")} passed`]];
}

/** The session that judged the rubric criteria, shown even when its verdict could not be used. */
function graderFacts({ grading }: TrialResult): [string, Fragment][] {
  if (grading.kind !== "execution" || grading.modelGrader === undefined) return [];
  const grader = grading.modelGrader;
  return [
    [
      "Rubric graded by",
      html`${C(grader.model)} in a separate session (${grader.status}, ${grader.usable ? "verdict used" : "no usable verdict"}, ${seconds(grader.wallTimeMs)}, ${
        grader.premiumRequests === null
          ? "premium requests not reported"
          : `${premium(grader.premiumRequests)} premium requests`
      }); record ${grader.record === null ? "none" : C(grader.record)}`,
    ],
  ];
}

function verdictPill(row: TrialRow): SafeHtml {
  if (!row.valid) return pill("invalid", "warn");
  if (row.outcome !== null) {
    return pill(
      row.outcome,
      row.outcome === "TP" || row.outcome === "TN"
        ? "good"
        : row.outcome === "forced"
          ? "warn"
          : "bad",
    );
  }
  if (row.passed === null) return pill("not scored", "warn");
  return row.passed
    ? pill("\u2713 passed every check", "good")
    : pill("\u2717 failed a check", "bad");
}

export function trialCard(
  row: TrialRow,
  result: TrialResult,
  transcript: Fragment,
  arms: readonly Arm[],
  review?: { previews: ReadonlyMap<string, OutputPreview> | undefined; budget: { left: number } },
): SafeHtml {
  const { run, grading } = result;
  const skillFiles: [string, Fragment][] =
    row.arm !== "without_skill"
      ? [
          [
            "Skill files read",
            row.skillFilesRead.length === 0 ? "none" : joinHtml(row.skillFilesRead.map(C), ", "),
          ],
        ]
      : [];
  const facts: [string, Fragment][] = [
    ["Run status", row.status],
    [
      "Valid for scoring",
      row.valid ? "yes" : html`no: ${row.invalidReasons.join("; ") || "no reason recorded"}`,
    ],
    ["Skill activation", `${row.verdict.replace("_", " ")}: ${row.activationReason}`],
    ...(row.firstToolVerdict && row.anyTimeVerdict
      ? ([
          ["First-tool invocation", row.firstToolVerdict],
          ["Any-time invocation", row.anyTimeVerdict],
        ] as [string, Fragment][])
      : []),
    ...skillFiles,
    ...resultFacts(row, result),
    ...graderFacts(result),
    [
      "Time, tokens, premium",
      [
        seconds(run.wallTimeMs),
        row.totalTokens === null ? "tokens not reported" : `${whole(row.totalTokens)} tokens`,
        row.premiumRequests === null
          ? "premium requests not reported"
          : `${premium(row.premiumRequests)} premium requests`,
      ].join(", "),
    ],
    [
      "Hashes",
      html`prompt ${C(shortHash(run.promptSha256))}, skill ${C(shortHash(run.skillSha256))}, fixture ${C(shortHash(run.fixtureSha256))}`,
    ],
  ];
  const events =
    run.activatedSkills.length === 0
      ? html`<p class="muted">No skill.invoked event was recorded.</p>`
      : tableOf(
          ["Skill", "How", "Event", "Turn", "Time", "As expected", "Content sha256"],
          run.activatedSkills.map((skill) => [
            C(skill.name),
            skill.trigger,
            C(skill.eventId),
            skill.invokedAtTurn === null ? "\u2013" : String(skill.invokedAtTurn),
            skill.timestamp,
            skill.matchesExpected ? "yes" : "no",
            C(shortHash(skill.contentSha256)),
          ]),
        );
  const cross = run.activationCrossCheck;
  const crossText =
    cross.agrees === null
      ? "The runtime's own skill list was not available to cross-check."
      : cross.agrees
        ? "The runtime's own skill list agrees."
        : `The runtime's own skill list disagrees (it reports ${cross.rpcSkills?.join(", ") || "none"}).`;
  const checks =
    grading.kind === "execution" && grading.assertions.length > 0
      ? html`<h5>Checks</h5>${tableOf(
          ["Check", "Type", "Result", "Detail"],
          grading.assertions.map((a) => {
            rejectTasteAssertion(a);
            return [
              C(a.id),
              a.type === "rubric" ? "rubric (model-graded)" : a.type,
              a.passed ? "\u2713 passed" : "\u2717 failed",
              a.message,
            ];
          }),
        )}`
      : null;
  const savedPreviews = run.outputs.flatMap((o) => {
    const preview = o.saved ? review?.previews?.get(o.path) : undefined;
    return review && preview !== undefined ? [previewBlock(o.path, preview, review.budget)] : [];
  });
  const files =
    run.outputs.length === 0 && run.deletedFixtureFiles.length === 0
      ? html`<p class="muted">The run created or changed no files.</p>`
      : html`${
          run.outputs.length > 0
            ? tableOf(
                ["File", "Status", "Bytes", "sha256"],
                run.outputs.map((o) => {
                  const href = review && o.saved ? outputHref(run, o.path) : null;
                  return [
                    href === null ? C(o.path) : html`<a href="${href}">${C(o.path)}</a>`,
                    o.status,
                    whole(o.bytes),
                    C(shortHash(o.sha256)),
                  ];
                }),
              )
            : null
        }${savedPreviews}${
          run.deletedFixtureFiles.length > 0
            ? html`<p><strong>Fixture files deleted:</strong> ${joinHtml(run.deletedFixtureFiles.map(C), ", ")}</p>`
            : null
        }`;
  const rejections = run.permissions.rejections;
  const problems = [
    ...run.errors.map((e) => `${e.code}: ${e.message}`),
    ...run.warnings.map((w) => `warning: ${w}`),
  ];
  return html`
<article class="trial">
<h4>${armLabel(row.arm, arms)}, trial ${row.trial} ${verdictPill(row)}</h4>
<dl class="facts">${facts.map(([key, value]) => html`<dt>${key}</dt><dd>${value}</dd>`)}</dl>
<h5>skill.invoked events</h5>
${events}
<p class="muted">${crossText}</p>
${checks}
<h5>Files</h5>
${files}
<h5>Permissions and tools</h5>
<p>${plural(run.permissions.total, "permission request")}: ${run.permissions.approved} approved, ${run.permissions.rejected} rejected. ${plural(run.toolCalls.total, "tool call")}, ${run.toolCalls.failed} failed${
    Object.keys(run.toolCalls.byTool).length > 0
      ? `: ${Object.entries(run.toolCalls.byTool)
          .map(([tool, n]) => `${tool} \u00d7${n}`)
          .join(", ")}`
      : ""
  }.</p>
${
  rejections.length > 0
    ? tableOf(
        ["Kind", "Target", "Reason"],
        rejections.map((r) => [r.kind, r.target === null ? "\u2013" : C(r.target), r.reason]),
      )
    : null
}
${problems.length > 0 ? html`<h5>Errors and warnings</h5><ul>${problems.map((p) => html`<li>${p}</li>`)}</ul>` : null}
${transcript}
</article>`;
}

export function transcriptBlock(
  text: TranscriptText | null | undefined,
  budget: { left: number },
): SafeHtml {
  if (text === null || text === undefined) {
    return html`<p class="muted">No transcript was recorded for this trial.</p>`;
  }
  const trace = html`<pre>${text.text}</pre>`;
  if (trace.value.length > budget.left) {
    return html`<p class="muted">The transcript is not embedded because this report reached its size limit. Open transcript.md in the trial folder.</p>`;
  }
  budget.left -= trace.value.length;
  return html`<details><summary>Tool and activity trace</summary>${trace}${
    text.truncated
      ? html`<p class="muted">Cut here for size; transcript.md in the trial folder has the rest.</p>`
      : null
  }</details>`;
}
