import path from "node:path";
import { performance } from "node:perf_hooks";
import { errorMessage, SkillforgeError } from "../../utils/errors.ts";
import { assessMediation } from "../isolation/mediation.ts";
import { createPermissionHandler, TOOL_PROFILES } from "../isolation/permissions.ts";
import { assessSurface, DISABLED_MCP_SERVERS } from "../isolation/surface.ts";
import { ActivationObserver, assessActivation, attestCatalog } from "./activation.ts";
import {
  extractFirstToolCall,
  extractManagedSettings,
  extractMessages,
  extractPermissionRequestedIds,
  extractToolEvents,
  summarizeUsage,
} from "./events.ts";
import {
  type AgentRunRequest,
  type AgentRunResult,
  type CatalogAttestation,
  type CleanupReport,
  type CopilotPort,
  type PermissionDecisionRecord,
  PortError,
  type PortEvent,
  type PortFactory,
  type PortSession,
  type PreflightReport,
  type PreflightRequest,
  type Probe,
  type RunFailure,
  type RunStatus,
  type RuntimeFacts,
  type SurfaceAttestation,
} from "./types.ts";

export interface CopilotRunnerOptions {
  portFactory: PortFactory;
  sdkVersion: string;
  /** Complete, allowlisted child environment. */
  env: Record<string, string>;
  gitHubToken?: string;
  now?: () => Date;
  limits?: Partial<RunnerLimits>;
}

export interface RunnerLimits {
  startupTimeoutMs: number;
  abortTimeoutMs: number;
  rpcTimeoutMs: number;
  disconnectTimeoutMs: number;
  deleteTimeoutMs: number;
  stopTimeoutMs: number;
  forceStopTimeoutMs: number;
  /** Added to the prompt timeout for the SDK's own backstop; the runner's timer always fires first. */
  sdkBackstopMs: number;
}

const DEFAULT_LIMITS: RunnerLimits = {
  startupTimeoutMs: 60_000,
  abortTimeoutMs: 10_000,
  rpcTimeoutMs: 5_000,
  disconnectTimeoutMs: 15_000,
  deleteTimeoutMs: 10_000,
  stopTimeoutMs: 15_000,
  forceStopTimeoutMs: 10_000,
  sdkBackstopMs: 5_000,
};

export interface RunOutput {
  result: AgentRunResult;
  /** Unredacted runtime events; callers must redact before persisting. */
  rawEvents: PortEvent[];
}

class StepTimeout extends Error {
  readonly step: string;
  constructor(step: string, ms: number) {
    super(`${step} did not finish within ${ms} ms`);
    this.name = "StepTimeout";
    this.step = step;
  }
}

/** Runs `work` but gives up waiting after `ms`; the abandoned promise can never reject unhandled. */
async function bounded<T>(work: Promise<T>, ms: number, step: string): Promise<T> {
  work.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StepTimeout(step, ms)), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

type RaceOutcome<T> =
  | { kind: "done"; value: T }
  | { kind: "timeout" }
  | { kind: "cancelled"; started: boolean }
  | { kind: "error"; error: unknown };

/**
 * Starts `start` and waits for it, giving up at the timeout or when the signal fires. A signal
 * that has already fired means `start` is never called: work that was started cannot be taken
 * back, and for a prompt that means a model request has been spent.
 */
function raceRun<T>(
  start: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RaceOutcome<T>> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (outcome: RaceOutcome<T>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const onAbort = (): void => finish({ kind: "cancelled", started: true });
    if (signal?.aborted) {
      finish({ kind: "cancelled", started: false });
      return;
    }
    // Listen before starting: a signal that fires while `start` is still running must be seen.
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish({ kind: "timeout" }), timeoutMs);
    let work: Promise<T>;
    try {
      work = start();
    } catch (error) {
      finish({ kind: "error", error });
      return;
    }
    work.then(
      (value) => finish({ kind: "done", value }),
      (error: unknown) => finish({ kind: "error", error }),
    );
  });
}

interface Classified {
  status: RunStatus;
  failure: RunFailure;
}

/**
 * The runtime reports an unsupported model as a `session.error` with `errorType: "query"`, so the
 * wording is all there is to go on. Observed: `Execution failed: Model "x" is not available.`
 */
const MODEL_UNAVAILABLE: readonly RegExp[] = [
  /\bmodel\b[^\n]{0,160}?\b(?:not (?:available|found|supported|enabled)|unavailable|unsupported)\b/i,
  /\b(?:invalid|unknown|unsupported|unavailable) model\b/i,
];

/** Maps a thrown error to a run status. External conditions are `blocked`, never model failures. */
export function classifyError(error: unknown): Classified {
  const message = errorMessage(error);
  if (error instanceof StepTimeout) {
    return { status: "timed_out", failure: { code: "TIMEOUT", message } };
  }
  if (error instanceof PortError) {
    if (error.kind === "timeout")
      return { status: "timed_out", failure: { code: "TIMEOUT", message } };
    if (error.kind === "aborted")
      return { status: "cancelled", failure: { code: "CANCELLED", message } };
    switch (error.errorType) {
      case "authentication":
        return { status: "blocked", failure: { code: "AUTH_MISSING", message } };
      case "authorization":
      case "policy":
        return { status: "blocked", failure: { code: "POLICY_BLOCKED", message } };
      case "quota":
        return { status: "blocked", failure: { code: "QUOTA_EXCEEDED", message } };
      case "rate_limit":
        return { status: "blocked", failure: { code: "RATE_LIMITED", message } };
      default:
        break;
    }
  }
  if (/timeout after \d+\s*ms/i.test(message)) {
    return { status: "timed_out", failure: { code: "TIMEOUT", message } };
  }
  if (/aborted before completion|run was aborted/i.test(message)) {
    return { status: "cancelled", failure: { code: "CANCELLED", message } };
  }
  if (MODEL_UNAVAILABLE.some((pattern) => pattern.test(message))) {
    return { status: "blocked", failure: { code: "MODEL_UNAVAILABLE", message } };
  }
  if (
    /(not (logged|signed) in|not authenticated|unauthori[sz]ed|authentication|\b401\b)/i.test(
      message,
    )
  ) {
    return { status: "blocked", failure: { code: "AUTH_MISSING", message } };
  }
  return { status: "failed", failure: { code: "SDK_ERROR", message } };
}

function emptyAttestation(expected: AgentRunRequest["expectedCatalog"]): CatalogAttestation {
  return { ok: false, expected: [...expected], actual: [], problems: ["Catalog was not read."] };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((item) => right.has(item));
}

export class CopilotRunner {
  private readonly options: CopilotRunnerOptions;
  private readonly limits: RunnerLimits;
  private readonly now: () => Date;

  constructor(options: CopilotRunnerOptions) {
    this.options = options;
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.now = options.now ?? (() => new Date());
  }

  async run(request: AgentRunRequest): Promise<RunOutput> {
    if (!Number.isFinite(request.maxWallTimeMs) || request.maxWallTimeMs <= 0) {
      throw new SkillforgeError("USAGE", "maxWallTimeMs must be a positive number.");
    }
    const activationMode = request.activationMode ?? "auto";
    const forcedSkill = activationMode === "forced" ? request.expectedSkill : undefined;
    if (activationMode === "forced" && !forcedSkill) {
      throw new SkillforgeError(
        "USAGE",
        "A forced run needs expectedSkill: it names the skill to invoke.",
      );
    }
    const startedAt = this.now();
    const rawEvents: PortEvent[] = [];
    const permissionLog: PermissionDecisionRecord[] = [];
    const cleanup: CleanupReport = {
      disconnected: false,
      sessionDeleted: false,
      stopped: null,
      forced: false,
      errors: [],
    };
    const runtime: RuntimeFacts = {
      sdkVersion: this.options.sdkVersion,
      runtimeVersion: null,
      protocolVersion: null,
      managedSettingsSource: null,
      managedSettingsFailClosed: null,
    };
    const observer = new ActivationObserver(request.expectedSkill ?? null);
    const scope = {
      policy: request.permissionPolicy,
      workspaceDir: request.workspaceDir,
      readOnlyRoots: request.skillPaths,
    };
    // Widened on purpose: setOutcome assigns it inside a closure, which narrowing cannot see.
    let status = "completed" as RunStatus;
    let failure: RunFailure | undefined;
    let finalAnswer: string | undefined;
    let attestation = emptyAttestation(request.expectedCatalog);
    let surface: SurfaceAttestation | null = null;
    let startupMs: number | null = null;
    let wallTimeMs = 0;
    let rpcSkills: string[] | null = null;
    let port: CopilotPort | null = null;
    let session: PortSession | null = null;
    let needsForceStop = false;
    const startupBegan = performance.now();

    const setOutcome = (next: Classified): void => {
      status = next.status;
      failure = next.failure;
    };

    if (request.permissionPolicy === "trusted-full") {
      setOutcome({
        status: "blocked",
        failure: {
          code: "POLICY_REFUSED",
          message:
            "trusted-full is refused: skillforge provides no OS-level sandbox for agent actions.",
        },
      });
    } else if (request.signal?.aborted) {
      setOutcome({
        status: "cancelled",
        failure: { code: "CANCELLED", message: "Cancelled before start." },
      });
    } else {
      try {
        port = this.options.portFactory({
          runtimeHomeDir: request.runtimeHomeDir,
          workingDirectory: request.workspaceDir,
          env: this.options.env,
          ...(this.options.gitHubToken ? { gitHubToken: this.options.gitHubToken } : {}),
        });
        const startupLimit = request.startupTimeoutMs ?? this.limits.startupTimeoutMs;
        await bounded(port.start(), startupLimit, "runtime start");
        try {
          const info = await bounded(port.status(), this.limits.rpcTimeoutMs, "runtime status");
          runtime.runtimeVersion = info.version;
          runtime.protocolVersion = info.protocolVersion;
        } catch {
          // Version facts are informative; a failure here must not hide the real run.
        }
        session = await bounded(
          port.createSession({
            model: request.model,
            workingDirectory: request.workspaceDir,
            availableTools: TOOL_PROFILES[request.toolsProfile],
            skillDirectories: scope.readOnlyRoots,
            disabledMcpServers: DISABLED_MCP_SERVERS,
            onPermissionRequest: createPermissionHandler(scope, permissionLog, this.now),
            onEvent: (event) => {
              try {
                rawEvents.push(event);
                observer.observe(event);
              } catch {
                // An event handler must never throw into the runtime.
              }
            },
          }),
          startupLimit,
          "session creation",
        );
        const catalog = await bounded(session.catalog(), startupLimit, "skill catalog load");
        attestation = attestCatalog(request.expectedCatalog, catalog);
        startupMs = Math.round(performance.now() - startupBegan);

        if (!attestation.ok) {
          setOutcome({
            status: "blocked",
            failure: {
              code: "CONTAMINATED_CATALOG",
              message: `Runtime skill catalog is not the expected set; no prompt was sent. ${attestation.problems.join(" ")}`,
            },
          });
        } else {
          const phaseBegan = performance.now();
          let prompt = request.prompt;
          if (forcedSkill) {
            const invocation = await bounded(
              session.invokeSkillCommand(forcedSkill.name, request.prompt),
              this.limits.rpcTimeoutMs,
              "forced skill invocation",
            );
            prompt = invocation.prompt;
          }
          const live = session;
          const outcome = await raceRun(
            () => live.sendAndWait(prompt, request.maxWallTimeMs + this.limits.sdkBackstopMs),
            request.maxWallTimeMs,
            request.signal,
          );
          wallTimeMs = Math.round(performance.now() - phaseBegan);
          if (outcome.kind === "done") {
            finalAnswer = outcome.value.finalAnswer;
          } else if (outcome.kind === "error") {
            setOutcome(classifyError(outcome.error));
          } else if (outcome.kind === "cancelled" && !outcome.started) {
            // No prompt went out, so nothing is in flight and there is nothing to abort.
            setOutcome({
              status: "cancelled",
              failure: { code: "CANCELLED", message: "Cancelled before the prompt was sent." },
            });
          } else {
            const timedOut = outcome.kind === "timeout";
            setOutcome(
              timedOut
                ? {
                    status: "timed_out",
                    failure: {
                      code: "TIMEOUT",
                      message: `The agent did not finish within ${request.maxWallTimeMs} ms.`,
                    },
                  }
                : {
                    status: "cancelled",
                    failure: { code: "CANCELLED", message: "The run was cancelled." },
                  },
            );
            try {
              await bounded(session.abort(), this.limits.abortTimeoutMs, "session abort");
            } catch (error) {
              needsForceStop = true;
              cleanup.errors.push(`abort: ${errorMessage(error)}`);
            }
          }
          if (status === "completed" || status === "failed") {
            try {
              const invoked = await bounded(
                session.invokedSkills(),
                this.limits.rpcTimeoutMs,
                "invoked skills",
              );
              rpcSkills = invoked.map((s) => s.name);
            } catch {
              rpcSkills = null;
            }
          }
          // Read after the turn: the runtime starts some servers lazily, on the first prompt. A run
          // that timed out or was blocked mid-turn is read too, after the abort, because a trigger
          // trial is scored by its first tool call however the run ended. A cancelled run is not:
          // the caller is stopping and nothing from it is scored.
          if (status !== "cancelled" && !needsForceStop) {
            try {
              surface = assessSurface(
                await bounded(session.surface(), this.limits.rpcTimeoutMs, "tool surface"),
                TOOL_PROFILES[request.toolsProfile],
              );
            } catch {
              surface = null;
            }
          }
          if (status === "completed" && surface?.ok === false) {
            setOutcome({
              status: "blocked",
              failure: {
                code: "CONTAMINATED_SURFACE",
                message: `The run finished, but the session's tool surface broke the isolation policy, so it is not a valid measurement. ${surface.problems.join(" ")}`,
              },
            });
          }
        }
      } catch (error) {
        setOutcome(classifyError(error));
        if (error instanceof StepTimeout) needsForceStop = true;
        startupMs ??= Math.round(performance.now() - startupBegan);
      }
    }

    await this.cleanUp(port, session, cleanup, needsForceStop);

    const finishedAt = this.now();
    const managed = extractManagedSettings(rawEvents);
    runtime.managedSettingsSource = managed.source;
    runtime.managedSettingsFailClosed = managed.failClosed;
    const activatedNames = observer.activations.map((a) => a.name);
    const messages = extractMessages(rawEvents);
    if (finalAnswer === undefined) {
      const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
      if (status === "completed" && lastAssistant) finalAnswer = lastAssistant.content;
    }
    const toolEvents = extractToolEvents(rawEvents);
    const mediation = await assessMediation(toolEvents, extractPermissionRequestedIds(rawEvents), {
      ...scope,
      sessionStateDir: path.join(request.runtimeHomeDir, "session-state"),
    });
    const result: AgentRunResult = {
      runId: request.runId,
      status,
      activationMode,
      activatedSkills: [...observer.activations],
      activation: assessActivation({
        expected: request.expectedSkill ?? null,
        activations: observer.activations,
        status,
        contaminated:
          failure?.code === "CONTAMINATED_CATALOG" || failure?.code === "CONTAMINATED_SURFACE",
        ...(failure?.code === "CONTAMINATED_SURFACE"
          ? {
              contaminatedReason:
                "The session's tool surface broke the isolation policy, so this run measures nothing.",
            }
          : {}),
        firstToolCall: extractFirstToolCall(rawEvents),
      }),
      catalog: attestation,
      surface,
      messages,
      toolEvents,
      permissionDecisions: permissionLog,
      mediation,
      wallTimeMs,
      startupMs: startupMs ?? 0,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      tokenUsage: summarizeUsage(rawEvents),
      cleanup,
      runtime,
      activationCrossCheck: {
        agrees: rpcSkills === null ? null : sameSet(rpcSkills, activatedNames),
        rpcSkills,
      },
    };
    if (finalAnswer !== undefined) result.finalAnswer = finalAnswer;
    if (failure) result.error = failure;
    return { result, rawEvents };
  }

  /**
   * Probes the runtime without sending a prompt: start, version, authentication, the model list,
   * and the skill catalog of an isolated session that was offered no skills. Everything it creates
   * is released afterwards by the same cleanup a real run uses, so it never leaves a process behind.
   */
  async preflight(request: PreflightRequest): Promise<PreflightReport> {
    const began = performance.now();
    const events: PortEvent[] = [];
    const cleanup: CleanupReport = {
      disconnected: false,
      sessionDeleted: false,
      stopped: null,
      forced: false,
      errors: [],
    };
    const startupLimit = request.startupTimeoutMs ?? this.limits.startupTimeoutMs;
    let needsForceStop = false;
    let port: CopilotPort | null = null;
    let session: PortSession | null = null;

    const failed = (error: unknown): { state: "failed"; failure: RunFailure } => {
      if (error instanceof StepTimeout) needsForceStop = true;
      return { state: "failed", failure: classifyError(error).failure };
    };
    const attempt = async <T>(
      work: () => Promise<T>,
      ms: number,
      step: string,
    ): Promise<Probe<T>> => {
      try {
        return { state: "ok", value: await bounded(work(), ms, step) };
      } catch (error) {
        return failed(error);
      }
    };
    const skipped = (reason: string): { state: "skipped"; reason: string } => ({
      state: "skipped",
      reason,
    });

    let runtime: PreflightReport["runtime"] = skipped("The runtime was not started.");
    let auth: PreflightReport["auth"] = skipped("The runtime did not start.");
    let models: PreflightReport["models"] = skipped("The runtime did not start.");
    let catalog: PreflightReport["catalog"] = skipped("The runtime did not start.");
    let surface: PreflightReport["surface"] = skipped("The runtime did not start.");

    try {
      port = this.options.portFactory({
        runtimeHomeDir: request.runtimeHomeDir,
        workingDirectory: request.workspaceDir,
        env: this.options.env,
        ...(this.options.gitHubToken ? { gitHubToken: this.options.gitHubToken } : {}),
      });
      await bounded(port.start(), startupLimit, "runtime start");
      let facts: { version: string | null; protocolVersion: number | null } = {
        version: null,
        protocolVersion: null,
      };
      try {
        facts = await bounded(port.status(), this.limits.rpcTimeoutMs, "runtime status");
      } catch {
        // Version facts are informative; the doctor reports them as unknown.
      }
      runtime = { state: "ok", value: facts };
    } catch (error) {
      runtime = failed(error);
    }

    if (runtime.state === "ok" && port) {
      const live = port;
      // Authentication and the model list are network calls, so they get the startup budget.
      auth = await attempt(() => live.authStatus(), startupLimit, "authentication status");
      if (auth.state === "ok" && !auth.value.isAuthenticated) {
        models = skipped("Not authenticated.");
        catalog = skipped("Not authenticated.");
        surface = skipped("Not authenticated.");
      } else {
        models = await attempt(() => live.listModels(), startupLimit, "model list");
        const opened = await attempt(
          async () => {
            const created = await live.createSession({
              model: request.model,
              workingDirectory: request.workspaceDir,
              availableTools: TOOL_PROFILES["read-only"],
              skillDirectories: [],
              disabledMcpServers: DISABLED_MCP_SERVERS,
              onPermissionRequest: createPermissionHandler(
                { policy: "read-only", workspaceDir: request.workspaceDir, readOnlyRoots: [] },
                [],
                this.now,
              ),
              onEvent: (event) => {
                events.push(event);
              },
            });
            session = created;
            return created;
          },
          startupLimit,
          "isolated session",
        );
        if (opened.state === "ok") {
          const isolated = opened.value;
          catalog = await attempt(() => isolated.catalog(), startupLimit, "skill catalog load");
          surface = await attempt(
            async () => assessSurface(await isolated.surface(), TOOL_PROFILES["read-only"]),
            this.limits.rpcTimeoutMs,
            "tool surface",
          );
        } else {
          catalog = opened;
          surface = skipped("No isolated session was opened.");
        }
      }
    }

    await this.cleanUp(port, session, cleanup, needsForceStop);
    return {
      startupMs: Math.round(performance.now() - began),
      runtime,
      auth,
      models,
      catalog,
      surface,
      managedSettings: extractManagedSettings(events),
      cleanup,
    };
  }

  /** Releases everything the run created. Every step is bounded and none can mask the run's status. */
  private async cleanUp(
    port: CopilotPort | null,
    session: PortSession | null,
    report: CleanupReport,
    forceRequested: boolean,
  ): Promise<void> {
    let force = forceRequested;
    if (session) {
      try {
        await bounded(session.disconnect(), this.limits.disconnectTimeoutMs, "session disconnect");
        report.disconnected = true;
      } catch (error) {
        force = true;
        report.errors.push(`disconnect: ${errorMessage(error)}`);
      }
    }
    if (port && session) {
      try {
        await bounded(
          port.deleteSession(session.sessionId),
          this.limits.deleteTimeoutMs,
          "session delete",
        );
        report.sessionDeleted = true;
      } catch (error) {
        report.errors.push(`deleteSession: ${errorMessage(error)}`);
      }
    }
    if (port) {
      report.stopped = false;
      try {
        const errors = await bounded(port.stop(), this.limits.stopTimeoutMs, "runtime stop");
        report.stopped = errors.length === 0;
        for (const error of errors) report.errors.push(`stop: ${errorMessage(error)}`);
        if (errors.length > 0) force = true;
      } catch (error) {
        force = true;
        report.errors.push(`stop: ${errorMessage(error)}`);
      }
      if (force) {
        try {
          await bounded(port.forceStop(), this.limits.forceStopTimeoutMs, "runtime force stop");
          report.forced = true;
          report.stopped = true;
        } catch (error) {
          report.errors.push(`forceStop: ${errorMessage(error)}`);
        }
      }
    }
  }
}
