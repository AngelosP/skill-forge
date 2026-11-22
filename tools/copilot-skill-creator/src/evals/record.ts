import path from "node:path";
import type { AgentRunResult, ToolEventRecord } from "../runtime/copilot/types.ts";
import { runtimeLeftNote } from "../runtime/isolation/leftover.ts";
import type { OutputFile } from "../runtime/isolation/workspace.ts";
import {
  ARTIFACT_SCHEMA_VERSION,
  type Arm,
  type CaseKind,
  MAX_RECORDED_REJECTIONS,
  type RunRecord,
} from "../schemas/run.ts";
import type { LoadedSkill } from "../skills/repository.ts";
import { sha256Hex } from "../utils/hash.ts";
import { isInside, stripExtendedPrefix, toPosix } from "../utils/paths.ts";
import { plural } from "../utils/text.ts";
import type { TrialValidity } from "./grader.ts";

/** Stored in every run record so a reader sees what the isolation was, and what it was not. */
export const ISOLATION_DESCRIPTION =
  "Each trial runs in its own temporary workspace and runtime home. The model is offered a fixed " +
  "set of file tools (no shell, web or MCP), and a permission callback rejects anything outside " +
  "the workspace and the skill snapshot. This is not an operating-system sandbox.";

export interface RunRecordInput {
  benchmarkId: string;
  suiteId: string;
  runId: string;
  evalId: string;
  caseKind: CaseKind;
  arm: Arm;
  trial: number;
  prompt: string;
  model: string;
  /** What the runner returned, or a stand-in the executor made when the run never started. */
  result: AgentRunResult;
  validity: TrialValidity;
  /** The snapshot this arm was offered; null for the no-skill arm. */
  snapshot: Pick<LoadedSkill, "name" | "treeSha256" | "skillMdSha256" | "dir" | "files"> | null;
  fixtureSha256: string | null;
  /** The benchmark folder; paths inside it are written relative to it. */
  benchmarkDir: string;
  /** The trial's working directory, which relative paths in tool calls are resolved against. */
  workspaceDir: string;
  /** Selects Windows or POSIX path rules, so the same input gives the same record on any host. */
  platform: NodeJS.Platform;
  environment: { os: string; node: string };
  permissionsProfile: RunRecord["permissionsProfile"];
  isolation: RunRecord["isolation"];
  outputs: readonly OutputFile[];
  /** Relative paths of the outputs that were copied into the benchmark folder. */
  savedOutputs: ReadonlySet<string>;
  deletedFixtureFiles: readonly string[];
  /** Benchmark-relative path of this trial's events file. */
  eventsFile: string;
  eventCount: number;
  /** Failures of the harness itself, as opposed to the run's own `result.error`. */
  executorErrors: readonly { code: string; message: string }[];
  warnings: readonly string[];
  sandboxRemoved: boolean;
}

function flavorOf(platform: NodeJS.Platform): typeof path {
  return platform === "win32" ? path.win32 : path.posix;
}

/** Writes a path relative to the benchmark folder when it lies inside it, and leaves it alone otherwise. */
export function benchmarkRelative(
  target: string,
  benchmarkDir: string,
  platform: NodeJS.Platform,
): string {
  const flavor = flavorOf(platform);
  const clean = stripExtendedPrefix(target);
  if (!flavor.isAbsolute(clean) || !isInside(benchmarkDir, clean, platform)) return target;
  const relative = flavor.relative(benchmarkDir, clean);
  return relative === "" ? "." : toPosix(relative);
}

function viewedPath(event: ToolEventRecord): string | null {
  if (event.tool !== "view" || event.success !== true) return null;
  const args = event.arguments;
  if (typeof args !== "object" || args === null) return null;
  const value = (args as Record<string, unknown>).path;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Files of the offered skill (the candidate, or the earlier version on that arm) that the model
 * opened with `view`, relative to the skill folder, in the order they were first read. Only a
 * successful `view` of a file that is part of the snapshot counts: `grep` and `glob` search
 * without opening a file, and loading the skill through the `skill` tool is recorded as an
 * activation, not as a read.
 */
export function skillFilesRead(
  toolEvents: readonly ToolEventRecord[],
  skill: Pick<LoadedSkill, "dir" | "files">,
  workspaceDir: string,
  platform: NodeJS.Platform,
): string[] {
  const flavor = flavorOf(platform);
  const fold = (relative: string) => (platform === "win32" ? relative.toLowerCase() : relative);
  const known = new Map(skill.files.map((file) => [fold(file.relativePath), file.relativePath]));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const event of toolEvents) {
    const raw = viewedPath(event);
    if (raw === null) continue;
    const absolute = flavor.resolve(workspaceDir, stripExtendedPrefix(raw));
    if (!isInside(skill.dir, absolute, platform)) continue;
    const listed = known.get(fold(toPosix(flavor.relative(skill.dir, absolute))));
    if (listed === undefined || seen.has(listed)) continue;
    seen.add(listed);
    result.push(listed);
  }
  return result;
}

function toolCallSummary(events: readonly ToolEventRecord[]): RunRecord["toolCalls"] {
  const counts = new Map<string, number>();
  let failed = 0;
  for (const event of events) {
    // Zod drops a "__proto__" key from a record, which would leave the counts short of the total.
    const name = event.tool === "__proto__" ? "__proto__ (renamed)" : event.tool;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (event.success === false) failed += 1;
  }
  return { total: events.length, failed, byTool: Object.fromEntries(counts) };
}

/**
 * Builds the `run.json` object for one trial. It only arranges what the runner and the executor
 * observed; the verdicts come from the grader. The caller redacts and scrubs the result, then
 * validates it against the schema before writing it.
 */
export function buildRunRecord(input: RunRecordInput): RunRecord {
  const { result, snapshot, platform, benchmarkDir } = input;
  const relative = (p: string) => benchmarkRelative(p, benchmarkDir, platform);

  const rejected = result.permissionDecisions.filter((d) => d.decision === "reject");
  const warnings = [...input.warnings];
  const runtimeLeft = runtimeLeftNote(result.cleanup);
  if (runtimeLeft !== null) warnings.push(runtimeLeft);
  if (result.activationCrossCheck.agrees === false) {
    const reported = result.activationCrossCheck.rpcSkills;
    warnings.push(
      `The SDK's own list of invoked skills disagreed with the event stream${
        reported ? ` (it reported: ${reported.length > 0 ? reported.join(", ") : "none"})` : ""
      }.`,
    );
  }
  if (rejected.length > MAX_RECORDED_REJECTIONS) {
    warnings.push(
      `${rejected.length - MAX_RECORDED_REJECTIONS} further permission rejections are counted but not listed.`,
    );
  }
  if (result.mediation.sessionFolderWrites > 0) {
    warnings.push(
      `${plural(result.mediation.sessionFolderWrites, "file-tool call")} wrote into the runtime's own session folder, which is not collected as outputs.`,
    );
  }

  const errors = [
    ...(result.error ? [{ code: result.error.code as string, message: result.error.message }] : []),
    ...input.executorErrors,
  ];

  return {
    schemaVersion: ARTIFACT_SCHEMA_VERSION,
    runId: input.runId,
    benchmarkId: input.benchmarkId,
    suiteId: input.suiteId,
    evalId: input.evalId,
    caseKind: input.caseKind,
    arm: input.arm,
    trial: input.trial,
    status: result.status,
    validForScoring: input.validity.validForScoring,
    invalidReasons: [...input.validity.invalidReasons],

    model: input.model,
    sdkVersion: result.runtime.sdkVersion,
    runtimeVersion: result.runtime.runtimeVersion,
    protocolVersion: result.runtime.protocolVersion,

    skillName: snapshot?.name ?? null,
    skillSha256: snapshot?.treeSha256 ?? null,
    skillMdSha256: snapshot?.skillMdSha256 ?? null,
    fixtureSha256: input.fixtureSha256,
    promptSha256: sha256Hex(input.prompt),

    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    wallTimeMs: result.wallTimeMs,
    startupMs: result.startupMs,

    activationMode: result.activationMode,
    activation: {
      verdict: result.activation.verdict,
      reason: result.activation.reason,
      firstToolCall: result.activation.firstToolCall,
      firstToolVerdict: result.activation.firstToolVerdict,
    },
    activatedSkills: result.activatedSkills.map((skill) => ({
      name: skill.name,
      path: relative(skill.path),
      contentSha256: skill.contentSha256,
      timestamp: skill.timestamp,
      trigger: skill.trigger,
      source: skill.source,
      eventId: skill.eventId,
      invokedAtTurn: skill.invokedAtTurn,
      matchesExpected: skill.matchesExpected,
    })),
    activationCrossCheck: {
      agrees: result.activationCrossCheck.agrees,
      rpcSkills: result.activationCrossCheck.rpcSkills,
    },
    skillFilesRead: snapshot
      ? skillFilesRead(result.toolEvents, snapshot, input.workspaceDir, platform)
      : [],

    catalog: {
      ok: result.catalog.ok,
      expected: result.catalog.expected.map((entry) => ({
        name: entry.name,
        path: relative(entry.skillMdPath),
      })),
      actual: result.catalog.actual.map((entry) => ({
        name: entry.name,
        path: relative(entry.path),
        source: entry.source,
        enabled: entry.enabled,
      })),
      problems: [...result.catalog.problems],
    },
    surface: result.surface
      ? {
          ok: result.surface.ok,
          tools: result.surface.tools ? [...result.surface.tools] : null,
          mcpServers: result.surface.mcpServers
            ? result.surface.mcpServers.map((server) => ({
                name: server.name,
                status: server.status,
                source: server.source,
              }))
            : null,
          problems: [...result.surface.problems],
        }
      : null,

    tokenUsage: result.tokenUsage
      ? {
          input: result.tokenUsage.input,
          output: result.tokenUsage.output,
          total: result.tokenUsage.total,
          cacheRead: result.tokenUsage.cacheRead,
          cacheWrite: result.tokenUsage.cacheWrite,
          apiCalls: result.tokenUsage.apiCalls,
          premiumRequests: result.tokenUsage.premiumRequests,
          models: [...result.tokenUsage.models],
        }
      : null,

    permissionsProfile: { ...input.permissionsProfile },
    permissions: {
      total: result.permissionDecisions.length,
      approved: result.permissionDecisions.length - rejected.length,
      rejected: rejected.length,
      rejections: rejected.slice(0, MAX_RECORDED_REJECTIONS).map((d) => ({
        kind: d.kind,
        target: d.target,
        reason: d.reason,
      })),
    },
    toolCalls: toolCallSummary(result.toolEvents),
    mediation: {
      fileCalls: result.mediation.fileCalls,
      mediated: result.mediation.mediated,
      unmediated: { ...result.mediation.unmediated },
      sessionFolderWrites: result.mediation.sessionFolderWrites,
      calls: result.mediation.calls.map((call) => ({ ...call })),
    },

    environment: {
      os: input.environment.os,
      node: input.environment.node,
      isolation: ISOLATION_DESCRIPTION,
    },
    isolation: { ...input.isolation },

    outputs: input.outputs.map((file) => ({
      path: file.relativePath,
      sha256: file.sha256,
      bytes: file.bytes,
      status: file.status,
      saved: input.savedOutputs.has(file.relativePath),
    })),
    deletedFixtureFiles: [...input.deletedFixtureFiles],

    errors,
    warnings,
    cleanup: {
      disconnected: result.cleanup.disconnected,
      sessionDeleted: result.cleanup.sessionDeleted,
      stopped: result.cleanup.stopped,
      forced: result.cleanup.forced,
      errors: [...result.cleanup.errors],
      sandboxRemoved: input.sandboxRemoved,
    },

    eventsFile: input.eventsFile,
    eventCount: input.eventCount,
    eventsRedacted: true,
  };
}
