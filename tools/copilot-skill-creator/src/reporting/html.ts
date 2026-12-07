import type { BenchmarkSummary, BlindComparisonSummary, TrialResult } from "../evals/analytics.ts";
import type { TranscriptText } from "../evals/artifacts.ts";
import type { TasteSummary } from "../evals/taste-summary.ts";
import {
  type Analysis,
  CASE_CAUSES,
  CAUSE_GUIDANCE,
  type CaseCause,
  type CaseFinding,
} from "../improve/analysis.ts";
import {
  FEEDBACK_DECISIONS,
  FEEDBACK_FILE,
  type Feedback,
  type FeedbackDecision,
  MAX_FEEDBACK_COMMENT_CHARS,
} from "../schemas/feedback.ts";
import { ARMS, BASELINE_SNAPSHOT_DIR, SKILL_SNAPSHOT_DIR } from "../schemas/run.ts";
import type { Suite, SuiteCase } from "../schemas/suite.ts";
import { MAX_VERDICT_NOTE_CHARS, type VerdictOutput } from "../schemas/verdicts.ts";
import { diffPatchLines, diffStatLines, diffSummary } from "../skills/diff.ts";
import { redactText } from "../utils/redact.ts";
import { plural } from "../utils/text.ts";
import {
  armLabel,
  BLIND_COMPARISON_METHOD,
  blindComparisonText,
  gradingSessionsText,
  kindLabel,
  preferredText,
  premium,
  seconds,
  shortHash,
  tasteCertaintyText,
  tasteCountsText,
  tasteJudgeText,
  tasteRows,
  tasteSessionsText,
  totalCostText,
  triggerSections,
} from "./format.ts";
import {
  C,
  executionResults,
  expectation,
  invalidTrials,
  pill,
  questionsSection,
  tableOf,
  transcriptBlock,
  trialCard,
  triggerResults,
} from "./html-parts.ts";
import type { ReportNotes } from "./markdown.ts";
import type { ReviewData, VersionComparison } from "./review-data.ts";
import { REVIEW_SCRIPT, REVIEW_SCRIPT_SOURCE } from "./review-script.ts";
import { type Fragment, html, joinHtml, raw, type SafeHtml } from "./safe-html.ts";
import { type ReviewOutput, reviewOutputKey } from "./verdicts.ts";

/**
 * The page loads nothing and runs one script: its own review script, allowed by hash, which only
 * reads and fills the review controls and downloads feedback.json. Everything else is inline
 * style and data images, so even markup that slipped through escaping could not execute or phone
 * home.
 */
export const CONTENT_SECURITY_POLICY = `default-src 'none'; script-src ${REVIEW_SCRIPT_SOURCE}; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`;

/**
 * The most transcript markup one report embeds, counted as it appears in the page (so escaping
 * counts); the rest stays in each trial's transcript.md.
 */
export const MAX_EMBEDDED_TRANSCRIPT_CHARS = 3 * 1024 * 1024;

/** The most output-preview markup one report embeds, counted the same way as transcripts. */
export const MAX_EMBEDDED_PREVIEW_CHARS = 4 * 1024 * 1024;

/** Lines of the line-by-line difference from the earlier version that the page shows. */
export const MAX_VERSION_DIFF_LINES = 600;

export interface HtmlInput {
  summary: BenchmarkSummary;
  suite: Suite;
  /** The recorded trials, for the detail the summary rows do not carry. */
  trials: readonly TrialResult[];
  notes: ReportNotes;
  /** Each trial's transcript by run id. It was redacted when it was written. */
  transcripts: ReadonlyMap<string, TranscriptText | null>;
  /** Previews, the version difference, the analysis and the review so far; absent parts are left out. */
  review?: ReviewData;
}

export const STYLE = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1f2328; --muted: #59636e; --line: #d1d9e0;
  --panel: #f6f8fa; --code: #eaeef2; --warn-bg: #fff8c5; --warn: #9a6700; --bad: #a40e26; --good: #116329; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --fg: #e6edf3; --muted: #9198a1;
  --line: #3d444d; --panel: #151b23; --code: #262c36; --warn-bg: #272115; --warn: #d29922;
  --bad: #ff7b72; --good: #7ee787; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 15px/1.5 system-ui, "Segoe UI", Roboto, sans-serif; }
main { max-width: 1240px; margin: 0 auto; padding: 24px 20px 64px; }
h1 { font-size: 1.5rem; margin: 0 0 4px; }
h2 { font-size: 1.2rem; margin: 32px 0 8px; padding-bottom: 4px; border-bottom: 1px solid var(--line); }
h3 { font-size: 1.05rem; margin: 20px 0 6px; }
h4 { font-size: 1rem; margin: 0 0 6px; }
h5 { font-size: .9rem; margin: 12px 0 4px; color: var(--muted); text-transform: uppercase; letter-spacing: .03em; }
p { margin: 6px 0; }
table { border-collapse: collapse; width: 100%; margin: 8px 0 16px; }
th, td { border: 1px solid var(--line); padding: 4px 8px; text-align: left; vertical-align: top; }
th { background: var(--panel); font-weight: 600; }
code, pre { font: 13px/1.45 ui-monospace, "Cascadia Mono", Consolas, monospace; }
code { background: var(--code); padding: 0 4px; border-radius: 4px; overflow-wrap: anywhere; }
pre { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 10px;
  margin: 6px 0; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 480px; }
.muted { color: var(--muted); }
.notice { border-left: 4px solid var(--warn); background: var(--warn-bg); padding: 6px 12px; margin: 6px 0; }
.notice.info { border-left-color: var(--line); background: var(--panel); }
.pill { display: inline-block; padding: 0 8px; border: 1px solid var(--line); border-radius: 999px;
  font-size: 12px; margin-left: 6px; vertical-align: middle; white-space: nowrap; }
.pill.good { border-color: var(--good); color: var(--good); }
.pill.bad { border-color: var(--bad); color: var(--bad); }
.pill.warn { border-color: var(--warn); color: var(--warn); }
.pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); gap: 12px; margin: 8px 0 16px; }
.trial { border: 1px solid var(--line); border-radius: 8px; padding: 8px 14px 12px; background: var(--panel); min-width: 0; }
.trial table { background: var(--bg); }
dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: 2px 14px; margin: 6px 0; }
dl.facts dt { color: var(--muted); }
dl.facts dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
summary { cursor: pointer; }
nav a { margin-right: 14px; }
.trial img { max-width: 100%; height: auto; background: var(--bg); border: 1px solid var(--line); }
pre.diff .add { color: var(--good); }
pre.diff .del { color: var(--bad); }
pre.diff .hunk, pre.diff .file { color: var(--muted); }
.causes td:nth-child(-n+2) code { white-space: nowrap; overflow-wrap: normal; }
fieldset.review { border: 1px solid var(--line); border-radius: 8px; margin: 8px 0 24px; padding: 8px 14px 12px; }
fieldset.review legend { font-weight: 600; padding: 0 4px; }
fieldset.review label { display: block; margin-top: 6px; color: var(--muted); }
fieldset.review textarea { width: 100%; font: inherit; }
#review button { font: inherit; padding: 4px 12px; }
`;

const NO_REVIEW_DATA: ReviewData = {
  previews: new Map(),
  versions: null,
  analysis: null,
  feedback: null,
  notes: [],
};

function overview(summary: BenchmarkSummary, notes: ReportNotes, review: ReviewData): SafeHtml {
  const { baseline, settings, runtime } = summary;
  const complete = summary.status === "complete";
  const selection = [
    settings.selection.caseIds.length > 0 ? `cases: ${settings.selection.caseIds.join(", ")}` : "",
    settings.selection.tags.length > 0 ? `tags: ${settings.selection.tags.join(", ")}` : "",
  ].filter((part) => part !== "");
  const spent =
    summary.cost.premiumRequests === null
      ? "not reported by the runtime"
      : `${premium(summary.cost.premiumRequests)} (reported by ${summary.cost.trialsReporting} of ${summary.cost.trials} trials)`;
  const baselineFact: [string, Fragment][] = baseline
    ? [
        [
          "Previous version",
          html`${C(baseline.name)}${baseline.storeSnapshotId === null ? null : html`, store snapshot ${C(baseline.storeSnapshotId)}`}, snapshot sha256 ${C(shortHash(baseline.snapshotSha256))}`,
        ],
      ]
    : [];
  const facts: [string, Fragment][] = [
    ["Kind", kindLabel(summary.kind)],
    [
      "Status",
      complete
        ? `complete: ${plural(summary.progress.recorded, "trial")} recorded`
        : `INCOMPLETE: ${summary.progress.recorded} of ${summary.progress.planned} planned trials recorded, ${summary.progress.missing} missing`,
    ],
    [
      baseline ? "New version" : "Skill",
      html`${C(summary.skill.name)}, SKILL.md sha256 ${C(shortHash(summary.skill.skillMdSha256))}`,
    ],
    ...baselineFact,
    ["Suite", html`${C(summary.suite.id)}, sha256 ${C(shortHash(summary.suite.sha256))}`],
    ["Model", C(summary.model)],
    [
      "Runtime",
      `SDK ${runtime.sdkVersion}, runtime ${runtime.runtimeVersion ?? "unknown"}, protocol ${runtime.protocolVersion ?? "unknown"}`,
    ],
    [
      "Settings",
      `${plural(settings.repeats, "repeat")}, seed ${settings.seed}, concurrency ${settings.concurrency}, timeout ${seconds(settings.timeoutMs)}, arms ${settings.arms.join(", ")}${settings.activationMode === "forced" ? ", activation forced" : ""}, selection ${selection.length > 0 ? selection.join("; ") : "all cases"}`,
    ],
    ["Premium requests", summary.cost.total === undefined ? spent : `trials: ${spent}`],
    ...(summary.modelGrading === null
      ? []
      : ([
          [
            "Model grading",
            html`${C(summary.modelGrading.model)}: ${gradingSessionsText(summary.modelGrading)}`,
          ],
        ] as [string, Fragment][])),
    ...(summary.blindComparison === null
      ? []
      : ([
          [
            "Blind comparison",
            html`${C(summary.blindComparison.model)}: ${blindComparisonText(summary.blindComparison)}`,
          ],
        ] as [string, Fragment][])),
    ...(summary.taste === null
      ? []
      : ([
          [
            "Taste judge",
            summary.taste.judge.mode === "ai" && summary.taste.sessions !== null
              ? html`${C(summary.taste.judge.model)}: ${tasteSessionsText(summary.taste.sessions)}`
              : tasteJudgeText(summary.taste),
          ],
        ] as [string, Fragment][])),
    ...(totalCostText(summary) === null
      ? []
      : ([["Total premium requests", totalCostText(summary) ?? ""]] as [string, Fragment][])),
    ["Started", summary.startedAt],
    ["Report generated", summary.generatedAt],
    ["Tool", `${summary.tool.name} ${summary.tool.version}`],
  ];
  return html`
<h1>Skillforge benchmark${complete ? null : html` ${pill("incomplete", "warn")}`}</h1>
<p class="muted">${C(summary.benchmarkId)}</p>
<nav><a href="#questions">Six questions</a><a href="#results">Results</a>${review.versions ? html`<a href="#versions">What changed</a>` : null}${review.analysis ? html`<a href="#analysis">Why cases fell short</a>` : null}<a href="#cases">Cases and trials</a><a href="#review">Your review</a><a href="#about">About these numbers</a></nav>
<h2 id="overview">Read this first</h2>
${caveatNotices(summary, notes, review.notes)}
<dl class="facts">${facts.map(([key, value]) => html`<dt>${key}</dt><dd>${value}</dd>`)}</dl>`;
}

function caveatNotices(
  summary: BenchmarkSummary,
  notes: ReportNotes,
  reviewNotes: readonly string[],
): SafeHtml {
  const items: SafeHtml[] = [
    ...summary.caveats.map(
      (c) =>
        html`<div class="${c.severity === "warning" ? "notice" : "notice info"}"><strong>${c.severity === "warning" ? "Warning" : "Note"}:</strong> ${c.message}</div>`,
    ),
    ...notes.interrupted.map(
      (folder) =>
        html`<div class="notice"><strong>Warning:</strong> the trial in ${C(folder)} started but never finished, so it is not counted.</div>`,
    ),
    ...[...notes.warnings, ...reviewNotes].map(
      (w) => html`<div class="notice info"><strong>Note:</strong> ${w}</div>`,
    ),
  ];
  return items.length > 0 ? joinHtml(items) : html`<p class="muted">No caveats were raised.</p>`;
}

function tasteResults(summary: BenchmarkSummary, taste: TasteSummary): SafeHtml {
  const certainty = tasteCertaintyText(taste);
  const reasons = taste.certainty?.reasons ?? [];
  const [header = [], ...rows] = tasteRows(taste, summary.settings.arms);
  return html`
<h3 id="taste">Taste</h3>
<p>Judged by ${tasteJudgeText(taste)}. Approved and rejected outputs count toward pass or fail; pending and unverified outputs are neither passed nor failed, and their trials are not scored. Missing outputs were planned but never recorded.</p>
${certainty === null ? null : html`<p>Certainty: ${certainty}</p>`}
${reasons.length === 0 ? null : html`<ul>${reasons.map((reason) => html`<li>${reason}</li>`)}</ul>`}
<p>All outputs: ${tasteCountsText(taste.totals)}.${taste.reviewComplete ? null : " Not every recorded output has a known verdict yet."}</p>
${tableOf(
  header,
  rows.map(([evalId = "", checkId = "", ...cells]) => [C(evalId), C(checkId), ...cells]),
)}`;
}

function blindComparisonResults(blind: BlindComparisonSummary): SafeHtml | null {
  if (blind.rows.length === 0) return null;
  return html`
<h3>Blind comparison</h3>
<p>The comparator, ${C(blind.model)}, ${BLIND_COMPARISON_METHOD} ${blindComparisonText(blind)}.</p>
${tableOf(
  ["Case", "With skill", armLabel(blind.baselineArm), "Tie", "No usable answer"],
  blind.cases.map((c) => [
    C(c.evalId),
    String(c.withSkillPreferred),
    String(c.baselinePreferred),
    String(c.ties),
    String(c.failed),
  ]),
)}
${tableOf(
  ["Case", "Trial", "Shown as A", "Preferred", "Reasoning or error", "Session record"],
  blind.rows.map((row) => [
    C(row.evalId),
    String(row.trial),
    armLabel(row.shownFirst),
    preferredText(row.preferred),
    row.reasoning ?? row.error ?? "",
    row.record === null ? "\u2013" : C(row.record),
  ]),
)}`;
}

function caseHeader(testCase: SuiteCase, finding: CaseFinding | undefined): SafeHtml {
  return html`
<h3>${C(testCase.id)} ${pill(testCase.kind)}${testCase.tags.map((tag) => pill(`#${tag}`))}</h3>
${testCase.description ? html`<p class="muted">${testCase.description}</p>` : null}
${
  finding
    ? html`<div class="notice"><strong>Fell short: ${C(finding.cause)}.</strong> ${finding.explanation} <em>Next:</em> ${prose(CAUSE_GUIDANCE[finding.cause].next)}</div>`
    : null
}
<pre>${testCase.prompt}</pre>
${expectation(testCase)}
${testCase.fixture ? html`<p class="muted">Fixture: ${C(testCase.fixture)}</p>` : null}`;
}

/** Text in which `backticks` mark commands, as the analysis writes its advice. */
function prose(text: string): SafeHtml {
  return joinHtml(text.split("`").map((part, index) => (index % 2 === 1 ? C(part) : part)));
}

const DECISION_LABELS: Record<FeedbackDecision, string> = {
  unreviewed: "Not reviewed yet",
  good: "Good",
  "needs-work": "Needs work",
};

function decisionControls(
  idBase: string,
  entry: { decision: FeedbackDecision; comment: string } | undefined,
  commentLabel: string,
): SafeHtml {
  const decision = entry?.decision ?? "unreviewed";
  // A parser drops one newline straight after <textarea>, so one is written to keep the comment's own.
  return html`<label for="${idBase}-decision">Decision</label>
<select id="${idBase}-decision">${FEEDBACK_DECISIONS.map(
    (option) =>
      html`<option value="${option}"${option === decision ? raw(" selected") : null}>${DECISION_LABELS[option]}</option>`,
  )}</select>
<label for="${idBase}-comment">${commentLabel}</label>
<textarea id="${idBase}-comment" rows="3" maxlength="${MAX_FEEDBACK_COMMENT_CHARS}">
${entry?.comment ?? ""}</textarea>`;
}

/** The cases the page shows, which are those with a recorded trial, each with its anchor. */
function shownCases(input: HtmlInput): Array<{ testCase: SuiteCase; anchor: string }> {
  const recorded = new Set(input.summary.trials.map((row) => row.evalId));
  return input.suite.cases
    .filter((testCase) => recorded.has(testCase.id))
    .map((testCase, index) => ({ testCase, anchor: `case-${index + 1}` }));
}

/** Per-output controls are independent of case feedback and automatic grades. */
export function verdictControls(
  output: ReviewOutput,
  entry: VerdictOutput | undefined,
  id: string,
  previewBudget = { left: MAX_EMBEDDED_PREVIEW_CHARS },
): SafeHtml {
  const verdict = entry?.verdict ?? "pending";
  const shown = output.answer === null ? null : redactText(output.answer).slice(0, 10000);
  const preview = shown === null ? null : html`<pre>${shown}</pre>`;
  const fits = preview !== null && preview.value.length <= previewBudget.left;
  if (fits) previewBudget.left -= preview.value.length;
  const answer =
    output.answer === null
      ? html`<p class="muted">No complete recorded final answer. This output cannot become an example.</p>`
      : html`<details><summary>Recorded final answer (preview)</summary>${fits ? preview : null}
<p class="muted">${fits ? "Preview text may be redacted or cut after 10,000 characters." : "This page has reached its preview limit."} Read the complete final answer in the trial's transcript.md before deciding. The digest and any saved example use the complete parsed recorded answer, not this preview.</p></details>`;
  return html`<fieldset class="review output-review" data-output-review data-eval-id="${output.evalId}" data-arm="${output.arm}" data-trial="${output.trial}" data-answer-sha256="${output.answerSha256 ?? ""}">
<legend>Your verdict: ${output.evalId}, ${armLabel(output.arm)}, trial ${output.trial}</legend>
${answer}
<label for="${id}-verdict">Output verdict</label>
<select id="${id}-verdict">${(["pending", "approved", "rejected"] as const).map(
    (value) =>
      html`<option value="${value}"${value === verdict ? raw(" selected") : null}>${value === "pending" ? "Pending — not reviewed" : value === "approved" ? "Approved" : "Rejected"}</option>`,
  )}</select>
<label for="${id}-note">Note (optional)</label>
<textarea id="${id}-note" rows="2" maxlength="${MAX_VERDICT_NOTE_CHARS}">
${entry?.note ?? ""}</textarea>
<label for="${id}-save"><input id="${id}-save" type="checkbox"${entry?.saveAsExample === true && verdict !== "pending" ? raw(" checked") : null}${verdict === "pending" ? raw(" disabled") : null}> Save as an example (only after deciding)</label>
</fieldset>`;
}

function caseSections(input: HtmlInput, review: ReviewData): SafeHtml {
  const { summary, trials, transcripts } = input;
  const { arms } = summary.settings;
  const orderedArms = ARMS.filter((arm) => arms.includes(arm));
  const byRun = new Map(trials.map((t) => [t.run.runId, t] as const));
  const findings = new Map(review.analysis?.findings.map((f) => [f.caseId, f] as const));
  const reviews = new Map(review.feedback?.reviews.map((r) => [r.caseId, r] as const));
  const outputs = new Map(review.outputs?.map((entry) => [reviewOutputKey(entry), entry]));
  const verdicts = new Map(
    review.verdicts?.outputs.map((entry) => [reviewOutputKey(entry), entry]),
  );
  const budget = { left: MAX_EMBEDDED_TRANSCRIPT_CHARS };
  const previewBudget = { left: MAX_EMBEDDED_PREVIEW_CHARS };
  const sections: SafeHtml[] = [];
  for (const { testCase, anchor } of shownCases(input)) {
    const rows = summary.trials.filter((row) => row.evalId === testCase.id);
    const numbers = [...new Set(rows.map((row) => row.trial))].sort((a, b) => a - b);
    const pairs = numbers.map((number) => {
      const cards = orderedArms.flatMap((arm) => {
        const row = rows.find((r) => r.trial === number && r.arm === arm);
        const result = row ? byRun.get(row.runId) : undefined;
        if (!row || !result) return [];
        const card = trialCard(
          row,
          result,
          transcriptBlock(transcripts.get(row.runId), budget),
          arms,
          {
            previews: review.previews.get(row.runId),
            budget: previewBudget,
          },
        );
        const key = reviewOutputKey(result.run);
        const output = outputs.get(key);
        return [
          output === undefined
            ? card
            : html`<div>${card}${verdictControls(output, verdicts.get(key), `output-${anchor}-${arm}-${number}`, previewBudget)}</div>`,
        ];
      });
      return html`<div class="pair">${cards}</div>`;
    });
    const controls = html`<fieldset class="review" data-case-id="${testCase.id}"><legend>Your review of ${C(testCase.id)}</legend>
${decisionControls(`review-${anchor}`, reviews.get(testCase.id), "What should change, or what to keep (optional)")}</fieldset>`;
    sections.push(
      html`<section id="${anchor}">${caseHeader(testCase, findings.get(testCase.id))}${pairs}${controls}</section>`,
    );
  }
  const sides =
    orderedArms.length === 2
      ? "The two arms of a trial sit side by side."
      : "Each card is one trial.";
  const basis =
    summary.kind === "trigger"
      ? "Nothing here is marked as correct on the strength of a final answer: a trigger result comes only from the runtime's skill.invoked events."
      : "Nothing here is marked as passed on the strength of a final answer: a result comes only from the checks.";
  return html`<h2 id="cases">Cases and trials</h2>
<p class="muted">${sides} ${basis}</p>
${sections}`;
}

export function diffLine(line: string): SafeHtml {
  const kind =
    line.startsWith("--- ") || line.startsWith("+++ ")
      ? "file"
      : line.startsWith("@@")
        ? "hunk"
        : line.startsWith("+")
          ? "add"
          : line.startsWith("-")
            ? "del"
            : null;
  return kind === null ? html`${line}` : html`<span class="${kind}">${line}</span>`;
}

function versionsSection(versions: VersionComparison): SafeHtml {
  const { before, after, diff } = versions;
  const beforeDir = `${BASELINE_SNAPSHOT_DIR}/${before.name}`;
  const afterDir = `${SKILL_SNAPSHOT_DIR}/${after.name}`;
  const description = (text: string | null): SafeHtml =>
    text === null ? html`<p class="muted">No description.</p>` : html`<pre>${text}</pre>`;
  const { lines, hidden } = diffPatchLines(diff, MAX_VERSION_DIFF_LINES);
  return html`
<h2 id="versions">What changed from the earlier version</h2>
<p>The previous-version arm ran ${C(before.name)}${before.snapshotId === null ? null : html` from snapshot ${C(before.snapshotId)}`}; the new-version arm ran ${C(after.name)}. Both copies are in this folder, in ${C(beforeDir)} and ${C(afterDir)}.</p>
<h3>Description</h3>
${
  before.description === after.description
    ? html`<p>The description is unchanged.</p>${description(after.description)}`
    : tableOf(
        ["Before", "After"],
        [[description(before.description), description(after.description)]],
      )
}
<h3>Files</h3>
<p>${diffSummary(diff)}</p>
${
  diff.identical
    ? null
    : html`<pre>${diffStatLines(diff).join("\n")}</pre>
<details><summary>Line-by-line difference</summary><pre class="diff">${joinHtml(lines.map(diffLine), "\n")}</pre>${
        hidden > 0
          ? html`<p class="muted">${plural(hidden, "more line")} not shown. In this folder, ${C(`skillforge diff ${beforeDir} ${afterDir}`)} prints the whole difference.</p>`
          : null
      }</details>`
}`;
}

function analysisSection(
  analysis: Analysis,
  anchors: ReadonlyMap<string, string>,
  kind: BenchmarkSummary["kind"],
): SafeHtml {
  const caseLink = (caseId: string): SafeHtml => {
    const anchor = anchors.get(caseId);
    return anchor === undefined ? C(caseId) : html`<a href="#${anchor}">${C(caseId)}</a>`;
  };
  const causes = CASE_CAUSES.filter((cause) => analysis.counts[cause] > 0);
  const met =
    kind === "trigger"
      ? "behaved as expected in every scored trial"
      : "passed every check in every scored trial";
  const intro =
    analysis.findings.length === 0
      ? html`<p>All ${plural(analysis.cases, "case")} with a with-skill trial ${met}.</p>`
      : html`<p>${analysis.findings.length} of ${plural(analysis.cases, "case")} with a with-skill trial fell short; ${analysis.passing.length} ${met}. Each gets the first cause that fits.</p>`;
  const table =
    causes.length === 0
      ? null
      : tableOf(
          ["Cause", "Cases", "What it means", "What to test next"],
          causes.map((cause: CaseCause) => [
            C(cause),
            joinHtml(
              analysis.findings.filter((f) => f.cause === cause).map((f) => caseLink(f.caseId)),
              ", ",
            ),
            CAUSE_GUIDANCE[cause].meaning,
            prose(CAUSE_GUIDANCE[cause].next),
          ]),
        );
  const suggestions =
    analysis.suggestions.length === 0
      ? null
      : html`<h3>Next steps</h3><ul>${analysis.suggestions.map(
          (s) =>
            html`<li>${prose(s.text)}${s.cases.length > 0 ? html` Cases: ${joinHtml(s.cases.map(caseLink), ", ")}.` : null}</li>`,
        )}</ul>`;
  const skillFindings =
    analysis.skillFindings.length === 0
      ? null
      : html`<h3>Files SKILL.md mentions that the skill does not have</h3><ul>${analysis.skillFindings.map(
          (f) =>
            html`<li>${f.file === null ? null : html`${C(f.line === null ? f.file : `${f.file}:${f.line}`)}: `}${f.message}</li>`,
        )}</ul>`;
  return html`
<h2 id="analysis">Why cases fell short</h2>
<p class="muted">Decided from the recorded trials of the with-skill arm alone, by the same rules as ${C("skillforge analyze")}, which also prints the evidence for each case.</p>
${intro}
${table === null ? null : html`<div class="causes">${table}</div>`}
${suggestions}
${skillFindings}
${analysis.notes.map((note) => html`<p class="muted">${note}</p>`)}`;
}

function reviewSection(
  summary: BenchmarkSummary,
  feedback: Feedback | null,
  hasOutputs: boolean,
): SafeHtml {
  return html`
<section id="review" data-benchmark-id="${summary.benchmarkId}" data-skill="${summary.skill.name}" data-snapshot-sha256="${summary.skill.snapshotSha256}">
<h2>Your review</h2>
${
  hasOutputs
    ? html`<h3>Per-output verdicts</h3>
<p>Decide each trial output above as pending, approved or rejected. These decisions never replace automatic grades or case feedback. Only decided outputs explicitly checked “Save as an example” are eligible for ${C("skillforge examples add <skill> --review <run>")}. Nothing is saved automatically.</p>
<p><button type="button" id="verdicts-export">Download verdicts.json</button></p>
<p><label for="verdicts-load">Import verdicts.json to continue reviewing</label> <input type="file" id="verdicts-load" accept=".json,application/json"></p>
<p>Save the download with ${C("skillforge review load <run> --from <verdicts.json>")}. Then ${C("skillforge report <run>")} rebuilds this page with the saved decisions.</p>
<p id="verdicts-status" class="muted" aria-live="polite"></p>
<h3>Case feedback (separate)</h3>`
    : null
}
<p>Mark each case above as good or needing work, with a comment where it helps, and give an overall verdict here. Then download ${C(FEEDBACK_FILE)} and keep it in this benchmark folder: ${C("skillforge improve --feedback <file>")} takes it into account, and this page shows it again when the report is rebuilt. A case left as not reviewed means no opinion; it is never read as approval.</p>
${
  feedback === null
    ? null
    : html`<div class="notice info"><strong>Note:</strong> the controls are filled from ${C(FEEDBACK_FILE)} in this folder, exported ${feedback.exportedAt} (${feedback.status === "complete" ? "every case reviewed" : "in progress"}).</div>`
}
<fieldset class="review" data-review="overall"><legend>Overall</legend>
${decisionControls("review-overall", feedback?.overall, "Overall comment (optional)")}</fieldset>
<p><button type="button" id="review-export">Download ${FEEDBACK_FILE}</button></p>
<p><label for="review-load">Load a ${FEEDBACK_FILE} to continue a review</label> <input type="file" id="review-load" accept=".json,application/json"></p>
<p id="review-status" class="muted" aria-live="polite"></p>
<noscript><div class="notice"><strong>Scripts are off:</strong> this page cannot download or load ${FEEDBACK_FILE} without its review script.</div></noscript>
</section>`;
}

/**
 * The report as one self-contained page: no external request, every value escaped, and one
 * script, allowed by hash, that only handles the review controls.
 */
export function renderHtml(input: HtmlInput): string {
  const { summary } = input;
  const review = input.review ?? NO_REVIEW_DATA;
  const anchors = new Map(shownCases(input).map(({ testCase, anchor }) => [testCase.id, anchor]));
  const body = html`
${overview(summary, input.notes, review)}
${questionsSection(summary)}
<h2 id="results">Results</h2>
${triggerSections(summary.trigger).map((section) => triggerResults(section, true))}
${summary.execution ? executionResults(summary.execution, summary.settings.arms) : null}
${summary.taste ? tasteResults(summary, summary.taste) : null}
${summary.blindComparison ? blindComparisonResults(summary.blindComparison) : null}
${invalidTrials(summary.trials, summary.settings.arms)}
${review.versions ? versionsSection(review.versions) : null}
${review.analysis ? analysisSection(review.analysis, anchors, summary.kind) : null}
${caseSections(input, review)}
${reviewSection(summary, review.feedback, review.outputs !== undefined)}
<h2 id="about">About these numbers</h2>
<p>${summary.statisticsNote}</p>
<p class="muted">Derived from the run artifacts in this folder (manifest.json, and each trial's run.json and grading.json${summary.blindComparison ? ", and each pair's comparison.json" : ""}). <code>skillforge report</code> regenerates it. ${summary.taste?.judge.mode === "human" ? "Case feedback never changes a number on this page; saved human taste verdicts do, once loaded with skillforge review load and this report is rebuilt." : "Your review never changes a number on this page."}</p>`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${raw(CONTENT_SECURITY_POLICY)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Skillforge benchmark ${summary.benchmarkId}</title>
<style>${raw(STYLE)}</style>
</head>
<body>
<main>${body}</main>
<script>${raw(REVIEW_SCRIPT)}</script>
</body>
</html>
`.value;
}

export { C, pill, tableOf } from "./html-parts.ts";
