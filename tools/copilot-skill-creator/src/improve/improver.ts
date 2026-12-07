import path from "node:path";
import { scanCopiedPassages } from "../authoring/copy-guard.ts";
import { composeCandidate, measureSource } from "../authoring/seed.ts";
import { type AuthoringDeps, AuthoringRun, recordId } from "../authoring/session.ts";
import { createRunDir, REVIEW_HTML, randomSuffix, readBenchmark } from "../evals/artifacts.ts";
import { styleNoteSha256 } from "../evals/examples.ts";
import { type ExecuteDeps, type ExecutionResult, executeBenchmark } from "../evals/executor.ts";
import type { HoldoutSplit } from "../evals/holdout.ts";
import { createScrubber, folderAndHomeMappings, scrubDeep } from "../evals/scrub.ts";
import type { LoadedSuite } from "../evals/suite.ts";
import type { TasteJudgeMode } from "../evals/taste-judge.ts";
import type { OptimizeDeps } from "../optimize/optimizer.ts";
import { ratioText } from "../optimize/score.ts";
import { finalizeBenchmark } from "../reporting/benchmark.ts";
import { assertPlainReviewPath } from "../reporting/review-files.ts";
import { describeLeftover } from "../runtime/isolation/leftover.ts";
import { assertSafeSandboxRoot } from "../runtime/isolation/workspace.ts";
import {
  type CopyGuardRecord,
  IMPROVE_PAUSE_SCHEMA_VERSION,
  type ImprovePause,
  improvePauseSchema,
  type PausedIteration,
} from "../schemas/improve-pause.ts";
import type { BenchmarkKind } from "../schemas/run.ts";
import { diffTrees } from "../skills/diff.ts";
import { type LoadedSkill, loadSkill } from "../skills/repository.ts";
import { isToolSidePath, validateSkillDir } from "../skills/validator.ts";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import {
  copyTreeSafe,
  hashTree,
  stableStringify,
  writeDerivedFile,
  writeJsonImmutable,
} from "../utils/fs-safe.ts";
import { sha256Hex } from "../utils/hash.ts";
import { resolveInside } from "../utils/paths.ts";
import { redactText } from "../utils/redact.ts";
import { plural } from "../utils/text.ts";
import { analyzeBenchmark, readFinalAnswer } from "./analysis.ts";
import type { ReviewRecord } from "./feedback.ts";
import { type ImprovementPlan, PATIENCE, planImprovement } from "./plan.ts";
import { renderImprovementReport } from "./report.ts";
import {
  type ExecCaseResult,
  type ExecScore,
  executionResults,
  improvementDecision,
  isPerfectExecution,
  scoreExecution,
  scoreTriggers,
  type TriggerScore,
  triggerCheck,
} from "./score.ts";
import { type Improvement, improveSkill, type ShownFailure, shownFailures } from "./session.ts";
import {
  anyTaste,
  checkJudge,
  copyGuardRecord,
  copyGuardWarning,
  holdoutMentions,
  type ImproveTaste,
  JudgeNotVerified,
  noteFor,
  pauseFileName,
  readTasteRun,
  type TasteRun,
  tasteBlocks,
  tasteCaseIds,
  tasteSection,
  type VerdictState,
  verdictState,
} from "./taste.ts";

/** Not `improvement.json`, which is what each improvement session writes about its own change. */
export const IMPROVE_JSON = "improve.json";
export const IMPROVE_MD = "report.md";

export interface ImproveSettings {
  model: string;
  /** Trials of each case in every evaluation. */
  repeats: number;
  /** The most revisions to ask for and evaluate. */
  iterations: number;
  /** Repair sessions each revision may take after its first attempt. */
  maxRepairs: number;
  seed: number;
  concurrency: number;
  /** Bounds one trial. */
  trialTimeoutMs: number;
  /** Bounds one improvement session. */
  sessionTimeoutMs: number;
  /** The most model sessions the whole run may start. */
  maxRuns: number;
  sandboxRoot: string;
}

export type ImproveDeps = OptimizeDeps;

export interface ImproveInput {
  /** The skill folder. It is copied first, and only the copy is used. */
  sourceDir: string;
  name: string;
  suite: LoadedSuite;
  /** The folder that holds the run's record folder. */
  recordBase: string;
  /** The author's notes as rendered context, or "none". Every improvement session sees them. */
  notes: string;
  /** A person's review of the output; every improvement session sees it, and no promotion uses it. */
  review: { text: string; record: ReviewRecord } | null;
  settings: ImproveSettings;
  /** Only for a suite with taste checks; without it the run is exactly as before. */
  taste?: ImproveTaste;
  /** Continue a human-taste run that paused for verdicts, in its own record folder. */
  resume?: { dir: string; pause: ImprovePause; n: number };
}

export type ImproveStopReason =
  | "perfect"
  | "nothing-to-fix"
  | "unscored"
  | "patience"
  | "iterations"
  | "cancelled"
  | "failed"
  | "awaiting-review"
  | "judge-not-verified";

export type ImproveOutcome = "promoted" | "not-promoted" | "no-change" | "no-revision";

interface EvaluationBase {
  label: string;
  /** The benchmark folder, relative to the record. */
  benchmark: string;
  planned: number;
  recorded: number;
  invalid: number;
  /** Trials and grading sessions. */
  sessions: number;
  /** As the runtime reported it; null when no session reported any. */
  premiumRequests: number | null;
  unreportedSessions: number;
}

export interface ExecEvaluation extends EvaluationBase {
  cases: ExecCaseResult[];
  score: ExecScore;
}

export interface TriggerEvaluation extends EvaluationBase {
  score: TriggerScore;
}

export interface SkillVersion {
  /** The skill folder, relative to the record. */
  dir: string;
  skillMdSha256: string;
  treeSha256: string;
}

export interface IterationRecord {
  n: number;
  /** The improvement session's record folder, relative to the record. */
  session: string;
  sessions: number;
  premiumRequests: number;
  unreportedSessions: number;
  /** The failing cases the session was shown, and those left out to keep the prompt short. */
  shown: string[];
  omitted: string[];
  attempts: number;
  /** What the chosen attempt still fell short on; none of it made the attempt unusable. */
  problems: string[];
  /** The session's own account of what failed and what it changed; never used as evidence. */
  improvement: Improvement | null;
  candidate: SkillVersion | null;
  /** The files that differ from the version the session started from. */
  changed: { added: number; removed: number; modified: number } | null;
  evaluation: ExecEvaluation | null;
  outcome: ImproveOutcome;
  reason: string;
  /** With taste checks only: the candidate on the held-aside cases. */
  holdout?: ExecEvaluation | null;
  /** With taste checks only: what kept the candidate from promotion beyond the plain rule. */
  guards?: string[];
  /** With saved examples only: passages of them found in the candidate. Never blocks. */
  copyGuard?: CopyGuardRecord;
}

export interface TriggerCheckRecord {
  original: TriggerEvaluation;
  winner: TriggerEvaluation;
  /** Whether the winner is still used as the original is; null when it could not be told. */
  holds: boolean | null;
  reason: string;
}

export interface ImproveRecord {
  schemaVersion: 1;
  id: string;
  skill: string;
  tool: { name: "skillforge"; version: string };
  startedAt: string;
  finishedAt: string;
  model: string;
  settings: {
    repeats: number;
    iterations: number;
    maxRepairs: number;
    seed: number;
    concurrency: number;
    trialTimeoutMs: number;
    sessionTimeoutMs: number;
    maxRuns: number;
    patience: number;
  };
  suite: { id: string; sha256: string };
  cases: { execution: string[]; trigger: string[] };
  maxSessions: number;
  /** Kept as it was in every revision: it decides when the skill is used. */
  description: string;
  notes: boolean;
  /** The review every improvement session was shown; null when none was given. */
  review: ReviewRecord | null;
  original: SkillVersion & { evaluation: ExecEvaluation | null; holdout?: ExecEvaluation | null };
  iterations: IterationRecord[];
  /** The best revision promoted, and whether it may replace the skill. */
  winner: {
    iteration: number;
    dir: string;
    score: ExecScore;
    offered: boolean;
    reason: string;
  } | null;
  /** Null unless a winner was promoted and the run reached a normal stop. */
  triggers: TriggerCheckRecord | null;
  stop: {
    reason: ImproveStopReason;
    message: string;
    error: { code: string; message: string } | null;
  };
  usage: { sessions: number; premiumRequests: number; unreportedSessions: number };
  /** With taste checks only: who judged taste, and the cases no improvement session saw. */
  taste?: {
    judge: TasteJudgeMode;
    holdout: HoldoutSplit;
    /** Review entries on held-aside cases left out of what the sessions were shown. */
    reviewDropped: number;
    /** Whether saved examples existed for the copy guard to check against. */
    examples: boolean;
  };
}

export interface ImproveResult {
  dir: string;
  record: ImproveRecord;
  files: { json: string; markdown: string };
  /**
   * The winner, ready to be placed: one that was promoted, in a run that ended normally, and that
   * is still used as the original is, or whose suite has no trigger cases to tell.
   */
  winner: { iteration: number; dir: string } | null;
  /** Why the run ended early, for a cancellation or a failure; null otherwise. */
  error: SkillforgeError | null;
  /** For the screen only: they can name folders of this machine, so the record does not keep them. */
  warnings: string[];
  /** Set only when a human-taste run stopped to wait for verdicts. */
  pause?: {
    file: string;
    awaiting: Array<{ runDir: string; review: string; pending: number }>;
  };
}

interface EvaluatedTaste {
  train: TasteRun;
  /** Notes a person saved on training outputs; the only verdict text a session may see. */
  notes: Map<string, string>;
  holdout: { evaluation: ExecEvaluation; runDir: string; taste: TasteRun };
}

/** A human-taste evaluation has outputs without a verdict, so the run must stop for review. */
class AwaitingReview extends Error {
  readonly awaiting: Array<{ runDir: string; benchmark: string; pending: number }>;
  constructor(awaiting: Array<{ runDir: string; benchmark: string; pending: number }>) {
    super("awaiting review");
    this.name = "AwaitingReview";
    this.awaiting = awaiting;
  }
}

/** A resume that found something changed since the pause; nothing is written. */
class ResumeRefused extends SkillforgeError {}

interface Evaluated {
  skill: LoadedSkill;
  version: SkillVersion;
  evaluation: ExecEvaluation;
  /** The benchmark folder, for reading what the session is shown. */
  runDir: string;
  /** 0 for the original. */
  iteration: number;
  /** With taste checks only. */
  taste?: EvaluatedTaste;
}

function relative(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join("/");
}

function versionOf(skill: LoadedSkill, root: string): SkillVersion {
  return {
    dir: relative(root, skill.dir),
    skillMdSha256: skill.skillMdSha256,
    treeSha256: skill.treeSha256,
  };
}

function asError(error: unknown): SkillforgeError {
  return error instanceof SkillforgeError
    ? error
    : new SkillforgeError("INTERNAL", errorMessage(error), { cause: error });
}

function checkSettings(settings: ImproveSettings): void {
  if (!Number.isInteger(settings.sessionTimeoutMs) || settings.sessionTimeoutMs < 1) {
    throw new SkillforgeError(
      "USAGE",
      `The session timeout must be a positive whole number of milliseconds, not ${settings.sessionTimeoutMs}.`,
    );
  }
}

/** The failures of a version that a change to its content could fix, as a session is shown them. */
async function failuresOf(
  evaluated: Evaluated,
  train?: ReadonlySet<string>,
): Promise<{ failures: ShownFailure[]; omitted: string[] }> {
  const analysis = analyzeBenchmark(await readBenchmark(evaluated.runDir));
  const answerOf = (caseId: string, trial: number) =>
    readFinalAnswer(evaluated.runDir, { evalId: caseId, arm: "with_skill", trial });
  if (train === undefined) return shownFailures(analysis, answerOf);
  const notes = evaluated.taste?.notes ?? new Map<string, string>();
  return shownFailures(analysis, answerOf, {
    allowed: train,
    noteOf: (caseId, trial) => noteFor(notes, caseId, trial),
  });
}

function differences(pairs: ReadonlyArray<readonly [string, unknown, unknown]>): string[] {
  return pairs
    .filter(([, was, now]) => stableStringify(was) !== stableStringify(now))
    .map(([what]) => what);
}

/**
 * Runs one improvement, from copying the skill to writing the record: it evaluates the skill,
 * shows a session the failures, evaluates the revision on the same cases, and keeps it only if
 * it does better. See docs/cli.md.
 */
export async function improveSkillLoop(
  input: ImproveInput,
  deps: ImproveDeps,
): Promise<ImproveResult> {
  const now = deps.now ?? (() => new Date());
  const { settings, suite, name, taste, resume } = input;
  checkSettings(settings);
  const plan: ImprovementPlan = planImprovement(
    suite,
    taste === undefined
      ? settings
      : { ...settings, taste: { judge: taste.judge, split: taste.split } },
  );
  if (resume !== undefined && taste?.judge !== "human") {
    throw new SkillforgeError(
      "USAGE",
      "--resume continues an improvement that paused for human taste verdicts; pass --taste-judge human.",
    );
  }
  const sandboxRoot = await assertSafeSandboxRoot(settings.sandboxRoot, deps.home);
  await measureSource({ dir: input.sourceDir, name });
  // What a paused run is checked against when it resumes.
  const inputs =
    taste?.judge === "human"
      ? {
          suiteSha256: suite.sha256,
          sourceTreeSha256: (await hashTree(input.sourceDir)).sha256,
          examplesSha256: taste.examples?.sha256 ?? null,
          styleNoteSha256: taste.examples ? styleNoteSha256(taste.examples.store) : null,
          notesSha256: sha256Hex(input.notes),
          reviewSha256: input.review ? sha256Hex(stableStringify(input.review.record)) : null,
        }
      : null;
  const pauseSettings = {
    model: settings.model,
    repeats: settings.repeats,
    iterations: settings.iterations,
    maxRepairs: settings.maxRepairs,
    seed: settings.seed,
    concurrency: settings.concurrency,
    trialTimeoutMs: settings.trialTimeoutMs,
    sessionTimeoutMs: settings.sessionTimeoutMs,
    maxRuns: settings.maxRuns,
  };
  let started: Date;
  let id: string;
  let dir: string;
  if (resume === undefined) {
    started = now();
    ({ id, dir } = await createRunDir(input.recordBase, () =>
      recordId("improve", name, started, randomSuffix()),
    ));
  } else {
    const { pause } = resume;
    dir = path.resolve(resume.dir);
    id = pause.id;
    started = new Date(pause.startedAt);
    const changed = differences([
      ["the skill name", pause.skill, name],
      ["the settings", pause.settings, pauseSettings],
      ["the suite", pause.inputs.suiteSha256, inputs?.suiteSha256],
      ["the original skill", pause.inputs.sourceTreeSha256, inputs?.sourceTreeSha256],
      ["the saved examples", pause.inputs.examplesSha256, inputs?.examplesSha256],
      ["the style note", pause.inputs.styleNoteSha256, inputs?.styleNoteSha256],
      ["the author's notes", pause.inputs.notesSha256, inputs?.notesSha256],
      ["the review (--feedback)", pause.inputs.reviewSha256, inputs?.reviewSha256],
      ["the held-aside split", pause.holdout, taste?.split],
    ]);
    if (changed.length > 0) {
      throw new SkillforgeError(
        "USAGE",
        `Cannot resume ${dir}: ${changed.join(", ")} changed since it paused. Resume with exactly the inputs and options it started with, or start a new improvement.`,
      );
    }
  }
  const sourceCopy = path.join(dir, "source", name);
  if (resume !== undefined) {
    const copied = await hashTree(sourceCopy).catch(() => null);
    if (copied?.sha256 !== resume.pause.inputs.sourceTreeSha256) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `Cannot resume ${dir}: its copy of the original skill changed since it paused.`,
      );
    }
  }
  const scrubPaths = createScrubber(
    await folderAndHomeMappings({ path: dir, replacement: "<record>" }, deps.home, deps.platform),
  );
  const scrub = (text: string) =>
    redactText(scrubPaths(text), { knownSecrets: deps.knownSecrets ?? [] });
  const say = (message: string): void => {
    try {
      deps.onProgress?.(message);
    } catch {
      // Progress output is a courtesy; it must never fail the run.
    }
  };
  const warnings: string[] = [];
  const warn = (...lines: string[]) => {
    for (const line of lines) if (!warnings.includes(line)) warnings.push(line);
  };
  say(`Record: ${dir}`);

  // Everything is built from this copy, so the run does not depend on when the source is read.
  if (resume === undefined) await copyTreeSafe(input.sourceDir, sourceCopy);
  const originalSkill = await loadSkill(sourceCopy);
  const description = originalSkill.description;
  const originalVersion = versionOf(originalSkill, dir);
  const benchmarksDir = path.join(dir, "benchmarks");
  // The held-aside evaluations live apart from the folders a session's failures come from.
  const holdoutDir = path.join(dir, "holdout");
  const tasted = tasteCaseIds(suite);
  const trainIds = new Set(plan.executionCases);
  const resumedEvaluations = new Map(
    (resume?.pause.evaluations ?? []).map((entry) => [entry.base.benchmark, entry]),
  );
  const resumedIterations = new Map(
    (resume?.pause.iterations ?? []).map((entry) => [entry.n, entry]),
  );
  const finished = new Map<string, ImprovePause["evaluations"][number]>();
  const refuse = (message: string) =>
    new ResumeRefused("INVALID_ARTIFACT", `Cannot resume ${dir}: ${message}`);
  /** A folder a pause names: a plain folder inside the record, or the resume is refused. */
  async function inRecord(relativeDir: string): Promise<string> {
    try {
      const resolved = await resolveInside(dir, relativeDir);
      await assertPlainReviewPath(resolved);
      return resolved;
    } catch (error) {
      throw refuse(
        `the pause names "${relativeDir}", which is not a plain folder inside the record: ${errorMessage(error)}`,
      );
    }
  }
  if (resume !== undefined) {
    for (const entry of resume.pause.evaluations) await inRecord(entry.base.benchmark);
    for (const entry of resume.pause.awaiting) await inRecord(entry.benchmark);
    for (const entry of resume.pause.iterations) {
      await inRecord(entry.session);
      if (entry.candidate !== null) await inRecord(entry.candidate.dir);
    }
  }

  const executeDeps: ExecuteDeps = {
    runner: deps.runner,
    sdkVersion: deps.sdkVersion,
    toolVersion: deps.toolVersion,
    environment: deps.environment,
    platform: deps.platform,
    home: deps.home,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
    ...(deps.knownSecrets ? { knownSecrets: deps.knownSecrets } : {}),
    ...(deps.tokenSource === undefined ? {} : { tokenSource: deps.tokenSource }),
    ...(deps.runtimeVariables ? { runtimeVariables: deps.runtimeVariables } : {}),
    ...(deps.addedPathDirs ? { addedPathDirs: deps.addedPathDirs } : {}),
    ...(deps.onTrialProgress ? { onProgress: deps.onTrialProgress } : {}),
  };
  const authoringDeps: AuthoringDeps = {
    runner: deps.runner,
    sdkVersion: deps.sdkVersion,
    toolVersion: deps.toolVersion,
    platform: deps.platform,
    home: deps.home,
    onProgress: say,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
    ...(deps.knownSecrets ? { knownSecrets: deps.knownSecrets } : {}),
    ...(deps.tokenSource === undefined ? {} : { tokenSource: deps.tokenSource }),
  };

  const usage = { sessions: 0, premiumRequests: 0, unreportedSessions: 0 };

  async function run(
    label: string,
    what: string,
    skill: LoadedSkill,
    kind: BenchmarkKind,
    caseIds: readonly string[],
    baseDir = benchmarksDir,
  ) {
    const judged = taste !== undefined && kind === "eval" && anyTaste(suite, caseIds);
    const human = taste?.judge === "human" && kind === "eval";
    const runDir = path.join(baseDir, label);
    // What the plan made now says this benchmark must hold, whatever a pause file says it held.
    const expected = baseDir === holdoutDir ? (plan.holdout?.trials ?? 0) : plan.evaluationTrials;
    const stored = resumedEvaluations.get(relative(dir, runDir));
    if (stored !== undefined) {
      if (stored.base.planned !== expected) {
        throw refuse(
          `${stored.base.benchmark} planned ${stored.base.planned} trials, but this suite and these settings plan ${expected}.`,
        );
      }
      // Finished before the pause: check it, and read it again with the verdicts saved since.
      const verdict = await verdictState(runDir, expected, tasted).catch((error: unknown) => {
        throw refuse(`${stored.base.benchmark} cannot be read: ${errorMessage(error)}`);
      });
      if (verdict.outputsSha256 !== stored.outputsSha256) {
        throw refuse(`the recorded outputs in ${stored.base.benchmark} changed since it paused.`);
      }
      if (stored.verdictsSha256 !== null && verdict.verdictsSha256 !== stored.verdictsSha256) {
        throw refuse(
          `the verdicts in ${stored.base.benchmark} changed after the run had used them.`,
        );
      }
      usage.sessions += stored.base.sessions;
      usage.premiumRequests += stored.base.premiumRequests ?? 0;
      usage.unreportedSessions += stored.base.unreportedSessions;
      finished.set(stored.base.benchmark, { ...stored, verdictsSha256: verdict.verdictsSha256 });
      say(`Reusing the finished evaluation of ${what} (${stored.base.benchmark}).`);
      const finalized = await finalizeBenchmark(runDir, deps.now ? { now: deps.now } : {});
      return { base: stored.base, runDir, summary: finalized.summary, verdict };
    }
    if (judged && taste.judge === "ai") await checkJudge(taste, skill.dir, settings.model);
    say(
      `Evaluating ${what}: ${plural(caseIds.length, "case")}, ${plural(settings.repeats, "trial")} each.`,
    );
    const result: ExecutionResult = await executeBenchmark(
      {
        skill,
        suite,
        kind,
        baseDir,
        model: settings.model,
        repeats: settings.repeats,
        seed: settings.seed,
        concurrency: settings.concurrency,
        timeoutMs: settings.trialTimeoutMs,
        maxRuns: settings.maxRuns,
        arms: ["with_skill"],
        selection: { caseIds: [...caseIds], tags: [] },
        sandboxRoot,
        ...(judged
          ? {
              tasteJudge: taste.judge,
              ...(taste.certaintyFile === undefined ? {} : { certaintyFile: taste.certaintyFile }),
              ...(taste.anchorCount === undefined ? {} : { anchorCount: taste.anchorCount }),
              ...(taste.certaintyBar === undefined ? {} : { certaintyBar: taste.certaintyBar }),
            }
          : {}),
      },
      { ...executeDeps, benchmarkId: label },
    );
    warn(...result.warnings, ...result.leftovers.map(describeLeftover));
    const finalized = await finalizeBenchmark(result.runDir, deps.now ? { now: deps.now } : {});
    const { cost, modelGrading } = finalized.summary;
    // Grading sessions are not trials, so the trials' cost leaves them out.
    const graders = modelGrading?.sessions ?? 0;
    // Nor are taste judge sessions, which only a run with an AI taste judge has.
    const judge = judged ? await readTasteRun(result.runDir) : null;
    const reported = [
      cost.premiumRequests,
      modelGrading?.premiumRequests ?? null,
      ...(judge === null ? [] : [judge.premiumRequests]),
    ].filter((value): value is number => value !== null);
    const premiumRequests =
      reported.length === 0 ? null : reported.reduce((total, value) => total + value, 0);
    const unreportedSessions =
      cost.trials -
      cost.trialsReporting +
      graders -
      (modelGrading?.sessionsReporting ?? 0) +
      (judge?.unreportedSessions ?? 0);
    const sessions = result.recorded + graders + (judge?.sessions ?? 0);
    usage.sessions += sessions;
    usage.premiumRequests += premiumRequests ?? 0;
    usage.unreportedSessions += unreportedSessions;
    if (result.aborted) {
      throw new SkillforgeError(
        "CANCELLED",
        `The improvement was cancelled while evaluating ${what}.`,
      );
    }
    const base: EvaluationBase = {
      label,
      benchmark: relative(dir, result.runDir),
      planned: result.planned,
      recorded: result.recorded,
      invalid: result.invalid,
      sessions,
      premiumRequests,
      unreportedSessions,
    };
    let verdict: VerdictState | null = null;
    if (human) {
      verdict = await verdictState(result.runDir, expected, tasted);
      finished.set(base.benchmark, {
        base,
        outputsSha256: verdict.outputsSha256,
        verdictsSha256: verdict.verdictsSha256,
      });
    }
    return { base, runDir: result.runDir, summary: finalized.summary, verdict };
  }

  async function evaluate(
    label: string,
    what: string,
    skill: LoadedSkill,
  ): Promise<{ evaluation: ExecEvaluation; runDir: string; taste?: EvaluatedTaste }> {
    const { base, runDir, summary, verdict } = await run(
      label,
      what,
      skill,
      "eval",
      plan.executionCases,
    );
    const cases = executionResults(summary.execution?.cases ?? []);
    const evaluation = { ...base, cases, score: scoreExecution(cases) };
    if (plan.holdout === undefined) return { evaluation, runDir };
    const held = await run(
      label,
      `${what} on the held-aside cases`,
      skill,
      "eval",
      plan.holdout.cases,
      holdoutDir,
    );
    const awaiting = [
      { runDir, benchmark: base.benchmark, pending: verdict?.pending ?? 0 },
      { runDir: held.runDir, benchmark: held.base.benchmark, pending: held.verdict?.pending ?? 0 },
    ].filter((entry) => entry.pending > 0);
    if (awaiting.length > 0) throw new AwaitingReview(awaiting);
    const notes = verdict?.notes ?? new Map<string, string>();
    const named = [
      ...new Set(
        [...notes.values()].flatMap((note) => holdoutMentions(note, plan.holdout?.cases ?? [])),
      ),
    ];
    if (named.length > 0) {
      warn(
        `A reviewer note on a training output of ${base.benchmark} names held-aside ${named.length === 1 ? "case" : "cases"} ${named.join(", ")}. Improvement sessions see training notes, so keep held-aside cases out of them.`,
      );
    }
    const heldCases = executionResults(held.summary.execution?.cases ?? []);
    return {
      evaluation,
      runDir,
      taste: {
        train: await readTasteRun(runDir),
        notes,
        holdout: {
          evaluation: { ...held.base, cases: heldCases, score: scoreExecution(heldCases) },
          runDir: held.runDir,
          taste: await readTasteRun(held.runDir),
        },
      },
    };
  }

  async function evaluateTriggers(
    label: string,
    what: string,
    skill: LoadedSkill,
  ): Promise<TriggerEvaluation> {
    const { base, summary } = await run(label, what, skill, "trigger", plan.triggerCases);
    return { ...base, score: scoreTriggers(summary.trigger?.cases ?? []) };
  }

  let original: Evaluated | null = null;
  let best: Evaluated | null = null;
  const iterations: IterationRecord[] = [];
  let triggers: TriggerCheckRecord | null = null;
  let stop: { reason: ImproveStopReason; message: string } | null = null;
  let failure: SkillforgeError | null = null;
  let paused: AwaitingReview | null = null;
  /** The iteration being evaluated, which a pause keeps as far as it got. */
  let current: IterationRecord | null = null;
  /** The iterations, with the one a pause stopped in; a function, so `current` is read as set. */
  const withWaiting = (): IterationRecord[] =>
    paused !== null && current !== null
      ? [...iterations, { ...current, reason: "Waiting for verdicts before it can be judged." }]
      : iterations;
  const tasteText = taste === undefined ? undefined : tasteSection(taste.examples?.store.styleNote);

  /**
   * Keeps what a human-taste run had done when it stopped for verdicts, so a resume can check it
   * and go on without running any finished session again. It never writes `improve.json`.
   */
  async function writePause(
    waiting: AwaitingReview,
    record: ImproveRecord,
    digests: ImprovePause["inputs"],
    split: HoldoutSplit,
    markdown: string,
  ): Promise<ImproveResult> {
    const kept: PausedIteration[] = [];
    for (const entry of current === null ? iterations : [...iterations, current]) {
      const ended =
        entry !== current &&
        entry.evaluation === null &&
        (entry.outcome === "no-revision" || entry.outcome === "no-change");
      kept.push({
        n: entry.n,
        session: entry.session,
        sessionTreeSha256: (await hashTree(path.join(dir, entry.session))).sha256,
        sessions: entry.sessions,
        premiumRequests: entry.premiumRequests,
        unreportedSessions: entry.unreportedSessions,
        shown: entry.shown,
        omitted: entry.omitted,
        attempts: entry.attempts,
        problems: entry.problems,
        improvement: entry.improvement,
        candidate: entry.candidate,
        changed: entry.changed,
        ...(entry.copyGuard === undefined ? {} : { copyGuard: entry.copyGuard }),
        ...(ended ? { outcome: entry.outcome as "no-revision" | "no-change" } : {}),
        reason: entry.reason,
      });
    }
    const pause: ImprovePause = improvePauseSchema.parse(
      scrubDeep(
        {
          schemaVersion: IMPROVE_PAUSE_SCHEMA_VERSION,
          kind: "improve-pause",
          id,
          skill: name,
          startedAt: started.toISOString(),
          pausedAt: now().toISOString(),
          tasteJudge: "human",
          settings: pauseSettings,
          inputs: digests,
          holdout: split,
          evaluations: [...finished.values()],
          iterations: kept,
          usage: { ...usage },
          awaiting: waiting.awaiting.map(({ benchmark, pending }) => ({ benchmark, pending })),
        } satisfies ImprovePause,
        scrub,
      ),
    );
    const file = path.join(dir, pauseFileName((resume?.n ?? 0) + 1));
    await writeJsonImmutable(file, pause);
    await writeDerivedFile(markdown, renderImprovementReport(record));
    return {
      dir,
      record,
      files: { json: file, markdown },
      winner: null,
      error: null,
      warnings,
      pause: {
        file,
        awaiting: waiting.awaiting.map(({ runDir, pending }) => ({
          runDir,
          review: path.join(runDir, REVIEW_HTML),
          pending,
        })),
      },
    };
  }

  async function revise(
    n: number,
    incumbent: Evaluated,
    shown: { failures: ShownFailure[]; omitted: string[] },
  ): Promise<{ record: IterationRecord; skill: LoadedSkill | null }> {
    const label = String(n).padStart(2, "0");
    const seedDir = path.join(dir, "seeds", label);
    const seedSkill = path.join(seedDir, name);
    // The model never sees the suite: tool-side files such as evals/ stay out of its workspace.
    await copyTreeSafe(incumbent.skill.dir, seedSkill, { exclude: isToolSidePath });
    const baseline = await validateSkillDir(seedSkill);
    const session = await AuthoringRun.start(
      authoringDeps,
      {
        model: settings.model,
        timeoutMs: settings.sessionTimeoutMs,
        sandboxRoot,
        noun: "improvement session",
      },
      { baseDir: path.join(dir, "sessions"), kind: "improve", name, id: label },
    );
    const record: IterationRecord = {
      n,
      session: relative(dir, session.dir),
      sessions: 0,
      premiumRequests: 0,
      unreportedSessions: 0,
      shown: shown.failures.map((failure) => failure.caseId),
      omitted: shown.omitted,
      attempts: 0,
      problems: [],
      improvement: null,
      candidate: null,
      changed: null,
      evaluation: null,
      outcome: "no-revision",
      reason: "",
      ...(taste === undefined ? {} : { holdout: null, guards: [] }),
    };
    current = record;
    let skillDir: string | null = null;
    try {
      const revision = await improveSkill(session, {
        name,
        description,
        failures: shown.failures,
        omitted: shown.omitted,
        notes: input.notes,
        review: input.review?.text ?? "none",
        ...(tasteText === undefined ? {} : { taste: tasteText }),
        seedDir,
        baseline: { diagnostics: baseline.diagnostics, root: baseline.path },
        maxRepairs: settings.maxRepairs,
      });
      const { loop } = revision;
      record.attempts = loop.attempts.length;
      record.improvement = revision.improvement;
      record.problems = loop.chosen?.problems ?? [];
      skillDir = revision.skillDir;
      if (skillDir === null) {
        const problems = loop.closest?.problems ?? [];
        record.reason = loop.stoppedBy
          ? `No usable revision: ${loop.stoppedBy.message}`
          : `No usable revision: ${problems.join(" ") || "the session left nothing to check."}`;
      }
    } catch (error) {
      const failed = asError(error);
      if (failed.code === "CANCELLED") throw failed;
      record.reason = `No usable revision: ${failed.message}`;
    } finally {
      const spent = session.usage();
      record.sessions = spent.sessions;
      record.premiumRequests = spent.premiumRequests;
      record.unreportedSessions = spent.unreported;
      usage.sessions += spent.sessions;
      usage.premiumRequests += spent.premiumRequests;
      usage.unreportedSessions += spent.unreported;
      warn(...session.warnings);
    }
    if (skillDir === null) return { record, skill: null };

    const candidateDir = path.join(dir, "candidates", label, name);
    await composeCandidate(skillDir, sourceCopy, candidateDir);
    const diff = await diffTrees(incumbent.skill.dir, candidateDir);
    const touched = diff.changes.filter((entry) => entry.toolSide).map((entry) => entry.path);
    if (touched.length > 0) {
      throw new SkillforgeError(
        "INTERNAL",
        `Revision ${n} differs from the skill it started from in files the model never had: ${touched.join(", ")}.`,
      );
    }
    record.changed = {
      added: diff.counts.added,
      removed: diff.counts.removed,
      modified: diff.counts.modified,
    };
    if (diff.identical) {
      record.outcome = "no-change";
      record.reason = "The session changed nothing, so there was nothing to evaluate.";
      return { record, skill: null };
    }
    let skill: LoadedSkill;
    try {
      skill = await loadSkill(candidateDir);
    } catch (error) {
      const refused = asError(error);
      if (refused.code !== "INVALID_SKILL" && refused.code !== "POLICY_REFUSED") throw refused;
      record.reason = `No usable revision: ${refused.message}`;
      return { record, skill: null };
    }
    record.candidate = versionOf(skill, dir);
    const examples = taste?.examples?.store.examples ?? [];
    if (taste !== undefined && examples.length > 0) {
      // A warning only: it never starts a session and never blocks a promotion.
      record.copyGuard = copyGuardRecord(await scanCopiedPassages(candidateDir, examples));
      const warning = copyGuardWarning(n, record.copyGuard);
      if (warning !== null) warn(warning);
    }
    return { record, skill };
  }

  /** An iteration that finished its session before the pause: checked, then taken as it was. */
  async function restore(
    stored: PausedIteration,
    shown: { failures: ShownFailure[]; omitted: string[] },
  ): Promise<{ record: IterationRecord; skill: LoadedSkill | null }> {
    const ids = shown.failures.map((failure) => failure.caseId);
    if (stableStringify([ids, shown.omitted]) !== stableStringify([stored.shown, stored.omitted])) {
      throw refuse(
        `iteration ${stored.n} was shown other failures than the saved evaluations give now.`,
      );
    }
    const sessionTree = await hashTree(await inRecord(stored.session)).catch(() => null);
    if (sessionTree?.sha256 !== stored.sessionTreeSha256) {
      throw refuse(`the improvement session record ${stored.session} changed since it paused.`);
    }
    usage.sessions += stored.sessions;
    usage.premiumRequests += stored.premiumRequests;
    usage.unreportedSessions += stored.unreportedSessions;
    say(`Iteration ${stored.n}: reusing the finished improvement session (${stored.session}).`);
    const record: IterationRecord = {
      n: stored.n,
      session: stored.session,
      sessions: stored.sessions,
      premiumRequests: stored.premiumRequests,
      unreportedSessions: stored.unreportedSessions,
      shown: stored.shown,
      omitted: stored.omitted,
      attempts: stored.attempts,
      problems: stored.problems,
      improvement: stored.improvement,
      candidate: null,
      changed: stored.changed,
      evaluation: null,
      outcome: stored.outcome ?? "no-revision",
      reason: stored.reason,
      holdout: null,
      guards: [],
      ...(stored.copyGuard === undefined ? {} : { copyGuard: stored.copyGuard }),
    };
    current = record;
    if (stored.outcome !== undefined) return { record, skill: null };
    if (stored.candidate === null) throw refuse(`iteration ${stored.n} has no candidate.`);
    const candidateDir = await inRecord(stored.candidate.dir);
    const skill = await loadSkill(candidateDir).catch(() => null);
    if (
      skill === null ||
      skill.treeSha256 !== stored.candidate.treeSha256 ||
      skill.skillMdSha256 !== stored.candidate.skillMdSha256
    ) {
      throw refuse(`the candidate in ${stored.candidate.dir} changed since it paused.`);
    }
    record.candidate = versionOf(skill, dir);
    if (record.copyGuard !== undefined) {
      const warning = copyGuardWarning(stored.n, record.copyGuard);
      if (warning !== null) warn(warning);
    }
    return { record, skill };
  }

  async function iterate(
    n: number,
    incumbent: Evaluated,
    shown: { failures: ShownFailure[]; omitted: string[] },
  ): Promise<IterationRecord> {
    const stored = resumedIterations.get(n);
    const revised =
      stored === undefined ? await revise(n, incumbent, shown) : await restore(stored, shown);
    const { record, skill } = revised;
    if (skill === null || record.candidate === null) return record;
    const label = String(n).padStart(2, "0");
    const {
      evaluation,
      runDir,
      taste: judged,
    } = await evaluate(`${label}-candidate`, `revision ${n}`, skill);
    record.evaluation = evaluation;
    const decision = improvementDecision(evaluation.cases, incumbent.evaluation.cases);
    let promoted = decision.promoted;
    record.reason = decision.reason;
    if (taste !== undefined && judged !== undefined && incumbent.taste !== undefined) {
      record.holdout = judged.holdout.evaluation;
      const guards = tasteBlocks({
        bestTrain: incumbent.taste.train.outcomes,
        candidateTrain: judged.train.outcomes,
        bestHoldout: incumbent.taste.holdout.taste.outcomes,
        candidateHoldout: judged.holdout.taste.outcomes,
        bestHoldoutScore: incumbent.taste.holdout.evaluation.score,
        candidateHoldoutScore: judged.holdout.evaluation.score,
      });
      record.guards = guards;
      if (promoted && guards.length > 0) {
        promoted = false;
        record.reason = `Not promoted, although it passed the plain rule: ${guards.join(" ")}`;
      }
      // The judge must still be verified at the moment of promotion.
      if (promoted && taste.judge === "ai") await checkJudge(taste, skill.dir, settings.model);
    }
    record.outcome = promoted ? "promoted" : "not-promoted";
    if (promoted) {
      best = {
        skill,
        version: record.candidate,
        evaluation,
        runDir,
        iteration: n,
        ...(judged === undefined ? {} : { taste: judged }),
      };
    }
    return record;
  }

  try {
    const first = await evaluate("00-original", "the original skill", originalSkill);
    original = {
      skill: originalSkill,
      version: originalVersion,
      evaluation: first.evaluation,
      runDir: first.runDir,
      iteration: 0,
      ...(first.taste === undefined ? {} : { taste: first.taste }),
    };
    best = original;
    const unscored = original.evaluation.score.unscored;
    if (unscored.length > 0) {
      stop = {
        reason: "unscored",
        message: `The original skill could not be scored on ${plural(unscored.length, "case")} (${unscored.join(", ")}), so no revision could be compared with it. See the trials in ${original.evaluation.benchmark}.`,
      };
    }
    let misses = 0;
    let n = 0;
    while (stop === null) {
      const incumbent: Evaluated = best;
      const which =
        incumbent === original
          ? "The original skill"
          : `The revision from iteration ${incumbent.iteration}`;
      if (isPerfectExecution(incumbent.evaluation.cases)) {
        stop = {
          reason: "perfect",
          message:
            incumbent === original
              ? "The original skill passed every check in every trial, so there was nothing to improve."
              : `${which} passes every check in every trial.`,
        };
        break;
      }
      if (misses >= PATIENCE) {
        const score = incumbent.evaluation.score;
        stop = {
          reason: "patience",
          message: `The last ${plural(PATIENCE, "revision")} did not beat ${which.charAt(0).toLowerCase()}${which.slice(1)}, which passed ${ratioText(score.passed, score.scored)} scored trials.`,
        };
        break;
      }
      if (n >= settings.iterations) {
        stop = { reason: "iterations", message: `All ${plural(n, "iteration")} were used.` };
        break;
      }
      const shown = await failuresOf(incumbent, taste === undefined ? undefined : trainIds);
      if (shown.failures.length === 0) {
        stop = {
          reason: "nothing-to-fix",
          message: `${which} fails only in ways a change to its instructions cannot fix: it was not used, or its checks look suspect. Run "skillforge analyze ${incumbent.evaluation.benchmark}" in the record folder for the details, and "skillforge optimize description" if the skill is not being used.`,
        };
        break;
      }
      n += 1;
      say(
        `Iteration ${n} of ${settings.iterations}: asking for a revision from ${plural(shown.failures.length, "failing case")}.`,
      );
      const record = await iterate(n, incumbent, shown);
      iterations.push(record);
      current = null;
      say(`Iteration ${n}: ${record.reason}`);
      misses = record.outcome === "promoted" ? 0 : misses + 1;
    }

    const winner: Evaluated = best;
    if (winner !== original && plan.triggerCases.length > 0) {
      const triggersOriginal = await evaluateTriggers(
        "trigger-original",
        "when the original skill is used",
        originalSkill,
      );
      const triggersWinner = await evaluateTriggers(
        "trigger-winner",
        "when the winner is used",
        winner.skill,
      );
      const check = triggerCheck(triggersWinner.score, triggersOriginal.score);
      triggers = {
        original: triggersOriginal,
        winner: triggersWinner,
        holds: check.holds,
        reason: check.reason,
      };
    }
  } catch (error) {
    if (error instanceof ResumeRefused) throw error;
    if (error instanceof AwaitingReview) {
      paused = error;
      const pending = error.awaiting.reduce((total, entry) => total + entry.pending, 0);
      stop = {
        reason: "awaiting-review",
        message: `${plural(pending, "taste output")} in ${plural(error.awaiting.length, "evaluation")} still need your verdict. Open each review page, save your verdicts, load them with "skillforge review load <run> --from <verdicts.json>", then run the same improve command again with --resume ${dir}.`,
      };
    } else if (error instanceof JudgeNotVerified) {
      stop = { reason: "judge-not-verified", message: error.message };
    } else {
      failure = asError(error);
      stop = {
        reason: failure.code === "CANCELLED" ? "cancelled" : "failed",
        message: failure.message,
      };
    }
  }

  const promoted: Evaluated | null = best !== null && best !== original ? best : null;
  let offer: { offered: boolean; reason: string } | null = null;
  if (promoted !== null) {
    if (paused !== null) {
      offer = {
        offered: false,
        reason: "Not offered yet: the run is waiting for verdicts.",
      };
    } else if (stop?.reason === "judge-not-verified") {
      offer = {
        offered: false,
        reason: "Not offered: the AI taste judge is no longer verified.",
      };
    } else if (failure !== null) {
      offer = {
        offered: false,
        reason: `Not offered: the run ${failure.code === "CANCELLED" ? "was cancelled" : "failed"} before it could check when the winner is used.`,
      };
    } else if (plan.triggerCases.length === 0) {
      offer = {
        offered: true,
        reason:
          "Offered, but unchecked: the suite has no trigger cases, so whether the winner is still used when it should be was not measured.",
      };
    } else if (triggers?.holds === true) {
      offer = {
        offered: true,
        reason:
          "Offered: it is still used when it should be, and no more often where it should not be, than the original.",
      };
    } else {
      offer = {
        offered: false,
        reason: `Not offered: ${triggers?.reason ?? "when the winner is used was not checked."}`,
      };
    }
  }

  const record: ImproveRecord = scrubDeep(
    {
      schemaVersion: 1,
      id,
      skill: name,
      tool: { name: "skillforge", version: deps.toolVersion },
      startedAt: started.toISOString(),
      finishedAt: now().toISOString(),
      model: settings.model,
      settings: {
        repeats: settings.repeats,
        iterations: settings.iterations,
        maxRepairs: settings.maxRepairs,
        seed: settings.seed,
        concurrency: settings.concurrency,
        trialTimeoutMs: settings.trialTimeoutMs,
        sessionTimeoutMs: settings.sessionTimeoutMs,
        maxRuns: settings.maxRuns,
        patience: PATIENCE,
      },
      suite: { id: suite.id, sha256: suite.sha256 },
      cases: { execution: plan.executionCases, trigger: plan.triggerCases },
      maxSessions: plan.maxSessions,
      description,
      notes: input.notes !== "none",
      review: input.review?.record ?? null,
      original: {
        ...originalVersion,
        evaluation: original?.evaluation ?? null,
        ...(taste === undefined ? {} : { holdout: original?.taste?.holdout.evaluation ?? null }),
      },
      iterations: withWaiting(),
      winner:
        promoted !== null && offer !== null
          ? {
              iteration: promoted.iteration,
              dir: promoted.version.dir,
              score: promoted.evaluation.score,
              offered: offer.offered,
              reason: offer.reason,
            }
          : null,
      triggers,
      stop: {
        reason: stop?.reason ?? "failed",
        message: stop?.message ?? "The run ended without a reason.",
        error: failure ? { code: failure.code, message: failure.message } : null,
      },
      usage,
      ...(taste === undefined
        ? {}
        : {
            taste: {
              judge: taste.judge,
              holdout: taste.split,
              reviewDropped: taste.reviewDropped,
              examples: (taste.examples?.store.examples.length ?? 0) > 0,
            },
          }),
    } satisfies ImproveRecord,
    scrub,
  );
  const files = { json: path.join(dir, IMPROVE_JSON), markdown: path.join(dir, IMPROVE_MD) };
  if (paused !== null && inputs !== null && taste !== undefined) {
    return await writePause(paused, record, inputs, taste.split, files.markdown);
  }
  await writeJsonImmutable(files.json, record);
  await writeDerivedFile(files.markdown, renderImprovementReport(record));
  return {
    dir,
    record,
    files,
    winner:
      promoted !== null && offer?.offered === true
        ? { iteration: promoted.iteration, dir: promoted.skill.dir }
        : null,
    error: failure,
    warnings,
  };
}
