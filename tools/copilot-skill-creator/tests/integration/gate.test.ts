import { readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { preflightGate } from "../../src/doctor/gate.ts";
import type { PreflightReport } from "../../src/runtime/copilot/types.ts";
import { CHECK_SOURCE } from "../../src/runtime/isolation/leftover.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import { failRemovalUnder } from "../support/fs-stub.ts";
import { preflightReport } from "../support/results.ts";
import { TempDirs } from "../support/tmp.ts";

const temps = new TempDirs();
let sandboxRoot: string;

beforeEach(async () => {
  sandboxRoot = path.join(await temps.make("gate"), "sb");
});

afterEach(async () => {
  await temps.cleanup();
});

const cleanup = (patch: Partial<PreflightReport["cleanup"]>): PreflightReport["cleanup"] => ({
  disconnected: true,
  sessionDeleted: true,
  stopped: true,
  forced: false,
  errors: [],
  ...patch,
});
const stuck = cleanup({
  stopped: false,
  errors: ["stop: EPERM: stop", "forceStop: EPERM: cannot terminate"],
});

/** The gate, over a runner whose check returns `outcome`, or throws it. */
function gate(outcome: PreflightReport | Error) {
  const runner = {
    preflight: async () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
  return preflightGate({ runner }, sandboxRoot, "claude-haiku-4.5", undefined);
}

async function rejection(promise: Promise<unknown>): Promise<SkillforgeError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("Expected the promise to reject.");
}

describe("preflightGate: what the check leaves behind", () => {
  it("reports nothing when the runtime stopped and the workspace was removed", async () => {
    const result = await gate(preflightReport());

    expect(result.leftovers).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(await readdir(sandboxRoot)).toEqual([]);
  });

  it("reports nothing when no runtime was ever started", async () => {
    const result = await gate(
      preflightReport({
        cleanup: cleanup({ stopped: null, disconnected: false, sessionDeleted: false }),
      }),
    );

    expect(result.leftovers).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("warns, without calling it a leftover, when the runtime had to be force-stopped", async () => {
    const result = await gate(
      preflightReport({ cleanup: cleanup({ forced: true, errors: ["stop: late"] }) }),
    );

    expect(result.leftovers).toEqual([]);
    expect(result.warnings).toEqual([
      "Runtime shutdown: The runtime had to be force-stopped. stop: late",
    ]);
  });

  it("tells a runtime that would not stop once, as a leftover, and not again as a warning", async () => {
    const result = await gate(preflightReport({ cleanup: stuck }));

    expect(result.leftovers).toEqual([
      {
        source: CHECK_SOURCE,
        runtimeNotStopped: true,
        sandboxDir: null,
        reasons: stuck.errors,
      },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("names a workspace that could not be removed by its folder, and still returns the report", async () => {
    const locked = failRemovalUnder(await canonicalize(sandboxRoot));
    try {
      const result = await gate(preflightReport());

      const [folder] = locked.attempts;
      expect(folder).toBeDefined();
      expect(result.report.runtime.state).toBe("ok");
      expect(result.leftovers).toHaveLength(1);
      expect(result.leftovers[0]).toMatchObject({
        source: CHECK_SOURCE,
        runtimeNotStopped: false,
        sandboxDir: folder,
      });
      expect(result.leftovers[0]?.reasons.join(" ")).toContain("EBUSY");
    } finally {
      locked.restore();
    }
  });

  it("keeps a failing step's code and tells what was left after its message", async () => {
    const error = await rejection(
      gate(
        preflightReport({
          auth: { state: "ok", value: { isAuthenticated: false, authType: null } },
          cleanup: stuck,
        }),
      ),
    );

    expect(error.code).toBe("AUTH_MISSING");
    expect(error.message).toContain("no one is signed in");
    expect(error.message).toMatch(
      /\nLeftover from the runtime check before the run: a copilot process may still be running/,
    );
  });

  it("keeps a crash's code and tells what was left after its message", async () => {
    const locked = failRemovalUnder(await canonicalize(sandboxRoot));
    try {
      const error = await rejection(gate(new SkillforgeError("SDK_ERROR", "The check crashed.")));

      expect(error.code).toBe("SDK_ERROR");
      expect(error.message).toMatch(/^The check crashed\.\nLeftover from the runtime check/);
      expect(error.message).toContain(String(locked.attempts[0]));
    } finally {
      locked.restore();
    }
  });

  it("raises a crash as it is when nothing was left", async () => {
    const crash = new SkillforgeError("SDK_ERROR", "The check crashed.");

    await expect(gate(crash)).rejects.toBe(crash);
    expect(await readdir(sandboxRoot)).toEqual([]);
  });
});
