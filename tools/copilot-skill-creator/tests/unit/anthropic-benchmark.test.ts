import { describe, expect, it } from "vitest";
import type { TrialResult } from "../../src/evals/analytics.ts";
import { nativeToAnthropic } from "../../src/interop/anthropic.ts";
import {
  type AnthropicBenchmark,
  anthropicBenchmarkMarkdown,
  anthropicBenchmarkOf,
  type BenchmarkExportInput,
  planAnthropicBenchmark,
  pythonFormat,
  pythonRound,
} from "../../src/interop/anthropic-benchmark.ts";
import type { Arm } from "../../src/schemas/run.ts";
import type { ExecutionCase } from "../../src/schemas/suite.ts";
import { execTrial, makeManifest, makeSuite, planOf } from "../support/records.ts";
import { evalInput, plain, type RenderInput } from "../support/render-input.ts";

const SKILL_PATH = "../run/candidate.snapshot/demo-skill";

function inputOf(
  render: RenderInput,
  overrides: Partial<BenchmarkExportInput> = {},
): BenchmarkExportInput {
  return {
    manifest: render.manifest,
    suite: render.suite,
    trials: render.trials,
    comparisons: render.comparisons,
    interrupted: render.notes.interrupted,
    warnings: render.notes.warnings,
    skillPath: SKILL_PATH,
    ...overrides,
  };
}

const planOfInput = (render: RenderInput, overrides: Partial<BenchmarkExportInput> = {}) =>
  planAnthropicBenchmark(inputOf(render, overrides));

const clean = (arms?: readonly Arm[]) =>
  evalInput(plain, { clean: true, ...(arms ? { arms } : {}) });

/** A case named eval-3 with four checks, the expected artifact first, as the grader orders them. */
const FOUR_CHECKS: ExecutionCase = {
  id: "eval-3",
  kind: "execution",
  prompt: "Make the report.",
  tags: [],
  expectedArtifacts: ["report.json"],
  assertions: ["check-1", "check-2", "check-3"].map((id) => ({
    id,
    type: "file-exists" as const,
    path: "report.json",
  })),
};

interface Run {
  arm: Arm;
  trial: number;
  passedCount: number;
  wallTimeMs: number;
  tokens: number;
}

/** Two configurations whose means differ by exact binary ties, where Python and JS round apart. */
function tiedInput(): BenchmarkExportInput {
  const runs: Run[] = [
    { arm: "with_skill", trial: 1, passedCount: 2, wallTimeMs: 10_000, tokens: 1200 },
    { arm: "with_skill", trial: 2, passedCount: 3, wallTimeMs: 12_500, tokens: 1201 },
    { arm: "without_skill", trial: 1, passedCount: 2, wallTimeMs: 10_000, tokens: 1200 },
    { arm: "without_skill", trial: 2, passedCount: 2, wallTimeMs: 10_000, tokens: 1200 },
  ];
  const trials = runs.map((run) => {
    const result = execTrial({
      evalId: FOUR_CHECKS.id,
      arm: run.arm,
      trial: run.trial,
      totalCount: 4,
      passedCount: run.passedCount,
    });
    const usage = result.run.tokenUsage;
    return {
      ...result,
      run: {
        ...result.run,
        wallTimeMs: run.wallTimeMs,
        tokenUsage: usage === null ? null : { ...usage, total: run.tokens },
      },
    };
  });
  const manifest = makeManifest({
    repeats: 2,
    plan: planOf([FOUR_CHECKS], ["with_skill", "without_skill"], 2),
  });
  return {
    manifest,
    suite: makeSuite([FOUR_CHECKS]),
    trials,
    comparisons: [],
    interrupted: [],
    warnings: [],
    skillPath: SKILL_PATH,
  };
}

describe("Python's number formatting", () => {
  it.each<[number, number, string, string]>([
    [0.125, 2, "0.12", "+0.12"],
    [0.375, 2, "0.38", "+0.38"],
    [2.5, 0, "2", "+2"],
    [3.5, 0, "4", "+4"],
    [0.345, 2, "0.34", "+0.34"],
    [1.005, 2, "1.00", "+1.00"],
    [62.5, 0, "62", "+62"],
    [-0.001, 2, "-0.00", "-0.00"],
    [0, 2, "0.00", "+0.00"],
    [-0, 2, "-0.00", "-0.00"],
    [17.67766952966369, 0, "18", "+18"],
    [0.00005, 4, "0.0001", "+0.0001"],
    [0.66665, 4, "0.6666", "+0.6666"],
  ])("formats %s to %s places as Python does", (value, digits, bare, signed) => {
    expect(pythonFormat(value, digits)).toBe(bare);
    expect(pythonFormat(value, digits, true)).toBe(signed);
  });

  it("rounds half to even on exact ties, like round()", () => {
    expect(pythonRound(0.125, 2)).toBe(0.12);
    expect(pythonRound(2.5, 0)).toBe(2);
    expect(pythonRound(2 / 3, 4)).toBe(0.6667);
    expect(pythonRound(0.66665, 4)).toBe(0.6666);
  });
});

describe("planning the export of an evaluation", () => {
  it("numbers the evals as eval export does, and gives each the same expectations", () => {
    const render = clean();
    const exported = nativeToAnthropic(render.suite, () => []).evals?.evals[0];

    const plan = planOfInput(render);

    expect(plan.evals).toEqual([
      {
        number: exported?.id,
        folder: `eval-${exported?.id}`,
        metadata: {
          eval_id: exported?.id,
          eval_name: "stock-report",
          prompt: "Make the stock report from inventory.csv",
          assertions: exported?.expectations,
        },
      },
    ]);
    expect(plan.diagnostics.map((d) => d.code)).toEqual(["ANTHROPIC_RENUMBERED"]);
  });

  it("lays out one folder per configuration and run, the skill first", () => {
    const plan = planOfInput(clean());

    expect(plan.configurations).toEqual(["with_skill", "without_skill"]);
    expect(plan.runs.map((run) => run.folder)).toEqual([
      "eval-1/with_skill/run-1",
      "eval-1/with_skill/run-2",
      "eval-1/with_skill/run-3",
      "eval-1/without_skill/run-1",
      "eval-1/without_skill/run-2",
      "eval-1/without_skill/run-3",
    ]);
  });

  it("writes each graded check as an expectation, with its message as the evidence", () => {
    const plan = planOfInput(evalInput());
    const [withSkill] = plan.runs;
    const without = plan.runs.find((run) => run.folder === "eval-1/without_skill/run-1");

    expect(withSkill?.grading).toEqual({
      expectations: [
        {
          text: 'The run creates or changes the file "report.json".',
          passed: true,
          evidence: "report.json was found",
        },
        { text: 'The file "report.json" exists.', passed: true, evidence: "report.json was found" },
      ],
      summary: { passed: 2, failed: 0, total: 2, pass_rate: 1 },
      execution_metrics: {
        tool_calls: { view: 2, create: 1 },
        total_tool_calls: 3,
        errors_encountered: 0,
      },
      user_notes_summary: {
        uncertainties: [],
        needs_review: ["an unrequested file was written"],
        workarounds: [],
      },
    });
    expect(without?.grading.summary).toEqual({ passed: 1, failed: 1, total: 2, pass_rate: 0.5 });
  });

  it("leaves timing out of grading.json, so Anthropic's aggregator reads timing.json", () => {
    const [run] = planOfInput(clean()).runs;

    expect(Object.keys(run?.grading ?? {})).not.toContain("timing");
    expect(Object.keys(run?.grading.execution_metrics ?? {})).not.toContain("output_chars");
    expect(run?.timing).toEqual({
      total_tokens: 1200,
      duration_ms: 10_000,
      total_duration_seconds: 10,
    });
  });

  it("writes no token count the runtime did not report, and says how it is counted", () => {
    const plan = planOfInput(evalInput(plain, { clean: true, unreported: true }));
    const [run] = plan.runs;

    expect(run?.timing).toEqual({ duration_ms: 10_000, total_duration_seconds: 10 });
    expect(run?.entry.result.tokens).toBe(0);
    expect(plan.notes).toContainEqual(
      "6 runs did not report a token count; they count as 0 tokens in run_summary, as Anthropic's aggregator counts them.",
    );
  });

  it("keeps quotes out of the evidence, which Anthropic's viewer puts in an attribute", () => {
    const render = clean();
    const [first, ...rest] = render.trials;
    const grading = first?.grading;
    if (first === undefined || grading?.kind !== "execution") throw new Error("no trial");
    const quoting: TrialResult = {
      ...first,
      grading: {
        ...grading,
        assertions: grading.assertions.map((a) => ({ ...a, message: 'found "x" onmouseover="y"' })),
      },
    };

    const [run] = planOfInput(render, { trials: [quoting, ...rest] }).runs;

    expect(run?.grading.expectations[0]?.evidence).toBe(
      "found \u201dx\u201d onmouseover=\u201dy\u201d",
    );
    expect(run?.entry.expectations[0]?.evidence).toBe(
      "found \u201dx\u201d onmouseover=\u201dy\u201d",
    );
  });

  it("leaves out a trial that was not scored, and says which and why", () => {
    const plan = planOfInput(evalInput());

    expect(plan.runs.map((run) => run.folder)).not.toContain("eval-1/with_skill/run-3");
    expect(plan.leftOut).toEqual([
      {
        evalId: "stock-report",
        eval: 1,
        configuration: "with_skill",
        run: 3,
        reason: "the run ended as timed_out",
      },
    ]);
    expect(plan.notes).toContainEqual(
      'Eval 1 ("stock-report"), with_skill, run 3 is left out: the run ended as timed_out.',
    );
  });

  it("gives no folder to an eval none of whose runs were scored", () => {
    const other: ExecutionCase = { ...FOUR_CHECKS, id: "eval-7" };
    const input = tiedInput();
    const failed = execTrial({ evalId: other.id, arm: "with_skill", trial: 1, valid: false });

    const plan = planAnthropicBenchmark({
      ...input,
      suite: makeSuite([FOUR_CHECKS, other]),
      manifest: makeManifest({
        repeats: 2,
        plan: [
          ...input.manifest.plan,
          { evalId: other.id, caseKind: "execution", arm: "with_skill", trial: 1 },
        ],
      }),
      trials: [...input.trials, failed],
    });

    expect(plan.evals.map((item) => item.folder)).toEqual(["eval-3"]);
    expect(plan.metadata.evals_run).toEqual([3]);
    expect(plan.leftOut.map((run) => run.eval)).toEqual([7]);
    expect(plan.diagnostics).toEqual([]);
  });

  it("says who judged the checks", () => {
    const byFiles = planOfInput(clean());
    const byModel = planOfInput(evalInput(plain, { clean: true, modelGraded: true }));
    const rubric = byModel.runs[0]?.grading.expectations.at(-1);

    expect(byFiles.notes).toContainEqual(
      "Every expectation was checked by skillforge from the output files; no model judged them.",
    );
    expect(byModel.notes).toContainEqual(
      "Rubric criteria were judged by gpt-5-mini, in grading sessions of their own; every other expectation was checked by skillforge from the output files.",
    );
    expect(rubric).toEqual({
      text: "The report starts with a one-line summary of the stock.",
      passed: true,
      evidence: "It opens with a summary.",
    });
  });

  it("explains what pass_rate means, and what else the export cannot carry", () => {
    const render = evalInput(plain, { blindCompared: true });
    const forced = {
      ...render,
      manifest: { ...render.manifest, activationMode: "forced" as const },
    };

    const plan = planOfInput(forced, { trials: render.trials.slice(1) });

    expect(plan.notes[0]).toBe(
      "pass_rate is the share of a run's expectations that passed, as in Anthropic's benchmarks, so its mean is skillforge's mean score; skillforge's own pass rate is the share of runs in which every check passed.",
    );
    expect(plan.notes).toEqual(
      expect.arrayContaining([
        "Every run that was offered a skill had it injected, as /demo-skill would, so these runs do not show whether the model would choose the skill on its own.",
        "The benchmark did not finish: 5 of 6 planned trials were recorded.",
        "1 trial started but never finished: stock-report/with_skill/trial-004.",
        "A trial folder had an unexpected extra file.",
        "The blind comparisons are not exported: Anthropic's comparison.json scores each output against a rubric, which skillforge's comparator does not. skillforge's own report shows them.",
      ]),
    );
  });
});

describe("benchmark.json", () => {
  it("fills in the metadata Anthropic's aggregator leaves as placeholders", () => {
    const plan = planOfInput(clean());

    expect(anthropicBenchmarkOf(plan).metadata).toEqual({
      skill_name: "demo-skill",
      skill_path: SKILL_PATH,
      executor_model: "claude-haiku-4.5",
      analyzer_model: "none",
      timestamp: "2026-11-15T09:59:00Z",
      evals_run: [1],
      runs_per_configuration: 3,
    });
  });

  it("names each run's eval, so the viewer can head its section", () => {
    const [run] = anthropicBenchmarkOf(planOfInput(clean())).runs;

    expect(run).toEqual({
      eval_id: 1,
      eval_name: "stock-report",
      configuration: "with_skill",
      run_number: 1,
      result: {
        pass_rate: 1,
        passed: 2,
        failed: 0,
        total: 2,
        time_seconds: 10,
        tokens: 1200,
        tool_calls: 3,
        errors: 0,
      },
      expectations: run?.expectations,
      notes: [],
    });
    expect(run?.expectations).toHaveLength(2);
  });

  it("summarizes each configuration as Anthropic's aggregator does, rounding as Python does", () => {
    const benchmark = anthropicBenchmarkOf(planAnthropicBenchmark(tiedInput()));

    expect(benchmark.run_summary).toEqual({
      with_skill: {
        pass_rate: { mean: 0.625, stddev: 0.1768, min: 0.5, max: 0.75 },
        time_seconds: { mean: 11.25, stddev: 1.7678, min: 10, max: 12.5 },
        // biome-ignore lint/suspicious/noApproximativeNumericConstant: √½ rounded to 4 places, as Python writes it.
        tokens: { mean: 1200.5, stddev: 0.7071, min: 1200, max: 1201 },
      },
      without_skill: {
        pass_rate: { mean: 0.5, stddev: 0, min: 0.5, max: 0.5 },
        time_seconds: { mean: 10, stddev: 0, min: 10, max: 10 },
        tokens: { mean: 1200, stddev: 0, min: 1200, max: 1200 },
      },
      delta: { pass_rate: "+0.12", time_seconds: "+1.2", tokens: "+0" },
    });
    expect(Object.keys(benchmark.run_summary)).toEqual(["with_skill", "without_skill", "delta"]);
  });

  it("gives no delta when only one configuration ran", () => {
    const benchmark = anthropicBenchmarkOf(planOfInput(clean(["with_skill"])));

    expect(Object.keys(benchmark.run_summary)).toEqual(["with_skill"]);
  });

  it("puts the skill before the old version, and warns that re-aggregating reverses them", () => {
    const plan = planOfInput(clean(["with_skill", "previous_skill"]));

    expect(Object.keys(anthropicBenchmarkOf(plan).run_summary)).toEqual([
      "with_skill",
      "previous_skill",
      "delta",
    ]);
    expect(plan.notes).toContainEqual(
      "Anthropic's aggregate_benchmark.py takes the configurations in alphabetical order, so aggregating these runs again puts previous_skill first and reverses the sign of every delta.",
    );
  });

  it("adds the notes the export made while copying, after the plan's own", () => {
    const plan = planOfInput(clean());

    const { notes } = anthropicBenchmarkOf(plan, ["The copy of report.json was removed."]);

    expect(notes).toEqual([...plan.notes, "The copy of report.json was removed."]);
  });
});

describe("benchmark.md", () => {
  const markdown = (benchmark: AnthropicBenchmark) => anthropicBenchmarkMarkdown(benchmark);

  it("follows Anthropic's layout, with Python's rounding", () => {
    const benchmark = anthropicBenchmarkOf(planAnthropicBenchmark(tiedInput()), [
      "A *note* with | a pipe",
    ]);

    expect(markdown(benchmark)).toBe(
      [
        "# Skill Benchmark: demo-skill",
        "",
        "**Model**: claude-haiku-4.5",
        "**Date**: 2026-11-15T09:59:00Z",
        "**Evals**: 3 (2 runs each per configuration)",
        "",
        "## Summary",
        "",
        "| Metric | With Skill | Without Skill | Delta |",
        "|--------|------------|---------------|-------|",
        "| Pass Rate | 62% ± 18% | 50% ± 0% | +0.12 |",
        "| Time | 11.2s ± 1.8s | 10.0s ± 0.0s | +1.2s |",
        "| Tokens | 1200 ± 1 | 1200 ± 0 | +0 |",
        "",
        "## Notes",
        "",
        "- pass\\_rate is the share of a run's expectations that passed, as in Anthropic's benchmarks, so its mean is skillforge's mean score; skillforge's own pass rate is the share of runs in which every check passed.",
        "- Every expectation was checked by skillforge from the output files; no model judged them.",
        "- A \\*note\\* with \\| a pipe",
        "",
      ].join("\n"),
    );
  });

  it("shows only the configurations that ran, and no delta for one", () => {
    const text = markdown(anthropicBenchmarkOf(planOfInput(clean(["with_skill"]))));

    expect(text).toContain("| Metric | With Skill |\n|--------|------------|\n");
    expect(text).toContain("| Pass Rate | 100% ± 0% |\n");
    expect(text).not.toContain("Delta");
  });
});
