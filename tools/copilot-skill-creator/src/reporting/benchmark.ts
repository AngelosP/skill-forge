import path from "node:path";
import {
  type ArmComparison,
  type BenchmarkSummary,
  type ExecutionSummary,
  summarizeBenchmark,
} from "../evals/analytics.ts";
import {
  BENCHMARK_JSON,
  BENCHMARK_MD,
  type LoadedBenchmark,
  REVIEW_HTML,
  readBenchmark,
  readTrialTranscript,
  type TranscriptText,
} from "../evals/artifacts.ts";
import { writeDerivedFile } from "../utils/fs-safe.ts";
import { archiveSummary } from "./archive.ts";
import { comparisonText } from "./comparison.ts";
import { armLabel, shortHash } from "./format.ts";
import { renderHtml } from "./html.ts";
import { renderHtml as renderArchiveHtml } from "./html-v1.ts";
import { type ReportNotes, renderMarkdown } from "./markdown.ts";
import { loadReviewData } from "./review-data.ts";

/** The most of one trial's transcript that the HTML report embeds. */
export const MAX_TRANSCRIPT_BYTES = 64 * 1024;

type ReportComparison = ArmComparison & {
  armLabels?: Record<"with_skill" | "previous_skill", string>;
  pairedTally?: string;
};

/** The version comparison carries display text as well as counts in both JSON reports. */
export interface ReportSummary extends BenchmarkSummary {
  baseline?: NonNullable<BenchmarkSummary["baseline"]> & { shortHash?: string };
  execution: (ExecutionSummary & { comparison: ReportComparison | null }) | null;
}

/** `benchmark.json`: the summary, plus what the folder scan found that the summary cannot know. */
export interface BenchmarkReport extends ReportSummary {
  artifacts: {
    /** Trial folders that started but never wrote a `run.json`, so are not counted. */
    interruptedTrials: readonly string[];
    warnings: readonly string[];
  };
}

export interface ReportFiles {
  json: string;
  markdown: string;
  html: string;
}

export interface FinalizeOptions {
  /** The clock for `generatedAt`; tests pass a fixed one so the files are reproducible. */
  now?: () => Date;
  /** The folder as `readBenchmark` read it, when the caller already has it. */
  loaded?: LoadedBenchmark;
}

export interface FinalizedBenchmark {
  runDir: string;
  summary: ReportSummary;
  documentSummary: ReportSummary | ReturnType<typeof archiveSummary>;
  notes: ReportNotes;
  files: ReportFiles;
}

function withVersionDetails(summary: BenchmarkSummary): ReportSummary {
  const {
    baseline,
    execution,
    settings: { arms },
  } = summary;
  if (baseline === undefined) return summary;
  const comparison = execution?.comparison;
  return {
    ...summary,
    baseline: { ...baseline, shortHash: shortHash(baseline.snapshotSha256) },
    execution:
      execution && comparison?.referenceArm === "previous_skill"
        ? {
            ...execution,
            comparison: {
              ...comparison,
              armLabels: {
                with_skill: armLabel("with_skill", arms),
                previous_skill: armLabel("previous_skill", arms),
              },
              pairedTally: comparisonText(comparison).tally,
            },
          }
        : execution,
  };
}

/**
 * Builds the three derived reports for a benchmark folder from its recorded artifacts alone, so
 * running it again after the fact (or after a crash) gives the same result. All three are
 * rendered before any is written, and each is then replaced whole.
 */
export async function finalizeBenchmark(
  runDir: string,
  options: FinalizeOptions = {},
): Promise<FinalizedBenchmark> {
  const loaded = options.loaded ?? (await readBenchmark(runDir));
  const generatedAt = (options.now?.() ?? new Date()).toISOString();
  const summary = withVersionDetails(
    summarizeBenchmark({
      manifest: loaded.manifest,
      suite: loaded.suite,
      trials: loaded.trials,
      comparisons: loaded.comparisons,
      generatedAt,
    }),
  );
  const notes: ReportNotes = { interrupted: loaded.interrupted, warnings: loaded.warnings };
  // Pre-marker topic runs can contain real rubric/first-tool evidence. Never discard it just
  // because their writer predates the explicit report format.
  const archival =
    loaded.manifest.reportFormat === undefined &&
    loaded.manifest.activationMode === undefined &&
    summary.modelGrading === null &&
    summary.blindComparison === null &&
    summary.taste === null &&
    !loaded.trials.some(
      ({ run, grading }) =>
        run.activation.firstToolVerdict !== undefined ||
        (grading.kind === "trigger" && grading.rule !== undefined),
    );
  if (archival) summary.schemaVersion = 1;
  // Archived reports predate taste checks, so their frozen summary never gains a `taste` field.
  const { taste: _taste, ...untasted } = summary;
  const documentSummary = archival ? archiveSummary(untasted as ReportSummary) : summary;
  // Existing API callers also serialize `summary` directly (notably `report --json`).
  // Keep the richer internal model usable by renderers without leaking its v2-only fields.
  if (archival) Object.defineProperty(summary, "toJSON", { value: () => documentSummary });

  const transcripts = new Map<string, TranscriptText | null>();
  for (const { run } of loaded.trials) {
    transcripts.set(run.runId, await readTrialTranscript(loaded.dir, run, MAX_TRANSCRIPT_BYTES));
  }

  const report = {
    ...documentSummary,
    artifacts: { interruptedTrials: notes.interrupted, warnings: notes.warnings },
  };
  const json = `${JSON.stringify(report, null, 2)}\n`;
  const markdown = renderMarkdown(summary, notes);
  const input = {
    summary,
    suite: loaded.suite,
    trials: loaded.trials,
    notes,
    transcripts,
  };
  const page = archival
    ? renderArchiveHtml(input)
    : renderHtml({ ...input, review: await loadReviewData(loaded) });

  const files: ReportFiles = {
    json: path.join(loaded.dir, BENCHMARK_JSON),
    markdown: path.join(loaded.dir, BENCHMARK_MD),
    html: path.join(loaded.dir, REVIEW_HTML),
  };
  await writeDerivedFile(files.json, json);
  await writeDerivedFile(files.markdown, markdown);
  await writeDerivedFile(files.html, page);
  return { runDir: loaded.dir, summary, documentSummary, notes, files };
}
