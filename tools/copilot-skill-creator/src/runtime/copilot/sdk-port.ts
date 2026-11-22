import type { CopilotSession } from "@github/copilot-sdk";
import { CopilotClient, RuntimeConnection, ToolSet } from "@github/copilot-sdk";
import { registerEmergencyStop } from "../emergency.ts";
import {
  adaptPermissionHandler,
  readErrorFields,
  type SessionErrorFields,
  toPortError,
  toPortEvent,
} from "./sdk-adapt.ts";
import type {
  AuthSummary,
  CatalogEntry,
  CopilotPort,
  InvokedSkillSummary,
  McpServerState,
  ModelSummary,
  PortFactory,
  PortFactoryOptions,
  PortSession,
  PortSessionOptions,
  SurfaceSnapshot,
} from "./types.ts";

/**
 * The only module that imports `@github/copilot-sdk`. Everything the rest of the tool needs from
 * the SDK is expressed through the `CopilotPort` interface, so the runner, the evaluator and the
 * tests never depend on SDK types.
 */

class SdkSession implements PortSession {
  readonly sessionId: string;
  private readonly session: CopilotSession;
  private readonly errors: { last?: SessionErrorFields };

  constructor(session: CopilotSession, errors: { last?: SessionErrorFields }) {
    this.session = session;
    this.sessionId = session.sessionId;
    this.errors = errors;
  }

  async catalog(): Promise<CatalogEntry[]> {
    await this.session.rpc.skills.ensureLoaded();
    const { skills } = await this.session.rpc.skills.list();
    return skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      path: skill.path ?? "",
      source: skill.source,
      enabled: skill.enabled,
      userInvocable: skill.userInvocable,
    }));
  }

  async sendAndWait(prompt: string, timeoutMs: number): Promise<{ finalAnswer?: string }> {
    try {
      const reply = await this.session.sendAndWait({ prompt }, timeoutMs);
      const content: unknown = reply?.data?.content;
      return typeof content === "string" && content.length > 0 ? { finalAnswer: content } : {};
    } catch (error) {
      throw toPortError(error, this.errors.last);
    }
  }

  async invokeSkillCommand(name: string, input: string): Promise<{ prompt: string }> {
    // `commands.invoke` is experimental in the SDK; the result kind is checked rather than assumed.
    const result = await this.session.rpc.commands.invoke({ name, input });
    if (result.kind !== "agent-prompt") {
      throw new Error(`Invoking /${name} returned "${result.kind}" instead of an agent prompt.`);
    }
    return { prompt: result.prompt };
  }

  async abort(): Promise<void> {
    await this.session.abort();
  }

  async invokedSkills(): Promise<InvokedSkillSummary[]> {
    const { skills } = await this.session.rpc.skills.getInvoked();
    return skills.map((skill) => ({
      name: skill.name,
      path: skill.path,
      invokedAtTurn: typeof skill.invokedAtTurn === "number" ? skill.invokedAtTurn : null,
    }));
  }

  async surface(): Promise<SurfaceSnapshot> {
    // The two facts are read independently: these RPCs are experimental, and losing one must not
    // hide the other.
    const [tools, mcpServers] = await Promise.all([this.readTools(), this.readMcpServers()]);
    return { tools, mcpServers };
  }

  private async readTools(): Promise<string[] | null> {
    try {
      let { tools } = await this.session.rpc.tools.getCurrentMetadata();
      if (tools === null) {
        // The metadata is typed as nullable; if the list is not built yet, build it with the documented call.
        await this.session.rpc.tools.initializeAndValidate();
        ({ tools } = await this.session.rpc.tools.getCurrentMetadata());
      }
      return tools === null ? null : tools.map((tool) => tool.name);
    } catch {
      return null;
    }
  }

  private async readMcpServers(): Promise<McpServerState[] | null> {
    try {
      const { servers } = await this.session.rpc.mcp.list();
      return servers.map((server) => ({
        name: server.name,
        status: server.status,
        source: server.source ?? null,
      }));
    } catch {
      return null;
    }
  }

  async disconnect(): Promise<void> {
    await this.session.disconnect();
  }
}

class SdkPort implements CopilotPort {
  private readonly client: CopilotClient;
  /** Set while this runtime may be running; unregisters its emergency stop. */
  private release: (() => void) | null = null;

  constructor(options: PortFactoryOptions) {
    // `mode: "empty"` makes the SDK start from nothing: no user config, instructions, hooks,
    // memory or telemetry, and the isolated base directory is the runtime's COPILOT_HOME.
    // The transport is named because, when it is not, the SDK reads COPILOT_SDK_DEFAULT_CONNECTION
    // from the user's environment, and the in-process transport that value can select rejects the
    // `env` and `workingDirectory` passed below.
    this.client = new CopilotClient({
      connection: RuntimeConnection.forStdio(),
      mode: "empty",
      baseDirectory: options.runtimeHomeDir,
      workingDirectory: options.workingDirectory,
      env: options.env,
      logLevel: "error",
      ...(options.gitHubToken ? { gitHubToken: options.gitHubToken } : {}),
    });
  }

  async start(): Promise<void> {
    // A process that is cut short must be able to end this runtime without waiting for it. In SDK
    // 1.0.34 `forceStop()` sends the kill before its first `await` on the stdio transport, so it
    // need not be awaited; a live test checks that the workspace can be removed right after it.
    this.release ??= registerEmergencyStop(
      () => void this.client.forceStop().catch(() => undefined),
    );
    await this.client.start();
  }

  async status(): Promise<{ version: string | null; protocolVersion: number | null }> {
    const status = await this.client.getStatus();
    return {
      version: typeof status.version === "string" ? status.version : null,
      protocolVersion: typeof status.protocolVersion === "number" ? status.protocolVersion : null,
    };
  }

  /** Deliberately drops `login`, `host` and `statusMessage`; only the auth mechanism is reported. */
  async authStatus(): Promise<AuthSummary> {
    const auth = await this.client.getAuthStatus();
    return { isAuthenticated: auth.isAuthenticated === true, authType: auth.authType ?? null };
  }

  async listModels(): Promise<ModelSummary[]> {
    const models = await this.client.listModels();
    return models.map((model) => ({
      id: model.id,
      name: model.name,
      enabled: model.policy ? model.policy.state === "enabled" : undefined,
    }));
  }

  async createSession(options: PortSessionOptions): Promise<PortSession> {
    const errors: { last?: SessionErrorFields } = {};
    const session = await this.client.createSession({
      model: options.model,
      workingDirectory: options.workingDirectory,
      availableTools: new ToolSet().addBuiltIn(options.availableTools),
      // Off by default in "empty" mode; without it the candidate skill is never offered.
      // Keep every key here defined: the SDK spreads its empty-mode defaults under this object, so
      // a key set to `undefined` would replace an isolation default instead of keeping it.
      enableSkills: true,
      skillDirectories: [...options.skillDirectories],
      // Off by default, and "empty" mode does not pin it. On, the runtime would also load the
      // project's `.github/skills` and the user's personal skills into a benchmark.
      enableConfigDiscovery: false,
      // The runtime starts its built-in GitHub MCP server lazily even in "empty" mode.
      disabledMcpServers: [...options.disabledMcpServers],
      // "empty" mode strips the runtime's environment_context section unless the app claims it,
      // and that section is what tells the model its working directory. "preserve" claims it
      // while keeping the runtime's own text, as a real Copilot CLI session has it.
      systemMessage: {
        mode: "customize",
        sections: { environment_context: { action: "preserve" } },
      },
      onPermissionRequest: adaptPermissionHandler(options.onPermissionRequest),
      onEvent: (event) => {
        const portEvent = toPortEvent(event);
        if (portEvent.type === "session.error") errors.last = readErrorFields(portEvent.data);
        options.onEvent(portEvent);
      },
    });
    return new SdkSession(session, errors);
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.client.deleteSession(sessionId);
  }

  async stop(): Promise<Error[]> {
    const errors = await this.client.stop();
    // A stop that reported errors may have left the runtime running, so it can still be ended.
    if (errors.length === 0) this.unregister();
    return errors;
  }

  async forceStop(): Promise<void> {
    await this.client.forceStop();
    this.unregister();
  }

  private unregister(): void {
    this.release?.();
    this.release = null;
  }
}

export const createSdkPort: PortFactory = (options) => new SdkPort(options);
