import { getEventListeners } from "node:events";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CopilotRunner, type CopilotRunnerOptions } from "../../src/runtime/copilot/runner.ts";
import {
  type AgentRunRequest,
  PortError,
  type PortEvent,
  type PortFactory,
} from "../../src/runtime/copilot/types.ts";
import { TOOL_PROFILES } from "../../src/runtime/isolation/permissions.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import {
  builtinSkillEntry,
  createFakePortFactory,
  type FakeConfig,
  type FakeScript,
} from "../support/fake-port.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const SKILL_MD =
  "---\nname: my-skill\ndescription: Use when the user asks about low stock.\n---\n# My skill\n";
const TOKEN = "ghp_NEVERINENVIRONMENT0123456789abcdef";

const temps = new TempDirs();
let root: string;
let skillRoot: string;
let workspace: string;
let home: string;
let skillMd: string;

beforeEach(async () => {
  root = await temps.make("runner");
  skillRoot = path.join(root, "skills");
  workspace = path.join(root, "ws");
  home = path.join(root, "home");
  await writeTree(skillRoot, { "my-skill/SKILL.md": SKILL_MD });
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  skillMd = path.join(skillRoot, "my-skill", "SKILL.md");
});

afterEach(async () => {
  await temps.cleanup();
});

function request(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    runId: "run-1",
    prompt: "Which items are low?",
    workspaceDir: workspace,
    runtimeHomeDir: home,
    model: "test-model",
    skillPaths: [skillRoot],
    expectedCatalog: [{ name: "my-skill", skillMdPath: skillMd }],
    expectedSkill: { name: "my-skill", skillMdPath: skillMd },
    maxWallTimeMs: 2000,
    permissionPolicy: "sandboxed-write",
    toolsProfile: "read-write",
    ...overrides,
  };
}

function baselineRequest(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  const base = request({ skillPaths: [], expectedCatalog: [], ...overrides });
  const { expectedSkill: _drop, ...rest } = base;
  return rest;
}

function setup(
  config: FakeConfig = {},
  options: Partial<CopilotRunnerOptions> = {},
  wrap: (factory: PortFactory) => PortFactory = (factory) => factory,
) {
  const fake = createFakePortFactory(config);
  const runner = new CopilotRunner({
    portFactory: wrap(fake.factory),
    sdkVersion: "1.0.34",
    env: { PATH: "C:\\Windows" },
    limits: {
      abortTimeoutMs: 60,
      rpcTimeoutMs: 60,
      disconnectTimeoutMs: 60,
      deleteTimeoutMs: 60,
      stopTimeoutMs: 60,
      forceStopTimeoutMs: 60,
    },
    ...options,
  });
  return { fake, runner };
}

const HAPPY_ORDER = [
  "start",
  "status",
  "createSession",
  "catalog",
  "sendAndWait",
  "invokedSkills",
  "surface",
  "disconnect",
  "deleteSession",
  "stop",
];

describe("CopilotRunner: a skill the model chooses to use", () => {
  it("completes, attests the catalog first, records the activation and cleans up in order", async () => {
    const { fake, runner } = setup({
      script: async (ctx) => {
        ctx.invokeSkill("my-skill");
        await ctx.writeWorkspaceFile("out.json", "{}");
        ctx.usage({ input: 1200, output: 80 });
        ctx.assistantSays("Report written.");
      },
    });
    const { result, rawEvents } = await runner.run(request());

    expect(result.status).toBe("completed");
    expect(result.error).toBeUndefined();
    expect(result.catalog.ok).toBe(true);
    expect(result.activation.verdict).toBe("invoked");
    expect(result.activatedSkills).toHaveLength(1);
    expect(result.activatedSkills[0]).toMatchObject({
      name: "my-skill",
      trigger: "agent-invoked",
      matchesExpected: true,
    });
    expect(result.finalAnswer).toBe("Report written.");
    expect(result.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(result.toolEvents.map((t) => t.tool)).toEqual(["skill", "create"]);
    expect(result.activationCrossCheck).toEqual({ agrees: true, rpcSkills: ["my-skill"] });

    expect(fake.last().calls).toEqual(HAPPY_ORDER);
    expect(result.cleanup).toEqual({
      disconnected: true,
      sessionDeleted: true,
      stopped: true,
      forced: false,
      errors: [],
    });
    // Usage includes the shutdown event that only arrives while disconnecting.
    expect(result.tokenUsage).toMatchObject({
      input: 1200,
      output: 80,
      apiCalls: 1,
      premiumRequests: 0.33,
    });
    expect(rawEvents.at(-1)?.type).toBe("session.shutdown");
    expect(rawEvents.some((e) => e.type === "skill.invoked")).toBe(true);
    expect(result.runtime).toMatchObject({
      sdkVersion: "1.0.34",
      runtimeVersion: "1.0.112",
      protocolVersion: 3,
    });
    expect(Date.parse(result.finishedAt)).toBeGreaterThanOrEqual(Date.parse(result.startedAt));
  });

  it("gives the runtime only the isolated configuration it was asked to", async () => {
    const { fake, runner } = setup({}, { gitHubToken: TOKEN });
    await runner.run(request());
    const port = fake.last();
    expect(port.factoryOptions.runtimeHomeDir).toBe(home);
    expect(port.factoryOptions.workingDirectory).toBe(workspace);
    expect(port.factoryOptions.env).toEqual({ PATH: "C:\\Windows" });
    expect(JSON.stringify(port.factoryOptions.env)).not.toContain(TOKEN);
    expect(port.factoryOptions.gitHubToken).toBe(TOKEN);
    expect(port.sessionOptions?.model).toBe("test-model");
    expect(port.sessionOptions?.availableTools).toEqual(TOOL_PROFILES["read-write"]);
    expect(port.sessionOptions?.skillDirectories).toEqual([skillRoot]);
    expect(port.sessionOptions?.workingDirectory).toBe(workspace);
    expect(port.prompts).toEqual(["Which items are low?"]);
  });

  it("scores injection that the model did not choose as forced, not invoked", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        ctx.invokeSkill("my-skill", { trigger: "user-invoked" });
        ctx.assistantSays("ok");
      },
    });
    const { result } = await runner.run(request());
    expect(result.status).toBe("completed");
    expect(result.activation.verdict).toBe("forced");
  });
});

describe("CopilotRunner: controls", () => {
  it("a completed near-miss run without an activation is a real negative", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        ctx.assistantSays("Converted to a table.");
      },
    });
    const { result } = await runner.run(request({ prompt: "Convert inventory.csv to markdown" }));
    expect(result.status).toBe("completed");
    expect(result.activation.verdict).toBe("not_invoked");
    expect(result.activatedSkills).toEqual([]);
  });

  it("a baseline arm attests an empty catalog and sends no skill directories", async () => {
    const { fake, runner } = setup();
    const { result } = await runner.run(baselineRequest());
    expect(result.status).toBe("completed");
    expect(result.catalog).toMatchObject({ ok: true, actual: [] });
    expect(result.activation.verdict).toBe("not_invoked");
    expect(fake.last().sessionOptions?.skillDirectories).toEqual([]);
  });

  it("blocks a contaminated baseline before any prompt is sent", async () => {
    const { fake, runner } = setup({ catalogExtra: [builtinSkillEntry("pr-stack")] });
    const { result } = await runner.run(baselineRequest());
    expect(result.status).toBe("blocked");
    expect(result.error?.code).toBe("CONTAMINATED_CATALOG");
    expect(result.error?.message).toContain("pr-stack");
    expect(result.catalog.ok).toBe(false);
    expect(result.activation.verdict).toBe("unknown");
    expect(fake.last().prompts).toEqual([]);
    expect(fake.last().calls).not.toContain("sendAndWait");
    expect(result.cleanup).toMatchObject({ disconnected: true, stopped: true });
  });

  it("blocks when the candidate skill never made it into the runtime catalog", async () => {
    const { fake, runner } = setup({ hideSkills: true });
    const { result } = await runner.run(request());
    expect(result.status).toBe("blocked");
    expect(result.error?.code).toBe("CONTAMINATED_CATALOG");
    expect(result.error?.message).toContain("not in the runtime catalog");
    expect(fake.last().prompts).toEqual([]);
  });

  it("blocks when extra skills sit alongside the candidate", async () => {
    const { fake, runner } = setup({ catalogExtra: [builtinSkillEntry("customize-cloud-agent")] });
    const { result } = await runner.run(request());
    expect(result.status).toBe("blocked");
    expect(fake.last().prompts).toEqual([]);
  });
});

describe("CopilotRunner: forced activation is a separate mode", () => {
  const forced = (overrides: Partial<AgentRunRequest> = {}) =>
    request({ activationMode: "forced", ...overrides });

  it("invokes the skill command, sends the prompt it returns, and reports forced, never invoked", async () => {
    const { fake, runner } = setup({
      script: async (ctx) => {
        ctx.usage();
        ctx.assistantSays("Report written.");
      },
    });
    const { result } = await runner.run(forced());

    expect(result.status).toBe("completed");
    expect(result.activationMode).toBe("forced");
    expect(result.activation.verdict).toBe("forced");
    expect(result.activatedSkills).toHaveLength(1);
    expect(result.activatedSkills[0]).toMatchObject({
      name: "my-skill",
      trigger: "user-invoked",
      matchesExpected: true,
    });
    const calls = fake.last().calls;
    expect(calls.indexOf("invokeSkillCommand")).toBeGreaterThan(calls.indexOf("catalog"));
    expect(calls.indexOf("invokeSkillCommand")).toBeLessThan(calls.indexOf("sendAndWait"));
    expect(fake.last().prompts).toHaveLength(1);
    expect(fake.last().prompts[0]).toContain('explicitly invoked the "/my-skill" skill');
    expect(fake.last().prompts[0]).toContain("Which items are low?");
  });

  it("is not distinguishable from a natural activation by the runtime's own list, only by trigger", async () => {
    const { runner } = setup();
    const { result } = await runner.run(forced());
    expect(result.activationCrossCheck).toEqual({ agrees: true, rpcSkills: ["my-skill"] });
    expect(result.activation.verdict).not.toBe("invoked");
  });

  it("auto mode never calls the command and says so on the result", async () => {
    const { fake, runner } = setup({
      script: async (ctx) => {
        ctx.invokeSkill("my-skill");
      },
    });
    const { result } = await runner.run(request());
    expect(result.activationMode).toBe("auto");
    expect(fake.last().calls).not.toContain("invokeSkillCommand");
    expect(result.activation.verdict).toBe("invoked");
  });

  it("refuses a forced run that names no skill, before anything starts", async () => {
    const { fake, runner } = setup();
    const { expectedSkill: _drop, ...noSkill } = forced();
    await expect(runner.run(noSkill)).rejects.toMatchObject({ code: "USAGE" });
    expect(fake.ports).toHaveLength(0);
  });

  it("a failing invocation fails the run and no prompt is sent", async () => {
    const { fake, runner } = setup({ invokeSkillCommandError: new Error("command exploded") });
    const { result } = await runner.run(forced());
    expect(result.status).toBe("failed");
    expect(result.error?.message).toContain("command exploded");
    expect(result.activation.verdict).toBe("unknown");
    expect(fake.last().prompts).toEqual([]);
    expect(result.cleanup).toMatchObject({ disconnected: true, stopped: true });
  });

  it("a contaminated catalog still blocks a forced run before the command is invoked", async () => {
    const { fake, runner } = setup({ catalogExtra: [builtinSkillEntry("pr-stack")] });
    const { result } = await runner.run(forced());
    expect(result.status).toBe("blocked");
    expect(result.error?.code).toBe("CONTAMINATED_CATALOG");
    expect(fake.last().calls).not.toContain("invokeSkillCommand");
  });
});

describe("CopilotRunner: timeouts and cancellation", () => {
  it("times out a hung run, aborts it, and cleans up", async () => {
    const { fake, runner } = setup({ script: (ctx) => ctx.hang() });
    const { result } = await runner.run(request({ maxWallTimeMs: 60 }));
    expect(result.status).toBe("timed_out");
    expect(result.error?.code).toBe("TIMEOUT");
    expect(result.wallTimeMs).toBeGreaterThanOrEqual(55);
    expect(result.activation.verdict).toBe("unknown");
    const calls = fake.last().calls;
    expect(calls.indexOf("abort")).toBeGreaterThan(calls.indexOf("sendAndWait"));
    expect(calls.indexOf("abort")).toBeLessThan(calls.indexOf("disconnect"));
    expect(calls).not.toContain("invokedSkills");
    expect(result.cleanup).toMatchObject({
      disconnected: true,
      sessionDeleted: true,
      stopped: true,
      forced: false,
    });
  });

  it("keeps an activation that was observed before the run timed out", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        ctx.invokeSkill("my-skill");
        return ctx.hang();
      },
    });
    const { result } = await runner.run(request({ maxWallTimeMs: 60 }));
    expect(result.status).toBe("timed_out");
    expect(result.activation.verdict).toBe("invoked");
  });

  it("cancels on an abort signal, aborts the session and cleans up", async () => {
    const controller = new AbortController();
    const { fake, runner } = setup({ script: (ctx) => ctx.hang() });
    const pending = runner.run(request({ signal: controller.signal, maxWallTimeMs: 5000 }));
    setTimeout(() => controller.abort(), 40);
    const { result } = await pending;
    expect(result.status).toBe("cancelled");
    expect(result.error?.code).toBe("CANCELLED");
    expect(result.error?.message).toBe("The run was cancelled.");
    expect(fake.last().prompts).toHaveLength(1);
    expect(fake.last().calls).toContain("abort");
    expect(result.cleanup).toMatchObject({ disconnected: true, stopped: true });
    expect(result.wallTimeMs).toBeLessThan(2000);
  });

  it("does not start anything when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { fake, runner } = setup();
    const { result } = await runner.run(request({ signal: controller.signal }));
    expect(result.status).toBe("cancelled");
    expect(fake.ports).toHaveLength(0);
  });

  it("says there was nothing to stop when no runtime was ever created, instead of that it did not stop", async () => {
    const nothingToStop = {
      disconnected: false,
      sessionDeleted: false,
      stopped: null,
      forced: false,
      errors: [],
    };
    const controller = new AbortController();
    controller.abort();
    const cancelled = await setup().runner.run(request({ signal: controller.signal }));
    expect(cancelled.result.cleanup).toEqual(nothingToStop);

    const refused = await setup().runner.run(request({ permissionPolicy: "trusted-full" }));
    expect(refused.result.status).toBe("blocked");
    expect(refused.result.cleanup).toEqual(nothingToStop);

    const unbuildable = new CopilotRunner({
      portFactory: () => {
        throw new Error("the runtime could not be created");
      },
      sdkVersion: "1.0.34",
      env: { PATH: "C:\\Windows" },
    });
    const failed = await unbuildable.run(request());
    expect(failed.result.status).toBe("failed");
    expect(failed.result.cleanup).toEqual(nothingToStop);
  });

  it("forces the runtime down when abort itself hangs", async () => {
    const { fake, runner } = setup({ script: (ctx) => ctx.hang(), hangAbort: true });
    const { result } = await runner.run(request({ maxWallTimeMs: 40 }));
    expect(result.status).toBe("timed_out");
    expect(fake.last().calls).toContain("forceStop");
    expect(result.cleanup.forced).toBe(true);
    expect(result.cleanup.errors.join(" ")).toContain("abort");
  });

  it("forces the runtime down when abort fails", async () => {
    const { fake, runner } = setup({
      script: (ctx) => ctx.hang(),
      abortError: new Error("rpc closed"),
    });
    const { result } = await runner.run(request({ maxWallTimeMs: 40 }));
    expect(result.status).toBe("timed_out");
    expect(fake.last().calls).toContain("forceStop");
    expect(result.cleanup.errors).toContain("abort: rpc closed");
  });
});

describe("CopilotRunner: a cancel that arrives before the prompt is sent", () => {
  type Step = "start" | "createSession" | "catalog" | "invokeSkillCommand";

  /** Wraps the fake so that the signal fires the moment one startup step has finished. */
  function cancelAfter(step: Step, controller: AbortController) {
    return (factory: PortFactory): PortFactory =>
      (options) => {
        const fire = (done: Step): void => {
          if (done === step) controller.abort();
        };
        const port = factory(options);
        return {
          ...port,
          async start() {
            await port.start();
            fire("start");
          },
          async createSession(sessionOptions) {
            const session = await port.createSession(sessionOptions);
            fire("createSession");
            return {
              ...session,
              async catalog() {
                const entries = await session.catalog();
                fire("catalog");
                return entries;
              },
              async invokeSkillCommand(name, input) {
                const invocation = await session.invokeSkillCommand(name, input);
                fire("invokeSkillCommand");
                return invocation;
              },
            };
          },
        };
      };
  }

  it.each([
    ["the runtime has started", "start", {}],
    ["the session has been created", "createSession", {}],
    ["the skill catalog has loaded", "catalog", {}],
    ["the skill command has been invoked", "invokeSkillCommand", { activationMode: "forced" }],
  ] as const)("sends no prompt when the signal fires after %s", async (_when, step, overrides) => {
    const controller = new AbortController();
    const { fake, runner } = setup({}, {}, cancelAfter(step, controller));
    const { result } = await runner.run(request({ ...overrides, signal: controller.signal }));

    expect(controller.signal.aborted).toBe(true);
    expect(result.status).toBe("cancelled");
    expect(result.error?.code).toBe("CANCELLED");
    expect(fake.last().prompts).toEqual([]);
    const calls = fake.last().calls;
    expect(calls).not.toContain("sendAndWait");
    // Nothing is in flight, so there is nothing to abort.
    expect(calls).not.toContain("abort");
    expect(result.error?.message).toContain("before the prompt was sent");
    expect(result.cleanup).toMatchObject({
      disconnected: true,
      sessionDeleted: true,
      stopped: true,
      forced: false,
    });
  });

  it("still reports a contaminated catalog as blocked when the signal fired during startup", async () => {
    const controller = new AbortController();
    const { fake, runner } = setup(
      { catalogExtra: [builtinSkillEntry("pr-stack")] },
      {},
      cancelAfter("catalog", controller),
    );
    const { result } = await runner.run(request({ signal: controller.signal }));
    expect(result.status).toBe("blocked");
    expect(result.error?.code).toBe("CONTAMINATED_CATALOG");
    expect(fake.last().prompts).toEqual([]);
  });

  it("treats a signal that fires while the prompt is being sent as a cancel of a prompt in flight", async () => {
    const controller = new AbortController();
    const { fake, runner } = setup({
      script: async (ctx) => {
        controller.abort();
        return ctx.hang();
      },
    });
    const { result } = await runner.run(
      request({ signal: controller.signal, maxWallTimeMs: 5000 }),
    );
    expect(result.status).toBe("cancelled");
    expect(result.error?.message).toBe("The run was cancelled.");
    expect(fake.last().prompts).toHaveLength(1);
    expect(fake.last().calls).toContain("abort");
    expect(result.wallTimeMs).toBeLessThan(2000);
  });

  const throwsAtOnce =
    (factory: PortFactory): PortFactory =>
    (options) => {
      const port = factory(options);
      return {
        ...port,
        async createSession(sessionOptions) {
          const session = await port.createSession(sessionOptions);
          return {
            ...session,
            sendAndWait: () => {
              throw new Error("the transport closed");
            },
          };
        },
      };
    };

  it.each([
    { when: "the prompt is answered", config: {}, overrides: {}, status: "completed" },
    {
      when: "the run times out",
      config: { script: (ctx) => ctx.hang() } satisfies FakeConfig,
      overrides: { maxWallTimeMs: 40 },
      status: "timed_out",
    },
    {
      when: "sending the prompt throws instead of rejecting",
      config: {},
      overrides: {},
      wrap: throwsAtOnce,
      status: "failed",
    },
  ])("leaves nothing listening on the signal when $when", async (ending) => {
    const controller = new AbortController();
    const { runner } = setup(ending.config, {}, "wrap" in ending ? ending.wrap : undefined);
    const { result } = await runner.run(
      request({ ...ending.overrides, signal: controller.signal }),
    );
    expect(result.status).toBe(ending.status);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });
});

describe("CopilotRunner: error classification", () => {
  const session = (errorType: string, message = "failed") =>
    new PortError(message, { kind: "session-error", errorType });

  it.each([
    ["authentication", session("authentication"), "blocked", "AUTH_MISSING"],
    ["authorization", session("authorization"), "blocked", "POLICY_BLOCKED"],
    ["policy", session("policy"), "blocked", "POLICY_BLOCKED"],
    ["quota", session("quota"), "blocked", "QUOTA_EXCEEDED"],
    ["rate limit", session("rate_limit"), "blocked", "RATE_LIMITED"],
    ["port timeout", new PortError("slow", { kind: "timeout" }), "timed_out", "TIMEOUT"],
    ["port abort", new PortError("stopped", { kind: "aborted" }), "cancelled", "CANCELLED"],
    [
      "SDK timeout text",
      new Error("Timeout after 60000ms waiting for session.idle"),
      "timed_out",
      "TIMEOUT",
    ],
    [
      "SDK abort text",
      new Error("The requested run was aborted before completion."),
      "cancelled",
      "CANCELLED",
    ],
    ["not signed in", new Error("You are not logged in to GitHub"), "blocked", "AUTH_MISSING"],
    ["context limit", session("context_limit", "too long"), "failed", "SDK_ERROR"],
    ["anything else", new Error("kaboom"), "failed", "SDK_ERROR"],
  ] as const)("%s", async (_label, error, status, code) => {
    const { runner } = setup({
      script: async () => {
        throw error;
      },
    });
    const { result } = await runner.run(request());
    expect(result.status).toBe(status);
    expect(result.error?.code).toBe(code);
    expect(result.error?.message).toBeTruthy();
    expect(result.cleanup.stopped).toBe(true);
  });

  it("treats an unsupported model at session creation as blocked, and still stops the runtime", async () => {
    const { fake, runner } = setup({
      createSessionError: new Error("Model 'gpt-nope' is not available"),
    });
    const { result } = await runner.run(request({ model: "gpt-nope" }));
    expect(result.status).toBe("blocked");
    expect(result.error?.code).toBe("MODEL_UNAVAILABLE");
    expect(result.error?.message).toContain("gpt-nope");
    expect(fake.last().calls).toEqual(["start", "status", "createSession", "stop"]);
    expect(result.cleanup.stopped).toBe(true);
  });

  it("reports a failed start as a failed run and still tries to stop", async () => {
    const { fake, runner } = setup({ startError: new Error("spawn EACCES") });
    const { result } = await runner.run(request());
    expect(result.status).toBe("failed");
    expect(result.error).toMatchObject({ code: "SDK_ERROR" });
    expect(fake.last().calls).toContain("stop");
  });

  it("times out a runtime that never starts, and forces it down", async () => {
    const { fake, runner } = setup({ hangStart: true });
    const { result } = await runner.run(request({ startupTimeoutMs: 40 }));
    expect(result.status).toBe("timed_out");
    expect(result.error?.message).toContain("runtime start");
    expect(fake.last().calls).toContain("forceStop");
    expect(result.cleanup.forced).toBe(true);
    expect(result.startupMs).toBeGreaterThanOrEqual(35);
  });
});

describe("CopilotRunner: cleanup never changes the outcome", () => {
  it("escalates to forceStop when stop reports errors, but the run stays completed", async () => {
    const { fake, runner } = setup({ stopErrors: [new Error("child still alive")] });
    const { result } = await runner.run(request());
    expect(result.status).toBe("completed");
    expect(fake.last().calls.slice(-2)).toEqual(["stop", "forceStop"]);
    expect(result.cleanup).toMatchObject({ forced: true, stopped: true });
    expect(result.cleanup.errors).toContain("stop: child still alive");
  });

  it("escalates to forceStop when stop throws", async () => {
    const { fake, runner } = setup({ stopThrows: new Error("pipe closed") });
    const { result } = await runner.run(request());
    expect(result.status).toBe("completed");
    expect(fake.last().calls).toContain("forceStop");
    expect(result.cleanup.errors).toContain("stop: pipe closed");
  });

  it("gives up waiting for a hung disconnect, still deletes the session, and forces the stop", async () => {
    const { fake, runner } = setup({ hangDisconnect: true });
    const { result } = await runner.run(request());
    expect(result.status).toBe("completed");
    expect(result.cleanup.disconnected).toBe(false);
    expect(result.cleanup.sessionDeleted).toBe(true);
    expect(result.cleanup.forced).toBe(true);
    expect(result.cleanup.errors.join(" ")).toContain("session disconnect did not finish");
    expect(fake.last().calls).toContain("deleteSession");
  });

  it("records a failing deleteSession without failing the run", async () => {
    const { runner } = setup({ deleteError: new Error("no such session") });
    const { result } = await runner.run(request());
    expect(result.status).toBe("completed");
    expect(result.cleanup.sessionDeleted).toBe(false);
    expect(result.cleanup.errors).toContain("deleteSession: no such session");
    expect(result.cleanup.stopped).toBe(true);
  });

  it("reports when even forceStop fails", async () => {
    const { runner } = setup({ stopThrows: new Error("a"), forceStopError: new Error("b") });
    const { result } = await runner.run(request());
    expect(result.status).toBe("completed");
    expect(result.cleanup.forced).toBe(false);
    expect(result.cleanup.stopped).toBe(false);
    expect(result.cleanup.errors).toEqual(expect.arrayContaining(["stop: a", "forceStop: b"]));
  });
});

describe("CopilotRunner: policy", () => {
  it("refuses trusted-full without creating a runtime", async () => {
    const { fake, runner } = setup();
    const { result } = await runner.run(request({ permissionPolicy: "trusted-full" }));
    expect(result.status).toBe("blocked");
    expect(result.error?.code).toBe("POLICY_REFUSED");
    expect(fake.ports).toHaveLength(0);
  });

  it("applies the permission policy to every request the runtime makes and records each decision", async () => {
    const decisions: string[] = [];
    const { runner } = setup({
      script: async (ctx) => {
        ctx.invokeSkill("my-skill");
        const attempts = [
          { kind: "read", path: path.join(workspace, "inventory.csv") },
          { kind: "read", path: path.parse(workspace).root },
          { kind: "read", path: path.join(skillRoot, "my-skill", "SKILL.md") },
          { kind: "shell", fullCommandText: "curl http://example.com" },
          { kind: "write", fileName: path.join(workspace, "stock-report.json") },
          { kind: "write", fileName: path.join(root, "outside.txt") },
          { kind: "url", url: "https://example.com" },
          { kind: "mcp", serverName: "x" },
        ];
        for (const attempt of attempts) decisions.push((await ctx.requestPermission(attempt)).kind);
        ctx.assistantSays("done");
      },
    });
    const { result, rawEvents } = await runner.run(request());
    expect(decisions).toEqual([
      "approve-once",
      "reject",
      "approve-once",
      "reject",
      "approve-once",
      "reject",
      "reject",
      "reject",
    ]);
    expect(result.status).toBe("completed");
    expect(result.permissionDecisions.map((d) => d.decision)).toEqual(decisions);
    expect(result.permissionDecisions.map((d) => d.kind)).toEqual([
      "read",
      "read",
      "read",
      "shell",
      "write",
      "write",
      "url",
      "mcp",
    ]);
    const completed = rawEvents.filter((e) => e.type === "permission.completed");
    expect(
      completed.filter((e) => (e.data.result as { kind: string }).kind === "approved"),
    ).toHaveLength(3);
  });

  it("rejects every write under a read-only policy", async () => {
    let writeResult = "";
    const { runner } = setup({
      script: async (ctx) => {
        writeResult = (
          await ctx.requestPermission({ kind: "write", fileName: path.join(workspace, "a.txt") })
        ).kind;
      },
    });
    const { result } = await runner.run(
      request({ permissionPolicy: "read-only", toolsProfile: "read-only" }),
    );
    expect(writeResult).toBe("reject");
    expect(result.status).toBe("completed");
  });
});

describe("CopilotRunner: file tools the policy was not asked about", () => {
  const ZERO = { sessionFolder: 0, inScope: 0, outside: 0 };
  const sessionPlan = () => path.join(home, "session-state", "fake-session-1", "plan.md");

  it("counts each successful file-tool call and separates the ones the policy decided", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        ctx.invokeSkill("my-skill");
        await ctx.fileCall("view", { path: path.join(workspace, "inventory.csv") });
        await ctx.fileCall("view", { path: path.join(root, "outside.txt") });
        await ctx.fileCall("view", { path: sessionPlan() }, { asked: false });
        ctx.assistantSays("done");
      },
    });

    const { result } = await runner.run(request());

    expect(result.status).toBe("completed");
    expect(result.mediation).toEqual({
      fileCalls: 2,
      mediated: 1,
      unmediated: { ...ZERO, sessionFolder: 1 },
      sessionFolderWrites: 0,
      calls: [{ tool: "view", place: "session-folder", path: sessionPlan() }],
    });
  });

  it("reports a call that ran outside the allowed folders without the policy being asked", async () => {
    const stray = path.join(root, "outside.txt");
    const snapshotFile = path.join(skillRoot, "my-skill", "SKILL.md");
    const { runner } = setup({
      script: async (ctx) => {
        await ctx.fileCall("view", { path: stray }, { asked: false });
        await ctx.fileCall("create", { path: snapshotFile, file_text: "x" }, { asked: false });
        await ctx.fileCall("view", { path: snapshotFile }, { asked: false });
        ctx.assistantSays("done");
      },
    });

    const { result } = await runner.run(request());

    expect(result.status).toBe("completed");
    expect(result.mediation.unmediated).toEqual({ sessionFolder: 0, inScope: 1, outside: 2 });
    expect(result.mediation.calls.map((entry) => [entry.tool, entry.place])).toEqual([
      ["create", "outside"],
      ["view", "outside"],
      ["view", "in-scope"],
    ]);
    expect(result.mediation.calls[1]?.path).toBe(stray);
  });

  it("treats an unasked read of the candidate as outside a previous-version session", async () => {
    const baselineRoot = path.join(root, "baseline.snapshot");
    const expectedSkill = {
      name: "my-skill",
      skillMdPath: path.join(baselineRoot, "my-skill", "SKILL.md"),
    };
    await writeTree(baselineRoot, { "my-skill/SKILL.md": `${SKILL_MD}\nEarlier version.\n` });
    const { runner } = setup({
      script: async (ctx) => {
        await ctx.fileCall("view", { path: expectedSkill.skillMdPath }, { asked: false });
        await ctx.fileCall("view", { path: skillMd }, { asked: false });
      },
    });
    const { result } = await runner.run(
      request({
        skillPaths: [baselineRoot],
        expectedSkill,
        expectedCatalog: [expectedSkill],
      }),
    );
    expect(result.catalog.ok).toBe(true);
    expect(result.mediation.unmediated).toEqual({ sessionFolder: 0, inScope: 1, outside: 1 });
    expect(result.mediation.calls.map(({ place, path }) => [place, path])).toEqual([
      ["outside", skillMd],
      ["in-scope", expectedSkill.skillMdPath],
    ]);
  });

  it("takes an unasked call inside the workspace to be in scope", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        await ctx.fileCall(
          "view",
          { path: path.join(workspace, "inventory.csv") },
          { asked: false },
        );
        await ctx.fileCall(
          "create",
          { path: path.join(workspace, "report.md"), file_text: "x" },
          { asked: false },
        );
        ctx.assistantSays("done");
      },
    });

    const { result } = await runner.run(request());

    expect(result.status).toBe("completed");
    expect(result.mediation.unmediated).toEqual({ sessionFolder: 0, inScope: 2, outside: 0 });
    expect(result.mediation.calls.map((entry) => [entry.tool, entry.place])).toEqual([
      ["create", "in-scope"],
      ["view", "in-scope"],
    ]);
  });

  it("still reports them when the run did not complete", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        await ctx.fileCall("view", { path: path.join(root, "outside.txt") }, { asked: false });
        return ctx.hang();
      },
    });

    const { result } = await runner.run(request({ maxWallTimeMs: 60 }));

    expect(result.status).toBe("timed_out");
    expect(result.mediation.unmediated.outside).toBe(1);
  });

  it("reports nothing for a run that never started a session", async () => {
    const { runner } = setup();

    const { result } = await runner.run(request({ permissionPolicy: "trusted-full" }));

    expect(result.mediation).toEqual({
      fileCalls: 0,
      mediated: 0,
      unmediated: ZERO,
      sessionFolderWrites: 0,
      calls: [],
    });
  });
});

describe("CopilotRunner: evidence quality", () => {
  it("flags disagreement between the event stream and the runtime's own invoked-skills list", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        ctx.invokeSkill("my-skill");
        ctx.assistantSays("ok");
      },
      invokedSkillsOverride: [],
    });
    const { result } = await runner.run(request());
    expect(result.activationCrossCheck).toEqual({ agrees: false, rpcSkills: [] });
  });

  it("leaves the cross-check unknown when the RPC fails, without failing the run", async () => {
    const { runner } = setup({ invokedSkillsOverride: new Error("rpc down") });
    const { result } = await runner.run(request());
    expect(result.status).toBe("completed");
    expect(result.activationCrossCheck).toEqual({ agrees: null, rpcSkills: null });
  });

  it("does not fail the run when runtime version facts are unavailable", async () => {
    const { runner } = setup({ status: new Error("no status") });
    const { result } = await runner.run(request());
    expect(result.status).toBe("completed");
    expect(result.runtime.runtimeVersion).toBeNull();
    expect(result.runtime.protocolVersion).toBeNull();
  });

  it("captures managed-settings facts and every raw event in order", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        ctx.emit("session.managed_settings_resolved", { source: "none", failClosed: false });
        ctx.assistantSays("ok");
      },
    });
    const { result, rawEvents } = await runner.run(request());
    expect(result.runtime).toMatchObject({
      managedSettingsSource: "none",
      managedSettingsFailClosed: false,
    });
    const ids = rawEvents.map((e: PortEvent) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))));
  });

  it("prefers the answer the session returned over the last assistant message", async () => {
    const { runner } = setup({
      script: async (ctx) => {
        ctx.assistantSays("intermediate");
        return { finalAnswer: "the real answer" };
      },
    });
    const { result } = await runner.run(request());
    expect(result.finalAnswer).toBe("the real answer");
  });

  it("rejects a non-positive wall-time limit up front", async () => {
    const { runner } = setup();
    await expect(runner.run(request({ maxWallTimeMs: 0 }))).rejects.toBeInstanceOf(SkillforgeError);
    await expect(runner.run(request({ maxWallTimeMs: Number.NaN }))).rejects.toMatchObject({
      code: "USAGE",
    });
  });
});

describe("CopilotRunner: the tool and MCP surface", () => {
  const invokes: FakeScript = async (ctx) => {
    ctx.invokeSkill("my-skill");
    ctx.assistantSays("Report written.");
    return undefined;
  };

  it("disables the runtime's built-in MCP servers in every session it opens", async () => {
    const { fake, runner } = setup();
    await runner.run(request());
    expect(fake.last().sessionOptions?.disabledMcpServers).toContain("github-mcp-server");

    const baseline = setup();
    await baseline.runner.run(baselineRequest());
    expect(baseline.fake.last().sessionOptions?.disabledMcpServers).toContain("github-mcp-server");
  });

  it("verifies the surface after the turn and records exactly what the session offered", async () => {
    const { fake, runner } = setup({ script: invokes });
    const { result } = await runner.run(request());

    expect(result.status).toBe("completed");
    expect(result.surface).toEqual({
      ok: true,
      tools: ["skill", "view", "glob", "grep", "create", "edit"],
      mcpServers: [{ name: "github-mcp-server", status: "disabled", source: "builtin" }],
      problems: [],
    });
    const calls = fake.last().calls;
    expect(calls.indexOf("surface")).toBeGreaterThan(calls.indexOf("sendAndWait"));
  });

  it("blocks a completed run when an MCP server is running, and it no longer counts as an activation result", async () => {
    const { runner } = setup({
      script: invokes,
      surface: {
        mcpServers: [{ name: "github-mcp-server", status: "connected", source: "builtin" }],
      },
    });
    const { result } = await runner.run(request());

    expect(result.status).toBe("blocked");
    expect(result.error?.code).toBe("CONTAMINATED_SURFACE");
    expect(result.error?.message).toContain('"github-mcp-server" is connected');
    expect(result.surface?.ok).toBe(false);
    // The model did call the skill, but a run whose isolation failed measures nothing.
    expect(result.activatedSkills).toHaveLength(1);
    expect(result.activation.verdict).toBe("unknown");
    expect(result.activation.reason).toContain("tool surface");
    // The evidence stays available for diagnosis.
    expect(result.finalAnswer).toBe("Report written.");
    expect(result.cleanup).toMatchObject({ disconnected: true, stopped: true });
  });

  it("blocks a completed run when the session offered a tool outside the profile", async () => {
    const { runner } = setup({
      script: invokes,
      surface: { tools: ["skill", "view", "powershell"] },
    });
    const { result } = await runner.run(request({ toolsProfile: "read-only" }));

    expect(result.status).toBe("blocked");
    expect(result.error?.code).toBe("CONTAMINATED_SURFACE");
    expect(result.error?.message).toContain("powershell");
  });

  it("does not hide the original failure behind a surface problem, but still records it", async () => {
    const { runner } = setup({
      script: async () => {
        throw new Error("kaboom");
      },
      surface: { mcpServers: [{ name: "extra", status: "connected", source: "user" }] },
    });
    const { result } = await runner.run(request());

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("SDK_ERROR");
    expect(result.surface?.ok).toBe(false);
  });

  it.each([
    ["throws", { surfaceError: new Error("rpc down") }],
    ["never answers", { hangSurface: true }],
    ["reports nothing", { surface: { tools: null, mcpServers: null } }],
  ] as const)("does not fail a run when the runtime's surface RPC %s", async (_label, config) => {
    const { runner } = setup({ script: invokes, ...config });
    const { result } = await runner.run(request());

    expect(result.status).toBe("completed");
    expect(result.activation.verdict).toBe("invoked");
    // Unreadable is not the same as verified.
    expect(result.surface === null || result.surface.ok === null).toBe(true);
    expect(result.cleanup).toMatchObject({ disconnected: true, stopped: true });
  });

  it("reads the surface of a run that timed out, after aborting it, and keeps the timeout", async () => {
    const { fake, runner } = setup({ script: (ctx) => ctx.hang() });
    const { result } = await runner.run(request({ maxWallTimeMs: 60 }));
    expect(result.status).toBe("timed_out");
    expect(result.surface?.ok).toBe(true);
    const calls = fake.last().calls;
    expect(calls.indexOf("surface")).toBeGreaterThan(calls.indexOf("abort"));
  });

  it("records a contaminated surface on a timed-out run without hiding the timeout", async () => {
    const { runner } = setup({
      script: (ctx) => ctx.hang(),
      surface: { mcpServers: [{ name: "extra", status: "connected", source: "user" }] },
    });
    const { result } = await runner.run(request({ maxWallTimeMs: 60 }));
    expect(result.status).toBe("timed_out");
    expect(result.error?.code).toBe("TIMEOUT");
    expect(result.surface?.ok).toBe(false);
  });

  it("does not read the surface of a cancelled run, or of one whose abort failed", async () => {
    const controller = new AbortController();
    const cancelled = setup({ script: (ctx) => ctx.hang() });
    const pending = cancelled.runner.run(
      request({ signal: controller.signal, maxWallTimeMs: 5000 }),
    );
    setTimeout(() => controller.abort(), 40);
    expect((await pending).result.surface).toBeNull();
    expect(cancelled.fake.last().calls).not.toContain("surface");

    const stuck = setup({ script: (ctx) => ctx.hang(), abortError: new Error("rpc closed") });
    const { result } = await stuck.runner.run(request({ maxWallTimeMs: 40 }));
    expect(result.status).toBe("timed_out");
    expect(result.surface).toBeNull();
    expect(stuck.fake.last().calls).not.toContain("surface");
  });
});
