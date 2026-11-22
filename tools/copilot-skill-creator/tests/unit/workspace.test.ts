import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerEmergencyStop } from "../../src/runtime/emergency.ts";
import type { SandboxSweep } from "../../src/runtime/isolation/leftover.ts";
import {
  activeSandboxDirs,
  assertSafeSandboxRoot,
  collectOutputs,
  deletedFixtureFiles,
  MAX_OUTPUT_FILE_BYTES,
  prepareRun,
  removeActiveSandboxesSync,
} from "../../src/runtime/isolation/workspace.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import {
  failRemovalUnder,
  recordRealpathCalls,
  stubFsPromises,
  stubFsSync,
} from "../support/fs-stub.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temps = new TempDirs();
let root: string;

beforeEach(async () => {
  root = await temps.make("ws");
});

afterEach(async () => {
  removeActiveSandboxesSync();
  await temps.cleanup();
});

async function exists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false,
  );
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof SkillforgeError) return error.code;
    throw error;
  }
  return "none";
}

describe("assertSafeSandboxRoot", () => {
  it("refuses a filesystem root", async () => {
    expect(await codeOf(assertSafeSandboxRoot(path.parse(root).root))).toBe("UNSAFE_WORKSPACE");
  });

  it("refuses the home directory and any parent of it, but allows a folder inside it", async () => {
    const home = path.join(root, "home");
    await mkdir(path.join(home, "sandboxes"), { recursive: true });
    expect(await codeOf(assertSafeSandboxRoot(home, home))).toBe("UNSAFE_WORKSPACE");
    expect(await codeOf(assertSafeSandboxRoot(root, home))).toBe("UNSAFE_WORKSPACE");
    expect(await codeOf(assertSafeSandboxRoot(path.join(home, "sandboxes"), home))).toBe("none");
  });

  it("allows an unrelated directory", async () => {
    const other = path.join(root, "elsewhere");
    await mkdir(other);
    expect(await codeOf(assertSafeSandboxRoot(other, path.join(root, "home")))).toBe("none");
  });

  it.skipIf(process.platform !== "win32")(
    "allows a local folder written with the extended-length prefix",
    async () => {
      const other = path.join(root, "elsewhere");
      await mkdir(other);
      const extended = `\\\\?\\${other}`;
      expect(await codeOf(assertSafeSandboxRoot(extended, path.join(root, "home")))).toBe("none");
    },
  );

  it.skipIf(process.platform !== "win32")(
    "refuses a network or device path without asking the file system about it",
    async () => {
      const realpaths = recordRealpathCalls();
      try {
        for (const target of [
          "\\\\host.invalid\\share\\sandboxes",
          "\\\\?\\UNC\\host.invalid\\share\\sandboxes",
          "\\\\.\\pipe\\skillforge",
        ]) {
          expect(await codeOf(assertSafeSandboxRoot(target)), target).toBe("UNSAFE_WORKSPACE");
        }
        expect(realpaths.calls.filter((call) => /^[\\/]{2}/.test(call))).toEqual([]);
      } finally {
        realpaths.restore();
      }
    },
  );
});

describe("prepareRun", () => {
  it("creates short sibling workspace and home directories", async () => {
    const run = await prepareRun({ sandboxRoot: path.join(root, "sb") });
    try {
      expect(path.dirname(run.workspaceDir)).toBe(run.sandboxDir);
      expect(path.dirname(run.runtimeHomeDir)).toBe(run.sandboxDir);
      expect(path.basename(run.sandboxDir)).toMatch(/^[0-9a-f]{8}$/);
      expect(await readdir(run.workspaceDir)).toEqual([]);
      expect(run.fixture).toEqual({ sha256: null, files: [] });
    } finally {
      await run.cleanup();
    }
  });

  it("gives every run its own sandbox", async () => {
    const a = await prepareRun({ sandboxRoot: path.join(root, "sb") });
    const b = await prepareRun({ sandboxRoot: path.join(root, "sb") });
    try {
      expect(a.sandboxDir).not.toBe(b.sandboxDir);
    } finally {
      await a.cleanup();
      await b.cleanup();
    }
  });

  it("stages a directory fixture and reports the same hash as the source", async () => {
    const fixture = path.join(root, "fixture ü");
    await writeTree(fixture, { "a.csv": "1,2\n", "nested/b.txt": "hello" });
    const source = await hashTree(fixture);
    const run = await prepareRun({ sandboxRoot: path.join(root, "sb"), fixturePath: fixture });
    try {
      expect(run.fixture.sha256).toBe(source.sha256);
      expect(run.fixture.files.map((f) => f.relativePath)).toEqual(["a.csv", "nested/b.txt"]);
      expect(await readFile(path.join(run.workspaceDir, "nested", "b.txt"), "utf8")).toBe("hello");
      expect((await hashTree(run.workspaceDir)).sha256).toBe(source.sha256);
    } finally {
      await run.cleanup();
    }
  });

  it("stages a single-file fixture at the workspace root", async () => {
    const file = path.join(root, "inventory.csv");
    await writeFile(file, "sku,qty\n");
    const run = await prepareRun({ sandboxRoot: path.join(root, "sb"), fixturePath: file });
    try {
      expect(await readdir(run.workspaceDir)).toEqual(["inventory.csv"]);
      expect(run.fixture.files).toHaveLength(1);
    } finally {
      await run.cleanup();
    }
  });

  it("removes the sandbox when the fixture is missing", async () => {
    const sandboxRoot = path.join(root, "sb");
    const code = await codeOf(prepareRun({ sandboxRoot, fixturePath: path.join(root, "nope") }));
    expect(code).toBe("NOT_FOUND");
    expect(await readdir(sandboxRoot)).toEqual([]);
  });

  it("refuses a fixture containing a junction and leaves nothing behind", async () => {
    const fixture = path.join(root, "fx");
    const target = path.join(root, "target");
    await writeTree(fixture, { "a.txt": "a" });
    await writeTree(target, { "b.txt": "b" });
    expect(await tryLinkDir(target, path.join(fixture, "link"), "junction")).toBe(true);
    const sandboxRoot = path.join(root, "sb");
    expect(await codeOf(prepareRun({ sandboxRoot, fixturePath: fixture }))).toBe("LINK_REFUSED");
    expect(await readdir(sandboxRoot)).toEqual([]);
  });

  it("removes the sandbox when its home folder cannot be created", async () => {
    const sandboxRoot = path.join(root, "sb");
    const restore = stubFsPromises("mkdir", (original) => async (target, ...rest) => {
      if (path.basename(String(target)) === "home") {
        throw Object.assign(new Error("EACCES: the home folder was refused"), { code: "EACCES" });
      }
      return original(target, ...rest);
    });
    try {
      await expect(prepareRun({ sandboxRoot })).rejects.toThrow("the home folder was refused");
    } finally {
      restore();
    }

    expect(await readdir(sandboxRoot)).toEqual([]);
  });

  it("cleanup deletes the sandbox unless asked to keep it", async () => {
    const removed = await prepareRun({ sandboxRoot: path.join(root, "sb") });
    await removed.cleanup();
    expect(await exists(removed.sandboxDir)).toBe(false);
    const kept = await prepareRun({ sandboxRoot: path.join(root, "sb"), keep: true });
    await kept.cleanup();
    expect(await exists(kept.sandboxDir)).toBe(true);
  });

  describe("when the half-made sandbox cannot be removed after a failure", () => {
    async function failure(prepare: () => Promise<unknown>): Promise<SkillforgeError> {
      try {
        await prepare();
      } catch (error) {
        if (error instanceof SkillforgeError) return error;
        throw new Error(`the failure was not a SkillforgeError: ${String(error)}`, {
          cause: error,
        });
      }
      throw new Error("expected prepareRun to be rejected");
    }

    it("keeps the real reason, says what is left, and names the folder", async () => {
      const sandboxRoot = path.join(root, "sb");
      const locked = failRemovalUnder(await canonicalize(sandboxRoot));
      try {
        const error = await failure(() =>
          prepareRun({ sandboxRoot, fixturePath: path.join(root, "nope") }),
        );

        expect(error.code).toBe("NOT_FOUND");
        expect(error.message).toContain("Fixture not found");
        expect(error.message).toContain("could not be removed either");
        expect(error.message).toContain("EBUSY");
        const folder = error.details?.leftoverSandbox;
        expect(folder).toEqual(expect.any(String));
        expect(locked.attempts).toEqual([folder]);
        expect(path.dirname(String(folder))).toBe(await canonicalize(sandboxRoot));
        expect((error.cause as Error).message).toContain("Fixture not found");
      } finally {
        locked.restore();
      }
    });

    it("says it was an internal failure when the first one was not one of ours", async () => {
      const sandboxRoot = path.join(root, "sb");
      const refuseHome = stubFsPromises("mkdir", (original) => async (target, ...rest) => {
        if (path.basename(String(target)) === "home") {
          throw Object.assign(new Error("EACCES: the home folder was refused"), {
            code: "EACCES",
          });
        }
        return original(target, ...rest);
      });
      const locked = failRemovalUnder(await canonicalize(sandboxRoot));
      try {
        const error = await failure(() => prepareRun({ sandboxRoot }));

        expect(error.code).toBe("INTERNAL");
        expect(error.message).toContain("the home folder was refused");
        expect(error.message).toContain("could not be removed either");
        expect(error.details?.leftoverSandbox).toEqual(expect.any(String));
      } finally {
        locked.restore();
        refuseHome();
      }
    });

    it("rethrows the original error untouched when the removal works", async () => {
      const sandboxRoot = path.join(root, "sb");

      const error = await failure(() =>
        prepareRun({ sandboxRoot, fixturePath: path.join(root, "nope") }),
      );

      expect(error.code).toBe("NOT_FOUND");
      expect(error.message).not.toContain("could not be removed");
      expect(error.details).toBeUndefined();
      expect(await readdir(sandboxRoot)).toEqual([]);
    });
  });

  it("refuses an unsafe sandbox root", async () => {
    expect(await codeOf(prepareRun({ sandboxRoot: path.parse(root).root }))).toBe(
      "UNSAFE_WORKSPACE",
    );
  });
});

describe("the sandboxes this process has made and not yet removed", () => {
  const sandboxRoot = () => path.join(root, "sb");

  it("lists a sandbox from the moment it is made until it is cleaned up", async () => {
    const run = await prepareRun({ sandboxRoot: sandboxRoot() });
    expect(activeSandboxDirs()).toEqual([run.sandboxDir]);

    await run.cleanup();
    expect(activeSandboxDirs()).toEqual([]);
  });

  it("does not list a sandbox that was asked to be kept, and does not remove it", async () => {
    const kept = await prepareRun({ sandboxRoot: sandboxRoot(), keep: true });
    expect(activeSandboxDirs()).toEqual([]);

    expect(removeActiveSandboxesSync()).toEqual({ removed: [], failed: [] });
    expect(await exists(kept.sandboxDir)).toBe(true);
  });

  it("stops listing a half-made sandbox once a failed setup has removed it", async () => {
    const code = await codeOf(
      prepareRun({ sandboxRoot: sandboxRoot(), fixturePath: path.join(root, "nope") }),
    );
    expect(code).toBe("NOT_FOUND");
    expect(activeSandboxDirs()).toEqual([]);
  });

  it("goes on listing a sandbox whose cleanup failed, because it is still on disk", async () => {
    const run = await prepareRun({ sandboxRoot: sandboxRoot() });
    const locked = failRemovalUnder(await canonicalize(sandboxRoot()));
    try {
      await expect(run.cleanup()).rejects.toThrow("EBUSY");
    } finally {
      locked.restore();
    }

    expect(activeSandboxDirs()).toEqual([run.sandboxDir]);
  });

  it("goes on listing the half-made sandbox of a failed setup that could not remove it", async () => {
    const locked = failRemovalUnder(await canonicalize(sandboxRoot()));
    let error: unknown;
    try {
      error = await prepareRun({
        sandboxRoot: sandboxRoot(),
        fixturePath: path.join(root, "nope"),
      }).catch((caught: unknown) => caught);
    } finally {
      locked.restore();
    }

    const folder = error instanceof SkillforgeError ? error.details?.leftoverSandbox : undefined;
    expect(folder).toEqual(expect.any(String));
    expect(activeSandboxDirs()).toEqual([folder]);
  });

  it("removes the sandboxes it lists, and nothing else", async () => {
    const fixture = path.join(root, "fx");
    await writeTree(fixture, { "a.txt": "a", "deep/b.txt": "b" });
    const a = await prepareRun({ sandboxRoot: sandboxRoot(), fixturePath: fixture });
    const b = await prepareRun({ sandboxRoot: sandboxRoot() });
    const kept = await prepareRun({ sandboxRoot: sandboxRoot(), keep: true });
    const stranger = path.join(path.dirname(a.sandboxDir), "not-ours");
    await writeTree(stranger, { "keep.txt": "mine" });

    const sweep = removeActiveSandboxesSync();

    expect(sweep.failed).toEqual([]);
    expect([...sweep.removed].sort()).toEqual([a.sandboxDir, b.sandboxDir].sort());
    expect(await exists(a.sandboxDir)).toBe(false);
    expect(await exists(b.sandboxDir)).toBe(false);
    expect(await exists(kept.sandboxDir)).toBe(true);
    expect(await readFile(path.join(stranger, "keep.txt"), "utf8")).toBe("mine");
    expect(activeSandboxDirs()).toEqual([]);
  });

  it("reports a sandbox it cannot remove, goes on with the others, and keeps it listed", async () => {
    const stuck = await prepareRun({ sandboxRoot: sandboxRoot() });
    const free = await prepareRun({ sandboxRoot: sandboxRoot() });
    const restore = stubFsSync("rmSync", (original) => (target, ...rest) => {
      if (path.resolve(String(target)) === path.resolve(stuck.sandboxDir)) {
        throw Object.assign(
          new Error(`EBUSY: resource busy or locked, rmdir '${String(target)}'`),
          { code: "EBUSY" },
        );
      }
      return original(target, ...rest);
    });
    let sweep: SandboxSweep | undefined;
    try {
      sweep = removeActiveSandboxesSync();
    } finally {
      restore();
    }

    expect(sweep?.removed).toEqual([free.sandboxDir]);
    expect(sweep?.failed).toEqual([
      { dir: stuck.sandboxDir, reason: expect.stringContaining("EBUSY") },
    ]);
    expect(await exists(stuck.sandboxDir)).toBe(true);
    expect(await exists(free.sandboxDir)).toBe(false);
    expect(activeSandboxDirs()).toEqual([stuck.sandboxDir]);
  });

  it("ends the runtimes this process started before it removes any sandbox", async () => {
    await prepareRun({ sandboxRoot: sandboxRoot() });
    const order: string[] = [];
    registerEmergencyStop(() => void order.push("stop the runtime"));
    const restore = stubFsSync("rmSync", (original) => (target, ...rest) => {
      order.push("remove the sandbox");
      return original(target, ...rest);
    });
    try {
      removeActiveSandboxesSync();
    } finally {
      restore();
    }

    expect(order).toEqual(["stop the runtime", "remove the sandbox"]);
  });

  it("removes a sandbox that a running process was working in, once that process is ended", async () => {
    const run = await prepareRun({ sandboxRoot: sandboxRoot() });
    // Like the runtime, which works in the workspace: Windows will not remove a folder that a
    // running process has as its working directory, and ending a process takes a moment.
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      cwd: run.workspaceDir,
      stdio: "ignore",
    });
    await once(child, "spawn");
    registerEmergencyStop(() => void child.kill());
    try {
      expect(removeActiveSandboxesSync()).toEqual({ removed: [run.sandboxDir], failed: [] });
      expect(await exists(run.sandboxDir)).toBe(false);
    } finally {
      child.kill();
    }
  });
});

describe("collectOutputs", () => {
  it("classifies files as created, modified or unchanged against the fixture", async () => {
    const fixture = path.join(root, "fx");
    await writeTree(fixture, { "keep.txt": "same", "edit.txt": "before", "gone.txt": "bye" });
    const run = await prepareRun({ sandboxRoot: path.join(root, "sb"), fixturePath: fixture });
    try {
      await writeFile(path.join(run.workspaceDir, "edit.txt"), "after");
      await writeFile(path.join(run.workspaceDir, "new.json"), "{}");
      await mkdir(path.join(run.workspaceDir, "sub"));
      await writeFile(path.join(run.workspaceDir, "sub", "deep.md"), "# hi");
      await (await import("node:fs/promises")).rm(path.join(run.workspaceDir, "gone.txt"));

      const outputs = await collectOutputs(run.workspaceDir, run.fixture.files);
      const byPath = Object.fromEntries(outputs.map((o) => [o.relativePath, o.status]));
      expect(byPath).toEqual({
        "edit.txt": "modified",
        "keep.txt": "unchanged",
        "new.json": "created",
        "sub/deep.md": "created",
      });
      expect(outputs.every((o) => /^[0-9a-f]{64}$/.test(o.sha256))).toBe(true);
      expect(outputs.find((o) => o.relativePath === "new.json")?.bytes).toBe(2);
      expect(deletedFixtureFiles(run.fixture.files, outputs)).toEqual(["gone.txt"]);
    } finally {
      await run.cleanup();
    }
  });

  it("returns nothing for an empty workspace", async () => {
    const run = await prepareRun({ sandboxRoot: path.join(root, "sb") });
    try {
      expect(await collectOutputs(run.workspaceDir, [])).toEqual([]);
    } finally {
      await run.cleanup();
    }
  });

  it("rejects an oversized output file instead of silently truncating it", async () => {
    const run = await prepareRun({ sandboxRoot: path.join(root, "sb") });
    try {
      await writeFile(
        path.join(run.workspaceDir, "big.bin"),
        Buffer.alloc(MAX_OUTPUT_FILE_BYTES + 1),
      );
      expect(await codeOf(collectOutputs(run.workspaceDir, []))).toBe("OUTPUT_TOO_LARGE");
    } finally {
      await run.cleanup();
    }
  });

  it("refuses a link the agent left in the workspace", async () => {
    const run = await prepareRun({ sandboxRoot: path.join(root, "sb") });
    try {
      const target = path.join(root, "elsewhere");
      await writeTree(target, { "x.txt": "x" });
      expect(await tryLinkDir(target, path.join(run.workspaceDir, "link"), "junction")).toBe(true);
      expect(await codeOf(collectOutputs(run.workspaceDir, []))).toBe("LINK_REFUSED");
    } finally {
      await run.cleanup();
    }
  });
});
