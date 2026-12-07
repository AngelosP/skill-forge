import { z } from "zod";
import { MAX_LISTED_CALLS } from "../runtime/isolation/mediation.ts";
import { MAX_NAME_LENGTH, SKILL_NAME_PATTERN, SKILL_NAME_RULE } from "../skills/validator.ts";
import { ID_PATTERN, ID_RULE } from "./suite.ts";

/** Bumped when a field changes meaning; a reader refuses versions it does not know. */
export const ARTIFACT_SCHEMA_VERSION = 1;

/** Where a benchmark keeps its skill and suite snapshots, relative to its folder. */
export const SKILL_SNAPSHOT_DIR = "candidate.snapshot";
/** Where a benchmark keeps the earlier version of the skill it compared with, when it had one. */
export const BASELINE_SNAPSHOT_DIR = "baseline.snapshot";
export const SUITE_SNAPSHOT_FILE = "suite.snapshot.json";
export const EXAMPLES_SNAPSHOT_FILE = "examples.snapshot.json";

/** A benchmark id is also the name of its folder. */
export const BENCHMARK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, { message: "must be a SHA-256 hex digest" });
const isoTime = z.iso.datetime({ offset: true });
const count = z.number().int().min(0);

/**
 * Ids become folder names, so a reader must not accept one that could point elsewhere. This is
 * the rule suite case ids already follow, including the refusal of Windows device names.
 */
const caseId = z.string().regex(ID_PATTERN, { message: ID_RULE });
const skillNameSchema = z
  .string()
  .max(MAX_NAME_LENGTH)
  .regex(SKILL_NAME_PATTERN, { message: SKILL_NAME_RULE });

const skillSnapshotFields = {
  name: skillNameSchema,
  skillMdSha256: sha256,
  /** Hash over the snapshot the trials used, which leaves out the skill's own evals/ folder. */
  snapshotSha256: sha256,
};

export const ARMS = ["with_skill", "without_skill", "previous_skill"] as const;
export const armSchema = z.enum(ARMS);
export type Arm = z.infer<typeof armSchema>;
export type BaselineArm = Exclude<Arm, "with_skill">;

export const runStatusSchema = z.enum(["completed", "failed", "timed_out", "cancelled", "blocked"]);
export const caseKindSchema = z.enum(["trigger", "execution"]);
export type CaseKind = z.infer<typeof caseKindSchema>;
export const activationVerdictSchema = z.enum(["invoked", "not_invoked", "forced", "unknown"]);
const activationModeSchema = z.enum(["auto", "forced"]);

const policySchema = z.enum(["read-only", "sandboxed-write", "trusted-full"]);
const toolsProfileSchema = z.enum(["read-only", "read-write"]);

const activatedSkillSchema = z.strictObject({
  name: z.string(),
  /** The path the runtime reported, made relative to the benchmark folder when it lies inside it. */
  path: z.string(),
  /** Hash of the skill text the runtime injected, not of the file on disk. */
  contentSha256: z.string(),
  timestamp: z.string(),
  trigger: z.enum(["user-invoked", "agent-invoked", "context-load", "unknown"]),
  source: z.string(),
  eventId: z.string(),
  invokedAtTurn: z.number().int().nullable(),
  matchesExpected: z.boolean(),
});

const tokenUsageSchema = z.strictObject({
  input: count.nullable(),
  output: count.nullable(),
  total: count.nullable(),
  cacheRead: count.nullable(),
  cacheWrite: count.nullable(),
  apiCalls: count,
  /** Billed per session, so it can be fractional (a model may cost 0.33 per request). */
  premiumRequests: z.number().min(0).nullable(),
  models: z.array(z.string()),
});

const outputFileSchema = z.strictObject({
  path: z.string(),
  sha256,
  bytes: count,
  status: z.enum(["created", "modified", "unchanged"]),
  /** Created and modified files are copied under outputs/; unchanged fixture files are not. */
  saved: z.boolean(),
});

const catalogSchema = z.strictObject({
  ok: z.boolean(),
  expected: z.array(z.strictObject({ name: z.string(), path: z.string() })),
  actual: z.array(
    z.strictObject({
      name: z.string(),
      path: z.string(),
      source: z.string(),
      enabled: z.boolean(),
    }),
  ),
  problems: z.array(z.string()),
});

const surfaceSchema = z.strictObject({
  ok: z.boolean().nullable(),
  tools: z.array(z.string()).nullable(),
  mcpServers: z
    .array(z.strictObject({ name: z.string(), status: z.string(), source: z.string().nullable() }))
    .nullable(),
  problems: z.array(z.string()),
});

export const MAX_RECORDED_REJECTIONS = 50;

const mediationSchema = z.strictObject({
  fileCalls: count,
  mediated: count,
  unmediated: z.strictObject({ sessionFolder: count, inScope: count, outside: count }),
  sessionFolderWrites: count,
  calls: z
    .array(
      z.strictObject({
        tool: z.string(),
        place: z.enum(["session-folder", "in-scope", "outside"]),
        path: z.string(),
      }),
    )
    .max(MAX_LISTED_CALLS),
});

export const runRecordSchema = z.strictObject({
  schemaVersion: z.literal(ARTIFACT_SCHEMA_VERSION),
  runId: z.string(),
  benchmarkId: z.string(),
  suiteId: z.string(),
  /** The id of the suite case this trial ran. */
  evalId: caseId,
  caseKind: caseKindSchema,
  arm: armSchema,
  trial: z.number().int().min(1),
  status: runStatusSchema,

  /**
   * False when the trial cannot be scored: it did not finish, the baseline was contaminated, an
   * isolation check failed, and so on. Invalid trials are reported but never counted as failures.
   */
  validForScoring: z.boolean(),
  invalidReasons: z.array(z.string()),

  model: z.string(),
  sdkVersion: z.string(),
  runtimeVersion: z.string().nullable(),
  protocolVersion: z.number().int().nullable(),

  skillName: z.string().nullable(),
  /** Hash over the snapshot the trial was offered; null for the no-skill baseline. */
  skillSha256: sha256.nullable(),
  skillMdSha256: sha256.nullable(),
  fixtureSha256: sha256.nullable(),
  promptSha256: sha256,

  startedAt: isoTime,
  finishedAt: isoTime,
  wallTimeMs: z.number().min(0),
  startupMs: z.number().min(0),

  activationMode: activationModeSchema,
  activation: z.strictObject({
    /** Whether the expected skill was activated at any point in the run. */
    verdict: activationVerdictSchema,
    reason: z.string(),
    /** The first tool the model asked for; null when it asked for none. Absent in older records. */
    firstToolCall: z
      .strictObject({ tool: z.string(), skill: z.string().nullable() })
      .nullable()
      .optional(),
    /** The verdict under the first-tool rule, separate from the any-time verdict above. */
    firstToolVerdict: z
      .strictObject({ verdict: activationVerdictSchema, reason: z.string() })
      .optional(),
  }),
  /** Every `skill.invoked` the runtime reported: the exact evidence behind the verdict. */
  activatedSkills: z.array(activatedSkillSchema),
  activationCrossCheck: z.strictObject({
    agrees: z.boolean().nullable(),
    rpcSkills: z.array(z.string()).nullable(),
  }),
  /** Files inside the candidate skill that the model read, relative to the skill folder. */
  skillFilesRead: z.array(z.string()),

  catalog: catalogSchema,
  surface: surfaceSchema.nullable(),

  tokenUsage: tokenUsageSchema.nullable(),

  permissionsProfile: z.strictObject({ policy: policySchema, toolsProfile: toolsProfileSchema }),
  permissions: z.strictObject({
    total: count,
    approved: count,
    rejected: count,
    rejections: z
      .array(
        z.strictObject({ kind: z.string(), target: z.string().nullable(), reason: z.string() }),
      )
      .max(MAX_RECORDED_REJECTIONS),
  }),
  toolCalls: z.strictObject({
    total: count,
    failed: count,
    byTool: z.record(z.string(), count),
  }),
  /**
   * What the file tools did, checked against the permission requests the runtime made. Absent from
   * records written before it was recorded.
   */
  mediation: mediationSchema.optional(),

  environment: z.strictObject({
    os: z.string(),
    node: z.string(),
    /** What separates a trial from the host; a permission callback is not an operating-system sandbox. */
    isolation: z.string(),
  }),
  isolation: z.strictObject({
    /** The fixture on disk had the same hash before and after the trial; null without a fixture. */
    sourceFixtureUnchanged: z.boolean().nullable(),
    /** The offered snapshot had the same hash before and after; null for the no-skill baseline. */
    snapshotUnchanged: z.boolean().nullable(),
  }),

  outputs: z.array(outputFileSchema),
  deletedFixtureFiles: z.array(z.string()),

  errors: z.array(z.strictObject({ code: z.string(), message: z.string() })),
  warnings: z.array(z.string()),
  cleanup: z.strictObject({
    disconnected: z.boolean(),
    sessionDeleted: z.boolean(),
    stopped: z.boolean().nullable(),
    forced: z.boolean(),
    errors: z.array(z.string()),
    sandboxRemoved: z.boolean(),
  }),

  eventsFile: z.string(),
  eventCount: count,
  eventsRedacted: z.literal(true),
});
export type RunRecord = z.infer<typeof runRecordSchema>;

const assertionResultSchema = z.strictObject({
  id: z.string(),
  /** An assertion type from the suite, or `expected-artifact` for an entry of `expectedArtifacts`. */
  type: z.string(),
  passed: z.boolean(),
  message: z.string(),
});
export type AssertionResult = z.infer<typeof assertionResultSchema>;

/**
 * A separate model session that judged a trial's output: a grader of its rubric criteria, or the
 * comparator of a blind comparison.
 */
export const modelGraderSchema = z.strictObject({
  model: z.string(),
  /** Its session record, relative to the benchmark folder; null when it never started. */
  record: z.string().nullable(),
  status: runStatusSchema,
  /** False when the session failed or its verdict could not be used. */
  usable: z.boolean(),
  wallTimeMs: count,
  premiumRequests: z.number().min(0).nullable(),
});
export type ModelGrader = z.infer<typeof modelGraderSchema>;

export const TRIGGER_OUTCOMES = ["TP", "FN", "FP", "TN", "forced", "invalid"] as const;
export const triggerOutcomeSchema = z.enum(TRIGGER_OUTCOMES);
export type TriggerOutcome = z.infer<typeof triggerOutcomeSchema>;

/**
 * How a trigger trial's activation was read. `first-tool` counts the skill as chosen only when the
 * model's first tool call loaded it. `any-time`, or a legacy grading without a rule, counts any
 * activation in the run.
 */
export const TRIGGER_RULE = "first-tool";
const triggerRuleSchema = z.enum(["any-time", TRIGGER_RULE]);
export type TriggerRule = z.infer<typeof triggerRuleSchema>;

export const tasteEvidenceSchema = z.strictObject({
  sessionSha256: sha256,
  verdictSha256: sha256,
  promptSha256: sha256,
  promptFileSha256: sha256,
});
export type TasteEvidence = z.infer<typeof tasteEvidenceSchema>;

export const gradingSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    schemaVersion: z.literal(ARTIFACT_SCHEMA_VERSION),
    kind: z.literal("trigger"),
    rule: triggerRuleSchema.optional(),
    graded: z.boolean(),
    skippedReason: z.string().nullable(),
    expected: z.boolean(),
    /** Whether the skill was used on its own; null when the trial cannot say. */
    observed: z.boolean().nullable(),
    outcome: triggerOutcomeSchema,
  }),
  z.strictObject({
    schemaVersion: z.literal(ARTIFACT_SCHEMA_VERSION),
    kind: z.literal("execution"),
    graded: z.boolean(),
    skippedReason: z.string().nullable(),
    /** True only when every check passed; null when the trial was not graded. */
    passed: z.boolean().nullable(),
    passedCount: count,
    totalCount: count,
    assertions: z.array(assertionResultSchema),
    /** Present only when the case had rubric criteria and a grader session ran for them. */
    modelGrader: modelGraderSchema.optional(),
    /** Taste evidence is separate from the rubric grader; pending labels are never assertions. */
    taste: z
      .strictObject({
        mode: z.enum(["ai", "human"]),
        state: z.enum([
          "pending",
          "current",
          "missing",
          "stale",
          "no-result-for-model",
          "below-bar",
          "failed",
        ]),
        label: z.enum(["liked", "not-me"]).nullable(),
        session: modelGraderSchema.nullable(),
        reasons: z.array(z.string()),
        binding: z
          .strictObject({
            runId: z.string().min(1),
            answerSha256: sha256,
            judgedAnswerSha256: sha256,
            examplesSha256: sha256,
            templateSha256: sha256,
            evidence: tasteEvidenceSchema,
          })
          .optional(),
      })
      .optional(),
  }),
]);
export type Grading = z.infer<typeof gradingSchema>;
export type TriggerGrading = Extract<Grading, { kind: "trigger" }>;
export type ExecutionGrading = Extract<Grading, { kind: "execution" }>;

export const COMPARISON_WINNERS = ["A", "B", "tie"] as const;
export type ComparisonWinner = (typeof COMPARISON_WINNERS)[number];

/**
 * One blind comparison of the two arms' outputs for the same (case, trial) pair. The comparator
 * saw them only as A and B; `labels` records which arm was which, and `preferred` translates its
 * answer back. It is a model's estimate and never changes whether a trial passed.
 */
export const comparisonSchema = z
  .strictObject({
    schemaVersion: z.literal(ARTIFACT_SCHEMA_VERSION),
    evalId: caseId,
    trial: z.number().int().min(1),
    labels: z.strictObject({ A: armSchema, B: armSchema }),
    /** The comparator's answer; null when it gave none that could be used. */
    winner: z.enum(COMPARISON_WINNERS).nullable(),
    /** The arm whose output it preferred, or `tie`; null exactly when `winner` is. */
    preferred: z.union([armSchema, z.literal("tie")]).nullable(),
    reasoning: z.string().nullable(),
    /** Why there is no answer; null exactly when there is one. */
    error: z.strictObject({ code: z.string(), message: z.string() }).nullable(),
    /** Its session; null when none started. */
    comparator: modelGraderSchema.nullable(),
  })
  .superRefine((record, ctx) => {
    const { A, B } = record.labels;
    if (A === B || (A !== "with_skill" && B !== "with_skill")) {
      ctx.addIssue({
        code: "custom",
        path: ["labels"],
        message: "must name the candidate and one other arm",
      });
    }
    if ((record.winner === null) === (record.error === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["winner"],
        message: "a comparison has either a winner or an error, not both or neither",
      });
    }
    if ((record.winner === null) !== (record.reasoning === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["reasoning"],
        message: "is set exactly when there is a winner",
      });
    }
    const expected =
      record.winner === null
        ? null
        : record.winner === "tie"
          ? "tie"
          : record.labels[record.winner];
    if (record.preferred !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["preferred"],
        message: `must be ${expected === null ? "null" : `"${expected}"`}, which the winner and the labels give`,
      });
    }
  });
export type Comparison = z.infer<typeof comparisonSchema>;

export const BENCHMARK_KINDS = ["trigger", "eval"] as const;
export const benchmarkKindSchema = z.enum(BENCHMARK_KINDS);
export type BenchmarkKind = z.infer<typeof benchmarkKindSchema>;

const plannedTrialSchema = z.strictObject({
  evalId: caseId,
  caseKind: caseKindSchema,
  arm: armSchema,
  trial: z.number().int().min(1),
});

const tasteJudgeSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("human") }),
  z.strictObject({
    mode: z.literal("ai"),
    model: z.string(),
    promptSha256: sha256,
    examples: z.strictObject({ snapshotFile: z.literal(EXAMPLES_SNAPSHOT_FILE), sha256 }),
  }),
]);
export type TasteJudge = z.infer<typeof tasteJudgeSchema>;

const manifestFields = {
  schemaVersion: z.literal(ARTIFACT_SCHEMA_VERSION),
  /** Absent in older archives; they retain their original report layout. */
  reportFormat: z.literal(2).optional(),
  benchmarkId: z.string(),
  kind: benchmarkKindSchema,
  createdAt: isoTime,
  tool: z.strictObject({ name: z.string(), version: z.string() }),
  skill: z.strictObject({
    ...skillSnapshotFields,
    snapshotDir: z.literal(SKILL_SNAPSHOT_DIR),
  }),
  baseline: z
    .strictObject({
      ...skillSnapshotFields,
      snapshotDir: z.literal(BASELINE_SNAPSHOT_DIR),
      storeSnapshotId: z.string().nullable(),
    })
    .optional(),
  suite: z.strictObject({
    id: z.string(),
    sha256,
    snapshotFile: z.literal(SUITE_SNAPSHOT_FILE),
  }),
  model: z.string(),
  activationMode: activationModeSchema.optional(),
  modelGrading: z.strictObject({ model: z.string() }).optional(),
  blindComparison: z.strictObject({ model: z.string() }).optional(),
  tasteJudge: tasteJudgeSchema.optional(),
  repeats: z.number().int().min(1),
  seed: z.number().int().min(0),
  concurrency: z.number().int().min(1),
  timeoutMs: z.number().int().min(1),
  maxRuns: z.number().int().min(1),
  arms: z.array(armSchema).min(1),
  selection: z.strictObject({
    caseIds: z.array(caseId),
    tags: z.array(z.string()),
  }),
  runtime: z.strictObject({
    sdkVersion: z.string(),
    runtimeVersion: z.string().nullable(),
    protocolVersion: z.number().int().nullable(),
  }),
  environment: z.strictObject({
    os: z.string(),
    node: z.string(),
    /*
     * The host settings below are absent from manifests written before they were recorded. They
     * are names and labels only: a value such as a proxy URL can carry a password.
     */
    /** The variable the token came from, or null when the runtime used its own login. */
    tokenSource: z.string().nullable().optional(),
    /** Passed variables that can change a run (proxy, certificates, locale, time zone). */
    variables: z.array(z.string()).optional(),
    /** Directories appended to the runtime's PATH, with the home folder replaced. */
    addedPathDirs: z.array(z.string()).optional(),
    /** Whether sandboxes went under the default temp root or a root the user chose. */
    sandboxRoot: z.enum(["default", "custom"]).optional(),
  }),
  /** Trials in the order they were scheduled; the order within each (case, trial) pair is seeded. */
  plan: z.array(plannedTrialSchema),
};

/**
 * Written once when a benchmark starts and never changed. It records what was planned and what
 * everything was measured against; results live in the per-trial files.
 */
export const manifestSchema = z
  .strictObject(manifestFields)
  .refine(({ arms, baseline }) => arms.includes("previous_skill") === (baseline !== undefined), {
    path: ["baseline"],
    error: "must be present exactly when previous_skill is listed in arms",
  })
  .refine(({ arms, plan }) => plan.every((entry) => arms.includes(entry.arm)), {
    message: "a planned trial must name an arm in arms",
    path: ["plan"],
  })
  .refine(
    ({ blindComparison, kind, arms }) =>
      blindComparison === undefined ||
      (kind === "eval" &&
        arms.length === 2 &&
        new Set(arms).size === 2 &&
        arms.includes("with_skill")),
    {
      message: "a blind comparison needs an eval run with two arms",
      path: ["blindComparison"],
    },
  )
  .refine((manifest) => manifest.activationMode !== "forced" || manifest.kind === "eval", {
    message: "only an eval run can inject the skill",
    path: ["activationMode"],
  });
export type Manifest = z.infer<typeof manifestSchema>;
export type PlannedTrial = Manifest["plan"][number];

/**
 * One earlier writer called the version arm `old_skill` and its store id `snapshotId`. These
 * read-only schemas accept that dialect, not a mixture of the two, and return canonical values.
 * The run's physical identifiers (runId and eventsFile) are deliberately not translated.
 */
const archivedArmSchema = z
  .enum(["with_skill", "without_skill", "old_skill"])
  .transform((arm): Arm => (arm === "old_skill" ? "previous_skill" : arm));
export const archivedManifestSchema = z
  .strictObject({
    ...manifestFields,
    arms: z.array(archivedArmSchema).min(1),
    plan: z.array(plannedTrialSchema.extend({ arm: archivedArmSchema })),
    baseline: z
      .strictObject({
        ...skillSnapshotFields,
        snapshotDir: z.literal(BASELINE_SNAPSHOT_DIR),
        snapshotId: z.string().min(1).max(128).nullable(),
      })
      .nullish(),
  })
  .transform(({ baseline, ...rest }): Manifest => {
    // This writer predates the marker but already produced enhanced reports.
    const manifest = { ...rest, reportFormat: 2 as const };
    if (!baseline) return manifest;
    const { snapshotId, ...snapshot } = baseline;
    return { ...manifest, baseline: { ...snapshot, storeSnapshotId: snapshotId } };
  })
  .pipe(manifestSchema);
export const archivedRunRecordSchema = runRecordSchema.extend({ arm: archivedArmSchema });
export const archivedComparisonSchema = z
  .strictObject({
    ...comparisonSchema.shape,
    labels: z.strictObject({ A: archivedArmSchema, B: archivedArmSchema }),
    preferred: z.union([archivedArmSchema, z.literal("tie")]).nullable(),
  })
  .pipe(comparisonSchema);
