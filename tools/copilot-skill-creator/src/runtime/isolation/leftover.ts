import { errorMessage, SkillforgeError } from "../../utils/errors.ts";
import type { CleanupReport } from "../copilot/types.ts";

/** Where a leftover was found when it was found before any trial ran. */
export const CHECK_SOURCE = "the runtime check before the run";

/** A temporary workspace that could not be removed, and why. */
export interface SandboxLeft {
  dir: string;
  reason: string;
}

/** What a process that is being cut short did about the workspaces it had made and not yet removed. */
export interface SandboxSweep {
  removed: string[];
  failed: SandboxLeft[];
}

/**
 * Something a run could not clean up: a runtime that may still be running, a temporary workspace
 * that is still on disk, or both. Neither changes what a trial measured, but both go on costing
 * the person something, so they are told, with the folder's real path (it is shown on the screen
 * only; no artifact ever holds it).
 */
export interface Leftover {
  /** What was running, in the words the progress lines use, such as "t-pos, with skill, trial 1". */
  source: string;
  /** True when the runtime was not confirmed stopped. */
  runtimeNotStopped: boolean;
  /** The workspace folder that could not be removed, or null when it was removed. */
  sandboxDir: string | null;
  /** Why, as the errors said: the runtime's first, then the workspace's. */
  reasons: string[];
}

/** What a finished run or check could not clean up; leave out what is not the case. */
export interface LeftoverFacts {
  runtime?: CleanupReport | null;
  sandbox?: SandboxLeft | null;
}

/** The leftover, or null when everything was cleaned up. A runtime that never started leaves nothing. */
export function leftoverOf(source: string, found: LeftoverFacts): Leftover | null {
  const runtimeErrors = found.runtime?.stopped === false ? found.runtime.errors : null;
  const sandbox = found.sandbox ?? null;
  if (runtimeErrors === null && sandbox === null) return null;
  return {
    source,
    runtimeNotStopped: runtimeErrors !== null,
    sandboxDir: sandbox?.dir ?? null,
    reasons: [...(runtimeErrors ?? []), ...(sandbox ? [sandbox.reason] : [])],
  };
}

/** Removes a prepared workspace, and says why not when it could not be; it never throws. */
export async function tryCleanup(prepared: {
  sandboxDir: string;
  cleanup(): Promise<void>;
}): Promise<SandboxLeft | null> {
  try {
    await prepared.cleanup();
    return null;
  } catch (error) {
    return { dir: prepared.sandboxDir, reason: errorMessage(error) };
  }
}

/** The run record's note about a runtime that was not confirmed stopped, or null. */
export function runtimeLeftNote(cleanup: CleanupReport): string | null {
  if (cleanup.stopped !== false) return null;
  const why = cleanup.errors.length > 0 ? ` (${cleanup.errors.join("; ")})` : "";
  return `The runtime was not confirmed stopped, so a copilot process may still be running${why}.`;
}

/** The leftover as one warning for the person at the terminal, with what to do about it. */
export function describeLeftover(leftover: Leftover): string {
  const what: string[] = [];
  const todo: string[] = [];
  if (leftover.runtimeNotStopped) {
    what.push("a copilot process may still be running");
    todo.push(
      "Check Task Manager for a leftover copilot-runtime process and end it if one remains.",
    );
  }
  if (leftover.sandboxDir !== null) {
    what.push(`its temporary workspace ${leftover.sandboxDir} could not be removed`);
    todo.push("Delete that folder once nothing is using it.");
  }
  const why = leftover.reasons.length > 0 ? ` (${leftover.reasons.join("; ")})` : "";
  return `Leftover from ${leftover.source}: ${what.join(", and ")}${why}. ${todo.join(" ")}`;
}

/** The leftovers as lines to add after a message, each on a line of its own. */
export function leftoverLines(leftovers: readonly Leftover[]): string {
  return leftovers.map((leftover) => `\n${describeLeftover(leftover)}`).join("");
}

/** The failure with what it left behind told after it; its code, details and cause are kept. */
export function withLeftovers(error: unknown, leftovers: readonly Leftover[]): unknown {
  if (leftovers.length === 0) return error;
  const first = error instanceof SkillforgeError ? error : null;
  return new SkillforgeError(
    first?.code ?? "INTERNAL",
    `${errorMessage(error)}${leftoverLines(leftovers)}`,
    { ...(first?.details ? { details: first.details } : {}), cause: error },
  );
}
