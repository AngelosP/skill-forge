import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import type { CopyScan } from "../authoring/copy-guard.ts";
import { readBenchmark } from "../evals/artifacts.ts";
import { DEFAULT_CERTAINTY_BAR } from "../evals/certainty.ts";
import type { LoadedExamples } from "../evals/examples.ts";
import { type HoldoutSplit, splitHoldout } from "../evals/holdout.ts";
import type { LoadedSuite } from "../evals/suite.ts";
import { prepareTaste } from "../evals/taste-config.ts";
import type { TasteJudgeMode } from "../evals/taste-judge.ts";
import { fence } from "../evals/transcript.ts";
import { readReviewJson } from "../reporting/review-files.ts";
import {
  loadReviewOutputs,
  loadSavedVerdicts,
  readReviewBenchmark,
  reviewOutputKey,
} from "../reporting/verdicts.ts";
import type { CertaintyStatus } from "../schemas/certainty.ts";
import {
  type CopyGuardRecord,
  IMPROVE_PAUSE_PATTERN,
  type ImprovePause,
  improvePauseSchema,
  MAX_IMPROVE_PAUSE_BYTES,
} from "../schemas/improve-pause.ts";
import { isTaste } from "../schemas/suite.ts";
import { errorCode, SkillforgeError } from "../utils/errors.ts";
import { stableStringify } from "../utils/fs-safe.ts";
import { sha256Hex } from "../utils/hash.ts";
import { plural } from "../utils/text.ts";
import type { ExecScore } from "./score.ts";

/**
 * What an improvement of a suite with taste checks needs besides the plain loop: who judges taste,
 * the held-aside cases, and the stored examples, which only the copy guard reads.
 */
export interface ImproveTaste {
  judge: TasteJudgeMode;
  split: HoldoutSplit;
  /** For the AI judge: its certainty record, checked against the default bar before every use. */
  certaintyFile?: string;
  anchorCount?: number;
  /** A bar raised above the default by --min-held-aside or --min-lower-bound; never lowered. */
  certaintyBar?: { minHeldAside: number; minLowerBound: number };
  /** The stored examples; never shown to an improvement session. */
  examples: LoadedExamples | null;
  /** Review entries on held-aside cases that were dropped from --feedback. */
  reviewDropped: number;
}

/** Fixed per suite, so every run and every resume of one suite holds aside the same cases. */
export function holdoutSeed(suite: Pick<LoadedSuite, "id">): string {
  return `skillforge-improve:${suite.id}`;
}

type TasteSuite = Pick<LoadedSuite, "id" | "executionCases">;

export function tasteCaseIds(suite: Pick<LoadedSuite, "executionCases">): Set<string> {
  return new Set(
    suite.executionCases
      .filter((testCase) => testCase.assertions.some(isTaste))
      .map((testCase) => testCase.id),
  );
}

export function hasTasteChecks(suite: Pick<LoadedSuite, "executionCases">): boolean {
  return tasteCaseIds(suite).size > 0;
}

/** Splits the execution cases once; a suite too small to hold any case aside is refused. */
export function improveHoldout(suite: TasteSuite): HoldoutSplit {
  try {
    return splitHoldout(
      suite.executionCases.map((testCase) => testCase.id),
      { seed: holdoutSeed(suite) },
    );
  } catch (error) {
    if (error instanceof SkillforgeError && error.code === "USAGE") {
      throw new SkillforgeError(
        "USAGE",
        `Improving a skill with taste checks holds some execution cases aside to test each revision on tasks its sessions never saw, and this suite is too small for that: ${error.message} Add execution cases to the suite.`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** Whether any of these cases has a taste check: only then may a benchmark of them name a judge. */
export function anyTaste(suite: Pick<LoadedSuite, "executionCases">, ids: readonly string[]) {
  const tasted = tasteCaseIds(suite);
  return ids.some((id) => tasted.has(id));
}

/** Throws when an AI taste judge is not verified against the default bar; returns the reasons. */
export class JudgeNotVerified extends Error {
  readonly status: CertaintyStatus;
  constructor(status: CertaintyStatus) {
    super(
      `The AI taste judge is not verified (${status.state}): ${status.reasons.join("; ") || "no reason given"}. Improve never runs or promotes with an unverified judge. Run "skillforge eval certainty" for the skill and model, then run improve again.`,
    );
    this.name = "JudgeNotVerified";
    this.status = status;
  }
}

/** Recomputes the AI judge's certainty from the live examples, at the default bar or higher. */
export async function checkJudge(
  taste: ImproveTaste,
  skillDir: string,
  model: string,
): Promise<void> {
  if (taste.judge !== "ai") return;
  const prepared = await prepareTaste(
    {
      tasteJudge: "ai",
      certaintyBar: {
        minHeldAside: Math.max(
          DEFAULT_CERTAINTY_BAR.minHeldAside,
          taste.certaintyBar?.minHeldAside ?? 0,
        ),
        minLowerBound: Math.max(
          DEFAULT_CERTAINTY_BAR.minLowerBound,
          taste.certaintyBar?.minLowerBound ?? 0,
        ),
      },
      ...(taste.certaintyFile === undefined ? {} : { certaintyFile: taste.certaintyFile }),
      ...(taste.anchorCount === undefined ? {} : { anchorCount: taste.anchorCount }),
    },
    skillDir,
    model,
  );
  if (prepared === null || !("certainty" in prepared)) {
    throw new JudgeNotVerified({ state: "missing", reasons: ["No AI judge was prepared."] });
  }
  if (prepared.certainty.state !== "current") throw new JudgeNotVerified(prepared.certainty);
}

/** One with_skill output's taste result, by case and trial. */
export interface TasteOutcome {
  evalId: string;
  trial: number;
  state: string;
  label: "liked" | "not-me" | null;
}

function outcomeKey(evalId: string, trial: number): string {
  return JSON.stringify([evalId, trial]);
}

/** The taste results of one benchmark, and the AI judge sessions it started. */
export interface TasteRun {
  outcomes: Map<string, TasteOutcome>;
  sessions: number;
  premiumRequests: number | null;
  unreportedSessions: number;
}

export async function readTasteRun(runDir: string): Promise<TasteRun> {
  const loaded = await readBenchmark(runDir);
  const outcomes = new Map<string, TasteOutcome>();
  let sessions = 0;
  let premiumRequests: number | null = null;
  let unreportedSessions = 0;
  for (const { run, grading } of loaded.trials) {
    if (grading.kind !== "execution" || !grading.taste) continue;
    const session = grading.taste.session;
    if (grading.taste.mode === "ai" && session !== null) {
      sessions += 1;
      if (session.premiumRequests === null) unreportedSessions += 1;
      else premiumRequests = (premiumRequests ?? 0) + session.premiumRequests;
    }
    if (run.arm !== "with_skill") continue;
    outcomes.set(outcomeKey(run.evalId, run.trial), {
      evalId: run.evalId,
      trial: run.trial,
      state: grading.taste.state,
      label: grading.taste.label,
    });
  }
  return { outcomes, sessions, premiumRequests, unreportedSessions };
}

/**
 * Outputs the best version had liked that the candidate's same output now fails on taste, or no
 * longer has a taste result for at all: a liked output is never silently lost.
 */
export function likedRegressions(
  best: ReadonlyMap<string, TasteOutcome>,
  candidate: ReadonlyMap<string, TasteOutcome>,
): TasteOutcome[] {
  const lost: TasteOutcome[] = [];
  for (const [key, before] of best) {
    if (before.state !== "current" || before.label !== "liked") continue;
    const after = candidate.get(key);
    if (after === undefined) lost.push({ ...before, state: "missing", label: null });
    else if (after.state === "current" && after.label === "not-me") lost.push(after);
  }
  return lost;
}

export function unverifiedOutcomes(outcomes: ReadonlyMap<string, TasteOutcome>): TasteOutcome[] {
  return [...outcomes.values()].filter((outcome) => outcome.state !== "current");
}

function outputsText(outcomes: readonly TasteOutcome[]): string {
  return outcomes.map((o) => `${o.evalId} (trial ${o.trial})`).join(", ");
}

/** a/b < c/d without division. */
function lower(a: number, b: number, c: number, d: number): boolean {
  return a * d < c * b;
}

/**
 * The extra promotion rules with taste checks, on top of the plain rule: no taste outcome of the
 * candidate is unverified, no output the best version had liked now fails on taste, the held-aside
 * cases pass no smaller a share than they did for the best version, and no liked held-aside output
 * regresses. Held-aside case ids are never named, so the record cannot carry them into a prompt.
 */
export function tasteBlocks(input: {
  bestTrain: ReadonlyMap<string, TasteOutcome>;
  candidateTrain: ReadonlyMap<string, TasteOutcome>;
  bestHoldout: ReadonlyMap<string, TasteOutcome>;
  candidateHoldout: ReadonlyMap<string, TasteOutcome>;
  bestHoldoutScore: ExecScore;
  candidateHoldoutScore: ExecScore;
}): string[] {
  const blocks: string[] = [];
  const unverified = [
    ...unverifiedOutcomes(input.candidateTrain),
    ...unverifiedOutcomes(input.candidateHoldout),
  ];
  if (unverified.length > 0) {
    blocks.push(
      `${plural(unverified.length, "taste outcome")} of the candidate ${unverified.length === 1 ? "is" : "are"} pending or unverified, and such an outcome is never counted as a pass.`,
    );
  }
  const liked = likedRegressions(input.bestTrain, input.candidateTrain);
  if (liked.length > 0) {
    blocks.push(
      `It fails on taste, or has no taste result, where the best version's output was liked: ${outputsText(liked)}.`,
    );
  }
  const held = input.candidateHoldoutScore;
  const bestHeld = input.bestHoldoutScore;
  if (held.unscored.length > 0 || held.scored === 0) {
    blocks.push(
      `${plural(held.unscored.length, "held-aside case")} had no scored trial, so the held-aside check cannot be made.`,
    );
  } else if (
    bestHeld.scored > 0 &&
    lower(held.passed, held.scored, bestHeld.passed, bestHeld.scored)
  ) {
    blocks.push(
      `On the held-aside cases it passed ${held.passed} of ${held.scored} scored trials, a smaller share than the best version's ${bestHeld.passed} of ${bestHeld.scored}.`,
    );
  }
  const heldLiked = likedRegressions(input.bestHoldout, input.candidateHoldout);
  if (heldLiked.length > 0) {
    blocks.push(
      `${plural(heldLiked.length, "held-aside output")} the best version had liked now ${heldLiked.length === 1 ? "fails" : "fail"} on taste or ${heldLiked.length === 1 ? "has" : "have"} no taste result.`,
    );
  }
  return blocks;
}

/** Human verdicts still missing from one benchmark, and the notes saved on its outputs. */
export interface VerdictState {
  pending: number;
  /** Saved notes by `[evalId, trial]` of the with_skill outputs; only shown for training cases. */
  notes: Map<string, string>;
  /** Digest of the saved decisions; null while any taste output is pending. */
  verdictsSha256: string | null;
  /** Digest of every recorded output, which a resume checks. */
  outputsSha256: string;
}

/**
 * Reads a human-taste benchmark's saved verdicts. Every planned trial must have been recorded, or
 * no decision could cover them all; `complete` from the verdict file covers recorded outputs only.
 */
export async function verdictState(
  runDir: string,
  planned: number,
  tasted: ReadonlySet<string>,
): Promise<VerdictState> {
  const loaded = await readReviewBenchmark(runDir);
  if (loaded.trials.length !== planned) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${runDir} recorded ${loaded.trials.length} of its ${planned} planned trials, so no verdict could cover them all.`,
    );
  }
  const outputs = await loadReviewOutputs(loaded);
  const identity = outputs
    .map(({ evalId, arm, trial, answerSha256 }) => ({ evalId, arm, trial, answerSha256 }))
    .sort((a, b) => reviewOutputKey(a).localeCompare(reviewOutputKey(b)));
  const outputsSha256 = sha256Hex(
    stableStringify({
      benchmarkId: loaded.manifest.benchmarkId,
      snapshotSha256: loaded.manifest.skill.snapshotSha256,
      outputs: identity,
    }),
  );
  const needed = outputs.filter((output) => tasted.has(output.evalId));
  const saved = await loadSavedVerdicts(loaded, outputs);
  const notes = new Map<string, string>();
  if (saved === null) {
    return { pending: needed.length, notes, verdictsSha256: null, outputsSha256 };
  }
  const byKey = new Map(saved.record.outputs.map((entry) => [reviewOutputKey(entry), entry]));
  let pending = 0;
  for (const output of needed) {
    const entry = byKey.get(reviewOutputKey(output));
    if (entry === undefined || entry.verdict === "pending") pending += 1;
    else if (output.arm === "with_skill" && entry.note !== undefined && entry.note.trim() !== "") {
      notes.set(outcomeKey(output.evalId, output.trial), entry.note);
    }
  }
  const decided = saved.record.outputs
    .map(({ evalId, arm, trial, answerSha256, verdict, note }) => ({
      evalId,
      arm,
      trial,
      answerSha256,
      verdict,
      note: note ?? null,
    }))
    .sort((a, b) => reviewOutputKey(a).localeCompare(reviewOutputKey(b)));
  return {
    pending,
    notes,
    verdictsSha256: pending > 0 ? null : sha256Hex(stableStringify(decided)),
    outputsSha256,
  };
}

/** The note saved on one with_skill output, keyed the way `shownFailures` asks. */
export function noteFor(
  notes: ReadonlyMap<string, string>,
  evalId: string,
  trial: number,
): string | undefined {
  return notes.get(outcomeKey(evalId, trial));
}

/** The copy guard as the record keeps it: no offsets, which point into the examples. */
export function copyGuardRecord(scan: CopyScan): CopyGuardRecord {
  return {
    complete: scan.complete,
    truncated: scan.truncated,
    scannedFiles: scan.scannedFiles,
    hits: scan.hits.map(({ file, exampleId, verdict, matchedWords }) => ({
      file,
      exampleId,
      verdict,
      matchedWords,
    })),
    limitations: scan.limitations.map(({ file, reason }) => ({ file, reason })),
  };
}

/** A warning for a revision that copies saved examples, or whose scan was incomplete; else null. */
export function copyGuardWarning(n: number, guard: CopyGuardRecord): string | null {
  const parts: string[] = [];
  if (guard.hits.length > 0) {
    const ids = [...new Set(guard.hits.map((hit) => hit.exampleId))];
    parts.push(
      `${plural(guard.hits.length, "passage")}${guard.truncated ? " (or more)" : ""} copied from saved examples (${ids.join(", ")}) in ${[...new Set(guard.hits.map((hit) => hit.file))].join(", ")}`,
    );
  }
  if (!guard.complete) {
    parts.push(
      `the scan was incomplete (${guard.limitations.map((l) => `${l.file ?? "the skill"}: ${l.reason}`).join("; ")}), so it is not reported clean`,
    );
  }
  if (parts.length === 0) return null;
  return `Copy guard, revision ${n}: ${parts.join("; ")}. It never blocks a promotion; read the revision before you apply it.`;
}

/** The held-aside case ids that a piece of text names, as whole words. */
export function holdoutMentions(text: string, holdout: readonly string[]): string[] {
  return holdout.filter((id) => {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^A-Za-z0-9_-])${escaped}($|[^A-Za-z0-9_-])`).test(text);
  });
}

/** The taste part of the improvement prompt: what a taste failure means, and the style note. */
export function tasteSection(styleNote: string | undefined): string {
  const note =
    styleNote === undefined || styleNote.trim() === ""
      ? "The author left no style note."
      : `The author's style note:\n\n${fence(styleNote)}`;
  return [
    "",
    "",
    "# Taste checks",
    "",
    'Some tasks also have a taste check: a person, or a judge calibrated on their examples, labelled the agent\'s final answer as liked or as "not me". A failed taste check means the answer is not the style wanted (the cause `style-disagreement`), even when every other check passed. Where the person left a note on an answer, it is shown with that trial. For such a task, pick `incorrect-instruction` or `ambiguous-output-contract`, and change how the skill tells the agent to write, in general terms. Never copy an answer into the skill.',
    "",
    note,
  ].join("\n");
}

/** The pause files in a record folder, oldest first. */
async function pauseFiles(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (names === null) {
    throw new SkillforgeError("NOT_FOUND", `--resume ${dir} is not an improve record folder.`);
  }
  return names
    .filter((name) => IMPROVE_PAUSE_PATTERN.test(name))
    .sort((a, b) => pauseNumber(a) - pauseNumber(b));
}

function pauseNumber(name: string): number {
  return Number(IMPROVE_PAUSE_PATTERN.exec(name)?.[1] ?? 0);
}

export function pauseFileName(n: number): string {
  return `pause-${String(n).padStart(2, "0")}.json`;
}

/** Reads the latest pause of a record that has not finished. */
export async function readLatestPause(
  dir: string,
  finishedFile: string,
): Promise<{ file: string; n: number; pause: ImprovePause }> {
  if ((await lstat(path.join(dir, finishedFile)).catch(() => null)) !== null) {
    throw new SkillforgeError(
      "USAGE",
      `--resume ${dir}: that improvement already finished (it has ${finishedFile}), so there is nothing to resume.`,
    );
  }
  const files = await pauseFiles(dir);
  const last = files.at(-1);
  if (last === undefined) {
    throw new SkillforgeError(
      "USAGE",
      `--resume ${dir}: the folder has no pause file, so it is not a paused improvement.`,
    );
  }
  const file = path.join(dir, last);
  const parsed = improvePauseSchema.safeParse(await readReviewJson(file, MAX_IMPROVE_PAUSE_BYTES));
  if (!parsed.success) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `${file} is not a valid pause file: ${parsed.error.issues[0]?.message ?? "unknown problem"}.`,
    );
  }
  return { file, n: pauseNumber(last), pause: parsed.data };
}
