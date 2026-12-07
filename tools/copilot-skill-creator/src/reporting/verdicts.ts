import path from "node:path";
import { type LoadedBenchmark, readBenchmark, recordedTrialPaths } from "../evals/artifacts.ts";
import { parseFinalAnswer } from "../evals/transcript.ts";
import {
  checkVerdicts,
  MAX_VERDICTS_BYTES,
  reconcileVerdicts,
  VERDICTS_FILE,
  type VerdictOutput,
  type VerdictRunOutput,
  type Verdicts,
} from "../schemas/verdicts.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";
import {
  assertPlainReviewPath,
  checkReviewDestination,
  readReviewJson,
  readReviewText,
  writeReviewFile,
} from "./review-files.ts";

const MAX_RECORD_BYTES = 5 * 1024 * 1024;

/** Complete parsed recorded answer, never the redacted or truncated report preview. */
export interface ReviewOutput extends VerdictRunOutput {
  task: string;
  answer: string | null;
}

export function reviewOutputKey(output: Pick<VerdictOutput, "evalId" | "arm" | "trial">): string {
  return JSON.stringify([output.evalId, output.arm, output.trial]);
}

export function pendingVerdicts(
  skill: Verdicts["skill"],
  benchmarkId: string,
  outputs: readonly VerdictRunOutput[],
  savedAt = new Date().toISOString(),
): Verdicts {
  return {
    schemaVersion: 1,
    benchmarkId,
    skill: { name: skill.name, snapshotSha256: skill.snapshotSha256 },
    savedAt,
    outputs: outputs.map(({ evalId, arm, trial, answerSha256 }) => ({
      evalId,
      arm,
      trial,
      answerSha256,
      verdict: "pending",
    })),
  };
}

export interface ValidatedVerdicts {
  record: Verdicts;
  complete: boolean;
  pending: number;
  /** Binding/digest problems are rejected, never silently downgraded. */
  problems: string[];
}

/** Pure adapter shared by loading, report rebuilds and future pause/review/resume callers. */
export function validateReviewVerdicts(
  value: unknown,
  expected: Pick<Verdicts, "benchmarkId" | "skill">,
  outputs: readonly VerdictRunOutput[],
): ValidatedVerdicts {
  const checked = checkVerdicts(value);
  if (checked.verdicts === null) {
    throw new SkillforgeError("INVALID_ARTIFACT", `Invalid verdicts: ${checked.problem}`);
  }
  if (checked.verdicts.skill.name !== expected.skill.name) {
    throw new SkillforgeError("INVALID_ARTIFACT", "The verdicts belong to a different skill name.");
  }
  const result = reconcileVerdicts(checked.verdicts, {
    benchmarkId: expected.benchmarkId,
    snapshotSha256: expected.skill.snapshotSha256,
    outputs,
  });
  if (!result.usable || result.problems.length > 0) {
    throw new SkillforgeError("INVALID_ARTIFACT", result.problems.join("\n"));
  }
  const record = { ...checked.verdicts, outputs: result.outputs };
  const canonical = checkVerdicts(record);
  if (canonical.verdicts === null) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `Invalid reconciled verdicts: ${canonical.problem}`,
    );
  }
  return {
    record: canonical.verdicts,
    complete: result.complete,
    pending: result.outputs.filter((entry) => entry.verdict === "pending").length,
    problems: [],
  };
}

/** Reads the whole transcript or refuses it. An absent answer has a null digest. */
export async function loadReviewOutputs(loaded: LoadedBenchmark): Promise<ReviewOutput[]> {
  const tasks = new Map(loaded.suite.cases.map((entry) => [entry.id, entry.prompt]));
  const outputs: ReviewOutput[] = [];
  for (const { run } of loaded.trials) {
    const task = tasks.get(run.evalId);
    if (task === undefined) {
      throw new SkillforgeError("INVALID_ARTIFACT", `Unknown recorded case: ${run.evalId}`);
    }
    const transcript = await readReviewText(
      recordedTrialPaths(loaded.dir, run).transcriptFile,
      MAX_RECORD_BYTES,
    );
    const answer = transcript === null ? null : parseFinalAnswer(transcript);
    outputs.push({
      evalId: run.evalId,
      arm: run.arm,
      trial: run.trial,
      answerSha256: answer === null ? null : sha256Hex(answer),
      task,
      answer,
    });
  }
  return outputs;
}

/** Also checks raw record encoding: the general benchmark reader predates fatal UTF-8 reads. */
export async function readReviewBenchmark(runDir: string): Promise<LoadedBenchmark> {
  await assertPlainReviewPath(runDir);
  await readReviewJson(path.join(runDir, "manifest.json"), MAX_RECORD_BYTES);
  const loaded = await readBenchmark(runDir);
  await readReviewJson(path.join(loaded.dir, loaded.manifest.suite.snapshotFile), MAX_RECORD_BYTES);
  for (const { run } of loaded.trials) {
    const files = recordedTrialPaths(loaded.dir, run);
    await readReviewJson(files.runFile, MAX_RECORD_BYTES);
    await readReviewJson(files.gradingFile, MAX_RECORD_BYTES);
  }
  return loaded;
}

export async function loadSavedVerdicts(
  loaded: LoadedBenchmark,
  outputs: readonly VerdictRunOutput[],
): Promise<ValidatedVerdicts | null> {
  const file = path.join(loaded.dir, VERDICTS_FILE);
  const text = await readReviewText(file, MAX_VERDICTS_BYTES);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SkillforgeError("INVALID_ARTIFACT", `${file} is not valid JSON.`);
  }
  return validateReviewVerdicts(value, loaded.manifest, outputs);
}

export interface LoadVerdictsResult extends ValidatedVerdicts {
  file: string;
  dryRun: boolean;
  written: boolean;
}

export async function loadVerdicts(
  runDir: string,
  from: string,
  options: { dryRun?: boolean } = {},
): Promise<LoadVerdictsResult> {
  const loaded = await readReviewBenchmark(runDir);
  const outputs = await loadReviewOutputs(loaded);
  const validated = validateReviewVerdicts(
    await readReviewJson(from, MAX_VERDICTS_BYTES),
    loaded.manifest,
    outputs,
  );
  const file = path.join(loaded.dir, VERDICTS_FILE);
  await checkReviewDestination(file);
  const text = `${JSON.stringify(validated.record, null, 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > MAX_VERDICTS_BYTES) {
    throw new SkillforgeError("INVALID_ARTIFACT", "Canonical verdicts exceed the byte limit.");
  }
  const unchanged = (await readReviewText(file, MAX_VERDICTS_BYTES)) === text;
  const written = !options.dryRun && !unchanged;
  if (written) await writeReviewFile(file, text);
  return { ...validated, file, dryRun: options.dryRun ?? false, written };
}
