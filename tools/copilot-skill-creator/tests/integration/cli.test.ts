import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliContext } from "../../src/cli/context.ts";
import { main } from "../../src/cli/main.ts";
import { DEFAULT_MODEL, VERIFIED } from "../../src/runtime/compat.ts";
import { CopilotRunner } from "../../src/runtime/copilot/runner.ts";
import type { CreatedRunner } from "../../src/runtime/create-runner.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { createFakePortFactory, type FakeConfig } from "../support/fake-port.ts";
import { TempDirs } from "../support/tmp.ts";

const temps = new TempDirs();
let cwd: string;
let sandboxRoot: string;

beforeEach(async () => {
  cwd = await temps.make("cli");
  sandboxRoot = path.join(cwd, "sb");
});

afterEach(async () => {
  await temps.cleanup();
});

function createdRunner(config: FakeConfig = {}, tokenSource: string | null = null): CreatedRunner {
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
      stopTimeoutMs: 60,
      forceStopTimeoutMs: 60,
      disconnectTimeoutMs: 60,
      rpcTimeoutMs: 60,
    },
  });
  return {
    runner,
    sdkVersion: VERIFIED.sdk,
    addedPathDirs: [],
    influentialVariables: [],
    tokenSource,
  };
}

interface Harness {
  ctx: CliContext;
  stdout(): string;
  stderr(): string;
  loads(): number;
}

function harness(overrides: Partial<CliContext> = {}, runtime?: () => CreatedRunner): Harness {
  const out: string[] = [];
  const err: string[] = [];
  let loads = 0;
  const ctx: CliContext = {
    io: { stdout: (text) => out.push(text), stderr: (text) => err.push(text) },
    env: {},
    cwd,
    platform: VERIFIED.platform as NodeJS.Platform,
    nodeVersion: `${VERIFIED.nodeMajor}.0.0`,
    version: "9.9.9-test",
    home: path.join(cwd, "home"),
    open: async () => {
      throw new Error("open must not be called here");
    },
    loadRuntime: async () => {
      loads += 1;
      if (!runtime) throw new Error("loadRuntime must not be called here");
      return runtime();
    },
    ...overrides,
  };
  return { ctx, stdout: () => out.join(""), stderr: () => err.join(""), loads: () => loads };
}

const doctorArgs = (...extra: string[]) => ["doctor", "--sandbox-root", sandboxRoot, ...extra];

describe("skillforge: top level", () => {
  it("prints help to stderr and exits with the usage code when given nothing", async () => {
    const h = harness();
    expect(await main([], h.ctx)).toBe(ExitCode.Usage);
    expect(h.stdout()).toBe("");
    expect(h.stderr()).toContain("Usage: skillforge <command>");
  });

  it.each(["--help", "-h"])(
    "prints help to stdout for %s and lists commands and exit codes",
    async (flag) => {
      const h = harness();
      expect(await main([flag], h.ctx)).toBe(ExitCode.Ok);
      expect(h.stderr()).toBe("");
      expect(h.stdout()).toContain("doctor");
      expect(h.stdout()).toContain("Exit codes:");
      expect(h.loads()).toBe(0);
    },
  );

  it.each(["--version", "-v"])("prints the version for %s", async (flag) => {
    const h = harness();
    expect(await main([flag], h.ctx)).toBe(ExitCode.Ok);
    expect(h.stdout()).toBe("9.9.9-test\n");
  });

  it("rejects an unknown command with a usage error that points at --help", async () => {
    const h = harness();
    expect(await main(["frobnicate"], h.ctx)).toBe(ExitCode.Usage);
    expect(h.stdout()).toBe("");
    expect(h.stderr()).toMatch(
      /^skillforge: Unknown command "frobnicate"\. Run "skillforge --help"/,
    );
    expect(h.loads()).toBe(0);
  });

  it("lists every command with its summary, and every exit code", async () => {
    const h = harness();
    expect(await main(["--help"], h.ctx)).toBe(ExitCode.Ok);
    for (const command of [
      "doctor",
      "validate",
      "create",
      "import",
      "edit",
      "diff",
      "apply",
      "snapshot create",
      "snapshot list",
      "trigger test",
      "eval run",
      "eval generate",
      "report",
      "review load",
      "examples add",
    ]) {
      expect(h.stdout(), command).toMatch(new RegExp(`^  ${command}\\s+\\S`, "m"));
    }
    const codes = h.stdout().slice(h.stdout().indexOf("Exit codes:"));
    for (const code of Object.values(ExitCode)) {
      expect(codes, `exit code ${code}`).toMatch(new RegExp(`\\b${code} [a-z]`));
    }
  });

  it("turns an unexpected error into exit code 1 and scrubs secrets from the message", async () => {
    const token = `gho_${"x".repeat(36)}`;
    const errors: string[] = [];
    const h = harness({
      io: {
        stdout: () => {
          throw new Error(`stream closed while holding ${token}`);
        },
        stderr: (text) => void errors.push(text),
      },
    });
    expect(await main(["--help"], h.ctx)).toBe(ExitCode.Failure);
    const message = errors.join("");
    expect(message).toMatch(/^skillforge: stream closed while holding /);
    expect(message).not.toContain(token);
  });
});

describe("skillforge: command groups", () => {
  it.each([
    ["trigger", "trigger test"],
    ["eval", "eval run"],
    ["review", "review load"],
    ["examples", "examples add"],
  ])(
    "answers `%s` alone with the group's commands on stderr and the usage code",
    async (group, command) => {
      const h = harness();

      expect(await main([group], h.ctx)).toBe(ExitCode.Usage);

      expect(h.stdout()).toBe("");
      expect(h.stderr()).toContain(`Usage: skillforge ${group} <command> [options]`);
      expect(h.stderr()).toMatch(new RegExp(`^  ${command}\\s+\\S`, "m"));
      expect(h.stderr()).toContain(`Run "skillforge ${command} --help" for a command's options.`);
      expect(h.loads()).toBe(0);
    },
  );

  it.each([
    ["trigger", "--help"],
    ["trigger", "-h"],
    ["eval", "--help"],
    ["eval", "-h"],
  ])("prints the help of `%s` to stdout for %s", async (group, flag) => {
    const h = harness();

    expect(await main([group, flag], h.ctx)).toBe(ExitCode.Ok);

    expect(h.stderr()).toBe("");
    expect(h.stdout()).toMatch(
      new RegExp(`^Usage: skillforge ${group} <command> \\[options\\]\\n`),
    );
    expect(h.loads()).toBe(0);
  });

  it.each([
    ["trigger", "bogus"],
    ["eval", "runn"],
  ])("rejects `%s %s`, and points at the group's own help", async (group, word) => {
    const h = harness();

    expect(await main([group, word], h.ctx)).toBe(ExitCode.Usage);

    expect(h.stdout()).toBe("");
    expect(h.stderr()).toBe(
      `skillforge: Unknown command "${group} ${word}". Run "skillforge ${group} --help" to list the "${group}" commands.\n`,
    );
    expect(h.loads()).toBe(0);
  });

  it("does not take the start of a group's name for the group", async () => {
    const h = harness();

    expect(await main(["trig", "test"], h.ctx)).toBe(ExitCode.Usage);

    expect(h.stderr()).toMatch(/^skillforge: Unknown command "trig"\./);
  });
});

describe("skillforge doctor: arguments", () => {
  it("prints its own help without loading the SDK", async () => {
    const h = harness();
    expect(await main(["doctor", "--help"], h.ctx)).toBe(ExitCode.Ok);
    expect(h.stdout()).toContain("Usage: skillforge doctor");
    expect(h.stdout()).toContain("--json");
    expect(h.stdout()).toContain("--sandbox-root");
    expect(h.stdout()).toContain(DEFAULT_MODEL);
    expect(h.loads()).toBe(0);
  });

  it.each([
    [["doctor", "--bogus"], /Unknown option '--bogus'/],
    [["doctor", "extra"], /Unexpected argument 'extra'/],
    [["doctor", "--model"], /--model/],
  ])("rejects %j as a usage error without loading the SDK", async (argv, message) => {
    const h = harness();
    expect(await main(argv, h.ctx)).toBe(ExitCode.Usage);
    expect(h.stderr()).toMatch(message);
    expect(h.stderr()).not.toContain("To specify");
    expect(h.stdout()).toBe("");
    expect(h.loads()).toBe(0);
  });
});

describe("skillforge doctor: running", () => {
  it("exits 0 and says ready when everything checks out", async () => {
    const h = harness({}, () => createdRunner());
    expect(await main(doctorArgs(), h.ctx)).toBe(ExitCode.Ok);
    expect(h.stderr()).toBe("");
    expect(h.stdout()).toContain("skillforge doctor");
    expect(h.stdout()).toContain("Ready: no check failed");
    expect(h.loads()).toBe(1);
  });

  it("prints a parseable report with --json and nothing else on stdout", async () => {
    const h = harness({}, () => createdRunner());
    expect(await main(doctorArgs("--json"), h.ctx)).toBe(ExitCode.Ok);

    const report = JSON.parse(h.stdout()) as {
      schemaVersion: number;
      ok: boolean;
      checks: { id: string; status: string }[];
      facts: Record<string, unknown>;
    };
    expect(report.schemaVersion).toBe(1);
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.id)).toContain("auth");
    expect(report.facts.model).toBe(DEFAULT_MODEL);
    expect(h.stdout().endsWith("}\n")).toBe(true);
  });

  it("exits 4 and explains how to sign in when nobody is", async () => {
    const h = harness({}, () =>
      createdRunner({ auth: { isAuthenticated: false, authType: null } }),
    );
    expect(await main(doctorArgs(), h.ctx)).toBe(ExitCode.Environment);
    expect(h.stdout()).toContain("Not ready: 1 check failed");
    expect(h.stdout()).toContain("gh auth login");
  });

  it("checks the model named by --model", async () => {
    const h = harness({}, () => createdRunner());
    expect(await main(doctorArgs("--model", "no-such-model"), h.ctx)).toBe(ExitCode.Environment);
    expect(h.stdout()).toContain('Model "no-such-model" is not offered');
    expect(h.stdout()).toContain(DEFAULT_MODEL);
  });

  it("exits 4 with the load error when the SDK cannot be loaded, still checking the folders", async () => {
    const h = harness({
      loadRuntime: async () => {
        throw new Error("Cannot find package '@github/copilot-sdk'");
      },
    });
    expect(await main(doctorArgs("--json"), h.ctx)).toBe(ExitCode.Environment);

    const report = JSON.parse(h.stdout()) as {
      ok: boolean;
      checks: { id: string; status: string; detail: string }[];
    };
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(report.ok).toBe(false);
    expect(byId.sdk?.status).toBe("fail");
    expect(byId.sdk?.detail).toContain("@github/copilot-sdk");
    expect(byId.runtime?.status).toBe("skip");
    expect(byId.artifacts?.status).toBe("pass");
  });

  it("resolves --sandbox-root against the working directory and reports artifacts under it", async () => {
    const h = harness({}, () => createdRunner());
    expect(await main(["doctor", "--sandbox-root", "relative-sandbox"], h.ctx)).toBe(ExitCode.Ok);

    expect(await readdir(path.join(cwd, "relative-sandbox"))).toEqual([]);
    expect(h.stdout()).toContain(path.join(cwd, ".skillforge"));
    expect(existsSync(path.join(cwd, ".skillforge"))).toBe(false);
  });

  it("never prints the token it was given, in either format", async () => {
    const token = `gho_${"x".repeat(36)}`;
    const failing = () => createdRunner({ startError: new Error(`rejected ${token}`) }, "GH_TOKEN");

    for (const extra of [[], ["--json"]]) {
      const h = harness({ env: { GH_TOKEN: token } }, failing);
      expect(await main(doctorArgs(...extra), h.ctx)).toBe(ExitCode.Environment);
      expect(h.stdout()).not.toContain(token);
      expect(h.stderr()).not.toContain(token);
      expect(h.stdout()).toContain("rejected");
    }
  });

  it("names the token variable and never its value when sign-in works through a token", async () => {
    const token = `gho_${"y".repeat(36)}`;
    const h = harness({ env: { GH_TOKEN: token } }, () =>
      createdRunner({ auth: { isAuthenticated: true, authType: "token" } }, "GH_TOKEN"),
    );
    expect(await main(doctorArgs(), h.ctx)).toBe(ExitCode.Ok);
    expect(h.stdout()).toContain("GH_TOKEN");
    expect(h.stdout()).not.toContain(token);
  });

  it("creates nothing but the sandbox root, which it leaves empty", async () => {
    const h = harness({}, () => createdRunner());
    await main(doctorArgs(), h.ctx);
    expect(await readdir(cwd)).toEqual(["sb"]);
    expect(await readdir(sandboxRoot)).toEqual([]);
  });
});
