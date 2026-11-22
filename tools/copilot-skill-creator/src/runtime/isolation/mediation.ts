import { oneLine, plural } from "../../utils/text.ts";
import type {
  MediationPlace,
  MediationReport,
  ToolEventRecord,
  UnmediatedCall,
} from "../copilot/types.ts";
import { insideAny, WRITING_TOOLS } from "./permissions.ts";

/**
 * The tools that read or write files. The permission callback is the only gate skillforge
 * installs, and the runtime asks it before one of these touches a file, with one exception: its
 * own session folder. This module finds the calls that went through without being asked.
 */
const FILE_TOOLS: ReadonlySet<string> = new Set(["view", "glob", "grep", "create", "edit"]);

/** The most calls a report lists; its counts always cover every call. */
export const MAX_LISTED_CALLS = 20;

const MAX_SHOWN_PATH = 200;

export interface MediationScope {
  workspaceDir: string;
  /** Places a read, but never a write, would have been approved. */
  readOnlyRoots: readonly string[];
  /** `<runtime home>/session-state`, the runtime's own folder, which it never asks about. */
  sessionStateDir: string;
}

export function emptyMediation(): MediationReport {
  return {
    fileCalls: 0,
    mediated: 0,
    unmediated: { sessionFolder: 0, inScope: 0, outside: 0 },
    sessionFolderWrites: 0,
    calls: [],
  };
}

const NOT_ASKED_ORDER: Record<MediationPlace, number> = {
  outside: 0,
  "session-folder": 1,
  "in-scope": 2,
};

/** Listing order: where it went, what matters most first, then writes ahead of reads. */
function listingRank(call: UnmediatedCall): number {
  return NOT_ASKED_ORDER[call.place] * 2 + (WRITING_TOOLS.has(call.tool) ? 0 : 1);
}

const unset = (value: unknown): boolean => value === undefined || value === null || value === "";

/** The paths a call names, in `path` and in `paths` (one path or a list). */
function targetsOf(args: unknown): unknown[] {
  if (typeof args !== "object" || args === null) return [];
  const { path: single, paths } = args as { path?: unknown; paths?: unknown };
  const named = Array.isArray(paths) ? paths : [paths];
  return [single, ...named].filter((target) => !unset(target));
}

function show(target: unknown): string {
  let text: string;
  try {
    text = typeof target === "string" ? target : (JSON.stringify(target) ?? String(target));
  } catch {
    text = String(target);
  }
  return oneLine(text, MAX_SHOWN_PATH);
}

/** Where one named path went. A path that cannot be shown to be somewhere is outside. */
async function placeOfTarget(
  tool: string,
  target: unknown,
  scope: MediationScope,
): Promise<MediationPlace> {
  if (typeof target !== "string") return "outside";
  const allowed = WRITING_TOOLS.has(tool)
    ? [scope.workspaceDir]
    : [scope.workspaceDir, ...scope.readOnlyRoots];
  if (await insideAny(allowed, scope.workspaceDir, target).catch(() => false)) return "in-scope";
  if (await insideAny([scope.sessionStateDir], scope.workspaceDir, target).catch(() => false)) {
    return "session-folder";
  }
  return "outside";
}

const SEVERITY: Record<MediationPlace, number> = {
  "in-scope": 0,
  "session-folder": 1,
  outside: 2,
};

/** The worst place among the paths a call named, with the first path that put it there. */
async function assessCall(event: ToolEventRecord, scope: MediationScope): Promise<UnmediatedCall> {
  const [first, ...others] = targetsOf(event.arguments);
  if (first === undefined) return { tool: event.tool, place: "in-scope", path: "" };
  let worst: { place: MediationPlace; target: unknown } = {
    place: await placeOfTarget(event.tool, first, scope),
    target: first,
  };
  for (const target of others) {
    const place = await placeOfTarget(event.tool, target, scope);
    if (SEVERITY[place] > SEVERITY[worst.place]) worst = { place, target };
  }
  return { tool: event.tool, place: worst.place, path: show(worst.target) };
}

const NAMED_OUTSIDE_CALLS = 3;

/**
 * Says that the policy was not asked about calls that ran outside the allowed folders: the first
 * few by name, the rest counted. `showPath` lets a caller shorten the paths it names.
 */
export function describeOutsideCalls(
  mediation: Pick<MediationReport, "unmediated" | "calls">,
  showPath: (target: string) => string = (target) => target,
): string {
  const total = mediation.unmediated.outside;
  const named = mediation.calls
    .filter((call) => call.place === "outside")
    .slice(0, NAMED_OUTSIDE_CALLS);
  const rest = total - named.length;
  const calls = named.map((call) => `${call.tool} ${showPath(call.path)}`).join("; ");
  return `the permission policy was not asked about ${plural(total, "file-tool call")} that ran outside the allowed folders: ${calls}${rest > 0 ? ` (and ${rest} more)` : ""}`;
}

/**
 * Checks every successful file-tool call against the permission requests the runtime made. A
 * call whose id is in `askedAbout` was decided by the policy, so it is only counted; any other
 * call ran unchecked and is placed by where it went. A call that failed never touched a file,
 * and a call that never finished is not known to have, so neither is counted.
 */
export async function assessMediation(
  toolEvents: readonly ToolEventRecord[],
  askedAbout: ReadonlySet<string>,
  scope: MediationScope,
): Promise<MediationReport> {
  const report = emptyMediation();
  const unchecked: UnmediatedCall[] = [];
  for (const event of toolEvents) {
    if (!FILE_TOOLS.has(event.tool) || event.success !== true) continue;
    report.fileCalls += 1;
    if (askedAbout.has(event.toolCallId)) {
      report.mediated += 1;
      continue;
    }
    const call = await assessCall(event, scope);
    unchecked.push(call);
    if (call.place === "outside") report.unmediated.outside += 1;
    else if (call.place === "in-scope") report.unmediated.inScope += 1;
    else {
      report.unmediated.sessionFolder += 1;
      if (WRITING_TOOLS.has(call.tool)) report.sessionFolderWrites += 1;
    }
  }
  report.calls = unchecked
    .sort((a, b) => listingRank(a) - listingRank(b))
    .slice(0, MAX_LISTED_CALLS);
  return report;
}
