import { open } from "node:fs/promises";
import { z } from "zod";
import { renderPrompt } from "../authoring/prompts.ts";
import { type AuthoringRun, readOutputText } from "../authoring/session.ts";
import type { OutputFile } from "../runtime/isolation/workspace.ts";
import type { ModelGrader } from "../schemas/run.ts";
import type { RubricAssertion } from "../schemas/suite.ts";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import type { RubricVerdict } from "./grader.ts";
import { fence } from "./transcript.ts";

/** The record folder, inside the benchmark folder, of the rubric grader and comparator sessions. */
export const RUBRIC_RECORD_DIR = "model-grading";
/** What the grader writes in its workspace. */
export const VERDICT_FILE = "verdict.json";
/** The most of one file, or of the final answer, the grader is shown. */
export const MAX_FILE_CHARS = 20_000;
/** The most text from all the files together the grader is shown. */
export const MAX_MATERIAL_CHARS = 100_000;
export const MAX_EVIDENCE_CHARS = 1000;

/** One file of the trial's workspace as the grader sees it: its text, or a note on why not. */
export interface MaterialFile {
  path: string;
  status: OutputFile["status"];
  /** The text shown, possibly cut; null when none is shown. */
  text: string | null;
  /** Why the text is cut or missing; null when it is shown whole. */
  note: string | null;
}

export interface MaterialLimits {
  fileChars: number;
  totalChars: number;
}

const DEFAULT_LIMITS: MaterialLimits = {
  fileChars: MAX_FILE_CHARS,
  totalChars: MAX_MATERIAL_CHARS,
};

const NOT_TEXT = "Not shown: it is not UTF-8 text.";
const NO_ROOM = "Not shown: the limit on how much text is shown was reached.";
const UNREADABLE = "Not shown: it could not be read.";

const cutNote = (shown: number) =>
  `Only the first ${shown.toLocaleString("en-US")} characters are shown; the rest was cut.`;

/** Cuts text to at most `limit` UTF-16 units without leaving half of a surrogate pair. */
export function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

/**
 * Reads the start of a file as UTF-8. A UTF-8 character is at most 4 bytes, so reading 4 bytes per
 * character wanted always yields at least that many characters of a longer text file.
 */
async function readText(
  file: string,
  chars: number,
): Promise<{ text: string; truncated: boolean } | null> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, chars * 4 + 4);
    const buffer = Buffer.alloc(length);
    if (length > 0) await handle.read(buffer, 0, length, 0);
    if (buffer.includes(0)) return null;
    const truncated = size > length;
    try {
      // In stream mode a character cut off by the read is held back rather than refused.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer, { stream: truncated });
      return { text, truncated };
    } catch {
      return null;
    }
  } finally {
    await handle.close();
  }
}

const byPath = (a: OutputFile, b: OutputFile) =>
  a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0;

/**
 * What the grader is shown of the trial's workspace: the files the run created or changed first,
 * then the ones it left alone, so the grader can check the work against what it started from.
 * Text passes through `clean`, which removes what the records never keep, such as local paths and
 * secrets. Read this before the sandbox is removed.
 */
export async function gatherMaterial(
  outputs: readonly OutputFile[],
  clean: (text: string) => string,
  limits: MaterialLimits = DEFAULT_LIMITS,
): Promise<MaterialFile[]> {
  const changed = outputs.filter((o) => o.status !== "unchanged").toSorted(byPath);
  const unchanged = outputs.filter((o) => o.status === "unchanged").toSorted(byPath);
  const material: MaterialFile[] = [];
  let used = 0;
  for (const output of [...changed, ...unchanged]) {
    const entry = { path: output.relativePath, status: output.status };
    const room = Math.min(limits.fileChars, limits.totalChars - used);
    if (room <= 0 && output.bytes > 0) {
      material.push({ ...entry, text: null, note: NO_ROOM });
      continue;
    }
    let read: Awaited<ReturnType<typeof readText>>;
    try {
      read = await readText(output.absolutePath, Math.max(room, 0));
    } catch {
      material.push({ ...entry, text: null, note: UNREADABLE });
      continue;
    }
    if (read === null) {
      material.push({ ...entry, text: null, note: NOT_TEXT });
      continue;
    }
    const cleaned = clean(read.text);
    const shown = cut(cleaned, room);
    used += shown.length;
    const whole = !read.truncated && shown.length === cleaned.length;
    material.push({ ...entry, text: shown, note: whole ? null : cutNote(shown.length) });
  }
  return material;
}

/** A path on one line and without backticks, so it can sit in a heading's code span. */
const pathLabel = (raw: string) => `\`${raw.replace(/[\r\n\t]+/g, " ").replaceAll("`", "'")}\``;

const STATUS_WORDS: Record<OutputFile["status"], string> = {
  created: "created",
  modified: "modified",
  unchanged: "unchanged from the starting folder",
};

/** One agent's files: those it created or changed, those it left alone, and those it deleted. */
export function filesSection(files: readonly MaterialFile[], deleted: readonly string[]): string {
  const parts = files.map((file) => {
    const lines = [`### ${pathLabel(file.path)} (${STATUS_WORDS[file.status]})`];
    if (file.text !== null) lines.push(fence(file.text));
    if (file.note !== null) lines.push(file.note);
    return lines.join("\n\n");
  });
  if (files.length === 0) parts.push("The agent's folder was empty when it finished.");
  if (deleted.length > 0) {
    parts.push(
      `The agent deleted these files from the starting folder: ${deleted.map(pathLabel).join(", ")}.`,
    );
  }
  return parts.join("\n\n");
}

export function answerSection(finalAnswer: string | null): string {
  if (finalAnswer === null || finalAnswer.trim() === "") return "The agent gave no final answer.";
  const shown = cut(finalAnswer, MAX_FILE_CHARS);
  return shown.length === finalAnswer.length
    ? fence(finalAnswer)
    : `${fence(shown)}\n\n${cutNote(shown.length)}`;
}

/** The criteria as headed sections, each under its id. */
export function criteriaSection(criteria: readonly RubricAssertion[]): string {
  return criteria.map((c) => `### \`${c.id}\`\n\n${c.criterion}`).join("\n\n");
}

/** What the grader prompt is made from; every text in it is already cleaned. */
export interface RubricMaterial {
  task: string;
  finalAnswer: string | null;
  files: readonly MaterialFile[];
  /** Fixture files the run deleted. */
  deleted: readonly string[];
  criteria: readonly RubricAssertion[];
}

/**
 * The grader's prompt. It shows the task, the answer and the files, but never the transcript or
 * which configuration produced them, so the grader cannot favour one.
 */
export function rubricPrompt(material: RubricMaterial): Promise<string> {
  return renderPrompt("grade-rubric", {
    task: fence(material.task),
    answer: answerSection(material.finalAnswer),
    files: filesSection(material.files, material.deleted),
    criteria: criteriaSection(material.criteria),
  });
}

const verdictSchema = z.strictObject({
  criteria: z.array(
    z.strictObject({
      id: z.string(),
      passed: z.boolean(),
      evidence: z.string().refine((value) => value.trim().length > 0, {
        error: "must not be empty",
      }),
    }),
  ),
});

const refused = (message: string) => new SkillforgeError("INVALID_ARTIFACT", message);

/** A judge's JSON file, parsed; `who` names the judge in the refusal when it is not JSON. */
export function parseJudgeFile(text: string, who: string, file: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw refused(`The ${who}'s ${file} is not valid JSON: ${errorMessage(error)}`);
  }
}

/** The first few problems a schema found, each with where it is. */
export function formIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) =>
      issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`,
    )
    .join("; ");
}

/** Reads the grader's verdict file into one verdict per criterion, in the suite's order. */
export function parseVerdict(
  text: string | null,
  criteria: readonly RubricAssertion[],
): RubricVerdict[] {
  if (text === null) throw refused(`The grader did not write ${VERDICT_FILE}.`);
  const raw = parseJudgeFile(text, "grader", VERDICT_FILE);
  const parsed = verdictSchema.safeParse(raw);
  if (!parsed.success) {
    throw refused(
      `The grader's ${VERDICT_FILE} is not in the expected form: ${formIssues(parsed.error)}`,
    );
  }
  const wanted = new Set(criteria.map((c) => c.id));
  const given = new Map<string, RubricVerdict>();
  for (const entry of parsed.data.criteria) {
    if (given.has(entry.id)) {
      throw refused(`The grader gave more than one verdict for "${entry.id}".`);
    }
    if (!wanted.has(entry.id)) {
      throw refused(
        `The grader gave a verdict for "${entry.id}", which is not one of the criteria.`,
      );
    }
    const evidence = entry.evidence.trim();
    given.set(entry.id, {
      id: entry.id,
      passed: entry.passed,
      evidence:
        evidence.length > MAX_EVIDENCE_CHARS
          ? `${cut(evidence, MAX_EVIDENCE_CHARS - 1)}\u2026`
          : evidence,
    });
  }
  return criteria.map((c) => {
    const verdict = given.get(c.id);
    if (verdict === undefined) throw refused(`The grader gave no verdict for "${c.id}".`);
    return verdict;
  });
}

/** One trial's request for grading. */
export interface RubricRequest extends RubricMaterial {
  /** Names the grader session's record folder, so it is filename-safe. */
  label: string;
}

export type RubricResult =
  | { ok: true; verdicts: RubricVerdict[]; session: ModelGrader }
  | { ok: false; error: unknown; session: ModelGrader | null };

export interface RubricGrader {
  grade(request: RubricRequest): Promise<RubricResult>;
}

/**
 * Grades rubric criteria in a separate model session, isolated like an authoring session: no
 * skills, no shell, and writes only inside its own workspace. It never throws; a session that
 * failed, or wrote no usable verdict, is a failed result that still carries its record.
 */
export class SessionRubricGrader implements RubricGrader {
  private readonly run: AuthoringRun;

  constructor(run: AuthoringRun) {
    this.run = run;
  }

  async grade(request: RubricRequest): Promise<RubricResult> {
    let verdicts: RubricVerdict[] | null = null;
    let error: unknown = null;
    try {
      const prompt = await rubricPrompt(request);
      verdicts = await this.run.session({ label: request.label, prompt }, async ({ outputs }) =>
        parseVerdict(await readOutputText(outputs, VERDICT_FILE), request.criteria),
      );
    } catch (caught) {
      error = caught;
    }
    const session = sessionRecordOf(this.run, request.label);
    if (verdicts !== null && session !== null) return { ok: true, verdicts, session };
    return {
      ok: false,
      error:
        error ??
        new SkillforgeError("INTERNAL", `The grading session ${request.label} left no record.`),
      session,
    };
  }
}

/** How a judging session of `run` is recorded on what it judged; null when it never started. */
export function sessionRecordOf(run: AuthoringRun, label: string): ModelGrader | null {
  const summary = run.summaries.find((s) => s.label === label);
  if (summary === undefined) return null;
  return {
    model: run.settings.model,
    record: `${RUBRIC_RECORD_DIR}/sessions/${summary.folder}`,
    status: summary.status,
    usable: summary.usable,
    wallTimeMs: summary.wallTimeMs,
    premiumRequests: summary.premiumRequests,
  };
}
