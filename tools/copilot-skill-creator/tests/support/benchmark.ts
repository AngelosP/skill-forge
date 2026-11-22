import { type ExecuteOptions, executeBenchmark } from "../../src/evals/executor.ts";
import type { FakeConfig, FakeScript } from "./fake-port.ts";
import { executeDeps, executeOptions, fakeRuntime, makeProject, type Project } from "./project.ts";
import type { TempDirs } from "./tmp.ts";

export interface ProducedBenchmark {
  project: Project;
  runDir: string;
}

export interface ProduceConfig {
  /** What the scripted runtime does in each trial. */
  script: FakeScript;
  /** The suite to write into the project; the demo suite by default. */
  suite?: unknown;
  options?: Partial<ExecuteOptions>;
  runtime?: Omit<FakeConfig, "script">;
}

/** Runs a benchmark through the real runner on a scripted runtime and returns the folder it wrote. */
export async function produceBenchmark(
  temp: TempDirs,
  config: ProduceConfig,
): Promise<ProducedBenchmark> {
  const project = await makeProject(temp, { suite: config.suite });
  const { runner } = fakeRuntime({ ...config.runtime, script: config.script });
  const result = await executeBenchmark(
    executeOptions(project, config.options),
    executeDeps(project, runner),
  );
  return { project, runDir: result.runDir };
}
