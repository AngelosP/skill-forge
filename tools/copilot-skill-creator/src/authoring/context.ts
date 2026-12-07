import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { SkillforgeError } from "../utils/errors.ts";
import { oneLine } from "../utils/text.ts";

/** Everything here goes into a prompt, so each part has a size limit that is reported, never applied silently. */
export const MAX_REQUEST_CHARS = 16_000;
export const MAX_CONTEXT_FILES = 8;
export const MAX_CONTEXT_FILE_BYTES = 100 * 1024;
export const MAX_CONTEXT_TOTAL_BYTES = 200 * 1024;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

export interface ContextFile {
  /** The name the model sees: the file's own name, never its folder. */
  label: string;
  bytes: number;
  text: string;
}

/** One question of the interview and the answer it got. */
export interface Answer {
  question: string;
  answer: string;
  /** True when the question was skipped and the model's own default stands; it is shown as unconfirmed. */
  assumed: boolean;
}

function labelOf(file: string): string {
  const name = path
    .basename(file)
    .replace(/[^\p{L}\p{N}._ -]/gu, "_")
    .slice(0, 80);
  return name === "" ? "context" : name;
}

/** Rounded up, so a size that is over a limit is never shown as equal to it. */
const kib = (bytes: number) => `${(Math.ceil((bytes / 1024) * 10) / 10).toFixed(1)} KiB`;

/**
 * Reads the files given with `--context`. A file that is missing, empty, too big or not UTF-8 text
 * stops the command before any session starts, because a context that was only half read would
 * make the skill quietly worse.
 */
export async function readContextFiles(
  files: readonly string[],
  cwd: string,
): Promise<ContextFile[]> {
  if (files.length > MAX_CONTEXT_FILES) {
    throw usage(
      `At most ${MAX_CONTEXT_FILES} --context files are accepted; ${files.length} were given.`,
    );
  }
  const seen = new Map<string, number>();
  const result: ContextFile[] = [];
  let total = 0;
  for (const file of files) {
    const shown = oneLine(file, 200);
    const info = await stat(path.resolve(cwd, file)).catch(() => null);
    if (info === null || !info.isFile()) {
      throw usage(`--context ${shown} is not a file that can be read.`);
    }
    if (info.size === 0) throw usage(`--context ${shown} is empty.`);
    if (info.size > MAX_CONTEXT_FILE_BYTES) {
      throw usage(
        `--context ${shown} is ${kib(info.size)}; the limit is ${kib(MAX_CONTEXT_FILE_BYTES)} for one file. Give the part that matters.`,
      );
    }
    const bytes = await readFile(path.resolve(cwd, file));
    if (bytes.length > MAX_CONTEXT_FILE_BYTES) {
      throw usage(`--context ${shown} grew while it was being read; try again.`);
    }
    total += bytes.length;
    if (total > MAX_CONTEXT_TOTAL_BYTES) {
      throw usage(
        `The --context files together are over ${kib(MAX_CONTEXT_TOTAL_BYTES)}. Give fewer or smaller files.`,
      );
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw usage(`--context ${shown} is not UTF-8 text.`);
    }
    if (text.includes("\u0000"))
      throw usage(`--context ${shown} is not text (it contains NUL bytes).`);

    const base = labelOf(file);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    result.push({ label: count === 1 ? base : `${base} (${count})`, bytes: bytes.length, text });
  }
  return result;
}

/** A Markdown fence longer than any run of backticks inside, so the text cannot end its own block. */
function fenced(text: string): string {
  let longest = 0;
  for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${text.trimEnd()}\n${fence}`;
}

export function renderAnswers(answers: readonly Answer[]): string {
  const items = answers.map((item) => {
    const label = item.assumed ? "Answer (skipped; this is an assumption)" : "Answer";
    return `- Question: ${oneLine(item.question, 500)}\n  ${label}: ${oneLine(item.answer, 2_000)}`;
  });
  return `Questions the user was asked first, and their answers:\n\n${items.join("\n")}`;
}

/** The "context" of the authoring prompt: the interview answers, then each file; "none" when empty. */
export function renderContext(
  files: readonly ContextFile[],
  answers: readonly Answer[] = [],
): string {
  const parts: string[] = [];
  if (answers.length > 0) parts.push(renderAnswers(answers));
  for (const file of files) parts.push(`File \`${file.label}\`:\n\n${fenced(file.text)}`);
  return parts.length === 0 ? "none" : parts.join("\n\n");
}

/** Count the text actually sent, including fences, labels, JSON escapes and guidance headers. */
export function assertContextBudget(files: readonly ContextFile[], guidance = ""): void {
  const bytes =
    Buffer.byteLength(files.length === 0 ? "" : renderContext(files), "utf8") +
    Buffer.byteLength(guidance, "utf8");
  if (bytes > MAX_CONTEXT_TOTAL_BYTES) {
    throw usage(
      `Rendered --context files and examples guidance use ${kib(bytes)}; the combined limit is ${kib(MAX_CONTEXT_TOTAL_BYTES)}, including headers and escaping. Give fewer or smaller files or examples. Nothing was started.`,
    );
  }
}
