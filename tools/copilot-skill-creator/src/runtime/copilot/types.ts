import type { ErrorCode } from "../../utils/errors.ts";

export type PermissionPolicy = "read-only" | "sandboxed-write" | "trusted-full";

/** Which built-in tools the model may see. Shell, web, MCP and sub-agent tools are never offered. */
export type ToolsProfile = "read-only" | "read-write";

export type RunStatus = "completed" | "failed" | "timed_out" | "cancelled" | "blocked";

/** `agent-invoked` is the only trigger that means the model chose the skill on its own. */
export type ActivationTrigger = "user-invoked" | "agent-invoked" | "context-load";

export type ActivationVerdict = "invoked" | "not_invoked" | "forced" | "unknown";

/**
 * `auto` lets the model decide whether to use the skill, which is what trigger tests measure.
 * `forced` has the harness invoke the skill the way a user's `/name` would; it measures the
 * skill's quality when it is used, and is never counted as auto-selection.
 */
export type ActivationMode = "auto" | "forced";

/** A skill as the runtime must report it: name plus the canonical path of its SKILL.md. */
export interface SkillIdentity {
  name: string;
  skillMdPath: string;
}

export interface AgentRunRequest {
  runId: string;
  prompt: string;
  /** Per-run workspace the agent sees as its working directory. */
  workspaceDir: string;
  /** Per-run runtime home (`baseDirectory`); keeps catalogs, config and caches out of the user's profile. */
  runtimeHomeDir: string;
  model: string;
  /** Skill root directories handed to the runtime; empty for a no-skill baseline. */
  skillPaths: string[];
  /** The exact set of skills the runtime must report before the prompt is sent. */
  expectedCatalog: SkillIdentity[];
  /** The skill whose activation is being measured, when there is one. */
  expectedSkill?: SkillIdentity;
  /** Defaults to `auto`. `forced` requires `expectedSkill` and sends `prompt` as the command's input. */
  activationMode?: ActivationMode;
  /** Bounds the prompt-to-idle phase only; startup has its own limit. */
  maxWallTimeMs: number;
  startupTimeoutMs?: number;
  permissionPolicy: PermissionPolicy;
  toolsProfile: ToolsProfile;
  /** Aborting this signal cancels the run and runs full cleanup. */
  signal?: AbortSignal;
}

export interface ActivatedSkill {
  name: string;
  /** Path as reported by the runtime, with any extended-length prefix removed. */
  path: string;
  /** Hash of the skill text the runtime injected into the conversation. */
  contentSha256: string;
  timestamp: string;
  trigger: ActivationTrigger | "unknown";
  source: string;
  eventId: string;
  invokedAtTurn: number | null;
  /** True when `path` is the same file as the expected skill's SKILL.md. */
  matchesExpected: boolean;
}

export interface ActivationAssessment {
  /** Whether the expected skill was activated at any point in the run. */
  verdict: ActivationVerdict;
  reason: string;
  expected: SkillIdentity | null;
  /** Activations of the expected skill (any trigger). */
  matching: ActivatedSkill[];
  /** Activations of any other skill; always a contamination signal in an isolated run. */
  unrelated: ActivatedSkill[];
  /** The first tool the model asked for; null when it asked for none. */
  firstToolCall: FirstToolCall | null;
  /**
   * The first-tool rule, which trigger cases are scored by: the skill counts as chosen only when
   * the model's first tool call loaded it, as Anthropic's skill-creator decides.
   */
  firstToolVerdict: { verdict: ActivationVerdict; reason: string };
}

/** The first tool call the model requested in a run. */
export interface FirstToolCall {
  tool: string;
  /** The skill a `skill` call named; null for any other tool or when the name cannot be read. */
  skill: string | null;
}

export interface CatalogEntry {
  name: string;
  description: string;
  path: string;
  source: string;
  enabled: boolean;
  userInvocable: boolean;
}

export interface CatalogAttestation {
  /** True when the runtime's catalog is exactly the expected set. */
  ok: boolean;
  expected: SkillIdentity[];
  actual: Array<{ name: string; path: string; source: string; enabled: boolean }>;
  problems: string[];
}

export interface PermissionDecisionRecord {
  at: string;
  kind: string;
  target: string | null;
  decision: "approve-once" | "reject";
  reason: string;
  managedApprovalRequired: boolean;
}

export interface TokenUsage {
  input: number | null;
  output: number | null;
  /** input + output; cache tokens are already part of `input`. */
  total: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  apiCalls: number;
  /** Premium requests billed to the session (not summed per call). */
  premiumRequests: number | null;
  models: string[];
}

export interface TranscriptMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

export interface ToolEventRecord {
  toolCallId: string;
  tool: string;
  arguments: unknown;
  startedAt: string;
  finishedAt: string | null;
  success: boolean | null;
  error: string | null;
  resultPreview: string | null;
}

/** Where a file-tool call that the permission callback was never asked about went. */
export type MediationPlace = "session-folder" | "in-scope" | "outside";

export interface UnmediatedCall {
  tool: string;
  place: MediationPlace;
  /** The path as the model named it, shortened if long; empty when the call named none. */
  path: string;
}

/**
 * What the file tools (view, glob, grep, create, edit) did, checked against the permission
 * requests the runtime made. The callback is the only gate skillforge installs, and the runtime
 * skips it for its own session folder, so a call that succeeded without a request went unchecked.
 */
export interface MediationReport {
  /** Successful calls of the file tools. */
  fileCalls: number;
  /** Of those, the calls the runtime asked the permission callback about. */
  mediated: number;
  /** The others, by where they went. */
  unmediated: { sessionFolder: number; inScope: number; outside: number };
  /** Of the session-folder calls, how many wrote (create or edit). */
  sessionFolderWrites: number;
  /** A bounded sample of the calls behind `unmediated`, outside first. */
  calls: UnmediatedCall[];
}

export interface CleanupReport {
  disconnected: boolean;
  sessionDeleted: boolean;
  /** True once the runtime was confirmed stopped, false if it may still be running, null if none was ever created. */
  stopped: boolean | null;
  forced: boolean;
  errors: string[];
}

export interface RunFailure {
  code: ErrorCode;
  message: string;
}

export interface RuntimeFacts {
  sdkVersion: string;
  runtimeVersion: string | null;
  protocolVersion: number | null;
  managedSettingsSource: string | null;
  managedSettingsFailClosed: boolean | null;
}

export interface AgentRunResult {
  runId: string;
  status: RunStatus;
  activationMode: ActivationMode;
  activatedSkills: ActivatedSkill[];
  activation: ActivationAssessment;
  catalog: CatalogAttestation;
  /** Read after the turn, so servers the runtime starts lazily are visible; null when not read. */
  surface: SurfaceAttestation | null;
  messages: TranscriptMessage[];
  toolEvents: ToolEventRecord[];
  permissionDecisions: PermissionDecisionRecord[];
  mediation: MediationReport;
  finalAnswer?: string;
  /** Prompt-to-idle duration; excludes startup and cleanup. */
  wallTimeMs: number;
  startupMs: number;
  startedAt: string;
  finishedAt: string;
  tokenUsage: TokenUsage | null;
  error?: RunFailure;
  cleanup: CleanupReport;
  runtime: RuntimeFacts;
  /** Whether the SDK's own invoked-skills list agreed with the event stream; null when unavailable. */
  activationCrossCheck: { agrees: boolean | null; rpcSkills: string[] | null };
}

/** A runtime event as delivered by the SDK; `data` is event specific. */
export interface PortEvent {
  id: string;
  timestamp: string;
  type: string;
  parentId?: string | null;
  ephemeral?: boolean;
  agentId?: string;
  data: Record<string, unknown>;
}

export interface PermissionRequestLike {
  kind: string;
  managedApprovalRequired?: boolean;
  [key: string]: unknown;
}

export type PermissionResultLike = { kind: "approve-once" } | { kind: "reject"; feedback?: string };

export type PermissionCallback = (
  request: PermissionRequestLike,
) => Promise<PermissionResultLike> | PermissionResultLike;

export interface PortSessionOptions {
  model: string;
  workingDirectory: string;
  availableTools: readonly string[];
  skillDirectories: readonly string[];
  /** Exact names of MCP servers the runtime must not start for this session. */
  disabledMcpServers: readonly string[];
  onPermissionRequest: PermissionCallback;
  onEvent: (event: PortEvent) => void;
}

export interface McpServerState {
  name: string;
  /** connected, failed, needs-auth, pending, disabled, stopped or not_configured. */
  status: string;
  source: string | null;
}

/** What the runtime says a session can reach right now; a field is null when it could not be read. */
export interface SurfaceSnapshot {
  tools: string[] | null;
  mcpServers: McpServerState[] | null;
}

/** A snapshot judged against the isolation policy. */
export interface SurfaceAttestation extends SurfaceSnapshot {
  /** False when the surface breaks the policy, true when verified, null when not fully readable. */
  ok: boolean | null;
  problems: string[];
}

export interface InvokedSkillSummary {
  name: string;
  path: string;
  invokedAtTurn: number | null;
}

export interface PortSession {
  readonly sessionId: string;
  /** Loads the skill catalog if needed and returns it. */
  catalog(): Promise<CatalogEntry[]>;
  /** Resolves when the session goes idle; rejects on session errors. Returns the final answer text. */
  sendAndWait(prompt: string, timeoutMs: number): Promise<{ finalAnswer?: string }>;
  /**
   * Invokes a skill as the user's `/name input` would. The runtime records the activation as
   * `user-invoked` and returns the prompt that must then be sent to the agent.
   */
  invokeSkillCommand(name: string, input: string): Promise<{ prompt: string }>;
  abort(): Promise<void>;
  invokedSkills(): Promise<InvokedSkillSummary[]>;
  /**
   * Reads the tools the model is offered and the MCP servers the runtime holds. Never throws: a
   * fact the runtime would not give is null. The RPCs behind it are experimental in the SDK.
   */
  surface(): Promise<SurfaceSnapshot>;
  disconnect(): Promise<void>;
}

export interface ModelSummary {
  id: string;
  name: string;
  /** Whether policy allows using this model; undefined when the runtime does not say. */
  enabled: boolean | undefined;
}

export interface AuthSummary {
  isAuthenticated: boolean;
  authType: string | null;
}

export interface CopilotPort {
  start(): Promise<void>;
  status(): Promise<{ version: string | null; protocolVersion: number | null }>;
  authStatus(): Promise<AuthSummary>;
  listModels(): Promise<ModelSummary[]>;
  createSession(options: PortSessionOptions): Promise<PortSession>;
  deleteSession(sessionId: string): Promise<void>;
  /** Graceful shutdown; resolves with any errors the runtime reported while stopping. */
  stop(): Promise<Error[]>;
  forceStop(): Promise<void>;
}

export interface PortFactoryOptions {
  runtimeHomeDir: string;
  workingDirectory: string;
  /** Complete child environment; the runtime must not inherit `process.env`. */
  env: Record<string, string>;
  gitHubToken?: string;
}

export type PortFactory = (options: PortFactoryOptions) => CopilotPort;

/** Outcome of one step of a preflight probe. A failure never hides the steps that still make sense. */
export type Probe<T> =
  | { state: "ok"; value: T }
  | { state: "failed"; failure: RunFailure }
  | { state: "skipped"; reason: string };

export interface PreflightRequest {
  /** Isolated runtime home, as for a real run. */
  runtimeHomeDir: string;
  workspaceDir: string;
  model: string;
  startupTimeoutMs?: number;
}

/**
 * What a prompt-free probe of the runtime found. Nothing here is sent to a model, so a preflight
 * costs no premium requests.
 */
export interface PreflightReport {
  startupMs: number;
  runtime: Probe<{ version: string | null; protocolVersion: number | null }>;
  auth: Probe<AuthSummary>;
  models: Probe<ModelSummary[]>;
  /** The skill catalog of an isolated session offered no skills; anything listed is contamination. */
  catalog: Probe<CatalogEntry[]>;
  /** Tools and MCP servers of that same session, before any prompt. */
  surface: Probe<SurfaceAttestation>;
  managedSettings: { source: string | null; failClosed: boolean | null };
  cleanup: CleanupReport;
}

/** Thrown by a port when the runtime reports a classified session error. */
export class PortError extends Error {
  readonly errorType: string | undefined;
  readonly errorCode: string | undefined;
  readonly statusCode: number | undefined;
  readonly kind: "timeout" | "aborted" | "session-error" | "other";

  constructor(
    message: string,
    init: {
      kind: PortError["kind"];
      errorType?: string | undefined;
      errorCode?: string | undefined;
      statusCode?: number | undefined;
    },
  ) {
    super(message);
    this.name = "PortError";
    this.kind = init.kind;
    this.errorType = init.errorType;
    this.errorCode = init.errorCode;
    this.statusCode = init.statusCode;
  }
}
