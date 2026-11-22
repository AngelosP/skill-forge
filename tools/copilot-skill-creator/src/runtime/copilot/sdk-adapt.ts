import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  type PermissionCallback,
  type PermissionRequestLike,
  type PermissionResultLike,
  PortError,
  type PortEvent,
} from "./types.ts";

/** Pure helpers for the SDK port. Nothing here imports the SDK, so all of it is testable offline. */

export interface SessionErrorFields {
  errorType?: string;
  errorCode?: string;
  statusCode?: number;
  message?: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function pickString(source: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = source?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function pickNumber(source: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = source?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Reads the classification the runtime attaches to a failure. The SDK reports the same fields
 * either on a `session.error` event payload or in the `data` of the error it throws, so both
 * shapes are accepted.
 */
export function readErrorFields(source: unknown): SessionErrorFields {
  try {
    const outer = record(source);
    const inner = record(outer?.data);
    const fields: SessionErrorFields = {};
    const errorType = pickString(inner, "errorType") ?? pickString(outer, "errorType");
    const errorCode = pickString(inner, "errorCode") ?? pickString(outer, "errorCode");
    const statusCode = pickNumber(inner, "statusCode") ?? pickNumber(outer, "statusCode");
    const message = pickString(inner, "message");
    if (errorType !== undefined) fields.errorType = errorType;
    if (errorCode !== undefined) fields.errorCode = errorCode;
    if (statusCode !== undefined) fields.statusCode = statusCode;
    if (message !== undefined) fields.message = message;
    return fields;
  } catch {
    return {};
  }
}

const TIMEOUT_MESSAGE = /^Timeout after \d+\s*ms waiting for /i;
const ABORT_MESSAGE = /aborted before (completion|a structured result)/i;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : String(error);
}

/**
 * Turns whatever the SDK threw into a `PortError` the runner can classify. `observed` is the most
 * recent `session.error` event; it is only used when the thrown error is plainly that same
 * failure, so an unrelated earlier warning can never relabel a different problem.
 */
export function toPortError(error: unknown, observed?: SessionErrorFields): PortError {
  if (error instanceof PortError) return error;
  const message = messageOf(error);
  const own = readErrorFields(error);
  const sameFailure =
    observed?.message !== undefined &&
    observed.message.length > 0 &&
    message.includes(observed.message);
  const errorType = own.errorType ?? (sameFailure ? observed?.errorType : undefined);
  const errorCode = own.errorCode ?? (sameFailure ? observed?.errorCode : undefined);
  const statusCode = own.statusCode ?? (sameFailure ? observed?.statusCode : undefined);

  let kind: PortError["kind"] = "other";
  if (TIMEOUT_MESSAGE.test(message)) kind = "timeout";
  else if (ABORT_MESSAGE.test(message)) kind = "aborted";
  else if (errorType !== undefined) kind = "session-error";

  return new PortError(message, { kind, errorType, errorCode, statusCode });
}

/**
 * Wraps the policy callback for the SDK. Anything other than an explicit single-use approval
 * becomes a rejection, and a callback that throws can only ever reject.
 */
export function adaptPermissionHandler(
  callback: PermissionCallback,
): (request: unknown) => Promise<PermissionResultLike> {
  return async (request) => {
    try {
      const result = await callback(request as PermissionRequestLike);
      if (result?.kind === "approve-once") return { kind: "approve-once" };
      const feedback =
        result?.kind === "reject" && typeof result.feedback === "string"
          ? result.feedback
          : "denied by skillforge policy";
      return { kind: "reject", feedback };
    } catch {
      return { kind: "reject", feedback: "skillforge permission evaluation failed" };
    }
  };
}

/** Normalizes an SDK session event into the runner's event shape without altering its payload. */
export function toPortEvent(event: unknown): PortEvent {
  const e = record(event) ?? {};
  const portEvent: PortEvent = {
    id: typeof e.id === "string" ? e.id : "",
    timestamp: typeof e.timestamp === "string" ? e.timestamp : new Date().toISOString(),
    type: typeof e.type === "string" ? e.type : "unknown",
    data: record(e.data) ?? {},
  };
  if (typeof e.parentId === "string" || e.parentId === null) portEvent.parentId = e.parentId;
  if (e.ephemeral === true) portEvent.ephemeral = true;
  if (typeof e.agentId === "string") portEvent.agentId = e.agentId;
  return portEvent;
}

/**
 * Reads the installed version of a package by resolving its entry point and walking up to its
 * package.json. The SDK does not export `./package.json`, so it cannot be required directly.
 */
export function readPackageVersion(
  packageName: string,
  resolveFrom: string = import.meta.url,
): string | null {
  try {
    const entry = createRequire(resolveFrom).resolve(packageName);
    let dir = path.dirname(entry);
    for (;;) {
      try {
        const parsed = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as unknown;
        const manifest = record(parsed);
        if (manifest?.name === packageName && typeof manifest.version === "string") {
          return manifest.version;
        }
      } catch {
        // No readable package.json at this level; keep walking up.
      }
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  } catch {
    return null;
  }
}

export const SDK_PACKAGE = "@github/copilot-sdk";

export function readSdkVersion(): string | null {
  return readPackageVersion(SDK_PACKAGE);
}
