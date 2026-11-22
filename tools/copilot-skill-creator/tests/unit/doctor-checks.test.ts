import { describe, expect, it } from "vitest";
import {
  checkAuth,
  checkCleanup,
  checkIsolation,
  checkManagedSettings,
  checkModel,
  checkNode,
  checkPath,
  checkPlatform,
  checkRuntime,
  checkSdk,
  checkSurface,
} from "../../src/doctor/checks.ts";
import { VERIFIED } from "../../src/runtime/compat.ts";
import type {
  ModelSummary,
  PreflightReport,
  Probe,
  SurfaceAttestation,
} from "../../src/runtime/copilot/types.ts";
import { TOKEN_ENV_VARS } from "../../src/runtime/isolation/env.ts";
import type { ErrorCode } from "../../src/utils/errors.ts";
import { builtinSkillEntry } from "../support/fake-port.ts";

const ok = <T>(value: T): Probe<T> => ({ state: "ok", value });
const failed = (code: ErrorCode, message: string): Probe<never> => ({
  state: "failed",
  failure: { code, message },
});
const skipped = (reason = "Not run."): Probe<never> => ({ state: "skipped", reason });

const model = (id: string, enabled: boolean | undefined = true): ModelSummary => ({
  id,
  name: id,
  enabled,
});

describe("checkNode", () => {
  it("passes on the verified major", () => {
    const check = checkNode("26.13.1");
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("26.13.1");
  });

  it("passes on another supported major but says it has not been exercised there", () => {
    const check = checkNode("24.1.0");
    expect(check.status).toBe("pass");
    expect(check.detail).toContain(`Node ${VERIFIED.nodeMajor}.x`);
  });

  it.each(["22.17.0", "20.19.0", "25.0.0", "not-a-version"])(
    "fails on %s with a hint",
    (version) => {
      const check = checkNode(version);
      expect(check.status).toBe("fail");
      expect(check.hint).toMatch(/nodejs\.org/);
    },
  );
});

describe("checkPlatform", () => {
  it("passes on the verified platform", () => {
    expect(checkPlatform("win32").status).toBe("pass");
  });

  it("warns elsewhere, because nothing else was verified", () => {
    const check = checkPlatform("linux");
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("Windows");
  });
});

describe("checkSdk", () => {
  it("passes on the verified version", () => {
    expect(checkSdk(VERIFIED.sdk, undefined).status).toBe("pass");
  });

  it("warns on a different version and names both", () => {
    const check = checkSdk("1.2.3", undefined);
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("1.2.3");
    expect(check.detail).toContain(VERIFIED.sdk);
  });

  it.each([null, "unknown"])("warns when the version is %s", (version) => {
    expect(checkSdk(version, undefined).status).toBe("warn");
  });

  it("fails when the SDK could not be loaded, whatever version was guessed", () => {
    const check = checkSdk(VERIFIED.sdk, "Cannot find package '@github/copilot-sdk-win32-x64'");
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("copilot-sdk-win32-x64");
    expect(check.hint).toContain("npm ci");
  });
});

describe("checkRuntime", () => {
  it("passes on the verified runtime and protocol", () => {
    const check = checkRuntime(
      ok({ version: VERIFIED.runtime, protocolVersion: VERIFIED.protocol }),
    );
    expect(check.status).toBe("pass");
    expect(check.detail).toContain(VERIFIED.runtime);
  });

  it("warns on a different version or protocol", () => {
    expect(checkRuntime(ok({ version: "9.9.9", protocolVersion: VERIFIED.protocol })).status).toBe(
      "warn",
    );
    expect(checkRuntime(ok({ version: VERIFIED.runtime, protocolVersion: 4 })).status).toBe("warn");
  });

  it("warns, rather than failing, when the version is unavailable", () => {
    const check = checkRuntime(ok({ version: null, protocolVersion: null }));
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("unknown");
  });

  it("fails with a restore hint when the runtime did not start", () => {
    const check = checkRuntime(failed("SDK_ERROR", "spawn EPERM"));
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("spawn EPERM");
    expect(check.hint).toContain("npm ci");
  });

  it("gives a different hint for a start that timed out", () => {
    const check = checkRuntime(failed("TIMEOUT", "runtime start did not finish within 60000 ms"));
    expect(check.status).toBe("fail");
    expect(check.hint).not.toContain("npm ci");
  });

  it("presents an internal error as a defect, not as the user's environment", () => {
    const check = checkRuntime(failed("INTERNAL", "boom"));
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("unexpectedly");
    expect(check.hint).toContain("report");
  });

  it("is skipped when the runtime was not started", () => {
    expect(checkRuntime(skipped("The Copilot SDK could not be loaded.")).status).toBe("skip");
  });
});

describe("checkAuth", () => {
  it("passes when signed in, naming the sign-in type", () => {
    const check = checkAuth(ok({ isAuthenticated: true, authType: "gh-cli" }), null);
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("gh-cli");
  });

  it("names the variable a token came from, never a value", () => {
    const check = checkAuth(ok({ isAuthenticated: true, authType: "token" }), "GH_TOKEN");
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("GH_TOKEN");
    expect(check.detail).toContain("value not shown");
  });

  it("fails with every way to sign in when nobody is", () => {
    const check = checkAuth(ok({ isAuthenticated: false, authType: null }), null);
    expect(check.status).toBe("fail");
    expect(check.hint).toContain("gh auth login");
    for (const name of TOKEN_ENV_VARS) expect(check.hint).toContain(name);
    expect(check.hint).toContain("SKILLFORGE_EXTRA_PATH");
  });

  it("blames the token, not the missing sign-in, when a token was supplied but refused", () => {
    const check = checkAuth(ok({ isAuthenticated: false, authType: null }), "GITHUB_TOKEN");
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("GITHUB_TOKEN");
    expect(check.detail).toContain("not accepted");
  });

  it("fails when the status itself cannot be read", () => {
    expect(checkAuth(failed("SDK_ERROR", "rpc closed"), null).status).toBe("fail");
  });

  it("is skipped when the runtime did not start", () => {
    expect(checkAuth(skipped(), null).status).toBe("skip");
  });
});

describe("checkModel", () => {
  const wanted = "claude-haiku-4.5";

  it("passes when the model is offered, counting the models", () => {
    const check = checkModel(ok([model(wanted), model("other")]), wanted);
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("2 models");
  });

  it("passes when the runtime does not report policy for the model", () => {
    expect(checkModel(ok([model(wanted, undefined)]), wanted).status).toBe("pass");
  });

  it("fails when the model is not offered and lists the first usable alternatives", () => {
    const models = Array.from({ length: 10 }, (_, i) => model(`m${i + 1}`));
    const check = checkModel(ok(models), wanted);
    expect(check.status).toBe("fail");
    expect(check.detail).toContain(wanted);
    expect(check.hint).toContain("m1, m2, m3, m4, m5, m6, m7, m8");
    expect(check.hint).toContain("and 2 more");
    expect(check.hint).not.toContain("m9");
  });

  it("fails when policy disables the model and does not offer it as an alternative", () => {
    const check = checkModel(ok([model(wanted, false), model("fallback")]), wanted);
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("disabled by policy");
    expect(check.hint).toContain("fallback");
    expect(check.hint).not.toContain(wanted);
  });

  it("fails when the account is offered no models at all", () => {
    expect(checkModel(ok([]), wanted).status).toBe("fail");
  });

  it("fails when the list cannot be read, and is skipped when it was never asked for", () => {
    expect(checkModel(failed("SDK_ERROR", "network down"), wanted).status).toBe("fail");
    expect(checkModel(skipped("Not authenticated."), wanted).status).toBe("skip");
  });
});

describe("checkIsolation", () => {
  it("passes when a session given no skills lists none", () => {
    expect(checkIsolation(ok([])).status).toBe("pass");
  });

  it("fails and names every skill that leaked, because baselines would be contaminated", () => {
    const check = checkIsolation(
      ok([builtinSkillEntry("pr-stack"), builtinSkillEntry("pr-media")]),
    );
    expect(check.status).toBe("fail");
    expect(check.detail).toContain("pr-stack, pr-media");
    expect(check.hint).toContain("contaminated");
  });

  it("fails when no isolated session can be opened, and is skipped when it was not tried", () => {
    expect(checkIsolation(failed("SDK_ERROR", "session.create failed")).status).toBe("fail");
    expect(checkIsolation(skipped()).status).toBe("skip");
  });
});

describe("checkSurface", () => {
  const verified: SurfaceAttestation = {
    ok: true,
    tools: ["view", "glob", "grep"],
    mcpServers: [{ name: "github-mcp-server", status: "disabled", source: "builtin" }],
    problems: [],
  };

  it("passes and lists what the session offers", () => {
    const check = checkSurface(ok(verified));
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("view, glob, grep");
    expect(check.detail).toContain("github-mcp-server disabled");
  });

  it("fails with every problem and tells the maintainer where the server list lives", () => {
    const check = checkSurface(
      ok({
        ok: false,
        tools: ["view"],
        mcpServers: [{ name: "extra", status: "connected", source: "builtin" }],
        problems: [
          'MCP server "extra" is connected (source builtin); an isolated session must have none running.',
        ],
      }),
    );
    expect(check.status).toBe("fail");
    expect(check.detail).toContain('"extra" is connected');
    expect(check.hint).toContain("DISABLED_MCP_SERVERS");
  });

  it("only warns when part of the surface could not be read, because runs verify it again", () => {
    const check = checkSurface(ok({ ok: null, tools: null, mcpServers: [], problems: [] }));
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("tools: unreadable");
    expect(check.detail).toContain("none configured");
  });

  it("warns when the probe itself failed, and is skipped when it was not tried", () => {
    expect(checkSurface(failed("SDK_ERROR", "rpc down")).status).toBe("warn");
    expect(checkSurface(skipped()).status).toBe("skip");
  });
});

describe("checkManagedSettings", () => {
  const session = ok([]);

  it("passes when no managed policy applies", () => {
    expect(checkManagedSettings({ source: "none", failClosed: false }, session).status).toBe(
      "pass",
    );
  });

  it.each([
    { source: "enterprise", failClosed: false },
    { source: "none", failClosed: true },
  ])("warns when managed settings apply: %j", (facts) => {
    const check = checkManagedSettings(facts, session);
    expect(check.status).toBe("warn");
    expect(check.hint).toContain("never overrides");
  });

  it("is informational when the runtime did not say", () => {
    expect(checkManagedSettings({ source: null, failClosed: null }, session).status).toBe("info");
  });

  it("is skipped when no session was opened", () => {
    expect(checkManagedSettings({ source: null, failClosed: null }, skipped()).status).toBe("skip");
  });
});

describe("checkPath", () => {
  it("is informational either way, listing the directories that were appended", () => {
    expect(checkPath([]).status).toBe("info");
    const check = checkPath(["C:\\Program Files\\GitHub CLI"]);
    expect(check.status).toBe("info");
    expect(check.detail).toContain("GitHub CLI");
  });
});

describe("checkCleanup", () => {
  const clean: PreflightReport["cleanup"] = {
    disconnected: true,
    sessionDeleted: true,
    stopped: true,
    forced: false,
    errors: [],
  };

  it("passes on a clean stop", () => {
    expect(checkCleanup(clean).status).toBe("pass");
  });

  it("warns when the runtime had to be force-stopped", () => {
    const check = checkCleanup({ ...clean, forced: true, errors: ["stop: timed out"] });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("force-stopped");
    expect(check.detail).toContain("stop: timed out");
  });

  it("warns when the runtime did not stop and says nothing was forced", () => {
    const check = checkCleanup({ ...clean, stopped: false });
    expect(check.status).toBe("warn");
    expect(check.detail).toContain("did not stop cleanly");
  });

  it("is skipped when no runtime was started", () => {
    expect(checkCleanup(null).status).toBe("skip");
  });

  it("is skipped, not warned about, when the report says nothing was ever created to stop", () => {
    const check = checkCleanup({ ...clean, stopped: null });
    expect(check.status).toBe("skip");
    expect(check.detail).toBe("The runtime was not started.");
  });
});
