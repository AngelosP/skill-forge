import { existsSync } from "node:fs";
import path from "node:path";
import type { Platform } from "../../utils/paths.ts";

/**
 * Variables the Copilot runtime legitimately needs: system location, the user's profile (so the
 * `gh` CLI finds its login), temp dirs, proxy/CA settings for corporate networks, and locale.
 * Everything else, in particular tokens, API keys and `COPILOT_HOME`, is withheld.
 */
const ALLOWLIST: readonly string[] = [
  "SystemRoot",
  "SystemDrive",
  "windir",
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "HOME",
  "USER",
  "LOGNAME",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "TMPDIR",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "USERNAME",
  "USERDOMAIN",
  "COMPUTERNAME",
  "OS",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
  "LANG",
  "LC_ALL",
  "TZ",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

/** Environment variables that carry credentials. They are passed through SDK options, never env. */
export const TOKEN_ENV_VARS: readonly string[] = [
  "SKILLFORGE_GITHUB_TOKEN",
  "COPILOT_GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
];

/**
 * Passed variables that can change what a run does: network route, trusted certificates, locale,
 * time zone and where config is looked up. A run records which of them were set, never their
 * values, because a proxy URL can carry a password.
 */
export const INFLUENTIAL_ENV_VARS: readonly string[] = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "LANG",
  "LC_ALL",
  "TZ",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
];

export interface RuntimeEnvOptions {
  baseEnv?: NodeJS.ProcessEnv;
  platform?: Platform;
  /** Extra directories to append to PATH (for example the GitHub CLI directory). */
  extraPath?: readonly string[];
}

export interface RuntimeEnv {
  env: Record<string, string>;
  /** Directories that were appended to PATH, for diagnostics. */
  addedPathDirs: string[];
  /** The names, sorted, of the passed variables in {@link INFLUENTIAL_ENV_VARS}. */
  influentialVariables: string[];
}

function lookup(env: NodeJS.ProcessEnv, name: string, platform: Platform): string | undefined {
  if (platform !== "win32") return env[name];
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

export function buildRuntimeEnv(options: RuntimeEnvOptions = {}): RuntimeEnv {
  const baseEnv = options.baseEnv ?? process.env;
  const platform = options.platform ?? process.platform;
  const env: Record<string, string> = {};
  for (const name of ALLOWLIST) {
    const value = lookup(baseEnv, name, platform);
    if (value !== undefined) env[name] = value;
  }
  const delimiter = platform === "win32" ? ";" : ":";
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  const current = env[pathKey] ?? "";
  const present = new Set(
    current
      .split(delimiter)
      .filter(Boolean)
      .map((p) => (platform === "win32" ? p.toLowerCase().replace(/[\\/]+$/, "") : p)),
  );
  const addedPathDirs: string[] = [];
  for (const dir of options.extraPath ?? []) {
    const key = platform === "win32" ? dir.toLowerCase().replace(/[\\/]+$/, "") : dir;
    if (dir.length === 0 || present.has(key)) continue;
    present.add(key);
    addedPathDirs.push(dir);
  }
  if (addedPathDirs.length > 0) {
    env[pathKey] = [current, ...addedPathDirs].filter(Boolean).join(delimiter);
  }
  const influentialVariables = INFLUENTIAL_ENV_VARS.filter(
    (name) => env[name] !== undefined,
  ).sort();
  return { env, addedPathDirs, influentialVariables };
}

/** Where the GitHub CLI is normally installed on Windows; used when it is missing from PATH. */
export function defaultGhDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates: string[] = [];
  const programFiles = lookup(env, "ProgramFiles", "win32");
  const programFilesX86 = lookup(env, "ProgramFiles(x86)", "win32");
  const localAppData = lookup(env, "LOCALAPPDATA", "win32");
  if (programFiles) candidates.push(path.win32.join(programFiles, "GitHub CLI"));
  if (programFilesX86) candidates.push(path.win32.join(programFilesX86, "GitHub CLI"));
  if (localAppData) candidates.push(path.win32.join(localAppData, "Programs", "GitHub CLI"));
  return candidates;
}

/**
 * Directories to append to PATH so the runtime can find `gh`: those named in
 * SKILLFORGE_EXTRA_PATH, plus default install locations that actually contain `gh.exe`.
 */
export function resolveExtraPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: Platform = process.platform,
  fileExists: (file: string) => boolean = existsSync,
): string[] {
  const dirs: string[] = [];
  const configured = lookup(env, "SKILLFORGE_EXTRA_PATH", platform);
  if (configured) {
    const delimiter = platform === "win32" ? ";" : ":";
    dirs.push(...configured.split(delimiter).filter(Boolean));
  }
  if (platform === "win32") {
    for (const dir of defaultGhDirs(env)) {
      if (fileExists(path.win32.join(dir, "gh.exe"))) dirs.push(dir);
    }
  }
  return dirs;
}

/** The token to pass through the SDK's `gitHubToken` option, if one is configured. */
export function resolveGitHubToken(
  env: NodeJS.ProcessEnv = process.env,
  platform: Platform = process.platform,
): { token: string; source: string } | null {
  for (const name of TOKEN_ENV_VARS) {
    const value = lookup(env, name, platform);
    if (value && value.trim().length > 0) return { token: value.trim(), source: name };
  }
  return null;
}
