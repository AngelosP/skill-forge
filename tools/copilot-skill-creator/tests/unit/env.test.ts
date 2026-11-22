import { describe, expect, it } from "vitest";
import { createCopilotRunner } from "../../src/runtime/create-runner.ts";
import {
  buildRuntimeEnv,
  defaultGhDirs,
  resolveExtraPath,
  resolveGitHubToken,
  TOKEN_ENV_VARS,
} from "../../src/runtime/isolation/env.ts";

const SECRET = "ghp_SUPERSECRETVALUE1234567890abcdef";

describe("buildRuntimeEnv", () => {
  it("keeps only allowlisted variables and never forwards credentials or COPILOT_HOME", () => {
    const { env } = buildRuntimeEnv({
      platform: "win32",
      baseEnv: {
        SystemRoot: "C:\\Windows",
        PATH: "C:\\Windows\\System32",
        USERPROFILE: "C:\\Users\\a",
        COPILOT_HOME: "C:\\Users\\a\\.copilot",
        GH_TOKEN: SECRET,
        GITHUB_TOKEN: SECRET,
        COPILOT_GITHUB_TOKEN: SECRET,
        SKILLFORGE_GITHUB_TOKEN: SECRET,
        OPENAI_API_KEY: SECRET,
        AWS_SECRET_ACCESS_KEY: SECRET,
        NPM_TOKEN: SECRET,
        MY_PASSWORD: SECRET,
      },
    });
    expect(Object.keys(env).sort()).toEqual(["PATH", "SystemRoot", "USERPROFILE"].sort());
    expect(JSON.stringify(env)).not.toContain(SECRET);
    expect(env).not.toHaveProperty("COPILOT_HOME");
  });

  it("matches names case-insensitively on Windows and normalises the key", () => {
    const { env } = buildRuntimeEnv({
      platform: "win32",
      baseEnv: { Path: "C:\\a", systemroot: "C:\\Windows", userprofile: "C:\\Users\\a" },
    });
    expect(env.PATH).toBe("C:\\a");
    expect(env.SystemRoot).toBe("C:\\Windows");
    expect(env.USERPROFILE).toBe("C:\\Users\\a");
  });

  it("is case-sensitive on POSIX", () => {
    const { env } = buildRuntimeEnv({
      platform: "linux",
      baseEnv: { PATH: "/usr/bin", path: "/evil", HOME: "/home/a" },
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/a");
    expect(Object.keys(env)).not.toContain("path");
  });

  it("appends extra PATH entries once, ignoring case and trailing separators on Windows", () => {
    const first = buildRuntimeEnv({
      platform: "win32",
      baseEnv: { PATH: "C:\\Windows;C:\\Program Files\\GitHub CLI\\" },
      extraPath: ["c:\\program files\\github cli", "D:\\tools", "D:\\TOOLS", ""],
    });
    expect(first.addedPathDirs).toEqual(["D:\\tools"]);
    expect(first.env.PATH).toBe("C:\\Windows;C:\\Program Files\\GitHub CLI\\;D:\\tools");
  });

  it("creates PATH when the host has none", () => {
    const { env, addedPathDirs } = buildRuntimeEnv({
      platform: "linux",
      baseEnv: {},
      extraPath: ["/opt/gh/bin"],
    });
    expect(env.PATH).toBe("/opt/gh/bin");
    expect(addedPathDirs).toEqual(["/opt/gh/bin"]);
  });

  it("does not mutate the environment it was given", () => {
    const base = { PATH: "C:\\Windows", GH_TOKEN: SECRET };
    const snapshot = { ...base };
    buildRuntimeEnv({ platform: "win32", baseEnv: base, extraPath: ["C:\\x"] });
    expect(base).toEqual(snapshot);
  });

  it("names the variables it passes that can change a run, sorted and without their values", () => {
    const { influentialVariables } = buildRuntimeEnv({
      platform: "win32",
      baseEnv: {
        SystemRoot: "C:\\Windows",
        PATH: "C:\\Windows",
        USERPROFILE: "C:\\Users\\a",
        TZ: "Pacific/Auckland",
        no_proxy: "localhost",
        LANG: "el_GR.UTF-8",
        https_proxy: "http://jane:hunter2@proxy.example:8080",
        NODE_EXTRA_CA_CERTS: "C:\\certs\\corp.pem",
        GH_TOKEN: SECRET,
        UNRELATED: "x",
      },
    });
    expect(influentialVariables).toEqual([
      "HTTPS_PROXY",
      "LANG",
      "NODE_EXTRA_CA_CERTS",
      "NO_PROXY",
      "TZ",
    ]);
    expect(JSON.stringify(influentialVariables)).not.toMatch(/hunter2|corp\.pem|Auckland/);
  });
});

describe("resolveExtraPath", () => {
  const winEnv = {
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
  };

  it("derives the default GitHub CLI directories", () => {
    expect(defaultGhDirs(winEnv)).toEqual([
      "C:\\Program Files\\GitHub CLI",
      "C:\\Program Files (x86)\\GitHub CLI",
      "C:\\Users\\a\\AppData\\Local\\Programs\\GitHub CLI",
    ]);
  });

  it("adds only the directories that actually contain gh.exe", () => {
    const present = new Set(["C:\\Program Files\\GitHub CLI\\gh.exe"]);
    const dirs = resolveExtraPath(winEnv, "win32", (file) => present.has(file));
    expect(dirs).toEqual(["C:\\Program Files\\GitHub CLI"]);
  });

  it("honours SKILLFORGE_EXTRA_PATH, split on the platform delimiter", () => {
    const dirs = resolveExtraPath(
      { ...winEnv, SKILLFORGE_EXTRA_PATH: "D:\\a;D:\\b" },
      "win32",
      () => false,
    );
    expect(dirs).toEqual(["D:\\a", "D:\\b"]);
    expect(resolveExtraPath({ SKILLFORGE_EXTRA_PATH: "/a:/b" }, "linux", () => false)).toEqual([
      "/a",
      "/b",
    ]);
  });

  it("looks for nothing on non-Windows platforms unless configured", () => {
    expect(resolveExtraPath({}, "linux", () => true)).toEqual([]);
  });
});

describe("resolveGitHubToken", () => {
  it("prefers the SkillForge variable, then the Copilot, gh and GitHub ones", () => {
    const all = Object.fromEntries(TOKEN_ENV_VARS.map((name) => [name, `${name}-value`]));
    expect(resolveGitHubToken(all, "linux")).toEqual({
      token: "SKILLFORGE_GITHUB_TOKEN-value",
      source: "SKILLFORGE_GITHUB_TOKEN",
    });
    expect(resolveGitHubToken({ GITHUB_TOKEN: "g", GH_TOKEN: "h" }, "linux")?.source).toBe(
      "GH_TOKEN",
    );
  });

  it("trims values and ignores blank ones", () => {
    expect(resolveGitHubToken({ GH_TOKEN: "   ", GITHUB_TOKEN: " t " }, "linux")).toEqual({
      token: "t",
      source: "GITHUB_TOKEN",
    });
    expect(resolveGitHubToken({}, "linux")).toBeNull();
  });

  it("reports only the variable name as the source, never the value", () => {
    const found = resolveGitHubToken({ GH_TOKEN: SECRET }, "linux");
    expect(found?.source).toBe("GH_TOKEN");
    expect(found?.source).not.toContain(SECRET);
  });
});

describe("createCopilotRunner", () => {
  it("reports, for the manifest, the token's variable, the variables that can change a run and the PATH additions", () => {
    const created = createCopilotRunner({
      platform: "win32",
      baseEnv: {
        PATH: "C:\\Windows",
        TZ: "UTC",
        SKILLFORGE_EXTRA_PATH: "D:\\gh",
        GH_TOKEN: SECRET,
      },
    });

    expect(created).toMatchObject({
      tokenSource: "GH_TOKEN",
      influentialVariables: ["TZ"],
      addedPathDirs: ["D:\\gh"],
    });
  });
});
