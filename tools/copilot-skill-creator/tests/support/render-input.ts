import {
  type BenchmarkSummary,
  summarizeBenchmark,
  type TrialResult,
} from "../../src/evals/analytics.ts";
import type { LoadedBenchmark, TranscriptText } from "../../src/evals/artifacts.ts";
import { analyzeBenchmark } from "../../src/improve/analysis.ts";
import type { ReportNotes } from "../../src/reporting/markdown.ts";
import type { OutputPreview, ReviewData } from "../../src/reporting/review-data.ts";
import type { Feedback } from "../../src/schemas/feedback.ts";
import type {
  Arm,
  Comparison,
  ExecutionGrading,
  Manifest,
  TriggerOutcome,
} from "../../src/schemas/run.ts";
import type { ExecutionCase, Suite, TriggerCase } from "../../src/schemas/suite.ts";
import type { TreeDiff } from "../../src/skills/diff.ts";
import {
  BENCHMARK,
  execTrial,
  HASH_A,
  HASH_B,
  HASH_C,
  makeBaseline,
  makeManifest,
  planOf,
  SKILL,
  triggerTrial,
} from "./records.ts";

/** Supplies each free-text field: its plain value, or hostile markup labelled with the field. */
export type Text = (label: string, plain: string) => string;

export const plain: Text = (_label, value) => value;

/** Letters only, so no renderer changes it: finding `marked(label)` shows the field was printed. */
export function marker(label: string): string {
  return `ZZ${label}ZZ`;
}

export const marked: Text = (label) => marker(label);

/** Markup, Markdown and line breaks that would change a page or document if they got through. */
export function canary(label: string): string {
  return `<i onclick="x" data-a='b'>${label}</i> | [x](http://e.example) *b* _c_ ~d~ &amp; \`k\` \\\n# injected\n- item\n> quote\n| a | b |\n---`;
}

export const hostile: Text = (label) => canary(label);

/** Terminal and text-direction control characters, which every renderer must make visible. */
export const sneaky: Text = (label) => `${label}\u001b[31m\u202e\u0007\u0085end`;

/** Any control character but tab and newline, and the characters that reorder text. */
export const UNSAFE_CHARACTERS = /(?![\t\n])\p{Cc}|[\u202A-\u202E\u2066-\u2069]/u;

/** What `canary(label)` must become in HTML: the five reserved characters escaped, nothing else. */
export function escapedCanary(label: string): string {
  return canary(label)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface RenderInput {
  manifest: Manifest;
  summary: BenchmarkSummary;
  suite: Suite;
  trials: TrialResult[];
  /** The blind comparisons; none unless the input was built with them. */
  comparisons: Comparison[];
  notes: ReportNotes;
  transcripts: Map<string, TranscriptText | null>;
  /** Every field `text` was asked for, so a test can check that each one reached the output. */
  labels: string[];
}

const GENERATED_AT = "2026-11-15T12:00:00.000Z";

type AssertionResult = ExecutionGrading["assertions"][number];

function patchAssertions(
  result: TrialResult,
  patch: (assertion: AssertionResult, index: number) => AssertionResult,
): TrialResult {
  const { grading } = result;
  if (grading.kind !== "execution") return result;
  return { ...result, grading: { ...grading, assertions: grading.assertions.map(patch) } };
}

/** Rebuilds the summary after the recorded trials changed, for example when some are missing. */
export function summarizeAgain(input: RenderInput, trials: TrialResult[]): BenchmarkSummary {
  return summarizeBenchmark({
    manifest: input.manifest,
    suite: input.suite,
    trials,
    comparisons: input.comparisons,
    generatedAt: GENERATED_AT,
  });
}

export interface EvalOptions {
  /** Nothing goes wrong: every trial is valid, and no caveat or note is raised. */
  clean?: boolean;
  /** The arms that ran; both by default. */
  arms?: readonly Arm[];
  storeSnapshotId?: string | null;
  /** The runtime reported neither token counts nor premium requests. */
  unreported?: boolean;
  /** With the skill, the second check fails in every trial too, so the skill alone does not pass. */
  skillFails?: boolean;
  /**
   * The case has a rubric criterion, graded by a model in every valid trial: it passes with the
   * skill except in trial 2, and fails without it.
   */
  modelGraded?: boolean;
  /**
   * The two arms' outputs were compared blind: in trial 1 the output with the skill was preferred,
   * in trial 2 the comparison gave no usable answer, and in trial 3 (scored in both arms only when
   * clean) it was a tie.
   */
  blindCompared?: boolean;
}

/**
 * A paired evaluation of one case, three repeats. With the skill the first two trials pass and
 * the third times out (invalid); without it every trial fails. That leaves one unpaired trial, one
 * denied permission request and one deleted fixture file, so most caveats appear.
 */
export function evalInput(text: Text = plain, options: EvalOptions = {}): RenderInput {
  const problems = options.clean !== true;
  const arms = options.arms ?? ["with_skill", "without_skill"];
  const previous = arms.includes("previous_skill");
  const labels = new Set<string>();
  const field: Text = (label, value) => {
    labels.add(label);
    return text(label, value);
  };

  const benchmarkId = field("benchmarkId", BENCHMARK);
  const caseId = field("caseId", "stock-report");
  const suiteId = field("suiteId", "demo-suite");
  const rubricId = options.modelGraded ? field("rubricId", "clear-summary") : "";
  const graderModel = options.modelGraded ? field("graderModel", "gpt-5-mini") : "";
  const comparatorModel = options.blindCompared ? field("comparatorModel", "gpt-5-mini") : "";
  const testCase: ExecutionCase = {
    id: caseId,
    kind: "execution",
    description: field("caseDescription", "Builds the stock report from the inventory."),
    prompt: field("prompt", "Make the stock report from inventory.csv"),
    tags: [field("tag", "report")],
    fixture: field("fixture", "fixtures/inventory"),
    expectedArtifacts: [field("expectedArtifact", "report.json")],
    assertions: [
      {
        id: field("assertionId", "has-report"),
        type: "file-exists",
        path: field("assertionPath", "report.json"),
        description: field("assertionDescription", "the report file exists"),
      },
      ...(options.modelGraded
        ? [
            {
              id: rubricId,
              type: "rubric" as const,
              criterion: "The report starts with a one-line summary of the stock.",
            },
          ]
        : []),
    ],
  };
  const suite: Suite = {
    schemaVersion: 1,
    id: suiteId,
    skillName: field("skillName", SKILL),
    cases: [testCase],
  };

  const repeats = previous ? 5 : 3;
  const plan = planOf([testCase], arms, repeats);
  const manifest = makeManifest({
    benchmarkId,
    plan,
    repeats,
    arms: [...arms],
    ...(previous
      ? {
          baseline: makeBaseline({
            name: field("baselineName", SKILL),
            storeSnapshotId:
              options.storeSnapshotId === null
                ? null
                : field("storeSnapshotId", options.storeSnapshotId ?? "demo-skill-20261114-abcd"),
          }),
        }
      : {}),
    model: field("model", "claude-haiku-4.5"),
    skill: {
      name: suite.skillName,
      skillMdSha256: HASH_B,
      snapshotSha256: HASH_A,
      snapshotDir: "candidate.snapshot",
    },
    suite: { id: suiteId, sha256: HASH_C, snapshotFile: "suite.snapshot.json" },
    tool: { name: "skillforge", version: field("toolVersion", "0.1.0") },
    runtime: {
      sdkVersion: field("sdkVersion", "1.0.34"),
      runtimeVersion: field("runtimeVersion", "1.0.112"),
      protocolVersion: 3,
    },
    selection: { caseIds: [caseId], tags: [field("selectedTag", "report")] },
    ...(options.modelGraded ? { modelGrading: { model: graderModel } } : {}),
    ...(options.blindCompared ? { blindComparison: { model: comparatorModel } } : {}),
  });

  let gradingSessions = 0;
  const trials = plan.map((entry) => {
    const withSkill = entry.arm === "with_skill";
    const hasSkill = entry.arm !== "without_skill";
    const passes = withSkill
      ? options.skillFails !== true && (!previous || [1, 3, 5].includes(entry.trial))
      : previous && [2, 3].includes(entry.trial);
    const snapshotDir = withSkill ? manifest.skill.snapshotDir : manifest.baseline?.snapshotDir;
    const timedOut = problems && withSkill && entry.trial === 3;
    const verdict = timedOut ? "unknown" : hasSkill ? "invoked" : "not_invoked";
    let result = execTrial({
      evalId: caseId,
      arm: entry.arm,
      trial: entry.trial,
      passed: passes,
      passedCount: passes ? 2 : 1,
      valid: !timedOut,
      status: timedOut ? "timed_out" : "completed",
      run: {
        benchmarkId,
        model: manifest.model,
        activation: {
          verdict,
          reason: field(
            "activationReason",
            verdict === "invoked"
              ? "The model invoked the skill on its own."
              : verdict === "unknown"
                ? "The run ended before the skill could be observed."
                : "No skill.invoked event was recorded.",
          ),
        },
        activatedSkills:
          verdict === "invoked"
            ? [
                {
                  name: field("invokedSkill", SKILL),
                  path: field("skillPath", `${snapshotDir}/${SKILL}/SKILL.md`),
                  contentSha256: HASH_B,
                  timestamp: "2026-11-15T10:00:03.000Z",
                  trigger: "agent-invoked",
                  source: "project",
                  eventId: field("eventId", "evt-1"),
                  invokedAtTurn: 1,
                  matchesExpected: true,
                },
              ]
            : [],
        invalidReasons: timedOut ? [field("invalidReason", "the run ended as timed_out")] : [],
        skillFilesRead: hasSkill ? [field("skillFile", "references/guide.md")] : [],
        outputs: withSkill
          ? [
              {
                path: field("outputPath", "report.json"),
                sha256: HASH_A,
                bytes: 1234,
                status: "created",
                saved: true,
              },
            ]
          : [],
        warnings:
          problems && entry.trial === 1
            ? [field("warning", "an unrequested file was written")]
            : [],
        errors: timedOut
          ? [{ code: "TIMEOUT", message: field("errorMessage", "the run did not finish in time") }]
          : [],
        toolCalls: { total: 3, failed: 0, byTool: { [field("toolName", "view")]: 2, create: 1 } },
        ...(options.unreported
          ? {
              tokenUsage: {
                input: null,
                output: null,
                total: null,
                cacheRead: null,
                cacheWrite: null,
                apiCalls: 0,
                premiumRequests: null,
                models: [],
              },
            }
          : {}),
        ...(problems && !withSkill && entry.trial === 1
          ? {
              permissions: {
                total: 3,
                approved: 2,
                rejected: 1,
                rejections: [
                  {
                    kind: "shell",
                    target: field("rejectionTarget", "rm -rf /"),
                    reason: field("rejectionReason", "shell commands are not allowed"),
                  },
                ],
              },
            }
          : {}),
        ...(problems && !withSkill && entry.trial === 2
          ? { deletedFixtureFiles: [field("deletedFile", "inventory.csv")] }
          : {}),
      },
    });
    result = patchAssertions(result, (assertion, index) => ({
      ...assertion,
      id: index === 0 ? assertion.id : field("checkId", "has-report"),
      message: field(
        "assertionMessage",
        assertion.passed ? "report.json was found" : "report.json is missing",
      ),
    }));
    const { grading } = result;
    if (options.modelGraded && grading.kind === "execution" && grading.graded) {
      gradingSessions += 1;
      const verdict = withSkill && entry.trial !== 2;
      const assertions = [
        ...grading.assertions,
        {
          id: rubricId,
          type: "rubric",
          passed: verdict,
          message: field(
            "rubricReason",
            verdict ? "It opens with a summary." : "It has no summary.",
          ),
        },
      ];
      result = {
        ...result,
        grading: {
          ...grading,
          passed: assertions.every((a) => a.passed),
          passedCount: assertions.filter((a) => a.passed).length,
          totalCount: assertions.length,
          assertions,
          modelGrader: {
            model: graderModel,
            record: `model-grading/sessions/${String(gradingSessions).padStart(2, "0")}-${entry.arm}-trial-00${entry.trial}`,
            status: "completed",
            usable: true,
            wallTimeMs: 2000,
            premiumRequests: options.unreported ? null : 0.33,
          },
        },
      };
    }
    return result;
  });

  const transcripts = new Map<string, TranscriptText | null>(
    trials.map((trial) => [
      trial.run.runId,
      trial.run.status === "timed_out"
        ? null
        : {
            text: `# Transcript\n\n${field("transcript", "The model read inventory.csv and wrote report.json.")}\n`,
            truncated: false,
          },
    ]),
  );

  const notes: ReportNotes = problems
    ? {
        interrupted: [field("interruptedFolder", "stock-report/with_skill/trial-004")],
        warnings: [field("noteWarning", "A trial folder had an unexpected extra file.")],
      }
    : { interrupted: [], warnings: [] };

  const comparisons: Comparison[] = [];
  if (options.blindCompared) {
    const baseline = arms.find((arm) => arm !== "with_skill") ?? "without_skill";
    const compared = (
      trial: number,
      labels: Comparison["labels"],
      winner: Comparison["winner"],
    ): Comparison => ({
      schemaVersion: 1,
      evalId: caseId,
      trial,
      labels,
      winner,
      preferred: winner === null ? null : winner === "tie" ? "tie" : labels[winner],
      reasoning:
        winner === null
          ? null
          : field(
              "comparisonReasoning",
              winner === "tie" ? "Both reports are the same." : "Only B's report lists every SKU.",
            ),
      error:
        winner === null
          ? {
              code: "INVALID_ARTIFACT",
              message: field("comparisonError", "The comparator did not write comparison.json."),
            }
          : null,
      comparator: {
        model: comparatorModel,
        record: `model-grading/sessions/0${trial}-compare-stock-report-trial-00${trial}`,
        status: "completed",
        usable: winner !== null,
        wallTimeMs: 1500,
        premiumRequests: options.unreported ? null : 0.33,
      },
    });
    comparisons.push(
      compared(1, { A: baseline, B: "with_skill" }, "B"),
      compared(2, { A: "with_skill", B: baseline }, null),
    );
    if (!problems) comparisons.push(compared(3, { A: "with_skill", B: baseline }, "tie"));
  }

  return {
    manifest,
    summary: summarizeBenchmark({
      manifest,
      suite,
      trials,
      comparisons,
      generatedAt: GENERATED_AT,
    }),
    suite,
    trials,
    comparisons,
    notes,
    transcripts,
    labels: [...labels],
  };
}

/** Five scored pairs: new-only twice, previous-only once, both once, neither once. */
export function previousVersionInput(
  text: Text = plain,
  storeSnapshotId?: string | null,
): RenderInput {
  return evalInput(text, { arms: ["with_skill", "previous_skill"], clean: true, storeSnapshotId });
}

export function previousVersionWithInvalidTrialInput(
  arm: "with_skill" | "previous_skill" = "previous_skill",
): RenderInput {
  const input = previousVersionInput();
  const unexpected = { name: "other-skill", path: "<sandbox>/other-skill/SKILL.md" };
  const reason = `an unexpected skill "${unexpected.name}" was activated (${unexpected.path})`;
  const trials = input.trials.map((result): TrialResult => {
    const { run, grading } = result;
    if (run.arm !== arm || run.trial !== 2 || grading.kind !== "execution") {
      return result;
    }
    return {
      run: {
        ...run,
        validForScoring: false,
        invalidReasons: [reason],
        activation: { verdict: "unknown", reason: "An unexpected skill was activated." },
        activatedSkills: run.activatedSkills.map((event) => ({
          ...event,
          ...unexpected,
          matchesExpected: false,
        })),
        activationCrossCheck: { agrees: true, rpcSkills: [unexpected.name] },
        skillFilesRead: [],
      },
      grading: {
        ...grading,
        graded: false,
        skippedReason: reason,
        passed: null,
        passedCount: 0,
        assertions: [],
      },
    };
  });
  return { ...input, trials, summary: summarizeAgain(input, trials) };
}

/** A trigger test with one positive and one negative case, two repeats, with-skill only. */
export function triggerInput(text: Text = plain): RenderInput {
  const labels = new Set<string>();
  const field: Text = (label, value) => {
    labels.add(label);
    return text(label, value);
  };

  const benchmarkId = field("benchmarkId", BENCHMARK);
  const suiteId = field("suiteId", "demo-suite");
  const positive: TriggerCase = {
    id: field("positiveId", "asks-for-report"),
    kind: "trigger",
    description: field("positiveDescription", "Names the report outright."),
    prompt: field("positivePrompt", "Which SKUs are below their reorder level?"),
    shouldInvoke: true,
    tags: [field("positiveTag", "core")],
  };
  const negative: TriggerCase = {
    id: field("negativeId", "unrelated"),
    kind: "trigger",
    prompt: field("negativePrompt", "Write a haiku about Mondays."),
    shouldInvoke: false,
    tags: [],
  };
  const suite: Suite = {
    schemaVersion: 1,
    id: suiteId,
    skillName: field("skillName", SKILL),
    cases: [positive, negative],
  };
  const plan = planOf(suite.cases, ["with_skill"], 2);
  const manifest = makeManifest({
    benchmarkId,
    kind: "trigger",
    plan,
    arms: ["with_skill"],
    repeats: 2,
    skill: {
      name: suite.skillName,
      skillMdSha256: HASH_B,
      snapshotSha256: HASH_A,
      snapshotDir: "candidate.snapshot",
    },
    suite: { id: suiteId, sha256: HASH_C, snapshotFile: "suite.snapshot.json" },
  });

  const outcomes: Record<string, "TP" | "FN" | "TN" | "FP"> = {
    [`${positive.id}#1`]: "TP",
    [`${positive.id}#2`]: "FN",
    [`${negative.id}#1`]: "TN",
    [`${negative.id}#2`]: "TN",
  };
  const trials = plan.map((entry) => {
    const outcome = outcomes[`${entry.evalId}#${entry.trial}`] ?? "TN";
    const verdict = outcome === "TP" || outcome === "FP" ? "invoked" : "not_invoked";
    const reason = field("activationReason", "No skill.invoked event was recorded.");
    return triggerTrial({
      evalId: entry.evalId,
      trial: entry.trial,
      outcome,
      run: {
        benchmarkId,
        activation: {
          verdict,
          reason,
          firstToolCall: verdict === "invoked" ? { tool: "skill", skill: suite.skillName } : null,
          firstToolVerdict: { verdict, reason },
        },
      },
    });
  });

  return {
    manifest,
    summary: summarizeBenchmark({ manifest, suite, trials, generatedAt: GENERATED_AT }),
    suite,
    trials,
    comparisons: [],
    notes: { interrupted: [], warnings: [] },
    transcripts: new Map(),
    labels: [...labels],
  };
}

/**
 * The trigger test again, with trials the matrix leaves out. Both trials of the positive case were
 * forced, one trial of the negative case timed out, and the other was a false positive. The forced
 * count (2) differs from the invalid count (1), so a swapped column shows; the positive case has
 * no graded trial and the negative case has one in every trial's place.
 */
export function forcedAndInvalidTriggerInput(): RenderInput {
  const input = triggerInput();
  const outcomes: Record<string, TriggerOutcome> = {
    "asks-for-report#1": "forced",
    "asks-for-report#2": "forced",
    "unrelated#1": "invalid",
    "unrelated#2": "FP",
  };
  const trials = input.trials.map((trial) =>
    triggerTrial({
      evalId: trial.run.evalId,
      trial: trial.run.trial,
      outcome: outcomes[`${trial.run.evalId}#${trial.run.trial}`] ?? "TN",
      run: { benchmarkId: input.manifest.benchmarkId },
    }),
  );
  return { ...input, trials, summary: summarizeAgain(input, trials) };
}

/** The two kinds of benchmark, each with the function that builds its input. */
export const KINDS = [
  ["evaluation", evalInput],
  [
    "evaluation graded and compared by a model",
    (text?: Text) => evalInput(text, { modelGraded: true, blindCompared: true }),
  ],
  ["trigger test", triggerInput],
] as const;

/** A 1x1 PNG, the smallest real image a preview can embed. */
export const PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/**
 * Everything the review page adds, built around `input` with `text` in every free-text field:
 * previews of each saved output (text in trial 1, an image in trial 2, none in trial 3), an earlier
 * version with a changed description and SKILL.md, the analysis with a missing-file finding, a
 * feedback.json for the first case and the whole, and a loader note.
 */
export function reviewDataFor(
  input: RenderInput,
  text: Text = plain,
): { review: ReviewData; labels: string[] } {
  const labels = new Set<string>();
  const field: Text = (label, value) => {
    labels.add(label);
    return text(label, value);
  };
  const previews = new Map<string, Map<string, OutputPreview>>();
  for (const { run } of input.trials) {
    const saved = run.outputs.filter((output) => output.saved);
    if (saved.length === 0) continue;
    const preview: OutputPreview =
      run.trial === 1
        ? {
            kind: "text",
            format: "json",
            text: field("previewText", '{ "rows": 3 }'),
            truncated: true,
            validJson: null,
          }
        : run.trial === 2
          ? { kind: "image", mime: "image/png", base64: PIXEL_PNG_BASE64 }
          : { kind: "none", reason: "the saved copy is missing" };
    previews.set(run.runId, new Map(saved.map((output) => [output.path, preview])));
  }
  const diff: TreeDiff = {
    before: "before",
    after: "after",
    identical: false,
    counts: { added: 0, removed: 0, modified: 1, unchanged: 2 },
    changes: [
      {
        path: field("diffPath", "SKILL.md"),
        status: "modified",
        toolSide: false,
        before: { sha256: HASH_A, bytes: 100 },
        after: { sha256: HASH_B, bytes: 120 },
        content: {
          kind: "text",
          added: 1,
          removed: 1,
          hunks: [
            {
              aStart: 1,
              aLen: 2,
              bStart: 1,
              bLen: 2,
              ops: [
                { kind: "same", text: field("diffSame", "# Stock report"), a: 1, b: 1 },
                { kind: "del", text: field("diffRemoved", "Old step."), a: 2 },
                { kind: "add", text: field("diffAdded", "New step."), b: 2 },
              ],
            },
          ],
          notes: [],
        },
      },
    ],
  };
  const loaded: LoadedBenchmark = {
    dir: "benchmark",
    manifest: input.manifest,
    suite: input.suite,
    trials: input.trials,
    comparisons: input.comparisons,
    interrupted: [...input.notes.interrupted],
    warnings: [...input.notes.warnings],
  };
  const analysis = analyzeBenchmark(loaded, {
    diagnostics: [
      {
        severity: "warning",
        code: "RESOURCE_MISSING",
        file: "SKILL.md",
        line: 7,
        message: field("diagnosticMessage", "SKILL.md links to references/missing.md."),
      },
    ],
  });
  const reviews: Feedback["reviews"] = input.suite.cases.map((testCase, index) =>
    index === 0
      ? { caseId: testCase.id, decision: "good", comment: field("caseComment", "Keep this.") }
      : { caseId: testCase.id, decision: "unreviewed", comment: "" },
  );
  const feedback: Feedback = {
    schemaVersion: 1,
    benchmarkId: input.manifest.benchmarkId,
    skill: { name: input.manifest.skill.name, snapshotSha256: input.manifest.skill.snapshotSha256 },
    exportedAt: "2026-11-16T09:30:00.000Z",
    status: reviews.every((review) => review.decision !== "unreviewed")
      ? "complete"
      : "in-progress",
    overall: { decision: "needs-work", comment: field("overallComment", "Shorter summaries.") },
    reviews,
  };
  return {
    review: {
      previews,
      versions: {
        before: {
          name: field("beforeName", "demo-skill-old"),
          description: field("beforeDescription", "Summarizes stock."),
          snapshotId: field("snapshotId", "snap-1"),
        },
        after: {
          name: input.manifest.skill.name,
          description: field("afterDescription", "Summarizes stock levels."),
        },
        diff,
      },
      analysis,
      feedback,
      notes: [field("reviewNote", "feedback.json in this folder is not shown.")],
    },
    labels: [...labels],
  };
}
