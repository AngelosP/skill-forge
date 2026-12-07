import { randomBytes } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { z } from "zod";
import type { OutputFile } from "../runtime/isolation/workspace.ts";
import {
  ARMS,
  ARTIFACT_SCHEMA_VERSION,
  type Arm,
  archivedComparisonSchema,
  archivedManifestSchema,
  archivedRunRecordSchema,
  BASELINE_SNAPSHOT_DIR,
  BENCHMARK_ID_PATTERN,
  type BenchmarkKind,
  type Comparison,
  comparisonSchema,
  type Grading,
  gradingSchema,
  type Manifest,
  manifestSchema,
  type RunRecord,
  runRecordSchema,
  SKILL_SNAPSHOT_DIR,
  SUITE_SNAPSHOT_FILE,
} from "../schemas/run.ts";
import { ID_PATTERN, type Suite, suiteSchema, unsupportedSuiteFeatures } from "../schemas/suite.ts";
import { type LoadedSkill, snapshotSkill } from "../skills/repository.ts";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import {
  hashTree,
  readTextLimited,
  removeDirRobust,
  writeFileImmutable,
  writeJsonImmutable,
} from "../utils/fs-safe.ts";
import { sha256File, sha256Hex } from "../utils/hash.ts";
import { canonicalize, relativePathProblem, resolveInside, samePath } from "../utils/paths.ts";
import type { TrialResult } from "./analytics.ts";
import { EXAMPLES_PATH, locateExamplesStore } from "./examples.ts";
import { type LoadedSuite, MAX_SUITE_BYTES, refuseOfferedSuiteCopy } from "./suite.ts";

export const MANIFEST_FILE = "manifest.json";
export const CASES_DIR = "cases";
export const RUN_FILE = "run.json";
export const GRADING_FILE = "grading.json";
export const EVENTS_FILE = "events.jsonl";
export const TRANSCRIPT_FILE = "transcript.md";
export const OUTPUTS_DIR = "outputs";
export const COMPARISONS_DIR = "comparisons";
export const COMPARISON_RECORD_FILE = "comparison.json";
export const BENCHMARK_JSON = "benchmark.json";
export const BENCHMARK_MD = "benchmark.md";
export const REVIEW_HTML = "review.html";

const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;
const MAX_LISTED_ISSUES = 8;
const TRIAL_FOLDER = /^trial-(\d{3,})$/;

/** `trial-001`: zero-padded so folders sort in the order the trials ran. */
export function trialLabel(trial: number): string {
  return `trial-${String(trial).padStart(3, "0")}`;
}

export function runIdOf(benchmarkId: string, evalId: string, arm: Arm, trial: number): string {
  return `${benchmarkId}/${evalId}/${arm}/${trialLabel(trial)}`;
}

/**
 * `20261115-060349-eval-stock-level-rep-a1b2`: the UTC start time, the kind of benchmark, the
 * skill, and four random hex digits so two benchmarks started in the same second differ. The
 * time is UTC so folders sort the same on every machine.
 */
export function benchmarkIdFor(
  kind: BenchmarkKind,
  skillName: string,
  now: Date,
  suffix: string,
): string {
  const iso = now.toISOString();
  const stamp = `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}`;
  const slug = skillName
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .slice(0, 24)
    .replace(/-+$/, "");
  return [stamp, kind, slug, suffix].filter((part) => part.length > 0).join("-");
}

export function randomSuffix(): string {
  return randomBytes(2).toString("hex");
}

export interface TrialPaths {
  /** The trial folder relative to the benchmark folder, with forward slashes. */
  relativeDir: string;
  dir: string;
  runFile: string;
  gradingFile: string;
  eventsFile: string;
  transcriptFile: string;
  outputsDir: string;
  /** The events file relative to the benchmark folder, which is how `run.json` names it. */
  eventsRelative: string;
}

export function trialPaths(
  benchmarkDir: string,
  evalId: string,
  arm: Arm,
  trial: number,
): TrialPaths {
  return pathsForFolder(benchmarkDir, evalId, arm, trial);
}

type FolderArm = Arm | "old_skill";

function checkCaseAndTrial(evalId: string, trial: number): void {
  if (!ID_PATTERN.test(evalId)) {
    throw new SkillforgeError("INTERNAL", `"${evalId}" is not a safe case id for a folder name.`);
  }
  if (!Number.isSafeInteger(trial) || trial < 1) {
    throw new SkillforgeError("INVALID_ARTIFACT", "A trial needs a positive integer trial number.");
  }
}

function pathsForFolder(
  benchmarkDir: string,
  evalId: string,
  arm: FolderArm,
  trial: number,
): TrialPaths {
  checkCaseAndTrial(evalId, trial);
  if (arm !== "old_skill" && !ARMS.includes(arm)) {
    throw new SkillforgeError("INVALID_ARTIFACT", "A trial needs a recognized arm.");
  }
  const relativeDir = [CASES_DIR, evalId, arm, trialLabel(trial)].join("/");
  const dir = path.join(benchmarkDir, ...relativeDir.split("/"));
  return {
    relativeDir,
    dir,
    runFile: path.join(dir, RUN_FILE),
    gradingFile: path.join(dir, GRADING_FILE),
    eventsFile: path.join(dir, EVENTS_FILE),
    transcriptFile: path.join(dir, TRANSCRIPT_FILE),
    outputsDir: path.join(dir, OUTPUTS_DIR),
    eventsRelative: `${relativeDir}/${EVENTS_FILE}`,
  };
}

type RecordedLocation = Pick<RunRecord, "evalId" | "arm" | "trial"> &
  Partial<Pick<RunRecord, "eventsFile">>;

/** Only the previously verified events-file spelling selects the archive's physical arm. */
export function recordedArmFolder(run: RecordedLocation): FolderArm {
  return run.arm === "previous_skill" &&
    run.eventsFile ===
      `${CASES_DIR}/${run.evalId}/old_skill/${trialLabel(run.trial)}/${EVENTS_FILE}`
    ? "old_skill"
    : run.arm;
}

/** Rebuild a checked path; never join the record's path text to a directory. */
export function recordedTrialPaths(benchmarkDir: string, run: RecordedLocation): TrialPaths {
  return pathsForFolder(benchmarkDir, run.evalId, recordedArmFolder(run), run.trial);
}

export interface ComparisonPaths {
  /** The pair's folder relative to the benchmark folder, with forward slashes. */
  relativeDir: string;
  dir: string;
  file: string;
}

/** Where the blind comparison of one (case, trial) pair is kept. */
export function comparisonPaths(
  benchmarkDir: string,
  evalId: string,
  trial: number,
): ComparisonPaths {
  checkCaseAndTrial(evalId, trial);
  const relativeDir = [COMPARISONS_DIR, evalId, trialLabel(trial)].join("/");
  const dir = path.join(benchmarkDir, ...relativeDir.split("/"));
  return { relativeDir, dir, file: path.join(dir, COMPARISON_RECORD_FILE) };
}

export { BENCHMARK_ID_PATTERN };

/**
 * Creates the benchmark folder, which must not already exist. A random suffix that happens to
 * collide is regenerated; a fixed id that exists is refused, because artifacts are never reused.
 * The returned path is canonical, so everything written beneath it is spelled consistently.
 */
export async function createRunDir(
  baseDir: string,
  makeId: () => string,
  attempts = 5,
): Promise<{ id: string; dir: string }> {
  await mkdir(baseDir, { recursive: true });
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const id = makeId();
    if (!BENCHMARK_ID_PATTERN.test(id) || id.includes("..")) {
      throw new SkillforgeError(
        "USAGE",
        `"${id}" is not a usable benchmark id: use letters, digits, '.', '_' and '-' only.`,
      );
    }
    // The pattern lets through names that Windows handles specially: a device name such as `nul`,
    // and a name that ends with a dot.
    const problem = relativePathProblem(id);
    if (problem !== null) {
      throw new SkillforgeError("USAGE", `"${id}" is not a usable benchmark id: ${problem}.`);
    }
    const candidate = path.join(baseDir, id);
    try {
      await mkdir(candidate);
    } catch (error) {
      if (errorCode(error) === "EEXIST") continue;
      throw error;
    }
    return { id, dir: await canonicalize(candidate) };
  }
  throw new SkillforgeError(
    "ARTIFACT_EXISTS",
    `A benchmark folder with that name already exists in ${baseDir}; artifacts are never reused.`,
  );
}

export interface InitializeOptions {
  baseDir: string;
  makeId: () => string;
  skill: LoadedSkill;
  baseline?: { skill: LoadedSkill; storeSnapshotId: string | null };
  suite: LoadedSuite;
  /** Everything in the manifest that is known before the folder exists. */
  settings: Omit<
    Manifest,
    "schemaVersion" | "benchmarkId" | "skill" | "baseline" | "suite" | "reportFormat"
  >;
}

export interface InitializedBenchmark {
  dir: string;
  benchmarkId: string;
  /** The copies the skill arms run against, inside the benchmark folder. */
  snapshot: LoadedSkill;
  /** The copy of the earlier version, when the benchmark compares with one. */
  baselineSnapshot: LoadedSkill | null;
  manifest: Manifest;
}

type SkillVersion = "candidate" | "baseline";

function refuseFixtureExamplesCopy(
  suite: LoadedSuite,
  plan: Manifest["plan"],
  examplesDigests: ReadonlyMap<string, SkillVersion>,
): void {
  if (examplesDigests.size === 0) return;
  const plannedCaseIds = new Set(plan.map((trial) => trial.evalId));
  for (const testCase of suite.suite.cases) {
    if (!plannedCaseIds.has(testCase.id)) continue;
    const fixture = suite.fixtureOf(testCase);
    if (fixture === null) continue;
    for (const file of fixture.files) {
      const version = examplesDigests.get(file.sha256);
      if (version === undefined) continue;
      throw new SkillforgeError(
        "INVALID_SUITE",
        `Case "${testCase.id}": fixture "${testCase.fixture ?? fixture.path}" contains "${file.relativePath}", a byte-for-byte copy of the ${version} skill's private examples store (${EXAMPLES_PATH}). The fixture would be copied into the workspace the AI can read. Remove the copy from the fixture.`,
      );
    }
  }
}

function refuseOfferedExamplesCopy(
  snapshot: LoadedSkill,
  examplesDigests: ReadonlyMap<string, SkillVersion>,
  version: SkillVersion,
): void {
  if (examplesDigests.size === 0) return;
  const copy = snapshot.files.find((file) => examplesDigests.has(file.sha256));
  if (copy === undefined) return;
  throw new SkillforgeError(
    "INVALID_SUITE",
    `The ${version} skill file "${copy.relativePath}" is a byte-for-byte copy of the private examples store (${EXAMPLES_PATH}), so it would be copied into the snapshot the AI can read. Remove the copy or move it under evals/.`,
  );
}

/**
 * Creates the benchmark folder with everything a trial needs before it starts: verified copies of
 * the offered skills, the exact suite text, and the manifest, written last. If any step fails the
 * folder is removed, so a failed start leaves nothing behind.
 */
export async function initializeBenchmark(
  options: InitializeOptions,
): Promise<InitializedBenchmark> {
  const baseline = options.baseline;
  const examplesDigests = new Map<string, SkillVersion>();
  for (const [version, source] of [
    ["candidate", options.skill],
    ["baseline", baseline?.skill],
  ] as const) {
    if (source === undefined) continue;
    const store = await locateExamplesStore(source.dir);
    if (store.state === "refused") {
      throw new SkillforgeError(
        "INVALID_SUITE",
        `Cannot check the ${version} skill for copies of its private examples store (${EXAMPLES_PATH}): ${store.message}.`,
      );
    }
    if (store.state === "present" && store.size > 0 && !examplesDigests.has(store.sha256)) {
      examplesDigests.set(store.sha256, version);
    }
  }
  refuseFixtureExamplesCopy(options.suite, options.settings.plan, examplesDigests);

  const { id, dir } = await createRunDir(options.baseDir, options.makeId);
  try {
    const snapshot = await snapshotSkill(options.skill, path.join(dir, SKILL_SNAPSHOT_DIR));
    const baselineSnapshot =
      baseline === undefined
        ? null
        : await snapshotSkill(baseline.skill, path.join(dir, BASELINE_SNAPSHOT_DIR));
    // The source may have changed since the placement check, including in a no-skill comparison.
    refuseOfferedSuiteCopy(options.suite, snapshot.files, "candidate");
    if (baselineSnapshot !== null)
      refuseOfferedSuiteCopy(options.suite, baselineSnapshot.files, "baseline");
    refuseOfferedExamplesCopy(snapshot, examplesDigests, "candidate");
    if (baselineSnapshot !== null)
      refuseOfferedExamplesCopy(baselineSnapshot, examplesDigests, "baseline");
    // A verified store id and the distinct-version check describe the loaded bytes, not later edits.
    if (
      baseline !== undefined &&
      baselineSnapshot !== null &&
      (snapshot.treeSha256 !== options.skill.treeSha256 ||
        baselineSnapshot.treeSha256 !== baseline.skill.treeSha256)
    ) {
      throw new SkillforgeError(
        "INVALID_SKILL",
        "The candidate or baseline skill changed after it was loaded. Load both skills again before comparing them.",
      );
    }
    await writeFileImmutable(path.join(dir, SUITE_SNAPSHOT_FILE), options.suite.rawText);
    const manifest = manifestSchema.parse({
      schemaVersion: ARTIFACT_SCHEMA_VERSION,
      benchmarkId: id,
      ...options.settings,
      reportFormat: 2,
      skill: {
        name: snapshot.name,
        skillMdSha256: snapshot.skillMdSha256,
        snapshotSha256: snapshot.treeSha256,
        snapshotDir: SKILL_SNAPSHOT_DIR,
      },
      ...(baseline !== undefined && baselineSnapshot !== null
        ? {
            baseline: {
              name: baselineSnapshot.name,
              skillMdSha256: baselineSnapshot.skillMdSha256,
              snapshotSha256: baselineSnapshot.treeSha256,
              snapshotDir: BASELINE_SNAPSHOT_DIR,
              storeSnapshotId: baseline.storeSnapshotId,
            },
          }
        : {}),
      suite: {
        id: options.suite.id,
        sha256: options.suite.sha256,
        snapshotFile: SUITE_SNAPSHOT_FILE,
      },
    });
    await writeJsonImmutable(path.join(dir, MANIFEST_FILE), manifest);
    return { dir, benchmarkId: id, snapshot, baselineSnapshot, manifest };
  } catch (error) {
    await removeDirRobust(dir).catch(() => undefined);
    throw error;
  }
}

export interface SavedOutputs {
  /** Relative paths of the outputs that were copied. */
  saved: Set<string>;
  warnings: string[];
}

/**
 * Copies the files a trial created or changed into the benchmark folder, as byte-exact copies,
 * each checked against its hash. A file that cannot be copied is reported and left out; it never
 * stops the trial from being recorded. Files that were already in the fixture are not copied.
 */
export async function saveOutputs(
  outputsDir: string,
  outputs: readonly OutputFile[],
): Promise<SavedOutputs> {
  const saved = new Set<string>();
  const warnings: string[] = [];
  for (const output of outputs) {
    if (output.status === "unchanged") continue;
    try {
      const destination = await resolveInside(outputsDir, output.relativePath);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(output.absolutePath, destination, constants.COPYFILE_EXCL);
      if ((await sha256File(destination)) !== output.sha256) {
        await rm(destination, { force: true });
        warnings.push(
          `The copy of ${output.relativePath} did not match its recorded hash and was removed.`,
        );
        continue;
      }
      saved.add(output.relativePath);
    } catch (error) {
      warnings.push(`Could not save ${output.relativePath}: ${errorMessage(error)}`);
    }
  }
  return { saved, warnings };
}

export interface TrialArtifacts {
  record: RunRecord;
  grading: Grading;
  events: string;
  transcript: string;
}

async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

/** Writes a file so it appears whole or not at all, and never over an existing one. */
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  if (await exists(file)) {
    throw new SkillforgeError(
      "ARTIFACT_EXISTS",
      `Refusing to overwrite existing artifact: ${file}`,
    );
  }
  const temporary = `${file}.tmp`;
  await writeFileImmutable(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, file);
}

/**
 * Writes the trial's files, `run.json` last. A trial folder without a `run.json` is one that was
 * interrupted, which is how the reader tells a finished trial from a partial one.
 */
export async function writeTrialArtifacts(
  paths: TrialPaths,
  artifacts: TrialArtifacts,
): Promise<void> {
  await mkdir(paths.dir, { recursive: true });
  await writeJsonImmutable(paths.gradingFile, artifacts.grading);
  await writeFileImmutable(paths.eventsFile, artifacts.events);
  await writeFileImmutable(paths.transcriptFile, artifacts.transcript);
  await writeJsonAtomic(paths.runFile, artifacts.record);
}

/** Writes one pair's blind comparison, which must already be cleaned; it is never overwritten. */
export async function writeComparison(benchmarkDir: string, record: Comparison): Promise<void> {
  const paths = comparisonPaths(benchmarkDir, record.evalId, record.trial);
  await mkdir(paths.dir, { recursive: true });
  await writeJsonAtomic(paths.file, record);
}

export interface LoadedBenchmark {
  /** Canonical benchmark folder. */
  dir: string;
  manifest: Manifest;
  suite: Suite;
  /** Finished trials in plan order; any trial that is not in the plan follows, so it is caught. */
  trials: TrialResult[];
  /** Blind comparisons, in the plan order of their pairs. */
  comparisons: Comparison[];
  /** Trial folders with no `run.json`, relative to the benchmark folder. */
  interrupted: string[];
  /** Things worth knowing that do not stop a report, such as a skill snapshot that no longer verifies. */
  warnings: string[];
}

export function listIssues(error: z.ZodError): string {
  const issues = error.issues.slice(0, MAX_LISTED_ISSUES).map((issue) => {
    const where = issue.path.map(String).join(".");
    return `  - ${where === "" ? "(document)" : where}: ${issue.message}`;
  });
  const more = error.issues.length - MAX_LISTED_ISSUES;
  if (more > 0) issues.push(`  - and ${more} more`);
  return issues.join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function artifactJson(label: string, text: string): unknown {
  let json: unknown;
  try {
    json = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${label} is not valid JSON: ${errorMessage(error)}`,
    );
  }
  if (
    isRecord(json) &&
    typeof json.schemaVersion === "number" &&
    json.schemaVersion !== ARTIFACT_SCHEMA_VERSION
  ) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${label} has schemaVersion ${json.schemaVersion}, and this version of skillforge reads ${ARTIFACT_SCHEMA_VERSION}.`,
    );
  }
  return json;
}

function validateArtifact<S extends z.ZodType>(
  schema: S,
  label: string,
  json: unknown,
): z.output<S> {
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${label} does not have the expected format:\n${listIssues(parsed.error)}`,
    );
  }
  return parsed.data;
}

function parseArtifact<S extends z.ZodType>(schema: S, label: string, text: string): z.output<S> {
  return validateArtifact(schema, label, artifactJson(label, text));
}

/** Reads a regular file. A link is refused, so a benchmark folder cannot read files outside itself. */
async function readArtifactBytes(file: string, label: string): Promise<Buffer> {
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      throw new SkillforgeError("INVALID_ARTIFACT", `${label} is missing.`);
    }
    throw error;
  }
  if (!info.isFile()) {
    throw new SkillforgeError(
      "LINK_REFUSED",
      `${label} is not a regular file; refusing to read it.`,
    );
  }
  if (info.size > MAX_ARTIFACT_BYTES) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${label} is ${info.size} bytes, above the ${MAX_ARTIFACT_BYTES} byte limit.`,
    );
  }
  return readFile(file);
}

async function readArtifactText(file: string, label: string): Promise<string> {
  return (await readArtifactBytes(file, label)).toString("utf8");
}

export interface TranscriptText {
  text: string;
  /** True when the transcript was longer than the limit and has been cut. */
  truncated: boolean;
}

/**
 * Reads a trial's `transcript.md` for a report, cut to `maxBytes`. It is null when the trial has
 * none, and a link is refused for the same reason `readBenchmark` refuses one.
 */
export async function readTrialTranscript(
  benchmarkDir: string,
  run: RecordedLocation,
  maxBytes: number,
): Promise<TranscriptText | null> {
  const paths = recordedTrialPaths(benchmarkDir, run);
  if (!samePath(await canonicalize(paths.dir), path.resolve(paths.dir))) {
    throw new SkillforgeError(
      "LINK_REFUSED",
      `${paths.relativeDir} is not a plain trial directory.`,
    );
  }
  const info = await lstat(paths.transcriptFile).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (info === null) return null;
  if (!info.isFile()) {
    throw new SkillforgeError(
      "LINK_REFUSED",
      `${paths.relativeDir}/${TRANSCRIPT_FILE} is not a regular file; refusing to read it.`,
    );
  }
  const { text, truncated } = await readTextLimited(paths.transcriptFile, maxBytes);
  return { text, truncated };
}

/**
 * Lists the sub-folders of `dir`. A link is refused rather than skipped: a benchmark folder never
 * contains one, and ignoring it would hide a trial from the report.
 */
async function listFolders(dir: string, label: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    if (!(await lstat(dir)).isDirectory()) {
      throw new SkillforgeError(
        "LINK_REFUSED",
        `${label} is not a plain directory; refusing to scan it.`,
      );
    }
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const folders: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      throw new SkillforgeError(
        "LINK_REFUSED",
        `${label}/${entry.name} is a link; a benchmark folder does not contain links.`,
      );
    }
    if (entry.isDirectory()) folders.push(entry.name);
  }
  return folders.sort();
}

function checkTrialMatchesItsFolder(
  manifest: Manifest,
  record: RunRecord,
  grading: Grading,
  where: { evalId: string; arm: string; folderArm: string; trial: number; relativeDir: string },
): void {
  const problems: string[] = [];
  if (record.benchmarkId !== manifest.benchmarkId) {
    problems.push(`it belongs to benchmark ${record.benchmarkId}, not ${manifest.benchmarkId}`);
  }
  if (record.suiteId !== manifest.suite.id) {
    problems.push(`it was run against suite ${record.suiteId}, not ${manifest.suite.id}`);
  }
  if (record.evalId !== where.evalId) problems.push(`it records case ${record.evalId}`);
  if (record.arm !== where.arm) problems.push(`it records arm ${record.arm}`);
  if (record.trial !== where.trial) problems.push(`it records trial ${record.trial}`);
  if (
    record.runId !==
    `${manifest.benchmarkId}/${where.evalId}/${where.folderArm}/${trialLabel(where.trial)}`
  ) {
    problems.push(`its run id is ${record.runId}`);
  }
  if (record.eventsFile !== `${where.relativeDir}/${EVENTS_FILE}`) {
    problems.push(`its events file is ${record.eventsFile}`);
  }
  if (grading.kind !== record.caseKind) {
    problems.push(
      `its grading is for a ${grading.kind} case but the run is a ${record.caseKind} case`,
    );
  }
  if (problems.length > 0) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${where.relativeDir} does not match its place in the benchmark: ${problems.join("; ")}.`,
    );
  }
}

async function snapshotProblem(
  dir: string,
  entry: Manifest["skill"] | NonNullable<Manifest["baseline"]>,
): Promise<string | null> {
  const label = entry.snapshotDir === BASELINE_SNAPSHOT_DIR ? "baseline" : "candidate";
  const root = path.join(dir, entry.snapshotDir);
  const snapshotDir = path.join(root, entry.name);
  try {
    // hashTree accepts a linked root. Do not follow one, even if its contents would verify.
    if (
      !(await lstat(root)).isDirectory() ||
      !(await lstat(snapshotDir)).isDirectory() ||
      !samePath(await canonicalize(snapshotDir), snapshotDir)
    ) {
      return `The ${label} snapshot could not be verified: ${entry.snapshotDir}/${entry.name} is not a plain directory.`;
    }
    if ((await hashTree(snapshotDir)).sha256 !== entry.snapshotSha256) {
      return `The ${label} snapshot no longer matches the hash in the manifest, so it may have been changed after the run.`;
    }
    return null;
  } catch (error) {
    return `The ${label} snapshot could not be verified: ${errorMessage(error)}`;
  }
}

/**
 * Reads a benchmark folder back from disk and checks it as it goes: every file against its
 * schema, every trial against the folder it sits in, and the snapshots against their hashes in
 * the manifest. The folder is scanned rather than driven by the plan, so a trial that is not in
 * the plan is found, not skipped. Malformed records raise `INVALID_ARTIFACT`; problems verifying
 * a skill snapshot are warnings and do not prevent rebuilding a report.
 */
export async function readBenchmark(runDir: string): Promise<LoadedBenchmark> {
  const dir = await canonicalize(runDir);
  const folder = await lstat(dir).catch(() => null);
  if (!folder?.isDirectory()) {
    throw new SkillforgeError("NOT_FOUND", `Benchmark folder not found: ${runDir}`);
  }
  if (!(await exists(path.join(dir, MANIFEST_FILE)))) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${runDir} is not a benchmark folder: ${MANIFEST_FILE} is missing.`,
    );
  }
  const rawManifest = artifactJson(
    MANIFEST_FILE,
    await readArtifactText(path.join(dir, MANIFEST_FILE), MANIFEST_FILE),
  );
  if (isRecord(rawManifest) && Object.hasOwn(rawManifest, "tasteJudge")) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${MANIFEST_FILE}: records with tasteJudge are not supported yet in this version of Skillforge.`,
    );
  }
  const archived =
    isRecord(rawManifest) &&
    (rawManifest.baseline === null ||
      (Array.isArray(rawManifest.arms) && rawManifest.arms.includes("old_skill")));
  const manifest = validateArtifact(
    archived ? archivedManifestSchema : manifestSchema,
    MANIFEST_FILE,
    rawManifest,
  );
  const folderArms = new Map<string, Arm>(
    manifest.arms.map((arm) => [archived && arm === "previous_skill" ? "old_skill" : arm, arm]),
  );

  const suiteBytes = await readArtifactBytes(
    path.join(dir, manifest.suite.snapshotFile),
    manifest.suite.snapshotFile,
  );
  if (suiteBytes.length > MAX_SUITE_BYTES) {
    throw new SkillforgeError("INVALID_ARTIFACT", `${manifest.suite.snapshotFile} is too large.`);
  }
  if (sha256Hex(suiteBytes) !== manifest.suite.sha256) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${manifest.suite.snapshotFile} does not match the hash in ${MANIFEST_FILE}; the suite was changed after the run.`,
    );
  }
  const suite = parseArtifact(
    suiteSchema,
    manifest.suite.snapshotFile,
    suiteBytes.toString("utf8"),
  );
  const [unsupported] = unsupportedSuiteFeatures(suite);
  if (unsupported !== undefined) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${manifest.suite.snapshotFile}: ${unsupported.message}.`,
    );
  }

  const found: Array<{ key: string; order: number; result: TrialResult }> = [];
  const interrupted: string[] = [];
  const planIndex = new Map(
    manifest.plan.map((entry, index) => [`${entry.evalId}/${entry.arm}/${entry.trial}`, index]),
  );

  for (const evalId of await listFolders(path.join(dir, CASES_DIR), CASES_DIR)) {
    if (!ID_PATTERN.test(evalId)) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `${CASES_DIR}/${evalId} is not a safe case folder.`,
      );
    }
    for (const arm of await listFolders(
      path.join(dir, CASES_DIR, evalId),
      `${CASES_DIR}/${evalId}`,
    )) {
      const armLabel = `${CASES_DIR}/${evalId}/${arm}`;
      const canonicalArm = folderArms.get(arm);
      if (canonicalArm === undefined) {
        throw new SkillforgeError(
          "INVALID_ARTIFACT",
          `${armLabel} is not an arm declared in ${MANIFEST_FILE}.`,
        );
      }
      for (const trialFolder of await listFolders(
        path.join(dir, CASES_DIR, evalId, arm),
        armLabel,
      )) {
        const match = TRIAL_FOLDER.exec(trialFolder);
        if (!match?.[1]) continue;
        const trial = Number(match[1]);
        const relativeDir = `${armLabel}/${trialFolder}`;
        if (!Number.isSafeInteger(trial) || trial < 1 || trialLabel(trial) !== trialFolder) {
          throw new SkillforgeError(
            "INVALID_ARTIFACT",
            `${relativeDir} is not a trial folder name that skillforge writes (expected ${trialLabel(trial)}).`,
          );
        }
        const trialDir = path.join(dir, CASES_DIR, evalId, arm, trialFolder);
        if (!(await exists(path.join(trialDir, RUN_FILE)))) {
          interrupted.push(relativeDir);
          continue;
        }
        const record = parseArtifact(
          archived ? archivedRunRecordSchema : runRecordSchema,
          `${relativeDir}/${RUN_FILE}`,
          await readArtifactText(path.join(trialDir, RUN_FILE), `${relativeDir}/${RUN_FILE}`),
        );
        const grading = parseArtifact(
          gradingSchema,
          `${relativeDir}/${GRADING_FILE}`,
          await readArtifactText(
            path.join(trialDir, GRADING_FILE),
            `${relativeDir}/${GRADING_FILE}`,
          ),
        );
        if (
          grading.kind === "execution" &&
          grading.assertions.some(({ type }) => type === "taste")
        ) {
          throw new SkillforgeError(
            "INVALID_ARTIFACT",
            `${relativeDir}/${GRADING_FILE}: taste assertions are not supported yet in this version of Skillforge.`,
          );
        }
        checkTrialMatchesItsFolder(manifest, record, grading, {
          evalId,
          arm: canonicalArm,
          folderArm: arm,
          trial,
          relativeDir,
        });
        const key = `${evalId}/${canonicalArm}/${trial}`;
        found.push({
          key,
          order: planIndex.get(key) ?? Number.MAX_SAFE_INTEGER,
          result: { run: record, grading },
        });
      }
    }
  }
  found.sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : 1));

  const warnings: string[] = [];
  const comparisons = await readComparisons(dir, manifest, planIndex, warnings, archived);
  for (const entry of [manifest.skill, manifest.baseline]) {
    if (entry === undefined) continue;
    const problem = await snapshotProblem(dir, entry);
    if (problem !== null) warnings.push(problem);
  }
  const trials = found.map((entry) => entry.result);
  for (const { run } of trials) {
    if (run.arm === "without_skill") continue;
    const key = run.arm === "with_skill" ? "skill" : "baseline";
    const offered = manifest[key];
    if (!offered) continue;
    const fields = [];
    if (run.skillName !== offered.name) fields.push("skillName");
    if (run.skillSha256 !== offered.snapshotSha256) fields.push("skillSha256");
    if (fields.length > 0) {
      warnings.push(
        `${run.runId}: recorded skill identity does not match manifest.json (${key}): ${fields.join(" and ")}.`,
      );
    }
  }

  return {
    dir,
    manifest,
    suite,
    trials,
    comparisons,
    interrupted,
    warnings,
  };
}

/**
 * Reads the blind comparisons, each checked against its folder and the benchmark's arms. A pair
 * folder without a record is a comparison that did not finish, which is worth a warning only.
 */
async function readComparisons(
  dir: string,
  manifest: Manifest,
  planIndex: ReadonlyMap<string, number>,
  warnings: string[],
  archived: boolean,
): Promise<Comparison[]> {
  const found: Array<{ order: number; key: string; record: Comparison }> = [];
  const caseFolders = await listFolders(path.join(dir, COMPARISONS_DIR), COMPARISONS_DIR);
  if (caseFolders.length > 0 && manifest.blindComparison === undefined) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${COMPARISONS_DIR}/ holds blind comparisons, and its manifest planned none.`,
    );
  }
  for (const evalId of caseFolders) {
    const caseLabel = `${COMPARISONS_DIR}/${evalId}`;
    if (!ID_PATTERN.test(evalId)) {
      throw new SkillforgeError("INVALID_ARTIFACT", `${caseLabel} is not a safe case folder.`);
    }
    for (const trialFolder of await listFolders(
      path.join(dir, COMPARISONS_DIR, evalId),
      caseLabel,
    )) {
      const match = TRIAL_FOLDER.exec(trialFolder);
      if (!match?.[1]) continue;
      const trial = Number(match[1]);
      const relativeDir = `${caseLabel}/${trialFolder}`;
      if (!Number.isSafeInteger(trial) || trial < 1 || trialLabel(trial) !== trialFolder) {
        throw new SkillforgeError(
          "INVALID_ARTIFACT",
          `${relativeDir} is not a trial folder name that skillforge writes (expected ${trialLabel(trial)}).`,
        );
      }
      const file = path.join(dir, COMPARISONS_DIR, evalId, trialFolder, COMPARISON_RECORD_FILE);
      if (!(await exists(file))) {
        warnings.push(
          `${relativeDir} has no ${COMPARISON_RECORD_FILE}: that comparison did not finish.`,
        );
        continue;
      }
      const label = `${relativeDir}/${COMPARISON_RECORD_FILE}`;
      const record = parseArtifact(
        archived ? archivedComparisonSchema : comparisonSchema,
        label,
        await readArtifactText(file, label),
      );
      const problems: string[] = [];
      if (record.evalId !== evalId) problems.push(`it records case ${record.evalId}`);
      if (record.trial !== trial) problems.push(`it records trial ${record.trial}`);
      for (const arm of [record.labels.A, record.labels.B]) {
        if (!manifest.arms.includes(arm)) {
          problems.push(`it compares ${arm}, which the benchmark did not run`);
        } else {
          const index = planIndex.get(`${record.evalId}/${arm}/${record.trial}`);
          if (index === undefined || manifest.plan[index]?.caseKind !== "execution") {
            problems.push(`it compares ${arm} but its execution trial is not in the plan`);
          }
        }
      }
      const key = `${record.evalId}/with_skill/${record.trial}`;
      const order = planIndex.get(key);
      if (order === undefined) problems.push("its pair is not in the plan");
      if (problems.length > 0) {
        throw new SkillforgeError(
          "INVALID_ARTIFACT",
          `${relativeDir} does not match its place in the benchmark: ${problems.join("; ")}.`,
        );
      }
      found.push({ order: order ?? Number.MAX_SAFE_INTEGER, key, record });
    }
  }
  found.sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : 1));
  return found.map((entry) => entry.record);
}
