import { describe, expect, it, vi } from "vitest";
import type { CleanupReport } from "../../src/runtime/copilot/types.ts";
import {
  describeLeftover,
  type Leftover,
  leftoverLines,
  leftoverOf,
  runtimeLeftNote,
  tryCleanup,
  withLeftovers,
} from "../../src/runtime/isolation/leftover.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";

const cleanup = (patch: Partial<CleanupReport> = {}): CleanupReport => ({
  disconnected: true,
  sessionDeleted: true,
  stopped: true,
  forced: false,
  errors: [],
  ...patch,
});
const stuck = cleanup({ stopped: false, errors: ["stop: EPERM", "forceStop: EACCES"] });
const sandbox = { dir: "C:\\sb\\ab12cd34", reason: "EBUSY: resource busy" };
const SOURCE = "t-pos, with skill, trial 1";

describe("leftoverOf", () => {
  it.each([
    ["nothing was found", {}],
    [
      "the runtime stopped cleanly and the workspace is gone",
      { runtime: cleanup(), sandbox: null },
    ],
    ["no runtime was ever started", { runtime: cleanup({ stopped: null }) }],
    [
      "a force-stop did the job",
      { runtime: cleanup({ stopped: true, forced: true, errors: ["stop: late"] }) },
    ],
  ])("is null when %s", (_name, facts) => {
    expect(leftoverOf(SOURCE, facts)).toBeNull();
  });

  it("names a runtime that was not confirmed stopped, with the errors it gave", () => {
    expect(leftoverOf(SOURCE, { runtime: stuck })).toEqual({
      source: SOURCE,
      runtimeNotStopped: true,
      sandboxDir: null,
      reasons: ["stop: EPERM", "forceStop: EACCES"],
    });
  });

  it("names a workspace that could not be removed, with its folder and reason", () => {
    expect(leftoverOf(SOURCE, { runtime: cleanup(), sandbox })).toEqual({
      source: SOURCE,
      runtimeNotStopped: false,
      sandboxDir: sandbox.dir,
      reasons: [sandbox.reason],
    });
  });

  it("puts the runtime's reasons before the workspace's when both were left", () => {
    expect(leftoverOf(SOURCE, { runtime: stuck, sandbox })).toEqual({
      source: SOURCE,
      runtimeNotStopped: true,
      sandboxDir: sandbox.dir,
      reasons: ["stop: EPERM", "forceStop: EACCES", sandbox.reason],
    });
  });
});

describe("describeLeftover", () => {
  const of = (patch: Partial<Leftover>): Leftover => ({
    source: SOURCE,
    runtimeNotStopped: false,
    sandboxDir: null,
    reasons: [],
    ...patch,
  });

  it("says a copilot process may still be running, and what to do, for a runtime", () => {
    const text = describeLeftover(of({ runtimeNotStopped: true, reasons: ["stop: EPERM"] }));

    expect(text).toBe(
      `Leftover from ${SOURCE}: a copilot process may still be running (stop: EPERM). Check Task Manager for a leftover copilot-runtime process and end it if one remains.`,
    );
  });

  it("names the folder, and says to delete it, for a workspace", () => {
    const text = describeLeftover(of({ sandboxDir: sandbox.dir, reasons: [sandbox.reason] }));

    expect(text).toBe(
      `Leftover from ${SOURCE}: its temporary workspace ${sandbox.dir} could not be removed (${sandbox.reason}). Delete that folder once nothing is using it.`,
    );
    expect(text).not.toContain("Task Manager");
    expect(text).not.toContain("copilot process");
  });

  it("tells both, each with its own advice, when both were left", () => {
    const text = describeLeftover(
      of({ runtimeNotStopped: true, sandboxDir: sandbox.dir, reasons: ["a", "b"] }),
    );

    expect(text).toContain(
      `a copilot process may still be running, and its temporary workspace ${sandbox.dir} could not be removed (a; b).`,
    );
    expect(text).toContain("Check Task Manager");
    expect(text).toContain("Delete that folder");
  });

  it("leaves out the parentheses when nothing says why", () => {
    expect(describeLeftover(of({ runtimeNotStopped: true }))).not.toContain("()");
  });
});

describe("leftoverLines", () => {
  const first: Leftover = {
    source: "one",
    runtimeNotStopped: true,
    sandboxDir: null,
    reasons: [],
  };
  const second: Leftover = { ...first, source: "two" };

  it("is empty for none", () => {
    expect(leftoverLines([])).toBe("");
  });

  it("starts each on a line of its own, after whatever message it is added to", () => {
    expect(leftoverLines([first, second]).split("\n")).toEqual([
      "",
      describeLeftover(first),
      describeLeftover(second),
    ]);
  });
});

describe("withLeftovers", () => {
  const left: Leftover = {
    source: SOURCE,
    runtimeNotStopped: true,
    sandboxDir: null,
    reasons: [],
  };

  it("returns the very same error when nothing was left", () => {
    const error = new Error("boom");

    expect(withLeftovers(error, [])).toBe(error);
  });

  it("keeps a skillforge error's code, details and cause, and tells what was left after it", () => {
    const original = new SkillforgeError("NOT_FOUND", "Fixture not found.", {
      details: { evalId: "c1" },
    });

    const result = withLeftovers(original, [left]);

    expect(result).toBeInstanceOf(SkillforgeError);
    const error = result as SkillforgeError;
    expect(error.code).toBe("NOT_FOUND");
    expect(error.details).toEqual({ evalId: "c1" });
    expect(error.cause).toBe(original);
    expect(error.message).toBe(`Fixture not found.${leftoverLines([left])}`);
  });

  it("makes any other failure an internal one, and keeps its message", () => {
    const original = new Error("boom");

    const error = withLeftovers(original, [left]) as SkillforgeError;

    expect(error).toBeInstanceOf(SkillforgeError);
    expect(error.code).toBe("INTERNAL");
    expect(error.message).toBe(`boom${leftoverLines([left])}`);
    expect(error.cause).toBe(original);
  });
});

describe("runtimeLeftNote", () => {
  it.each([
    ["stopped", cleanup()],
    ["never started", cleanup({ stopped: null })],
    ["stopped by force", cleanup({ forced: true, errors: ["stop: late"] })],
  ])("is null when the runtime %s", (_name, report) => {
    expect(runtimeLeftNote(report)).toBeNull();
  });

  it("says a copilot process may still be running, with the errors", () => {
    expect(runtimeLeftNote(stuck)).toBe(
      "The runtime was not confirmed stopped, so a copilot process may still be running (stop: EPERM; forceStop: EACCES).",
    );
  });

  it("does not add an empty list of errors", () => {
    expect(runtimeLeftNote(cleanup({ stopped: false }))).toBe(
      "The runtime was not confirmed stopped, so a copilot process may still be running.",
    );
  });
});

describe("tryCleanup", () => {
  it("is null when the workspace was removed", async () => {
    const remove = vi.fn(async () => undefined);

    expect(await tryCleanup({ sandboxDir: sandbox.dir, cleanup: remove })).toBeNull();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("gives the folder and the reason, and does not throw, when it could not be removed", async () => {
    const remove = async () => {
      throw new Error(sandbox.reason);
    };

    expect(await tryCleanup({ sandboxDir: sandbox.dir, cleanup: remove })).toEqual(sandbox);
  });
});
