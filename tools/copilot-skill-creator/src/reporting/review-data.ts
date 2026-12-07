import { lstat, open, readFile } from "node:fs/promises";
import path from "node:path";
import { type LoadedBenchmark, recordedTrialPaths } from "../evals/artifacts.ts";
import { type Analysis, analyzeRecordedBenchmark } from "../improve/analysis.ts";
import {
  checkFeedback,
  FEEDBACK_FILE,
  type Feedback,
  MAX_FEEDBACK_BYTES,
} from "../schemas/feedback.ts";
import type { Verdicts } from "../schemas/verdicts.ts";
import { diffTrees, type TreeDiff } from "../skills/diff.ts";
import { parseSkillMd } from "../skills/frontmatter.ts";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { canonicalize, resolveInside, samePath } from "../utils/paths.ts";
import { redactText } from "../utils/redact.ts";
import { loadReviewOutputs, loadSavedVerdicts, type ReviewOutput } from "./verdicts.ts";

/** The most of one text file a preview shows; the saved copy has the rest. */
export const MAX_PREVIEW_BYTES = 64 * 1024;
/** An image larger than this is linked, not embedded. */
export const MAX_IMAGE_PREVIEW_BYTES = 512 * 1024;
/** The most the previews of one report read from disk, so a huge benchmark stays quick to report. */
export const MAX_PREVIEW_READ_BYTES = 16 * 1024 * 1024;

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export type PreviewFormat = "json" | "markdown" | "text";

export type OutputPreview =
  | {
      kind: "text";
      format: PreviewFormat;
      /** Redacted, and cut at `MAX_PREVIEW_BYTES` when `truncated`. */
      text: string;
      truncated: boolean;
      /** For JSON: whether the whole file parses. Null for other formats, or a cut file. */
      validJson: boolean | null;
    }
  | { kind: "image"; mime: string; base64: string }
  | { kind: "none"; reason: string };

export interface SkillVersion {
  name: string;
  description: string | null;
}

/** The earlier version a benchmark compared with, against the one it tested. */
export interface VersionComparison {
  before: SkillVersion & { snapshotId: string | null };
  after: SkillVersion;
  diff: TreeDiff;
}

export interface ReviewData {
  /** By run id, then by output path as run.json records it. */
  previews: Map<string, Map<string, OutputPreview>>;
  versions: VersionComparison | null;
  analysis: Analysis | null;
  /** The benchmark folder's feedback.json, when it has one for this benchmark. */
  feedback: Feedback | null;
  /** Full recorded answers and their digests, independent of previews. */
  outputs?: readonly ReviewOutput[];
  /** Only a fully validated, reconciled saved record; invalid records become a visible note. */
  verdicts?: Verdicts | null;
  /** What could not be loaded, for the page to say. */
  notes: string[];
}

const none = (reason: string): OutputPreview => ({ kind: "none", reason });

/** UTF-8 text, or null for anything else. A cut file may end in part of a character. */
function decodeText(bytes: Uint8Array, cut: boolean): string | null {
  if (bytes.includes(0)) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let drop = 0; drop <= (cut ? 3 : 0); drop += 1) {
    try {
      return decoder.decode(bytes.subarray(0, bytes.length - drop));
    } catch {
      // Try again without the last bytes, which may be a character the cut split.
    }
  }
  return null;
}

function formatOf(file: string): PreviewFormat {
  const extension = path.extname(file).toLowerCase();
  if (extension === ".json") return "json";
  if (extension === ".md" || extension === ".markdown") return "markdown";
  return "text";
}

async function readStart(file: string, size: number): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const length = Math.min(size, MAX_PREVIEW_BYTES);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = length > 0 ? await handle.read(buffer, 0, length, 0) : { bytesRead: 0 };
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function previewOf(
  outputsDir: string,
  relativePath: string,
  budget: { left: number },
): Promise<OutputPreview> {
  let file: string;
  try {
    file = await resolveInside(outputsDir, relativePath);
  } catch {
    return none("its path is not one this report opens");
  }
  const info = await lstat(file).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (info === null) return none("the saved copy is missing");
  if (!info.isFile()) return none("the saved copy is not a regular file, so it is not read");

  const mime = IMAGE_TYPES[path.extname(relativePath).toLowerCase()];
  if (mime !== undefined) {
    if (info.size > MAX_IMAGE_PREVIEW_BYTES) {
      return none(`the image is over ${MAX_IMAGE_PREVIEW_BYTES / 1024} KiB, too large to embed`);
    }
    if (info.size > budget.left) return none("this report has read as much as it previews");
    budget.left -= info.size;
    return { kind: "image", mime, base64: (await readFile(file)).toString("base64") };
  }

  const reading = Math.min(info.size, MAX_PREVIEW_BYTES);
  if (reading > budget.left) return none("this report has read as much as it previews");
  budget.left -= reading;
  const bytes = await readStart(file, info.size);
  const truncated = info.size > bytes.length;
  const text = decodeText(bytes, truncated);
  if (text === null) return none("it is not UTF-8 text");
  const format = formatOf(relativePath);
  let validJson: boolean | null = null;
  if (format === "json" && !truncated) {
    try {
      JSON.parse(text);
      validJson = true;
    } catch {
      validJson = false;
    }
  }
  return { kind: "text", format, text: redactText(text), truncated, validJson };
}

async function loadPreviews(
  loaded: LoadedBenchmark,
): Promise<Map<string, Map<string, OutputPreview>>> {
  const budget = { left: MAX_PREVIEW_READ_BYTES };
  const previews = new Map<string, Map<string, OutputPreview>>();
  for (const { run } of loaded.trials) {
    const saved = run.outputs.filter((output) => output.saved);
    if (saved.length === 0) continue;
    const outputsDir = recordedTrialPaths(loaded.dir, run).outputsDir;
    const folder = await lstat(outputsDir).catch(() => null);
    const byPath = new Map<string, OutputPreview>();
    for (const output of saved) {
      byPath.set(
        output.path,
        folder?.isDirectory()
          ? await previewOf(outputsDir, output.path, budget)
          : none("the trial's outputs folder is missing or is not a folder"),
      );
    }
    previews.set(run.runId, byPath);
  }
  return previews;
}

/** The skill's name and description as its SKILL.md in `dir` gives them. */
export async function versionOf(dir: string, name: string): Promise<SkillVersion> {
  const file = path.join(dir, "SKILL.md");
  if (!samePath(file, await canonicalize(file)) || !(await lstat(file)).isFile()) {
    throw new SkillforgeError("LINK_REFUSED", `Not a plain snapshot file: ${file}`);
  }
  const text = await readFile(file, "utf8");
  const description = parseSkillMd(text).frontmatter?.description;
  return { name, description: typeof description === "string" ? description : null };
}

async function loadVersions(loaded: LoadedBenchmark): Promise<VersionComparison | null> {
  const { skill, baseline } = loaded.manifest;
  if (baseline === null || baseline === undefined) return null;
  const beforeDir = path.join(loaded.dir, baseline.snapshotDir, baseline.name);
  const afterDir = path.join(loaded.dir, skill.snapshotDir, skill.name);
  // walkTree allows an explicitly supplied root to be a link. These are recorded snapshots,
  // not user-supplied roots: verify both before letting the diff walk either.
  const before = await versionOf(beforeDir, baseline.name);
  const after = await versionOf(afterDir, skill.name);
  return {
    before: { ...before, snapshotId: baseline.storeSnapshotId },
    after,
    diff: await diffTrees(beforeDir, afterDir),
  };
}

/**
 * The benchmark folder's feedback.json: null when there is none. One that cannot be used is
 * reported in `notes` and left alone; the page then starts with every case unreviewed.
 */
async function loadFeedback(loaded: LoadedBenchmark, notes: string[]): Promise<Feedback | null> {
  const file = path.join(loaded.dir, FEEDBACK_FILE);
  const info = await lstat(file).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (info === null) return null;
  const problem = (why: string) => {
    notes.push(`${FEEDBACK_FILE} in this folder is not shown: ${why}.`);
    return null;
  };
  if (!info.isFile()) return problem("it is not a regular file");
  if (info.size > MAX_FEEDBACK_BYTES) return problem("it is larger than 1 MiB");
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    return problem(`it is not valid JSON (${errorMessage(error)})`);
  }
  const checked = checkFeedback(parsed);
  if (checked.feedback === null) return problem(checked.problem);
  if (checked.feedback.benchmarkId !== loaded.manifest.benchmarkId) {
    return problem(`it is the review of another benchmark, ${checked.feedback.benchmarkId}`);
  }
  return checked.feedback;
}

/**
 * What the review page shows beyond the summary: previews of the files the trials wrote, the
 * difference from the earlier version, why cases fell short, and the review so far. Each part
 * that cannot be read becomes a note, so the report is still written.
 */
export async function loadReviewData(loaded: LoadedBenchmark): Promise<ReviewData> {
  const notes: string[] = [];
  const attempt = async <T>(what: string, load: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await load();
    } catch (error) {
      notes.push(`${what} could not be read: ${errorMessage(error)}`);
      return fallback;
    }
  };
  const previews = await attempt("The saved output files", () => loadPreviews(loaded), new Map());
  const versions = await attempt(
    "The difference from the earlier version",
    () => loadVersions(loaded),
    null,
  );
  const analysis = await attempt(
    "The analysis of the cases that fell short",
    () => analyzeRecordedBenchmark(loaded),
    null,
  );
  const feedback = await attempt(FEEDBACK_FILE, () => loadFeedback(loaded, notes), null);
  const outputs = await attempt(
    "The complete recorded answers for per-output verdicts",
    () => loadReviewOutputs(loaded),
    null,
  );
  if (outputs === null) return { previews, versions, analysis, feedback, notes };
  const saved = await attempt("verdicts.json", () => loadSavedVerdicts(loaded, outputs), null);
  return {
    previews,
    versions,
    analysis,
    feedback,
    outputs,
    verdicts: saved?.record ?? null,
    notes,
  };
}
