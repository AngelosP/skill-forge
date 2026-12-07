import type { Example, ExampleVerdict } from "../schemas/examples.ts";
import { isToolSidePath } from "../skills/validator.ts";
import { errorCode, SkillforgeError } from "../utils/errors.ts";
import { readTextLimited, walkTree } from "../utils/fs-safe.ts";

export const MIN_COPIED_WORDS = 12;
export const MAX_COPY_HITS = 100;
export const MAX_COPY_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_COPY_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_COPY_FILES = 1000;

const EXPECTED_FS_ERRORS: ReadonlySet<string> = new Set([
  "EACCES",
  "EPERM",
  "ENOENT",
  "ENOTDIR",
  "EISDIR",
  "ELOOP",
  "EIO",
  "EBUSY",
  "EMFILE",
  "ENFILE",
  "ENAMETOOLONG",
  "ESTALE",
  "ENODEV",
  "ENXIO",
]);
const WALK_REFUSALS: ReadonlySet<string> = new Set([
  "NOT_FOUND",
  "LINK_REFUSED",
  "OUTPUT_TOO_LARGE",
]);

function unreadable(error: unknown): null {
  if (EXPECTED_FS_ERRORS.has(errorCode(error) ?? "")) return null;
  throw error;
}

export interface CopyMatch {
  exampleId: string;
  verdict: ExampleVerdict;
  matchedWords: number;
  /** Zero-based UTF-16 offsets, inclusive start and exclusive end, in the original strings. */
  positions: {
    fileStart: number;
    fileEnd: number;
    exampleStart: number;
    exampleEnd: number;
  };
}

export interface CopyMatches {
  hits: CopyMatch[];
  /** At least one further hit was omitted by the deterministic hit cap. */
  truncated: boolean;
}

export interface CopyScan {
  hits: Array<CopyMatch & { file: string }>;
  truncated: boolean;
  complete: boolean;
  scannedFiles: number;
  limitations: Array<{
    file: string | null;
    reason: "tree-refused" | "file-too-large" | "not-utf8-text" | "unreadable";
  }>;
}

type OutputExample = Pick<Example, "id" | "verdict" | "output">;
interface Word {
  value: string;
  start: number;
  end: number;
}

function words(text: string): Word[] {
  return [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)].map((match) => ({
    value: match[0].normalize("NFC").toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function key(tokens: readonly Word[], start: number): string {
  return tokens
    .slice(start, start + MIN_COPIED_WORDS)
    .map((word) => word.value)
    .join("\u0000");
}

type Anchor = Omit<CopyMatch, "matchedWords" | "positions"> & { start: number; end: number };

/** Build once for all candidate files; only output words participate, never tasks or notes. */
function indexExamples(examples: readonly OutputExample[]): Map<string, Anchor[]> {
  const index = new Map<string, Anchor[]>();
  for (const example of examples) {
    const tokens = words(example.output);
    for (let start = 0; start + MIN_COPIED_WORDS <= tokens.length; start += 1) {
      const first = tokens[start];
      const last = tokens[start + MIN_COPIED_WORDS - 1];
      if (!first || !last) continue;
      const sequence = key(tokens, start);
      const anchors = index.get(sequence) ?? [];
      anchors.push({
        exampleId: example.id,
        verdict: example.verdict,
        start: first.start,
        end: last.end,
      });
      index.set(sequence, anchors);
    }
  }
  return index;
}

function matchText(
  text: string,
  index: ReadonlyMap<string, readonly Anchor[]>,
  cap: number,
): CopyMatches {
  const hits: CopyMatch[] = [];
  const tokens = words(text);
  for (let start = 0; start + MIN_COPIED_WORDS <= tokens.length; start += 1) {
    const first = tokens[start];
    const last = tokens[start + MIN_COPIED_WORDS - 1];
    if (!first || !last) continue;
    for (const anchor of index.get(key(tokens, start)) ?? []) {
      if (hits.length >= cap) return { hits, truncated: true };
      hits.push({
        exampleId: anchor.exampleId,
        verdict: anchor.verdict,
        matchedWords: MIN_COPIED_WORDS,
        positions: {
          fileStart: first.start,
          fileEnd: last.end,
          exampleStart: anchor.start,
          exampleEnd: anchor.end,
        },
      });
    }
  }
  return { hits, truncated: false };
}

/** Pure matching, ordered by candidate offset, example order, then example offset. */
export function findCopiedPassages(text: string, examples: readonly OutputExample[]): CopyMatches {
  return matchText(text, indexExamples(examples), MAX_COPY_HITS);
}

/** Scan every extension outside evals/. A refused or partial scan is never reported as clean. */
export async function scanCopiedPassages(
  skillDir: string,
  examples: readonly OutputExample[],
): Promise<CopyScan> {
  const result: CopyScan = {
    hits: [],
    truncated: false,
    complete: true,
    scannedFiles: 0,
    limitations: [],
  };
  const walked = await walkTree(skillDir, {
    exclude: isToolSidePath,
    maxFiles: MAX_COPY_FILES,
    maxTotalBytes: MAX_COPY_TOTAL_BYTES,
  }).catch((error: unknown) => {
    if (error instanceof SkillforgeError && WALK_REFUSALS.has(error.code)) return null;
    return unreadable(error);
  });
  if (walked === null) {
    result.limitations.push({ file: null, reason: "tree-refused" });
    result.complete = false;
    return result;
  }
  const index = indexExamples(examples);
  for (const file of walked.files) {
    if (file.bytes > MAX_COPY_FILE_BYTES) {
      result.limitations.push({ file: file.relativePath, reason: "file-too-large" });
      continue;
    }
    const read = await readTextLimited(file.absolutePath, MAX_COPY_FILE_BYTES).catch(unreadable);
    if (read === null) {
      result.limitations.push({ file: file.relativePath, reason: "unreadable" });
      continue;
    }
    if (read.truncated) {
      result.limitations.push({ file: file.relativePath, reason: "file-too-large" });
      continue;
    }
    // The shared reader replaces invalid UTF-8. Conservatively disclose U+FFFD as unscanned too.
    if (read.text.includes("\u0000") || read.text.includes("\uFFFD")) {
      result.limitations.push({ file: file.relativePath, reason: "not-utf8-text" });
      continue;
    }
    const matched = matchText(read.text, index, MAX_COPY_HITS - result.hits.length);
    result.scannedFiles += 1;
    result.hits.push(...matched.hits.map((hit) => ({ file: file.relativePath, ...hit })));
    if (matched.truncated) {
      result.truncated = true;
      break;
    }
  }
  result.complete = !result.truncated && result.limitations.length === 0;
  return result;
}
