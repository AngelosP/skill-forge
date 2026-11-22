import path from "node:path";
import { composeCandidate, measureSource } from "../authoring/seed.ts";
import { type AuthoringDeps, AuthoringRun, recordId } from "../authoring/session.ts";
import { createRunDir, randomSuffix, readBenchmark } from "../evals/artifacts.ts";
import { type ExecuteDeps, type ExecutionResult, executeBenchmark } from "../evals/executor.ts";
import { createScrubber, folderAndHomeMappings, scrubDeep } from "../evals/scrub.ts";
import type { LoadedSuite } from "../evals/suite.ts";
import type { OptimizeDeps } from "../optimize/optimizer.ts";
import { ratioText } from "../optimize/score.ts";
import { finalizeBenchmark } from "../reporting/benchmark.ts";
import { describeLeftover } from "../runtime/isolation/leftover.ts";
import { assertSafeSandboxRoot } from "../runtime/isolation/workspace.ts";
import type { BenchmarkKind } from "../schemas/run.ts";
import { diffTrees } from "../skills/diff.ts";
import { type LoadedSkill, loadSkill } from "../skills/repository.ts";
import { isToolSidePath, validateSkillDir } from "../skills/validator.ts";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import { copyTreeSafe, writeDerivedFile, writeJsonImmutable } from "../utils/fs-safe.ts";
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
}

export type ImproveStopReason =
  | "perfect"
  | "nothing-to-fix"
  | "unscored"
  | "patience"
  | "iterations"
  | "cancelled"
  | "failed";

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
  original: SkillVersion & { evaluation: ExecEvaluation | null };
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
}

interface Evaluated {
  skill: LoadedSkill;
  version: SkillVersion;
  evaluation: ExecEvaluation;
  /** The benchmark folder, for reading what the session is shown. */
  runDir: string;
  /** 0 for the original. */
  iteration: number;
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
): Promise<{ failures: ShownFailure[]; omitted: string[] }> {
  const analysis = analyzeBenchmark(await readBenchmark(evaluated.runDir));
  return shownFailures(analysis, (caseId, trial) =>
    readFinalAnswer(evaluated.runDir, { evalId: caseId, arm: "with_skill", trial }),
  );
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
  const { settings, suite, name } = input;
  checkSettings(settings);
  const plan: ImprovementPlan = planImprovement(suite, settings);
  const sandboxRoot = await assertSafeSandboxRoot(settings.sandboxRoot, deps.home);
  await measureSource({ dir: input.sourceDir, name });
  const started = now();
  const { id, dir } = await createRunDir(input.recordBase, () =>
    recordId("improve", name, started, randomSuffix()),
  );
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
  const sourceCopy = path.join(dir, "source", name);
  await copyTreeSafe(input.sourceDir, sourceCopy);
  const originalSkill = await loadSkill(sourceCopy);
  const description = originalSkill.description;
  const originalVersion = versionOf(originalSkill, dir);
  const benchmarksDir = path.join(dir, "benchmarks");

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
  ) {
    say(
      `Evaluating ${what}: ${plural(caseIds.length, "case")}, ${plural(settings.repeats, "trial")} each.`,
    );
    const result: ExecutionResult = await executeBenchmark(
      {
        skill,
        suite,
        kind,
        baseDir: benchmarksDir,
        model: settings.model,
        repeats: settings.repeats,
        seed: settings.seed,
        concurrency: settings.concurrency,
        timeoutMs: settings.trialTimeoutMs,
        maxRuns: settings.maxRuns,
        arms: ["with_skill"],
        selection: { caseIds: [...caseIds], tags: [] },
        sandboxRoot,
      },
      { ...executeDeps, benchmarkId: label },
    );
    warn(...result.warnings, ...result.leftovers.map(describeLeftover));
    const finalized = await finalizeBenchmark(result.runDir, deps.now ? { now: deps.now } : {});
    const { cost, modelGrading } = finalized.summary;
    // Grading sessions are not trials, so the trials' cost leaves them out.
    const graders = modelGrading?.sessions ?? 0;
    const reported = [cost.premiumRequests, modelGrading?.premiumRequests ?? null].filter(
      (value): value is number => value !== null,
    );
    const premiumRequests =
      reported.length === 0 ? null : reported.reduce((total, value) => total + value, 0);
    const unreportedSessions =
      cost.trials - cost.trialsReporting + graders - (modelGrading?.sessionsReporting ?? 0);
    usage.sessions += result.recorded + graders;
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
      sessions: result.recorded + graders,
      premiumRequests,
      unreportedSessions,
    };
    return { base, runDir: result.runDir, summary: finalized.summary };
  }

  async function evaluate(
    label: string,
    what: string,
    skill: LoadedSkill,
  ): Promise<{ evaluation: ExecEvaluation; runDir: string }> {
    const { base, runDir, summary } = await run(label, what, skill, "eval", plan.executionCases);
    const cases = executionResults(summary.execution?.cases ?? []);
    return { evaluation: { ...base, cases, score: scoreExecution(cases) }, runDir };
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

  async function iterate(
    n: number,
    incumbent: Evaluated,
    shown: { failures: ShownFailure[]; omitted: string[] },
  ): Promise<IterationRecord> {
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
    };
    let skillDir: string | null = null;
    try {
      const revision = await improveSkill(session, {
        name,
        description,
        failures: shown.failures,
        omitted: shown.omitted,
        notes: input.notes,
        review: input.review?.text ?? "none",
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
    if (skillDir === null) return record;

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
      return record;
    }
    let skill: LoadedSkill;
    try {
      skill = await loadSkill(candidateDir);
    } catch (error) {
      const refused = asError(error);
      if (refused.code !== "INVALID_SKILL" && refused.code !== "POLICY_REFUSED") throw refused;
      record.reason = `No usable revision: ${refused.message}`;
      return record;
    }
    record.candidate = versionOf(skill, dir);
    const { evaluation, runDir } = await evaluate(`${label}-candidate`, `revision ${n}`, skill);
    record.evaluation = evaluation;
    const decision = improvementDecision(evaluation.cases, incumbent.evaluation.cases);
    record.outcome = decision.promoted ? "promoted" : "not-promoted";
    record.reason = decision.reason;
    if (decision.promoted) {
      best = { skill, version: record.candidate, evaluation, runDir, iteration: n };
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
      const shown = await failuresOf(incumbent);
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
    failure = asError(error);
    stop = {
      reason: failure.code === "CANCELLED" ? "cancelled" : "failed",
      message: failure.message,
    };
  }

  const promoted: Evaluated | null = best !== null && best !== original ? best : null;
  let offer: { offered: boolean; reason: string } | null = null;
  if (promoted !== null) {
    if (failure !== null) {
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
      original: { ...originalVersion, evaluation: original?.evaluation ?? null },
      iterations,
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
    } satisfies ImproveRecord,
    scrub,
  );
  const files = { json: path.join(dir, IMPROVE_JSON), markdown: path.join(dir, IMPROVE_MD) };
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
