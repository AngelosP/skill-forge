import { afterEach, describe, expect, it, vi } from "vitest";
import { readBenchmark } from "../../src/evals/artifacts.ts";
import { executeBenchmark } from "../../src/evals/executor.ts";
import {
  executeDeps as deps,
  listDir,
  makeProject,
  executeOptions as options,
  runResult,
  stubRunner,
} from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

vi.mock("../../src/evals/grader.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/evals/grader.ts")>();
  return {
    ...actual,
    gradeExecution: () => {
      throw new Error("the grader broke");
    },
  };
});

const temp = new TempDirs();
afterEach(() => temp.cleanup());

describe("a grader that throws", () => {
  it("costs the trial, not the benchmark", async () => {
    const project = await makeProject(temp);
    const { runner, requests } = stubRunner(async (request) =>
      runResult(request, request.expectedSkill !== undefined),
    );

    const result = await executeBenchmark(options(project), deps(project, runner));

    expect(requests).toHaveLength(2);
    expect(result).toMatchObject({ planned: 2, recorded: 2, invalid: 2, aborted: false });
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.warnings).toEqual([]);
    for (const { run, grading } of loaded.trials) {
      expect(run.validForScoring).toBe(false);
      expect(run.errors).toEqual([
        { code: "INTERNAL", message: "Could not grade the trial: the grader broke" },
      ]);
      expect(run.invalidReasons).toContain(
        "harness error: Could not grade the trial: the grader broke",
      );
      expect(grading).toMatchObject({ kind: "execution", graded: false, passed: null });
      expect(run.cleanup.sandboxRemoved).toBe(true);
    }
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });
});
