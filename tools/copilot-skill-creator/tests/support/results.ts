import type { AgentRunResult, PreflightReport } from "../../src/runtime/copilot/types.ts";
import { emptyMediation } from "../../src/runtime/isolation/mediation.ts";

/** A runtime that started, is signed in, offers the default model and isolates the session. */
export function preflightReport(overrides: Partial<PreflightReport> = {}): PreflightReport {
  return {
    startupMs: 170,
    runtime: { state: "ok", value: { version: "1.0.112", protocolVersion: 3 } },
    auth: { state: "ok", value: { isAuthenticated: true, authType: "gh-cli" } },
    models: {
      state: "ok",
      value: [{ id: "claude-haiku-4.5", name: "Claude Haiku 4.5", enabled: true }],
    },
    catalog: { state: "ok", value: [] },
    surface: {
      state: "ok",
      value: { tools: ["skill", "view"], mcpServers: [], ok: true, problems: [] },
    },
    managedSettings: { source: "none", failClosed: false },
    cleanup: { disconnected: true, sessionDeleted: true, stopped: true, forced: false, errors: [] },
    ...overrides,
  };
}

/** A completed, unremarkable run; tests override only what they care about. */
export function agentResult(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    runId: "run-1",
    status: "completed",
    activationMode: "auto",
    activatedSkills: [],
    activation: {
      verdict: "not_invoked",
      reason: "The run completed and no skill was invoked.",
      expected: null,
      matching: [],
      unrelated: [],
      firstToolCall: null,
      firstToolVerdict: {
        verdict: "not_invoked",
        reason: "The run completed and no skill was invoked.",
      },
    },
    catalog: { ok: true, expected: [], actual: [], problems: [] },
    surface: null,
    messages: [],
    toolEvents: [],
    permissionDecisions: [],
    mediation: emptyMediation(),
    wallTimeMs: 1000,
    startupMs: 150,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    tokenUsage: null,
    cleanup: { disconnected: true, sessionDeleted: true, stopped: true, forced: false, errors: [] },
    runtime: {
      sdkVersion: "1.0.34",
      runtimeVersion: "1.0.112",
      protocolVersion: 3,
      managedSettingsSource: null,
      managedSettingsFailClosed: null,
    },
    activationCrossCheck: { agrees: null, rpcSkills: null },
    ...overrides,
  };
}
