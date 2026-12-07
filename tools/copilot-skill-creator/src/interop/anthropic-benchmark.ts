/**
 * A finished evaluation in the layout of Anthropic's skill-creator benchmarks: one folder per eval,
 * configuration and run, each with the grading.json and timing.json its aggregator and viewer read,
 * and a benchmark.json and benchmark.md that summarize them as aggregate_benchmark.py would. Pinned
 * to anthropics/claude-plugins-official a2e251d9 (plugins/skill-creator/skills/skill-creator).
 *
 * Modified from `calculate_stats` and `generate_markdown` in that aggregate_benchmark.py, which is
 * licensed under the Apache License, Version 2.0: rewritten in TypeScript, reading skillforge's
 * run records, with Markdown changes of its own. See NOTICE.md.
 */
import type { TrialResult } from "../evals/analytics.ts";
import { esc } from "../reporting/markdown.ts";
import { ARMS, type Arm, type Comparison, type Manifest } from "../schemas/run.ts";
import type { ExecutionCase, Suite } from "../schemas/suite.ts";
import type { Diagnostic } from "../skills/frontmatter.ts";
import { plural } from "../utils/text.ts";
import { expectationsOf, exportNumbers, leaveOutTaste } from "./anthropic.ts";

export interface BenchmarkExportInput {
  manifest: Manifest;
  suite: Suite;
  /** The recorded trials, as `readBenchmark` returns them. */
  trials: readonly TrialResult[];
  comparisons: readonly Comparison[];
  /** Trial folders that have no `run.json`. */
  interrupted: readonly string[];
  /** What reading the benchmark folder warned about. */
  warnings: readonly string[];
  /** Where the skill the runs used lies, as benchmark.json gives it. */
  skillPath: string;
}

export interface AnthropicEvalMetadata {
  eval_id: number;
  eval_name: string;
  prompt: string;
  assertions: string[];
}

export interface AnthropicExpectation {
  text: string;
  passed: boolean;
  evidence: string;
}

export interface AnthropicGrading {
  expectations: AnthropicExpectation[];
  summary: { passed: number; failed: number; total: number; pass_rate: number };
  execution_metrics: {
    tool_calls: Record<string, number>;
    total_tool_calls: number;
    errors_encountered: number;
  };
  user_notes_summary: { uncertainties: string[]; needs_review: string[]; workarounds: string[] };
}

export interface AnthropicTiming {
  /** Absent when the runtime did not report a count. */
  total_tokens?: number;
  duration_ms: number;
  total_duration_seconds: number;
}

export interface AnthropicRun {
  eval_id: number;
  eval_name: string;
  configuration: Arm;
  run_number: number;
  result: {
    pass_rate: number;
    passed: number;
    failed: number;
    total: number;
    time_seconds: number;
    tokens: number;
    tool_calls: number;
    errors: number;
  };
  expectations: AnthropicExpectation[];
  notes: string[];
}

export interface AnthropicStats {
  mean: number;
  stddev: number;
  min: number;
  max: number;
}

export interface AnthropicConfigurationSummary {
  pass_rate: AnthropicStats;
  time_seconds: AnthropicStats;
  tokens: AnthropicStats;
}

export type AnthropicRunSummary = Partial<Record<Arm, AnthropicConfigurationSummary>> & {
  /** The first configuration's means less the second's; present only when there are two. */
  delta?: { pass_rate: string; time_seconds: string; tokens: string };
};

export interface AnthropicBenchmarkMetadata {
  skill_name: string;
  skill_path: string;
  executor_model: string;
  analyzer_model: string;
  timestamp: string;
  evals_run: number[];
  runs_per_configuration: number;
}

export interface AnthropicBenchmark {
  metadata: AnthropicBenchmarkMetadata;
  runs: AnthropicRun[];
  run_summary: AnthropicRunSummary;
  notes: string[];
}

export interface PlannedEval {
  number: number;
  /** Relative to the export folder. */
  folder: string;
  metadata: AnthropicEvalMetadata;
}

export interface PlannedRun {
  /** Relative to the export folder, with forward slashes. */
  folder: string;
  evalNumber: number;
  arm: Arm;
  trial: number;
  /** The trial as recorded, so the writer can find its saved outputs. */
  source: TrialResult;
  metadata: AnthropicEvalMetadata;
  grading: AnthropicGrading;
  timing: AnthropicTiming;
  entry: AnthropicRun;
}

/** A recorded trial the export leaves out, because it was not scored. */
export interface LeftOutRun {
  evalId: string;
  eval: number;
  configuration: Arm;
  run: number;
  reason: string;
}

export interface AnthropicBenchmarkPlan {
  /** Only the evals that have a run to export, by number. */
  evals: PlannedEval[];
  /** The skill's configuration first, then by eval number and run. */
  runs: PlannedRun[];
  leftOut: LeftOutRun[];
  /** The configurations that have a run to export, the skill's first. */
  configurations: Arm[];
  metadata: AnthropicBenchmarkMetadata;
  notes: string[];
  diagnostics: Diagnostic[];
}

/**
 * `format(value, f".{digits}f")` as Python writes it: the exact binary value rounded half to even,
 * so 0.125 gives "0.12" where JavaScript's toFixed gives "0.13". `plus` is Python's "+" flag.
 */
export function pythonFormat(value: number, digits: number, plus = false): string {
  const negative = value < 0 || Object.is(value, -0);
  const sign = negative ? "-" : plus ? "+" : "";
  if (Number.isNaN(value)) return `${plus ? "+" : ""}nan`;
  if (!Number.isFinite(value)) return `${sign}inf`;
  const magnitude = Math.abs(value);
  // Below 1e21 a double has fewer than 100 decimals that are not 0 where a tie could fall; above
  // it every double is a whole number.
  const [whole = "0", fraction = ""] =
    magnitude < 1e21 ? magnitude.toFixed(100).split(".") : [BigInt(magnitude).toString(), ""];
  const kept = BigInt(whole + fraction.slice(0, digits).padEnd(digits, "0"));
  const rest = fraction.slice(digits);
  const first = rest.charAt(0);
  const up = first > "5" || (first === "5" && (/[1-9]/.test(rest.slice(1)) || kept % 2n === 1n));
  const text = (up ? kept + 1n : kept).toString().padStart(digits + 1, "0");
  return `${sign}${digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`}`;
}

/** Python's `round(value, digits)` for a float. */
export function pythonRound(value: number, digits: number): number {
  return Number.isFinite(value) ? Number(pythonFormat(value, digits)) : value;
}

/** Whether Python reads the number back as an int from the JSON that JSON.stringify writes. */
const isJsonInt = (value: number): boolean => Number.isInteger(value) && Math.abs(value) < 1e21;

/**
 * Python's `sum()`, as CPython 3.12 and later compute it: ints add exactly until the first float,
 * after which floats add with Neumaier's compensation and any later int adds plainly.
 */
function pythonSum(values: readonly number[], isInt: (value: number) => boolean): number {
  let index = 0;
  let total = 0;
  while (index < values.length && isInt(values[index] ?? 0)) total += values[index++] ?? 0;
  if (index === values.length) return total;
  total += values[index++] ?? 0;
  let compensation = 0;
  for (; index < values.length; index += 1) {
    const value = values[index] ?? 0;
    if (isInt(value)) {
      total += value;
      continue;
    }
    const next = total + value;
    compensation +=
      Math.abs(total) >= Math.abs(value) ? total - next + value : value - next + total;
    total = next;
  }
  return compensation !== 0 && Number.isFinite(compensation) ? total + compensation : total;
}

/**
 * `calculate_stats` from aggregate_benchmark.py, for values written to JSON and read back: the
 * sample standard deviation, and every figure rounded to four places as Python rounds. Exact for
 * the values an export holds; it can differ in the last place for sums above 2^53, which Python
 * adds exactly as ints, and on Windows, where Python squares with a pow() that is sometimes one
 * unit off, which the rounding hides unless it falls on a tie.
 */
export function pythonStats(values: readonly number[]): AnthropicStats {
  if (values.length === 0) return { mean: 0, stddev: 0, min: 0, max: 0 };
  const n = values.length;
  const mean = pythonSum(values, isJsonInt) / n;
  const squares = values.map((value) => (value - mean) * (value - mean));
  const stddev = n > 1 ? Math.sqrt(pythonSum(squares, () => false) / (n - 1)) : 0;
  return {
    mean: pythonRound(mean, 4),
    stddev: pythonRound(stddev, 4),
    min: pythonRound(Math.min(...values), 4),
    max: pythonRound(Math.max(...values), 4),
  };
}

const PASS_RATE_NOTE =
  "pass_rate is the share of a run's expectations that passed, as in Anthropic's benchmarks, so its mean is skillforge's mean score; skillforge's own pass rate is the share of runs in which every check passed.";

const BLIND_NOTE =
  "The blind comparisons are not exported: Anthropic's comparison.json scores each output against a rubric, which skillforge's comparator does not. skillforge's own report shows them.";

const OLD_SKILL_NOTE =
  "Anthropic's aggregate_benchmark.py takes the configurations in alphabetical order, so aggregating these runs again puts previous_skill first and reverses the sign of every delta.";

/**
 * Anthropic's viewer puts evidence in a double-quoted title attribute without escaping quotes, so
 * a quote in it could add attributes to the page. A closing curly quote reads the same.
 */
const attributeSafe = (text: string): string => text.replaceAll('"', "\u201d");

const byPythonName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The reason a trial is not scored, or null when it is. */
function leftOutReason(trial: TrialResult, testCase: ExecutionCase): string | null {
  const { run, grading } = trial;
  if (!run.validForScoring) {
    return run.invalidReasons.length > 0
      ? run.invalidReasons.join("; ")
      : "the run was not valid for scoring";
  }
  if (grading.kind !== "execution") return grading.skippedReason ?? "it was not graded";
  // A taste check is left out of the export, so only the other checks need results: a pending
  // human verdict or an unverified judge leaves them all recorded.
  const tasteOnlyMissing =
    grading.taste !== undefined &&
    !grading.graded &&
    untasted(grading.assertions).length === expectationsOf(testCase).length;
  if (!tasteOnlyMissing && (!grading.graded || grading.passed === null)) {
    return grading.skippedReason ?? "it was not graded";
  }
  return null;
}

function untasted<Result extends { type: string }>(results: readonly Result[]): Result[] {
  return results.filter((result) => result.type !== "taste");
}

/**
 * A warning as the export writes it. Taste warnings can quote the judge's free-text reasoning or
 * human-taste details, which may paraphrase private examples, so each becomes a fixed sentence.
 * A judge warning keeps only what came before it (a trial's id).
 */
export function exportedWarning(warning: string): string {
  const judge = /judge unverified \(([a-z-]+)\)/.exec(warning);
  if (judge !== null) return `${warning.slice(0, judge.index)}taste judge unverified (${judge[1]})`;
  if (/human taste/i.test(warning)) return "human taste pending; see the skillforge report";
  return warning;
}
/** Plans the export of an evaluation: what each file holds, and what is left out and why. */
export function planAnthropicBenchmark(input: BenchmarkExportInput): AnthropicBenchmarkPlan {
  const { manifest } = input;
  const diagnostics: Diagnostic[] = [];
  const executions = input.suite.cases.filter((c): c is ExecutionCase => c.kind === "execution");
  leaveOutTaste(executions, diagnostics);
  const numbers = exportNumbers(executions, diagnostics);
  const evalsById = new Map(
    executions.map((testCase, index) => {
      const number = numbers[index] ?? index + 1;
      const metadata: AnthropicEvalMetadata = {
        eval_id: number,
        eval_name: testCase.id,
        prompt: testCase.prompt,
        assertions: expectationsOf(testCase).map((expectation) => expectation.text),
      };
      return [testCase.id, { testCase, number, folder: `eval-${number}`, metadata }];
    }),
  );

  const runs: PlannedRun[] = [];
  const leftOut: LeftOutRun[] = [];
  for (const trial of input.trials) {
    const target = evalsById.get(trial.run.evalId);
    const { run, grading } = trial;
    if (target === undefined) continue;
    const reason = leftOutReason(trial, target.testCase);
    if (reason !== null || grading.kind !== "execution") {
      leftOut.push({
        evalId: run.evalId,
        eval: target.number,
        configuration: run.arm,
        run: run.trial,
        reason: (reason ?? "it was not graded").replace(/\.$/, ""),
      });
      continue;
    }
    const texts = new Map(expectationsOf(target.testCase).map((e) => [e.key, e.text]));
    const checks = untasted(grading.assertions);
    const expectations = checks.map((assertion) => ({
      text: texts.get(assertion.id) ?? `The check ${JSON.stringify(assertion.id)} passes.`,
      passed: assertion.passed,
      evidence: attributeSafe(assertion.message),
    }));
    const tasted = checks.length !== grading.assertions.length || grading.taste !== undefined;
    const passed = tasted ? checks.filter((check) => check.passed).length : grading.passedCount;
    const total = tasted ? checks.length : grading.totalCount;
    const passRate = pythonRound(total === 0 ? (grading.passed ? 1 : 0) : passed / total, 4);
    const tokens = run.tokenUsage?.total ?? null;
    const seconds = run.wallTimeMs / 1000;
    const summary = { passed, failed: total - passed, total, pass_rate: passRate };
    runs.push({
      folder: `${target.folder}/${run.arm}/run-${run.trial}`,
      evalNumber: target.number,
      arm: run.arm,
      trial: run.trial,
      source: trial,
      metadata: target.metadata,
      grading: {
        expectations,
        summary,
        execution_metrics: {
          tool_calls: { ...run.toolCalls.byTool },
          total_tool_calls: run.toolCalls.total,
          errors_encountered: run.errors.length,
        },
        user_notes_summary: {
          uncertainties: [],
          needs_review: run.warnings.map(exportedWarning),
          workarounds: [],
        },
      },
      timing: {
        ...(tokens === null ? {} : { total_tokens: tokens }),
        duration_ms: Math.round(run.wallTimeMs),
        total_duration_seconds: seconds,
      },
      entry: {
        eval_id: target.number,
        eval_name: target.testCase.id,
        configuration: run.arm,
        run_number: run.trial,
        result: {
          pass_rate: passRate,
          passed,
          failed: total - passed,
          total,
          time_seconds: seconds,
          tokens: tokens ?? 0,
          tool_calls: run.toolCalls.total,
          errors: run.errors.length,
        },
        expectations,
        notes: run.warnings.map(exportedWarning),
      },
    });
  }
  const armOrder = (arm: Arm): number => ARMS.indexOf(arm);
  runs.sort(
    (a, b) => armOrder(a.arm) - armOrder(b.arm) || a.evalNumber - b.evalNumber || a.trial - b.trial,
  );
  leftOut.sort(
    (a, b) =>
      a.eval - b.eval || armOrder(a.configuration) - armOrder(b.configuration) || a.run - b.run,
  );

  const exported = new Set(runs.map((run) => run.evalNumber));
  const evals = [...evalsById.values()]
    .filter((item) => exported.has(item.number))
    .sort((a, b) => a.number - b.number)
    .map(({ number, folder, metadata }) => ({ number, folder, metadata }));
  const configurations = ARMS.filter((arm) => runs.some((run) => run.arm === arm));

  const notes = [PASS_RATE_NOTE];
  notes.push(
    manifest.modelGrading === undefined
      ? "Every expectation was checked by skillforge from the output files; no model judged them."
      : `Rubric criteria were judged by ${manifest.modelGrading.model}, in grading sessions of their own; every other expectation was checked by skillforge from the output files.`,
  );
  if (manifest.activationMode === "forced") {
    notes.push(
      `Every run that was offered a skill had it injected, as /${manifest.skill.name} would, so these runs do not show whether the model would choose the skill on its own.`,
    );
  }
  if (input.trials.length < manifest.plan.length) {
    notes.push(
      `The benchmark did not finish: ${input.trials.length} of ${manifest.plan.length} planned trials were recorded.`,
    );
  }
  if (input.interrupted.length > 0) {
    notes.push(
      `${plural(input.interrupted.length, "trial")} started but never finished: ${input.interrupted.join(", ")}.`,
    );
  }
  notes.push(...input.warnings.map(exportedWarning));
  for (const run of leftOut) {
    notes.push(
      `Eval ${run.eval} (${JSON.stringify(run.evalId)}), ${run.configuration}, run ${run.run} is left out: ${run.reason}.`,
    );
  }
  const uncounted = runs.filter((run) => run.timing.total_tokens === undefined).length;
  if (uncounted > 0) {
    notes.push(
      `${plural(uncounted, "run")} did not report a token count; ${uncounted === 1 ? "it counts" : "they count"} as 0 tokens in run_summary, as Anthropic's aggregator counts them.`,
    );
  }
  if (input.comparisons.length > 0 || manifest.blindComparison !== undefined) {
    notes.push(BLIND_NOTE);
  }
  if (configurations.length === 2 && configurations.includes("previous_skill")) {
    notes.push(OLD_SKILL_NOTE);
  }

  return {
    evals,
    runs,
    leftOut,
    configurations,
    metadata: {
      skill_name: manifest.skill.name,
      skill_path: input.skillPath,
      executor_model: manifest.model,
      analyzer_model: "none",
      timestamp: new Date(manifest.createdAt).toISOString().replace(/\.\d{3}Z$/, "Z"),
      evals_run: evals.map((item) => item.number),
      runs_per_configuration: manifest.repeats,
    },
    notes,
    diagnostics,
  };
}

/**
 * The run summary as aggregate_benchmark.py computes it from the exported folders. Its statistics
 * take the runs in the order it reads them, by folder name, since that order changes the sums.
 */
function runSummaryOf(plan: AnthropicBenchmarkPlan): AnthropicRunSummary {
  const summary: AnthropicRunSummary = {};
  for (const arm of plan.configurations) {
    const runs = plan.runs
      .filter((run) => run.arm === arm)
      .sort(
        (a, b) =>
          byPythonName(`eval-${a.evalNumber}`, `eval-${b.evalNumber}`) ||
          byPythonName(`run-${a.trial}`, `run-${b.trial}`),
      )
      .map((run) => run.entry.result);
    summary[arm] = {
      pass_rate: pythonStats(runs.map((result) => result.pass_rate)),
      time_seconds: pythonStats(runs.map((result) => result.time_seconds)),
      tokens: pythonStats(runs.map((result) => result.tokens)),
    };
  }
  const [first, second] = plan.configurations;
  const a = first === undefined ? undefined : summary[first];
  const b = second === undefined ? undefined : summary[second];
  if (a !== undefined && b !== undefined && plan.configurations.length === 2) {
    summary.delta = {
      pass_rate: pythonFormat(a.pass_rate.mean - b.pass_rate.mean, 2, true),
      time_seconds: pythonFormat(a.time_seconds.mean - b.time_seconds.mean, 1, true),
      tokens: pythonFormat(a.tokens.mean - b.tokens.mean, 0, true),
    };
  }
  return summary;
}

/** benchmark.json, with the notes the writer added while copying outputs after the plan's own. */
export function anthropicBenchmarkOf(
  plan: AnthropicBenchmarkPlan,
  extraNotes: readonly string[] = [],
): AnthropicBenchmark {
  return {
    metadata: plan.metadata,
    runs: plan.runs.map((run) => run.entry),
    run_summary: runSummaryOf(plan),
    notes: [...plan.notes, ...extraNotes],
  };
}

const configurationLabel = (configuration: string): string =>
  configuration.replaceAll("_", " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

/** Anthropic's separator has fixed widths: one for the metric, two configurations, the delta. */
const CONFIGURATION_DASHES = ["------------", "---------------"];

/**
 * benchmark.md as `generate_markdown` in aggregate_benchmark.py writes it, but with a column only
 * for each configuration that ran and a delta only when there are two. Text is escaped Markdown.
 */
export function anthropicBenchmarkMarkdown(benchmark: AnthropicBenchmark): string {
  const { metadata, run_summary: summary } = benchmark;
  const configurations = Object.keys(summary).filter((key): key is Arm => key !== "delta");
  const columns = configurations.flatMap((arm) => {
    const stats = summary[arm];
    return stats === undefined ? [] : [stats];
  });
  const { delta } = summary;
  const row = (metric: string, cells: string[], change: string | undefined): string =>
    `| ${[metric, ...cells, ...(change === undefined ? [] : [change])].join(" | ")} |`;
  const lines = [
    `# Skill Benchmark: ${esc(metadata.skill_name)}`,
    "",
    `**Model**: ${esc(metadata.executor_model)}`,
    `**Date**: ${metadata.timestamp}`,
    `**Evals**: ${metadata.evals_run.join(", ")} (${metadata.runs_per_configuration} runs each per configuration)`,
    "",
    "## Summary",
    "",
    row(
      "Metric",
      configurations.map(configurationLabel),
      delta === undefined ? undefined : "Delta",
    ),
    `|${["--------", ...configurations.map((_, index) => CONFIGURATION_DASHES[index] ?? "---"), ...(delta === undefined ? [] : ["-------"])].join("|")}|`,
    row(
      "Pass Rate",
      columns.map(
        (s) =>
          `${pythonFormat(s.pass_rate.mean * 100, 0)}% ± ${pythonFormat(s.pass_rate.stddev * 100, 0)}%`,
      ),
      delta?.pass_rate,
    ),
    row(
      "Time",
      columns.map(
        (s) =>
          `${pythonFormat(s.time_seconds.mean, 1)}s ± ${pythonFormat(s.time_seconds.stddev, 1)}s`,
      ),
      delta === undefined ? undefined : `${delta.time_seconds}s`,
    ),
    row(
      "Tokens",
      columns.map((s) => `${pythonFormat(s.tokens.mean, 0)} ± ${pythonFormat(s.tokens.stddev, 0)}`),
      delta?.tokens,
    ),
  ];
  if (benchmark.notes.length > 0) {
    lines.push("", "## Notes", "", ...benchmark.notes.map((note) => `- ${esc(note, 2000)}`));
  }
  return `${lines.join("\n")}\n`;
}
