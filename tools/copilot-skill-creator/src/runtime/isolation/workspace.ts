import { randomBytes } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { errorMessage, SkillforgeError } from "../../utils/errors.ts";
import {
  copyTreeSafe,
  hashTree,
  removeDirRobust,
  removeDirSync,
  type WalkLimits,
  walkTree,
} from "../../utils/fs-safe.ts";
import { type FileDigest, sha256File, treeDigest } from "../../utils/hash.ts";
import { canonicalize, isInside, isRemoteOrDevicePath, samePath } from "../../utils/paths.ts";
import { stopRuntimesNow } from "../emergency.ts";
import type { SandboxLeft, SandboxSweep } from "./leftover.ts";

export interface PreparedRun {
  /** Parent of the workspace and the runtime home; deleted on cleanup. */
  sandboxDir: string;
  workspaceDir: string;
  runtimeHomeDir: string;
  fixture: { sha256: string | null; files: FileDigest[] };
  cleanup(): Promise<void>;
}

export interface PrepareRunOptions {
  /** Directory under which a short random sandbox folder is created. Defaults to the OS temp dir. */
  sandboxRoot?: string;
  /** A file or directory copied into the workspace root; omitted for fixture-less cases. */
  fixturePath?: string;
  limits?: WalkLimits;
  keep?: boolean;
  /** Caller-owned integrity policy, checked after creating the workspace and just before copying. */
  beforeCopy?: () => Promise<void>;
}

/** Under the OS temp directory, which is normally outside any repository or project. */
export function defaultSandboxRoot(): string {
  return path.join(os.tmpdir(), "skillforge");
}

/**
 * Refuses roots where an evaluation could do real damage or pick up real configuration: a drive
 * root, the user's home directory itself, or any parent of it. A network share or a device is
 * refused too, before anything asks it a question: a sandbox lives on a local volume.
 */
export async function assertSafeSandboxRoot(root: string, home = os.homedir()): Promise<string> {
  if (isRemoteOrDevicePath(root)) {
    throw new SkillforgeError(
      "UNSAFE_WORKSPACE",
      `Refusing to use a network share or device as the sandbox: ${root}`,
    );
  }
  const canonical = await canonicalize(root);
  const parsed = path.parse(canonical);
  if (samePath(canonical, parsed.root)) {
    throw new SkillforgeError(
      "UNSAFE_WORKSPACE",
      `Refusing to use a filesystem root as the sandbox: ${canonical}`,
    );
  }
  const canonicalHome = await canonicalize(home);
  if (samePath(canonical, canonicalHome) || isInside(canonical, canonicalHome)) {
    throw new SkillforgeError(
      "UNSAFE_WORKSPACE",
      `Refusing to use the home directory (or one of its parents) as the sandbox: ${canonical}`,
    );
  }
  return canonical;
}

/**
 * The failure that stopped a workspace being made, told together with the news that its half-made
 * folder could not be removed either. The first failure keeps its code and its place at the front
 * of the message, because it is the one that explains what went wrong; the folder is named in
 * `details.leftoverSandbox` so that whoever catches this can say what to delete.
 */
function withLeftoverSandbox(
  original: unknown,
  sandboxDir: string,
  removal: unknown,
): SkillforgeError {
  const first = original instanceof SkillforgeError ? original : null;
  return new SkillforgeError(
    first?.code ?? "INTERNAL",
    `${errorMessage(original)} The half-made workspace could not be removed either: ${errorMessage(removal)}`,
    {
      details: {
        ...first?.details,
        leftoverSandbox: sandboxDir,
        leftoverReason: errorMessage(removal),
      },
      cause: original,
    },
  );
}

/** The half-made workspace that `prepareRun` could not remove after failing, or null. */
export function leftoverSandboxOf(error: unknown): SandboxLeft | null {
  if (!(error instanceof SkillforgeError)) return null;
  const { leftoverSandbox, leftoverReason } = error.details ?? {};
  if (typeof leftoverSandbox !== "string") return null;
  return {
    dir: leftoverSandbox,
    reason: typeof leftoverReason === "string" ? leftoverReason : "it could not be removed",
  };
}

/**
 * The sandboxes this process has made and not yet removed. A process that is cut short by a second
 * Ctrl-C, or by a closed console, cannot wait for the orderly cleanup, so this is what it removes.
 * A sandbox leaves the set only once it is gone from the disk, and a kept one is never in it.
 */
const activeSandboxes = new Set<string>();

export function activeSandboxDirs(): string[] {
  return [...activeSandboxes];
}

/**
 * Removes every listed sandbox without waiting; a sandbox that will not go is reported, not thrown.
 * The runtimes this process started are ended first, because each one works inside its sandbox.
 */
export function removeActiveSandboxesSync(): SandboxSweep {
  stopRuntimesNow();
  const sweep: SandboxSweep = { removed: [], failed: [] };
  for (const dir of activeSandboxes) {
    try {
      removeDirSync(dir);
      activeSandboxes.delete(dir);
      sweep.removed.push(dir);
    } catch (error) {
      sweep.failed.push({ dir, reason: errorMessage(error) });
    }
  }
  return sweep;
}

export async function prepareRun(options: PrepareRunOptions = {}): Promise<PreparedRun> {
  const root = await assertSafeSandboxRoot(options.sandboxRoot ?? defaultSandboxRoot());
  await mkdir(root, { recursive: true });
  // A short random name keeps every path the runtime creates well under the Windows limit.
  const sandboxDir = path.join(root, randomBytes(4).toString("hex"));
  const workspaceDir = path.join(sandboxDir, "ws");
  const runtimeHomeDir = path.join(sandboxDir, "home");
  activeSandboxes.add(sandboxDir);

  let fixture: PreparedRun["fixture"] = { sha256: null, files: [] };
  try {
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(runtimeHomeDir, { recursive: true });
    if (options.fixturePath) {
      const info = await stat(options.fixturePath).catch(() => null);
      if (!info) {
        throw new SkillforgeError("NOT_FOUND", `Fixture not found: ${options.fixturePath}`);
      }
      await options.beforeCopy?.();
      const source = await hashTree(options.fixturePath, options.limits);
      const copied = await copyTreeSafe(options.fixturePath, workspaceDir, options.limits);
      const copiedHash = treeDigest(copied);
      if (copiedHash !== source.sha256) {
        throw new SkillforgeError("INTERNAL", "Fixture copy does not match its source hash.");
      }
      fixture = { sha256: source.sha256, files: source.files };
    } else {
      await options.beforeCopy?.();
    }
  } catch (error) {
    try {
      await removeDirRobust(sandboxDir);
      activeSandboxes.delete(sandboxDir);
    } catch (removal) {
      throw withLeftoverSandbox(error, sandboxDir, removal);
    }
    throw error;
  }

  if (options.keep) activeSandboxes.delete(sandboxDir);
  return {
    sandboxDir,
    workspaceDir,
    runtimeHomeDir,
    fixture,
    cleanup: async () => {
      if (options.keep) return;
      await removeDirRobust(sandboxDir);
      activeSandboxes.delete(sandboxDir);
    },
  };
}

export type OutputStatus = "created" | "modified" | "unchanged";

export interface OutputFile {
  relativePath: string;
  absolutePath: string;
  sha256: string;
  bytes: number;
  status: OutputStatus;
}

export const MAX_OUTPUT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_OUTPUT_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_OUTPUT_FILES = 500;

/**
 * Inventories every file in the workspace after a run and classifies it against the fixture hashes
 * taken before the run. Links are refused, and oversized trees are rejected rather than truncated.
 */
export async function collectOutputs(
  workspaceDir: string,
  baseline: readonly FileDigest[],
): Promise<OutputFile[]> {
  const before = new Map(baseline.map((f) => [f.relativePath, f.sha256]));
  const walked = await walkTree(workspaceDir, {
    maxFiles: MAX_OUTPUT_FILES,
    maxTotalBytes: MAX_OUTPUT_TOTAL_BYTES,
  });
  const outputs: OutputFile[] = [];
  for (const file of walked.files) {
    if (file.bytes > MAX_OUTPUT_FILE_BYTES) {
      throw new SkillforgeError(
        "OUTPUT_TOO_LARGE",
        `Output file ${file.relativePath} is ${file.bytes} bytes (limit ${MAX_OUTPUT_FILE_BYTES}).`,
      );
    }
    const sha256 = await sha256File(file.absolutePath);
    const original = before.get(file.relativePath);
    outputs.push({
      relativePath: file.relativePath,
      absolutePath: file.absolutePath,
      sha256,
      bytes: file.bytes,
      status: original === undefined ? "created" : original === sha256 ? "unchanged" : "modified",
    });
  }
  return outputs;
}

/** Fixture files that no longer exist after the run (deleted by the agent). */
export function deletedFixtureFiles(
  baseline: readonly FileDigest[],
  outputs: readonly OutputFile[],
): string[] {
  const present = new Set(outputs.map((o) => o.relativePath));
  return baseline.filter((f) => !present.has(f.relativePath)).map((f) => f.relativePath);
}
