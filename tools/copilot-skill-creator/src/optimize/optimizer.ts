import path from "node:path";
import type { AuthoringDeps } from "../authoring/session.ts";
import { AuthoringRun, recordId } from "../authoring/session.ts";
import { createRunDir, randomSuffix } from "../evals/artifacts.ts";
import {
  type ExecuteDeps,
  type ExecutionResult,
  executeBenchmark,
  type ProgressEvent,
} from "../evals/executor.ts";
import { createScrubber, folderAndHomeMappings, scrubDeep } from "../evals/scrub.ts";
import type { LoadedSuite } from "../evals/suite.ts";
import { finalizeBenchmark } from "../reporting/benchmark.ts";
import { describeLeftover } from "../runtime/isolation/leftover.ts";
import { assertSafeSandboxRoot } from "../runtime/isolation/workspace.ts";
import { parseSkillMd } from "../skills/frontmatter.ts";
import { type LoadedSkill, loadSkill } from "../skills/repository.ts";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import { copyTreeSafe, writeDerivedFile, writeJsonImmutable } from "../utils/fs-safe.ts";
import { redactText } from "../utils/redact.ts";
import { plural } from "../utils/text.ts";
import { assertDescriptionReplaceable, buildCandidate, readSkillMd } from "./candidate.ts";
import { type OptimizationPlan, PATIENCE, planOptimization } from "./plan.ts";
import { type Proposal, proposeDescription, type TrainResults } from "./proposer.ts";
import { renderOptimizationReport } from "./report.ts";
import {
  type CaseResult,
  caseResults,
  holdoutVerdict,
  isPerfect,
  type PartScore,
  promotionDecision,
  ratioText,
  scorePart,
} from "./score.ts";
import type { QuerySplit } from "./split.ts";

export const OPTIMIZATION_JSON = "optimization.json";
export const OPTIMIZATION_MD = "report.md";

export interface OptimizeSettings {
  model: string;
  /** Trials of each case in every evaluation. */
  repeats: number;
  /** The most candidate descriptions to propose and evaluate. */
  iterations: number;
  /** Decides the split of the trigger cases. */
  seed: number;
  concurrency: number;
  /** Bounds one trial. */
  trialTimeoutMs: number;
  /** Bounds one proposer session. */
  sessionTimeoutMs: number;
  /** The most model sessions the whole run may start. */
  maxRuns: number;
  sandboxRoot: string;
  /** No iteration starts once this much time has passed; null for no limit. */
  timeLimitMs: number | null;
}

export type OptimizeDeps = Omit<ExecuteDeps, "benchmarkId" | "onProgress"> & {
  /** One line of progress at a time. A callback that throws is ignored. */
  onProgress?: (message: string) => void;
  /** The progress of the trials of each evaluation; each evaluation starts with a `plan` event. */
  onTrialProgress?: (event: ProgressEvent) => void;
};

export interface OptimizeInput {
  /** The skill folder. It is copied first, and only the copy is used. */
  sourceDir: string;
  name: string;
  suite: LoadedSuite;
  /** The folder that holds the run's record folder. */
  recordBase: string;
  settings: OptimizeSettings;
}

export type StopReason =
  | "perfect"
  | "dev-perfect"
  | "patience"
  | "iterations"
  | "time"
  | "unscored"
  | "cancelled"
  | "failed";

export type IterationOutcome = "promoted" | "not-promoted" | "no-proposal" | "refused";

export interface EvaluationRecord {
  label: string;
  /** The benchmark folder, relative to the record. */
  benchmark: string;
  planned: number;
  recorded: number;
  invalid: number;
  /** As the runtime reported it; null when no trial reported any. */
  premiumRequests: number | null;
  unreportedTrials: number;
  cases: CaseResult[];
}

export interface Scores {
  train: PartScore;
  dev: PartScore;
}

export interface SkillVersion {
  description: string;
  /** The skill folder, relative to the record. */
  dir: string;
  skillMdSha256: string;
  treeSha256: string;
}

export interface IterationRecord {
  n: number;
  /** The proposer's record folder, relative to the record. */
  proposals: string;
  sessions: number;
  premiumRequests: number;
  unreportedSessions: number;
  rationale: string | null;
  candidate: SkillVersion | null;
  evaluation: EvaluationRecord | null;
  scores: Scores | null;
  outcome: IterationOutcome;
  reason: string;
}

export interface HoldoutSide {
  evaluation: EvaluationRecord;
  score: PartScore;
}

export interface HoldoutRecord {
  original: HoldoutSide;
  winner: HoldoutSide;
  /** Whether the winner is at least as accurate as the original; null when there is nothing to compare. */
  confirms: boolean | null;
}

export interface OptimizationRecord {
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
    seed: number;
    concurrency: number;
    trialTimeoutMs: number;
    sessionTimeoutMs: number;
    maxRuns: number;
    timeLimitMs: number | null;
    patience: number;
  };
  suite: { id: string; sha256: string };
  split: QuerySplit;
  maxSessions: number;
  original: SkillVersion & { evaluation: EvaluationRecord | null; scores: Scores | null };
  iterations: IterationRecord[];
  /** The best description promoted during the search; null when none beat the original. */
  winner: { iteration: number; description: string; dir: string } | null;
  /** Null unless the search promoted a winner and ran to a normal stop. */
  holdout: HoldoutRecord | null;
  stop: {
    reason: StopReason;
    message: string;
    error: { code: string; message: string } | null;
  };
  usage: { sessions: number; premiumRequests: number; unreportedSessions: number };
}

export interface OptimizeResult {
  /** The record folder. */
  dir: string;
  record: OptimizationRecord;
  files: { json: string; markdown: string };
  /**
   * The winner, ready to be placed: only one that was promoted and then run on the holdout. A
   * run that was cancelled or failed offers none, whatever it promoted.
   */
  winner: { iteration: number; description: string; dir: string } | null;
  /** Why the run ended early, for a cancellation or a failure; null otherwise. */
  error: SkillforgeError | null;
  /** For the screen only: they can name folders of this machine, so the record does not keep them. */
  warnings: string[];
}

interface Evaluated {
  skill: LoadedSkill;
  version: SkillVersion;
  evaluation: EvaluationRecord;
  scores: Scores;
  /** 0 for the original. */
  iteration: number;
}

function relative(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join("/");
}

function versionOf(skill: LoadedSkill, root: string): SkillVersion {
  return {
    description: skill.description,
    dir: relative(root, skill.dir),
    skillMdSha256: skill.skillMdSha256,
    treeSha256: skill.treeSha256,
  };
}

function scoresOf(cases: readonly CaseResult[]): Scores {
  return { train: scorePart(cases, "train"), dev: scorePart(cases, "dev") };
}

function asError(error: unknown): SkillforgeError {
  return error instanceof SkillforgeError
    ? error
    : new SkillforgeError("INTERNAL", errorMessage(error), { cause: error });
}

function minutesText(ms: number): string {
  const minutes = ms / 60_000;
  return Number.isInteger(minutes)
    ? plural(minutes, "minute")
    : `${(ms / 1000).toFixed(0)} seconds`;
}

function checkSettings(settings: OptimizeSettings): void {
  if (!Number.isInteger(settings.sessionTimeoutMs) || settings.sessionTimeoutMs < 1) {
    throw new SkillforgeError(
      "USAGE",
      `The proposer timeout must be a positive whole number of milliseconds, not ${settings.sessionTimeoutMs}.`,
    );
  }
  if (
    settings.timeLimitMs !== null &&
    (!Number.isInteger(settings.timeLimitMs) || settings.timeLimitMs < 1)
  ) {
    throw new SkillforgeError(
      "USAGE",
      `The time limit must be a positive whole number of milliseconds, not ${settings.timeLimitMs}.`,
    );
  }
}

/** The train results of one description: the only results a proposer is ever shown. */
function trainResults(
  suite: LoadedSuite,
  evaluated: Pick<Evaluated, "version" | "evaluation">,
): TrainResults {
  const prompts = new Map(suite.triggerCases.map((testCase) => [testCase.id, testCase.prompt]));
  return {
    description: evaluated.version.description,
    cases: evaluated.evaluation.cases
      .filter((result) => result.part === "train")
      .map((result) => ({
        prompt: prompts.get(result.id) ?? "",
        shouldInvoke: result.shouldInvoke,
        graded: result.graded,
        invoked: result.invoked,
      })),
  };
}

/** Runs one optimization, from copying the skill to writing the record. See docs/cli.md. */
export async function optimizeDescription(
  input: OptimizeInput,
  deps: OptimizeDeps,
): Promise<OptimizeResult> {
  const now = deps.now ?? (() => new Date());
  const { settings, suite, name } = input;
  checkSettings(settings);
  const plan: OptimizationPlan = planOptimization(suite.triggerCases, settings);
  const sandboxRoot = await assertSafeSandboxRoot(settings.sandboxRoot, deps.home);
  const started = now();
  const { id, dir } = await createRunDir(input.recordBase, () =>
    recordId("optimize", name, started, randomSuffix()),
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
  const skillMd = await readSkillMd(sourceCopy);
  assertDescriptionReplaceable(skillMd);
  const body = parseSkillMd(skillMd).body;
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

  async function evaluate(
    label: string,
    what: string,
    skill: LoadedSkill,
    caseIds: readonly string[],
  ): Promise<EvaluationRecord> {
    say(
      `Evaluating ${what}: ${plural(caseIds.length, "case")}, ${plural(settings.repeats, "trial")} each.`,
    );
    const result: ExecutionResult = await executeBenchmark(
      {
        skill,
        suite,
        kind: "trigger",
        triggerRule: "first-tool",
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
    const cost = finalized.summary.cost;
    usage.sessions += result.recorded;
    usage.premiumRequests += cost.premiumRequests ?? 0;
    usage.unreportedSessions += cost.trials - cost.trialsReporting;
    if (result.aborted) {
      throw new SkillforgeError(
        "CANCELLED",
        `The optimization was cancelled while evaluating ${what}.`,
      );
    }
    return {
      label,
      benchmark: relative(dir, result.runDir),
      planned: result.planned,
      recorded: result.recorded,
      invalid: result.invalid,
      premiumRequests: cost.premiumRequests,
      unreportedTrials: cost.trials - cost.trialsReporting,
      cases: caseResults(finalized.summary.trigger?.cases ?? [], plan.split),
    };
  }

  let original: Evaluated | null = null;
  let best: Evaluated | null = null;
  const evaluated: Evaluated[] = [];
  const iterations: IterationRecord[] = [];
  const known = [originalSkill.description];
  let holdout: HoldoutRecord | null = null;
  let stop: { reason: StopReason; message: string } | null = null;
  let failure: SkillforgeError | null = null;

  async function iterate(n: number, incumbent: Evaluated): Promise<IterationRecord> {
    const label = String(n).padStart(2, "0");
    const proposalsDir = path.join(dir, "proposals");
    const run = await AuthoringRun.start(
      authoringDeps,
      {
        model: settings.model,
        timeoutMs: settings.sessionTimeoutMs,
        sandboxRoot,
        noun: "proposer session",
      },
      { baseDir: proposalsDir, kind: "optimize", name, id: label },
    );
    const record: IterationRecord = {
      n,
      proposals: relative(dir, run.dir),
      sessions: 0,
      premiumRequests: 0,
      unreportedSessions: 0,
      rationale: null,
      candidate: null,
      evaluation: null,
      scores: null,
      outcome: "no-proposal",
      reason: "",
    };
    let proposal: Proposal | null = null;
    try {
      const loop = await proposeDescription(
        run,
        {
          name,
          body,
          current: trainResults(suite, incumbent),
          earlier: evaluated
            .filter((entry) => entry !== incumbent)
            .map((entry) => trainResults(suite, entry)),
        },
        { skillMd, known },
      );
      proposal = loop.chosen?.value ?? null;
      if (proposal === null) {
        const problems = loop.closest?.problems ?? [];
        record.reason = loop.stoppedBy
          ? `No usable proposal: ${loop.stoppedBy.message}`
          : `No usable proposal: ${problems.join(" ") || "the proposer gave nothing to check."}`;
      }
    } catch (error) {
      const failed = asError(error);
      if (failed.code === "CANCELLED") throw failed;
      record.reason = `No usable proposal: ${failed.message}`;
    } finally {
      const spent = run.usage();
      record.sessions = spent.sessions;
      record.premiumRequests = spent.premiumRequests;
      record.unreportedSessions = spent.unreported;
      usage.sessions += spent.sessions;
      usage.premiumRequests += spent.premiumRequests;
      usage.unreportedSessions += spent.unreported;
      warn(...run.warnings);
    }
    if (proposal === null) return record;

    known.push(proposal.description);
    record.rationale = proposal.rationale || null;
    let skill: LoadedSkill;
    try {
      skill = await buildCandidate(
        sourceCopy,
        path.join(dir, "candidates", label, name),
        proposal.description,
      );
    } catch (error) {
      const refused = asError(error);
      if (refused.code !== "POLICY_REFUSED" && refused.code !== "INVALID_SKILL") throw refused;
      record.outcome = "refused";
      record.reason = `The proposal could not be made into a skill: ${refused.message}`;
      return record;
    }
    const version = versionOf(skill, dir);
    record.candidate = version;
    const evaluation = await evaluate(
      `${label}-candidate`,
      `candidate ${n}`,
      skill,
      plan.searchCases,
    );
    const scores = scoresOf(evaluation.cases);
    record.evaluation = evaluation;
    record.scores = scores;
    const entry: Evaluated = { skill, version, evaluation, scores, iteration: n };
    evaluated.push(entry);
    const decision = promotionDecision({
      candidate: scores.dev,
      best: incumbent.scores.dev,
      original: (original ?? incumbent).scores.dev,
    });
    record.outcome = decision.promoted ? "promoted" : "not-promoted";
    record.reason = decision.reason;
    if (decision.promoted) best = entry;
    return record;
  }

  try {
    const originalEvaluation = await evaluate(
      "00-original",
      "the original description",
      originalSkill,
      plan.searchCases,
    );
    original = {
      skill: originalSkill,
      version: originalVersion,
      evaluation: originalEvaluation,
      scores: scoresOf(originalEvaluation.cases),
      iteration: 0,
    };
    best = original;
    evaluated.push(original);

    if (original.scores.dev.unscored.length > 0) {
      stop = {
        reason: "unscored",
        message: `The original description could not be scored on ${plural(original.scores.dev.unscored.length, "dev case")} (${original.scores.dev.unscored.join(", ")}), so no candidate could be compared with it. See the trials in ${originalEvaluation.benchmark}.`,
      };
    }
    let misses = 0;
    let n = 0;
    while (stop === null) {
      const incumbent: Evaluated = best;
      if (isPerfect(incumbent.evaluation.cases, ["train", "dev"])) {
        stop = {
          reason: "perfect",
          message:
            incumbent === original
              ? "The original description was already right in every train and dev trial, so there was nothing to improve."
              : `The description from iteration ${incumbent.iteration} is right in every train and dev trial.`,
        };
        break;
      }
      // Promotion needs a higher dev accuracy, which no candidate can beat once it is perfect.
      if (isPerfect(incumbent.evaluation.cases, ["dev"])) {
        stop = {
          reason: "dev-perfect",
          message:
            incumbent === original
              ? "The original description was already right in every dev trial. A candidate is promoted only when it does better on dev, so no iteration could win."
              : `The description from iteration ${incumbent.iteration} is right in every dev trial, so no later candidate could do better on dev.`,
        };
        break;
      }
      if (misses >= PATIENCE) {
        const dev = incumbent.scores.dev;
        stop = {
          reason: "patience",
          message: `The last ${plural(PATIENCE, "candidate")} did not beat the dev accuracy of ${incumbent === original ? "the original description" : `the description from iteration ${incumbent.iteration}`}, ${ratioText(dev.correct, dev.graded)}.`,
        };
        break;
      }
      if (n >= settings.iterations) {
        stop = { reason: "iterations", message: `All ${plural(n, "iteration")} were used.` };
        break;
      }
      if (
        settings.timeLimitMs !== null &&
        now().getTime() - started.getTime() >= settings.timeLimitMs
      ) {
        stop = {
          reason: "time",
          message: `The time limit of ${minutesText(settings.timeLimitMs)} was reached, so no further iteration was started.`,
        };
        break;
      }
      n += 1;
      say(`Iteration ${n} of ${settings.iterations}: asking for a new description.`);
      const record = await iterate(n, incumbent);
      iterations.push(record);
      say(`Iteration ${n}: ${record.reason}`);
      misses = record.outcome === "promoted" ? 0 : misses + 1;
    }

    const winner: Evaluated = best;
    if (winner !== original && stop?.reason !== "unscored") {
      const holdoutOriginal = await evaluate(
        "holdout-original",
        "the original description on the holdout",
        originalSkill,
        plan.split.holdout,
      );
      const holdoutWinner = await evaluate(
        "holdout-winner",
        "the winner on the holdout",
        winner.skill,
        plan.split.holdout,
      );
      const originalScore = scorePart(holdoutOriginal.cases, "holdout");
      const winnerScore = scorePart(holdoutWinner.cases, "holdout");
      holdout = {
        original: { evaluation: holdoutOriginal, score: originalScore },
        winner: { evaluation: holdoutWinner, score: winnerScore },
        confirms: holdoutVerdict(winnerScore, originalScore),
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
  const record: OptimizationRecord = scrubDeep(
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
        seed: settings.seed,
        concurrency: settings.concurrency,
        trialTimeoutMs: settings.trialTimeoutMs,
        sessionTimeoutMs: settings.sessionTimeoutMs,
        maxRuns: settings.maxRuns,
        timeLimitMs: settings.timeLimitMs,
        patience: PATIENCE,
      },
      suite: { id: suite.id, sha256: suite.sha256 },
      split: plan.split,
      maxSessions: plan.maxSessions,
      original: {
        ...originalVersion,
        evaluation: original?.evaluation ?? null,
        scores: original?.scores ?? null,
      },
      iterations,
      winner: promoted
        ? {
            iteration: promoted.iteration,
            description: promoted.version.description,
            dir: promoted.version.dir,
          }
        : null,
      holdout,
      stop: {
        reason: stop?.reason ?? "failed",
        message: stop?.message ?? "The run ended without a reason.",
        error: failure ? { code: failure.code, message: failure.message } : null,
      },
      usage,
    } satisfies OptimizationRecord,
    scrub,
  );
  const files = {
    json: path.join(dir, OPTIMIZATION_JSON),
    markdown: path.join(dir, OPTIMIZATION_MD),
  };
  await writeJsonImmutable(files.json, record);
  await writeDerivedFile(files.markdown, renderOptimizationReport(record));
  return {
    dir,
    record,
    files,
    winner:
      promoted !== null && holdout !== null && failure === null
        ? {
            iteration: promoted.iteration,
            description: promoted.version.description,
            dir: promoted.skill.dir,
          }
        : null,
    error: failure,
    warnings,
  };
}
