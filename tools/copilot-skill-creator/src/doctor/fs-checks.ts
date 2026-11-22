import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { type SandboxLeft, tryCleanup } from "../runtime/isolation/leftover.ts";
import { leftoverSandboxOf, type PreparedRun, prepareRun } from "../runtime/isolation/workspace.ts";
import { errorMessage } from "../utils/errors.ts";
import { makeCheck } from "./checks.ts";
import type { DoctorCheck } from "./types.ts";

/**
 * Some Windows tools fail on paths longer than 260 characters, and the runtime nests its own
 * folders under the sandbox, so the sandbox directory itself gets a modest budget.
 */
export const SANDBOX_PATH_BUDGET = 100;

function insideGitRepository(start: string): boolean {
  let current = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

export interface SandboxProbe {
  check: DoctorCheck;
  /** The sandbox that was verified, left in place for the caller to use and then clean up. */
  prepared: PreparedRun | null;
}

/**
 * The sandbox check once the probe's sandbox could not be removed at the end. A check that passed
 * becomes a warning, because the folder is still on disk; one that already warned or failed keeps
 * its status.
 */
export function withLeftoverSandbox(check: DoctorCheck, left: SandboxLeft): DoctorCheck {
  const remedy = `Delete ${left.dir} once nothing is using it.`;
  return makeCheck(
    check.id,
    check.title,
    check.status === "pass" ? "warn" : check.status,
    `${check.detail} The sandbox folder ${left.dir} could not be removed: ${left.reason}`,
    check.hint ? `${check.hint} ${remedy}` : remedy,
  );
}

/**
 * Creates a sandbox exactly as a real run would and round-trips a file through it. The caller owns
 * `prepared` and must call `prepared.cleanup()`.
 */
export async function probeSandbox(root: string): Promise<SandboxProbe> {
  let prepared: PreparedRun;
  try {
    prepared = await prepareRun({ sandboxRoot: root });
  } catch (error) {
    const stuck = leftoverSandboxOf(error);
    return {
      check: makeCheck(
        "sandbox",
        "Sandbox",
        "fail",
        `A sandbox cannot be created under ${root}: ${errorMessage(error)}${
          stuck ? ` Its half-made folder ${stuck.dir} is still there.` : ""
        }`,
        stuck
          ? `Delete ${stuck.dir} once nothing is using it, and pass --sandbox-root with a short, writable folder outside your home directory.`
          : "Pass --sandbox-root with a short, writable folder outside your home directory.",
      ),
      prepared: null,
    };
  }

  try {
    // A space and non-ASCII characters in a folder and file name are what real fixtures contain.
    const dir = path.join(prepared.workspaceDir, "probe dir \u00fcn\u00ef");
    const file = path.join(dir, "\u00e9.txt");
    await mkdir(dir, { recursive: true });
    await writeFile(file, "ok");
    if ((await readFile(file, "utf8")) !== "ok") {
      throw new Error("A file read back differently from what was written.");
    }
    await rm(dir, { recursive: true, force: true });
  } catch (error) {
    const left = await tryCleanup(prepared);
    return {
      check: makeCheck(
        "sandbox",
        "Sandbox",
        "fail",
        `The sandbox under ${root} is not usable: ${errorMessage(error)}${
          left ? ` The sandbox folder ${left.dir} could not be removed either: ${left.reason}` : ""
        }`,
        left
          ? `Delete ${left.dir} once nothing is using it, and pass --sandbox-root with a short, writable folder outside your home directory.`
          : "Pass --sandbox-root with a short, writable folder outside your home directory.",
      ),
      prepared: null,
    };
  }

  if (prepared.sandboxDir.length > SANDBOX_PATH_BUDGET) {
    return {
      check: makeCheck(
        "sandbox",
        "Sandbox",
        "warn",
        `The sandbox path is ${prepared.sandboxDir.length} characters long (budget ${SANDBOX_PATH_BUDGET}); the runtime nests more folders under it.`,
        "Pass --sandbox-root with a shorter path to avoid Windows path-length failures.",
      ),
      prepared,
    };
  }
  if (insideGitRepository(prepared.sandboxDir)) {
    return {
      check: makeCheck(
        "sandbox",
        "Sandbox",
        "warn",
        `The sandbox root ${root} is inside a git repository.`,
        'Runs use mode "empty", which ignores repository configuration, but a sandbox outside any repository is safer. Pass --sandbox-root to move it.',
      ),
      prepared,
    };
  }
  return {
    check: makeCheck(
      "sandbox",
      "Sandbox",
      "pass",
      `${root} is writable, and a file in a folder with a space and non-ASCII characters round-tripped.`,
    ),
    prepared,
  };
}

async function nearestExistingDirectory(target: string): Promise<string> {
  let current = path.resolve(target);
  for (;;) {
    const info = await stat(current).catch(() => null);
    if (info) {
      if (!info.isDirectory()) throw new Error(`${current} exists but is not a directory.`);
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) throw new Error(`No existing directory contains ${target}.`);
    current = parent;
  }
}

/** Checks that run artifacts can be written without creating the artifacts folder itself. */
export async function checkArtifacts(root: string): Promise<DoctorCheck> {
  try {
    const existing = await nearestExistingDirectory(root);
    const probe = path.join(existing, `.skillforge-doctor-${randomBytes(4).toString("hex")}.tmp`);
    await writeFile(probe, "ok", { flag: "wx" });
    await rm(probe, { force: true });
    const created = path.resolve(root) === existing ? "" : " (created on first use)";
    return makeCheck(
      "artifacts",
      "Artifacts",
      "pass",
      `Run artifacts go under ${root}${created}; ${existing} is writable.`,
    );
  } catch (error) {
    return makeCheck(
      "artifacts",
      "Artifacts",
      "fail",
      `Run artifacts cannot be written under ${root}: ${errorMessage(error)}`,
      "Run skillforge from a directory you can write to.",
    );
  }
}
