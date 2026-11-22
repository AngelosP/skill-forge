import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type InterruptSignal, installInterrupt } from "../../src/cli/interrupt.ts";
import type { SandboxSweep } from "../../src/runtime/isolation/leftover.ts";

const SIGNALS: readonly InterruptSignal[] = ["SIGINT", "SIGBREAK", "SIGHUP", "SIGTERM"];

// 128 plus the signal's number, which is what a shell reports for a process that a signal ended.
const EXIT_CODE: Record<InterruptSignal, number> = {
  SIGINT: 130,
  SIGBREAK: 149,
  SIGHUP: 129,
  SIGTERM: 143,
};

// Windows ends a process about ten seconds after its console is closed, so a closed terminal gets
// less time to stop than anything a person can still watch.
const WAIT_MS: Record<InterruptSignal, number> = {
  SIGINT: 30_000,
  SIGBREAK: 30_000,
  SIGHUP: 8_000,
  SIGTERM: 30_000,
};

const NOTHING_REMOVED: SandboxSweep = { removed: [], failed: [] };

interface Rig {
  source: EventEmitter;
  interrupt: ReturnType<typeof installInterrupt>;
  state: { written: string[]; exits: number[]; sweeps: number };
  output(): string;
}

function rig(options: { sweep?: () => SandboxSweep; write?: (text: string) => void } = {}): Rig {
  const source = new EventEmitter();
  const state = { written: [] as string[], exits: [] as number[], sweeps: 0 };
  const interrupt = installInterrupt({
    source,
    write: options.write ?? ((text) => void state.written.push(text)),
    exit: (code) => void state.exits.push(code),
    sweep: () => {
      state.sweeps += 1;
      return (options.sweep ?? (() => NOTHING_REMOVED))();
    },
  });
  return { source, interrupt, state, output: () => state.written.join("") };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("installInterrupt", () => {
  it("listens for every signal that asks a program to stop", () => {
    const { source } = rig();
    for (const name of SIGNALS) expect(source.listenerCount(name), name).toBe(1);
  });

  it("does nothing until a signal arrives", () => {
    const { interrupt, state } = rig();
    expect(interrupt.signal.aborted).toBe(false);
    expect(state).toEqual({ written: [], exits: [], sweeps: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("the first signal", () => {
    it.each(SIGNALS)("%s cancels the work once and says so without quitting", (name) => {
      const { source, interrupt, state, output } = rig();
      source.emit(name);

      expect(interrupt.signal.aborted).toBe(true);
      expect(state.written).toHaveLength(1);
      expect(output()).toContain("Stopping:");
      expect(state.exits).toEqual([]);
      expect(state.sweeps).toBe(0);
    });

    it.each(["SIGINT", "SIGBREAK"] as const)("%s tells the person how to quit at once", (name) => {
      const { source, output } = rig();
      source.emit(name);
      expect(output()).toContain("Press Ctrl-C again to quit at once.");
    });

    it("tells a closed terminal and a request to terminate apart, and does not ask for a keypress", () => {
      const closed = rig();
      closed.source.emit("SIGHUP");
      expect(closed.output()).toContain("The terminal was closed.");
      expect(closed.output()).not.toContain("Press");

      const asked = rig();
      asked.source.emit("SIGTERM");
      expect(asked.output()).toContain("Asked to terminate.");
      expect(asked.output()).not.toContain("Press");
    });
  });

  describe("a second signal", () => {
    it.each(SIGNALS)(
      "%s quits at once with its own exit code, after removing the temporary workspaces",
      (second) => {
        const { source, state, output } = rig();
        source.emit("SIGINT");
        source.emit(second);

        expect(state.exits).toEqual([EXIT_CODE[second]]);
        expect(state.sweeps).toBe(1);
        expect(output()).toContain("Quitting at once.");
      },
    );

    it("is not needed from the same kind of signal: a closed terminal after Ctrl-C quits too", () => {
      const { source, state } = rig();
      source.emit("SIGHUP");
      source.emit("SIGINT");
      expect(state.exits).toEqual([130]);
    });

    it("is followed by nothing: a third signal quits no second time", () => {
      const { source, state } = rig();
      source.emit("SIGINT");
      source.emit("SIGINT");
      source.emit("SIGHUP");
      source.emit("SIGINT");

      expect(state.exits).toEqual([130]);
      expect(state.sweeps).toBe(1);
    });

    it("says how many temporary workspaces it removed", () => {
      const two = rig({ sweep: () => ({ removed: ["C:\\t\\a1", "C:\\t\\b2"], failed: [] }) });
      two.source.emit("SIGINT");
      two.source.emit("SIGINT");
      expect(two.output()).toContain("Removed 2 temporary workspaces.");

      const one = rig({ sweep: () => ({ removed: ["C:\\t\\a1"], failed: [] }) });
      one.source.emit("SIGINT");
      one.source.emit("SIGINT");
      expect(one.output()).toContain("Removed 1 temporary workspace.");
      expect(one.output()).not.toContain("1 temporary workspaces");
    });

    it("names a workspace it could not remove, why, and that the person must delete it", () => {
      const { source, output } = rig({
        sweep: () => ({
          removed: ["C:\\t\\a1"],
          failed: [{ dir: "C:\\t\\b2", reason: "EBUSY: resource busy or locked" }],
        }),
      });
      source.emit("SIGINT");
      source.emit("SIGINT");

      expect(output()).toContain("Removed 1 temporary workspace.");
      expect(output()).toContain("C:\\t\\b2");
      expect(output()).toContain("EBUSY: resource busy or locked");
      expect(output()).toContain("Delete it yourself.");
    });

    it("says nothing about workspaces when there were none", () => {
      const { source, output } = rig();
      source.emit("SIGINT");
      source.emit("SIGINT");
      expect(output()).toContain("Quitting at once.");
      expect(output()).not.toContain("workspace");
    });

    it("still quits, and says why nothing was removed, when the removal itself throws", () => {
      const { source, state, output } = rig({
        sweep: () => {
          throw new Error("the sweep fell over");
        },
      });
      source.emit("SIGINT");
      source.emit("SIGINT");

      expect(state.exits).toEqual([130]);
      expect(output()).toContain("Could not remove the temporary workspaces: the sweep fell over");
    });
  });

  // In production `exit` never returns, so whatever is not done before it is never done.
  it.each([
    ["a second signal", (source: EventEmitter) => source.emit("SIGINT")],
    ["the wait running out", () => vi.advanceTimersByTime(WAIT_MS.SIGINT)],
  ] as const)("on %s, removes the workspaces and says so before it ends the process", (_, next) => {
    const log: string[] = [];
    const source = new EventEmitter();
    installInterrupt({
      source,
      write: (text) => void log.push(`write ${text.trim()}`),
      exit: (code) => void log.push(`exit ${code}`),
      sweep: () => {
        log.push("sweep");
        return { removed: ["C:\\t\\a1"], failed: [] };
      },
    });
    source.emit("SIGINT");
    next(source);

    expect(log).toContain("sweep");
    expect(log).toContain("write Removed 1 temporary workspace.");
    expect(log.at(-1)).toBe("exit 130");
  });

  describe("when stopping takes too long", () => {
    it.each(SIGNALS)(
      "%s quits on its own, and removes the workspaces, when time runs out",
      (name) => {
        const { source, state, output } = rig();
        source.emit(name);

        vi.advanceTimersByTime(WAIT_MS[name] - 1);
        expect(state.exits, "one millisecond early").toEqual([]);
        expect(state.sweeps).toBe(0);

        vi.advanceTimersByTime(1);
        expect(state.exits).toEqual([EXIT_CODE[name]]);
        expect(state.sweeps).toBe(1);
        expect(output()).toContain(`taking longer than ${WAIT_MS[name] / 1000} s`);
        expect(output()).toContain("Quitting now.");
      },
    );

    it("does not start waiting before the first signal", () => {
      rig();
      vi.advanceTimersByTime(120_000);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("is over once a second signal has quit: nothing happens later", () => {
      const { source, state } = rig();
      source.emit("SIGINT");
      source.emit("SIGINT");
      expect(vi.getTimerCount()).toBe(0);

      vi.advanceTimersByTime(120_000);
      expect(state.exits).toEqual([130]);
      expect(state.sweeps).toBe(1);
    });
  });

  describe("dispose", () => {
    it("stops listening when no signal has arrived", () => {
      const { source, interrupt } = rig();
      interrupt.dispose();
      for (const name of SIGNALS) expect(source.listenerCount(name), name).toBe(0);
    });

    it("ends the wait and stops listening once the command has returned", () => {
      const { source, interrupt, state } = rig();
      source.emit("SIGINT");
      interrupt.dispose();

      vi.advanceTimersByTime(120_000);
      expect(state.exits).toEqual([]);
      expect(state.sweeps).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      for (const name of SIGNALS) expect(source.listenerCount(name), name).toBe(0);
    });

    it("removes only its own listeners", () => {
      const source = new EventEmitter();
      const theirs = (): void => undefined;
      source.on("SIGINT", theirs);
      const interrupt = installInterrupt({
        source,
        write: () => undefined,
        exit: () => undefined,
        sweep: () => NOTHING_REMOVED,
      });

      interrupt.dispose();

      expect(source.listeners("SIGINT")).toEqual([theirs]);
    });
  });

  it("accepts the real process object, and leaves it as it found it when disposed", () => {
    const counts = () => SIGNALS.map((name) => process.listenerCount(name));
    const before = counts();
    const interrupt = installInterrupt({
      source: process,
      write: () => undefined,
      exit: () => undefined,
      sweep: () => NOTHING_REMOVED,
    });

    expect(counts()).toEqual(before.map((count) => count + 1));
    interrupt.dispose();
    expect(counts()).toEqual(before);
  });

  it("still cancels, and still quits, when a message cannot be written", () => {
    const { source, interrupt, state } = rig({
      write: () => {
        throw new Error("EPIPE: the terminal is gone");
      },
    });

    expect(() => source.emit("SIGHUP")).not.toThrow();
    expect(interrupt.signal.aborted).toBe(true);
    expect(() => source.emit("SIGHUP")).not.toThrow();
    expect(state.exits).toEqual([129]);
    expect(state.sweeps).toBe(1);
  });
});
