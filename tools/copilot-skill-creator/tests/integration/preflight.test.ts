import { mkdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CopilotRunner, type CopilotRunnerOptions } from "../../src/runtime/copilot/runner.ts";
import type { PreflightRequest } from "../../src/runtime/copilot/types.ts";
import { TOOL_PROFILES } from "../../src/runtime/isolation/permissions.ts";
import { builtinSkillEntry, createFakePortFactory, type FakeConfig } from "../support/fake-port.ts";
import { TempDirs } from "../support/tmp.ts";

const temps = new TempDirs();
let request: PreflightRequest;

beforeEach(async () => {
  const root = await temps.make("pre");
  const workspaceDir = path.join(root, "ws");
  const runtimeHomeDir = path.join(root, "home");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(runtimeHomeDir, { recursive: true });
  request = { runtimeHomeDir, workspaceDir, model: "test-model" };
});

afterEach(async () => {
  await temps.cleanup();
});

function setup(config: FakeConfig = {}, options: Partial<CopilotRunnerOptions> = {}) {
  const fake = createFakePortFactory(config);
  const runner = new CopilotRunner({
    portFactory: fake.factory,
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

describe("CopilotRunner.preflight: a healthy runtime", () => {
  it("probes start, status, sign-in, models, an isolated catalog and its surface without sending a prompt", async () => {
    const { fake, runner } = setup({ managedSettings: { source: "none", failClosed: false } });
    const report = await runner.preflight(request);

    expect(fake.last().calls).toEqual([
      "start",
      "status",
      "authStatus",
      "listModels",
      "createSession",
      "catalog",
      "surface",
      "disconnect",
      "deleteSession",
      "stop",
    ]);
    expect(fake.last().prompts).toEqual([]);
    expect(report.runtime).toEqual({
      state: "ok",
      value: { version: "1.0.112", protocolVersion: 3 },
    });
    expect(report.auth).toEqual({
      state: "ok",
      value: { isAuthenticated: true, authType: "gh-cli" },
    });
    expect(report.models.state).toBe("ok");
    expect(report.catalog).toEqual({ state: "ok", value: [] });
    expect(report.surface).toEqual({
      state: "ok",
      value: {
        ok: true,
        tools: ["view", "glob", "grep"],
        mcpServers: [{ name: "github-mcp-server", status: "disabled", source: "builtin" }],
        problems: [],
      },
    });
    expect(report.managedSettings).toEqual({ source: "none", failClosed: false });
    expect(report.cleanup).toEqual({
      disconnected: true,
      sessionDeleted: true,
      stopped: true,
      forced: false,
      errors: [],
    });
  });

  it("offers the probe session no skills, only read tools and a policy that rejects writes and shells", async () => {
    const { fake, runner } = setup();
    await runner.preflight(request);

    const options = fake.last().sessionOptions;
    if (!options) throw new Error("No session was created.");
    expect(options.model).toBe("test-model");
    expect(options.skillDirectories).toEqual([]);
    expect(options.availableTools).toEqual(TOOL_PROFILES["read-only"]);
    expect(options.disabledMcpServers).toContain("github-mcp-server");
    const write = await options.onPermissionRequest({
      kind: "write",
      fileName: path.join(request.workspaceDir, "x.txt"),
    });
    const shell = await options.onPermissionRequest({ kind: "shell", fullCommandText: "dir" });
    expect(write.kind).toBe("reject");
    expect(shell.kind).toBe("reject");
  });

  it("reports the managed settings the runtime resolved, and null when it said nothing", async () => {
    const managed = await setup({
      managedSettings: { source: "enterprise", failClosed: true },
    }).runner.preflight(request);
    expect(managed.managedSettings).toEqual({ source: "enterprise", failClosed: true });

    const silent = await setup().runner.preflight(request);
    expect(silent.managedSettings).toEqual({ source: null, failClosed: null });
  });

  it("does not fail when only the runtime version is unavailable", async () => {
    const { runner } = setup({ status: new Error("status is not implemented") });
    const report = await runner.preflight(request);
    expect(report.runtime).toEqual({
      state: "ok",
      value: { version: null, protocolVersion: null },
    });
    expect(report.auth.state).toBe("ok");
  });
});

describe("CopilotRunner.preflight: what it surfaces", () => {
  it("returns skills that leak into an isolated session instead of hiding them", async () => {
    const { runner } = setup({ catalogExtra: [builtinSkillEntry("pr-stack")] });
    const report = await runner.preflight(request);
    expect(report.catalog.state).toBe("ok");
    if (report.catalog.state === "ok") {
      expect(report.catalog.value.map((s) => s.name)).toEqual(["pr-stack"]);
    }
  });

  it("returns an MCP server the runtime started on its own, instead of hiding it", async () => {
    const { runner } = setup({
      surface: {
        mcpServers: [{ name: "github-mcp-server", status: "connected", source: "builtin" }],
      },
    });
    const report = await runner.preflight(request);

    expect(report.surface.state).toBe("ok");
    if (report.surface.state === "ok") {
      expect(report.surface.value.ok).toBe(false);
      expect(report.surface.value.problems.join(" ")).toContain('"github-mcp-server" is connected');
    }
  });

  it("keeps the rest of the report when the surface read throws", async () => {
    const { fake, runner } = setup({ surfaceError: new Error("tools rpc down") });
    const report = await runner.preflight(request);

    expect(report.surface).toMatchObject({
      state: "failed",
      failure: { code: "SDK_ERROR", message: "tools rpc down" },
    });
    expect(report.catalog.state).toBe("ok");
    expect(fake.last().calls).toContain("disconnect");
    expect(report.cleanup).toMatchObject({ disconnected: true, stopped: true, forced: false });
  });

  it("gives up on a surface read that never answers instead of hanging the doctor, and forces the runtime down", async () => {
    const { fake, runner } = setup({ hangSurface: true });
    const report = await runner.preflight(request);

    expect(report.surface).toMatchObject({ state: "failed", failure: { code: "TIMEOUT" } });
    expect(report.catalog.state).toBe("ok");
    expect(fake.last().calls).toContain("forceStop");
    expect(report.cleanup).toMatchObject({ stopped: true, forced: true });
  });

  it("stops after authentication when nobody is signed in, and creates no session", async () => {
    const { fake, runner } = setup({ auth: { isAuthenticated: false, authType: null } });
    const report = await runner.preflight(request);

    expect(report.auth).toEqual({ state: "ok", value: { isAuthenticated: false, authType: null } });
    expect(report.models).toEqual({ state: "skipped", reason: "Not authenticated." });
    expect(report.catalog).toEqual({ state: "skipped", reason: "Not authenticated." });
    expect(report.surface).toEqual({ state: "skipped", reason: "Not authenticated." });
    expect(fake.last().calls).not.toContain("listModels");
    expect(fake.last().calls).not.toContain("createSession");
    expect(fake.last().calls).toContain("stop");
  });

  it("classifies a failed authentication call but still probes the independent steps", async () => {
    const { fake, runner } = setup({ auth: new Error("Request failed with 401 Bad credentials") });
    const report = await runner.preflight(request);

    expect(report.auth).toMatchObject({ state: "failed", failure: { code: "AUTH_MISSING" } });
    expect(report.models.state).toBe("ok");
    expect(fake.last().calls).toContain("createSession");
  });

  it("keeps the catalog probe when only the model list fails", async () => {
    const { runner } = setup({ models: new Error("model list exploded") });
    const report = await runner.preflight(request);

    expect(report.models).toMatchObject({
      state: "failed",
      failure: { code: "SDK_ERROR", message: "model list exploded" },
    });
    expect(report.catalog.state).toBe("ok");
  });

  it("reports a failed session creation and never claims the catalog was read", async () => {
    const { fake, runner } = setup({ createSessionError: new Error("session.create failed") });
    const report = await runner.preflight(request);

    expect(report.catalog).toMatchObject({ state: "failed", failure: { code: "SDK_ERROR" } });
    expect(report.surface).toEqual({ state: "skipped", reason: "No isolated session was opened." });
    expect(fake.last().calls).not.toContain("catalog");
    expect(fake.last().calls).not.toContain("surface");
    expect(fake.last().calls).not.toContain("disconnect");
    expect(report.cleanup.stopped).toBe(true);
  });
});

describe("CopilotRunner.preflight: a runtime that misbehaves", () => {
  it("skips every later probe when the runtime will not start, and still shuts it down", async () => {
    const { fake, runner } = setup({ startError: new Error("spawn EPERM") });
    const report = await runner.preflight(request);

    expect(report.runtime).toMatchObject({ state: "failed", failure: { message: "spawn EPERM" } });
    expect(report.auth.state).toBe("skipped");
    expect(report.models.state).toBe("skipped");
    expect(report.catalog.state).toBe("skipped");
    expect(report.surface.state).toBe("skipped");
    expect(fake.last().calls).toEqual(["start", "stop"]);
    expect(report.cleanup.stopped).toBe(true);
  });

  it("says there was nothing to stop when the runtime could not even be created", async () => {
    const runner = new CopilotRunner({
      portFactory: () => {
        throw new Error("the runtime could not be created");
      },
      sdkVersion: "1.0.34",
      env: { PATH: "C:\\Windows" },
    });
    const report = await runner.preflight(request);

    expect(report.runtime).toMatchObject({ state: "failed" });
    expect(report.cleanup).toEqual({
      disconnected: false,
      sessionDeleted: false,
      stopped: null,
      forced: false,
      errors: [],
    });
  });

  it("gives up on a start that hangs, reports a timeout and force-stops the runtime", async () => {
    const { fake, runner } = setup({ hangStart: true });
    const report = await runner.preflight({ ...request, startupTimeoutMs: 40 });

    expect(report.runtime).toMatchObject({ state: "failed", failure: { code: "TIMEOUT" } });
    expect(fake.last().calls).toEqual(["start", "stop", "forceStop"]);
    expect(report.cleanup.forced).toBe(true);
  });

  it("bounds a disconnect that never returns and records it", async () => {
    const { fake, runner } = setup({ hangDisconnect: true });
    const report = await runner.preflight(request);

    expect(report.catalog.state).toBe("ok");
    expect(report.cleanup.disconnected).toBe(false);
    expect(report.cleanup.forced).toBe(true);
    expect(report.cleanup.errors.join(" ")).toMatch(/disconnect/);
    expect(fake.last().calls).toContain("forceStop");
  });

  it("hands the token to the runtime through the factory, never through the environment", async () => {
    const token = `gho_${"x".repeat(36)}`;
    const { fake, runner } = setup({}, { gitHubToken: token });
    await runner.preflight(request);

    const options = fake.last().factoryOptions;
    expect(options.gitHubToken).toBe(token);
    expect(JSON.stringify(options.env)).not.toContain(token);
  });
});
