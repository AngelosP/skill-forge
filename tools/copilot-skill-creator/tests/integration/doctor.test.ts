import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DoctorInput, type DoctorRuntime, runDoctor } from "../../src/doctor/doctor.ts";
import { formatDoctorText } from "../../src/doctor/format.ts";
import { SANDBOX_PATH_BUDGET } from "../../src/doctor/fs-checks.ts";
import type { DoctorReport } from "../../src/doctor/types.ts";
import { DEFAULT_MODEL, VERIFIED } from "../../src/runtime/compat.ts";
import { CopilotRunner } from "../../src/runtime/copilot/runner.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import { builtinSkillEntry, createFakePortFactory, type FakeConfig } from "../support/fake-port.ts";
import { failRemovalUnder, stubFsPromises } from "../support/fs-stub.ts";
import { TempDirs } from "../support/tmp.ts";

const temps = new TempDirs();
let root: string;
let sandboxRoot: string;
let artifactsRoot: string;

beforeEach(async () => {
  root = await temps.make("doc");
  sandboxRoot = path.join(root, "sb");
  artifactsRoot = path.join(root, "work", ".skillforge");
  await mkdir(path.join(root, "work"), { recursive: true });
});

afterEach(async () => {
  await temps.cleanup();
});

function fakeRuntime(config: FakeConfig = {}, tokenSource: string | null = null) {
  const fake = createFakePortFactory({
    status: { version: VERIFIED.runtime, protocolVersion: VERIFIED.protocol },
    managedSettings: { source: "none", failClosed: false },
    ...config,
  });
  const runner = new CopilotRunner({
    portFactory: fake.factory,
    sdkVersion: VERIFIED.sdk,
    env: { PATH: "C:\\Windows" },
    limits: {
      abortTimeoutMs: 60,
      rpcTimeoutMs: 60,
      disconnectTimeoutMs: 60,
      deleteTimeoutMs: 60,
      stopTimeoutMs: 60,
      forceStopTimeoutMs: 60,
    },
  });
  const runtime: DoctorRuntime = {
    runner,
    sdkVersion: VERIFIED.sdk,
    addedPathDirs: [],
    tokenSource,
  };
  return { fake, runtime };
}

function input(runtime: DoctorRuntime | null, overrides: Partial<DoctorInput> = {}): DoctorInput {
  return {
    nodeVersion: `${VERIFIED.nodeMajor}.0.0`,
    platform: VERIFIED.platform,
    model: DEFAULT_MODEL,
    sandboxRoot,
    artifactsRoot,
    runtime,
    ...overrides,
  };
}

function statuses(report: DoctorReport): Record<string, string> {
  return Object.fromEntries(report.checks.map((check) => [check.id, check.status]));
}

function find(report: DoctorReport, id: string) {
  const check = report.checks.find((c) => c.id === id);
  if (!check) throw new Error(`No "${id}" check in the report.`);
  return check;
}

function hasGitAncestor(start: string): boolean {
  let current = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

describe("runDoctor: a healthy machine", () => {
  it("reports every check in order, is ready, sends no prompt and leaves no sandbox behind", async () => {
    const { fake, runtime } = fakeRuntime();
    const report = await runDoctor(input(runtime));

    expect(report.schemaVersion).toBe(1);
    expect(report.checks.map((c) => c.id)).toEqual([
      "node",
      "platform",
      "sdk",
      "runtime",
      "auth",
      "model",
      "isolation",
      "surface",
      "managed-settings",
      "cleanup",
      "sandbox",
      "artifacts",
      "path",
    ]);
    expect(report.ok).toBe(true);
    expect(report.counts.fail).toBe(0);
    expect(statuses(report)).toMatchObject({
      node: "pass",
      platform: "pass",
      sdk: "pass",
      runtime: "pass",
      auth: "pass",
      model: "pass",
      isolation: "pass",
      surface: "pass",
      "managed-settings": "pass",
      cleanup: "pass",
      artifacts: "pass",
      path: "info",
    });
    // A repository above the temp directory turns the sandbox check into a warning, never a failure.
    expect(statuses(report).sandbox).not.toBe("fail");
    expect(report.facts).toEqual({
      node: `${VERIFIED.nodeMajor}.0.0`,
      platform: VERIFIED.platform,
      sdk: VERIFIED.sdk,
      runtime: VERIFIED.runtime,
      protocol: VERIFIED.protocol,
      model: DEFAULT_MODEL,
      authType: "gh-cli",
      tokenSource: null,
    });

    expect(fake.last().prompts).toEqual([]);
    expect(await readdir(sandboxRoot)).toEqual([]);
    expect(existsSync(artifactsRoot)).toBe(false);
    expect(JSON.stringify(report)).not.toContain("[REDACTED");
  });

  it.skipIf(hasGitAncestor(os.tmpdir()))(
    "passes the sandbox check once a file in a folder with a space and non-ASCII characters round-trips",
    async () => {
      const report = await runDoctor(input(fakeRuntime().runtime));
      expect(find(report, "sandbox").status).toBe("pass");
      expect(find(report, "sandbox").detail).toContain("round-tripped");
    },
  );

  it("names the variable a token came from and never its value", async () => {
    const { runtime } = fakeRuntime({}, "GH_TOKEN");
    const report = await runDoctor(input(runtime));
    expect(find(report, "auth").detail).toContain("GH_TOKEN");
    expect(report.facts.tokenSource).toBe("GH_TOKEN");
  });
});

describe("runDoctor: what goes wrong", () => {
  it("fails sign-in and skips what depends on it, without opening a session", async () => {
    const { fake, runtime } = fakeRuntime({ auth: { isAuthenticated: false, authType: null } });
    const report = await runDoctor(input(runtime));

    expect(report.ok).toBe(false);
    expect(statuses(report)).toMatchObject({
      auth: "fail",
      model: "skip",
      isolation: "skip",
      surface: "skip",
      "managed-settings": "skip",
      cleanup: "pass",
    });
    expect(report.counts).toMatchObject({ fail: 1, skip: 4 });
    expect(find(report, "auth").hint).toContain("gh auth login");
    expect(fake.last().calls).not.toContain("createSession");
  });

  it("fails when the requested model is not offered and lists what is", async () => {
    const { runtime } = fakeRuntime({
      models: [{ id: "other-model", name: "Other", enabled: true }],
    });
    const report = await runDoctor(input(runtime));

    expect(report.ok).toBe(false);
    expect(statuses(report).model).toBe("fail");
    expect(find(report, "model").hint).toContain("other-model");
    expect(statuses(report).isolation).toBe("pass");
  });

  it("fails when skills leak into a session that was given none", async () => {
    const { runtime } = fakeRuntime({ catalogExtra: [builtinSkillEntry("pr-stack")] });
    const report = await runDoctor(input(runtime));

    expect(report.ok).toBe(false);
    expect(statuses(report).isolation).toBe("fail");
    expect(find(report, "isolation").detail).toContain("pr-stack");
  });

  it("fails when the runtime holds an MCP server in a session that was meant to have none", async () => {
    const { runtime } = fakeRuntime({
      surface: {
        mcpServers: [{ name: "github-mcp-server", status: "connected", source: "builtin" }],
      },
    });
    const report = await runDoctor(input(runtime));

    expect(report.ok).toBe(false);
    expect(statuses(report).surface).toBe("fail");
    expect(statuses(report).isolation).toBe("pass");
    expect(find(report, "surface").detail).toContain("github-mcp-server");
  });

  it("fails and still shuts the runtime down when it cannot start", async () => {
    const { fake, runtime } = fakeRuntime({ startError: new Error("spawn EPERM") });
    const report = await runDoctor(input(runtime));

    expect(report.ok).toBe(false);
    expect(statuses(report)).toMatchObject({
      runtime: "fail",
      auth: "skip",
      model: "skip",
      isolation: "skip",
      cleanup: "pass",
    });
    expect(find(report, "runtime").detail).toContain("spawn EPERM");
    expect(fake.last().calls).toEqual(["start", "stop"]);
    expect(report.facts.runtime).toBeNull();
  });

  it("fails the SDK check and skips every runtime check when the SDK could not be loaded", async () => {
    const report = await runDoctor(
      input(null, { loadError: "Cannot find package '@github/copilot-sdk-win32-x64'" }),
    );

    expect(report.ok).toBe(false);
    expect(statuses(report)).toMatchObject({
      sdk: "fail",
      runtime: "skip",
      auth: "skip",
      model: "skip",
      isolation: "skip",
      "managed-settings": "skip",
      cleanup: "skip",
    });
    expect(find(report, "sdk").detail).toContain("copilot-sdk-win32-x64");
    expect(find(report, "runtime").detail).toBe("The Copilot SDK could not be loaded.");
    expect(statuses(report).artifacts).toBe("pass");
    expect(report.facts.sdk).toBeNull();
    expect(await readdir(sandboxRoot)).toEqual([]);
  });

  it("shows an exception from the probe as a defect in skillforge and still removes the sandbox", async () => {
    const runtime: DoctorRuntime = {
      runner: {
        preflight: async () => {
          throw new Error("kaboom");
        },
      },
      sdkVersion: VERIFIED.sdk,
      addedPathDirs: [],
      tokenSource: null,
    };
    const report = await runDoctor(input(runtime));

    expect(report.ok).toBe(false);
    expect(statuses(report)).toMatchObject({ runtime: "fail", auth: "skip", cleanup: "skip" });
    expect(find(report, "runtime").detail).toContain("unexpectedly");
    expect(find(report, "runtime").detail).toContain("kaboom");
    expect(find(report, "runtime").hint).toContain("report");
    expect(await readdir(sandboxRoot)).toEqual([]);
  });
});

describe("runDoctor: the folders it writes to", () => {
  it("refuses a filesystem root as the sandbox and never starts the runtime", async () => {
    const { fake, runtime } = fakeRuntime();
    const report = await runDoctor(input(runtime, { sandboxRoot: path.parse(root).root }));

    expect(report.ok).toBe(false);
    expect(statuses(report)).toMatchObject({ sandbox: "fail", runtime: "skip" });
    expect(find(report, "sandbox").detail).toContain("filesystem root");
    expect(find(report, "runtime").detail).toBe("No usable sandbox.");
    expect(fake.ports).toHaveLength(0);
  });

  it("refuses the home directory as the sandbox", async () => {
    const { fake, runtime } = fakeRuntime();
    const report = await runDoctor(input(runtime, { sandboxRoot: os.homedir() }));

    expect(statuses(report).sandbox).toBe("fail");
    expect(find(report, "sandbox").detail).toContain("home directory");
    expect(fake.ports).toHaveLength(0);
  });

  it("fails when the sandbox root is a file", async () => {
    const file = path.join(root, "not-a-dir.txt");
    await writeFile(file, "x");
    const report = await runDoctor(input(fakeRuntime().runtime, { sandboxRoot: file }));

    expect(statuses(report).sandbox).toBe("fail");
    expect(find(report, "sandbox").detail).toContain("cannot be created");
    expect(find(report, "sandbox").hint).toContain("--sandbox-root");
  });

  it("warns, without failing, when the sandbox sits inside a git repository", async () => {
    await mkdir(path.join(sandboxRoot, ".git"), { recursive: true });
    const { fake, runtime } = fakeRuntime();
    const report = await runDoctor(input(runtime));

    expect(report.ok).toBe(true);
    expect(statuses(report).sandbox).toBe("warn");
    expect(find(report, "sandbox").detail).toContain("git repository");
    expect(fake.ports).toHaveLength(1);
  });

  it("warns when the sandbox path leaves too little room under the Windows path limit", async () => {
    const deep = path.join(root, "d".repeat(SANDBOX_PATH_BUDGET));
    const report = await runDoctor(input(fakeRuntime().runtime, { sandboxRoot: deep }));

    expect(report.ok).toBe(true);
    expect(statuses(report).sandbox).toBe("warn");
    expect(find(report, "sandbox").detail).toContain("characters long");
  });

  it("fails when the artifacts location is a file", async () => {
    await writeFile(artifactsRoot, "x");
    const report = await runDoctor(input(fakeRuntime().runtime));

    expect(report.ok).toBe(false);
    expect(statuses(report).artifacts).toBe("fail");
    expect(find(report, "artifacts").detail).toContain("not a directory");
  });

  it("checks the nearest existing directory without creating the artifacts folder or leaving a probe", async () => {
    const deep = path.join(root, "a", "b", ".skillforge");
    const report = await runDoctor(input(fakeRuntime().runtime, { artifactsRoot: deep }));

    expect(statuses(report).artifacts).toBe("pass");
    expect(find(report, "artifacts").detail).toContain("created on first use");
    expect(existsSync(path.join(root, "a"))).toBe(false);
    const leftovers = (await readdir(root)).filter((name) =>
      name.startsWith(".skillforge-doctor-"),
    );
    expect(leftovers).toEqual([]);
  });
});

describe("runDoctor: a sandbox that cannot be cleaned up", () => {
  it("warns that the folder was left behind and names it, instead of leaving it silently", async () => {
    const { runtime } = fakeRuntime();
    const locked = failRemovalUnder(await canonicalize(sandboxRoot));
    try {
      const report = await runDoctor(input(runtime));

      const check = find(report, "sandbox");
      const [folder] = locked.attempts;
      expect(locked.attempts).toHaveLength(1);
      expect(report.ok).toBe(true);
      expect(check.status).toBe("warn");
      expect(check.detail).toContain("could not be removed");
      expect(check.detail).toContain(String(folder));
      expect(check.hint).toContain("Delete");
    } finally {
      locked.restore();
    }
  });

  it("keeps the reason the sandbox was unusable when it cannot be removed either", async () => {
    const refuseWrite = stubFsPromises("writeFile", (original) => async (target, ...rest) => {
      if (path.basename(String(target)) === "\u00e9.txt") {
        throw Object.assign(new Error("EACCES: the probe file was refused"), { code: "EACCES" });
      }
      return original(target, ...rest);
    });
    const locked = failRemovalUnder(await canonicalize(sandboxRoot));
    try {
      const report = await runDoctor(input(fakeRuntime().runtime));

      const check = find(report, "sandbox");
      const [folder] = locked.attempts;
      expect(report.ok).toBe(false);
      expect(check.status).toBe("fail");
      expect(check.detail).toContain("the probe file was refused");
      expect(check.detail).toContain("could not be removed either");
      expect(check.detail).toContain(String(folder));
    } finally {
      locked.restore();
      refuseWrite();
    }
  });

  it("names the half-made folder when the sandbox could not be made and what was made cannot be removed", async () => {
    const refuseHome = stubFsPromises("mkdir", (original) => async (target, ...rest) => {
      if (path.basename(String(target)) === "home") {
        throw Object.assign(new Error("EACCES: the runtime home was refused"), { code: "EACCES" });
      }
      return original(target, ...rest);
    });
    const locked = failRemovalUnder(await canonicalize(sandboxRoot));
    try {
      const report = await runDoctor(input(fakeRuntime().runtime));

      const check = find(report, "sandbox");
      const [folder] = locked.attempts;
      expect(report.ok).toBe(false);
      expect(check.status).toBe("fail");
      expect(check.detail).toContain("cannot be created");
      expect(check.detail).toContain("the runtime home was refused");
      expect(check.detail).toContain(`Its half-made folder ${String(folder)} is still there.`);
      expect(check.hint).toContain(`Delete ${String(folder)} once nothing is using it`);
      expect(check.hint).toContain("--sandbox-root");
    } finally {
      locked.restore();
      refuseHome();
    }
  });

  it("does not warn when the sandbox is removed", async () => {
    const report = await runDoctor(input(fakeRuntime().runtime));

    expect(find(report, "sandbox").detail).not.toContain("could not be removed");
    expect(await readdir(sandboxRoot)).toEqual([]);
  });
});

describe("runDoctor: secrets", () => {
  it("never lets a known secret or a token-shaped value reach the JSON or the text", async () => {
    const known = `opaque-${"q".repeat(24)}`;
    const shaped = `gho_${"x".repeat(36)}`;
    const { runtime } = fakeRuntime(
      { startError: new Error(`runtime rejected ${known} and ${shaped}`) },
      "GH_TOKEN",
    );
    const report = await runDoctor(input(runtime, { knownSecrets: [known] }));

    for (const output of [JSON.stringify(report), formatDoctorText(report)]) {
      expect(output).not.toContain(known);
      expect(output).not.toContain(shaped);
      expect(output).toContain("runtime rejected");
      expect(output).toContain("[REDACTED");
    }
  });
});
