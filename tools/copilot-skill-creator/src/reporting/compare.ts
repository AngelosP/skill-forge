import type {
  ArmChange,
  BenchmarkComparison,
  CaseChange,
  CaseChangeKind,
  CaseTally,
  Change,
  ComparedRun,
  ExecutionComparison,
  SharedResult,
  TriggerComparison,
} from "../evals/compare.ts";
import type {
  TasteCaseChange,
  TasteChangeKind,
  TasteComparison,
  TasteSide,
} from "../evals/taste-compare.ts";
import type { BenchmarkKind } from "../schemas/run.ts";
import { diffPatchLines, diffStatLines, diffSummary, type TreeDiff } from "../skills/diff.ts";
import { oneLine, plural, showControls } from "../utils/text.ts";
import { columns } from "./console.ts";
import {
  armLabel,
  certaintyStatesText,
  fraction,
  percent,
  points,
  premium,
  seconds,
  shortHash,
  signedDecimal,
  signedSeconds,
  signedWhole,
  tasteCountsText,
  whole,
} from "./format.ts";
import { C, diffLine, MAX_VERSION_DIFF_LINES, pill, STYLE, tableOf } from "./html.ts";
import { code, esc, table } from "./markdown.ts";
import { type Fragment, html, joinHtml, raw, type SafeHtml } from "./safe-html.ts";

/** A comparison with the two tested versions' files, which the page shows line by line. */
export interface CompareReport {
  comparison: BenchmarkComparison;
  files: TreeDiff | { problem: string };
}

export interface CompareConsoleOptions {
  /** Where the comparison files were written, so the reader can open them. */
  files?: { json: string; markdown: string; html: string };
}

/** Like the benchmark report's policy, but the comparison page runs no script at all. */
export const COMPARE_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

const KIND_PLURAL: Record<BenchmarkKind, string> = {
  eval: "two A/B evaluations",
  trigger: "two trigger tests",
};

const CHANGE_LABELS: Record<CaseChangeKind, string> = {
  better: "better",
  worse: "worse",
  same: "same",
  unscored: "not scored in both",
  "task-changed": "different task",
  removed: "only before",
  added: "only after",
};

const CHANGE_TONES: Record<CaseChangeKind, "good" | "bad" | "warn" | "plain"> = {
  better: "good",
  worse: "bad",
  same: "plain",
  unscored: "warn",
  "task-changed": "warn",
  removed: "plain",
  added: "plain",
};

/** One line of a table: a label, the before and after values, and the change, all plain text. */
type Measure = [label: string, before: string, after: string, change: string];

function skillNames(comparison: BenchmarkComparison): string {
  const { before, after } = comparison.skill.name;
  return before === after ? before : `${before} (before) and ${after} (after)`;
}

function title(comparison: BenchmarkComparison): string {
  return `Skillforge comparison of ${KIND_PLURAL[comparison.kind]}: ${skillNames(comparison)}`;
}

function tallyText(tally: CaseTally | null): string {
  return tally === null ? "-" : fraction(tally.passed, tally.scored);
}

function activationText(run: ComparedRun): string {
  return run.activationMode === "forced" ? "the skill was injected" : "the model chose the skill";
}

function statusText(run: ComparedRun): string {
  const { recorded, planned } = run.progress;
  return run.status === "complete"
    ? `complete, ${plural(recorded, "trial")}`
    : `INCOMPLETE: ${recorded} of ${planned} planned trials`;
}

/** The facts about each run, as plain text that each format escapes its own way. */
function runRows(comparison: BenchmarkComparison): Measure[] {
  const row = (label: string, of: (run: ComparedRun) => string): Measure => [
    label,
    of(comparison.before),
    of(comparison.after),
    "",
  ];
  const cost = comparison.cost.trials;
  return [
    row("benchmark", (run) => run.benchmarkId),
    row("started", (run) => run.startedAt),
    row("folder", (run) => run.runDir),
    row("status", statusText),
    row(
      "skill",
      (run) => `${run.skill.name}, SKILL.md sha256 ${shortHash(run.skill.skillMdSha256)}`,
    ),
    row("suite", (run) => `${run.suite.id}, sha256 ${shortHash(run.suite.sha256)}`),
    row("model", (run) => run.model),
    row("activation", activationText),
    row("repeats", (run) => String(run.repeats)),
    row("arms", (run) => run.arms.join(", ")),
    row(
      "runtime",
      (run) => `SDK ${run.runtime.sdkVersion}, runtime ${run.runtime.runtimeVersion ?? "unknown"}`,
    ),
    ["premium requests", premium(cost.before), premium(cost.after), ""],
  ];
}

function passedWords(kind: BenchmarkKind): string {
  return kind === "trigger"
    ? "They behaved as expected in"
    : "With the skill they passed every check in";
}

/** What the cases both runs have as the same task add up to. */
function sharedSentence(kind: BenchmarkKind, shared: SharedResult): string {
  if (shared.cases === 0) {
    return "No case is the same task in both runs, so there is nothing to compare case by case.";
  }
  const are = shared.cases === 1 ? "is" : "are";
  const head =
    shared.scoredInBoth === shared.cases
      ? `${plural(shared.cases, "case")} ${are} the same task in both runs and scored in both.`
      : `${plural(shared.cases, "case")} ${are} the same task in both runs; ${shared.scoredInBoth} ${shared.scoredInBoth === 1 ? "was" : "were"} scored in both.`;
  if (shared.direction === null) return `${head} None was scored in both, so there are no totals.`;
  const share =
    shared.direction === "equal"
      ? "the same share"
      : `a ${shared.direction === "higher" ? "higher" : "lower"} share after`;
  return `${head} ${passedWords(kind)} ${fraction(shared.before.passed, shared.before.scored)} of trials before and ${fraction(shared.after.passed, shared.after.scored)} after: ${share}.`;
}

/** The shared cases grouped by how they changed; empty groups are left out. */
function groups(kind: BenchmarkKind, shared: SharedResult): [string, string[]][] {
  const what = kind === "trigger" ? "as expected in" : "passed";
  const all: [string, string[]][] = [
    ["better", shared.better],
    ["worse", shared.worse],
    ["same", shared.same],
    ["not scored in both", shared.unscored],
    [`fixed (${what} no scored trial before, every one after)`, shared.fixed],
    [`broken (${what} every scored trial before, none after)`, shared.broken],
  ];
  return all.filter(([, ids]) => ids.length > 0);
}

function taskChanges(cases: readonly CaseChange[]): [string, string][] {
  return cases.flatMap((c) => (c.taskChange === null ? [] : [[c.caseId, c.taskChange]]));
}

function caseHeader(kind: BenchmarkKind): string[] {
  return kind === "trigger"
    ? ["Case", "Should use the skill", "Before", "After", "Change"]
    : ["Case", "Before", "After", "Change"];
}

function caseCells(kind: BenchmarkKind, c: CaseChange): string[] {
  const should = kind === "trigger" ? [c.shouldInvoke ? "yes" : "no"] : [];
  return [c.caseId, ...should, tallyText(c.before), tallyText(c.after), CHANGE_LABELS[c.change]];
}

function caseTableIntro(kind: BenchmarkKind): string {
  return kind === "trigger"
    ? "Trials that behaved as expected, per case."
    : "With-skill trials that passed every check, per case.";
}

/** One side of an arm's figure: a dash when the run did not have the arm. */
function side(
  present: boolean,
  value: number | null,
  format: (value: number | null) => string,
): string {
  return present ? format(value) : "-";
}

function armMeasures(arm: ArmChange): Measure[] {
  const had = { before: arm.scored.before !== null, after: arm.scored.after !== null };
  const passed = (scored: number | null, count: number | null) =>
    scored === null ? "-" : fraction(count ?? 0, scored);
  const row = (
    label: string,
    value: Change,
    format: (value: number | null) => string,
    delta: (value: number | null) => string,
  ): Measure => [
    label,
    side(had.before, value.before, format),
    side(had.after, value.after, format),
    delta(value.delta),
  ];
  return [
    [
      "passed every check",
      passed(arm.scored.before, arm.passed.before),
      passed(arm.scored.after, arm.passed.after),
      points(arm.passRate.delta),
    ],
    row("mean share of checks passed", arm.meanScore, percent, points),
    row("mean wall time", arm.wallTimeMs, seconds, signedSeconds),
    row("mean tokens", arm.meanTotalTokens, whole, signedWhole),
    row("premium requests", arm.premiumRequests, premium, (v) => signedDecimal(v)),
  ];
}

function liftMeasure(execution: ExecutionComparison): Measure | null {
  const { before, after } = execution.baselineArm;
  if (before === null && after === null) return null;
  const { lift } = execution;
  if (before !== after || before === null) {
    return [
      "lift (the skill minus its baseline)",
      points(lift.before),
      points(lift.after),
      "not compared: different baselines",
    ];
  }
  return [
    `lift (${before === "previous_skill" ? "new minus previous" : "with minus without"})`,
    points(lift.before),
    points(lift.after),
    points(lift.delta),
  ];
}

function triggerMeasures(trigger: TriggerComparison): Measure[] {
  const row = (label: string, value: Change): Measure => [
    label,
    percent(value.before),
    percent(value.after),
    points(value.delta),
  ];
  return [
    ["candidate grading rule", trigger.rules.before, trigger.rules.after, "—"],
    row("precision", trigger.precision),
    row("recall", trigger.recall),
    row("specificity", trigger.specificity),
    row("F1", trigger.f1),
  ];
}

function confusionMeasures(trigger: TriggerComparison): Measure[] {
  const { before, after } = trigger.confusion;
  return (["TP", "FN", "FP", "TN"] as const).map((key) => [
    key,
    String(before[key]),
    String(after[key]),
    signedWhole(after[key] - before[key]),
  ]);
}

function falsePositiveSentence(trigger: TriggerComparison): string {
  const { before, after } = trigger.falsePositives;
  if (before.graded === 0 && after.graded === 0) {
    return "No shared case that should not use the skill was scored in both runs.";
  }
  return `On the shared cases that should not use the skill, it was used in ${before.invoked} of ${plural(before.graded, "trial")} before and ${after.invoked} of ${after.graded} after.`;
}

function costMeasures(comparison: BenchmarkComparison): Measure[] {
  const { cost } = comparison;
  const row = (label: string, value: Change): Measure => [
    label,
    premium(value.before),
    premium(value.after),
    signedDecimal(value.delta),
  ];
  const optional = (value: Change) => value.before !== null || value.after !== null;
  return [
    row("trials", cost.trials),
    ...(optional(cost.modelGrading) ? [row("model grading", cost.modelGrading)] : []),
    ...(optional(cost.blindComparison) ? [row("blind comparison", cost.blindComparison)] : []),
    ...(cost.tasteJudge === undefined ? [] : [tasteJudgeRow(comparison, cost.tasteJudge)]),
    ...(cost.total === undefined ? [] : [row("total", cost.total)]),
  ];
}

/** A run judged by human review, or without taste checks, has no judge sessions to report. */
function tasteJudgeRow(comparison: BenchmarkComparison, value: Change): Measure {
  const side = (side: "before" | "after") => {
    const mode = comparison.taste?.[side]?.mode;
    if (value[side] !== null || mode === "ai") return premium(value[side]);
    return mode === "human" ? "none (human review)" : "none (no taste checks)";
  };
  return ["taste judge", side("before"), side("after"), signedDecimal(value.delta)];
}

const TASTE_CHANGE_LABELS: Record<TasteChangeKind, string> = {
  regression: "worse",
  better: "better",
  same: "same",
  unknown: "unknown",
};

const TASTE_CHANGE_TONES: Record<TasteChangeKind, "good" | "bad" | "warn" | "plain"> = {
  regression: "bad",
  better: "good",
  same: "plain",
  unknown: "warn",
};

const TASTE_INTRO =
  "Each shared case's with-skill outputs, grouped by verdict rather than matched by trial. Worse means a smaller share of outputs is approved than before; unknown means an output on either side has no known verdict, which is not a regression.";

function tasteSideText(side: TasteSide | null): string {
  if (side === null) return "no taste checks";
  if (side.mode === "human") return "human review";
  const states =
    side.certainty === null ? "" : `; certainty ${certaintyStatesText(side.certainty.states)}`;
  return `AI judge ${side.model ?? "unknown"}${states}`;
}

function tasteMeasures(taste: TasteComparison): Measure[] {
  const counts = (side: TasteSide | null) => (side === null ? "-" : tasteCountsText(side.totals));
  return [
    ["judge", tasteSideText(taste.before), tasteSideText(taste.after), ""],
    ["all taste outputs", counts(taste.before), counts(taste.after), ""],
  ];
}

function tasteChangeText(c: TasteCaseChange): string {
  return c.change === "unknown"
    ? `unknown (${c.unknownBecause.join(", ")})`
    : TASTE_CHANGE_LABELS[c.change];
}

function tasteCaseCells(c: TasteCaseChange): string[] {
  return [
    c.caseId,
    c.checkId,
    tasteCountsText(c.before),
    tasteCountsText(c.after),
    tasteChangeText(c),
  ];
}

const TASTE_CASE_HEADER = ["Case", "Check", "Before (with skill)", "After (with skill)", "Change"];

/** Each run's own warnings, labelled with the run they belong to. */
function runCaveats(comparison: BenchmarkComparison): [string, string][] {
  return [
    ...comparison.before.caveats.map((text): [string, string] => ["before run", text]),
    ...comparison.after.caveats.map((text): [string, string] => ["after run", text]),
  ];
}

function hasCaveats(comparison: BenchmarkComparison): boolean {
  return (
    comparison.caveats.length > 0 ||
    comparison.before.caveats.length > 0 ||
    comparison.after.caveats.length > 0
  );
}

function sharedOf(comparison: BenchmarkComparison): {
  cases: CaseChange[];
  shared: SharedResult;
} | null {
  return comparison.execution ?? comparison.trigger;
}

// Console

function consoleSkill(report: CompareReport): string[] {
  const { skill } = report.comparison;
  const files =
    "problem" in report.files
      ? [`  the files could not be compared: ${oneLine(report.files.problem, 400)}`]
      : [
          `  ${diffSummary(report.files)}`,
          ...diffStatLines(report.files).map((line) => `  ${line}`),
        ];
  const description = skill.description.changed
    ? [
        `  description before: ${oneLine(skill.description.before ?? "none", 600)}`,
        `  description after:  ${oneLine(skill.description.after ?? "none", 600)}`,
      ]
    : [`  description (unchanged): ${oneLine(skill.description.after ?? "none", 600)}`];
  return ["", "What changed in the skill", ...files, ...description];
}

function consoleCases(kind: BenchmarkKind, cases: readonly CaseChange[], shared: SharedResult) {
  const header = caseHeader(kind).map((cell) =>
    cell === "Should use the skill" ? "SHOULD" : cell.toUpperCase(),
  );
  return [
    `  ${sharedSentence(kind, shared)}`,
    ...groups(kind, shared).map(([label, ids]) => `  ${label}: ${oneLine(ids.join(", "), 600)}`),
    "",
    `  ${caseTableIntro(kind)}`,
    columns([header, ...cases.map((c) => caseCells(kind, c).map((cell) => oneLine(cell, 60)))]),
    ...taskChanges(cases).map(([id, why]) => `  ${oneLine(id, 60)} is not compared: ${why}`),
  ];
}

function consoleMeasures(rows: readonly Measure[], first = "MEASURE"): string {
  return columns([[first, "BEFORE", "AFTER", "CHANGE"], ...rows]);
}

function consoleResults(comparison: BenchmarkComparison): string[] {
  const lines = ["", "Results (only cases that are the same task in both runs)"];
  const found = sharedOf(comparison);
  if (found !== null) lines.push(...consoleCases(comparison.kind, found.cases, found.shared));
  const { execution, trigger } = comparison;
  if (execution !== null) {
    const rows: string[][] = execution.arms.flatMap((arm) =>
      armMeasures(arm).map((measure, index) => [index === 0 ? armLabel(arm.arm) : "", ...measure]),
    );
    const lift = liftMeasure(execution);
    lines.push(
      "",
      "By arm (every case each run had)",
      columns([
        ["ARM", "MEASURE", "BEFORE", "AFTER", "CHANGE"],
        ...rows,
        ...(lift === null ? [] : [["", ...lift]]),
      ]),
    );
  }
  if (trigger !== null) {
    lines.push(
      "",
      "Trigger rates (every case each run had)",
      consoleMeasures(triggerMeasures(trigger)),
      `  confusion before: ${confusionLine(trigger.confusion.before)}`,
      `  confusion after:  ${confusionLine(trigger.confusion.after)}`,
      `  ${falsePositiveSentence(trigger)}`,
    );
  }
  if (comparison.taste !== undefined) {
    const { taste } = comparison;
    lines.push(
      "",
      "Taste (shared cases)",
      consoleMeasures(
        tasteMeasures(taste).map((row) => row.map((cell) => oneLine(cell, 120)) as Measure),
      ),
    );
    if (taste.withheld !== null) {
      lines.push(`  not compared: ${oneLine(taste.withheld, 400)}`);
    } else if (taste.cases.length > 0) {
      lines.push(
        `  ${TASTE_INTRO}`,
        columns([
          TASTE_CASE_HEADER.map((cell) => cell.toUpperCase()),
          ...taste.cases.map((c) => tasteCaseCells(c).map((cell) => oneLine(cell, 80))),
        ]),
      );
    }
  }
  return lines;
}

function confusionLine(matrix: TriggerComparison["confusion"]["before"]): string {
  return `TP ${matrix.TP}  FN ${matrix.FN}  FP ${matrix.FP}  TN ${matrix.TN}`;
}

/** The comparison as terminal text: observed counts side by side, never one combined score. */
export function renderCompareConsole(
  report: CompareReport,
  options: CompareConsoleOptions = {},
): string {
  const { comparison } = report;
  const lines = [oneLine(title(comparison), 200)];
  if (hasCaveats(comparison)) {
    lines.push(
      "",
      "Read this first",
      ...comparison.caveats.map(
        (c) => `  ${c.severity === "warning" ? "!" : "-"} ${oneLine(c.message, 600)}`,
      ),
      ...runCaveats(comparison).map(([run, text]) => `  ! ${run}: ${oneLine(text, 600)}`),
    );
  }
  lines.push(
    "",
    "The two runs",
    columns([
      ["", "BEFORE", "AFTER"],
      ...runRows(comparison).map(([label, a, b]) => [label, oneLine(a, 120), oneLine(b, 120)]),
    ]),
    ...consoleSkill(report),
    ...consoleResults(comparison),
    "",
    "Six separate questions (not combined into one score)",
    ...comparison.axes.flatMap((axis) => [
      `  ${oneLine(axis.question)}`,
      `    before: ${oneLine(axis.before, 600)}`,
      `    after:  ${oneLine(axis.after, 600)}`,
    ]),
    "",
    "Premium requests (as each runtime reported them)",
    consoleMeasures(costMeasures(comparison), "FOR"),
    "",
    oneLine(comparison.statisticsNote, 800),
  );
  if (options.files) {
    lines.push(
      "",
      "Comparison",
      columns([
        ["open in a browser", showControls(options.files.html)],
        ["markdown", showControls(options.files.markdown)],
        ["data", showControls(options.files.json)],
      ]),
    );
  }
  return `${lines.join("\n")}\n`;
}

// Markdown

function markdownMeasures(rows: readonly Measure[], first = "Measure"): string {
  return table(
    [first, "Before", "After", "Change"],
    rows.map((row) => row.map((cell) => esc(cell, 300))),
  );
}

function markdownSkill(report: CompareReport): string[] {
  const { skill } = report.comparison;
  const lines = ["## What changed in the skill", ""];
  if ("problem" in report.files) {
    lines.push(`The files could not be compared: ${esc(report.files.problem, 600)}`);
  } else {
    lines.push(esc(diffSummary(report.files), 300));
    const changes = report.files.changes;
    if (changes.length > 0) {
      lines.push(
        "",
        table(
          ["File", "Change", "Note"],
          changes.map((c) => [
            code(c.path, 300),
            c.status,
            c.toolSide ? "evals: never shown to the model" : "",
          ]),
        ),
        "",
        "The line-by-line difference is in compare.html.",
      );
    }
  }
  const text = (value: string | null) => (value === null ? "_none_" : esc(value, 2000));
  lines.push("", "### Description", "");
  lines.push(
    skill.description.changed
      ? table(
          ["Before", "After"],
          [[text(skill.description.before), text(skill.description.after)]],
        )
      : `Unchanged: ${text(skill.description.after)}`,
  );
  return lines;
}

function markdownResults(comparison: BenchmarkComparison): string[] {
  const { kind, execution, trigger } = comparison;
  const lines = [
    "## Results",
    "",
    "Only cases that are the same task in both runs are compared.",
    "",
  ];
  const found = sharedOf(comparison);
  if (found !== null) {
    lines.push(esc(sharedSentence(kind, found.shared), 600), "");
    const listed = groups(kind, found.shared);
    if (listed.length > 0) {
      lines.push(
        ...listed.map(([label, ids]) => `- ${esc(label)}: ${ids.map((id) => code(id)).join(", ")}`),
        "",
      );
    }
    lines.push(
      "### Cases",
      "",
      caseTableIntro(kind),
      "",
      table(
        [...caseHeader(kind), "Prompt"],
        found.cases.map((c) => {
          const [id = "", ...rest] = caseCells(kind, c);
          return [code(id, 80), ...rest.map((cell) => esc(cell)), esc(c.prompt, 160)];
        }),
      ),
    );
    const changed = taskChanges(found.cases);
    if (changed.length > 0) {
      lines.push(
        "",
        ...changed.map(([id, why]) => `- ${code(id, 80)} is not compared: ${esc(why, 300)}`),
      );
    }
  }
  if (execution !== null) {
    const rows = execution.arms.flatMap((arm) =>
      armMeasures(arm).map((measure, index) => [
        index === 0 ? armLabel(arm.arm) : "",
        ...measure.map((cell) => esc(cell, 300)),
      ]),
    );
    const lift = liftMeasure(execution);
    lines.push(
      "",
      "### By arm",
      "",
      "Every case each run had; when the suites differ, the cases above are the fair comparison.",
      "",
      table(
        ["Arm", "Measure", "Before", "After", "Change"],
        [...rows, ...(lift === null ? [] : [["", ...lift.map((cell) => esc(cell, 300))]])],
      ),
    );
  }
  if (trigger !== null) {
    lines.push(
      "",
      "### Trigger rates",
      "",
      "Every case each run had.",
      "",
      markdownMeasures(triggerMeasures(trigger)),
      "",
      markdownMeasures(confusionMeasures(trigger), "Outcome"),
      "",
      esc(falsePositiveSentence(trigger), 600),
    );
  }
  if (comparison.taste !== undefined) {
    const { taste } = comparison;
    lines.push("", "### Taste", "", markdownMeasures(tasteMeasures(taste)));
    if (taste.withheld !== null) {
      lines.push("", `Not compared: ${esc(taste.withheld, 600)}.`);
    } else if (taste.cases.length > 0) {
      lines.push(
        "",
        TASTE_INTRO,
        "",
        table(
          TASTE_CASE_HEADER,
          taste.cases.map((c) => {
            const [id = "", check = "", ...rest] = tasteCaseCells(c);
            return [code(id, 80), code(check, 80), ...rest.map((cell) => esc(cell, 300))];
          }),
        ),
      );
    }
  }
  return lines;
}

/** The comparison as Markdown; every value from either run is escaped. */
export function renderCompareMarkdown(report: CompareReport): string {
  const { comparison } = report;
  const lines = [
    `# Skillforge comparison: ${esc(skillNames(comparison))}`,
    "",
    `${KIND_PLURAL[comparison.kind].replace(/^two/, "Two")}: ${code(comparison.before.benchmarkId)} before and ${code(comparison.after.benchmarkId)} after. Generated ${esc(comparison.generatedAt)}.`,
    "",
  ];
  if (hasCaveats(comparison)) {
    lines.push(
      "## Read this first",
      "",
      ...comparison.caveats.map(
        (c) => `- **${c.severity === "warning" ? "Warning" : "Note"}:** ${esc(c.message, 800)}`,
      ),
      ...runCaveats(comparison).map(([run, text]) => `- **Warning (${run}):** ${esc(text, 800)}`),
      "",
    );
  }
  lines.push(
    "## The two runs",
    "",
    table(
      ["", "Before", "After"],
      runRows(comparison).map(([label, a, b]) => [esc(label), esc(a, 300), esc(b, 300)]),
    ),
    "",
    ...markdownSkill(report),
    "",
    ...markdownResults(comparison),
    "",
    "## Six separate questions",
    "",
    "Answered for each run, not combined into one score.",
    "",
    table(
      ["Question", "Before", "After"],
      comparison.axes.map((axis) => [
        esc(axis.question, 300),
        esc(axis.before, 800),
        esc(axis.after, 800),
      ]),
    ),
    "",
    "## Premium requests",
    "",
    "As each runtime reported them.",
    "",
    markdownMeasures(costMeasures(comparison), "For"),
    "",
    "## About these numbers",
    "",
    esc(comparison.statisticsNote, 1200),
  );
  return `${lines.join("\n")}\n`;
}

// HTML

function htmlMeasures(rows: readonly Measure[], first = "Measure"): SafeHtml {
  return tableOf(
    [first, "Before", "After", "Change"],
    rows.map(([label, ...rest]) => [label.charAt(0).toUpperCase() + label.slice(1), ...rest]),
  );
}

function htmlSkill(report: CompareReport): SafeHtml {
  const { skill } = report.comparison;
  const description = (text: string | null): SafeHtml =>
    text === null ? html`<p class="muted">No description.</p>` : html`<pre>${text}</pre>`;
  let files: SafeHtml;
  if ("problem" in report.files) {
    files = html`<div class="notice"><strong>Warning:</strong> the files could not be compared: ${report.files.problem}</div>`;
  } else {
    const diff = report.files;
    const { lines, hidden } = diffPatchLines(diff, MAX_VERSION_DIFF_LINES);
    files = html`<p>${diffSummary(diff)}</p>${
      diff.identical
        ? null
        : html`<pre>${diffStatLines(diff).join("\n")}</pre>
<details><summary>Line-by-line difference</summary><pre class="diff">${joinHtml(lines.map(diffLine), "\n")}</pre>${
            hidden > 0
              ? html`<p class="muted">${plural(hidden, "more line")} not shown. ${C("skillforge diff <before-snapshot> <after-snapshot>")} prints the whole difference.</p>`
              : null
          }</details>`
    }`;
  }
  return html`<h2 id="skill">What changed in the skill</h2>
<p class="muted">Each run keeps the copy of the skill it tested, in its ${C("candidate.snapshot")} folder; these are compared.</p>
<h3>Files</h3>
${files}
<h3>Description</h3>
${
  skill.description.changed
    ? tableOf(
        ["Before", "After"],
        [[description(skill.description.before), description(skill.description.after)]],
      )
    : html`<p>The description is unchanged.</p>${description(skill.description.after)}`
}`;
}

function htmlCases(
  kind: BenchmarkKind,
  cases: readonly CaseChange[],
  shared: SharedResult,
): SafeHtml {
  const listed = groups(kind, shared);
  const changed = taskChanges(cases);
  return html`<p>${sharedSentence(kind, shared)}</p>
${
  listed.length === 0
    ? null
    : html`<ul>${listed.map(
        ([label, ids]) => html`<li>${label}: ${joinHtml(ids.map(C), ", ")}</li>`,
      )}</ul>`
}
<h3>Cases</h3>
<p class="muted">${caseTableIntro(kind)}</p>
${tableOf(
  [...caseHeader(kind), "Prompt"],
  cases.map((c): Fragment[] => {
    const cells = caseCells(kind, c);
    const middle = cells.slice(1, -1);
    return [
      C(c.caseId),
      ...middle,
      pill(CHANGE_LABELS[c.change], CHANGE_TONES[c.change]),
      c.prompt,
    ];
  }),
)}
${
  changed.length === 0
    ? null
    : html`<ul>${changed.map(([id, why]) => html`<li>${C(id)} is not compared: ${why}.</li>`)}</ul>`
}`;
}

function htmlResults(comparison: BenchmarkComparison): SafeHtml {
  const { kind, execution, trigger } = comparison;
  const found = sharedOf(comparison);
  const arms =
    execution === null
      ? null
      : (() => {
          const rows: Fragment[][] = execution.arms.flatMap((arm) =>
            armMeasures(arm).map((measure, index) => [
              index === 0 ? armLabel(arm.arm) : "",
              ...measure,
            ]),
          );
          const lift = liftMeasure(execution);
          return html`<h3>By arm</h3>
<p class="muted">Every case each run had; when the suites differ, the cases above are the fair comparison.</p>
${tableOf(["Arm", "Measure", "Before", "After", "Change"], [...rows, ...(lift === null ? [] : [["", ...lift]])])}`;
        })();
  const rates =
    trigger === null
      ? null
      : html`<h3>Trigger rates</h3>
<p class="muted">Every case each run had.</p>
${htmlMeasures(triggerMeasures(trigger))}
${htmlMeasures(confusionMeasures(trigger), "Outcome")}
<p>${falsePositiveSentence(trigger)}</p>`;
  const taste = comparison.taste;
  const tasteHtml =
    taste === undefined
      ? null
      : html`<h3>Taste</h3>
${htmlMeasures(tasteMeasures(taste))}
${
  taste.withheld !== null
    ? html`<p>Not compared: ${taste.withheld}.</p>`
    : taste.cases.length === 0
      ? null
      : html`<p class="muted">${TASTE_INTRO}</p>
${tableOf(
  TASTE_CASE_HEADER,
  taste.cases.map((c): Fragment[] => {
    const [, , before = "", after = "", text = ""] = tasteCaseCells(c);
    return [C(c.caseId), C(c.checkId), before, after, pill(text, TASTE_CHANGE_TONES[c.change])];
  }),
)}`
}`;
  return html`<h2 id="results">Results</h2>
<p class="muted">Only cases that are the same task in both runs are compared.</p>
${found === null ? null : htmlCases(kind, found.cases, found.shared)}
${arms}
${rates}${tasteHtml}`;
}

/** The comparison as one self-contained page: no script, no external request, every value escaped. */
export function renderCompareHtml(report: CompareReport): string {
  const { comparison } = report;
  const caveats = hasCaveats(comparison)
    ? html`<h2 id="caveats">Read this first</h2>
${comparison.caveats.map(
  (c) =>
    html`<div class="${c.severity === "warning" ? "notice" : "notice info"}"><strong>${c.severity === "warning" ? "Warning" : "Note"}:</strong> ${c.message}</div>`,
)}
${runCaveats(comparison).map(
  ([run, text]) => html`<div class="notice"><strong>Warning (${run}):</strong> ${text}</div>`,
)}`
    : null;
  const body = html`
<h1>${title(comparison)}</h1>
<p class="muted">${C(comparison.before.benchmarkId)} before and ${C(comparison.after.benchmarkId)} after. Generated ${comparison.generatedAt}.</p>
${caveats}
<h2 id="runs">The two runs</h2>
${tableOf(
  ["", "Before", "After"],
  runRows(comparison).map(([label, a, b]) => [
    label.charAt(0).toUpperCase() + label.slice(1),
    a,
    b,
  ]),
)}
${htmlSkill(report)}
${htmlResults(comparison)}
<h2 id="questions">Six separate questions</h2>
<p class="muted">Answered for each run, not combined into one score.</p>
${tableOf(
  ["Question", "Before", "After"],
  comparison.axes.map((axis) => [axis.question, axis.before, axis.after]),
)}
<h2 id="cost">Premium requests</h2>
<p class="muted">As each runtime reported them.</p>
${htmlMeasures(costMeasures(comparison), "For")}
<h2 id="about">About these numbers</h2>
<p>${comparison.statisticsNote}</p>
<p class="muted">Derived from the two benchmark folders by ${C("skillforge compare")}, which never changes them.</p>`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${raw(COMPARE_CONTENT_SECURITY_POLICY)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Skillforge comparison ${comparison.before.benchmarkId} and ${comparison.after.benchmarkId}</title>
<style>${raw(STYLE)}</style>
</head>
<body>
<main>${body}</main>
</body>
</html>
`.value;
}
