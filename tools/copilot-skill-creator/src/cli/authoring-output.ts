import type { CopyScan } from "../authoring/copy-guard.ts";
import type { SkillCheck } from "../authoring/draft.ts";
import type { LoopResult } from "../authoring/loop.ts";
import type { AuthoringRun } from "../authoring/session.ts";
import { premium } from "../reporting/format.ts";
import { type ErrorCode, SkillforgeError } from "../utils/errors.ts";
import { oneLine, plural } from "../utils/text.ts";

const MAX_NOTE_ITEMS = 6;
const MAX_FAILURE_PROBLEMS = 8;
const MAX_RECORDED_LINES = 30;

/** Metadata only: never quote the matched private example or the candidate's matching text. */
export function copyGuardWarnings(scan: CopyScan): string[] {
  const warnings = scan.hits.map(
    (hit) =>
      `Possible example copying: ${oneLine(hit.file, 200)}, example ${oneLine(hit.exampleId, 64)} (${hit.verdict}), ${hit.matchedWords} consecutive words at UTF-16 offsets ${hit.positions.fileStart}-${hit.positions.fileEnd}. Review the file; this is a heuristic warning, not proof.`,
  );
  if (scan.truncated) {
    warnings.push(
      "Example copy scan is incomplete: the 100-hit cap was reached; further hits are omitted.",
    );
  }
  for (const limitation of scan.limitations) {
    warnings.push(
      `Example copy scan is incomplete: ${limitation.file === null ? "candidate tree" : oneLine(limitation.file, 200)} (${limitation.reason}). No clean result is claimed.`,
    );
  }
  return warnings;
}

/** A few file names or actions, each quoted and cut to one line, and how many more there were. */
export function listed(items: readonly string[], shown = MAX_NOTE_ITEMS): string {
  const head = items
    .slice(0, shown)
    .map((item) => `\`${oneLine(item, 120)}\``)
    .join(", ");
  return items.length > shown ? `${head}, and ${items.length - shown} more` : head;
}

export function spentText(usage: ReturnType<AuthoringRun["usage"]>): string {
  return `${plural(usage.sessions, "session")}, ${premium(usage.premiumRequests)} premium requests${
    usage.unreported > 0 ? ` (${usage.unreported} reported no usage)` : ""
  }`;
}

/** What the model did in the chosen attempt that the person should know about, in plain sentences. */
export function attemptNotes(loop: LoopResult<SkillCheck>): string[] {
  const notes: string[] = [];
  const work = loop.chosen?.value.work;
  if (work && work.droppedToolSide.length > 0) {
    notes.push(
      `The model wrote ${plural(work.droppedToolSide.length, "file")} that belong to testing, not to the skill, inside the skill folder. They were left out: ${listed(work.droppedToolSide)}.`,
    );
  }
  if (work && work.stray.length > 0) {
    notes.push(
      `The model wrote ${plural(work.stray.length, "file")} outside the skill folder. They were left out: ${listed(work.stray)}.`,
    );
  }
  if (work && work.writtenElsewhere.length > 0) {
    notes.push(
      `The model wrote ${plural(work.writtenElsewhere.length, "file")} outside its working directory, where nothing is kept: ${listed(work.writtenElsewhere)}.`,
    );
  }
  if (work && work.rejected.length > 0) {
    notes.push(
      `The sandbox refused ${plural(work.rejected.length, "action")} the model tried: ${listed(work.rejected)}.`,
    );
  }
  if (loop.stoppedBy) {
    notes.push(
      `A repair session failed, so the earlier attempt was used: ${oneLine(loop.stoppedBy.message, 300)}`,
    );
  }
  return notes;
}

/** A note the model left, such as assumptions.md, as indented lines, each cut to one line. */
export function recordedLines(text: string | null, absent: string): string[] {
  if (text === null) return [`  (${absent})`];
  const lines = text
    .split(/\r?\n/)
    .map((line) => oneLine(line, 600))
    .filter((line) => line.length > 0);
  const shown = lines.slice(0, MAX_RECORDED_LINES).map((line) => `  ${line}`);
  if (lines.length > shown.length) {
    shown.push(`  ...and ${lines.length - shown.length} more lines in the record.`);
  }
  return shown;
}

/** The error for a loop that ended without a usable attempt: how close it got, and where the record is. */
export function noUsableAttempt(
  what: string,
  code: ErrorCode,
  loop: LoopResult<unknown>,
  run: AuthoringRun,
): SkillforgeError {
  const closest = loop.closest;
  const lines = (closest?.problems ?? [])
    .slice(0, MAX_FAILURE_PROBLEMS)
    .map((problem) => `  - ${problem}`);
  const more =
    closest && closest.problems.length > lines.length
      ? `\n  ...and ${closest.problems.length - lines.length} more.`
      : "";
  const stopped = loop.stoppedBy
    ? ` A repair session then failed: ${oneLine(loop.stoppedBy.message, 300)}`
    : "";
  return new SkillforgeError(
    code,
    `No attempt produced a usable ${what} (${plural(loop.attempts.length, "attempt")}). Nothing was written.${stopped}\n` +
      (lines.length > 0 ? `The closest attempt still had:\n${lines.join("\n")}${more}\n` : "") +
      `Authoring used ${spentText(run.usage())}.\n` +
      `The record, with every prompt and file, is in ${run.dir}. Where the model gave a final answer, ` +
      "the session's answer.md is its own account of what it did.",
  );
}
