import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBenchmark } from "../../src/evals/artifacts.ts";
import { checkOptions, executeBenchmark, type ProgressEvent } from "../../src/evals/executor.ts";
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

/** The demo suite, with a rubric criterion on its execution case. */
const RUBRIC_SUITE = {
  ...DEMO_SUITE,
  cases: DEMO_SUITE.cases.map((testCase) =>
    testCase.kind === "execution"
      ? {
          ...testCase,
          assertions: [
            ...(testCase.assertions ?? []),
            {
              id: "counts-rows",
              type: "rubric",
              criterion: "report.json gives the number of data rows in data.csv as its total.",
            },
          ],
        }
      : testCase,
  ),
};

/** A runtime that offers both the trial model and the grader model. */
const BOTH_MODELS = preflightReport({
  models: {
    state: "ok",
    value: [
      { id: DEMO_MODEL, name: "Demo", enabled: true },
      { id: GRADER, name: "Grader", enabled: true },
    ],
  },
});

const isGrader = (request: AgentRunRequest) => request.runId.startsWith("model-grading/");

/** A trial writes report.json, with the right total only when it was offered the skill. */
async function runTrialSession(request: AgentRunRequest): Promise<AgentRunResult> {
  const withSkill = request.expectedSkill !== undefined;
  await writeFile(
    path.join(request.workspaceDir, "report.json"),
    JSON.stringify({ total: withSkill ? 2 : 0 }),
  );
  return runResult(request, withSkill);
}

type GraderHandler = (request: AgentRunRequest) => Promise<Partial<AgentRunResult> | undefined>;

/** A grader that passes the criterion only when the report it is shown has the right total. */
const fairGrader: GraderHandler = async (request) => {
  const passed = request.prompt.includes('{"total":2}');
  await writeFile(
    path.join(request.workspaceDir, "verdict.json"),
    JSON.stringify({
      criteria: [
        {
          id: "counts-rows",
          passed,
          evidence: passed ? "report.json has total 2." : "report.json has total 0.",
        },
      ],
    }),
  );
  return undefined;
};

function gradingRunner(grader: GraderHandler = fairGrader) {
  return stubRunner(async (request) => {
    if (!isGrader(request)) return runTrialSession(request);
    const overrides = await grader(request);
    return agentResult({
      runId: request.runId,
      surface: OK_SURFACE,
      finalAnswer: "Graded.",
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

describe("rubric criteria graded by a model", () => {
  it("grades each valid trial in a separate session of the grader model, blind to the arm", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const { runner, requests, preflight } = gradingRunner();
    const events: ProgressEvent[] = [];

    const result = await executeBenchmark(
      options(project, { graderModel: GRADER, selection: { caseIds: ["exec-1"], tags: [] } }),
      deps(project, runner, { onProgress: (event) => events.push(event) }),
    );

    expect(result).toMatchObject({ planned: 2, recorded: 2, invalid: 0, warnings: [] });
    expect(result.leftovers).toEqual([]);
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(events[0]).toMatchObject({
      type: "plan",
      total: 2,
      graderSessions: 2,
      graderModel: GRADER,
    });

    const graders = requests.filter(isGrader);
    expect(graders).toHaveLength(2);
    for (const request of graders) {
      expect(request).toMatchObject({
        model: GRADER,
        skillPaths: [],
        expectedCatalog: [],
        permissionPolicy: "sandboxed-write",
        toolsProfile: "read-write",
      });
      expect("expectedSkill" in request).toBe(false);
      // The grader is told the task, the files and the criterion, and nothing of which arm made them.
      expect(request.prompt).toContain("Produce the demo report from data.csv.");
      expect(request.prompt).toContain("counts-rows");
      expect(request.prompt).not.toMatch(/with_skill|without_skill|demo-skill/);
      expect(request.prompt).not.toContain(project.root);
    }

    const loaded = await readBenchmark(result.runDir);
    expect(loaded.manifest.modelGrading).toEqual({ model: GRADER });
    const byArm = new Map(loaded.trials.map((trial) => [trial.run.arm, trial]));

    const mine = byArm.get("with_skill");
    expect(mine?.grading).toMatchObject({ kind: "execution", graded: true, passed: true });
    expect(mine?.grading.kind === "execution" && mine.grading.assertions).toContainEqual({
      id: "counts-rows",
      type: "rubric",
      passed: true,
      message: "report.json has total 2.",
    });
    const theirs = byArm.get("without_skill");
    expect(theirs?.grading).toMatchObject({ kind: "execution", graded: true, passed: false });
    expect(theirs?.grading.kind === "execution" && theirs.grading.assertions).toContainEqual({
      id: "counts-rows",
      type: "rubric",
      passed: false,
      message: "report.json has total 0.",
    });

    // Every grader session is on the trial it graded, and its record is in the benchmark folder.
    for (const trial of loaded.trials) {
      const grader = trial.grading.kind === "execution" ? trial.grading.modelGrader : undefined;
      expect(grader).toMatchObject({
        model: GRADER,
        status: "completed",
        usable: true,
        premiumRequests: 0.33,
      });
      expect(grader?.record).toMatch(
        new RegExp(`^model-grading/sessions/0[12]-exec-1-${trial.run.arm}-trial-001$`),
      );
      const recordDir = path.join(result.runDir, ...(grader?.record ?? "").split("/"));
      expect(await listDir(recordDir)).toEqual(
        expect.arrayContaining(["answer.md", "events.jsonl", "files", "prompt.md", "session.json"]),
      );
      expect(await listDir(path.join(recordDir, "files"))).toEqual(["verdict.json"]);
      expect(await readFile(path.join(recordDir, "prompt.md"), "utf8")).not.toContain(project.root);
    }
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("uses the trial model when no grader model is given", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const { runner, requests } = gradingRunner();

    const result = await executeBenchmark(
      options(project, { selection: { caseIds: ["exec-1"], tags: [] } }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ recorded: 2, invalid: 0 });
    expect(requests.filter(isGrader).map((request) => request.model)).toEqual([
      DEMO_MODEL,
      DEMO_MODEL,
    ]);
    expect((await readBenchmark(result.runDir)).manifest.modelGrading).toEqual({
      model: DEMO_MODEL,
    });
  });

  it("refuses a grader model the account is not offered before anything is written", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const { runner, requests } = stubRunner(runTrialSession);

    const error = await rejection(
      executeBenchmark(options(project, { graderModel: GRADER }), deps(project, runner)),
    );

    expect(error.code).toBe("MODEL_UNAVAILABLE");
    expect(error.message).toContain(`Model "${GRADER}" is not offered to this account.`);
    expect(error.message).toContain("Choose one with --grader-model.");
    expect(requests).toEqual([]);
    expect(await listDir(project.base)).toEqual([]);
  });

  it("starts no grader and asks for no grader model when no selected case has rubric criteria", async () => {
    const project = await makeProject(temp);
    const { runner, requests } = stubRunner(runTrialSession);

    // The default report offers only the trial model, so checking the grader model would fail.
    const result = await executeBenchmark(
      options(project, { graderModel: GRADER, selection: { caseIds: ["exec-1"], tags: [] } }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ recorded: 2, invalid: 0 });
    expect(result.warnings).toEqual([
      `--grader-model ${GRADER} has nothing to grade: no selected execution case has rubric criteria.`,
    ]);
    expect(requests.filter(isGrader)).toEqual([]);
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.manifest.modelGrading).toBeUndefined();
    expect(await listDir(result.runDir)).not.toContain("model-grading");
    for (const trial of loaded.trials) {
      expect(trial.grading.kind === "execution" && "modelGrader" in trial.grading).toBe(false);
    }
  });

  it("spends no grader session on a trial that cannot be scored", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const { runner, requests } = stubRunner(async (request) => {
      if (isGrader(request)) throw new Error("no grader should start");
      return runResult(request, false, {
        status: "failed",
        error: { code: "SDK_ERROR", message: "boom" },
      });
    }, BOTH_MODELS);

    const result = await executeBenchmark(
      options(project, { graderModel: GRADER, selection: { caseIds: ["exec-1"], tags: [] } }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ recorded: 2, invalid: 2 });
    expect(requests.filter(isGrader)).toEqual([]);
    for (const trial of (await readBenchmark(result.runDir)).trials) {
      expect(trial.grading).toMatchObject({ graded: false, passed: null });
      expect(trial.grading.kind === "execution" && "modelGrader" in trial.grading).toBe(false);
    }
  });

  it("makes a trial unscorable, and keeps the grader's record, when the grader writes no verdict", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const { runner } = gradingRunner(async () => undefined);

    const result = await executeBenchmark(
      options(project, { graderModel: GRADER, selection: { caseIds: ["exec-1"], tags: [] } }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ recorded: 2, invalid: 2, aborted: false });
    for (const { run, grading } of (await readBenchmark(result.runDir)).trials) {
      expect(run.validForScoring).toBe(false);
      expect(run.errors).toEqual([
        {
          code: "INVALID_ARTIFACT",
          message: "Could not grade the rubric criteria: The grader did not write verdict.json.",
        },
      ]);
      expect(grading).toMatchObject({ kind: "execution", graded: false, passed: null });
      expect(grading.kind === "execution" && grading.modelGrader).toMatchObject({
        model: GRADER,
        status: "completed",
        usable: false,
      });
    }
    expect(await listDir(path.join(result.runDir, "model-grading", "sessions"))).toHaveLength(2);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("names a grading session that failed as such", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const { runner } = gradingRunner(async () => ({
      status: "timed_out",
      error: { code: "TIMEOUT", message: "no idle after 5s" },
    }));

    const result = await executeBenchmark(
      options(project, {
        graderModel: GRADER,
        arms: ["with_skill"],
        selection: { caseIds: ["exec-1"], tags: [] },
      }),
      deps(project, runner),
    );

    const [trial] = (await readBenchmark(result.runDir)).trials;
    expect(trial?.run.errors).toEqual([
      {
        code: "TIMEOUT",
        message:
          "Could not grade the rubric criteria: The grading session ran out of time: no idle after 5s",
      },
    ]);
    expect(trial?.grading.kind === "execution" && trial.grading.modelGrader).toMatchObject({
      status: "timed_out",
      usable: false,
    });
  });

  it("counts what a grader session left behind with the benchmark's leftovers", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const { runner } = gradingRunner(async (request) => {
      await fairGrader(request);
      return {
        cleanup: {
          disconnected: true,
          sessionDeleted: true,
          stopped: false,
          forced: false,
          errors: ["the runtime did not exit"],
        },
      };
    });

    const result = await executeBenchmark(
      options(project, {
        graderModel: GRADER,
        arms: ["with_skill"],
        selection: { caseIds: ["exec-1"], tags: [] },
      }),
      deps(project, runner),
    );

    expect(result.warnings).toEqual([]);
    expect(result.leftovers).toEqual([
      {
        source: "the exec-1-with_skill-trial-001 session",
        runtimeNotStopped: true,
        sandboxDir: null,
        reasons: ["the runtime did not exit"],
      },
    ]);
  });
});

describe("checkOptions and the grader model", () => {
  it("refuses a grader model for a trigger test, and an empty one", async () => {
    const project = await makeProject(temp);
    expect(() =>
      checkOptions(
        options(project, { kind: "trigger", arms: ["with_skill"], graderModel: GRADER }),
      ),
    ).toThrow(/--grader-model applies only to eval run/);
    expect(() => checkOptions(options(project, { graderModel: "  " }))).toThrow(
      "--grader-model needs a model id.",
    );
  });
});
