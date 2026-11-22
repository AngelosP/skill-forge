import { z } from "zod";
import { renderPrompt } from "../authoring/prompts.ts";
import { type AuthoringRun, readOutputText } from "../authoring/session.ts";
import {
  type Arm,
  type BaselineArm,
  COMPARISON_WINNERS,
  type ComparisonWinner,
  type ModelGrader,
} from "../schemas/run.ts";
import type { RubricAssertion } from "../schemas/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";
import {
  answerSection,
  criteriaSection,
  cut,
  filesSection,
  formIssues,
  type MaterialFile,
  parseJudgeFile,
  sessionRecordOf,
} from "./model-grader.ts";
import { fence } from "./transcript.ts";

/** What the comparator writes in its workspace. */
export const COMPARISON_FILE = "comparison.json";
export const MAX_REASONING_CHARS = 2000;

/** One arm's output as the comparator is shown it; every text in it is already cleaned. */
export interface ComparedOutput {
  finalAnswer: string | null;
  files: readonly MaterialFile[];
  /** Fixture files the run deleted. */
  deleted: readonly string[];
}

/** Which arm's output is shown as A and which as B. */
export interface BlindLabels {
  A: Arm;
  B: Arm;
}

/**
 * The seeded order of one pair. It depends only on the seed, the case and the trial, so it can be
 * reproduced, and it varies from pair to pair, so neither arm is always shown first.
 */
export function blindLabels(
  seed: number,
  evalId: string,
  trial: number,
  baselineArm: BaselineArm,
): BlindLabels {
  const draw = Number.parseInt(
    sha256Hex(`${seed}\u0000${evalId}\u0000${trial}\u0000blind`).slice(0, 8),
    16,
  );
  return draw % 2 === 0 ? { A: "with_skill", B: baselineArm } : { A: baselineArm, B: "with_skill" };
}

export interface ComparisonMaterial {
  task: string;
  /** The case's rubric criteria; the task alone decides when there are none. */
  criteria: readonly RubricAssertion[];
  A: ComparedOutput;
  B: ComparedOutput;
}

const NO_CRITERIA = "The suite gives no criteria beyond the task itself.";

/**
 * The comparator's prompt. It shows the two outputs only as A and B, never which configuration
 * produced which, nor the transcripts that would tell.
 */
export function comparisonPrompt(material: ComparisonMaterial): Promise<string> {
  return renderPrompt("compare-blind", {
    task: fence(material.task),
    criteria: material.criteria.length === 0 ? NO_CRITERIA : criteriaSection(material.criteria),
    answerA: answerSection(material.A.finalAnswer),
    filesA: filesSection(material.A.files, material.A.deleted),
    answerB: answerSection(material.B.finalAnswer),
    filesB: filesSection(material.B.files, material.B.deleted),
  });
}

const answerSchema = z.strictObject({
  winner: z.enum(COMPARISON_WINNERS),
  reasoning: z.string().refine((value) => value.trim().length > 0, {
    error: "must not be empty",
  }),
});

export interface ComparisonAnswer {
  winner: ComparisonWinner;
  reasoning: string;
}

const refused = (message: string) => new SkillforgeError("INVALID_ARTIFACT", message);

/** Reads the comparator's answer file. */
export function parseComparison(text: string | null): ComparisonAnswer {
  if (text === null) throw refused(`The comparator did not write ${COMPARISON_FILE}.`);
  const parsed = answerSchema.safeParse(parseJudgeFile(text, "comparator", COMPARISON_FILE));
  if (!parsed.success) {
    throw refused(
      `The comparator's ${COMPARISON_FILE} is not in the expected form: ${formIssues(parsed.error)}`,
    );
  }
  const reasoning = parsed.data.reasoning.trim();
  return {
    winner: parsed.data.winner,
    reasoning:
      reasoning.length > MAX_REASONING_CHARS
        ? `${cut(reasoning, MAX_REASONING_CHARS - 1)}\u2026`
        : reasoning,
  };
}

/** One pair's request for a comparison. */
export interface ComparisonRequest extends ComparisonMaterial {
  /** Names the comparator session's record folder, so it is filename-safe. */
  label: string;
}

export type ComparisonResult =
  | { ok: true; answer: ComparisonAnswer; session: ModelGrader }
  | { ok: false; error: unknown; session: ModelGrader | null };

export interface BlindComparator {
  compare(request: ComparisonRequest): Promise<ComparisonResult>;
}

/**
 * Compares two outputs in a separate model session, isolated like a rubric grader. It never
 * throws; a session that failed, or wrote no usable answer, is a failed result with its record.
 */
export class SessionBlindComparator implements BlindComparator {
  private readonly run: AuthoringRun;

  constructor(run: AuthoringRun) {
    this.run = run;
  }

  async compare(request: ComparisonRequest): Promise<ComparisonResult> {
    let answer: ComparisonAnswer | null = null;
    let error: unknown = null;
    try {
      const prompt = await comparisonPrompt(request);
      answer = await this.run.session({ label: request.label, prompt }, async ({ outputs }) =>
        parseComparison(await readOutputText(outputs, COMPARISON_FILE)),
      );
    } catch (caught) {
      error = caught;
    }
    const session = sessionRecordOf(this.run, request.label);
    if (answer !== null && session !== null) return { ok: true, answer, session };
    return {
      ok: false,
      error:
        error ??
        new SkillforgeError("INTERNAL", `The comparison session ${request.label} left no record.`),
      session,
    };
  }
}
