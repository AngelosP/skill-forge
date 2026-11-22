import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { errorCode, SkillforgeError } from "./errors.ts";
import { type FileDigest, sha256File, treeDigest } from "./hash.ts";
import { canonicalize, samePath, toPosix } from "./paths.ts";

export interface TreeFile {
  /** Relative to the walked root, forward slashes. */
  relativePath: string;
  absolutePath: string;
  bytes: number;
}

export interface WalkResult {
  /** Canonical (link-resolved) root that was walked. */
  root: string;
  files: TreeFile[];
  directories: string[];
}

export interface WalkLimits {
  maxFiles?: number;
  maxTotalBytes?: number;
  /**
   * Prunes an entry, and everything beneath a directory, by its forward-slash relative path. A
   * pruned entry is neither listed nor inspected, so a link inside it is not refused.
   */
  exclude?: (relativePath: string) => boolean;
}

/**
 * Enumerates a directory tree and refuses every symlink, junction and special file inside it.
 * The root itself may be a link (the user pointed at it explicitly); it is resolved first.
 */
export async function walkTree(root: string, limits: WalkLimits = {}): Promise<WalkResult> {
  const canonicalRoot = await canonicalize(root);
  const rootStat = await stat(canonicalRoot).catch(() => null);
  if (!rootStat?.isDirectory()) {
    throw new SkillforgeError("NOT_FOUND", `Not a directory: ${root}`);
  }
  const maxFiles = limits.maxFiles ?? 5000;
  const maxTotalBytes = limits.maxTotalBytes ?? 200 * 1024 * 1024;
  const files: TreeFile[] = [];
  const directories: string[] = [];
  let totalBytes = 0;
  const pending: Array<{ absolute: string; relative: string }> = [
    { absolute: canonicalRoot, relative: "" },
  ];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    const entries = (await readdir(current.absolute, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const absolute = path.join(current.absolute, entry.name);
      const relative = current.relative ? `${current.relative}/${entry.name}` : entry.name;
      if (limits.exclude?.(relative)) continue;
      const info = await lstat(absolute);
      if (info.isSymbolicLink() || entry.isSymbolicLink()) {
        throw new SkillforgeError(
          "LINK_REFUSED",
          `Refusing symlink or junction inside tree: ${relative}`,
          {
            details: { path: absolute },
          },
        );
      }
      if (info.isDirectory()) {
        // Defence in depth: a mount point can look like a plain directory to lstat.
        const real = await realpath(absolute);
        if (!samePath(real, absolute)) {
          throw new SkillforgeError(
            "LINK_REFUSED",
            `Refusing reparse point inside tree: ${relative}`,
            {
              details: { path: absolute, resolvedTo: real },
            },
          );
        }
        directories.push(relative);
        pending.push({ absolute, relative });
      } else if (info.isFile()) {
        files.push({ relativePath: relative, absolutePath: absolute, bytes: info.size });
        totalBytes += info.size;
        if (files.length > maxFiles || totalBytes > maxTotalBytes) {
          throw new SkillforgeError(
            "OUTPUT_TOO_LARGE",
            `Tree exceeds limits (${maxFiles} files / ${maxTotalBytes} bytes): ${root}`,
          );
        }
      } else {
        throw new SkillforgeError("LINK_REFUSED", `Refusing special file inside tree: ${relative}`);
      }
    }
  }
  files.sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1));
  directories.sort();
  return { root: canonicalRoot, files, directories };
}

export interface TreeHash {
  sha256: string;
  files: FileDigest[];
}

/** Content hash of a directory (or a single file) that does not depend on timestamps or order. */
export async function hashTree(target: string, limits: WalkLimits = {}): Promise<TreeHash> {
  const info = await stat(target).catch(() => null);
  if (!info) throw new SkillforgeError("NOT_FOUND", `Path does not exist: ${target}`);
  if (info.isFile()) {
    const digest: FileDigest = {
      relativePath: path.basename(target),
      sha256: await sha256File(target),
      bytes: info.size,
    };
    return { sha256: treeDigest([digest]), files: [digest] };
  }
  const walked = await walkTree(target, limits);
  const files: FileDigest[] = [];
  for (const file of walked.files) {
    files.push({
      relativePath: file.relativePath,
      sha256: await sha256File(file.absolutePath),
      bytes: file.bytes,
    });
  }
  return { sha256: treeDigest(files), files };
}

/**
 * Copies a directory tree (or one file into `dest`) after verifying it contains no links, then
 * re-hashes the copy. Returns the digests of the copied files.
 */
export async function copyTreeSafe(
  src: string,
  dest: string,
  limits: WalkLimits = {},
): Promise<FileDigest[]> {
  const info = await stat(src).catch(() => null);
  if (!info) throw new SkillforgeError("NOT_FOUND", `Path does not exist: ${src}`);
  await mkdir(dest, { recursive: true });
  const existing = await readdir(dest);
  if (existing.length > 0) {
    throw new SkillforgeError("ARTIFACT_EXISTS", `Destination is not empty: ${dest}`);
  }
  if (info.isFile()) {
    const target = path.join(dest, path.basename(src));
    await copyFile(src, target);
    const digest: FileDigest = {
      relativePath: path.basename(src),
      sha256: await sha256File(target),
      bytes: info.size,
    };
    if (digest.sha256 !== (await sha256File(src))) {
      throw new SkillforgeError("INTERNAL", `Copy verification failed for ${src}`);
    }
    return [digest];
  }
  const walked = await walkTree(src, limits);
  for (const dir of walked.directories) {
    await mkdir(path.join(dest, ...dir.split("/")), { recursive: true });
  }
  const copied: FileDigest[] = [];
  for (const file of walked.files) {
    const target = path.join(dest, ...file.relativePath.split("/"));
    await copyFile(file.absolutePath, target);
    const sha256 = await sha256File(target);
    if (sha256 !== (await sha256File(file.absolutePath))) {
      throw new SkillforgeError("INTERNAL", `Copy verification failed for ${file.relativePath}`);
    }
    copied.push({ relativePath: file.relativePath, sha256, bytes: file.bytes });
  }
  return copied;
}

/** Deletes a directory, retrying briefly because Windows may still hold handles on it. */
export async function removeDirRobust(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}

/** Errors on which Windows may let a folder go a moment later. */
const RETRIED_REMOVAL_CODES: ReadonlySet<string> = new Set([
  "EBUSY",
  "EPERM",
  "ENOTEMPTY",
  "EMFILE",
  "ENFILE",
]);

/**
 * Deletes a directory without waiting on the event loop, for a process that is about to end. A
 * process that was ended a moment ago can still hold the folder for a few milliseconds, so a
 * refusal is retried a few times, each after a slightly longer pause. The retries are made here
 * because `rmSync`'s own `maxRetries` does not retry `EBUSY` on the folder itself in Node 22.
 */
export function removeDirSync(dir: string): void {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt > 5 || code === undefined || !RETRIED_REMOVAL_CODES.has(code)) throw error;
      Atomics.wait(pause, 0, 0, attempt * 25);
    }
  }
}

/** Writes a file that must not already exist; run artifacts are never overwritten. */
export async function writeFileImmutable(file: string, data: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(file, data, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new SkillforgeError(
        "ARTIFACT_EXISTS",
        `Refusing to overwrite existing artifact: ${file}`,
      );
    }
    throw error;
  }
}

export async function writeJsonImmutable(file: string, value: unknown): Promise<void> {
  await writeFileImmutable(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Writes a derived artifact (a report) that may be regenerated; everything else uses the
 * immutable writers. The content goes to a temporary file that is renamed over the destination,
 * so a reader never sees half a report. A link or folder at the destination is refused rather
 * than written through, because the folder may have come from someone else.
 */
export async function writeDerivedFile(file: string, data: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const existing = await lstat(file).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (existing && !existing.isFile()) {
    throw new SkillforgeError(
      "LINK_REFUSED",
      `Refusing to replace ${file}: it is a link or a folder, not a regular file.`,
    );
  }
  const temporary = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, data, { flag: "wx" });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export interface LimitedText {
  text: string;
  bytes: number;
  truncated: boolean;
}

/** Reads at most `maxBytes` of a file as UTF-8 text without loading oversized files fully. */
export async function readTextLimited(file: string, maxBytes: number): Promise<LimitedText> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    if (length > 0) await handle.read(buffer, 0, length, 0);
    return { text: buffer.toString("utf8"), bytes: size, truncated: size > maxBytes };
  } finally {
    await handle.close();
  }
}

export function relativeFromRoot(root: string, absolute: string): string {
  return toPosix(path.relative(root, absolute));
}

/** JSON with recursively sorted keys, for hashing logically identical documents identically. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}
