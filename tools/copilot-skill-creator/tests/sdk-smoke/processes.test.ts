import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSdkPort } from "../../src/runtime/copilot/sdk-port.ts";
import { buildRuntimeEnv, resolveExtraPath } from "../../src/runtime/isolation/env.ts";
import { prepareRun, removeActiveSandboxesSync } from "../../src/runtime/isolation/workspace.ts";
import { leakedSince, listDescendants } from "./processes.ts";

/**
 * The live tests assert "no processes left behind". That is only meaningful if the helper can
 * actually see a process we started, including the real Copilot runtime. These checks need no
 * credentials and no model usage; they run with the live config because only it needs the helper.
 */
describe("process leak helper", () => {
  it("sees a child while it is alive, reports it as leaked, and stops once it has exited", async () => {
    const baseline = listDescendants();
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      stdio: "ignore",
    });
    try {
      expect(child.pid).toBeTypeOf("number");
      expect(listDescendants().map((p) => p.pid)).toContain(child.pid);
      const leaked = await leakedSince(baseline, 500);
      expect(leaked.map((p) => p.pid)).toContain(child.pid);
    } finally {
      child.kill();
    }
    await once(child, "exit");
    expect(await leakedSince(baseline, 10_000)).toEqual([]);
  }, 60_000);

  it("sees the real Copilot runtime process while a client is running, and none after stop()", async () => {
    const prepared = await prepareRun({});
    try {
      const { env } = buildRuntimeEnv({
        baseEnv: process.env,
        platform: process.platform,
        extraPath: resolveExtraPath(process.env, process.platform, existsSync),
      });
      const baseline = listDescendants();
      const port = createSdkPort({
        runtimeHomeDir: prepared.runtimeHomeDir,
        workingDirectory: prepared.workspaceDir,
        env,
      });
      await port.start();
      try {
        const known = new Set(baseline.map((p) => p.pid));
        const started = listDescendants().filter((p) => !known.has(p.pid));
        expect(started.length).toBeGreaterThan(0);
        console.log(
          `[live:process-self-check] runtime processes: ${started.map((p) => p.name).join(", ")}`,
        );
      } finally {
        await port.stop();
      }
      expect(await leakedSince(baseline, 10_000)).toEqual([]);
    } finally {
      await prepared.cleanup();
    }
  }, 120_000);

  it("a process that is cut short ends its running runtime at once and removes the sandbox", async () => {
    const prepared = await prepareRun({});
    const { env } = buildRuntimeEnv({
      baseEnv: process.env,
      platform: process.platform,
      extraPath: resolveExtraPath(process.env, process.platform, existsSync),
    });
    const baseline = listDescendants();
    const port = createSdkPort({
      runtimeHomeDir: prepared.runtimeHomeDir,
      workingDirectory: prepared.workspaceDir,
      env,
    });
    try {
      await port.start();
      const known = new Set(baseline.map((p) => p.pid));
      expect(listDescendants().filter((p) => !known.has(p.pid)).length).toBeGreaterThan(0);

      // What a second Ctrl-C does, with the runtime still working in the workspace.
      const started = Date.now();
      const sweep = removeActiveSandboxesSync();
      console.log(`[live:cut-short] sweep took ${Date.now() - started} ms`);

      expect(sweep).toEqual({ removed: [prepared.sandboxDir], failed: [] });
      expect(existsSync(prepared.sandboxDir)).toBe(false);
      expect(await leakedSince(baseline, 10_000)).toEqual([]);
    } finally {
      await port.forceStop().catch(() => undefined);
      await prepared.cleanup().catch(() => undefined);
    }
  }, 120_000);
});
