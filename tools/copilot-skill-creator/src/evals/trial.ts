import path from "node:path";
import type { z } from "zod";
import { serializeEvents } from "../runtime/copilot/events.ts";
import type { CopilotRunner, RunOutput } from "../runtime/copilot/runner.ts";
import type {
  ActivationMode,
  ActivationVerdict,
  AgentRunRequest,
  AgentRunResult,
  CleanupReport,
  RunStatus,
  SkillIdentity,
} from "../runtime/copilot/types.ts";
import { type Leftover, leftoverOf, type SandboxLeft } from "../runtime/isolation/leftover.ts";
import { emptyMediation } from "../runtime/isolation/mediation.ts";
import {
  collectOutputs,
  deletedFixtureFiles,
  leftoverSandboxOf,
  type OutputFile,
  type PreparedRun,
  prepareRun,
} from "../runtime/isolation/workspace.ts";
import {
  type Arm,
  type ExecutionGrading,
  type Grading,
  gradingSchema,
  type ModelGrader,
  type PlannedTrial,
  runRecordSchema,
  type TriggerOutcome,
  type TriggerRule,
} from "../schemas/run.ts";
import { type ExecutionCase, rubricCriteriaOf, type SuiteCase } from "../schemas/suite.ts";
import type { LoadedSkill } from "../skills/repository.ts";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { hashTree } from "../utils/fs-safe.ts";
import { sha256Hex } from "../utils/hash.ts";
import { redactDeep, redactText } from "../utils/redact.ts";
import {
  listIssues,
  runIdOf,
  saveOutputs,
  trialLabel as trialFolder,
  trialPaths,
  writeTrialArtifacts,
} from "./artifacts.ts";
import type { ComparedOutput } from "./comparator.ts";
import {
  assessTrial,
  gradeExecution,
  gradeTrigger,
  type RubricGrading,
  scoredVerdict,
  skipExecution,
  type TrialValidity,
} from "./grader.ts";
import { gatherMaterial, type MaterialFile, type RubricGrader } from "./model-grader.ts";
import { benchmarkRelative, buildRunRecord } from "./record.ts";
import { createScrubber, type PathMapping, scrubDeep } from "./scrub.ts";
import type { LoadedSuite, ResolvedFixture } from "./suite.ts";
import type { PreparedTaste } from "./taste-config.ts";
import type { TasteEvidence } from "./taste-evidence.ts";
import type { TasteGrader } from "./taste-session.ts";
import { parseFinalAnswer, renderTranscript } from "./transcript.ts";

/**
 * Both kinds of benchmark run under the same policy: the model may read the workspace and the
 * arm's snapshot, and write only inside the workspace. A trigger case needs no writes, but the
 * activation it measures must not depend on which tools happened to be on offer.
 */
const PERMISSIONS = { policy: "sandboxed-write", toolsProfile: "read-write" } as const;

/** What every trial of one benchmark shares. */
export interface TrialContext {
  runner: Pick<CopilotRunner, "run">;
  suite: LoadedSuite;
  /** The suite's cases by id. */
  cases: ReadonlyMap<string, SuiteCase>;
  benchmarkId: string;
  /** Canonical benchmark folder. */
  benchmarkDir: string;
  /** The only snapshot an arm is offered, or null when it has none. */
  snapshotFor: (arm: Arm) => LoadedSkill | null;
  triggerRule: TriggerRule;
  model: string;
  /**
   * "forced" injects the offered skill as `/name` would, before the case prompt; a trial that is
   * offered no skill always runs "auto".
   */
  activationMode: ActivationMode;
  /** Judges rubric criteria in a session of its own; null when no planned case has any. */
  rubricGrader: RubricGrader | null;
  taste?: PreparedTaste | null;
  tasteGrader?: TasteGrader | null;
  checkInputs?: (
    fixture: ResolvedFixture | null,
    workspaceDir: string | null,
    arm: Arm,
  ) => Promise<void>;
  /**
   * Keep what a scored execution trial produced, cleaned, on its report, for the blind
   * comparison that runs once both trials of its pair are done.
   */
  keepForComparison: boolean;
  timeoutMs: number;
  startupTimeoutMs: number | undefined;
  /** Canonical, already checked with `assertSafeSandboxRoot`. */
  sandboxRoot: string;
  platform: NodeJS.Platform;
  environment: { os: string; node: string };
  sdkVersion: string;
  /** The paths every trial shares (the benchmark folder, the home folder); a trial adds its sandbox. */
  scrubMappings: readonly PathMapping[];
  knownSecrets: readonly string[];
  signal: AbortSignal | undefined;
  now: () => Date;
  /**
   * Called once, when a trial ends, if it left a runtime or a workspace behind. It runs even when
   * the trial ends in an exception, so that what a failure leaves behind is still told.
   */
  onLeftover: (leftover: Leftover) => void;
}

/** What a finished trial tells the scheduler; everything else is in its artifacts. */
export interface TrialReport {
  evalId: string;
  arm: Arm;
  trial: number;
  status: RunStatus;
  validForScoring: boolean;
  verdict: ActivationVerdict;
  /** Set for a trigger trial. */
  outcome: TriggerOutcome | null;
  /** Set for a graded execution trial. */
  passed: boolean | null;
  wallTimeMs: number;
  /**
   * What the trial produced, as a blind comparator is shown it; set only when the context keeps
   * it and the trial was scored and graded.
   */
  compared: ComparedOutput | null;
  tasteFailed?: boolean;
  tasteFailure?: string;
}

interface ExecutorError {
  code: string;
  message: string;
}

function harnessError(action: string, error: unknown): ExecutorError {
  return {
    code: errorCode(error) ?? "INTERNAL",
    message: `Could not ${action}: ${errorMessage(error)}`,
  };
}

/** A trial as the progress lines name it. */
function trialLabel(planned: PlannedTrial): string {
  const arms = {
    with_skill: "with skill",
    without_skill: "without skill",
    previous_skill: "previous skill",
  };
  const arm = arms[planned.arm];
  return `${planned.evalId}, ${arm}, trial ${planned.trial}`;
}

/** Stands in for a run that never produced a result, so the trial can still be recorded as invalid. */
function neverStarted(
  ctx: Pick<TrialContext, "now" | "sdkVersion">,
  runId: string,
  expectedSkill: SkillIdentity | undefined,
  activationMode: ActivationMode,
): AgentRunResult {
  const at = ctx.now().toISOString();
  return {
    runId,
    status: "failed",
    activationMode,
    activatedSkills: [],
    activation: {
      verdict: "unknown",
      reason: "The session did not start, so no activation could be observed.",
      expected: expectedSkill ?? null,
      matching: [],
      unrelated: [],
      firstToolCall: null,
      firstToolVerdict: {
        verdict: "unknown",
        reason: "The session did not start, so no activation could be observed.",
      },
    },
    catalog: {
      ok: false,
      expected: expectedSkill ? [expectedSkill] : [],
      actual: [],
      problems: ["the run never started"],
    },
    surface: null,
    messages: [],
    toolEvents: [],
    permissionDecisions: [],
    mediation: emptyMediation(),
    wallTimeMs: 0,
    startupMs: 0,
    startedAt: at,
    finishedAt: at,
    tokenUsage: null,
    cleanup: {
      disconnected: false,
      sessionDeleted: false,
      stopped: null,
      forced: false,
      errors: [],
    },
    runtime: {
      sdkVersion: ctx.sdkVersion,
      runtimeVersion: null,
      protocolVersion: null,
      managedSettingsSource: null,
      managedSettingsFailClosed: null,
    },
    activationCrossCheck: { agrees: null, rpcSkills: null },
  };
}

type SkillOffer = Pick<AgentRunRequest, "skillPaths" | "expectedCatalog" | "expectedSkill">;

function skillOffer(snapshot: LoadedSkill | null): SkillOffer {
  if (snapshot === null) return { skillPaths: [], expectedCatalog: [] };
  const expectedSkill = { name: snapshot.name, skillMdPath: snapshot.skillMdPath };
  // The runtime discovers skills in a folder containing just this arm's snapshot.
  return {
    skillPaths: [path.dirname(snapshot.dir)],
    expectedCatalog: [expectedSkill],
    expectedSkill,
  };
}

function buildRequest(
  ctx: TrialContext,
  testCase: SuiteCase,
  prepared: PreparedRun,
  runId: string,
  offer: SkillOffer,
  activationMode: ActivationMode,
): AgentRunRequest {
  return {
    runId,
    prompt: testCase.prompt,
    workspaceDir: prepared.workspaceDir,
    runtimeHomeDir: prepared.runtimeHomeDir,
    model: ctx.model,
    ...offer,
    activationMode,
    maxWallTimeMs: ctx.timeoutMs,
    ...(ctx.startupTimeoutMs === undefined ? {} : { startupTimeoutMs: ctx.startupTimeoutMs }),
    permissionPolicy: PERMISSIONS.policy,
    toolsProfile: PERMISSIONS.toolsProfile,
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  };
}

/**
 * The fixture on disk must be what the suite was loaded with, and what the workspace was copied
 * from. A fixture that cannot be re-read is reported as changed: nothing has proven it intact.
 */
async function proveFixture(
  fixture: ResolvedFixture | null,
  prepared: PreparedRun | null,
  warnings: string[],
): Promise<boolean | null> {
  if (fixture === null) return null;
  try {
    const now = await hashTree(fixture.path);
    if (now.sha256 !== fixture.sha256) return false;
    return prepared === null || prepared.fixture.sha256 === fixture.sha256;
  } catch (error) {
    warnings.push(`The source fixture could not be checked again: ${errorMessage(error)}`);
    return false;
  }
}

async function proveSnapshot(
  snapshot: LoadedSkill,
  label: "candidate" | "baseline",
  warnings: string[],
): Promise<boolean> {
  try {
    return (await hashTree(snapshot.dir)).sha256 === snapshot.treeSha256;
  } catch (error) {
    warnings.push(`The ${label} snapshot could not be checked again: ${errorMessage(error)}`);
    return false;
  }
}

async function grade(
  testCase: SuiteCase,
  verdict: ActivationVerdict,
  triggerRule: TriggerRule,
  validity: TrialValidity,
  outputs: readonly OutputFile[],
  rubricFor: (testCase: ExecutionCase) => Promise<RubricGrading | null>,
  tasteFor: (testCase: ExecutionCase) => Promise<ExecutionGrading["taste"]>,
): Promise<Grading> {
  if (testCase.kind === "trigger") {
    return gradeTrigger(testCase, verdict, validity, triggerRule);
  }
  if (!validity.validForScoring) {
    return skipExecution(testCase, validity.invalidReasons.join("; "));
  }
  return gradeExecution(testCase, outputs, await rubricFor(testCase), await tasteFor(testCase));
}

/** Validates what the executor itself built; a mismatch is a defect here, not a bad trial. */
function checked<S extends z.ZodType>(schema: S, value: unknown, label: string): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new SkillforgeError(
      "INTERNAL",
      `The ${label} of a trial did not match its own schema:\n${listIssues(parsed.error)}`,
    );
  }
  return parsed.data;
}

/**
 * Runs one trial from an empty sandbox to its artifacts on disk.
 *
 * A problem with the trial itself (the run failed, the output folder could not be read, grading
 * threw) is recorded and makes the trial invalid; the benchmark carries on. Only a failure to
 * write the artifacts, or a record that breaks its own schema, is thrown, because then the
 * benchmark can no longer say what happened.
 */
export async function runTrial(ctx: TrialContext, planned: PlannedTrial): Promise<TrialReport> {
  const testCase = ctx.cases.get(planned.evalId);
  if (testCase === undefined || testCase.kind !== planned.caseKind) {
    throw new SkillforgeError(
      "INTERNAL",
      `The plan lists "${planned.evalId}" as a ${planned.caseKind} case, and the suite has no such case.`,
    );
  }
  if (
    testCase.kind === "execution" &&
    testCase.assertions.some((a) => a.type === "taste") &&
    !ctx.taste
  ) {
    throw new SkillforgeError("USAGE", "--taste-judge is required for taste checks.");
  }
  const snapshot = ctx.snapshotFor(planned.arm);
  if ((snapshot === null) !== (planned.arm === "without_skill")) {
    throw new SkillforgeError(
      "INTERNAL",
      `The ${planned.arm} arm has an inconsistent snapshot assignment.`,
    );
  }
  const offer = skillOffer(snapshot);
  const activationMode = snapshot === null ? "auto" : ctx.activationMode;
  const fixture = ctx.suite.fixtureOf(testCase);
  const paths = trialPaths(ctx.benchmarkDir, planned.evalId, planned.arm, planned.trial);
  const runId = runIdOf(ctx.benchmarkId, planned.evalId, planned.arm, planned.trial);
  const errors: ExecutorError[] = [];
  const warnings: string[] = [];

  let prepared: PreparedRun | null = null;
  let sandboxRemoved = false;
  let removalTried = false;
  // What was left behind, in one place that the closure below can write and the code after it can read.
  const left: { sandbox: SandboxLeft | null; runtime: CleanupReport | null } = {
    sandbox: null,
    runtime: null,
  };
  const removeSandbox = async (): Promise<void> => {
    if (prepared === null || removalTried) return;
    removalTried = true;
    try {
      await prepared.cleanup();
      sandboxRemoved = true;
    } catch (error) {
      left.sandbox = { dir: prepared.sandboxDir, reason: errorMessage(error) };
      warnings.push(`The temporary workspace could not be removed: ${errorMessage(error)}`);
    }
  };

  try {
    try {
      prepared = await prepareRun({
        sandboxRoot: ctx.sandboxRoot,
        ...(fixture ? { fixturePath: fixture.path } : {}),
        beforeCopy: async () => {
          await ctx.checkInputs?.(fixture, null, planned.arm);
        },
      });
    } catch (error) {
      errors.push(harnessError("prepare the trial's workspace", error));
      // prepareRun removes what it made when it fails; a folder is left only when it could not.
      left.sandbox = leftoverSandboxOf(error);
      sandboxRemoved = left.sandbox === null;
    }

    let output: RunOutput;
    if (prepared === null) {
      output = {
        result: neverStarted(ctx, runId, offer.expectedSkill, activationMode),
        rawEvents: [],
      };
    } else {
      try {
        await ctx.checkInputs?.(fixture, prepared.workspaceDir, planned.arm);
        output = await ctx.runner.run(
          buildRequest(ctx, testCase, prepared, runId, offer, activationMode),
        );
      } catch (error) {
        errors.push(harnessError("run the session", error));
        output = {
          result: neverStarted(ctx, runId, offer.expectedSkill, activationMode),
          rawEvents: [],
        };
      }
    }
    const { result, rawEvents } = output;
    left.runtime = result.cleanup;
    const scored = scoredVerdict(planned.caseKind, result.activation, ctx.triggerRule);

    // An unreadable workspace must not look like an empty one: that would report every fixture
    // file as deleted, and an execution case would be graded against nothing.
    let outputs: OutputFile[] = [];
    let deleted: string[] = [];
    let collected = false;
    if (prepared !== null) {
      try {
        outputs = await collectOutputs(prepared.workspaceDir, prepared.fixture.files);
        deleted = deletedFixtureFiles(prepared.fixture.files, outputs);
        collected = true;
      } catch (error) {
        errors.push(harnessError("collect the trial's output files", error));
      }
    }

    const sourceFixtureUnchanged = await proveFixture(fixture, prepared, warnings);
    const snapshotUnchanged =
      snapshot === null
        ? null
        : await proveSnapshot(
            snapshot,
            planned.arm === "previous_skill" ? "baseline" : "candidate",
            warnings,
          );

    const assess = (): TrialValidity =>
      assessTrial({
        arm: planned.arm,
        caseKind: planned.caseKind,
        activationMode,
        status: result.status,
        triggerRule: ctx.triggerRule,
        verdict: scored.verdict,
        activationReason: scored.reason,
        activations: result.activatedSkills,
        catalogOk: result.catalog.ok,
        surfaceOk: result.surface?.ok ?? null,
        sourceFixtureUnchanged,
        snapshotUnchanged,
        mediation: result.mediation,
        executorErrors: errors.map((error) => error.message),
      });

    // Built before grading, because the model grader is shown only text cleaned as the records are.
    const sandboxDir = prepared?.sandboxDir ?? left.sandbox?.dir ?? null;
    const scrub = createScrubber([
      ...ctx.scrubMappings,
      ...(sandboxDir === null ? [] : [{ path: sandboxDir, replacement: "<sandbox>" }]),
    ]);
    const redaction = { knownSecrets: ctx.knownSecrets };
    const clean = <T>(value: T): T => scrubDeep(redactDeep(value, redaction), scrub);
    const cleanText = (text: string): string => scrub(redactText(text, redaction));

    // Read once, for the rubric grader and the blind comparison alike.
    let material: Promise<MaterialFile[]> | null = null;
    const materialOf = () => {
      material ??= gatherMaterial(outputs, cleanText);
      return material;
    };
    const finalAnswer = result.finalAnswer ? cleanText(result.finalAnswer) : null;

    // A grader session that ran is recorded on the trial even when it failed.
    let modelGrader: ModelGrader | null = null;
    let stage = "grade the trial";
    const rubricFor = async (execution: ExecutionCase): Promise<RubricGrading | null> => {
      const criteria = rubricCriteriaOf(execution);
      if (criteria.length === 0) return null;
      if (ctx.rubricGrader === null) {
        throw new SkillforgeError(
          "INTERNAL",
          `Case "${execution.id}" has rubric criteria, and the benchmark has no model grader for them.`,
        );
      }
      stage = "grade the rubric criteria";
      const graded = await ctx.rubricGrader.grade({
        label: `${planned.evalId}-${planned.arm}-${trialFolder(planned.trial)}`,
        task: cleanText(execution.prompt),
        finalAnswer,
        files: await materialOf(),
        deleted,
        criteria,
      });
      modelGrader = graded.session;
      if (!graded.ok) throw graded.error;
      stage = "grade the trial";
      return { verdicts: graded.verdicts, grader: graded.session };
    };
    let tasteEvidence: TasteEvidence | null = null;
    const tasteFor = async (execution: ExecutionCase): Promise<ExecutionGrading["taste"]> => {
      if (!execution.assertions.some((a) => a.type === "taste")) return undefined;
      const configured = ctx.taste;
      if (!configured) throw new SkillforgeError("INTERNAL", "Taste configuration is missing.");
      if (configured.manifest.mode === "human") {
        return {
          mode: "human",
          state: "pending",
          label: null,
          session: null,
          reasons: ["Waiting for a saved human verdict."],
        };
      }
      if (!("certainty" in configured) || !ctx.tasteGrader)
        throw new SkillforgeError("INTERNAL", "Taste judge is missing.");
      const judged =
        finalAnswer === null
          ? {
              label: null,
              evidence: null,
              session: null,
              fingerprints: null,
              error: new Error("The trial has no final answer to judge."),
            }
          : await ctx.tasteGrader.grade(
              `${planned.evalId}-${planned.arm}-${trialFolder(planned.trial)}`,
              {
                task: cleanText(execution.prompt),
                output: finalAnswer,
              },
            );
      tasteEvidence = judged.fingerprints;
      const reasons = [...configured.certainty.reasons];
      if (judged.error !== null)
        reasons.push(`Taste judgment failed: ${errorMessage(judged.error)}`);
      const state = judged.label === null ? "failed" : configured.certainty.state;
      // The judge's rationale may paraphrase private examples: keep it out of warnings.
      if (state !== "current") warnings.push(`judge unverified (${state}): ${reasons.join("; ")}`);
      // Kept last and only with a label, so readers can tell it from certainty reasons.
      if (judged.evidence !== null && judged.label !== null) reasons.push(judged.evidence);
      return { mode: "ai", state, label: judged.label, session: judged.session, reasons };
    };

    let validity = assess();
    let grading: Grading;
    try {
      grading = await grade(
        testCase,
        scored.verdict,
        ctx.triggerRule,
        validity,
        outputs,
        rubricFor,
        tasteFor,
      );
    } catch (error) {
      errors.push(harnessError(stage, error));
      validity = assess();
      grading =
        testCase.kind === "trigger"
          ? gradeTrigger(testCase, scored.verdict, validity, ctx.triggerRule)
          : skipExecution(testCase, validity.invalidReasons.join("; "), modelGrader);
    }

    let compared: ComparedOutput | null = null;
    if (
      ctx.keepForComparison &&
      collected &&
      grading.kind === "execution" &&
      grading.graded &&
      validity.validForScoring
    ) {
      try {
        compared = { finalAnswer, files: await materialOf(), deleted };
      } catch (error) {
        warnings.push(
          `The outputs could not be kept for the blind comparison: ${errorMessage(error)}`,
        );
      }
    }

    // Grading and saving read the sandbox, so it is removed only after both.
    let savedOutputs = new Set<string>();
    if (collected) {
      const saved = await saveOutputs(paths.outputsDir, outputs);
      savedOutputs = saved.saved;
      warnings.push(...saved.warnings);
    }
    await removeSandbox();

    const record = checked(
      runRecordSchema,
      clean(
        buildRunRecord({
          benchmarkId: ctx.benchmarkId,
          suiteId: ctx.suite.id,
          runId,
          evalId: planned.evalId,
          caseKind: planned.caseKind,
          arm: planned.arm,
          trial: planned.trial,
          prompt: testCase.prompt,
          model: ctx.model,
          result,
          validity,
          snapshot,
          fixtureSha256: fixture?.sha256 ?? null,
          benchmarkDir: ctx.benchmarkDir,
          workspaceDir: prepared?.workspaceDir ?? ctx.sandboxRoot,
          platform: ctx.platform,
          environment: ctx.environment,
          permissionsProfile: PERMISSIONS,
          isolation: { sourceFixtureUnchanged, snapshotUnchanged },
          outputs,
          savedOutputs,
          deletedFixtureFiles: deleted,
          eventsFile: paths.eventsRelative,
          eventCount: rawEvents.length,
          executorErrors: errors,
          warnings,
          sandboxRemoved,
        }),
      ),
      "run record",
    );
    const events = scrub(serializeEvents(rawEvents, redaction));
    const transcript = scrub(
      redactText(
        renderTranscript({
          runId,
          evalId: planned.evalId,
          caseKind: planned.caseKind,
          arm: planned.arm,
          trial: planned.trial,
          model: ctx.model,
          status: result.status,
          validForScoring: validity.validForScoring,
          invalidReasons: validity.invalidReasons,
          verdict: scored.verdict,
          activationReason: scored.reason,
          snapshot:
            snapshot === null
              ? null
              : {
                  dir: benchmarkRelative(snapshot.dir, ctx.benchmarkDir, ctx.platform),
                  sha256: snapshot.treeSha256,
                },
          prompt: testCase.prompt,
          messages: result.messages,
          toolEvents: result.toolEvents,
          permissionDecisions: result.permissionDecisions,
          finalAnswer: result.finalAnswer,
        }),
        redaction,
      ),
    );

    const savedAnswer = parseFinalAnswer(transcript);
    if (
      grading.kind === "execution" &&
      grading.taste?.mode === "ai" &&
      ctx.taste?.manifest.mode === "ai" &&
      tasteEvidence !== null &&
      savedAnswer !== null &&
      finalAnswer !== null
    ) {
      grading.taste.binding = {
        runId,
        answerSha256: sha256Hex(savedAnswer),
        judgedAnswerSha256: sha256Hex(finalAnswer),
        examplesSha256: ctx.taste.manifest.examples.sha256,
        templateSha256: ctx.taste.manifest.promptSha256,
        evidence: tasteEvidence,
      };
    }
    const gradingRecord = checked(gradingSchema, clean(grading), "grading");
    await writeTrialArtifacts(paths, { record, grading: gradingRecord, events, transcript });

    return {
      evalId: planned.evalId,
      arm: planned.arm,
      trial: planned.trial,
      status: record.status,
      validForScoring: record.validForScoring,
      verdict: scored.verdict,
      outcome: gradingRecord.kind === "trigger" ? gradingRecord.outcome : null,
      passed: gradingRecord.kind === "execution" ? gradingRecord.passed : null,
      wallTimeMs: record.wallTimeMs,
      compared,
      ...(gradingRecord.kind === "execution" && gradingRecord.taste?.mode === "ai"
        ? {
            tasteFailed: gradingRecord.taste.state === "failed",
            ...(gradingRecord.taste.state === "failed"
              ? { tasteFailure: gradingRecord.taste.reasons.join("; ") }
              : {}),
          }
        : {}),
    };
  } finally {
    await removeSandbox();
    const leftover = leftoverOf(trialLabel(planned), {
      runtime: left.runtime,
      sandbox: left.sandbox,
    });
    if (leftover !== null) ctx.onLeftover(leftover);
  }
}
