import { z } from "zod";
import { DIAGNOSIS_CAUSES } from "../improve/session.ts";
import { relativePathProblem } from "../utils/paths.ts";

/**
 * `pause-NN.json` in an improve record folder: what a human-taste improvement had done when it
 * stopped to wait for verdicts, and the digests a resume checks before it reuses any of it.
 */
export const IMPROVE_PAUSE_SCHEMA_VERSION = 1;
export const IMPROVE_PAUSE_PATTERN = /^pause-(\d{2,})\.json$/;
export const MAX_IMPROVE_PAUSE_BYTES = 5 * 1024 * 1024;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, { message: "must be a SHA-256 hex digest" });
const count = z.number().int().min(0);
const id = z.string().min(1).max(200);
/** A folder relative to the record, in `/` form: never absolute and never with a `..` segment. */
const relativeDir = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => !value.includes("\\") && relativePathProblem(value) === null, {
    message: "must be a safe folder path relative to the record (no '..', no absolute path)",
  });

export const holdoutSplitSchema = z.strictObject({
  seed: z.string().min(1).max(400),
  train: z.array(id).min(1),
  holdout: z.array(id).min(1),
});

export const evaluationBaseSchema = z.strictObject({
  label: z.string().min(1).max(100),
  benchmark: relativeDir,
  planned: count,
  recorded: count,
  invalid: count,
  sessions: count,
  premiumRequests: z.number().min(0).nullable(),
  unreportedSessions: count,
});

export const copyGuardSchema = z.strictObject({
  complete: z.boolean(),
  truncated: z.boolean(),
  scannedFiles: count,
  hits: z.array(
    z.strictObject({
      file: z.string(),
      exampleId: z.string(),
      verdict: z.enum(["liked", "not-me"]),
      matchedWords: count,
    }),
  ),
  limitations: z.array(
    z.strictObject({
      file: z.string().nullable(),
      reason: z.enum(["tree-refused", "file-too-large", "not-utf8-text", "unreadable"]),
    }),
  ),
});
export type CopyGuardRecord = z.infer<typeof copyGuardSchema>;

const skillVersionSchema = z.strictObject({
  dir: relativeDir,
  skillMdSha256: sha256,
  treeSha256: sha256,
});

/** An iteration as far as it got before the pause; its evaluation is redone from saved folders. */
export const pausedIterationSchema = z.strictObject({
  n: z.number().int().min(1),
  session: relativeDir,
  /** Digest of the session's record folder, which a resume checks before it skips the session. */
  sessionTreeSha256: sha256,
  sessions: count,
  premiumRequests: z.number().min(0),
  unreportedSessions: count,
  shown: z.array(id),
  omitted: z.array(id),
  attempts: count,
  problems: z.array(z.string()),
  improvement: z
    .strictObject({
      diagnosis: z.array(
        z.strictObject({ caseId: id, cause: z.enum(DIAGNOSIS_CAUSES), explanation: z.string() }),
      ),
      changes: z.array(
        z.strictObject({ file: z.string(), change: z.string(), cases: z.array(id) }),
      ),
    })
    .nullable(),
  candidate: skillVersionSchema.nullable(),
  changed: z.strictObject({ added: count, removed: count, modified: count }).nullable(),
  copyGuard: copyGuardSchema.optional(),
  /** Set only for an iteration that ended before any evaluation: no revision, or no change. */
  outcome: z.enum(["no-revision", "no-change"]).optional(),
  reason: z.string(),
});
export type PausedIteration = z.infer<typeof pausedIterationSchema>;

export const improvePauseSchema = z.strictObject({
  schemaVersion: z.literal(IMPROVE_PAUSE_SCHEMA_VERSION),
  kind: z.literal("improve-pause"),
  id: z.string().min(1).max(200),
  skill: z.string().min(1).max(200),
  startedAt: z.iso.datetime({ offset: true }),
  pausedAt: z.iso.datetime({ offset: true }),
  tasteJudge: z.literal("human"),
  settings: z.strictObject({
    model: z.string().min(1),
    repeats: z.number().int().min(1),
    iterations: z.number().int().min(1),
    maxRepairs: count,
    seed: count,
    concurrency: z.number().int().min(1),
    trialTimeoutMs: z.number().int().min(1),
    sessionTimeoutMs: z.number().int().min(1),
    maxRuns: z.number().int().min(1),
  }),
  /** Digests of everything the run was built from; a resume refuses when any differs. */
  inputs: z.strictObject({
    suiteSha256: sha256,
    sourceTreeSha256: sha256,
    examplesSha256: sha256.nullable(),
    styleNoteSha256: sha256.nullable(),
    notesSha256: sha256,
    reviewSha256: sha256.nullable(),
  }),
  holdout: holdoutSplitSchema,
  /** Every finished benchmark, with a digest of its recorded outputs. */
  evaluations: z.array(
    z.strictObject({
      base: evaluationBaseSchema,
      outputsSha256: sha256,
      /** Null while any of its taste outputs awaited a verdict. */
      verdictsSha256: sha256.nullable(),
    }),
  ),
  iterations: z.array(pausedIterationSchema),
  usage: z.strictObject({
    sessions: count,
    premiumRequests: z.number().min(0),
    unreportedSessions: count,
  }),
  /** The benchmark folders, relative to the record, whose taste outputs still need verdicts. */
  awaiting: z.array(z.strictObject({ benchmark: relativeDir, pending: count })).min(1),
});
export type ImprovePause = z.infer<typeof improvePauseSchema>;
