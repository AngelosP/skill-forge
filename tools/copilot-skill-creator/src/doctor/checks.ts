import { isSupportedNode, SUPPORTED_NODE, VERIFIED } from "../runtime/compat.ts";
import type { PreflightReport } from "../runtime/copilot/types.ts";
import { TOKEN_ENV_VARS } from "../runtime/isolation/env.ts";
import type { ErrorCode } from "../utils/errors.ts";
import type { CheckStatus, DoctorCheck } from "./types.ts";

export function makeCheck(
  id: string,
  title: string,
  status: CheckStatus,
  detail: string,
  hint?: string,
): DoctorCheck {
  return { id, title, status, detail, ...(hint ? { hint } : {}) };
}

export function checkNode(version: string): DoctorCheck {
  if (!isSupportedNode(version)) {
    return makeCheck(
      "node",
      "Node.js",
      "fail",
      `Node.js ${version} is outside the supported range (${SUPPORTED_NODE}).`,
      "Install a supported Node.js release from https://nodejs.org/ and run the command again.",
    );
  }
  const major = Number(version.replace(/^v/, "").split(".")[0]);
  return makeCheck(
    "node",
    "Node.js",
    "pass",
    major === VERIFIED.nodeMajor
      ? `${version} (supported range: ${SUPPORTED_NODE})`
      : `${version} is in the supported range, but this tool has only been exercised on Node ${VERIFIED.nodeMajor}.x.`,
  );
}

export function checkPlatform(platform: string): DoctorCheck {
  if (platform === VERIFIED.platform) {
    return makeCheck(
      "platform",
      "Platform",
      "pass",
      `${platform}, the platform this tool was verified on.`,
    );
  }
  return makeCheck(
    "platform",
    "Platform",
    "warn",
    `${platform}: path handling, PATH resolution and process cleanup have only been verified on Windows.`,
    "Run the live smoke tests (npm run test:live) here before trusting results.",
  );
}

export function checkSdk(sdkVersion: string | null, loadError: string | undefined): DoctorCheck {
  if (loadError !== undefined) {
    return makeCheck(
      "sdk",
      "Copilot SDK",
      "fail",
      `@github/copilot-sdk could not be loaded: ${loadError}`,
      "Run `npm ci` in the skillforge project directory to restore the pinned SDK and its platform package.",
    );
  }
  if (sdkVersion === null || sdkVersion === "unknown") {
    return makeCheck(
      "sdk",
      "Copilot SDK",
      "warn",
      `The installed @github/copilot-sdk version could not be determined; the verified version is ${VERIFIED.sdk}.`,
    );
  }
  if (sdkVersion === VERIFIED.sdk) {
    return makeCheck(
      "sdk",
      "Copilot SDK",
      "pass",
      `@github/copilot-sdk ${sdkVersion}, the verified version.`,
    );
  }
  return makeCheck(
    "sdk",
    "Copilot SDK",
    "warn",
    `@github/copilot-sdk ${sdkVersion}; this tool was verified against ${VERIFIED.sdk}.`,
    "The skill and command RPCs it relies on are experimental in the SDK, so another version may behave differently. Run `npm run test:live` before trusting results.",
  );
}

function startHint(code: ErrorCode): string {
  if (code === "TIMEOUT") {
    return "The runtime did not respond in time. Try again; if it persists, check whether security software is blocking the runtime bundled with the SDK.";
  }
  return "Run `npm ci` in the skillforge project directory to restore the SDK and its platform package, then try again.";
}

export function checkRuntime(probe: PreflightReport["runtime"]): DoctorCheck {
  if (probe.state === "skipped")
    return makeCheck("runtime", "Copilot runtime", "skip", probe.reason);
  if (probe.state === "failed") {
    if (probe.failure.code === "INTERNAL") {
      return makeCheck(
        "runtime",
        "Copilot runtime",
        "fail",
        `The runtime probe failed unexpectedly: ${probe.failure.message}`,
        "This is a defect in skillforge rather than in your setup; please report it.",
      );
    }
    return makeCheck(
      "runtime",
      "Copilot runtime",
      "fail",
      `The runtime did not start: ${probe.failure.message}`,
      startHint(probe.failure.code),
    );
  }
  const { version, protocolVersion } = probe.value;
  const described = `${version ?? "an unknown version"}, protocol ${protocolVersion ?? "unknown"}`;
  if (version === VERIFIED.runtime && protocolVersion === VERIFIED.protocol) {
    return makeCheck("runtime", "Copilot runtime", "pass", `${described}, the verified runtime.`);
  }
  return makeCheck(
    "runtime",
    "Copilot runtime",
    "warn",
    `${described}; this tool was verified against ${VERIFIED.runtime}, protocol ${VERIFIED.protocol}.`,
    "Run `npm run test:live` before trusting results.",
  );
}

const SIGN_IN_HINT = `Run \`gh auth login\`, or set one of ${TOKEN_ENV_VARS.join(", ")} to a token with Copilot access. If \`gh\` is installed somewhere unusual, add its folder to SKILLFORGE_EXTRA_PATH.`;

export function checkAuth(probe: PreflightReport["auth"], tokenSource: string | null): DoctorCheck {
  if (probe.state === "skipped") return makeCheck("auth", "Authentication", "skip", probe.reason);
  if (probe.state === "failed") {
    return makeCheck(
      "auth",
      "Authentication",
      "fail",
      `The authentication status could not be read: ${probe.failure.message}`,
      SIGN_IN_HINT,
    );
  }
  if (!probe.value.isAuthenticated) {
    return makeCheck(
      "auth",
      "Authentication",
      "fail",
      tokenSource === null
        ? "The Copilot runtime reports that no one is signed in."
        : `The token read from ${tokenSource} was not accepted.`,
      tokenSource === null
        ? SIGN_IN_HINT
        : `Check that ${tokenSource} holds a current token for an account with Copilot access, or unset it to use your \`gh\` sign-in.`,
    );
  }
  const via = probe.value.authType ? ` via ${probe.value.authType}` : "";
  const token =
    tokenSource === null ? "" : `; the token comes from ${tokenSource} (value not shown)`;
  return makeCheck("auth", "Authentication", "pass", `Authenticated${via}${token}.`);
}

const MODEL_LIST_LIMIT = 8;

/** `flag` is the option that chose the model, which the hint tells the user to change. */
export function checkModel(
  probe: PreflightReport["models"],
  model: string,
  flag = "--model",
): DoctorCheck {
  if (probe.state === "skipped") return makeCheck("model", "Model", "skip", probe.reason);
  if (probe.state === "failed") {
    return makeCheck(
      "model",
      "Model",
      "fail",
      `The model list could not be read: ${probe.failure.message}`,
      "Check the network connection and your sign-in, then run the command again.",
    );
  }
  const models = probe.value;
  if (models.length === 0) {
    return makeCheck(
      "model",
      "Model",
      "fail",
      "The runtime offers no models to this account.",
      "Check that the signed-in account has an active Copilot plan.",
    );
  }
  const usable = models.filter((m) => m.enabled !== false).map((m) => m.id);
  const alternatives = `Choose one with ${flag}. Available: ${usable.slice(0, MODEL_LIST_LIMIT).join(", ")}${
    usable.length > MODEL_LIST_LIMIT ? `, and ${usable.length - MODEL_LIST_LIMIT} more` : ""
  }.`;
  const found = models.find((m) => m.id === model);
  if (!found) {
    return makeCheck(
      "model",
      "Model",
      "fail",
      `Model "${model}" is not offered to this account.`,
      alternatives,
    );
  }
  if (found.enabled === false) {
    return makeCheck(
      "model",
      "Model",
      "fail",
      `Model "${model}" is disabled by policy.`,
      alternatives,
    );
  }
  return makeCheck(
    "model",
    "Model",
    "pass",
    `"${model}" is available (${models.length} models offered).`,
  );
}

export function checkIsolation(probe: PreflightReport["catalog"]): DoctorCheck {
  if (probe.state === "skipped")
    return makeCheck("isolation", "Isolated session", "skip", probe.reason);
  if (probe.state === "failed") {
    return makeCheck(
      "isolation",
      "Isolated session",
      "fail",
      `An isolated session could not be opened: ${probe.failure.message}`,
      "No run can start until a session can be created; resolve the error above and run the command again.",
    );
  }
  if (probe.value.length === 0) {
    return makeCheck(
      "isolation",
      "Isolated session",
      "pass",
      "A session given no skill directories lists no skills, so no-skill baselines stay clean.",
    );
  }
  const names = probe.value.map((s) => s.name).join(", ");
  return makeCheck(
    "isolation",
    "Isolated session",
    "fail",
    `A session given no skills still lists ${probe.value.length}: ${names}.`,
    "With/without comparisons would be contaminated. Do not trust them until this is understood; the runtime's skill discovery is leaking into isolated sessions.",
  );
}

export function checkSurface(probe: PreflightReport["surface"]): DoctorCheck {
  if (probe.state === "skipped") {
    return makeCheck("surface", "Tool and MCP surface", "skip", probe.reason);
  }
  if (probe.state === "failed") {
    return makeCheck(
      "surface",
      "Tool and MCP surface",
      "warn",
      `The runtime would not report what the session can reach: ${probe.failure.message}`,
      "Runs still work, but their isolation is not verified before the first prompt. Each run checks it again after the turn.",
    );
  }
  const { ok, tools, mcpServers, problems } = probe.value;
  if (ok === false) {
    return makeCheck(
      "surface",
      "Tool and MCP surface",
      "fail",
      problems.join(" "),
      "Runs would be blocked as contaminated. If a server is new in this runtime, add its name to DISABLED_MCP_SERVERS in src/runtime/isolation/surface.ts.",
    );
  }
  const offered = tools === null ? "unreadable" : tools.length > 0 ? tools.join(", ") : "none";
  const servers =
    mcpServers === null
      ? "unreadable"
      : mcpServers.length > 0
        ? mcpServers.map((s) => `${s.name} ${s.status}`).join(", ")
        : "none configured";
  if (ok === null) {
    return makeCheck(
      "surface",
      "Tool and MCP surface",
      "warn",
      `Only part of the surface could be read (tools: ${offered}; MCP servers: ${servers}).`,
      "These runtime calls are experimental in the SDK. Runs still work; each one checks again after the turn.",
    );
  }
  return makeCheck(
    "surface",
    "Tool and MCP surface",
    "pass",
    `Tools offered: ${offered}. MCP servers: ${servers}.`,
  );
}

export function checkManagedSettings(
  facts: PreflightReport["managedSettings"],
  session: PreflightReport["catalog"],
): DoctorCheck {
  if (session.state === "skipped") {
    return makeCheck("managed-settings", "Managed settings", "skip", session.reason);
  }
  if (facts.source === null) {
    return makeCheck(
      "managed-settings",
      "Managed settings",
      "info",
      "The runtime did not report whether managed settings apply.",
    );
  }
  if (facts.source === "none" && facts.failClosed !== true) {
    return makeCheck(
      "managed-settings",
      "Managed settings",
      "pass",
      "No organization-managed settings apply (source: none).",
    );
  }
  return makeCheck(
    "managed-settings",
    "Managed settings",
    "warn",
    `Managed settings apply (source: ${facts.source}, failClosed: ${String(facts.failClosed)}).`,
    "Organization policy can restrict tools, models or approvals. skillforge honors managed approvals and never overrides them; if runs are blocked, ask the policy owner.",
  );
}

export function checkPath(addedPathDirs: readonly string[]): DoctorCheck {
  if (addedPathDirs.length === 0) {
    return makeCheck(
      "path",
      "Runtime PATH",
      "info",
      "No directories were appended to the runtime's PATH.",
    );
  }
  return makeCheck(
    "path",
    "Runtime PATH",
    "info",
    `Appended to the runtime's PATH so it can find the GitHub CLI: ${addedPathDirs.join("; ")}`,
  );
}

/** A runtime that has to be force-stopped is a leaked process waiting to happen, so it is surfaced. */
export function checkCleanup(cleanup: PreflightReport["cleanup"] | null): DoctorCheck {
  if (cleanup === null || cleanup.stopped === null) {
    return makeCheck("cleanup", "Runtime shutdown", "skip", "The runtime was not started.");
  }
  if (cleanup.stopped && !cleanup.forced && cleanup.errors.length === 0) {
    return makeCheck("cleanup", "Runtime shutdown", "pass", "The runtime stopped cleanly.");
  }
  const problems = cleanup.errors.length > 0 ? ` ${cleanup.errors.join("; ")}` : "";
  return makeCheck(
    "cleanup",
    "Runtime shutdown",
    "warn",
    cleanup.forced
      ? `The runtime had to be force-stopped.${problems}`
      : `The runtime did not stop cleanly.${problems}`,
    "Check Task Manager for a leftover copilot-runtime process and end it if one remains.",
  );
}
