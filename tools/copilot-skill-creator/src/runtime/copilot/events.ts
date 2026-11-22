import { type RedactOptions, redactDeep } from "../../utils/redact.ts";
import type {
  FirstToolCall,
  PortEvent,
  TokenUsage,
  ToolEventRecord,
  TranscriptMessage,
} from "./types.ts";

/**
 * Event fields with no value for skill evaluation that are either opaque (encrypted reasoning) or
 * describe the user's account (entitlement and usage snapshots). Everything needed to verify
 * activation, permissions and token counts is kept.
 */
export const EVENT_OMITTED_FIELDS: readonly string[] = [
  "reasoningOpaque",
  "reasoningBlocks",
  "encryptedContent",
  "quotaSnapshots",
  "copilotUsage",
];

const OMITTED_MARKER = "[omitted]";
const OMITTED_SET: ReadonlySet<string> = new Set(EVENT_OMITTED_FIELDS);

function omitDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitDeep);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = OMITTED_SET.has(key) ? OMITTED_MARKER : omitDeep(item);
    }
    return out;
  }
  return value;
}

/** A copy of `event` that is safe to write to disk: opaque and account fields omitted, secrets redacted. */
export function sanitizeEventForStorage(event: PortEvent, options: RedactOptions = {}): PortEvent {
  return redactDeep(omitDeep(event) as PortEvent, options);
}

/** One sanitized event per line, in arrival order. */
export function serializeEvents(events: readonly PortEvent[], options: RedactOptions = {}): string {
  return events
    .map((event) => `${JSON.stringify(sanitizeEventForStorage(event, options))}\n`)
    .join("");
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Token totals from per-call `assistant.usage` events. Absent counts stay null rather than 0, and
 * `cost` is deliberately ignored: it is a per-request multiplier repeated on every call.
 * Premium requests come from the session's own accounting events.
 */
export function summarizeUsage(events: readonly PortEvent[]): TokenUsage | null {
  const calls = events.filter((e) => e.type === "assistant.usage");
  if (calls.length === 0) return null;
  const sum = (key: string): number | null => {
    let total: number | null = null;
    for (const call of calls) {
      const value = num(call.data[key]);
      if (value !== null) total = (total ?? 0) + value;
    }
    return total;
  };
  const input = sum("inputTokens");
  const output = sum("outputTokens");
  let premiumRequests: number | null = null;
  for (const event of events) {
    if (event.type === "session.shutdown" || event.type === "session.usage_checkpoint") {
      const value = num(event.data.totalPremiumRequests);
      if (value !== null) premiumRequests = value;
    }
  }
  const models = [
    ...new Set(calls.map((c) => str(c.data.model)).filter((m): m is string => m !== null)),
  ];
  return {
    input,
    output,
    total: input === null && output === null ? null : (input ?? 0) + (output ?? 0),
    cacheRead: sum("cacheReadTokens"),
    cacheWrite: sum("cacheWriteTokens"),
    apiCalls: calls.length,
    premiumRequests,
    models,
  };
}

export function extractMessages(events: readonly PortEvent[]): TranscriptMessage[] {
  const messages: TranscriptMessage[] = [];
  for (const event of events) {
    if (event.type === "user.message") {
      const content = str(event.data.content);
      if (content) messages.push({ role: "user", content, timestamp: event.timestamp });
    } else if (event.type === "assistant.message") {
      const content = str(event.data.content);
      if (content && content.trim().length > 0) {
        messages.push({ role: "assistant", content, timestamp: event.timestamp });
      }
    }
  }
  return messages;
}

const PREVIEW_LIMIT = 500;

export function extractToolEvents(events: readonly PortEvent[]): ToolEventRecord[] {
  const byId = new Map<string, ToolEventRecord>();
  const ordered: ToolEventRecord[] = [];
  for (const event of events) {
    if (event.type === "tool.execution_start") {
      const toolCallId = str(event.data.toolCallId) ?? event.id;
      const record: ToolEventRecord = {
        toolCallId,
        tool: str(event.data.toolName) ?? "unknown",
        arguments: event.data.arguments ?? null,
        startedAt: event.timestamp,
        finishedAt: null,
        success: null,
        error: null,
        resultPreview: null,
      };
      byId.set(toolCallId, record);
      ordered.push(record);
    } else if (event.type === "tool.execution_complete") {
      const toolCallId = str(event.data.toolCallId);
      const record = toolCallId ? byId.get(toolCallId) : undefined;
      if (!record) continue;
      record.finishedAt = event.timestamp;
      record.success = typeof event.data.success === "boolean" ? event.data.success : null;
      const error = event.data.error as { message?: unknown } | undefined;
      record.error = error && typeof error.message === "string" ? error.message : null;
      const result = event.data.result as { content?: unknown } | undefined;
      const content = result && typeof result.content === "string" ? result.content : null;
      record.resultPreview =
        content === null
          ? null
          : content.length > PREVIEW_LIMIT
            ? `${content.slice(0, PREVIEW_LIMIT)}…`
            : content;
    }
  }
  return ordered;
}

/** A tool's arguments as an object; the SDK types them as any JSON value, so a string is parsed. */
function argumentsObject(value: unknown): Record<string, unknown> | null {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

function firstToolOf(name: unknown, args: unknown): FirstToolCall {
  const tool = str(name) ?? "unknown";
  const skill = tool === "skill" ? str(argumentsObject(args)?.skill)?.trim() : undefined;
  return { tool, skill: skill ? skill : null };
}

/**
 * The first tool the model asked for: the first request of the first assistant message that made
 * any. The runtime starts tools in the order they were requested, so the first tool execution is
 * used when no request was recorded.
 */
export function extractFirstToolCall(events: readonly PortEvent[]): FirstToolCall | null {
  for (const event of events) {
    if (event.type === "assistant.message") {
      const requests = event.data.toolRequests;
      if (!Array.isArray(requests) || requests.length === 0) continue;
      const first = requests[0] as { name?: unknown; arguments?: unknown } | null;
      return firstToolOf(first?.name, first?.arguments);
    }
    if (event.type === "tool.execution_start") {
      return firstToolOf(event.data.toolName, event.data.arguments);
    }
  }
  return null;
}

/**
 * The tool calls the runtime asked the permission callback about. The runtime asks before a
 * tool touches a file, except for its own session folder, so a file-tool call missing from here
 * ran without the policy having been asked.
 */
export function extractPermissionRequestedIds(events: readonly PortEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const event of events) {
    if (event.type !== "permission.requested") continue;
    const request = event.data.permissionRequest as { toolCallId?: unknown } | null | undefined;
    const id = request ? str(request.toolCallId) : null;
    if (id) ids.add(id);
  }
  return ids;
}

export interface ManagedSettingsFacts {
  source: string | null;
  failClosed: boolean | null;
}

export function extractManagedSettings(events: readonly PortEvent[]): ManagedSettingsFacts {
  const event = events.find((e) => e.type === "session.managed_settings_resolved");
  if (!event) return { source: null, failClosed: null };
  return {
    source: str(event.data.source),
    failClosed: typeof event.data.failClosed === "boolean" ? event.data.failClosed : null,
  };
}

export interface SessionErrorFacts {
  errorType: string | null;
  errorCode: string | null;
  message: string;
  statusCode: number | null;
}

export function extractSessionErrors(events: readonly PortEvent[]): SessionErrorFacts[] {
  return events
    .filter((e) => e.type === "session.error")
    .map((e) => ({
      errorType: str(e.data.errorType),
      errorCode: str(e.data.errorCode),
      message: str(e.data.message) ?? "session error",
      statusCode: num(e.data.statusCode),
    }));
}
