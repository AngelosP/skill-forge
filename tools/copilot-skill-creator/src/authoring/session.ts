import { constants } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { createRunDir, randomSuffix, saveOutputs } from "../evals/artifacts.ts";
import {
  createScrubber,
  folderAndHomeMappings,
  type PathMapping,
  scrubDeep,
} from "../evals/scrub.ts";
import { serializeEvents } from "../runtime/copilot/events.ts";
import type { CopilotRunner, RunOutput } from "../runtime/copilot/runner.ts";
import type {
  AgentRunRequest,
  AgentRunResult,
  CleanupReport,
  RunStatus,
} from "../runtime/copilot/types.ts";
import {
  describeLeftover,
  type Leftover,
  leftoverOf,
  tryCleanup,
} from "../runtime/isolation/leftover.ts";
import { describeOutsideCalls } from "../runtime/isolation/mediation.ts";
import { writesOutsideWorkspace } from "../runtime/isolation/permissions.ts";
import {
  collectOutputs,
  type OutputFile,
  type PreparedRun,
  prepareRun,
} from "../runtime/isolation/workspace.ts";
import { type ErrorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { readTextLimited, writeFileImmutable, writeJsonImmutable } from "../utils/fs-safe.ts";
import { sha256File, sha256Hex } from "../utils/hash.ts";
import { resolveInside } from "../utils/paths.ts";
import { redactDeep, redactText } from "../utils/redact.ts";

/**
 * An authoring session runs under the same isolation as a no-skill trial: no skills, no MCP
 * servers, no shell and no network, and the permission policy allows writes only inside its own
 * temporary workspace. The runtime also lets a session write into its own session folder without
 * asking; nothing there is read back. The model produces files; the tool decides what to do with
 * them.
 */
const PERMISSIONS = { policy: "sandboxed-write", toolsProfile: "read-write" } as const;

export interface AuthoringDeps {
  runner: Pick<CopilotRunner, "run" | "preflight">;
  sdkVersion: string;
  toolVersion: string;
  platform: NodeJS.Platform;
  /** The user's home folder, replaced by a placeholder in every persisted record. */
  home: string;
  now?: () => Date;
  /** Aborting cancels the session in flight and refuses to start another. */
  signal?: AbortSignal;
  /** Exact secret values to remove from every record, besides the patterns that are always removed. */
  knownSecrets?: readonly string[];
  tokenSource?: string | null;
  /** A callback that throws is ignored: progress output must never fail a command. */
  onProgress?: (message: string) => void;
  /**
   * Takes what a session could not clean up. Without it, each leftover becomes a warning; a
   * benchmark passes it so its graders' leftovers are counted with those of its trials.
   */
  onLeftover?: (leftover: Leftover) => void;
}

export interface AuthoringSettings {
  model: string;
  /** Bounds prompt-to-idle for one session; startup has its own limit. */
  timeoutMs: number;
  startupTimeoutMs?: number;
  /** Where each session's temporary workspace is made. */
  sandboxRoot: string;
  /** What failure messages call a session; "authoring session" unless given. */
  noun?: string;
}

export interface SessionSpec {
  /** Names the session's folder in the record, so it is filename-safe. */
  label: string;
  prompt: string;
  /** A folder whose contents are copied into the session's workspace before it starts. */
  seedDir?: string;
  /**
   * Folders to make, empty, in the workspace before the model starts. The model's tools can
   * create a file but not the folder it goes in, so every folder it is meant to use must exist.
   */
  folders?: readonly string[];
  timeoutMs?: number;
}

/** What a session left in its workspace; valid only until the callback that received it returns. */
export interface SessionOutput {
  workspaceDir: string;
  /** Every file in the workspace, classified against the seed. */
  outputs: readonly OutputFile[];
  finalAnswer: string | null;
  /** What the model tried and was refused, such as running a command. */
  rejected: string[];
  /**
   * Files the model wrote with `create` or `edit` outside the workspace, named without the
   * runtime's session folder. They are never collected, so only this list shows they exist.
   */
  writtenElsewhere: string[];
}

export interface SessionSummary {
  label: string;
  folder: string;
  status: RunStatus;
  usable: boolean;
  failure: { code: ErrorCode; message: string } | null;
  wallTimeMs: number;
  /** Null when the runtime did not report it. */
  premiumRequests: number | null;
  filesWritten: number;
  rejectedPermissions: number;
}

const FALLBACK_CODE: Record<Exclude<RunStatus, "completed">, ErrorCode> = {
  failed: "SDK_ERROR",
  timed_out: "TIMEOUT",
  cancelled: "CANCELLED",
  blocked: "ENVIRONMENT",
};

const ENDED: Record<Exclude<RunStatus, "completed">, string> = {
  failed: "failed",
  timed_out: "ran out of time",
  cancelled: "was cancelled",
  blocked: "could not start",
};

/**
 * Why a finished session cannot be used, or null. A session that was not isolated is never used.
 * `noun` names the session in the message, as in "The grading session ran out of time".
 */
export function sessionFailure(
  result: AgentRunResult,
  noun = "authoring session",
): SkillforgeError | null {
  if (result.status !== "completed") {
    const code = result.error?.code ?? FALLBACK_CODE[result.status];
    const detail = result.error?.message ?? "the runtime gave no further details";
    return new SkillforgeError(code, `The ${noun} ${ENDED[result.status]}: ${detail}`);
  }
  if (!result.catalog.ok) {
    return new SkillforgeError(
      "CONTAMINATED_CATALOG",
      `The ${noun} was not isolated from other skills: ${result.catalog.problems.join("; ")}`,
    );
  }
  if (result.surface?.ok !== true) {
    const problems = result.surface?.problems ?? [];
    return new SkillforgeError(
      "CONTAMINATED_SURFACE",
      `The ${noun}'s tools could not be verified: ${
        problems.length > 0 ? problems.join("; ") : "the runtime did not report them"
      }`,
    );
  }
  return null;
}

export function recordId(kind: string, name: string, now: Date, suffix: string): string {
  const iso = now.toISOString();
  const stamp = `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}`;
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .slice(0, 24)
    .replace(/-+$/, "");
  return [stamp, kind, slug, suffix].filter((part) => part.length > 0).join("-");
}

/**
 * Copies workspace files out of a session's sandbox, byte for byte, proving each copy by its
 * hash. `destinationOf` maps a workspace path to a path under `destRoot`, or null to skip it.
 */
export async function copyOutputs(
  outputs: readonly OutputFile[],
  destRoot: string,
  destinationOf: (relativePath: string) => string | null,
): Promise<string[]> {
  const copied: string[] = [];
  for (const output of outputs) {
    const relative = destinationOf(output.relativePath);
    if (relative === null) continue;
    const destination = await resolveInside(destRoot, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(output.absolutePath, destination, constants.COPYFILE_EXCL);
    if ((await sha256File(destination)) !== output.sha256) {
      throw new SkillforgeError(
        "INTERNAL",
        `The copy of ${output.relativePath} does not match it.`,
      );
    }
    copied.push(relative);
  }
  return copied;
}

const MAX_SMALL_FILE_BYTES = 256 * 1024;

/** A path outside the workspace as a person would name it: without the runtime's session folder. */
export function shownPath(raw: string): string {
  const unified = raw.replaceAll("\\", "/");
  const inSessionFolder = /\/session-state\/[^/]+\/(?:files\/)?(.+)$/.exec(unified);
  return inSessionFolder?.[1] ?? (unified.split("/").at(-1) || unified);
}

/**
 * Makes `relative` (and its parents) inside a workspace. Where a file already has that name, such
 * as one the model wrote into a seed earlier, there is nothing to make and the session goes on.
 */
async function makeFolder(workspaceDir: string, relative: string): Promise<void> {
  const target = await resolveInside(workspaceDir, relative);
  try {
    await mkdir(target, { recursive: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST" && code !== "ENOTDIR") throw error;
  }
}

/** Reads a small file the model was asked to write, such as `assumptions.md`; null when absent. */
export async function readOutputText(
  outputs: readonly OutputFile[],
  relativePath: string,
): Promise<string | null> {
  const found = outputs.find((output) => output.relativePath === relativePath);
  if (!found) return null;
  return (await readTextLimited(found.absolutePath, MAX_SMALL_FILE_BYTES)).text;
}

/**
 * One command's worth of authoring sessions. It owns the record folder (every session's prompt,
 * events and files, with paths scrubbed and secrets removed) and numbers the sessions in order.
 */
export class AuthoringRun {
  readonly deps: AuthoringDeps;
  readonly settings: AuthoringSettings;
  readonly id: string;
  /** Canonical folder that holds this command's record. */
  readonly dir: string;
  readonly summaries: SessionSummary[] = [];
  readonly warnings: string[] = [];
  private readonly mappings: readonly PathMapping[];
  private counter = 0;

  private constructor(
    deps: AuthoringDeps,
    settings: AuthoringSettings,
    id: string,
    dir: string,
    mappings: readonly PathMapping[],
  ) {
    this.deps = deps;
    this.settings = settings;
    this.id = id;
    this.dir = dir;
    this.mappings = mappings;
  }

  /**
   * Makes the record folder under `baseDir`. Its name is made from the kind, the name and the
   * time, unless `id` fixes it, as for a record that belongs inside another one.
   */
  static async start(
    deps: AuthoringDeps,
    settings: AuthoringSettings,
    where: { baseDir: string; kind: string; name: string; id?: string },
  ): Promise<AuthoringRun> {
    const now = (deps.now ?? (() => new Date()))();
    const fixed = where.id;
    const { id, dir } = await createRunDir(where.baseDir, () =>
      fixed === undefined ? recordId(where.kind, where.name, now, randomSuffix()) : fixed,
    );
    const mappings = await folderAndHomeMappings(
      { path: dir, replacement: "<record>" },
      deps.home,
      deps.platform,
    );
    return new AuthoringRun(deps, settings, id, dir, mappings);
  }

  say(message: string): void {
    try {
      this.deps.onProgress?.(message);
    } catch {
      // Progress output is a courtesy; it must never fail the command.
    }
  }

  /** The premium requests the sessions reported, and how many sessions reported none. */
  usage(): { sessions: number; premiumRequests: number; unreported: number } {
    let premiumRequests = 0;
    let unreported = 0;
    for (const summary of this.summaries) {
      if (summary.premiumRequests === null) unreported += 1;
      else premiumRequests += summary.premiumRequests;
    }
    return { sessions: this.summaries.length, premiumRequests, unreported };
  }

  /**
   * Runs one session and hands what it left in its workspace to `use`, which must copy out
   * whatever it wants to keep: the sandbox is removed when this returns. A session that failed,
   * timed out or was not isolated throws, and `use` is not called, because files from such a
   * session prove nothing. Whatever happened is recorded either way.
   */
  async session<T>(spec: SessionSpec, use: (session: SessionOutput) => Promise<T>): Promise<T> {
    if (this.deps.signal?.aborted) {
      throw new SkillforgeError("CANCELLED", "Cancelled before the next session started.");
    }
    this.counter += 1;
    const folder = `${String(this.counter).padStart(2, "0")}-${spec.label}`;
    const sessionDir = path.join(this.dir, "sessions", folder);
    let prepared: PreparedRun | null = null;
    let runtimeCleanup: CleanupReport | null = null;
    try {
      prepared = await prepareRun({
        sandboxRoot: this.settings.sandboxRoot,
        ...(spec.seedDir === undefined ? {} : { fixturePath: spec.seedDir }),
      });
      for (const wanted of spec.folders ?? []) {
        await makeFolder(prepared.workspaceDir, wanted);
      }
      const output = await this.deps.runner.run(this.requestFor(spec, folder, prepared));
      runtimeCleanup = output.result.cleanup;

      let outputs: OutputFile[] = [];
      let problem: unknown = null;
      try {
        outputs = await collectOutputs(prepared.workspaceDir, prepared.fixture.files);
      } catch (error) {
        problem = error;
      }
      problem ??= sessionFailure(output.result, this.settings.noun);
      const elsewhere = await writesOutsideWorkspace(
        output.result.toolEvents,
        prepared.workspaceDir,
      );

      let produced: { value: T } | null = null;
      if (problem === null) {
        const rejected = output.result.permissionDecisions
          .filter((decision) => decision.decision === "reject")
          .map((decision) => `${decision.kind} ${decision.target ?? ""}`.trim());
        try {
          produced = {
            value: await use({
              workspaceDir: prepared.workspaceDir,
              outputs,
              finalAnswer: output.result.finalAnswer ?? null,
              rejected,
              writtenElsewhere: elsewhere.map(shownPath),
            }),
          };
        } catch (error) {
          problem = error;
        }
      }

      await this.persist({
        spec,
        folder,
        sessionDir,
        prepared,
        output,
        outputs,
        elsewhere,
        problem,
      });
      if (produced === null) throw problem;
      return produced.value;
    } finally {
      // Neither the removal nor the telling can throw, so the failure that matters is never masked.
      const leftover = leftoverOf(`the ${spec.label} session`, {
        runtime: runtimeCleanup,
        sandbox: prepared ? await tryCleanup(prepared) : null,
      });
      if (leftover !== null) {
        if (this.deps.onLeftover) this.deps.onLeftover(leftover);
        else this.warnings.push(describeLeftover(leftover));
      }
    }
  }

  private requestFor(spec: SessionSpec, folder: string, prepared: PreparedRun): AgentRunRequest {
    const { settings, deps } = this;
    return {
      runId: `${this.id}/${folder}`,
      prompt: spec.prompt,
      workspaceDir: prepared.workspaceDir,
      runtimeHomeDir: prepared.runtimeHomeDir,
      model: settings.model,
      skillPaths: [],
      expectedCatalog: [],
      activationMode: "auto",
      maxWallTimeMs: spec.timeoutMs ?? settings.timeoutMs,
      ...(settings.startupTimeoutMs === undefined
        ? {}
        : { startupTimeoutMs: settings.startupTimeoutMs }),
      permissionPolicy: PERMISSIONS.policy,
      toolsProfile: PERMISSIONS.toolsProfile,
      ...(deps.signal ? { signal: deps.signal } : {}),
    };
  }

  /** Writes the session's record. A record that cannot be written is a warning, never a failure. */
  private async persist(input: {
    spec: SessionSpec;
    folder: string;
    sessionDir: string;
    prepared: PreparedRun;
    output: RunOutput;
    outputs: readonly OutputFile[];
    /** Raw paths of files written outside the workspace; kept in the record as the model named them. */
    elsewhere: readonly string[];
    problem: unknown;
  }): Promise<void> {
    const { spec, folder, sessionDir, prepared, output, outputs, elsewhere, problem } = input;
    const { result, rawEvents } = output;
    const failure =
      problem === null
        ? null
        : {
            code: problem instanceof SkillforgeError ? problem.code : ("INTERNAL" as const),
            message: errorMessage(problem),
          };
    const summary: SessionSummary = {
      label: spec.label,
      folder,
      status: result.status,
      usable: problem === null,
      failure,
      wallTimeMs: result.wallTimeMs,
      premiumRequests: result.tokenUsage?.premiumRequests ?? null,
      filesWritten: outputs.filter((file) => file.status !== "unchanged").length,
      rejectedPermissions: result.permissionDecisions.filter((d) => d.decision === "reject").length,
    };
    this.summaries.push(summary);
    if (result.mediation.unmediated.outside > 0) {
      this.warnings.push(
        `In the ${spec.label} session, ${describeOutsideCalls(result.mediation, shownPath)}`,
      );
    }
    try {
      const scrub = createScrubber([
        ...this.mappings,
        { path: prepared.sandboxDir, replacement: "<sandbox>" },
      ]);
      const redaction = { knownSecrets: this.deps.knownSecrets ?? [] };
      const clean = <V>(value: V): V => scrubDeep(redactDeep(value, redaction), scrub);
      await mkdir(sessionDir, { recursive: true });
      await writeFileImmutable(
        path.join(sessionDir, "prompt.md"),
        scrub(redactText(spec.prompt, redaction)),
      );
      if (result.finalAnswer) {
        await writeFileImmutable(
          path.join(sessionDir, "answer.md"),
          `${scrub(redactText(result.finalAnswer, redaction))}\n`,
        );
      }
      await writeFileImmutable(
        path.join(sessionDir, "events.jsonl"),
        scrub(serializeEvents(rawEvents, redaction)),
      );
      await writeJsonImmutable(
        path.join(sessionDir, "session.json"),
        clean({
          schemaVersion: 1,
          ...summary,
          runId: `${this.id}/${folder}`,
          model: this.settings.model,
          promptSha256: sha256Hex(spec.prompt),
          startedAt: result.startedAt,
          finishedAt: result.finishedAt,
          startupMs: result.startupMs,
          tokenUsage: result.tokenUsage,
          toolCalls: result.toolEvents.map((event) => ({
            tool: event.tool,
            success: event.success,
            error: event.error,
          })),
          permissionDecisions: result.permissionDecisions,
          mediation: result.mediation,
          writtenElsewhere: elsewhere,
          files: outputs.map(({ relativePath, status, sha256, bytes }) => ({
            path: relativePath,
            status,
            sha256,
            bytes,
          })),
          cleanup: result.cleanup,
          runtime: result.runtime,
          tool: { version: this.deps.toolVersion, sdkVersion: this.deps.sdkVersion },
        }),
      );
      const saved = await saveOutputs(path.join(sessionDir, "files"), outputs);
      this.warnings.push(...saved.warnings);
    } catch (error) {
      this.warnings.push(
        `The record of the ${spec.label} session could not be fully written: ${errorMessage(error)}`,
      );
    }
  }
}
