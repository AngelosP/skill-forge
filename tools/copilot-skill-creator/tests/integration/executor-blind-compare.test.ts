import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBenchmark } from "../../src/evals/artifacts.ts";
import { blindLabels } from "../../src/evals/comparator.ts";
import { checkOptions, executeBenchmark, type ProgressEvent } from "../../src/evals/executor.ts";
import { finalizeBenchmark } from "../../src/reporting/benchmark.ts";
import type { AgentRunRequest, AgentRunResult } from "../../src/runtime/copilot/types.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import {
  DEMO_MODEL,
  DEMO_SUITE,
  executeDeps as deps,
  listDir,
  makeProject,
  executeOptions as options,
  runResult,
  stubRunner,
} from "../support/project.ts";
import { agentResult, preflightReport } from "../support/results.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const GRADER = "gpt-grader";
const OK_SURFACE = { ok: true, tools: ["view"], mcpServers: [], problems: [] };
const EXEC_ONLY = { caseIds: ["exec-1"], tags: [] };

const BOTH_MODELS = preflightReport({
  models: {
    state: "ok",
    value: [
      { id: DEMO_MODEL, name: "Demo", enabled: true },
      { id: GRADER, name: "Grader", enabled: true },
    ],
  },
});

/** The demo suite, with a rubric criterion on its execution case. */
const RUBRIC_SUITE = {
  ...DEMO_SUITE,
  cases: DEMO_SUITE.cases.map((testCase) =>
    testCase.kind === "execution"
      ? {
          ...testCase,
          assertions: [
            ...(testCase.assertions ?? []),
            { id: "counts-rows", type: "rubric", criterion: "The total counts the data rows." },
          ],
        }
      : testCase,
  ),
};

const isJudge = (request: AgentRunRequest) => request.runId.startsWith("model-grading/");
const isComparator = (request: AgentRunRequest) =>
  isJudge(request) && request.prompt.includes("comparison.json");

/** A trial writes report.json, with the right total only when it was offered the skill. */
async function runTrialSession(request: AgentRunRequest): Promise<AgentRunResult> {
  const withSkill = request.expectedSkill !== undefined;
  await writeFile(
    path.join(request.workspaceDir, "report.json"),
    JSON.stringify({ total: withSkill ? 2 : 0 }),
  );
  return runResult(request, withSkill);
}

type JudgeHandler = (request: AgentRunRequest) => Promise<Partial<AgentRunResult> | undefined>;

/** Prefers the output whose report has the right total, wherever it is shown. */
const fairComparator: JudgeHandler = async (request) => {
  const outputA = request.prompt.slice(
    request.prompt.indexOf("# Output A"),
    request.prompt.indexOf("# Output B"),
  );
  const winner = outputA.includes('{"total":2}') ? "A" : "B";
  await writeFile(
    path.join(request.workspaceDir, "comparison.json"),
    JSON.stringify({ winner, reasoning: `${winner}'s report.json has the right total of 2.` }),
  );
  return undefined;
};

const passingGrader: JudgeHandler = async (request) => {
  await writeFile(
    path.join(request.workspaceDir, "verdict.json"),
    JSON.stringify({ criteria: [{ id: "counts-rows", passed: true, evidence: "It does." }] }),
  );
  return undefined;
};

function judgingRunner(comparator: JudgeHandler = fairComparator) {
  return stubRunner(async (request) => {
    if (!isJudge(request)) return runTrialSession(request);
    const overrides = isComparator(request)
      ? await comparator(request)
      : await passingGrader(request);
    return agentResult({
      runId: request.runId,
      surface: OK_SURFACE,
      finalAnswer: "Done.",
      tokenUsage: {
        input: 100,
        output: 20,
        total: 120,
        cacheRead: null,
        cacheWrite: null,
        apiCalls: 1,
        premiumRequests: 0.33,
        models: [GRADER],
      },
      ...overrides,
    });
  }, BOTH_MODELS);
}

async function rejection(promise: Promise<unknown>): Promise<SkillforgeError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}

describe("blind comparison of the two arms' outputs", () => {
  it("compares each scored pair once, after the trials, in a blind session of the grader model", async () => {
    const project = await makeProject(temp);
    const { runner, requests, preflight } = judgingRunner();
    const events: ProgressEvent[] = [];

    const result = await executeBenchmark(
      options(project, {
        repeats: 2,
        blindCompare: true,
        graderModel: GRADER,
        selection: EXEC_ONLY,
      }),
      deps(project, runner, { onProgress: (event) => events.push(event) }),
    );

    expect(result).toMatchObject({
      planned: 4,
      recorded: 4,
      invalid: 0,
      aborted: false,
      warnings: [],
    });
    expect(result.leftovers).toEqual([]);
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(events[0]).toMatchObject({
      type: "plan",
      graderSessions: 0,
      comparisonSessions: 2,
      graderModel: GRADER,
    });

    // Every trial ran before the first comparison started.
    expect(requests.map(isComparator)).toEqual([false, false, false, false, true, true]);
    for (const request of requests.filter(isComparator)) {
      expect(request).toMatchObject({ model: GRADER, skillPaths: [], expectedCatalog: [] });
      expect(request.prompt).toContain("Produce the demo report from data.csv.");
      expect(request.prompt).toContain("The suite gives no criteria beyond the task itself.");
      expect(request.prompt).toContain('{"total":2}');
      expect(request.prompt).toContain('{"total":0}');
      expect(request.prompt).not.toMatch(/with_skill|without_skill|demo-skill/);
      expect(request.prompt).not.toContain(project.root);
    }

    const loaded = await readBenchmark(result.runDir);
    expect(loaded.manifest.blindComparison).toEqual({ model: GRADER });
    expect(loaded.manifest.modelGrading).toBeUndefined();
    expect(loaded.warnings).toEqual([]);
    expect(loaded.comparisons).toHaveLength(2);
    for (const [index, comparison] of loaded.comparisons.entries()) {
      const trial = index + 1;
      const labels = blindLabels(7, "exec-1", trial, "without_skill");
      const winner = labels.A === "with_skill" ? "A" : "B";
      expect(comparison).toEqual({
        schemaVersion: 1,
        evalId: "exec-1",
        trial,
        labels,
        winner,
        preferred: "with_skill",
        reasoning: `${winner}'s report.json has the right total of 2.`,
        error: null,
        comparator: {
          model: GRADER,
          record: `model-grading/sessions/0${trial}-compare-exec-1-trial-00${trial}`,
          status: "completed",
          usable: true,
          wallTimeMs: expect.any(Number),
          premiumRequests: 0.33,
        },
      });
    }
    expect(
      events.filter((event) => event.type === "compare-done").map((event) => event.preferred),
    ).toEqual(["with_skill", "with_skill"]);
    // A comparison is an estimate, so it never touches the trials' own grading.
    for (const trial of loaded.trials) {
      expect(trial.grading.kind === "execution" && "modelGrader" in trial.grading).toBe(false);
    }
    expect(await listDir(project.sandboxRoot)).toEqual([]);

    const { summary } = await finalizeBenchmark(result.runDir);
    expect(summary.blindComparison).toMatchObject({
      model: GRADER,
      eligible: 2,
      compared: 2,
      withSkillPreferred: 2,
      baselinePreferred: 0,
      ties: 0,
      failed: 0,
      notCompared: 0,
      sessions: 2,
      premiumRequests: 0.66,
    });
    // The stub trials report no cost, so none of the comparator's 0.66 leaked into theirs.
    expect(summary.cost.premiumRequests).toBeNull();
    const report = JSON.parse(
      await readFile(path.join(result.runDir, "benchmark.json"), "utf8"),
    ) as typeof summary;
    expect(report.blindComparison).toEqual(JSON.parse(JSON.stringify(summary.blindComparison)));
  });

  it("shows the comparator the case's rubric criteria, after the trials were graded on them", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const { runner, requests } = judgingRunner();

    const result = await executeBenchmark(
      options(project, { blindCompare: true, selection: EXEC_ONLY }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ recorded: 2, invalid: 0, aborted: false });
    const [comparator] = requests.filter(isComparator);
    expect(requests.filter(isJudge)).toHaveLength(3);
    expect(comparator?.model).toBe(DEMO_MODEL);
    expect(comparator?.prompt).toContain("### `counts-rows`\n\nThe total counts the data rows.");
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.manifest).toMatchObject({
      modelGrading: { model: DEMO_MODEL },
      blindComparison: { model: DEMO_MODEL },
    });
    expect(loaded.comparisons[0]?.comparator?.record).toBe(
      "model-grading/sessions/03-compare-exec-1-trial-001",
    );
  });

  it("compares no pair one of whose trials could not be scored", async () => {
    const project = await makeProject(temp);
    const { runner, requests } = stubRunner(async (request) => {
      if (isJudge(request)) throw new Error("no comparison should start");
      if (request.expectedSkill === undefined) {
        return runResult(request, false, {
          status: "failed",
          error: { code: "SDK_ERROR", message: "boom" },
        });
      }
      return runTrialSession(request);
    });

    const result = await executeBenchmark(
      options(project, { blindCompare: true, selection: EXEC_ONLY }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ recorded: 2, invalid: 1, aborted: false });
    expect(requests.filter(isJudge)).toEqual([]);
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.manifest.blindComparison).toEqual({ model: DEMO_MODEL });
    expect(loaded.comparisons).toEqual([]);
    expect(await listDir(result.runDir)).not.toContain("comparisons");
  });

  it("records a comparison that gave no usable answer, and leaves the trials as they were", async () => {
    const project = await makeProject(temp);
    const { runner } = judgingRunner(async () => undefined);

    const result = await executeBenchmark(
      options(project, { blindCompare: true, graderModel: GRADER, selection: EXEC_ONLY }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ recorded: 2, invalid: 0, aborted: false });
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.comparisons).toEqual([
      expect.objectContaining({
        winner: null,
        preferred: null,
        reasoning: null,
        error: {
          code: "INVALID_ARTIFACT",
          message: "The comparator did not write comparison.json.",
        },
        comparator: expect.objectContaining({ status: "completed", usable: false }),
      }),
    ]);
    expect(loaded.trials.every((trial) => trial.run.validForScoring)).toBe(true);
  });

  it("checks the comparator's model before anything is written", async () => {
    const project = await makeProject(temp);
    const { runner, requests } = stubRunner(runTrialSession);

    const error = await rejection(
      executeBenchmark(
        options(project, { blindCompare: true, graderModel: GRADER }),
        deps(project, runner),
      ),
    );

    expect(error.code).toBe("MODEL_UNAVAILABLE");
    expect(error.message).toContain("Choose one with --grader-model.");
    expect(requests).toEqual([]);
    expect(await listDir(project.base)).toEqual([]);
  });

  it("starts no comparison once the run is cancelled, and says it stopped early", async () => {
    const project = await makeProject(temp);
    const { runner, requests } = judgingRunner();
    const controller = new AbortController();

    const result = await executeBenchmark(
      options(project, { blindCompare: true, graderModel: GRADER, selection: EXEC_ONLY }),
      deps(project, runner, {
        signal: controller.signal,
        onProgress: (event) => {
          if (event.type === "trial-done" && event.index === 2) controller.abort();
        },
      }),
    );

    expect(result).toMatchObject({ planned: 2, recorded: 2, aborted: true });
    expect(requests.filter(isJudge)).toEqual([]);
  });
});

describe("checkOptions and --blind-compare", () => {
  it("refuses a blind comparison for a trigger test, and without a baseline to compare with", async () => {
    const project = await makeProject(temp);
    expect(() =>
      checkOptions(options(project, { kind: "trigger", arms: ["with_skill"], blindCompare: true })),
    ).toThrow(/--blind-compare applies only to eval run/);
    expect(() =>
      checkOptions(options(project, { arms: ["with_skill"], blindCompare: true })),
    ).toThrow(/cannot be used with --skip-baseline/);
  });
});
