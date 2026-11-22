import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  BENCHMARK_JSON,
  BENCHMARK_MD,
  CASES_DIR,
  COMPARISONS_DIR,
  type LoadedBenchmark,
  recordedTrialPaths,
} from "../evals/artifacts.ts";
import { RUBRIC_RECORD_DIR } from "../evals/model-grader.ts";
import { anthropicJson } from "../interop/anthropic.ts";
import {
  anthropicBenchmarkMarkdown,
  anthropicBenchmarkOf,
  type LeftOutRun,
  type PlannedRun,
  planAnthropicBenchmark,
} from "../interop/anthropic-benchmark.ts";
import { type Arm, BASELINE_SNAPSHOT_DIR, SKILL_SNAPSHOT_DIR } from "../schemas/run.ts";
import type { Diagnostic } from "../skills/frontmatter.ts";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import { sha256File } from "../utils/hash.ts";
import { canonicalize, isInside, resolveInside, samePath, toPosix } from "../utils/paths.ts";
import { oneLine } from "../utils/text.ts";

const EVAL_METADATA_FILE = "eval_metadata.json";
const GRADING_FILE = "grading.json";
const TIMING_FILE = "timing.json";
const OUTPUTS_DIR = "outputs";

/** The parts of a benchmark folder that skillforge reads back and checks, so must stay as recorded. */
export function recordedParts(loaded: LoadedBenchmark): string[] {
  const { skill, baseline } = loaded.manifest;
  return [
    ...new Set([
      CASES_DIR,
      COMPARISONS_DIR,
      RUBRIC_RECORD_DIR,
      SKILL_SNAPSHOT_DIR,
      BASELINE_SNAPSHOT_DIR,
      skill.snapshotDir,
      ...(baseline ? [baseline.snapshotDir] : []),
    ]),
  ];
}

export interface AnthropicExportResult {
  dir: string;
  files: { json: string; markdown: string };
  /** How many evals and runs were exported. */
  evals: number;
  runs: number;
  leftOut: LeftOutRun[];
  configurations: Arm[];
  /** The notes in benchmark.json. */
  notes: string[];
  diagnostics: Diagnostic[];
}

/**
 * Checks, before anything is written, that a benchmark can be exported to `out`: it must be an
 * evaluation, and `out` a new or empty folder outside the parts of the benchmark that are read back.
 */
export async function checkAnthropicExport(loaded: LoadedBenchmark, out: string): Promise<void> {
  if (loaded.manifest.kind !== "eval") {
    throw new SkillforgeError(
      "USAGE",
      `${loaded.dir} is a trigger test, and Anthropic's benchmarks hold evaluations only. To use its trigger cases with Anthropic's description optimizer, run: skillforge eval export <skilldir> --out <dir>.`,
    );
  }
  const info = await stat(out).catch(() => null);
  if (info !== null && !info.isDirectory()) {
    throw new SkillforgeError("USAGE", `--anthropic ${out} is not a folder.`);
  }
  const real = await canonicalize(out);
  for (const part of recordedParts(loaded)) {
    if (isInside(path.join(loaded.dir, part), real)) {
      throw new SkillforgeError(
        "POLICY_REFUSED",
        `Refusing to export into ${out}: it is inside ${part}/ of the benchmark folder, which skillforge reads back and checks. Choose a folder outside it, such as ${path.join(loaded.dir, "anthropic")}.`,
      );
    }
  }
  if (info !== null && (await readdir(out)).length > 0) {
    throw new SkillforgeError(
      "ARTIFACT_EXISTS",
      `${out} is not empty, and an export never replaces a file. Nothing was written: choose a new or empty folder.`,
    );
  }
}

/**
 * Copies a run's saved outputs, each checked against the hash recorded when it was saved. A file
 * that cannot be copied is left out with a note, as the trial left out a file it could not save.
 */
async function copyOutputs(
  benchmarkDir: string,
  run: PlannedRun,
  destination: string,
): Promise<string[]> {
  const notes: string[] = [];
  const record = run.source.run;
  const source = recordedTrialPaths(benchmarkDir, record).outputsDir;
  const where = `eval ${run.evalNumber}, ${run.arm}, run ${run.trial}`;
  if (!samePath(await canonicalize(source), source)) {
    return [`The saved outputs of ${where} were not copied: the outputs folder is linked.`];
  }
  for (const output of record.outputs) {
    if (!output.saved) continue;
    const name = JSON.stringify(output.path);
    try {
      const from = await resolveInside(source, output.path);
      if (!(await lstat(from)).isFile()) {
        notes.push(`${name} of ${where} is not copied: the saved output is not a regular file.`);
        continue;
      }
      const to = await resolveInside(destination, output.path);
      await mkdir(path.dirname(to), { recursive: true });
      await copyFile(from, to, constants.COPYFILE_EXCL);
      if ((await sha256File(to)) !== output.sha256) {
        await rm(to, { force: true });
        notes.push(
          `The copy of ${name} in ${where} did not match its recorded hash and was removed.`,
        );
      }
    } catch (error) {
      notes.push(`${name} of ${where} could not be copied: ${oneLine(errorMessage(error), 300)}`);
    }
  }
  return notes;
}

/**
 * Writes an evaluation in the layout of Anthropic's skill-creator benchmarks into `out`, which
 * `checkAnthropicExport` accepted. If a write fails, everything the export wrote is removed again.
 */
export async function exportAnthropicBenchmark(
  loaded: LoadedBenchmark,
  out: string,
): Promise<AnthropicExportResult> {
  const real = await canonicalize(out);
  const { skill } = loaded.manifest;
  const snapshot = path.join(loaded.dir, skill.snapshotDir, skill.name);
  const plan = planAnthropicBenchmark({
    manifest: loaded.manifest,
    suite: loaded.suite,
    trials: loaded.trials,
    comparisons: loaded.comparisons,
    interrupted: loaded.interrupted,
    warnings: loaded.warnings,
    skillPath: toPosix(path.relative(real, snapshot)),
  });
  const files = { json: path.join(out, BENCHMARK_JSON), markdown: path.join(out, BENCHMARK_MD) };

  const made = await mkdir(out, { recursive: true });
  // What the export put directly in `out`, which is all an undo must remove from a folder it found.
  const written: string[] = [];
  let notes: string[];
  try {
    for (const item of plan.evals) {
      const dir = path.join(out, item.folder);
      await mkdir(dir);
      written.push(dir);
      await writeFile(path.join(dir, EVAL_METADATA_FILE), anthropicJson(item.metadata), {
        flag: "wx",
      });
    }
    const copyNotes: string[] = [];
    for (const run of plan.runs) {
      const dir = path.join(out, ...run.folder.split("/"));
      const outputs = path.join(dir, OUTPUTS_DIR);
      await mkdir(outputs, { recursive: true });
      // The viewer reads eval_metadata.json from a run's folder or the one above it only.
      await writeFile(path.join(dir, EVAL_METADATA_FILE), anthropicJson(run.metadata), {
        flag: "wx",
      });
      await writeFile(path.join(dir, GRADING_FILE), anthropicJson(run.grading), { flag: "wx" });
      await writeFile(path.join(dir, TIMING_FILE), anthropicJson(run.timing), { flag: "wx" });
      copyNotes.push(...(await copyOutputs(loaded.dir, run, outputs)));
    }
    const benchmark = anthropicBenchmarkOf(plan, copyNotes);
    notes = benchmark.notes;
    await writeFile(files.json, anthropicJson(benchmark), { flag: "wx" });
    written.push(files.json);
    await writeFile(files.markdown, anthropicBenchmarkMarkdown(benchmark), { flag: "wx" });
    written.push(files.markdown);
  } catch (error) {
    const left: string[] = [];
    const remove = (target: string) =>
      rm(target, { recursive: true, force: true }).catch(() => {
        left.push(target);
      });
    if (made !== undefined) await remove(made);
    else for (const target of written) await remove(target);
    const after =
      left.length === 0
        ? "Everything it wrote was removed again."
        : `These could not be removed: ${left.join(", ")}`;
    const message = `The export failed: ${errorMessage(error)}. ${after}`;
    throw error instanceof SkillforgeError
      ? new SkillforgeError(error.code, message, { cause: error })
      : new Error(message, { cause: error });
  }

  return {
    dir: out,
    files,
    evals: plan.evals.length,
    runs: plan.runs.length,
    leftOut: plan.leftOut,
    configurations: plan.configurations,
    notes,
    diagnostics: plan.diagnostics,
  };
}
