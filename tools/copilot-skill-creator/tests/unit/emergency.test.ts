import { afterEach, describe, expect, it } from "vitest";
import { registerEmergencyStop, stopRuntimesNow } from "../../src/runtime/emergency.ts";

afterEach(() => {
  stopRuntimesNow();
});

describe("stopping the runtimes at once", () => {
  it("asks every registered runtime to stop, once, and says how many it asked", () => {
    const calls: string[] = [];
    registerEmergencyStop(() => void calls.push("a"));
    registerEmergencyStop(() => void calls.push("b"));

    expect(stopRuntimesNow()).toBe(2);
    expect(calls).toEqual(["a", "b"]);

    expect(stopRuntimesNow()).toBe(0);
    expect(calls).toEqual(["a", "b"]);
  });

  it("does not ask a runtime that was unregistered because it had already stopped", () => {
    const calls: string[] = [];
    const release = registerEmergencyStop(() => void calls.push("stopped"));
    release();

    expect(stopRuntimesNow()).toBe(0);
    expect(calls).toEqual([]);
  });

  it("goes on with the others when asking one of them throws", () => {
    const calls: string[] = [];
    registerEmergencyStop(() => {
      throw new Error("already gone");
    });
    registerEmergencyStop(() => void calls.push("b"));

    expect(() => stopRuntimesNow()).not.toThrow();
    expect(calls).toEqual(["b"]);
  });
});
