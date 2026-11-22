import { readFile } from "node:fs/promises";
import { type TreeFile, walkTree } from "../utils/fs-safe.ts";
import { sha256File } from "../utils/hash.ts";
import { clip, plural, showControls } from "../utils/text.ts";
import { isToolSidePath } from "./validator.ts";

/** One line of a line-by-line comparison; `a` and `b` are 1-based line numbers in each text. */
export type LineOp =
  | { kind: "same"; text: string; a: number; b: number }
  | { kind: "del"; text: string; a: number }
  | { kind: "add"; text: string; b: number };

export interface Hunk {
  aStart: number;
  aLen: number;
  bStart: number;
  bLen: number;
  ops: LineOp[];
}

export type Eol = "lf" | "crlf" | "mixed" | "none";

export interface SplitText {
  lines: string[];
  finalNewline: boolean;
  eol: Eol;
  bom: boolean;
}

export type ContentDiff =
  | { kind: "text"; added: number; removed: number; hunks: Hunk[]; notes: string[] }
  | { kind: "binary" }
  | { kind: "too-large" };

export interface FileSide {
  sha256: string;
  bytes: number;
}

export interface FileChange {
  /** Forward-slash path relative to both roots. */
  path: string;
  status: "added" | "removed" | "modified";
  /** True for files the tool keeps away from the model, such as `evals/`. */
  toolSide: boolean;
  before: FileSide | null;
  after: FileSide | null;
  content: ContentDiff;
}

export interface TreeDiff {
  before: string;
  after: string;
  identical: boolean;
  counts: { added: number; removed: number; modified: number; unchanged: number };
  changes: FileChange[];
}

export interface DiffOptions {
  /** A file larger than this on either side is not compared line by line. */
  maxTextBytes?: number;
  /** Largest line-by-line comparison (changed lines before times changed lines after). */
  maxCells?: number;
}

const DEFAULT_MAX_TEXT_BYTES = 256 * 1024;
const DEFAULT_MAX_CELLS = 4_000_000;
const MAX_LINE_CHARS = 500;
const BOM = "\uFEFF";

/** Splits text into lines without their endings, and records what the line view would hide. */
export function splitText(text: string): SplitText {
  const bom = text.startsWith(BOM);
  const body = bom ? text.slice(BOM.length) : text;
  if (body === "") return { lines: [], finalNewline: false, eol: "none", bom };
  const pieces = body.split("\n");
  const finalNewline = body.endsWith("\n");
  let lf = 0;
  let crlf = 0;
  const lines: string[] = [];
  for (const [index, piece] of pieces.entries()) {
    const ended = index < pieces.length - 1;
    if (!ended) {
      if (!finalNewline) lines.push(piece);
      continue;
    }
    if (piece.endsWith("\r")) {
      crlf += 1;
      lines.push(piece.slice(0, -1));
    } else {
      lf += 1;
      lines.push(piece);
    }
  }
  const eol: Eol =
    lf === 0 && crlf === 0 ? "none" : crlf === 0 ? "lf" : lf === 0 ? "crlf" : "mixed";
  return { lines, finalNewline, eol, bom };
}

/**
 * Longest-common-subsequence comparison of two line lists. Lines shared at the start and the end
 * are set aside first; returns null when what remains would need more than `maxCells` steps.
 */
export function diffLines(
  before: readonly string[],
  after: readonly string[],
  maxCells = DEFAULT_MAX_CELLS,
): LineOp[] | null {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const n = a.length;
  const m = b.length;
  if (n * m > maxCells) return null;

  // table[i * width + j] is the length of the longest common run of a[i..] and b[j..].
  const width = m + 1;
  const table = new Uint32Array(n > 0 && m > 0 ? (n + 1) * width : 0);
  const at = (i: number, j: number): number => table[i * width + j] ?? 0;
  for (let i = n - 1; i >= 0 && m > 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const ops: LineOp[] = [];
  for (let k = 0; k < head; k += 1) {
    ops.push({ kind: "same", text: before[k] ?? "", a: k + 1, b: k + 1 });
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const left = a[i] ?? "";
    if (left === b[j]) {
      ops.push({ kind: "same", text: left, a: head + i + 1, b: head + j + 1 });
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      ops.push({ kind: "del", text: left, a: head + i + 1 });
      i += 1;
    } else {
      ops.push({ kind: "add", text: b[j] ?? "", b: head + j + 1 });
      j += 1;
    }
  }
  for (; i < n; i += 1) ops.push({ kind: "del", text: a[i] ?? "", a: head + i + 1 });
  for (; j < m; j += 1) ops.push({ kind: "add", text: b[j] ?? "", b: head + j + 1 });
  for (let k = 0; k < tail; k += 1) {
    const ai = before.length - tail + k;
    const bi = after.length - tail + k;
    ops.push({ kind: "same", text: before[ai] ?? "", a: ai + 1, b: bi + 1 });
  }
  return ops;
}

/** Groups changed lines with `context` unchanged lines around them, joining groups that touch. */
export function hunks(ops: readonly LineOp[], context = 3): Hunk[] {
  const ranges: Array<{ start: number; end: number }> = [];
  for (const [index, op] of ops.entries()) {
    if (op.kind === "same") continue;
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length - 1, index + context);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }
  const result: Hunk[] = [];
  let aSeen = 0;
  let bSeen = 0;
  let cursor = 0;
  for (const { start, end } of ranges) {
    for (; cursor < start; cursor += 1) {
      const op = ops[cursor];
      if (op?.kind !== "add") aSeen += 1;
      if (op?.kind !== "del") bSeen += 1;
    }
    const slice = ops.slice(start, end + 1);
    const aLen = slice.filter((op) => op.kind !== "add").length;
    const bLen = slice.filter((op) => op.kind !== "del").length;
    result.push({
      aStart: aLen > 0 ? aSeen + 1 : aSeen,
      aLen,
      bStart: bLen > 0 ? bSeen + 1 : bSeen,
      bLen,
      ops: slice,
    });
  }
  return result;
}

/** The `@@ -a,b +c,d @@` line of a unified diff; a length of one is left out. */
export function hunkHeader(hunk: Hunk): string {
  const range = (start: number, length: number): string =>
    length === 1 ? `${start}` : `${start},${length}`;
  return `@@ -${range(hunk.aStart, hunk.aLen)} +${range(hunk.bStart, hunk.bLen)} @@`;
}

const EOL_LABEL: Record<Eol, string> = { lf: "LF", crlf: "CRLF", mixed: "mixed", none: "none" };

function decode(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

async function readSide(
  file: TreeFile | undefined,
  maxTextBytes: number,
): Promise<string | "binary" | "too-large"> {
  if (!file) return "";
  if (file.bytes > maxTextBytes) return "too-large";
  const bytes = await readFile(file.absolutePath);
  if (bytes.length > maxTextBytes) return "too-large";
  return decode(bytes) ?? "binary";
}

function textNotes(before: SplitText, after: SplitText): string[] {
  const notes: string[] = [];
  if (before.eol !== "none" && after.eol !== "none" && before.eol !== after.eol) {
    notes.push(`line endings: ${EOL_LABEL[before.eol]} -> ${EOL_LABEL[after.eol]}`);
  }
  if (
    before.lines.length > 0 &&
    after.lines.length > 0 &&
    before.finalNewline !== after.finalNewline
  ) {
    notes.push(`the final newline was ${after.finalNewline ? "added" : "removed"}`);
  }
  if (before.bom !== after.bom) {
    notes.push(`the byte-order mark was ${after.bom ? "added" : "removed"}`);
  }
  return notes;
}

async function compareContent(
  before: TreeFile | undefined,
  after: TreeFile | undefined,
  options: Required<DiffOptions>,
): Promise<ContentDiff> {
  const left = await readSide(before, options.maxTextBytes);
  const right = await readSide(after, options.maxTextBytes);
  if (left === "too-large" || right === "too-large") return { kind: "too-large" };
  if (left === "binary" || right === "binary") return { kind: "binary" };
  const a = splitText(left);
  const b = splitText(right);
  const ops = diffLines(a.lines, b.lines, options.maxCells);
  if (!ops) return { kind: "too-large" };
  const notes = before && after ? textNotes(a, b) : [];
  const found = hunks(ops);
  if (found.length === 0 && notes.length === 0) {
    notes.push("the bytes differ, but not in a way this line view shows");
  }
  return {
    kind: "text",
    added: ops.filter((op) => op.kind === "add").length,
    removed: ops.filter((op) => op.kind === "del").length,
    hunks: found,
    notes,
  };
}

/**
 * Compares every file of two folders, `evals/` included, by content hash, and line by line where
 * both sides are text. Links inside either folder are refused, as everywhere else in the tool.
 */
export async function diffTrees(
  before: string,
  after: string,
  options: DiffOptions = {},
): Promise<TreeDiff> {
  const settings: Required<DiffOptions> = {
    maxTextBytes: options.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES,
    maxCells: options.maxCells ?? DEFAULT_MAX_CELLS,
  };
  const left = await walkTree(before);
  const right = await walkTree(after);
  const leftFiles = new Map(left.files.map((file) => [file.relativePath, file]));
  const rightFiles = new Map(right.files.map((file) => [file.relativePath, file]));
  const paths = [...new Set([...leftFiles.keys(), ...rightFiles.keys()])].sort((x, y) =>
    x < y ? -1 : x > y ? 1 : 0,
  );
  const counts = { added: 0, removed: 0, modified: 0, unchanged: 0 };
  const changes: FileChange[] = [];
  for (const relative of paths) {
    const a = leftFiles.get(relative);
    const b = rightFiles.get(relative);
    const beforeSide = a ? { sha256: await sha256File(a.absolutePath), bytes: a.bytes } : null;
    const afterSide = b ? { sha256: await sha256File(b.absolutePath), bytes: b.bytes } : null;
    if (beforeSide && afterSide && beforeSide.sha256 === afterSide.sha256) {
      counts.unchanged += 1;
      continue;
    }
    const status = !beforeSide ? "added" : !afterSide ? "removed" : "modified";
    counts[status] += 1;
    changes.push({
      path: relative,
      status,
      toolSide: isToolSidePath(relative),
      before: beforeSide,
      after: afterSide,
      content: await compareContent(a, b, settings),
    });
  }
  return {
    before: left.root,
    after: right.root,
    identical: changes.length === 0,
    counts,
    changes,
  };
}

/** One sentence: how many files changed and how. */
export function diffSummary(diff: TreeDiff): string {
  const { added, removed, modified, unchanged } = diff.counts;
  if (diff.identical) return `No differences (${plural(unchanged, "file")}).`;
  const parts = [
    added > 0 ? `${added} added` : "",
    removed > 0 ? `${removed} removed` : "",
    modified > 0 ? `${modified} modified` : "",
  ].filter((part) => part !== "");
  const rest = unchanged > 0 ? `; ${unchanged} unchanged` : "";
  return `${plural(diff.changes.length, "file")} changed: ${parts.join(", ")}${rest}.`;
}

function safe(text: string): string {
  return clip(showControls(text), MAX_LINE_CHARS);
}

const STATUS_LETTER = { added: "A", removed: "D", modified: "M" } as const;

/** One line per changed file: status letter, path, line counts and what kind of file it is. */
export function diffStatLines(diff: TreeDiff): string[] {
  return diff.changes.map((change) => {
    const { content } = change;
    let detail = "";
    if (content.kind === "binary") detail = "  (binary)";
    else if (content.kind === "too-large") detail = "  (too large to compare)";
    else {
      const counts = [
        content.added > 0 ? `+${content.added}` : "",
        content.removed > 0 ? `-${content.removed}` : "",
      ].filter((part) => part !== "");
      detail =
        counts.length > 0 ? `  ${counts.join(" ")}` : `  (${content.notes.map(safe).join("; ")})`;
    }
    const side = change.toolSide ? "  (evals: never shown to the model)" : "";
    return `  ${STATUS_LETTER[change.status]} ${safe(change.path)}${detail}${side}`;
  });
}

const OP_PREFIX = { same: " ", del: "-", add: "+" } as const;

/** A unified diff of every change, cut after `maxLines` lines; `hidden` counts what was cut. */
export function diffPatchLines(
  diff: TreeDiff,
  maxLines = 400,
): { lines: string[]; hidden: number } {
  const all: string[] = [];
  for (const change of diff.changes) {
    const name = safe(change.path);
    all.push(change.before ? `--- a/${name}` : "--- /dev/null");
    all.push(change.after ? `+++ b/${name}` : "+++ /dev/null");
    const { content } = change;
    if (content.kind === "binary") {
      all.push("(binary: not compared line by line)");
      continue;
    }
    if (content.kind === "too-large") {
      all.push("(too large to compare line by line)");
      continue;
    }
    for (const hunk of content.hunks) {
      all.push(hunkHeader(hunk));
      for (const op of hunk.ops) all.push(`${OP_PREFIX[op.kind]}${safe(op.text)}`);
    }
    for (const note of content.notes) all.push(`(${safe(note)})`);
  }
  const lines = all.slice(0, Math.max(0, maxLines));
  return { lines, hidden: all.length - lines.length };
}
