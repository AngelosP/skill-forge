import path from "node:path";
import { AuthoringRun } from "../authoring/session.ts";
import { preflightGate } from "../doctor/gate.ts";
import type { CopilotRunner } from "../runtime/copilot/runner.ts";
import type { ActivationMode, ActivationVerdict, RunStatus } from "../runtime/copilot/types.ts";
import { type Leftover, leftoverLines } from "../runtime/isolation/leftover.ts";
import { assertSafeSandboxRoot, defaultSandboxRoot } from "../runtime/isolation/workspace.ts";
import {
  ARTIFACT_SCHEMA_VERSION,
  type Arm,
  type BaselineArm,
  type BenchmarkKind,
  type Comparison,
  comparisonSchema,
  type PlannedTrial,
  type TriggerOutcome,
  type TriggerRule,
} from "../schemas/run.ts";
import { type ExecutionCase, rubricCriteriaOf } from "../schemas/suite.ts";
import { assertComparableBaseline, type LoadedSkill } from "../skills/repository.ts";
import { isToolSidePath } from "../skills/validator.ts";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";
import { canonicalize, isInside, toPosix } from "../utils/paths.ts";
import { redactText } from "../utils/redact.ts";
import { baselineArmOf } from "./analytics.ts";
import {
  benchmarkIdFor,
  initializeBenchmark,
  listIssues,
  randomSuffix,
  trialLabel,
  writeComparison,
} from "./artifacts.ts";
import {
  type BlindComparator,
  type BlindLabels,
  blindLabels,
  type ComparedOutput,
  SessionBlindComparator,
} from "./comparator.ts";
import { createExamplesGuard } from "./examples-guard.ts";
import { RUBRIC_RECORD_DIR, SessionRubricGrader } from "./model-grader.ts";
import { type BuiltPlan, buildPlan, type Selection } from "./plan.ts";
import { createScrubber, folderAndHomeMappings, homeMappings, type PathMapping } from "./scrub.ts";
import { type LoadedSuite, refuseOfferedSuiteCopy } from "./suite.ts";
import { prepareTaste, type TasteOptions } from "./taste-config.ts";
import { SessionTasteGrader, TASTE_RECORD_DIR } from "./taste-session.ts";
import { runTrial, type TrialContext, type TrialReport } from "./trial.ts";

export const DEFAULT_CONCURRENCY = 1;
/**
 * Every session starts its own runtime process, and the model service may rate-limit an account,
 * so a high setting can buy rate-limit errors, which make trials invalid rather than faster. The
 * cap is a precaution, not a measured limit: only 2 was run live.
 */
export const MAX_CONCURRENCY = 8;
export const DEFAULT_TIMEOUT_MS = 180_000;

export interface ExecuteOptions extends TasteOptions {
  skill: LoadedSkill;
  /** The earlier version run as the previous_skill arm; resolved and verified by the CLI. */
  baseline?: { skill: LoadedSkill; storeSnapshotId: string | null };
  suite: LoadedSuite;
  kind: BenchmarkKind;
  /** The folder that will hold the benchmark's own folder. */
  baseDir: string;
  model: string;
  repeats: number;
  /** Only decides which arm of a pair runs first. */
  seed: number;
  concurrency: number;
  /** Bounds the time from prompt to idle for one trial; startup has its own limit. */
  timeoutMs: number;
  startupTimeoutMs?: number;
  maxRuns: number;
  arms: readonly Arm[];
  selection: Selection;
  /** Where each trial's temporary workspace is made; defaults to a folder under the OS temp dir. */
  sandboxRoot?: string;
  /** Trigger trials default to any-time; execution always uses the any-time verdict. */
  triggerRule?: TriggerRule;
  /** The model that grades rubric criteria; defaults to `model`. Only an eval run has any. */
  graderModel?: string;
  /**
   * Compare the two arms' outputs of every scored pair in a blind session of the grader model.
   * Only an eval run with a baseline arm has pairs to compare.
   */
  blindCompare?: boolean;
  /**
   * "forced" injects the skill into every trial that is offered one, as `/name` would, so the run
   * measures the skill once in use rather than whether the model picks it. Only an eval run may
   * force it; the default is "auto".
   */
  activationMode?: ActivationMode;
}

export type ProgressEvent =
  | {
      type: "plan";
      benchmarkId: string;
      runDir: string;
      total: number;
      cases: number;
      repeats: number;
      arms: readonly Arm[];
      /** The most sessions that grade rubric criteria, besides the trials. */
      graderSessions: number;
      tasteSessions?: number;
      /** The most blind comparison sessions, besides the trials. */
      comparisonSessions: number;
      /** The model that grades and compares; null when nothing is judged by a model. */
      graderModel: string | null;
      activationMode: ActivationMode;
    }
  | { type: "trial-start"; index: number; total: number; evalId: string; arm: Arm; trial: number }
  | {
      type: "trial-done";
      index: number;
      total: number;
      evalId: string;
      arm: Arm;
      trial: number;
      status: RunStatus;
      valid: boolean;
      verdict: ActivationVerdict;
      outcome: TriggerOutcome | null;
      passed: boolean | null;
      wallTimeMs: number;
    }
  | { type: "compare-start"; index: number; total: number; evalId: string; trial: number }
  | {
      type: "compare-done";
      index: number;
      total: number;
      evalId: string;
      trial: number;
      /** The arm whose output was preferred, or `tie`; null when the comparison failed. */
      preferred: Arm | "tie" | null;
      wallTimeMs: number;
    };

export interface ExecuteDeps {
  runner: Pick<CopilotRunner, "run" | "preflight">;
  sdkVersion: string;
  toolVersion: string;
  environment: { os: string; node: string };
  platform: NodeJS.Platform;
  /** The user's home folder, replaced by a placeholder in every artifact. */
  home: string;
  now?: () => Date;
  /** Use this id for the benchmark folder instead of a generated one; an existing one is refused. */
  benchmarkId?: string;
  /** Aborting stops new trials from starting and cancels the ones in flight. */
  signal?: AbortSignal;
  /** Exact secret values to remove from every artifact, besides the patterns that are always removed. */
  knownSecrets?: readonly string[];
  /** The name of the variable the token came from, for the authentication message. */
  tokenSource?: string | null;
  /** Names of the passed variables that can change a run, for the manifest; never their values. */
  runtimeVariables?: readonly string[];
  /** Directories appended to the runtime's PATH, for the manifest. */
  addedPathDirs?: readonly string[];
  /** A callback that throws is ignored: progress output must never fail a benchmark. */
  onProgress?: (event: ProgressEvent) => void;
}

export interface ExecutionResult {
  runDir: string;
  benchmarkId: string;
  planned: number;
  /** Trials that wrote a `run.json`. */
  recorded: number;
  /** Recorded trials that cannot be scored; they are reported, never counted as failures. */
  invalid: number;
  /** Failed taste judgments do not invalidate execution evidence, but are not a clean finish. */
  tasteFailures?: number;
  /** True when the benchmark stopped before every planned trial had started. */
  aborted: boolean;
  /** Things the preflight noticed that did not stop the benchmark. */
  warnings: string[];
  /**
   * Runtimes that may still be running and temporary workspaces that are still on disk, from the
   * check and from every trial. They do not change what a trial measured, but they do need
   * attention, so a benchmark that left any is not reported as a clean finish.
   */
  leftovers: Leftover[];
}

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

export function checkOptions(options: ExecuteOptions): void {
  const { concurrency, timeoutMs, startupTimeoutMs, skill, baseline, arms } = options;
  if (arms.includes("previous_skill") !== (baseline !== undefined)) {
    throw usage("A baseline skill must be given exactly when the previous_skill arm is planned.");
  }
  if (baseline !== undefined) assertComparableBaseline(skill, baseline.skill);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    throw usage(
      `--concurrency must be a whole number from 1 to ${MAX_CONCURRENCY}, not ${concurrency}.`,
    );
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw usage(`The timeout must be a positive whole number of milliseconds, not ${timeoutMs}.`);
  }
  if (
    startupTimeoutMs !== undefined &&
    (!Number.isInteger(startupTimeoutMs) || startupTimeoutMs < 1)
  ) {
    throw usage(
      `The startup timeout must be a positive whole number of milliseconds, not ${startupTimeoutMs}.`,
    );
  }
  if (options.triggerRule !== undefined && options.kind !== "trigger") {
    throw usage("--trigger-rule applies only to trigger test.");
  }
  if (options.graderModel !== undefined) {
    if (options.kind !== "eval") {
      throw usage(
        "--grader-model applies only to eval run: a trigger test grades nothing by model.",
      );
    }
    if (options.graderModel.trim() === "") throw usage("--grader-model needs a model id.");
  }
  if (options.blindCompare === true) {
    if (options.kind !== "eval") {
      throw usage(
        "--blind-compare applies only to eval run: a trigger test grades activation, not outputs.",
      );
    }
    if (options.arms.length !== 2) {
      throw usage(
        "--blind-compare compares the skill's outputs with a baseline's, so it cannot be used with --skip-baseline.",
      );
    }
  }
  if (options.tasteJudge !== undefined && options.kind !== "eval") {
    throw usage("--taste-judge applies only to eval run.");
  }
  checkActivation(options);
}

function checkActivation({ activationMode, kind, skill, baseline }: ExecuteOptions): void {
  if (activationMode !== "forced") return;
  if (kind !== "eval") {
    throw usage(
      "--activation forced applies only to eval run: a skill that is injected cannot measure whether the model picks it, which is all a trigger test measures.",
    );
  }
  const refused = [
    { label: `The skill ${skill.name}`, loaded: skill },
    ...(baseline
      ? [{ label: `The baseline at ${baseline.skill.dir}`, loaded: baseline.skill }]
      : []),
  ].find(({ loaded }) => loaded.frontmatter["user-invocable"] === false);
  if (refused !== undefined) {
    throw usage(
      `${refused.label} sets user-invocable: false, so the runtime offers no /${refused.loaded.name} command to inject it with (it answers "Unknown slash command"). Use --activation auto, or allow the command.`,
    );
  }
}

/** A grader model chosen for a plan that has nothing for it to grade or compare. */
export function gradingWarnings(
  { graderModel }: ExecuteOptions,
  plan: Pick<BuiltPlan, "graderSessions" | "comparisonSessions"> & { tasteSessions?: number },
): string[] {
  if (
    graderModel === undefined ||
    plan.graderSessions > 0 ||
    plan.comparisonSessions > 0 ||
    (plan.tasteSessions ?? 0) > 0
  ) {
    return [];
  }
  return [
    `--grader-model ${graderModel} has nothing to grade: no selected execution case has rubric criteria.`,
  ];
}

/**
 * A benchmark stores the suite exactly as it was read, and records the hash of the file's bytes.
 * Text that is not valid UTF-8 would not round-trip, so the stored copy would not match its hash.
 */
function checkSuiteText(suite: LoadedSuite): void {
  if (sha256Hex(suite.rawText) !== suite.sha256) {
    throw new SkillforgeError(
      "INVALID_SUITE",
      `${suite.file} is not valid UTF-8 text, so it cannot be stored in a benchmark exactly as it was read. Save it as UTF-8.`,
    );
  }
}

function throwIfCancelled(signal: AbortSignal | undefined, when: string): void {
  if (signal?.aborted) {
    throw new SkillforgeError("CANCELLED", `The benchmark was cancelled ${when}.`);
  }
}

/**
 * The benchmark folder gets a copy of the skill, and every trial copies its fixture into a
 * workspace and re-reads it to prove it unchanged. Results or workspaces made inside either would
 * be copied into themselves, or would change what is being measured.
 */
async function refuseOverlap(
  { skill, baseline, suite }: Pick<ExecuteOptions, "skill" | "baseline" | "suite">,
  fixtures: readonly { caseId: string; path: string; declaredPath: string }[],
  baseDir: string,
  sandboxRoot: string,
): Promise<void> {
  const skillDir = await canonicalize(skill.dir);
  if (isInside(skillDir, baseDir)) {
    throw usage(
      `The output folder ${baseDir} is inside the skill folder ${skillDir}. A benchmark copies the skill into its own folder, so the copy would contain its own results. Choose another folder with --out.`,
    );
  }
  const baselineDir = baseline === undefined ? null : await canonicalize(baseline.skill.dir);
  if (baselineDir !== null) {
    if (isInside(baselineDir, baseDir)) {
      throw usage(
        `The output folder ${baseDir} is inside the baseline skill folder ${baselineDir}. A benchmark copies the baseline, so the copy would contain its own results. Choose another folder with --out.`,
      );
    }
    if (isInside(skillDir, baselineDir) || isInside(baselineDir, skillDir)) {
      throw usage("The candidate and baseline skill folders must not be inside one another.");
    }
    if (
      isInside(baselineDir, suite.file) &&
      !isToolSidePath(toPosix(path.relative(baselineDir, suite.file)))
    ) {
      throw new SkillforgeError(
        "INVALID_SUITE",
        "The suite file is inside the baseline skill folder but outside evals/, so it would be copied into the snapshot the model can read. Move it under evals/ or outside the baseline skill folder.",
      );
    }
  }
  refuseOfferedSuiteCopy(suite, skill.files, "candidate");
  if (baseline !== undefined) refuseOfferedSuiteCopy(suite, baseline.skill.files, "baseline");

  for (const fixture of fixtures) {
    const containedSkill = isInside(fixture.path, skillDir)
      ? "candidate"
      : baselineDir !== null && isInside(fixture.path, baselineDir)
        ? "baseline"
        : null;
    if (containedSkill !== null) {
      throw new SkillforgeError(
        "INVALID_SUITE",
        `case "${fixture.caseId}": fixture "${fixture.declaredPath}" is or contains the ${containedSkill} skill folder. A fixture is copied into the workspace the model can read. Keep fixtures in a folder of their own beside the suite file.`,
      );
    }
    if (isInside(fixture.path, baseDir)) {
      throw usage(
        `The output folder ${baseDir} is inside the fixture of case "${fixture.caseId}" (${fixture.path}). Results written there would change the fixture while trials run, which makes every trial invalid. Choose another folder with --out.`,
      );
    }
    if (isInside(fixture.path, sandboxRoot)) {
      throw usage(
        `The sandbox folder ${sandboxRoot} is inside the fixture of case "${fixture.caseId}" (${fixture.path}). Each trial copies the fixture into a workspace made there, so the fixture would be copied into itself. Choose another folder with --sandbox-root.`,
      );
    }
  }
}

/**
 * Refuses unsafe folders and inputs that would expose a skill or the suite to the wrong trial.
 * It only reads paths and loaded metadata, so the CLI runs it before starting the runtime. The
 * benchmark then uses the canonical folders it returns.
 */
export async function checkPlacement(
  options: ExecuteOptions,
  plan: Pick<BuiltPlan, "cases">,
  home: string,
): Promise<{ baseDir: string; sandboxRoot: string }> {
  const sandboxRoot = await assertSafeSandboxRoot(
    options.sandboxRoot ?? defaultSandboxRoot(),
    home,
  );
  const baseDir = await canonicalize(options.baseDir);
  const fixtures = plan.cases.flatMap((testCase) => {
    const declaredPath = testCase.fixture;
    if (declaredPath === undefined) return [];
    const fixture = options.suite.fixtureOf(testCase);
    return fixture === null ? [] : [{ caseId: testCase.id, path: fixture.path, declaredPath }];
  });
  await refuseOverlap(options, fixtures, baseDir, sandboxRoot);
  return { baseDir, sandboxRoot };
}

function scrubMappingsFor(runDir: string, deps: ExecuteDeps): Promise<PathMapping[]> {
  return folderAndHomeMappings(
    { path: runDir, replacement: "<benchmark>" },
    deps.home,
    deps.platform,
  );
}

/**
 * What of the host can change a run, for the manifest. The manifest is written once and not
 * scrubbed afterwards, so the home folder is replaced here; variables are named, never valued.
 */
async function manifestEnvironment(options: ExecuteOptions, deps: ExecuteDeps) {
  const scrub = createScrubber(await homeMappings(deps.home, deps.platform));
  return {
    ...deps.environment,
    tokenSource: deps.tokenSource ?? null,
    variables: [...(deps.runtimeVariables ?? [])].sort(),
    addedPathDirs: (deps.addedPathDirs ?? []).map(scrub),
    sandboxRoot: options.sandboxRoot === undefined ? ("default" as const) : ("custom" as const),
  };
}

interface PoolOutcome {
  /** How many items were handed to `work`. */
  started: number;
  failure: { error: unknown } | null;
}

/**
 * Runs `work` over `items` in order with at most `concurrency` at a time. After a failure, or
 * once `shouldStop` says so, nothing new is started, and the items already running finish.
 */
async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  shouldStop: () => boolean,
  work: (item: T, index: number) => Promise<void>,
): Promise<PoolOutcome> {
  const outcome: PoolOutcome = { started: 0, failure: null };
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (outcome.failure === null && !shouldStop()) {
      const index = cursor;
      const item = items[index];
      if (item === undefined) return;
      cursor += 1;
      outcome.started += 1;
      try {
        await work(item, index);
      } catch (error) {
        outcome.failure ??= { error };
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return outcome;
}

/** One (case, trial) pair whose two trials were both scored, with what each arm produced. */
interface BlindPair {
  evalId: string;
  trial: number;
  outputs: ReadonlyMap<Arm, ComparedOutput>;
}

/** The pairs, in plan order, that a blind comparison can judge: both of their trials were kept. */
function blindPairs(
  plan: readonly PlannedTrial[],
  reports: readonly TrialReport[],
  arms: readonly Arm[],
): BlindPair[] {
  const kept = new Map<string, ComparedOutput>();
  for (const report of reports) {
    if (report.compared !== null) {
      kept.set(`${report.evalId}/${report.arm}/${report.trial}`, report.compared);
    }
  }
  const pairs: BlindPair[] = [];
  const seen = new Set<string>();
  for (const entry of plan) {
    const key = `${entry.evalId}/${entry.trial}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const outputs = new Map<Arm, ComparedOutput>();
    for (const arm of arms) {
      const output = kept.get(`${entry.evalId}/${arm}/${entry.trial}`);
      if (output !== undefined) outputs.set(arm, output);
    }
    if (outputs.size === arms.length)
      pairs.push({ evalId: entry.evalId, trial: entry.trial, outputs });
  }
  return pairs;
}

function comparedBaseline(arms: readonly Arm[]): BaselineArm {
  const baseline = baselineArmOf(arms);
  if (baseline === null) {
    throw new SkillforgeError("INTERNAL", "A blind comparison needs a baseline arm.");
  }
  return baseline;
}

/**
 * Compares one pair and builds its record. A comparison that failed is recorded with why; it is
 * an estimate that did not happen, not a failure of the benchmark.
 */
async function comparePair(
  comparator: BlindComparator,
  pair: BlindPair,
  testCase: ExecutionCase,
  labels: BlindLabels,
  clean: (text: string) => string,
): Promise<Comparison> {
  const outputOf = (arm: Arm): ComparedOutput => {
    const output = pair.outputs.get(arm);
    if (output === undefined) {
      throw new SkillforgeError("INTERNAL", `The ${arm} output of "${pair.evalId}" was not kept.`);
    }
    return output;
  };
  const result = await comparator.compare({
    label: `compare-${pair.evalId}-${trialLabel(pair.trial)}`,
    task: clean(testCase.prompt),
    criteria: rubricCriteriaOf(testCase),
    A: outputOf(labels.A),
    B: outputOf(labels.B),
  });
  const record = {
    schemaVersion: ARTIFACT_SCHEMA_VERSION,
    evalId: pair.evalId,
    trial: pair.trial,
    labels: { A: labels.A, B: labels.B },
    ...(result.ok
      ? {
          winner: result.answer.winner,
          preferred: result.answer.winner === "tie" ? "tie" : labels[result.answer.winner],
          reasoning: clean(result.answer.reasoning),
          error: null,
        }
      : {
          winner: null,
          preferred: null,
          reasoning: null,
          error: {
            code: errorCode(result.error) ?? "INTERNAL",
            message: clean(errorMessage(result.error)),
          },
        }),
    comparator: result.session,
  };
  const parsed = comparisonSchema.safeParse(record);
  if (!parsed.success) {
    throw new SkillforgeError(
      "INTERNAL",
      `The blind comparison of "${pair.evalId}", trial ${pair.trial}, did not match its own schema:\n${listIssues(parsed.error)}`,
    );
  }
  return parsed.data;
}

/** Keeps the failure's code, says where the partial results are, and what was left behind so far. */
function withPartialResults(
  error: unknown,
  runDir: string,
  benchmarkId: string,
  leftovers: readonly Leftover[],
): SkillforgeError {
  const code = error instanceof SkillforgeError ? error.code : "INTERNAL";
  const details = error instanceof SkillforgeError ? error.details : undefined;
  return new SkillforgeError(
    code,
    `${errorMessage(error)}\n(The trials recorded so far are in ${runDir}.)${leftoverLines(leftovers)}`,
    { details: { ...details, runDir, benchmarkId }, cause: error },
  );
}

/**
 * Plans and runs a benchmark: the preflight, then every trial, each into its own folder of the
 * benchmark. It writes the trials and the manifest and nothing derived from them; a report is
 * built from the folder afterwards, so a benchmark that was interrupted can still be reported.
 */
export async function executeBenchmark(
  options: ExecuteOptions,
  deps: ExecuteDeps,
): Promise<ExecutionResult> {
  const now = deps.now ?? (() => new Date());
  checkOptions(options);
  checkSuiteText(options.suite);
  const plan = buildPlan(options.suite, {
    kind: options.kind,
    repeats: options.repeats,
    arms: options.arms,
    seed: options.seed,
    selection: options.selection,
    maxRuns: options.maxRuns,
    ...(options.tasteJudge === undefined ? {} : { tasteJudge: options.tasteJudge }),
    ...(options.blindCompare === true ? { blindCompare: true } : {}),
  });
  throwIfCancelled(deps.signal, "before it started");

  const { baseDir, sandboxRoot } = await checkPlacement(options, plan, deps.home);

  const graderModel = options.graderModel ?? options.model;
  const taste = await prepareTaste(options, options.skill.dir, graderModel);
  const guard = await createExamplesGuard(
    options.skill,
    options.baseline?.skill,
    taste !== null && "storeSha256" in taste ? [taste.storeSha256] : [],
  );
  const grading = plan.graderSessions > 0;
  const comparing = plan.comparisonSessions > 0;
  const judging = grading || comparing || plan.tasteSessions > 0;
  const gate = await preflightGate(
    deps,
    sandboxRoot,
    options.model,
    options.startupTimeoutMs,
    judging ? [{ model: graderModel, flag: "--grader-model" }] : [],
  );
  const leftovers: Leftover[] = [...gate.leftovers];
  throwIfCancelled(deps.signal, "while it was checking the runtime");

  const fixedId = deps.benchmarkId;
  const created = now();
  const runtime = gate.report.runtime.state === "ok" ? gate.report.runtime.value : null;
  const initialized = await initializeBenchmark({
    baseDir,
    makeId:
      fixedId === undefined
        ? () => benchmarkIdFor(options.kind, options.skill.name, now(), randomSuffix())
        : () => fixedId,
    skill: options.skill,
    ...(options.baseline === undefined ? {} : { baseline: options.baseline }),
    suite: options.suite,
    ...(taste !== null && "snapshotText" in taste ? { examplesSnapshot: taste.snapshotText } : {}),
    settings: {
      kind: options.kind,
      createdAt: created.toISOString(),
      tool: { name: "skillforge", version: deps.toolVersion },
      model: options.model,
      activationMode: options.activationMode ?? "auto",
      ...(grading ? { modelGrading: { model: graderModel } } : {}),
      ...(comparing ? { blindComparison: { model: graderModel } } : {}),
      ...(taste === null ? {} : { tasteJudge: taste.manifest }),
      repeats: options.repeats,
      seed: options.seed,
      concurrency: options.concurrency,
      timeoutMs: options.timeoutMs,
      maxRuns: options.maxRuns,
      arms: [...options.arms],
      selection: {
        caseIds: [...options.selection.caseIds],
        tags: [...options.selection.tags],
      },
      runtime: {
        sdkVersion: deps.sdkVersion,
        runtimeVersion: runtime?.version ?? null,
        protocolVersion: runtime?.protocolVersion ?? null,
      },
      environment: await manifestEnvironment(options, deps),
      plan: plan.trials,
    },
  });

  const emit = (event: ProgressEvent): void => {
    try {
      deps.onProgress?.(event);
    } catch {
      // Progress output is a courtesy; its failure must not cost the results.
    }
  };
  const total = plan.trials.length;
  emit({
    type: "plan",
    benchmarkId: initialized.benchmarkId,
    runDir: initialized.dir,
    total,
    cases: plan.cases.length,
    repeats: options.repeats,
    arms: options.arms,
    graderSessions: plan.graderSessions,
    tasteSessions: plan.tasteSessions,
    comparisonSessions: plan.comparisonSessions,
    graderModel: judging ? graderModel : null,
    activationMode: options.activationMode ?? "auto",
  });

  const snapshots = {
    with_skill: initialized.snapshot,
    previous_skill: initialized.baselineSnapshot,
    without_skill: null,
  };
  // The grader and comparator sessions keep their records inside the benchmark folder, numbered
  // as they start.
  let gradingRun: AuthoringRun | null = null;
  if (grading || comparing) {
    try {
      gradingRun = await AuthoringRun.start(
        {
          runner: deps.runner,
          sdkVersion: deps.sdkVersion,
          toolVersion: deps.toolVersion,
          platform: deps.platform,
          home: deps.home,
          now,
          knownSecrets: deps.knownSecrets ?? [],
          tokenSource: deps.tokenSource ?? null,
          onLeftover: (leftover) => {
            leftovers.push(leftover);
          },
          ...(deps.signal ? { signal: deps.signal } : {}),
        },
        {
          model: graderModel,
          timeoutMs: options.timeoutMs,
          ...(options.startupTimeoutMs === undefined
            ? {}
            : { startupTimeoutMs: options.startupTimeoutMs }),
          sandboxRoot,
          noun: "grading session",
        },
        {
          baseDir: initialized.dir,
          kind: "grading",
          name: options.skill.name,
          id: RUBRIC_RECORD_DIR,
        },
      );
    } catch (error) {
      throw withPartialResults(error, initialized.dir, initialized.benchmarkId, leftovers);
    }
  }

  let tasteRun: AuthoringRun | null = null;
  if (taste !== null && "guidance" in taste) {
    try {
      tasteRun = await AuthoringRun.start(
        {
          ...deps,
          onProgress: undefined,
          onLeftover: (leftover) => {
            leftovers.push(leftover);
          },
        },
        {
          model: graderModel,
          timeoutMs: options.timeoutMs,
          sandboxRoot,
          noun: "taste judging session",
          ...(options.startupTimeoutMs === undefined
            ? {}
            : { startupTimeoutMs: options.startupTimeoutMs }),
        },
        {
          baseDir: initialized.dir,
          kind: "grading",
          name: options.skill.name,
          id: TASTE_RECORD_DIR,
        },
      );
    } catch (error) {
      throw withPartialResults(error, initialized.dir, initialized.benchmarkId, leftovers);
    }
  }
  const context: TrialContext = {
    runner: deps.runner,
    suite: options.suite,
    cases: new Map(plan.cases.map((testCase) => [testCase.id, testCase])),
    benchmarkId: initialized.benchmarkId,
    benchmarkDir: initialized.dir,
    snapshotFor: (arm) => snapshots[arm],
    triggerRule: options.triggerRule ?? "any-time",
    model: options.model,
    activationMode: options.activationMode ?? "auto",
    rubricGrader: gradingRun === null || !grading ? null : new SessionRubricGrader(gradingRun),
    taste,
    tasteGrader:
      tasteRun !== null && taste !== null && "guidance" in taste
        ? new SessionTasteGrader(tasteRun, taste.guidance)
        : null,
    checkInputs: async (fixture, workspaceDir, arm) => {
      await guard.checkTrial(fixture, workspaceDir, [snapshots[arm]]);
    },
    keepForComparison: comparing,
    timeoutMs: options.timeoutMs,
    startupTimeoutMs: options.startupTimeoutMs,
    sandboxRoot,
    platform: deps.platform,
    environment: deps.environment,
    sdkVersion: deps.sdkVersion,
    scrubMappings: await scrubMappingsFor(initialized.dir, deps),
    knownSecrets: deps.knownSecrets ?? [],
    signal: deps.signal,
    now,
    onLeftover: (leftover) => {
      leftovers.push(leftover);
    },
  };

  const reports: TrialReport[] = [];
  const outcome = await runPool(
    plan.trials,
    options.concurrency,
    () => deps.signal?.aborted === true,
    async (planned, index) => {
      emit({
        type: "trial-start",
        index: index + 1,
        total,
        evalId: planned.evalId,
        arm: planned.arm,
        trial: planned.trial,
      });
      const report = await runTrial(context, planned);
      reports.push(report);
      emit({
        type: "trial-done",
        index: index + 1,
        total,
        evalId: report.evalId,
        arm: report.arm,
        trial: report.trial,
        status: report.status,
        valid: report.validForScoring,
        verdict: report.verdict,
        outcome: report.outcome,
        passed: report.passed,
        wallTimeMs: report.wallTimeMs,
      });
    },
  );
  if (outcome.failure !== null) {
    throw withPartialResults(
      outcome.failure.error,
      initialized.dir,
      initialized.benchmarkId,
      leftovers,
    );
  }

  // Once every trial is done, each pair whose two trials were both scored is compared blind.
  const comparator =
    comparing && gradingRun !== null ? new SessionBlindComparator(gradingRun) : null;
  const pairs = comparator === null ? [] : blindPairs(plan.trials, reports, options.arms);
  let comparisonsStarted = 0;
  if (comparator !== null && pairs.length > 0) {
    const baselineArm = comparedBaseline(options.arms);
    const scrub = createScrubber(context.scrubMappings);
    const cleanText = (text: string): string =>
      scrub(redactText(text, { knownSecrets: context.knownSecrets }));
    const compared = await runPool(
      pairs,
      options.concurrency,
      () => deps.signal?.aborted === true,
      async (pair, index) => {
        emit({
          type: "compare-start",
          index: index + 1,
          total: pairs.length,
          evalId: pair.evalId,
          trial: pair.trial,
        });
        const testCase = context.cases.get(pair.evalId);
        if (testCase?.kind !== "execution") {
          throw new SkillforgeError("INTERNAL", `"${pair.evalId}" is not an execution case.`);
        }
        const record = await comparePair(
          comparator,
          pair,
          testCase,
          blindLabels(options.seed, pair.evalId, pair.trial, baselineArm),
          cleanText,
        );
        await writeComparison(initialized.dir, record);
        emit({
          type: "compare-done",
          index: index + 1,
          total: pairs.length,
          evalId: pair.evalId,
          trial: pair.trial,
          preferred: record.preferred,
          wallTimeMs: record.comparator?.wallTimeMs ?? 0,
        });
      },
    );
    comparisonsStarted = compared.started;
    if (compared.failure !== null) {
      throw withPartialResults(
        compared.failure.error,
        initialized.dir,
        initialized.benchmarkId,
        leftovers,
      );
    }
  }

  return {
    runDir: initialized.dir,
    benchmarkId: initialized.benchmarkId,
    planned: total,
    recorded: reports.length,
    invalid: reports.filter((report) => !report.validForScoring).length,
    ...(options.tasteJudge === "ai"
      ? { tasteFailures: reports.filter((report) => report.tasteFailed).length }
      : {}),
    aborted: outcome.started < total || comparisonsStarted < pairs.length,
    warnings: [
      ...gradingWarnings(options, plan),
      ...gate.warnings,
      ...(gradingRun?.warnings ?? []),
      ...(tasteRun?.warnings ?? []),
      ...reports.flatMap((report) =>
        report.tasteFailed
          ? [
              `${report.evalId} (${report.arm}, trial ${report.trial}): judge unverified (failed): ${report.tasteFailure ?? "No usable judgment."}`,
            ]
          : [],
      ),
      ...(taste !== null && "certainty" in taste && taste.certainty.state !== "current"
        ? [`judge unverified (${taste.certainty.state}): ${taste.certainty.reasons.join("; ")}`]
        : []),
    ],
    leftovers,
  };
}
