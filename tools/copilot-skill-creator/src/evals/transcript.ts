import type {
  ActivationVerdict,
  PermissionDecisionRecord,
  RunStatus,
  ToolEventRecord,
  TranscriptMessage,
} from "../runtime/copilot/types.ts";
import type { Arm, CaseKind } from "../schemas/run.ts";

/** Longest block of model or tool text shown in full; the complete stream is in events.jsonl. */
export const MAX_BLOCK_CHARS = 20_000;
const MAX_CELL_CHARS = 200;

export interface TranscriptInput {
  runId: string;
  evalId: string;
  caseKind: CaseKind;
  arm: Arm;
  trial: number;
  model: string;
  status: RunStatus;
  validForScoring: boolean;
  invalidReasons: readonly string[];
  verdict: ActivationVerdict;
  activationReason: string;
  /** Benchmark-relative directory and tree digest of this arm's skill, if any. */
  snapshot: { dir: string; sha256: string } | null;
  prompt: string;
  messages: readonly TranscriptMessage[];
  toolEvents: readonly ToolEventRecord[];
  permissionDecisions: readonly PermissionDecisionRecord[];
  finalAnswer: string | undefined;
}

/** A code fence longer than any run of backticks inside, so the text can never close it early. */
export function fence(text: string, info = "text"): string {
  let longest = 0;
  for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const mark = "`".repeat(Math.max(3, longest + 1));
  return `${mark}${info}\n${text}\n${mark}`;
}

function clip(text: string): string {
  if (text.length <= MAX_BLOCK_CHARS) return text;
  const hidden = text.length - MAX_BLOCK_CHARS;
  return `${text.slice(0, MAX_BLOCK_CHARS)}\n[\u2026 ${hidden} more characters not shown; events.jsonl has the full stream]`;
}

function cell(text: string | null): string {
  if (text === null || text === "") return "\u2013";
  const flat = text.replace(/\s+/g, " ").trim();
  const short = flat.length > MAX_CELL_CHARS ? `${flat.slice(0, MAX_CELL_CHARS)}\u2026` : flat;
  return short.replaceAll("|", "\\|").replaceAll("`", "'");
}

function plain(text: string): string {
  return text.replaceAll("`", "'");
}

function argumentsBlock(value: unknown): string {
  if (value === null || value === undefined) return "(no arguments)";
  const text = JSON.stringify(value, null, 2);
  return fence(clip(text ?? String(value)), "json");
}

interface TimelineEntry {
  at: number;
  /** A message sorts before a tool call that starts at the same instant. */
  rank: 0 | 1;
  index: number;
  markdown: string;
}

function toTime(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toolOutcome(event: ToolEventRecord): string {
  if (event.success === true) return "ok";
  if (event.success === false) return "failed";
  return "no result";
}

function toolEntry(event: ToolEventRecord, index: number): TimelineEntry {
  const lines = [
    `### ${event.startedAt} \u2014 tool \`${plain(event.tool)}\` (${toolOutcome(event)})`,
    "",
    argumentsBlock(event.arguments),
  ];
  if (event.error) lines.push("", `Error: ${plain(event.error)}`);
  if (event.resultPreview !== null) {
    lines.push("", "Result (preview):", "", fence(clip(event.resultPreview)));
  }
  return { at: toTime(event.startedAt), rank: 1, index, markdown: lines.join("\n") };
}

function messageEntry(message: TranscriptMessage, index: number): TimelineEntry {
  const markdown = [
    `### ${message.timestamp} \u2014 assistant`,
    "",
    fence(clip(message.content)),
  ].join("\n");
  return { at: toTime(message.timestamp), rank: 0, index, markdown };
}

function permissionTable(decisions: readonly PermissionDecisionRecord[]): string {
  if (decisions.length === 0) return "None were requested.";
  const rows = decisions.map(
    (d) =>
      `| ${d.at} | ${cell(d.kind)} | ${cell(d.target)} | ${d.decision === "approve-once" ? "approved" : "rejected"} | ${cell(d.reason)} |`,
  );
  return [
    "| Time | Kind | Target | Decision | Reason |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

/**
 * A readable account of one trial. Everything the model or a tool produced sits in a code fence,
 * so it cannot be mistaken for the report's own structure, and long blocks are cut. It is derived
 * from the run's events; `run.json` and `events.jsonl` remain the record.
 */
export function renderTranscript(input: TranscriptInput): string {
  const valid = input.validForScoring
    ? "yes"
    : `no \u2013 ${input.invalidReasons.map(plain).join("; ") || "unspecified"}`;
  const header = [
    `# Trial transcript: ${plain(input.runId)}`,
    "",
    "| | |",
    "| --- | --- |",
    `| Case | \`${plain(input.evalId)}\` (${input.caseKind}) |`,
    `| Arm | ${input.arm} |`,
    ...(input.snapshot === null
      ? []
      : [
          `| Skill snapshot | ${cell(input.snapshot.dir)} |`,
          `| Skill snapshot SHA-256 | ${cell(input.snapshot.sha256)} |`,
        ]),
    `| Trial | ${input.trial} |`,
    `| Model | ${cell(input.model)} |`,
    `| Run status | ${input.status} |`,
    `| Valid for scoring | ${cell(valid)} |`,
    `| Skill activation | ${input.verdict} \u2013 ${cell(input.activationReason)} |`,
  ];

  const entries: TimelineEntry[] = [];
  let index = 0;
  for (const message of input.messages) {
    if (message.role === "assistant") entries.push(messageEntry(message, index));
    index += 1;
  }
  for (const event of input.toolEvents) {
    entries.push(toolEntry(event, index));
    index += 1;
  }
  entries.sort((a, b) => a.at - b.at || a.rank - b.rank || a.index - b.index);

  const sections = [
    header.join("\n"),
    ["## Prompt", "", fence(clip(input.prompt))].join("\n"),
    [
      "## What happened",
      "",
      entries.length > 0 ? entries.map((e) => e.markdown).join("\n\n") : "Nothing was recorded.",
    ].join("\n"),
    ["## Permission decisions", "", permissionTable(input.permissionDecisions)].join("\n"),
    [
      "## Final answer",
      "",
      input.finalAnswer ? fence(clip(input.finalAnswer)) : "The run produced no final answer.",
    ].join("\n"),
  ];
  return `${sections.join("\n\n")}\n`;
}

const FINAL_ANSWER_HEADING = "## Final answer";

/**
 * The final answer a transcript shows, as `renderTranscript` wrote it (a cut answer keeps its
 * note). Fences are tracked, so the heading inside quoted text is never taken for the section.
 * Null when the run gave no answer, or the transcript has no complete answer section.
 */
export function parseFinalAnswer(transcript: string): string | null {
  const lines = transcript.split(/\r?\n/);
  let open: string | null = null;
  let heading = -1;
  for (const [index, line] of lines.entries()) {
    if (open !== null) {
      if (line === open) open = null;
      continue;
    }
    const opening = /^(`{3,})[^`]*$/.exec(line);
    if (opening?.[1]) open = opening[1];
    else if (line === FINAL_ANSWER_HEADING) heading = index;
  }
  if (heading < 0) return null;
  let start = heading + 1;
  while (start < lines.length && lines[start] === "") start += 1;
  const mark = /^(`{3,})[^`]*$/.exec(lines[start] ?? "")?.[1];
  if (!mark) return null;
  const end = lines.indexOf(mark, start + 1);
  return end < 0 ? null : lines.slice(start + 1, end).join("\n");
}
