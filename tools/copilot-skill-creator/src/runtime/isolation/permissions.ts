import path from "node:path";
import { isInside, isInsideCanonical, isRemoteOrDevicePath } from "../../utils/paths.ts";
import type {
  PermissionCallback,
  PermissionDecisionRecord,
  PermissionPolicy,
  PermissionRequestLike,
  PermissionResultLike,
  ToolEventRecord,
  ToolsProfile,
} from "../copilot/types.ts";

/** Built-in tool names exposed per profile. Shell, web, MCP and sub-agent tools are never offered. */
export const TOOL_PROFILES: Readonly<Record<ToolsProfile, readonly string[]>> = {
  "read-only": ["skill", "view", "glob", "grep"],
  "read-write": ["skill", "view", "glob", "grep", "create", "edit"],
};

export interface PermissionScope {
  policy: PermissionPolicy;
  /** The only directory the agent may write to, and a place it may read. */
  workspaceDir: string;
  /** Extra directories the agent may read but never write (the skill snapshots). */
  readOnlyRoots: readonly string[];
}

export interface PermissionOutcome {
  result: PermissionResultLike;
  record: Omit<PermissionDecisionRecord, "at">;
}

/** Reads a field without letting a hostile or malformed request object throw into the policy. */
function read(request: PermissionRequestLike, key: string): unknown {
  try {
    return request[key];
  } catch {
    return undefined;
  }
}

function stringField(request: PermissionRequestLike, key: string): string | null {
  const value = read(request, key);
  return typeof value === "string" && value.length > 0 ? value : null;
}

function kindOf(request: PermissionRequestLike): string {
  return stringField(request, "kind") ?? "unknown";
}

function describeTarget(request: PermissionRequestLike): string | null {
  return (
    stringField(request, "path") ??
    stringField(request, "fileName") ??
    stringField(request, "fullCommandText") ??
    stringField(request, "url") ??
    stringField(request, "serverName") ??
    null
  );
}

function reject(request: PermissionRequestLike, reason: string): PermissionOutcome {
  return {
    result: { kind: "reject", feedback: `denied by skillforge policy: ${reason}` },
    record: {
      kind: kindOf(request),
      target: describeTarget(request),
      decision: "reject",
      reason,
      managedApprovalRequired: read(request, "managedApprovalRequired") === true,
    },
  };
}

function approve(request: PermissionRequestLike, reason: string): PermissionOutcome {
  return {
    result: { kind: "approve-once" },
    record: {
      kind: kindOf(request),
      target: describeTarget(request),
      decision: "approve-once",
      reason,
      managedApprovalRequired: false,
    },
  };
}

export async function insideAny(
  roots: readonly string[],
  workspaceDir: string,
  target: string,
): Promise<boolean> {
  const absolute = path.isAbsolute(target) ? target : path.resolve(workspaceDir, target);
  // Resolving a network or device path asks the network or the device before any decision
  // exists, so such a path is looked at only when its spelling already puts it under a root,
  // which can only be a place the run was already given.
  const remote = isRemoteOrDevicePath(absolute);
  // A rooted path without a drive ("/") is resolved against the workspace's drive on Windows,
  // which can never be inside the workspace unless it really is.
  for (const root of roots) {
    if (remote && !isInside(root, absolute)) continue;
    if (await isInsideCanonical(root, absolute)) return true;
  }
  return false;
}

/**
 * Decides one permission request. Only `read` inside the workspace or a read-only root and
 * `write` inside the workspace (when the policy allows writing) are approved; every other kind,
 * and anything unrecognised, is rejected. The persistent "approve for session/location" results
 * are never returned.
 */
export async function decidePermission(
  request: PermissionRequestLike,
  scope: PermissionScope,
): Promise<PermissionOutcome> {
  if (scope.policy === "trusted-full") {
    return reject(request, "trusted-full is refused: skillforge provides no OS-level sandbox");
  }
  if (read(request, "managedApprovalRequired") === true) {
    return reject(
      request,
      "managed approval required; skillforge cannot approve on behalf of managed policy",
    );
  }
  switch (kindOf(request)) {
    case "read": {
      const target = stringField(request, "path");
      if (!target) return reject(request, "read request has no path");
      const readable = [scope.workspaceDir, ...scope.readOnlyRoots];
      return (await insideAny(readable, scope.workspaceDir, target))
        ? approve(request, "read inside the workspace or a skill snapshot")
        : reject(request, "read outside the workspace and skill snapshots");
    }
    case "write": {
      if (scope.policy !== "sandboxed-write") {
        return reject(request, `writes are not allowed under the ${scope.policy} policy`);
      }
      const target = stringField(request, "fileName");
      if (!target) return reject(request, "write request has no file name");
      return (await insideAny([scope.workspaceDir], scope.workspaceDir, target))
        ? approve(request, "write inside the workspace")
        : reject(request, "write outside the workspace");
    }
    case "shell":
      return reject(request, "shell commands are not permitted in evaluations");
    case "url":
      return reject(request, "network access is not permitted in evaluations");
    case "mcp":
      return reject(request, "MCP tools are not permitted in evaluations");
    default:
      return reject(request, `permission kind "${kindOf(request)}" is not permitted`);
  }
}

/** Builds the callback handed to the runtime and records every decision it makes. */
export function createPermissionHandler(
  scope: PermissionScope,
  log: PermissionDecisionRecord[],
  now: () => Date = () => new Date(),
): PermissionCallback {
  return async (request) => {
    let outcome: PermissionOutcome;
    try {
      outcome = await decidePermission(request, scope);
    } catch (error) {
      // Never let a policy bug turn into an approval.
      const message = error instanceof Error ? error.message : String(error);
      outcome = reject(request, `policy evaluation failed: ${message}`);
    }
    log.push({ at: now().toISOString(), ...outcome.record });
    return outcome.result;
  };
}

export const WRITING_TOOLS: ReadonlySet<string> = new Set(["create", "edit"]);

function pathArgument(args: unknown): string | null {
  if (typeof args !== "object" || args === null) return null;
  const value = (args as { path?: unknown }).path;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The paths `create` and `edit` reported writing outside the workspace, as the model named them,
 * each once. The runtime asks no permission for writes into its own session folder, so the
 * callback above never sees them and the tool events are the only record. A write that failed
 * is not listed, and a path that cannot be shown to lie inside the workspace is listed.
 */
export async function writesOutsideWorkspace(
  events: readonly ToolEventRecord[],
  workspaceDir: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const event of events) {
    if (!WRITING_TOOLS.has(event.tool) || event.success !== true) continue;
    const target = pathArgument(event.arguments);
    if (target === null || found.includes(target)) continue;
    const inside = await insideAny([workspaceDir], workspaceDir, target).catch(() => false);
    if (!inside) found.push(target);
  }
  return found;
}
