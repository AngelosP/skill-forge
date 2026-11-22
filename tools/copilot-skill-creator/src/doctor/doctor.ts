import type { CopilotRunner } from "../runtime/copilot/runner.ts";
import type { PreflightReport } from "../runtime/copilot/types.ts";
import { type SandboxLeft, tryCleanup } from "../runtime/isolation/leftover.ts";
import { errorMessage } from "../utils/errors.ts";
import { redactDeep } from "../utils/redact.ts";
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
} from "./checks.ts";
import { checkArtifacts, probeSandbox, withLeftoverSandbox } from "./fs-checks.ts";
import type { CheckStatus, DoctorFacts, DoctorReport } from "./types.ts";

export interface DoctorRuntime {
  runner: Pick<CopilotRunner, "preflight">;
  sdkVersion: string;
  /** Directories appended to the runtime's PATH. */
  addedPathDirs: readonly string[];
  /** Name of the environment variable a token came from; never the token. */
  tokenSource: string | null;
}

export interface DoctorInput {
  nodeVersion: string;
  platform: string;
  model: string;
  sandboxRoot: string;
  artifactsRoot: string;
  /** Null when the SDK could not be loaded; `loadError` then says why. */
  runtime: DoctorRuntime | null;
  loadError?: string;
  /** Exact secret values that must never appear in the report. */
  knownSecrets?: readonly string[];
}

function notRun(reason: string): PreflightReport {
  const skipped = { state: "skipped", reason } as const;
  return {
    startupMs: 0,
    runtime: skipped,
    auth: skipped,
    models: skipped,
    catalog: skipped,
    surface: skipped,
    managedSettings: { source: null, failClosed: null },
    cleanup: {
      disconnected: false,
      sessionDeleted: false,
      stopped: null,
      forced: false,
      errors: [],
    },
  };
}

/**
 * Runs every check and returns the report. It sends no prompt, so it costs no premium requests,
 * and every string in the result is scrubbed of the secrets the caller knows about.
 */
export async function runDoctor(input: DoctorInput): Promise<DoctorReport> {
  const sandbox = await probeSandbox(input.sandboxRoot);

  let preflight: PreflightReport | null = null;
  let defect: string | null = null;
  let left: SandboxLeft | null = null;
  try {
    if (input.runtime && sandbox.prepared) {
      preflight = await input.runtime.runner.preflight({
        runtimeHomeDir: sandbox.prepared.runtimeHomeDir,
        workspaceDir: sandbox.prepared.workspaceDir,
        model: input.model,
      });
    }
  } catch (error) {
    // preflight reports its own failures, so an exception here is a defect and is shown as one.
    defect = errorMessage(error);
  } finally {
    left = sandbox.prepared ? await tryCleanup(sandbox.prepared) : null;
  }

  const probes =
    preflight ??
    notRun(
      !input.runtime
        ? "The Copilot SDK could not be loaded."
        : !sandbox.prepared
          ? "No usable sandbox."
          : "The runtime probe did not complete.",
    );
  if (defect !== null) {
    probes.runtime = { state: "failed", failure: { code: "INTERNAL", message: defect } };
  }

  const checks = [
    checkNode(input.nodeVersion),
    checkPlatform(input.platform),
    checkSdk(input.runtime?.sdkVersion ?? null, input.loadError),
    checkRuntime(probes.runtime),
    checkAuth(probes.auth, input.runtime?.tokenSource ?? null),
    checkModel(probes.models, input.model),
    checkIsolation(probes.catalog),
    checkSurface(probes.surface),
    checkManagedSettings(probes.managedSettings, probes.catalog),
    checkCleanup(preflight ? preflight.cleanup : null),
    left ? withLeftoverSandbox(sandbox.check, left) : sandbox.check,
    await checkArtifacts(input.artifactsRoot),
    checkPath(input.runtime?.addedPathDirs ?? []),
  ];

  const counts: Record<CheckStatus, number> = { pass: 0, warn: 0, fail: 0, info: 0, skip: 0 };
  for (const check of checks) counts[check.status] += 1;

  const sdk = input.runtime?.sdkVersion;
  const facts: DoctorFacts = {
    node: input.nodeVersion,
    platform: input.platform,
    sdk: sdk && sdk !== "unknown" ? sdk : null,
    runtime: probes.runtime.state === "ok" ? probes.runtime.value.version : null,
    protocol: probes.runtime.state === "ok" ? probes.runtime.value.protocolVersion : null,
    model: input.model,
    authType: probes.auth.state === "ok" ? probes.auth.value.authType : null,
    tokenSource: input.runtime?.tokenSource ?? null,
  };

  const report: DoctorReport = { schemaVersion: 1, ok: counts.fail === 0, checks, counts, facts };
  return redactDeep(report, { knownSecrets: input.knownSecrets ?? [] });
}
