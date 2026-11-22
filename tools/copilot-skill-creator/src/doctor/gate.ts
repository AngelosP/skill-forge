import type { CopilotRunner } from "../runtime/copilot/runner.ts";
import type { PreflightReport, Probe } from "../runtime/copilot/types.ts";
import {
  CHECK_SOURCE,
  type Leftover,
  leftoverLines,
  leftoverOf,
  tryCleanup,
  withLeftovers,
} from "../runtime/isolation/leftover.ts";
import { prepareRun } from "../runtime/isolation/workspace.ts";
import { type ErrorCode, SkillforgeError } from "../utils/errors.ts";
import {
  checkAuth,
  checkCleanup,
  checkIsolation,
  checkManagedSettings,
  checkModel,
  checkRuntime,
  checkSurface,
} from "./checks.ts";
import type { DoctorCheck } from "./types.ts";

interface GateStep {
  check: DoctorCheck;
  probe: Probe<unknown>;
  /** The code when the probe ran but found a problem; a probe that failed carries its own. */
  code: ErrorCode;
}

/** A model other than the main one that sessions will use, and the option that chose it. */
export interface ExtraModel {
  model: string;
  flag: string;
}

function gateSteps(
  report: PreflightReport,
  model: string,
  tokenSource: string | null,
  extraModels: readonly ExtraModel[],
): GateStep[] {
  const extra = extraModels.filter(
    (other, index) =>
      other.model !== model && extraModels.findIndex((o) => o.model === other.model) === index,
  );
  return [
    { check: checkRuntime(report.runtime), probe: report.runtime, code: "ENVIRONMENT" },
    { check: checkAuth(report.auth, tokenSource), probe: report.auth, code: "AUTH_MISSING" },
    { check: checkModel(report.models, model), probe: report.models, code: "MODEL_UNAVAILABLE" },
    ...extra.map((other) => ({
      check: checkModel(report.models, other.model, other.flag),
      probe: report.models,
      code: "MODEL_UNAVAILABLE" as const,
    })),
    {
      check: checkIsolation(report.catalog),
      probe: report.catalog,
      code: "CONTAMINATED_CATALOG",
    },
    { check: checkSurface(report.surface), probe: report.surface, code: "CONTAMINATED_SURFACE" },
  ];
}

export interface GateDeps {
  runner: Pick<CopilotRunner, "preflight">;
  /** The name of the variable the token came from, for the authentication message. */
  tokenSource?: string | null;
}

export interface GateResult {
  report: PreflightReport;
  /** Things the preflight noticed that do not stop a session from running. */
  warnings: string[];
  /** What the check could not clean up: a runtime that may still be running, or its workspace. */
  leftovers: Leftover[];
}

/**
 * Asks the runtime, without sending a prompt, whether sessions can run at all: it must start, be
 * signed in, offer the model, and keep an isolated session free of skills and MCP servers. A
 * failure is raised before anything is written, so a machine that cannot run sessions is told so
 * for nothing. Benchmarks and authoring sessions share it because both need the same isolation.
 */
export async function preflightGate(
  deps: GateDeps,
  sandboxRoot: string,
  model: string,
  startupTimeoutMs: number | undefined,
  extraModels: readonly ExtraModel[] = [],
): Promise<GateResult> {
  const prepared = await prepareRun({ sandboxRoot });
  let report: PreflightReport | null = null;
  let crash: unknown;
  try {
    report = await deps.runner.preflight({
      runtimeHomeDir: prepared.runtimeHomeDir,
      workspaceDir: prepared.workspaceDir,
      model,
      ...(startupTimeoutMs === undefined ? {} : { startupTimeoutMs }),
    });
  } catch (error) {
    crash = error;
  }
  // The workspace is removed either way, and what could not be cleaned up is told, not swallowed.
  const leftover = leftoverOf(CHECK_SOURCE, {
    runtime: report?.cleanup ?? null,
    sandbox: await tryCleanup(prepared),
  });
  const leftovers = leftover === null ? [] : [leftover];
  if (report === null) throw withLeftovers(crash, leftovers);

  const steps = gateSteps(report, model, deps.tokenSource ?? null, extraModels);
  for (const step of steps) {
    if (step.check.status !== "fail") continue;
    const code = step.probe.state === "failed" ? step.probe.failure.code : step.code;
    const hint = step.check.hint ? `\n${step.check.hint}` : "";
    throw new SkillforgeError(
      code,
      `${step.check.title}: ${step.check.detail}${hint}${leftoverLines(leftovers)}`,
    );
  }
  const noticed = [
    ...steps.map((step) => step.check),
    checkManagedSettings(report.managedSettings, report.catalog),
    // A runtime that was not stopped is told as a leftover, with what to do about it.
    ...(leftover?.runtimeNotStopped ? [] : [checkCleanup(report.cleanup)]),
  ];
  const warnings = noticed
    .filter((check) => check.status === "warn")
    .map((check) => `${check.title}: ${check.detail}`);
  return { report, warnings, leftovers };
}
