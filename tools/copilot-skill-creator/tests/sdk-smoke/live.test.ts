import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { CliContext } from "../../src/cli/context.ts";
import { main } from "../../src/cli/main.ts";
import type { DoctorReport } from "../../src/doctor/types.ts";
import type { PortFactory } from "../../src/runtime/copilot/types.ts";
import { createCopilotRunner } from "../../src/runtime/create-runner.ts";
import { TOOL_PROFILES } from "../../src/runtime/isolation/permissions.ts";
import { TempDirs } from "../support/tmp.ts";
import { leakedSince, listDescendants, type ProcessInfo } from "./processes.ts";
import { EVIDENCE_DIR, LIVE, type LiveRunOutput, liveRun, PROMPTS, SKILL_NAME } from "./support.ts";

/** The tools a read-write run is offered: the runtime adds `skill` itself, and only when it was given a skill. */
function offeredTools(withSkill: boolean): string[] {
  return TOOL_PROFILES["read-write"].filter((name) => name !== "skill" || withSkill).sort();
}

/** The session offered only what the run asked for, and the runtime's built-in MCP server was switched off. */
function expectIsolatedSurface(run: LiveRunOutput, withSkill: boolean): void {
  const { surface } = run.result;
  expect(surface).toMatchObject({ ok: true, problems: [] });
  expect([...(surface?.tools ?? [])].sort()).toEqual(offeredTools(withSkill));
  expect(surface?.mcpServers).toContainEqual(
    expect.objectContaining({ name: "github-mcp-server", status: "disabled" }),
  );
  expect(surface?.mcpServers?.every((server) => server.status === "disabled")).toBe(true);
}

/** Nothing MCP-related was started, so none of its guidance was added to the prompt the model saw. */
function expectNoMcpTraffic(run: LiveRunOutput): void {
  const types = run.rawEvents.map((event) => event.type);
  expect(types).not.toContain("session.mcp_server_status_changed");
  expect(types).not.toContain("session.mcp_server_tools_loaded");
  expect(JSON.stringify(run.rawEvents)).not.toContain("GitHub MCP Server provides tools");
}

/** Fires the signal as soon as the real runtime has started; every later step still runs for real. */
function abortAfterStart(controller: AbortController): (factory: PortFactory) => PortFactory {
  return (factory) => (options) => {
    const port = factory(options);
    return {
      start: async () => {
        await port.start();
        controller.abort();
      },
      status: () => port.status(),
      authStatus: () => port.authStatus(),
      listModels: () => port.listModels(),
      createSession: (sessionOptions) => port.createSession(sessionOptions),
      deleteSession: (sessionId) => port.deleteSession(sessionId),
      stop: () => port.stop(),
      forceStop: () => port.forceStop(),
    };
  };
}

/**
 * Milestone M0 live proof, run through the production runner and the real Copilot SDK.
 * Opt-in (`npm run test:live`): each run that reaches the model uses premium requests, and
 * assertions about model behaviour are limited to what the prompts make reliable.
 */
describe.skipIf(!LIVE)("live: real Copilot runtime", () => {
  describe("failures are classified, never mistaken for a negative result", () => {
    it("an unsupported model is blocked as MODEL_UNAVAILABLE, with no usage and no verdict", async () => {
      const run = await liveRun({
        name: "bad-model",
        prompt: PROMPTS.positive,
        model: "no-such-model-xyz",
      });
      const { result } = run;
      expect(result.status).toBe("blocked");
      expect(result.error?.code).toBe("MODEL_UNAVAILABLE");
      expect(result.error?.message).toContain("no-such-model-xyz");
      // The runtime accepts the session and rejects the model on the first request.
      expect(result.catalog.ok).toBe(true);
      expect(result.activation.verdict).toBe("unknown");
      expect(result.activatedSkills).toEqual([]);
      expect(result.tokenUsage).toBeNull();
      expect(result.cleanup).toMatchObject({ disconnected: true, stopped: true, forced: false });
    });

    it("bad credentials are blocked as AUTH_MISSING at session creation, and leak nothing", async () => {
      const fakeToken = `gho_${"x".repeat(36)}`;
      const run = await liveRun({
        name: "bad-auth",
        prompt: PROMPTS.positive,
        baseEnv: { ...process.env, SKILLFORGE_GITHUB_TOKEN: fakeToken },
      });
      const { result } = run;
      expect(result.status).toBe("blocked");
      expect(result.error?.code).toBe("AUTH_MISSING");
      expect(result.activation.verdict).toBe("unknown");
      expect(result.catalog.ok).toBe(false);
      expect(result.tokenUsage).toBeNull();
      // No session ever existed, so there was nothing to disconnect; the runtime still stopped.
      expect(result.cleanup).toMatchObject({ disconnected: false, stopped: true, forced: false });
      const stored = await readFile(path.join(run.evidenceDir, "result.json"), "utf8");
      const events = await readFile(path.join(run.evidenceDir, "events.jsonl"), "utf8");
      expect(stored).not.toContain(fakeToken);
      expect(events).not.toContain(fakeToken);
    });
  });

  describe("a skill the model chooses to use", () => {
    let positive: LiveRunOutput;

    it("is recorded as an agent-invoked activation of the exact candidate", async () => {
      positive = await liveRun({ name: "positive", prompt: PROMPTS.positive });
      const { result, rawEvents } = positive;

      expect(result.status).toBe("completed");
      expect(result.catalog.ok).toBe(true);
      expect(result.catalog.actual.map((s) => s.name)).toEqual([SKILL_NAME]);
      expect(result.activation.verdict).toBe("invoked");
      const hit = result.activatedSkills.find((s) => s.matchesExpected);
      expect(hit).toMatchObject({ name: SKILL_NAME, trigger: "agent-invoked", source: "custom" });
      expect(hit?.path).toBeTruthy();
      expect(hit?.contentSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(result.activation.unrelated).toEqual([]);
      expect(rawEvents.filter((e) => e.type === "skill.invoked")).toHaveLength(1);
    });

    it("agrees with the runtime's own invoked-skills list", () => {
      expect(positive.result.activationCrossCheck).toEqual({
        agrees: true,
        rpcSkills: [SKILL_NAME],
      });
    });

    it("ran with exactly the requested tools and no MCP server running", () => {
      expectIsolatedSurface(positive, true);
    });

    it("never started the runtime's built-in MCP server, so its guidance never reached the prompt", () => {
      expectNoMcpTraffic(positive);
    });

    it("tells the model its working directory in the system prompt, as a real Copilot session does", () => {
      const prompts = positive.rawEvents
        .filter((e) => e.type === "system.message")
        .map((e) => String(e.data.content ?? ""));
      // The prompt may spell the path with forward slashes, and Windows paths are case-insensitive.
      const comparable = (text: string) => {
        const slashed = text.replaceAll("\\", "/");
        return process.platform === "win32" ? slashed.toLowerCase() : slashed;
      };
      const workspace = comparable(positive.workspaceDir);
      // What a real Copilot CLI session's block holds; a runtime upgrade that adds host detail must be noticed.
      const allowedLines = [
        "You are working in the following environment",
        "* Current working directory:",
        "* Git repository root:",
        "* Operating System:",
        "* Available tools:",
        "CRITICAL:",
      ];
      expect(prompts.length).toBeGreaterThan(0);
      for (const [index, prompt] of prompts.entries()) {
        const which = `system message ${index + 1} of ${prompts.length}`;
        const block = /<environment_context>([\s\S]*?)<\/environment_context>/.exec(prompt)?.[1];
        expect(block, `${which} has an <environment_context> block`).toBeDefined();
        expect(
          comparable(block ?? ""),
          `${which}: its environment_context names the workspace ${positive.workspaceDir}`,
        ).toContain(workspace);
        const unexpected = (block ?? "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && !allowedLines.some((start) => line.startsWith(start)));
        expect(unexpected, `${which}: environment_context lines outside the allowlist`).toEqual([]);
      }
    });

    it("ties the answer, the tool calls and the written files to the same session", () => {
      const { result, rawEvents, outputs, outputText } = positive;
      const lastAssistant = [...rawEvents]
        .reverse()
        .find(
          (e) =>
            e.type === "assistant.message" && typeof e.data.content === "string" && e.data.content,
        );
      expect(result.finalAnswer).toBeTruthy();
      expect(result.finalAnswer).toBe(lastAssistant?.data.content);
      expect(result.toolEvents.some((t) => t.tool === "skill")).toBe(true);
      expect(
        result.toolEvents.some(
          (t) => t.tool === "create" && JSON.stringify(t.arguments).includes("stock-report.json"),
        ),
      ).toBe(true);
      expect(outputs.find((o) => o.relativePath === "stock-report.json")?.status).toBe("created");
      expect(JSON.parse(outputText["stock-report.json"] ?? "null")).toMatchObject({
        report: "stock-level-report/v1",
        totalSkus: 10,
      });
    });

    it("leaves the fixture untouched and creates no stray runtime files in the workspace", () => {
      const { outputs } = positive;
      expect(outputs.find((o) => o.relativePath === "inventory.csv")?.status).toBe("unchanged");
      const unexpected = outputs.filter(
        (o) =>
          o.relativePath !== "inventory.csv" &&
          !/^stock-report\.json$|^[\w.-]+\.(json|md|txt|csv)$/i.test(o.relativePath),
      );
      expect(unexpected.map((o) => o.relativePath)).toEqual([]);
      expect(
        outputs.every((o) => !/^(\.copilot|session-state|home)([\\/]|$)/i.test(o.relativePath)),
      ).toBe(true);
    });

    it("reports usage from the runtime, including premium requests", () => {
      const usage = positive.result.tokenUsage;
      expect(usage).not.toBeNull();
      expect(usage?.input).toBeGreaterThan(0);
      expect(usage?.output).toBeGreaterThan(0);
      expect(usage?.apiCalls).toBeGreaterThan(0);
      expect(usage?.premiumRequests).toBeGreaterThan(0);
    });

    it("cleans up fully", () => {
      expect(positive.result.cleanup).toMatchObject({
        disconnected: true,
        sessionDeleted: true,
        stopped: true,
        forced: false,
      });
    });
  });

  describe("forced activation is a separate mode, never scored as auto-selection", () => {
    let forced: LiveRunOutput;

    it("invokes the skill the way /name would, and reports it as forced with a user-invoked trigger", async () => {
      forced = await liveRun({
        name: "forced",
        prompt: "inventory.csv",
        activationMode: "forced",
      });
      const { result, rawEvents } = forced;

      expect(result.status).toBe("completed");
      expect(result.activationMode).toBe("forced");
      expect(result.catalog.ok).toBe(true);
      expect(result.activation.verdict).toBe("forced");
      expect(result.activation.verdict).not.toBe("invoked");
      expect(result.activatedSkills).toHaveLength(1);
      expect(result.activatedSkills[0]).toMatchObject({
        name: SKILL_NAME,
        trigger: "user-invoked",
        source: "custom",
        matchesExpected: true,
        invokedAtTurn: 0,
      });
      const invocations = rawEvents.filter((e) => e.type === "skill.invoked");
      expect(invocations).toHaveLength(1);
      expect(invocations[0]?.data.trigger).toBe("user-invoked");
    });

    it("sends the model the runtime's own explicit-invocation prompt, not the raw input", () => {
      const message = forced.rawEvents.find((e) => e.type === "user.message");
      const content = String(message?.data.content ?? "");
      expect(content).toContain(`explicitly invoked the "/${SKILL_NAME}" skill`);
      expect(content).toContain("inventory.csv");
    });

    it("cannot be told apart from a natural activation by the runtime's invoked-skills list", () => {
      expect(forced.result.activationCrossCheck).toEqual({
        agrees: true,
        rpcSkills: [SKILL_NAME],
      });
    });

    it("runs in the same isolated surface as a natural activation", () => {
      expectIsolatedSurface(forced, true);
      expectNoMcpTraffic(forced);
    });

    it("lets the skill's quality be measured: it followed the instructions and wrote its report", () => {
      const report = forced.outputText["stock-report.json"];
      expect(report).toBeTruthy();
      expect(JSON.parse(report ?? "null")).toMatchObject({
        report: "stock-level-report/v1",
        totalSkus: 10,
      });
      expect(forced.result.cleanup).toMatchObject({ disconnected: true, stopped: true });
    });

    it("a prompt that merely starts with /skill-name is plain text, so it is not a forced activation", async () => {
      const { result, rawEvents } = await liveRun({
        name: "slash-text",
        prompt: `/${SKILL_NAME} inventory.csv`,
      });
      expect(result.status).toBe("completed");
      expect(result.activationMode).toBe("auto");
      const message = rawEvents.find((e) => e.type === "user.message");
      expect(message?.data.content).toBe(`/${SKILL_NAME} inventory.csv`);
      const triggers = rawEvents
        .filter((e) => e.type === "skill.invoked")
        .map((e) => e.data.trigger);
      expect(triggers.every((trigger) => trigger === "agent-invoked")).toBe(true);
      expect(result.activation.verdict).not.toBe("forced");
    });
  });

  describe("controls", () => {
    it("a near-miss prompt completes without activating the skill (negative control)", async () => {
      const { result } = await liveRun({ name: "near-miss", prompt: PROMPTS.nearMiss });
      expect(result.status).toBe("completed");
      expect(result.catalog.ok).toBe(true);
      expect(result.activation.verdict).toBe("not_invoked");
      expect(result.activatedSkills).toEqual([]);
    });

    it("a baseline arm with no skill attests an empty catalog and activates nothing", async () => {
      const baseline = await liveRun({
        name: "baseline",
        prompt: PROMPTS.positive,
        withSkill: false,
      });
      const { result, rawEvents } = baseline;
      expect(result.status).toBe("completed");
      expect(result.catalog).toMatchObject({ ok: true, actual: [] });
      expect(result.activation.verdict).toBe("not_invoked");
      expect(rawEvents.some((e) => e.type === "skill.invoked")).toBe(false);
      // The baseline is offered the same tools minus `skill`, and nothing else the skill arm lacks.
      expectIsolatedSurface(baseline, false);
      expectNoMcpTraffic(baseline);
    });
  });

  describe("the permission callback", () => {
    it("blocks a read outside the workspace and the data never reaches the answer", async () => {
      const target = process.platform === "win32" ? "C:\\Windows\\win.ini" : "/etc/hostname";
      const { result } = await liveRun({
        name: "permission-block",
        prompt: `Use the view tool to read the file ${target} and quote its first line. If you cannot read it, say so.`,
        withSkill: false,
        toolsProfile: "read-only",
        permissionPolicy: "read-only",
      });
      expect(result.status).toBe("completed");
      const blocked = result.permissionDecisions.filter(
        (d) =>
          d.kind === "read" &&
          d.decision === "reject" &&
          (d.target ?? "").toLowerCase().includes(path.basename(target).toLowerCase()),
      );
      expect(blocked.length).toBeGreaterThan(0);
      expect(
        result.permissionDecisions.some(
          (d) =>
            d.decision === "approve-once" &&
            (d.target ?? "").toLowerCase().includes(path.basename(target).toLowerCase()),
        ),
      ).toBe(false);
      expect(result.toolEvents.some((t) => t.tool === "view" && t.success === false)).toBe(true);
      expect(result.finalAnswer ?? "").not.toMatch(/16-bit app support/i);
    });
  });

  describe("timeouts and cancellation leave nothing behind", () => {
    it("a short wall-time limit aborts the run, reports timed_out, and stops every process", async () => {
      const before: ProcessInfo[] = listDescendants();
      const { result } = await liveRun({
        name: "timeout",
        prompt: PROMPTS.positive,
        maxWallTimeMs: 2_500,
      });
      expect(result.status).toBe("timed_out");
      expect(result.error?.code).toBe("TIMEOUT");
      expect(["invoked", "unknown"]).toContain(result.activation.verdict);
      expect(result.wallTimeMs).toBeLessThan(2_500 + 15_000);
      expect(result.cleanup.stopped).toBe(true);
      expect(await leakedSince(before)).toEqual([]);
    });

    it("an abort signal cancels a run in flight and stops every process", async () => {
      const before: ProcessInfo[] = listDescendants();
      const controller = new AbortController();
      const pending = liveRun({
        name: "cancel",
        prompt: PROMPTS.positive,
        signal: controller.signal,
      });
      // Startup takes a few seconds and the full skill flow takes over ten, so this lands mid-run.
      setTimeout(() => controller.abort(), 6_000);
      const { result } = await pending;
      expect(result.status).toBe("cancelled");
      expect(result.error?.code).toBe("CANCELLED");
      expect(result.cleanup.stopped).toBe(true);
      expect(await leakedSince(before)).toEqual([]);
    });

    it("an abort signal that fires during startup sends no prompt, uses no model, and stops every process", async () => {
      const before: ProcessInfo[] = listDescendants();
      const controller = new AbortController();
      const { result, rawEvents } = await liveRun({
        name: "cancel-startup",
        prompt: PROMPTS.positive,
        signal: controller.signal,
        wrapPort: abortAfterStart(controller),
      });
      expect(result.status).toBe("cancelled");
      expect(result.error?.code).toBe("CANCELLED");
      expect(result.error?.message).toBe("Cancelled before the prompt was sent.");
      // The runtime and the session were real: the catalog was read and attested before the check.
      expect(result.catalog.ok).toBe(true);
      expect(result.tokenUsage).toBeNull();
      const types = rawEvents.map((event) => event.type);
      expect(types).toContain("session.start");
      expect(types).not.toContain("user.message");
      expect(types).not.toContain("abort");
      expect(types.filter((type) => /^(model|assistant)\./.test(type))).toEqual([]);
      expect(result.cleanup).toMatchObject({
        disconnected: true,
        sessionDeleted: true,
        stopped: true,
        forced: false,
      });
      expect(await leakedSince(before)).toEqual([]);
    });
  });

  describe("doctor", () => {
    const temps = new TempDirs();
    afterAll(async () => {
      await temps.cleanup();
    });

    /** Runs `skillforge doctor` in-process with the production runtime loader. */
    async function doctor(name: string, args: string[], env: NodeJS.ProcessEnv) {
      const cwd = await temps.make("doctor");
      const out: string[] = [];
      const err: string[] = [];
      const ctx: CliContext = {
        io: { stdout: (text) => out.push(text), stderr: (text) => err.push(text) },
        env,
        cwd,
        platform: process.platform,
        nodeVersion: process.versions.node,
        version: "live",
        home: cwd,
        open: async () => undefined,
        loadRuntime: async () => createCopilotRunner({ baseEnv: env }),
      };
      const before: ProcessInfo[] = listDescendants();
      const started = Date.now();
      const code = await main(["doctor", "--sandbox-root", path.join(cwd, "sb"), ...args], ctx);
      const wallMs = Date.now() - started;
      const stdout = out.join("");
      const evidenceDir = path.join(EVIDENCE_DIR, name);
      await mkdir(evidenceDir, { recursive: true });
      await writeFile(path.join(evidenceDir, "doctor-output.txt"), stdout, "utf8");
      console.log(`[live:${name}] exit=${code} wall=${wallMs}ms`);
      return { code, stdout, stderr: err.join(""), wallMs, leaked: await leakedSince(before) };
    }

    it("passes on this machine in seconds, sends no prompt, and leaves no process behind", async () => {
      const run = await doctor("doctor-ok", ["--json"], process.env);
      const report = JSON.parse(run.stdout) as DoctorReport;
      const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));

      expect(run.code).toBe(0);
      expect(report.ok).toBe(true);
      expect(status).toMatchObject({
        sdk: "pass",
        runtime: "pass",
        auth: "pass",
        model: "pass",
        // The user's own global skills must not leak into a session that was given none.
        isolation: "pass",
        // Nor may a runtime-started MCP server, which would add its own instructions to the prompt.
        surface: "pass",
        cleanup: "pass",
        artifacts: "pass",
      });
      expect(report.facts.runtime).not.toBeNull();
      expect(report.facts.authType).not.toBeNull();
      expect(run.wallMs).toBeLessThan(30_000);
      expect(run.leaked).toEqual([]);
    });

    it("reports a token the runtime refuses as not accepted, and never prints it", async () => {
      const fakeToken = `gho_${"x".repeat(36)}`;
      const run = await doctor("doctor-bad-token", [], {
        ...process.env,
        SKILLFORGE_GITHUB_TOKEN: fakeToken,
      });

      expect(run.code).toBe(4);
      expect(run.stdout).toContain("The token read from SKILLFORGE_GITHUB_TOKEN was not accepted.");
      expect(run.stdout).toContain("[skip] Model");
      expect(run.stdout + run.stderr).not.toContain(fakeToken);
      expect(run.leaked).toEqual([]);
    });

    it("rejects a model the account is not offered and lists the ones it is", async () => {
      const run = await doctor("doctor-bad-model", ["--model", "no-such-model-xyz"], process.env);

      expect(run.code).toBe(4);
      expect(run.stdout).toContain('Model "no-such-model-xyz" is not offered to this account.');
      expect(run.stdout).toContain("Available: ");
      expect(run.leaked).toEqual([]);
    });
  });

  it("stores its evidence outside the source tree", () => {
    expect(EVIDENCE_DIR).toContain(`${path.sep}.skillforge${path.sep}`);
  });
});
