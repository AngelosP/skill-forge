import type { BenchmarkSummary, TrialResult } from "../evals/analytics.ts";
import type { TranscriptText } from "../evals/artifacts.ts";
import { ARMS } from "../schemas/run.ts";
import type { Suite, SuiteCase } from "../schemas/suite.ts";
import { plural } from "../utils/text.ts";
import { kindLabel, premium, seconds, shortHash, triggerSections } from "./format.ts";
import {
  C,
  executionResults,
  expectation,
  invalidTrials,
  pill,
  questionsSection,
  transcriptBlock,
  trialCard,
  triggerResults,
} from "./html-parts.ts";
import type { ReportNotes } from "./markdown.ts";
import { type Fragment, html, joinHtml, raw, type SafeHtml } from "./safe-html.ts";

/**
 * The page runs no script and loads nothing: this policy lets it use its own inline style and
 * nothing else, so even markup that slipped through escaping could not execute or phone home.
 */
export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

/**
 * The most transcript markup one report embeds, counted as it appears in the page (so escaping
 * counts); the rest stays in each trial's transcript.md.
 */
export const MAX_EMBEDDED_TRANSCRIPT_CHARS = 3 * 1024 * 1024;

export interface HtmlInput {
  summary: BenchmarkSummary;
  suite: Suite;
  /** The recorded trials, for the detail the summary rows do not carry. */
  trials: readonly TrialResult[];
  notes: ReportNotes;
  /** Each trial's transcript by run id. It was redacted when it was written. */
  transcripts: ReadonlyMap<string, TranscriptText | null>;
}

const STYLE = `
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
`;

function overview(summary: BenchmarkSummary, notes: ReportNotes): SafeHtml {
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
      `${plural(settings.repeats, "repeat")}, seed ${settings.seed}, concurrency ${settings.concurrency}, timeout ${seconds(settings.timeoutMs)}, arms ${settings.arms.join(", ")}, selection ${selection.length > 0 ? selection.join("; ") : "all cases"}`,
    ],
    ["Premium requests", spent],
    ["Started", summary.startedAt],
    ["Report generated", summary.generatedAt],
    ["Tool", `${summary.tool.name} ${summary.tool.version}`],
  ];
  return html`
<h1>Skillforge benchmark${complete ? null : html` ${pill("incomplete", "warn")}`}</h1>
<p class="muted">${C(summary.benchmarkId)}</p>
<nav><a href="#questions">Six questions</a><a href="#results">Results</a><a href="#cases">Cases and trials</a><a href="#about">About these numbers</a></nav>
<h2 id="overview">Read this first</h2>
${caveatNotices(summary, notes)}
<dl class="facts">${facts.map(([key, value]) => html`<dt>${key}</dt><dd>${value}</dd>`)}</dl>`;
}

function caveatNotices(summary: BenchmarkSummary, notes: ReportNotes): SafeHtml {
  const items: SafeHtml[] = [
    ...summary.caveats.map(
      (c) =>
        html`<div class="${c.severity === "warning" ? "notice" : "notice info"}"><strong>${c.severity === "warning" ? "Warning" : "Note"}:</strong> ${c.message}</div>`,
    ),
    ...notes.interrupted.map(
      (folder) =>
        html`<div class="notice"><strong>Warning:</strong> the trial in ${C(folder)} started but never finished, so it is not counted.</div>`,
    ),
    ...notes.warnings.map((w) => html`<div class="notice info"><strong>Note:</strong> ${w}</div>`),
  ];
  return items.length > 0 ? joinHtml(items) : html`<p class="muted">No caveats were raised.</p>`;
}

function caseHeader(testCase: SuiteCase): SafeHtml {
  return html`
<h3>${C(testCase.id)} ${pill(testCase.kind)}${testCase.tags.map((tag) => pill(`#${tag}`))}</h3>
${testCase.description ? html`<p class="muted">${testCase.description}</p>` : null}
<pre>${testCase.prompt}</pre>
${expectation(testCase)}
${testCase.fixture ? html`<p class="muted">Fixture: ${C(testCase.fixture)}</p>` : null}`;
}

function caseSections(input: HtmlInput): SafeHtml {
  const { summary, suite, trials, transcripts } = input;
  const { arms } = summary.settings;
  const orderedArms = ARMS.filter((arm) => arms.includes(arm));
  const byRun = new Map(trials.map((t) => [t.run.runId, t] as const));
  const budget = { left: MAX_EMBEDDED_TRANSCRIPT_CHARS };
  const sections: SafeHtml[] = [];
  for (const testCase of suite.cases) {
    const rows = summary.trials.filter((row) => row.evalId === testCase.id);
    if (rows.length === 0) continue;
    const numbers = [...new Set(rows.map((row) => row.trial))].sort((a, b) => a - b);
    const pairs = numbers.map((number) => {
      const cards = orderedArms.flatMap((arm) => {
        const row = rows.find((r) => r.trial === number && r.arm === arm);
        const result = row ? byRun.get(row.runId) : undefined;
        if (!row || !result) return [];
        return [trialCard(row, result, transcriptBlock(transcripts.get(row.runId), budget), arms)];
      });
      return html`<div class="pair">${cards}</div>`;
    });
    sections.push(html`<section>${caseHeader(testCase)}${pairs}</section>`);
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

/** The report as one self-contained page: no script, no external request, every value escaped. */
export function renderHtml(input: HtmlInput): string {
  const { summary } = input;
  const body = html`
${overview(summary, input.notes)}
${questionsSection(summary)}
<h2 id="results">Results</h2>
${triggerSections(summary.trigger).map((section) => triggerResults(section, false))}
${summary.execution ? executionResults(summary.execution, summary.settings.arms) : null}
${invalidTrials(summary.trials, summary.settings.arms)}
${caseSections(input)}
<h2 id="about">About these numbers</h2>
<p>${summary.statisticsNote}</p>
<p class="muted">Derived from the run artifacts in this folder (manifest.json, and each trial's run.json and grading.json). <code>skillforge report</code> regenerates it.</p>`;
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
</body>
</html>
`.value;
}
