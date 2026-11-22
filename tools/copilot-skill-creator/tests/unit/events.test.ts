import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ActivationObserver,
  assessActivation,
  attestCatalog,
} from "../../src/runtime/copilot/activation.ts";
import {
  EVENT_OMITTED_FIELDS,
  extractFirstToolCall,
  extractManagedSettings,
  extractMessages,
  extractPermissionRequestedIds,
  extractSessionErrors,
  extractToolEvents,
  sanitizeEventForStorage,
  serializeEvents,
  summarizeUsage,
} from "../../src/runtime/copilot/events.ts";
import type { CatalogEntry, PortEvent } from "../../src/runtime/copilot/types.ts";

let counter = 0;
function ev(type: string, data: Record<string, unknown> = {}): PortEvent {
  counter += 1;
  return {
    id: `e${counter}`,
    timestamp: `2026-01-01T00:00:${String(counter % 60).padStart(2, "0")}.000Z`,
    type,
    data,
  };
}

describe("summarizeUsage", () => {
  it("returns null, not zero, when the runtime reported no usage at all", () => {
    expect(summarizeUsage([])).toBeNull();
    expect(summarizeUsage([ev("assistant.message", { content: "hi" })])).toBeNull();
  });

  it("sums per-call tokens and takes premium requests from session accounting", () => {
    const usage = summarizeUsage([
      ev("assistant.usage", {
        model: "m1",
        inputTokens: 100,
        outputTokens: 10,
        cacheReadTokens: 40,
        cacheWriteTokens: 5,
        cost: 0.33,
      }),
      ev("assistant.usage", {
        model: "m1",
        inputTokens: 200,
        outputTokens: 20,
        cacheReadTokens: 60,
        cacheWriteTokens: 0,
        cost: 0.33,
      }),
      ev("session.usage_checkpoint", { totalPremiumRequests: 0.33 }),
      ev("session.shutdown", { totalPremiumRequests: 0.33 }),
    ]);
    expect(usage).toEqual({
      input: 300,
      output: 30,
      total: 330,
      cacheRead: 100,
      cacheWrite: 5,
      apiCalls: 2,
      premiumRequests: 0.33,
      models: ["m1"],
    });
  });

  it("does not multiply the repeated per-call cost into the premium count", () => {
    const calls = Array.from({ length: 6 }, () =>
      ev("assistant.usage", { model: "m", inputTokens: 1, outputTokens: 1, cost: 0.33 }),
    );
    expect(summarizeUsage(calls)?.premiumRequests).toBeNull();
    expect(
      summarizeUsage([...calls, ev("session.shutdown", { totalPremiumRequests: 0.33 })])
        ?.premiumRequests,
    ).toBe(0.33);
  });

  it("keeps counts the runtime did not report as null instead of zero", () => {
    const usage = summarizeUsage([ev("assistant.usage", { model: "m", inputTokens: 50 })]);
    expect(usage?.input).toBe(50);
    expect(usage?.output).toBeNull();
    expect(usage?.cacheRead).toBeNull();
    expect(usage?.cacheWrite).toBeNull();
    expect(usage?.total).toBe(50);
    const bare = summarizeUsage([ev("assistant.usage", { model: "m" })]);
    expect(bare?.input).toBeNull();
    expect(bare?.total).toBeNull();
    expect(bare?.apiCalls).toBe(1);
  });

  it("ignores non-numeric values and de-duplicates models", () => {
    const usage = summarizeUsage([
      ev("assistant.usage", { model: "a", inputTokens: "12", outputTokens: Number.NaN }),
      ev("assistant.usage", { model: "a", inputTokens: 7 }),
      ev("assistant.usage", { model: "b", inputTokens: 1 }),
    ]);
    expect(usage?.input).toBe(8);
    expect(usage?.output).toBeNull();
    expect(usage?.models).toEqual(["a", "b"]);
  });
});

describe("extractMessages", () => {
  it("keeps the prompt and non-empty assistant text in order", () => {
    const messages = extractMessages([
      ev("user.message", { content: "do it", transformedContent: "[time] do it" }),
      ev("assistant.message", { content: "", toolRequests: [{ name: "skill" }] }),
      ev("assistant.message", { content: "   \n" }),
      ev("assistant.message", { content: "done" }),
    ]);
    expect(messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "do it"],
      ["assistant", "done"],
    ]);
  });
});

describe("extractToolEvents", () => {
  it("joins start and completion by call id, including a denied call", () => {
    const tools = extractToolEvents([
      ev("tool.execution_start", {
        toolCallId: "t1",
        toolName: "skill",
        arguments: { skill: "my-skill" },
      }),
      ev("tool.execution_complete", {
        toolCallId: "t1",
        success: true,
        result: { content: "loaded" },
      }),
      ev("tool.execution_start", { toolCallId: "t2", toolName: "view", arguments: { path: "/" } }),
      ev("tool.execution_complete", {
        toolCallId: "t2",
        success: false,
        error: { message: "rejected", code: "denied" },
      }),
    ]);
    expect(tools).toHaveLength(2);
    expect(tools[0]).toMatchObject({
      tool: "skill",
      success: true,
      error: null,
      resultPreview: "loaded",
    });
    expect(tools[1]).toMatchObject({ tool: "view", success: false, error: "rejected" });
    expect(tools[1]?.finishedAt).not.toBeNull();
  });

  it("truncates long results, leaves unfinished calls open and ignores orphan completions", () => {
    const long = "x".repeat(900);
    const tools = extractToolEvents([
      ev("tool.execution_start", { toolCallId: "t1", toolName: "view", arguments: {} }),
      ev("tool.execution_complete", { toolCallId: "t1", success: true, result: { content: long } }),
      ev("tool.execution_start", { toolCallId: "t2", toolName: "grep", arguments: {} }),
      ev("tool.execution_complete", { toolCallId: "ghost", success: true }),
    ]);
    expect(tools).toHaveLength(2);
    expect(tools[0]?.resultPreview).toHaveLength(501);
    expect(tools[0]?.resultPreview?.endsWith("…")).toBe(true);
    expect(tools[1]).toMatchObject({ finishedAt: null, success: null });
  });
});

describe("extractFirstToolCall", () => {
  const request = (name: string, args: unknown) => ({
    name,
    toolCallId: `c-${name}`,
    arguments: args,
  });

  it("returns null when the model asked for no tool", () => {
    expect(
      extractFirstToolCall([
        ev("user.message", { content: "hi" }),
        ev("assistant.message", { content: "hello", toolRequests: [] }),
      ]),
    ).toBeNull();
  });

  it("takes the first request of the first batch, even when the skill is later in that batch", () => {
    const call = extractFirstToolCall([
      ev("assistant.message", { content: "", toolRequests: [] }),
      ev("assistant.message", {
        toolRequests: [request("glob", { pattern: "*.docx" }), request("skill", { skill: "docx" })],
      }),
      ev("assistant.message", { toolRequests: [request("skill", { skill: "docx" })] }),
    ]);
    expect(call).toEqual({ tool: "glob", skill: null });
  });

  it("reads the skill a skill call named, from an object or a JSON string", () => {
    for (const args of [{ skill: "docx" }, '{"skill":"docx"}']) {
      expect(
        extractFirstToolCall([ev("assistant.message", { toolRequests: [request("skill", args)] })]),
      ).toEqual({ tool: "skill", skill: "docx" });
    }
  });

  it("leaves the skill unread when a skill call's arguments do not name one", () => {
    for (const args of [undefined, {}, { skill: 7 }, { skill: "  " }, "{not json", ["docx"]]) {
      expect(
        extractFirstToolCall([ev("assistant.message", { toolRequests: [request("skill", args)] })]),
      ).toEqual({ tool: "skill", skill: null });
    }
  });

  it("falls back to the first tool execution when no request was recorded", () => {
    const call = extractFirstToolCall([
      ev("assistant.message", { content: "thinking" }),
      ev("tool.execution_start", {
        toolCallId: "t1",
        toolName: "skill",
        arguments: { skill: "docx" },
      }),
      ev("tool.execution_start", { toolCallId: "t2", toolName: "view", arguments: { path: "/" } }),
    ]);
    expect(call).toEqual({ tool: "skill", skill: "docx" });
  });
});

describe("extractPermissionRequestedIds", () => {
  it("collects the tool calls the runtime asked the permission callback about", () => {
    const ids = extractPermissionRequestedIds([
      ev("permission.requested", {
        requestId: "r1",
        permissionRequest: { kind: "read", toolCallId: "call-1", path: "x" },
      }),
      ev("permission.requested", {
        requestId: "r2",
        permissionRequest: { kind: "write", toolCallId: "call-2", fileName: "y" },
      }),
      ev("permission.requested", { requestId: "r3", permissionRequest: { kind: "shell" } }),
      ev("permission.requested", { requestId: "r4", permissionRequest: { toolCallId: 7 } }),
      ev("permission.requested", { requestId: "r5", permissionRequest: null }),
      ev("permission.requested", {}),
      ev("permission.completed", { requestId: "r1", toolCallId: "call-8", result: {} }),
      ev("tool.execution_start", { toolCallId: "call-9", toolName: "view" }),
    ]);

    expect([...ids].sort()).toEqual(["call-1", "call-2"]);
  });
});

describe("extractManagedSettings and extractSessionErrors", () => {
  it("reads managed-settings facts and tolerates their absence", () => {
    expect(extractManagedSettings([])).toEqual({ source: null, failClosed: null });
    expect(
      extractManagedSettings([
        ev("session.managed_settings_resolved", { source: "none", failClosed: false }),
      ]),
    ).toEqual({ source: "none", failClosed: false });
  });

  it("collects session errors with their classification", () => {
    const errors = extractSessionErrors([
      ev("session.error", {
        errorType: "rate_limit",
        errorCode: "429",
        message: "slow down",
        statusCode: 429,
      }),
      ev("session.error", { message: "mystery" }),
    ]);
    expect(errors).toEqual([
      { errorType: "rate_limit", errorCode: "429", message: "slow down", statusCode: 429 },
      { errorType: null, errorCode: null, message: "mystery", statusCode: null },
    ]);
  });
});

describe("sanitizeEventForStorage", () => {
  it("omits opaque and account-specific fields at any depth and says so", () => {
    const original = ev("assistant.usage", {
      inputTokens: 5,
      quotaSnapshots: { premium: { remainingPercentage: 73.6 } },
      nested: [{ copilotUsage: { tokens: 1 }, keep: "yes" }],
      reasoningOpaque: "AAAA",
      reasoningBlocks: [{ data: "BBBB" }],
      encryptedContent: "CCCC",
    });
    const clean = sanitizeEventForStorage(original);
    const text = JSON.stringify(clean);
    for (const field of EVENT_OMITTED_FIELDS)
      expect(clean.data[field] ?? "[omitted]").toBe("[omitted]");
    expect(text).not.toContain("73.6");
    expect(text).not.toContain("AAAA");
    expect(clean.data.inputTokens).toBe(5);
    expect(clean.data.nested).toEqual([{ copilotUsage: "[omitted]", keep: "yes" }]);
  });

  it("redacts secrets in any string and does not mutate the input", () => {
    const original = ev("tool.execution_complete", {
      result: { content: "token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 end" },
    });
    const before = JSON.stringify(original);
    const clean = sanitizeEventForStorage(original, { knownSecrets: ["hunter2-secret"] });
    expect(JSON.stringify(clean)).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(JSON.stringify(original)).toBe(before);
    const known = sanitizeEventForStorage(
      ev("assistant.message", { content: "pw is hunter2-secret ok" }),
      {
        knownSecrets: ["hunter2-secret"],
      },
    );
    expect(JSON.stringify(known)).not.toContain("hunter2-secret");
  });

  it("never alters the fields that prove activation", () => {
    const original = invokedFixtureEvent();
    expect(sanitizeEventForStorage(original)).toEqual(original);
  });

  it("serialises one event per line with a trailing newline, and it round-trips", () => {
    const events = [ev("a", { x: 1 }), ev("b", { y: "two" })];
    const text = serializeEvents(events);
    expect(text.endsWith("\n")).toBe(true);
    expect(
      text
        .trimEnd()
        .split("\n")
        .map((l) => JSON.parse(l)),
    ).toEqual(events);
    expect(serializeEvents([])).toBe("");
  });
});

function invokedFixtureEvent(): PortEvent {
  return ev("skill.invoked", {
    name: "my-skill",
    path: "C:\\work\\my-skill\\SKILL.md",
    content: "# Body",
    source: "custom",
    trigger: "agent-invoked",
    invokedAtTurn: 4,
  });
}

/**
 * Replays an excerpt of a real recorded run (Copilot runtime 1.0.112, claude-haiku-4.5) through the
 * production parsers. It guards against drift between these parsers and what the SDK really emits.
 */
describe("replay of a recorded live run (M0 scenario A)", () => {
  const raw = readFileSync(
    fileURLToPath(new URL("../fixtures/events/scenario-a.excerpt.jsonl", import.meta.url)),
    "utf8",
  );
  const events = raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as PortEvent);
  const loaded = events.find((e) => e.type === "session.skills_loaded");
  const skills = (loaded?.data.skills ?? []) as Array<Record<string, unknown>>;
  const catalog: CatalogEntry[] = skills.map((s) => ({
    name: String(s.name),
    description: String(s.description),
    path: String(s.path),
    source: String(s.source),
    enabled: s.enabled === true,
    userInvocable: s.userInvocable === true,
  }));
  const identity = { name: "stock-level-report", skillMdPath: catalog[0]?.path ?? "" };

  it("the fixture really is a recording of a skill-enabled run", () => {
    expect(events.length).toBeGreaterThan(30);
    expect(catalog).toHaveLength(1);
    expect(catalog[0]?.source).toBe("custom");
  });

  it("attests the recorded catalog as exactly the candidate skill", () => {
    expect(attestCatalog([identity], catalog, "win32").ok).toBe(true);
  });

  it("finds the one real agent-invoked activation and scores it as invoked", () => {
    const observer = new ActivationObserver(identity, "win32");
    for (const event of events) observer.observe(event);
    expect(observer.activations).toHaveLength(1);
    expect(observer.activations[0]).toMatchObject({
      name: "stock-level-report",
      trigger: "agent-invoked",
      source: "custom",
      invokedAtTurn: 4,
      matchesExpected: true,
    });
    expect(observer.activations[0]?.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    const firstToolCall = extractFirstToolCall(events);
    expect(firstToolCall).toEqual({ tool: "skill", skill: "stock-level-report" });
    const verdict = assessActivation({
      expected: identity,
      activations: observer.activations,
      status: "completed",
      contaminated: false,
      firstToolCall,
    });
    expect(verdict.verdict).toBe("invoked");
    expect(verdict.firstToolVerdict.verdict).toBe("invoked");
  });

  it("reproduces the token and premium accounting the runtime reported at shutdown", () => {
    const usage = summarizeUsage(events);
    expect(usage).toMatchObject({
      apiCalls: 6,
      input: 33808,
      output: 896,
      total: 34704,
      cacheRead: 26277,
      cacheWrite: 7487,
      premiumRequests: 0.33,
      models: ["claude-haiku-4.5"],
    });
  });

  it("rebuilds the tool timeline, including the call the policy rejected", () => {
    const tools = extractToolEvents(events);
    expect(tools.map((t) => t.tool)).toEqual(["skill", "view", "glob", "view", "create"]);
    expect(tools[0]?.arguments).toEqual({ skill: "stock-level-report" });
    const denied = tools[1];
    expect(denied).toMatchObject({ tool: "view", success: false });
    expect(denied?.error).toContain("rejected");
    expect(tools.filter((t) => t.success === true)).toHaveLength(4);
  });

  it("extracts the prompt and the final answer, and the managed-settings facts", () => {
    const messages = extractMessages(events);
    expect(messages[0]?.role).toBe("user");
    expect(messages.at(-1)?.role).toBe("assistant");
    expect(extractManagedSettings(events).source).toBe("none");
  });

  it("is already free of account-specific usage blocks", () => {
    expect(raw).not.toMatch(/remainingPercentage|entitlementRequests/);
  });
});
