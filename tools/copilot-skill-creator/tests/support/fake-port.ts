import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type AuthSummary,
  type CatalogEntry,
  type CopilotPort,
  type InvokedSkillSummary,
  type ModelSummary,
  type PermissionRequestLike,
  type PermissionResultLike,
  PortError,
  type PortEvent,
  type PortFactory,
  type PortFactoryOptions,
  type PortSession,
  type PortSessionOptions,
  type SurfaceSnapshot,
} from "../../src/runtime/copilot/types.ts";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";

export interface FakeScriptContext {
  prompt: string;
  options: PortSessionOptions;
  workspaceDir: string;
  emit(type: string, data?: Record<string, unknown>): PortEvent;
  /** Emits the event sequence the real runtime produced for a model-initiated skill call. */
  invokeSkill(
    name?: string,
    init?: { trigger?: string; path?: string; source?: string; content?: string },
  ): void;
  /** Routes a request through the runner's permission handler, as the runtime would. */
  requestPermission(request: PermissionRequestLike): Promise<PermissionResultLike>;
  /**
   * Emits the events of one file-tool call as the runtime does: the call starts, the runtime asks
   * the permission callback about it, and the call succeeds only when the callback approved.
   * With `asked: false` the runtime does not ask and the call succeeds, which is how it treats its
   * own session folder and what a runtime that skipped the policy would do. Returns whether the
   * call succeeded.
   */
  fileCall(
    tool: "view" | "glob" | "grep" | "create" | "edit",
    args: Record<string, unknown>,
    options?: { asked?: boolean },
  ): Promise<boolean>;
  assistantSays(text: string): void;
  usage(init?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    model?: string;
  }): void;
  /**
   * Writes a file as the model's `create` tool does. It fails as the real tool does when the
   * file's folder does not exist, before any permission request: a model has no tool that makes a
   * folder. Otherwise it asks the permission callback, as the runtime does for a write, and writes
   * only if that is approved (a refusal throws). `makeFolders` is only for tests of defensive
   * branches that a real model could not reach.
   */
  writeWorkspaceFile(
    relativePath: string,
    content: string,
    options?: { makeFolders?: boolean },
  ): Promise<void>;
  /**
   * Writes a file where the real runtime lets a session write without asking: its own session
   * folder under the runtime home. The runner never collects it, and no permission request is
   * made; only the tool events show it.
   */
  writeSessionFile(name: string, content: string): Promise<void>;
  /** Never settles on its own; rejects with the SDK's abort error once the session is aborted. */
  hang(): Promise<never>;
}

export type FakeScript = (
  context: FakeScriptContext,
) => Promise<{ finalAnswer?: string } | undefined>;

export interface FakeConfig {
  script?: FakeScript;
  /** Extra catalog entries, as when the runtime adds built-in or user skills. */
  catalogExtra?: CatalogEntry[];
  /** Report an empty catalog even though skill directories were provided. */
  hideSkills?: boolean;
  status?: { version: string; protocolVersion: number } | Error;
  auth?: AuthSummary | Error;
  models?: ModelSummary[] | Error;
  /** Emitted when the fake session is created, as the real runtime does. */
  managedSettings?: { source: string; failClosed: boolean };
  startError?: Error;
  hangStart?: boolean;
  createSessionError?: Error;
  abortError?: Error;
  hangAbort?: boolean;
  disconnectError?: Error;
  hangDisconnect?: boolean;
  deleteError?: Error;
  stopErrors?: Error[];
  stopThrows?: Error;
  hangStop?: boolean;
  forceStopError?: Error;
  /** What the runtime's own invoked-skills RPC reports; defaults to what the script invoked. */
  invokedSkillsOverride?: InvokedSkillSummary[] | Error;
  /** Overrides parts of the tool/MCP surface; the default is an honest session that mirrors its options. */
  surface?: Partial<SurfaceSnapshot>;
  /** Makes the port throw from `surface()`, which a real port never does; tests the runner's guard. */
  surfaceError?: Error;
  hangSurface?: boolean;
  invokeSkillCommandError?: Error;
  premiumRequests?: number;
}

export interface FakePort extends CopilotPort {
  readonly calls: string[];
  readonly factoryOptions: PortFactoryOptions;
  sessionOptions: PortSessionOptions | null;
  readonly prompts: string[];
}

async function discoverCatalog(roots: readonly string[]): Promise<CatalogEntry[]> {
  const entries: CatalogEntry[] = [];
  for (const root of roots) {
    const dirs = await readdir(root).catch(() => [] as string[]);
    for (const dir of [...dirs].sort()) {
      const skillMd = path.join(root, dir, "SKILL.md");
      const text = await readFile(skillMd, "utf8").catch(() => null);
      if (text === null) continue;
      const front = parseSkillMd(text, skillMd).frontmatter;
      entries.push({
        name: typeof front?.name === "string" ? front.name : dir,
        description: typeof front?.description === "string" ? front.description : "",
        path: skillMd,
        source: "custom",
        enabled: true,
        userInvocable: true,
      });
    }
  }
  return entries;
}

const NEVER: Promise<never> = new Promise<never>(() => {});

/** A built-in-style skill the real runtime adds in `copilot-cli` mode, with an extended-length path. */
export function builtinSkillEntry(name = "pr-stack"): CatalogEntry {
  return {
    name,
    description: "built-in",
    path: `\\\\?\\C:\\runtime\\skills\\${name}\\SKILL.md`,
    source: "builtin",
    enabled: true,
    userInvocable: true,
  };
}

export function createFakePortFactory(config: FakeConfig = {}): {
  factory: PortFactory;
  ports: FakePort[];
  /** The most recently created port; throws if none was created. */
  last(): FakePort;
} {
  const ports: FakePort[] = [];
  const factory: PortFactory = (factoryOptions) => {
    const port = createFakePort(factoryOptions, config);
    ports.push(port);
    return port;
  };
  return {
    factory,
    ports,
    last() {
      const port = ports.at(-1);
      if (!port) throw new Error("No fake port was created.");
      return port;
    },
  };
}

function createFakePort(factoryOptions: PortFactoryOptions, config: FakeConfig): FakePort {
  const calls: string[] = [];
  const prompts: string[] = [];
  let sequence = 0;

  const port: FakePort = {
    calls,
    prompts,
    factoryOptions,
    sessionOptions: null,

    async start() {
      calls.push("start");
      if (config.hangStart) await NEVER;
      if (config.startError) throw config.startError;
    },

    async status() {
      calls.push("status");
      const status = config.status ?? { version: "1.0.112", protocolVersion: 3 };
      if (status instanceof Error) throw status;
      return status;
    },

    async authStatus() {
      calls.push("authStatus");
      if (config.auth instanceof Error) throw config.auth;
      return config.auth ?? { isAuthenticated: true, authType: "gh-cli" };
    },

    async listModels() {
      calls.push("listModels");
      if (config.models instanceof Error) throw config.models;
      return config.models ?? [{ id: "claude-haiku-4.5", name: "Claude Haiku 4.5", enabled: true }];
    },

    async createSession(options) {
      calls.push("createSession");
      if (config.createSessionError) throw config.createSessionError;
      port.sessionOptions = options;
      return createFakeSession(options);
    },

    async deleteSession() {
      calls.push("deleteSession");
      if (config.deleteError) throw config.deleteError;
    },

    async stop() {
      calls.push("stop");
      if (config.hangStop) await NEVER;
      if (config.stopThrows) throw config.stopThrows;
      return config.stopErrors ?? [];
    },

    async forceStop() {
      calls.push("forceStop");
      if (config.forceStopError) throw config.forceStopError;
    },
  };

  function createFakeSession(options: PortSessionOptions): PortSession {
    const invoked: InvokedSkillSummary[] = [];
    const abortWaiters: Array<() => void> = [];
    let aborted = false;
    let catalogLoaded = false;
    let discovered: CatalogEntry[] = [];
    let lastAssistantText: string | undefined;

    const emit = (type: string, data: Record<string, unknown> = {}): PortEvent => {
      sequence += 1;
      const event: PortEvent = {
        id: `evt-${sequence}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString(),
        type,
        data,
      };
      options.onEvent(event);
      return event;
    };

    if (config.managedSettings) {
      emit("session.managed_settings_resolved", { ...config.managedSettings });
    }

    const requestPermission: FakeScriptContext["requestPermission"] = async (request) => {
      const requestId = `perm-${sequence + 1}`;
      emit("permission.requested", { requestId, permissionRequest: request });
      const result = await options.onPermissionRequest(request);
      emit("permission.completed", {
        requestId,
        result: {
          kind: result.kind === "approve-once" ? "approved" : "denied-interactively-by-user",
          feedback: result.kind === "reject" ? result.feedback : undefined,
        },
      });
      return result;
    };

    const context = (prompt: string): FakeScriptContext => ({
      prompt,
      options,
      workspaceDir: options.workingDirectory,
      emit,
      invokeSkill(name = "my-skill", init = {}) {
        const entry = discovered.find((e) => e.name === name);
        const skillPath = init.path ?? entry?.path ?? "";
        const toolCallId = `call-${sequence + 1}`;
        emit("tool.execution_start", { toolCallId, toolName: "skill", arguments: { skill: name } });
        emit("tool.execution_complete", {
          toolCallId,
          success: true,
          result: { content: "Skill loaded" },
        });
        emit("skill.invoked", {
          name,
          path: skillPath,
          content: init.content ?? `# ${name}\n`,
          allowedTools: [],
          source: init.source ?? "custom",
          trigger: init.trigger ?? "agent-invoked",
          model: options.model,
          invokedAtTurn: 1,
        });
        invoked.push({ name, path: skillPath, invokedAtTurn: 1 });
      },
      requestPermission,
      async fileCall(tool, args, callOptions = {}) {
        const toolCallId = `call-${sequence + 1}`;
        emit("tool.execution_start", { toolCallId, toolName: tool, arguments: args });
        let succeeded = true;
        if (callOptions.asked !== false) {
          const named =
            typeof args.path === "string"
              ? args.path
              : typeof args.paths === "string"
                ? args.paths
                : ".";
          const target = path.resolve(options.workingDirectory, named);
          const request =
            tool === "create" || tool === "edit"
              ? { kind: "write", toolCallId, fileName: target, intention: `${tool} ${target}` }
              : { kind: "read", toolCallId, path: target, intention: `${tool} ${target}` };
          succeeded = (await requestPermission(request)).kind === "approve-once";
        }
        emit(
          "tool.execution_complete",
          succeeded
            ? { toolCallId, success: true, result: { content: "ok" } }
            : {
                toolCallId,
                success: false,
                error: { message: "Permission denied", code: "denied" },
              },
        );
        return succeeded;
      },
      assistantSays(text) {
        lastAssistantText = text;
        emit("assistant.message", {
          messageId: `m-${sequence + 1}`,
          content: text,
          toolRequests: [],
        });
      },
      usage(init = {}) {
        emit("assistant.usage", {
          model: init.model ?? options.model,
          inputTokens: init.input ?? 1000,
          outputTokens: init.output ?? 50,
          cacheReadTokens: init.cacheRead ?? 0,
          cacheWriteTokens: init.cacheWrite ?? 0,
          cost: 0.33,
        });
      },
      async writeWorkspaceFile(relativePath, content, writeOptions = {}) {
        const toolCallId = `call-${sequence + 1}`;
        emit("tool.execution_start", {
          toolCallId,
          toolName: "create",
          arguments: { path: relativePath, file_text: content },
        });
        const target = path.join(options.workingDirectory, ...relativePath.split("/"));
        const folder = path.dirname(target);
        if (writeOptions.makeFolders) {
          await mkdir(folder, { recursive: true });
        } else if (!(await stat(folder).catch(() => null))?.isDirectory()) {
          emit("tool.execution_complete", {
            toolCallId,
            success: false,
            error: { message: "Parent directory does not exist", code: "failure" },
          });
          throw new Error(
            `Parent directory ${folder} does not exist. You need to create it before creating the file.`,
          );
        }
        const decision = await requestPermission({
          kind: "write",
          toolCallId,
          fileName: target,
          intention: `create ${target}`,
        });
        if (decision.kind !== "approve-once") {
          emit("tool.execution_complete", {
            toolCallId,
            success: false,
            error: { message: "Permission denied", code: "denied" },
          });
          throw new Error(`Permission denied for ${target}.`);
        }
        await writeFile(target, content);
        emit("tool.execution_complete", {
          toolCallId,
          success: true,
          result: { content: "Created file" },
        });
      },
      async writeSessionFile(name, content) {
        const toolCallId = `call-${sequence + 1}`;
        const target = path.join(
          factoryOptions.runtimeHomeDir,
          "session-state",
          "fake-session-1",
          "files",
          ...name.split("/"),
        );
        emit("tool.execution_start", {
          toolCallId,
          toolName: "create",
          arguments: { path: target, file_text: content },
        });
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content);
        emit("tool.execution_complete", {
          toolCallId,
          success: true,
          result: { content: "Created file" },
        });
      },
      hang() {
        return new Promise<never>((_, reject) => {
          const fail = (): void =>
            reject(
              new PortError("The requested run was aborted before completion.", {
                kind: "aborted",
              }),
            );
          if (aborted) fail();
          else abortWaiters.push(fail);
        });
      },
    });

    return {
      sessionId: "fake-session-1",

      async catalog() {
        calls.push("catalog");
        if (!catalogLoaded) {
          catalogLoaded = true;
          discovered = config.hideSkills ? [] : await discoverCatalog(options.skillDirectories);
          emit("session.skills_loaded", {
            skills: [...discovered, ...(config.catalogExtra ?? [])].map((s) => ({
              name: s.name,
              description: s.description,
              source: s.source,
              enabled: s.enabled,
              path: s.path,
            })),
          });
        }
        return [...discovered, ...(config.catalogExtra ?? [])];
      },

      async sendAndWait(prompt) {
        calls.push("sendAndWait");
        prompts.push(prompt);
        emit("user.message", { content: prompt, transformedContent: `[now] ${prompt}` });
        emit("assistant.turn_start", { turnId: "0" });
        const script: FakeScript =
          config.script ??
          (async (ctx) => {
            ctx.usage();
            ctx.assistantSays("done");
          });
        const outcome = await script(context(prompt));
        emit("assistant.turn_end", { turnId: "0" });
        emit("session.idle", { mode: "interactive" });
        const finalAnswer =
          outcome && typeof outcome === "object" && "finalAnswer" in outcome
            ? outcome.finalAnswer
            : lastAssistantText;
        return finalAnswer === undefined ? {} : { finalAnswer };
      },

      async invokeSkillCommand(name, input) {
        calls.push("invokeSkillCommand");
        if (config.invokeSkillCommandError) throw config.invokeSkillCommandError;
        const entry = discovered.find((e) => e.name === name);
        if (!entry) throw new Error(`Unknown command: /${name}`);
        // Mirrors the real runtime: the activation is recorded when the command is invoked.
        emit("skill.invoked", {
          name,
          path: entry.path,
          content: `# ${name}\n`,
          allowedTools: [],
          source: entry.source,
          trigger: "user-invoked",
          model: options.model,
          invokedAtTurn: 0,
        });
        invoked.push({ name, path: entry.path, invokedAtTurn: 0 });
        return {
          prompt: `The user explicitly invoked the "/${name}" skill. Follow its instructions now.\n\n${input}`,
        };
      },

      async abort() {
        calls.push("abort");
        aborted = true;
        for (const wake of abortWaiters.splice(0)) wake();
        if (config.hangAbort) await NEVER;
        if (config.abortError) throw config.abortError;
      },

      async invokedSkills() {
        calls.push("invokedSkills");
        const override = config.invokedSkillsOverride;
        if (override instanceof Error) throw override;
        return override ?? [...invoked];
      },

      async surface() {
        calls.push("surface");
        if (config.hangSurface) await NEVER;
        if (config.surfaceError) throw config.surfaceError;
        return {
          // The runtime adds the `skill` tool itself, and only when there is a skill to call.
          tools: options.availableTools.filter((name) => name !== "skill" || discovered.length > 0),
          mcpServers: options.disabledMcpServers.map((name) => ({
            name,
            status: "disabled",
            source: "builtin",
          })),
          ...config.surface,
        };
      },

      async disconnect() {
        calls.push("disconnect");
        if (config.hangDisconnect) await NEVER;
        if (config.disconnectError) throw config.disconnectError;
        emit("session.shutdown", {
          shutdownType: "routine",
          totalPremiumRequests: config.premiumRequests ?? 0.33,
        });
      },
    };
  }

  return port;
}
