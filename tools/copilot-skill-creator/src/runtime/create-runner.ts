import { existsSync } from "node:fs";
import { CopilotRunner, type RunnerLimits } from "./copilot/runner.ts";
import { readSdkVersion } from "./copilot/sdk-adapt.ts";
import { createSdkPort } from "./copilot/sdk-port.ts";
import type { PortFactory } from "./copilot/types.ts";
import { buildRuntimeEnv, resolveExtraPath, resolveGitHubToken } from "./isolation/env.ts";

export interface CreateRunnerOptions {
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  limits?: Partial<RunnerLimits>;
  /** Lets a test interpose on the real SDK port, for example to fire a signal at a chosen step. */
  wrapPort?: (factory: PortFactory) => PortFactory;
}

export interface CreatedRunner {
  runner: CopilotRunner;
  sdkVersion: string;
  /** Directories appended to the runtime's PATH (for example where `gh` lives). */
  addedPathDirs: string[];
  /** Names of the passed variables that can change a run; never their values. */
  influentialVariables: string[];
  /** Name of the environment variable the token came from; never the token itself. */
  tokenSource: string | null;
}

/**
 * Builds the production runner: the real SDK port, an allowlisted child environment, and an
 * explicit token (if any) passed through the SDK's `gitHubToken` option rather than the env.
 */
export function createCopilotRunner(options: CreateRunnerOptions = {}): CreatedRunner {
  const baseEnv = options.baseEnv ?? process.env;
  const platform = options.platform ?? process.platform;
  const { env, addedPathDirs, influentialVariables } = buildRuntimeEnv({
    baseEnv,
    platform,
    extraPath: resolveExtraPath(baseEnv, platform, existsSync),
  });
  const token = resolveGitHubToken(baseEnv, platform);
  const sdkVersion = readSdkVersion() ?? "unknown";
  const runner = new CopilotRunner({
    portFactory: options.wrapPort ? options.wrapPort(createSdkPort) : createSdkPort,
    sdkVersion,
    env,
    ...(token ? { gitHubToken: token.token } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
  });
  return {
    runner,
    sdkVersion,
    addedPathDirs,
    influentialVariables,
    tokenSource: token?.source ?? null,
  };
}
