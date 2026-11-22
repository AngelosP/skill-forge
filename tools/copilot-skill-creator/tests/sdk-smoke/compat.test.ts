import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CopilotClient,
  type CopilotClientMode,
  type CopilotSession,
  type SessionConfig,
  type SessionEvent,
  ToolSet,
} from "@github/copilot-sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installCommand } from "../../src/cli/commands/install.ts";
import type { CliContext } from "../../src/cli/context.ts";
import { ActivationObserver, assessActivation } from "../../src/runtime/copilot/activation.ts";
import { toPortEvent } from "../../src/runtime/copilot/sdk-adapt.ts";
import { createSdkPort } from "../../src/runtime/copilot/sdk-port.ts";
import {
  buildRuntimeEnv,
  resolveExtraPath,
  resolveGitHubToken,
} from "../../src/runtime/isolation/env.ts";
import { TOOL_PROFILES } from "../../src/runtime/isolation/permissions.ts";
import { DISABLED_MCP_SERVERS } from "../../src/runtime/isolation/surface.ts";
import { prepareRun } from "../../src/runtime/isolation/workspace.ts";
import { isInside, samePath } from "../../src/utils/paths.ts";
import { TempDirs } from "../support/tmp.ts";
import { leakedSince, listDescendants, type ProcessInfo } from "./processes.ts";
import { LIVE, MODEL, PROJECT_ROOT, SKILL_NAME, snapshotExample } from "./support.ts";

interface Sandbox {
  workspace: string;
  /** A directory the runtime is told to search for skills; tests add skills to it. */
  skillRoot: string;
  /** A stand-in for the user's home folder; the runtime's base directory is its `.copilot`. */
  userHome: string;
}

interface Probe extends Sandbox {
  session: CopilotSession;
  /** Every event the runtime delivered, starting with `session.start`. */
  events: SessionEvent[];
}

interface ProbeOptions {
  mode?: CopilotClientMode;
  /** Copies the example skill into the skill root before the session is created. */
  withSkill?: boolean;
  /** Runs once the sandbox folders exist, before the runtime starts. */
  prepare?: (sandbox: Sandbox) => Promise<void>;
  /**
   * Receives the isolated defaults and returns the exact config to send. Returning a copy without
   * a key omits it, which is not the same as setting it to `undefined`.
   */
  session?: (defaults: SessionConfig, sandbox: Sandbox) => SessionConfig;
}

const temps = new TempDirs();

/**
 * Starts a real runtime the way the production port does (isolated base directory, allowlisted
 * environment, read-only tools, built-in MCP server disabled), creates one session and hands it to
 * `body`. No prompt is sent, so nothing here reaches the model.
 */
async function withRuntime<T>(
  options: ProbeOptions,
  body: (probe: Probe) => Promise<T>,
): Promise<T> {
  const root = await temps.make("compat");
  const sandbox: Sandbox = {
    workspace: path.join(root, "ws"),
    skillRoot: path.join(root, "skills"),
    userHome: path.join(root, "user"),
  };
  const home = path.join(sandbox.userHome, ".copilot");
  for (const dir of [sandbox.workspace, sandbox.skillRoot, home]) {
    await mkdir(dir, { recursive: true });
  }
  if (options.withSkill) await snapshotExample(sandbox.skillRoot);
  await options.prepare?.(sandbox);
  const { env } = buildRuntimeEnv({ extraPath: resolveExtraPath() });
  const token = resolveGitHubToken();
  const client = new CopilotClient({
    mode: options.mode ?? "empty",
    baseDirectory: home,
    workingDirectory: sandbox.workspace,
    env,
    logLevel: "error",
    ...(token ? { gitHubToken: token.token } : {}),
  });
  const events: SessionEvent[] = [];
  try {
    await client.start();
    const defaults: SessionConfig = {
      model: MODEL,
      workingDirectory: sandbox.workspace,
      availableTools: new ToolSet().addBuiltIn(TOOL_PROFILES["read-only"]),
      enableSkills: true,
      skillDirectories: [sandbox.skillRoot],
      disabledMcpServers: [...DISABLED_MCP_SERVERS],
      onPermissionRequest: async () => ({ kind: "reject" }),
      onEvent: (event) => {
        events.push(event);
      },
    };
    const session = await client.createSession(
      options.session ? options.session(defaults, sandbox) : defaults,
    );
    const result = await body({ ...sandbox, session, events });
    await session.disconnect();
    return result;
  } finally {
    await client.stop();
  }
}

async function listSkills(session: CopilotSession) {
  await session.rpc.skills.ensureLoaded();
  const { skills } = await session.rpc.skills.list();
  return skills.map((skill) => ({
    name: skill.name,
    source: skill.source,
    enabled: skill.enabled,
    path: skill.path ?? "",
  }));
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error("The runtime never emitted the expected event.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Pins the SDK and runtime behaviour that docs/sdk-compatibility.md reports, so an upgrade that
 * changes it fails here instead of silently invalidating a measurement. Opt-in with the rest of
 * the live suite (`npm run test:live`), and free: no test sends a prompt.
 */
describe.skipIf(!LIVE)("live: SDK behaviour the tool relies on (no model calls)", () => {
  let before: ProcessInfo[] = [];
  beforeAll(() => {
    before = listDescendants();
  });
  afterAll(async () => {
    await temps.cleanup();
  });

  describe("client and session options", () => {
    it("empty mode refuses to start without a base directory of its own", () => {
      expect(() => new CopilotClient({ mode: "empty" })).toThrow(/baseDirectory/);
    });

    // The SDK spreads its mode defaults under the caller's config (`{ ...modeDefaults, ...config }`
    // in createSession), so a key that is present but undefined replaces the default. The last
    // case is that hazard: it is why the production port always sets enableSkills explicitly and
    // never forwards an optional isolation setting that might be undefined.
    it.each([
      {
        title: "enableSkills omitted: no skills load",
        config: ({ enableSkills: _default, ...rest }: SessionConfig): SessionConfig => rest,
        loaded: [],
      },
      {
        title: "enableSkills false: no skills load",
        config: (d: SessionConfig): SessionConfig => ({ ...d, enableSkills: false }),
        loaded: [],
      },
      {
        title: "enableSkills true: the candidate loads",
        config: (d: SessionConfig): SessionConfig => d,
        loaded: [SKILL_NAME],
      },
      {
        title:
          "enableSkills set to undefined: the empty-mode default is lost and the candidate loads",
        config: (d: SessionConfig): SessionConfig => ({ ...d, enableSkills: undefined }),
        loaded: [SKILL_NAME],
      },
    ])("$title", async (c) => {
      const skills = await withRuntime({ withSkill: true, session: c.config }, ({ session }) =>
        listSkills(session),
      );
      expect(skills.map((skill) => skill.name)).toEqual(c.loaded);
    });

    it.each(["root", "folder"] as const)(
      "skillDirectories accepts a skill's %s and reports its SKILL.md path",
      async (form) => {
        const { skills, skillRoot } = await withRuntime(
          {
            withSkill: true,
            session: (defaults, { skillRoot }) => ({
              ...defaults,
              skillDirectories: [form === "root" ? skillRoot : path.join(skillRoot, SKILL_NAME)],
            }),
          },
          async ({ session, skillRoot }) => ({ skills: await listSkills(session), skillRoot }),
        );
        expect(skills).toHaveLength(1);
        expect(skills[0]).toMatchObject({ name: SKILL_NAME, source: "custom", enabled: true });
        expect(samePath(skills[0]?.path ?? "", path.join(skillRoot, SKILL_NAME, "SKILL.md"))).toBe(
          true,
        );
      },
    );

    it("copilot-cli mode adds built-in skills even with an isolated home; empty mode adds none", async () => {
      const cli = await withRuntime({ mode: "copilot-cli" }, ({ session }) => listSkills(session));
      const empty = await withRuntime({ mode: "empty" }, ({ session }) => listSkills(session));
      expect(empty).toEqual([]);
      expect(cli.length).toBeGreaterThan(0);
      expect(cli.every((skill) => skill.source === "builtin")).toBe(true);
      if (process.platform === "win32") {
        // The reason catalog paths are compared after stripping the extended-length prefix.
        expect(cli.every((skill) => skill.path.startsWith("\\\\?\\"))).toBe(true);
      }
    });

    it("lists the requested tools before any prompt, and initializeAndValidate leaves them unchanged", async () => {
      const offered = async (session: CopilotSession) => {
        const { tools } = await session.rpc.tools.getCurrentMetadata();
        return (tools ?? []).map((tool) => tool.name).sort();
      };
      // The read-only profile names `skill`, but the runtime offers it only when a skill exists.
      await withRuntime({ withSkill: false }, async ({ session }) => {
        expect(await offered(session)).toEqual(["glob", "grep", "view"]);
        await session.rpc.tools.initializeAndValidate();
        expect(await offered(session)).toEqual(["glob", "grep", "view"]);
      });
      await withRuntime({ withSkill: true }, async ({ session }) => {
        expect(await offered(session)).toEqual(["glob", "grep", "skill", "view"]);
        await session.rpc.tools.initializeAndValidate();
        expect(await offered(session)).toEqual(["glob", "grep", "skill", "view"]);
      });
    });
  });

  describe("the skill catalog", () => {
    it("lists a disabled skill as disabled, and enable and disable toggle it", async () => {
      await withRuntime(
        {
          withSkill: true,
          session: (defaults) => ({ ...defaults, disabledSkills: [SKILL_NAME] }),
        },
        async ({ session }) => {
          const state = async () => (await listSkills(session)).map((s) => [s.name, s.enabled]);
          expect(await state()).toEqual([[SKILL_NAME, false]]);
          await session.rpc.skills.enable({ name: SKILL_NAME });
          expect(await state()).toEqual([[SKILL_NAME, true]]);
          await session.rpc.skills.disable({ name: SKILL_NAME });
          expect(await state()).toEqual([[SKILL_NAME, false]]);
        },
      );
    });

    it("does not see a skill added after the session started until skills.reload()", async () => {
      await withRuntime({ withSkill: false }, async ({ session, skillRoot }) => {
        expect(await listSkills(session)).toEqual([]);
        await snapshotExample(skillRoot);
        // ensureLoaded() is part of listSkills(), so this also shows it does not rescan the disk.
        expect(await listSkills(session)).toEqual([]);
        expect(await session.rpc.skills.reload()).toEqual({ warnings: [], errors: [] });
        expect((await listSkills(session)).map((skill) => skill.name)).toEqual([SKILL_NAME]);
      });
    });
  });

  // `skillforge install` writes where the docs say Copilot looks. These show the runtime finds
  // both installs when it is asked to discover configuration, and that the production port, which
  // must only ever see the skills it was given, never asks.
  describe("skills that skillforge install placed", () => {
    /** Installs one example for the workspace's project and one for the sandbox user. */
    async function installBoth({ workspace, userHome }: Sandbox): Promise<void> {
      await mkdir(path.join(workspace, ".git"));
      for (const [name, scope] of [
        ["stock-level-report", "project"],
        ["release-notes", "personal"],
      ] as const) {
        const output: string[] = [];
        const ctx: CliContext = {
          io: { stdout: (text) => output.push(text), stderr: (text) => output.push(text) },
          env: {},
          cwd: workspace,
          platform: process.platform,
          nodeVersion: process.versions.node,
          version: "0.0.0-compat",
          home: userHome,
          open: async () => undefined,
          loadRuntime: () => Promise.reject(new Error("install never starts a runtime")),
        };
        const source = path.join(PROJECT_ROOT, "examples", name, "skills", name);
        const code = await installCommand.run([source, "--scope", scope, "--apply"], ctx);
        expect(code, output.join("")).toBe(0);
      }
    }

    const inSandbox = (skillPath: string, { workspace, userHome }: Sandbox) =>
      isInside(workspace, skillPath) || isInside(userHome, skillPath);

    it("with config discovery on, the runtime lists the project and the personal install", async () => {
      const { skills, sandbox } = await withRuntime(
        {
          prepare: installBoth,
          session: (defaults) => ({ ...defaults, enableConfigDiscovery: true }),
        },
        async ({ session, ...sandbox }) => ({ skills: await listSkills(session), sandbox }),
      );
      // Only what this test placed: a machine with its own ~/.agents/skills would add more.
      const placed = skills
        .filter((skill) => inSandbox(skill.path, sandbox))
        .sort((a, b) => a.name.localeCompare(b.name));
      expect(placed.map(({ name, source, enabled }) => ({ name, source, enabled }))).toEqual([
        { name: "release-notes", source: "personal-copilot", enabled: true },
        { name: "stock-level-report", source: "project", enabled: true },
      ]);
      const expected = [
        path.join(sandbox.userHome, ".copilot", "skills", "release-notes", "SKILL.md"),
        path.join(sandbox.workspace, ".github", "skills", "stock-level-report", "SKILL.md"),
      ];
      expect(placed.every((skill, i) => samePath(skill.path, expected[i] ?? ""))).toBe(true);
    });

    it("with config discovery left out, the runtime lists neither", async () => {
      const skills = await withRuntime({ prepare: installBoth }, ({ session }) =>
        listSkills(session),
      );
      expect(skills).toEqual([]);
    });

    it("the production port lists neither, though it starts in that project with that home", async () => {
      const root = await temps.make("compat");
      const sandbox: Sandbox = {
        workspace: path.join(root, "ws"),
        skillRoot: path.join(root, "skills"),
        userHome: path.join(root, "user"),
      };
      const copilotHome = path.join(sandbox.userHome, ".copilot");
      for (const dir of [sandbox.workspace, copilotHome]) await mkdir(dir, { recursive: true });
      await installBoth(sandbox);
      const { env } = buildRuntimeEnv({ extraPath: resolveExtraPath() });
      const token = resolveGitHubToken();
      const port = createSdkPort({
        runtimeHomeDir: copilotHome,
        workingDirectory: sandbox.workspace,
        env,
        ...(token ? { gitHubToken: token.token } : {}),
      });
      try {
        await port.start();
        const session = await port.createSession({
          model: MODEL,
          workingDirectory: sandbox.workspace,
          availableTools: TOOL_PROFILES["read-only"],
          skillDirectories: [],
          disabledMcpServers: [...DISABLED_MCP_SERVERS],
          onPermissionRequest: () => ({ kind: "reject" }),
          onEvent: () => undefined,
        });
        try {
          expect(await session.catalog()).toEqual([]);
        } finally {
          await session.disconnect();
        }
      } finally {
        await port.stop();
      }
    });
  });

  describe("custom agents", () => {
    it("an agent that lists a skill preloads it eagerly, and that is never scored as an auto-trigger", async () => {
      await withRuntime(
        {
          withSkill: true,
          session: (defaults) => ({
            ...defaults,
            customAgents: [
              {
                name: "probe-agent",
                description: "Probe agent used to verify the custom agent surface.",
                prompt: "You are a probe agent.",
                tools: ["view"],
                skills: [SKILL_NAME],
                infer: false,
              },
            ],
            agent: "probe-agent",
          }),
        },
        async ({ session, events, skillRoot }) => {
          const { agent } = await session.rpc.agent.getCurrent();
          expect(agent).toMatchObject({ name: "probe-agent", skills: [SKILL_NAME] });

          const preload = await waitFor(() =>
            events.find((event) => event.type === "skill.invoked"),
          );
          expect(preload.data).toMatchObject({
            name: SKILL_NAME,
            trigger: "context-load",
            invokedAtTurn: 0,
          });
          // The runtime's own invoked-skills list does not include an eager preload, so it cannot
          // be used to cross-check this kind of activation.
          expect((await session.rpc.skills.getInvoked()).skills).toEqual([]);

          const identity = {
            name: SKILL_NAME,
            skillMdPath: path.join(skillRoot, SKILL_NAME, "SKILL.md"),
          };
          const observer = new ActivationObserver(identity);
          for (const event of events) observer.observe(toPortEvent(event));
          const verdict = assessActivation({
            expected: identity,
            activations: observer.activations,
            status: "completed",
            contaminated: false,
            firstToolCall: null,
          });
          expect(verdict.verdict).toBe("forced");
          expect(verdict.firstToolVerdict.verdict).toBe("forced");
        },
      );
    });
  });

  // `eval run --activation forced` injects the skill this way, and refuses a skill that sets
  // `user-invocable: false` before any session starts, because of the second test.
  describe("forced activation", () => {
    /** Invokes the skill as `/name` would and returns what the runtime did; no prompt is sent. */
    const invokeCommand = (frontMatterLine: string | null) =>
      withRuntime({ withSkill: true }, async ({ session, events, skillRoot }) => {
        if (frontMatterLine !== null) {
          const file = path.join(skillRoot, SKILL_NAME, "SKILL.md");
          const text = await readFile(file, "utf8");
          const changed = text.replace(/^---\r?\n/, `---\n${frontMatterLine}\n`);
          expect(changed).not.toBe(text);
          await writeFile(file, changed);
          expect(await session.rpc.skills.reload()).toEqual({ warnings: [], errors: [] });
        }
        await session.rpc.skills.ensureLoaded();
        const listed = (await session.rpc.skills.list()).skills.map((skill) => ({
          name: skill.name,
          userInvocable: skill.userInvocable,
        }));
        const before = events.length;
        const invocation = await session.rpc.commands
          .invoke({ name: SKILL_NAME, input: "probe input" })
          .then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error: String(error) }),
          );
        // Long enough for a model call to have started, had the command made one.
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const after = events
          .slice(before)
          .map((event) => [event.type, (event.data as { trigger?: unknown }).trigger]);
        const invoked = (await session.rpc.skills.getInvoked()).skills.map((skill) => skill.name);
        return { listed, invocation, after, invoked };
      });

    it("records a user-invoked activation and returns the prompt to send, without a model call", async () => {
      const { listed, invocation, after, invoked } = await invokeCommand(null);
      expect(listed).toEqual([{ name: SKILL_NAME, userInvocable: true }]);
      expect(invocation.ok).toBe(true);
      if (!invocation.ok) return;
      expect(invocation.value).toMatchObject({
        kind: "agent-prompt",
        displayPrompt: `/${SKILL_NAME} probe input`,
      });
      const prompt = (invocation.value as { prompt: string }).prompt;
      expect(prompt).toMatch(
        new RegExp(`^The user explicitly invoked the "/${SKILL_NAME}" skill\\. Follow its`),
      );
      // The case's prompt reaches the model as the command's arguments, inside the skill's text.
      expect(prompt).toContain(`<skill-context name="${SKILL_NAME}">`);
      expect(prompt).toMatch(/ARGUMENTS: probe input\s*<\/skill-context>$/);
      expect(after).toEqual([["skill.invoked", "user-invoked"]]);
      expect(invoked).toEqual([SKILL_NAME]);
    });

    it("cannot invoke a skill that sets user-invocable: false, and records nothing", async () => {
      const { listed, invocation, after, invoked } = await invokeCommand("user-invocable: false");
      expect(listed).toEqual([{ name: SKILL_NAME, userInvocable: false }]);
      expect(invocation).toEqual({
        ok: false,
        error: expect.stringContaining(`Unknown slash command: /${SKILL_NAME}`),
      });
      expect(after).toEqual([]);
      expect(invoked).toEqual([]);
    });
  });

  // With no `connection`, the SDK picks its transport from this variable in the environment of this
  // process, not from the allowlisted `env` handed to the client. It is a private constant in the
  // SDK, so the control is what notices a rename.
  describe("the transport is not chosen by the environment", () => {
    const TRANSPORT_VARIABLE = "COPILOT_SDK_DEFAULT_CONNECTION";
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("control: a client that names no connection takes its transport from the variable", async () => {
      vi.stubEnv(TRANSPORT_VARIABLE, "inprocess");
      const root = await temps.make("compat");
      expect(
        () =>
          new CopilotClient({
            mode: "empty",
            baseDirectory: path.join(root, "home"),
            workingDirectory: path.join(root, "ws"),
            env: {},
          }),
      ).toThrow(/forInProcess/);
    });

    it.each(["inprocess", "not-a-transport"])(
      "the production port still starts its runtime over stdio when the variable is %j",
      async (value) => {
        vi.stubEnv(TRANSPORT_VARIABLE, value);
        const prepared = await prepareRun({});
        try {
          const { env } = buildRuntimeEnv({ extraPath: resolveExtraPath() });
          const port = createSdkPort({
            runtimeHomeDir: prepared.runtimeHomeDir,
            workingDirectory: prepared.workspaceDir,
            env,
          });
          try {
            await port.start();
            expect((await port.status()).version).toMatch(/^\d+\.\d+\.\d+/);
          } finally {
            await port.stop();
          }
        } finally {
          await prepared.cleanup();
        }
      },
    );
  });

  it("every runtime these tests started has exited", async () => {
    expect(await leakedSince(before)).toEqual([]);
  });
});
