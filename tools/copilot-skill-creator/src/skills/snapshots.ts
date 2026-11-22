import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, rename, stat } from "node:fs/promises";
import path from "node:path";
import { renameWithRetry } from "../authoring/place.ts";
import {
  SNAPSHOT_ID_PATTERN,
  SNAPSHOT_MANIFEST,
  SNAPSHOT_SCHEMA_VERSION,
  type SnapshotManifest,
  type SnapshotReason,
  snapshotManifestSchema,
} from "../schemas/snapshot.ts";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import {
  copyTreeSafe,
  hashTree,
  readTextLimited,
  removeDirRobust,
  writeJsonImmutable,
} from "../utils/fs-safe.ts";
import { treeDigest } from "../utils/hash.ts";
import { canonicalize, isInside, normalizeForCompare, samePath } from "../utils/paths.ts";
import { isToolSidePath, skillNameProblem, validateSkillDir } from "./validator.ts";

/** Where snapshots go unless `--store` says otherwise, relative to the working folder. */
export const DEFAULT_SNAPSHOT_STORE = path.join(".skillforge", "snapshots");

/** A manifest larger than this is not read: a real one lists at most a few thousand files. */
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;

export interface SnapshotRecord {
  manifest: SnapshotManifest;
  /** `<store>/<name>/<id>`: the manifest and the copy. */
  dir: string;
  /** `<store>/<name>/<id>/<name>`: the archived skill folder, ready to diff or apply. */
  skillDir: string;
}

export interface CreateSnapshotOptions {
  store: string;
  reason: SnapshotReason;
  note?: string | null;
  toolVersion: string;
  now?: () => Date;
  /** Stands in for `fs.rename` of the finished snapshot, so a test can make it fail. */
  rename?: (from: string, to: string) => Promise<void>;
}

export interface SnapshotProblem {
  path: string;
  message: string;
}

function stamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}-` +
    `${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}`
  );
}

function record(store: string, manifest: SnapshotManifest): SnapshotRecord {
  const dir = path.join(store, manifest.name, manifest.id);
  return { manifest, dir, skillDir: path.join(dir, manifest.name) };
}

async function readManifest(dir: string): Promise<SnapshotManifest> {
  const file = path.join(dir, SNAPSHOT_MANIFEST);
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile()) throw new Error(`no ${SNAPSHOT_MANIFEST}`);
  const { text, truncated } = await readTextLimited(file, MAX_MANIFEST_BYTES);
  if (truncated) throw new Error(`${SNAPSHOT_MANIFEST} is larger than ${MAX_MANIFEST_BYTES} bytes`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${SNAPSHOT_MANIFEST} is not JSON: ${errorMessage(error)}`);
  }
  const parsed = snapshotManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path.join(".") || "(root)";
    throw new Error(`${SNAPSHOT_MANIFEST} is not a snapshot manifest: ${where}: ${first?.message}`);
  }
  return parsed.data;
}

/** The snapshot a manifest describes must sit in the folder its id and name say. */
function placementProblem(manifest: SnapshotManifest, name: string, id: string): string | null {
  if (manifest.name !== name) return `the manifest names ${manifest.name}, not ${name}`;
  if (manifest.id !== id) return `the manifest's id is ${manifest.id}, not ${id}`;
  return null;
}

/** Re-hashes an archived copy and compares it with what its manifest says it holds. */
export async function verifySnapshot(
  snapshot: SnapshotRecord,
): Promise<{ ok: boolean; problem: string | null }> {
  try {
    const actual = await hashTree(snapshot.skillDir);
    if (actual.sha256 !== snapshot.manifest.treeSha256) {
      return {
        ok: false,
        problem: `The copy at ${snapshot.skillDir} does not match its manifest: a file was changed, added or removed after the snapshot was taken.`,
      };
    }
    return { ok: true, problem: null };
  } catch (error) {
    return { ok: false, problem: errorMessage(error) };
  }
}

/** Snapshots oldest first, from every skill or from `name` only, and the entries that could not be read. */
export async function listSnapshots(
  store: string,
  name?: string,
): Promise<{ snapshots: SnapshotRecord[]; problems: SnapshotProblem[] }> {
  const root = path.resolve(store);
  if (name !== undefined && skillNameProblem(name)) {
    throw new SkillforgeError("USAGE", `${JSON.stringify(name)} is not a skill name.`);
  }
  const snapshots: SnapshotRecord[] = [];
  const problems: SnapshotProblem[] = [];
  const entries = async (dir: string) =>
    (
      await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
        if (errorCode(error) === "ENOENT") return [];
        throw error;
      })
    ).filter((entry) => !entry.name.startsWith("."));
  const names = name === undefined ? (await entries(root)).map((entry) => entry.name) : [name];
  for (const skill of names) {
    for (const entry of await entries(path.join(root, skill))) {
      const dir = path.join(root, skill, entry.name);
      if (!entry.isDirectory()) {
        problems.push({ path: dir, message: "not a snapshot folder" });
        continue;
      }
      try {
        const manifest = await readManifest(dir);
        const misplaced = placementProblem(manifest, skill, entry.name);
        if (misplaced) throw new Error(misplaced);
        snapshots.push(record(root, manifest));
      } catch (error) {
        problems.push({ path: dir, message: errorMessage(error) });
      }
    }
  }
  snapshots.sort((a, b) => {
    const at = a.manifest.createdAt.localeCompare(b.manifest.createdAt);
    return at !== 0 ? at : a.manifest.id < b.manifest.id ? -1 : 1;
  });
  return { snapshots, problems };
}

/** The snapshot whose archived copy is `skillDir`, or null when `skillDir` is not one. */
export async function snapshotOf(skillDir: string): Promise<SnapshotRecord | null> {
  const resolved = path.resolve(skillDir);
  const dir = path.dirname(resolved);
  let manifest: SnapshotManifest;
  try {
    manifest = await readManifest(dir);
  } catch {
    return null;
  }
  if (placementProblem(manifest, path.basename(resolved), path.basename(dir))) return null;
  return record(path.dirname(path.dirname(dir)), manifest);
}

async function entryExists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

function hasSnapshotId(dir: string): boolean {
  return SNAPSHOT_ID_PATTERN.test(path.basename(normalizeForCompare(dir)));
}

async function snapshotDirFor(folder: string): Promise<string | null> {
  const parent = path.dirname(folder);
  const name = path.basename(parent);
  // The repeated skill name also identifies a copy whose manifest was deleted.
  if (
    hasSnapshotId(parent) &&
    (samePath(folder, path.join(parent, path.basename(path.dirname(parent)))) ||
      ((await entryExists(path.join(parent, SNAPSHOT_MANIFEST))) &&
        !(await entryExists(path.join(parent, "SKILL.md")))))
  ) {
    return parent;
  }
  if (hasSnapshotId(folder)) {
    const hasCopy = name !== "" && (await entryExists(path.join(folder, name)));
    const hasManifest = await entryExists(path.join(folder, SNAPSHOT_MANIFEST));
    // An id-shaped skill name and an unrelated snapshot.json file are legal in a working copy.
    if (
      (hasCopy || hasManifest) &&
      ((hasCopy && hasManifest) || !(await entryExists(path.join(folder, "SKILL.md"))))
    ) {
      return folder;
    }
  }
  return null;
}

/** Resolves a plain skill folder, or verifies a store snapshot and returns its expected offered hash. */
export async function resolveSkillVersion(folder: string): Promise<{
  skillDir: string;
  storeSnapshotId: string | null;
  offeredSha256: string | null;
}> {
  let resolved = path.resolve(folder);
  // Check the given location first, so a link replacing the archived copy cannot bypass verification.
  let dir = await snapshotDirFor(resolved);
  if (dir === null) {
    const canonical = await canonicalize(resolved);
    if (!samePath(resolved, canonical)) {
      resolved = canonical;
      dir = await snapshotDirFor(resolved);
    }
  }
  if (dir === null) return { skillDir: resolved, storeSnapshotId: null, offeredSha256: null };

  try {
    const manifest = await readManifest(dir);
    const snapshot = record(path.dirname(path.dirname(dir)), manifest);
    if (!samePath(dir, snapshot.dir)) {
      throw new Error(`the manifest requires a snapshot folder at ${snapshot.dir}`);
    }
    if (!samePath(resolved, dir) && !samePath(resolved, snapshot.skillDir)) {
      throw new Error(`the archived skill folder is ${snapshot.skillDir}`);
    }
    const archived = await lstat(snapshot.skillDir);
    if (!archived.isDirectory()) {
      throw new Error(
        `the archived skill must be a directory, not a file or link: ${snapshot.skillDir}`,
      );
    }
    const { ok, problem } = await verifySnapshot(snapshot);
    if (!ok) throw new Error(problem ?? "the copy does not match its manifest");
    return {
      skillDir: snapshot.skillDir,
      storeSnapshotId: manifest.id,
      offeredSha256: manifest.offeredSha256,
    };
  } catch (error) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `Snapshot at ${folder} is damaged: ${errorMessage(error)}`,
      {
        cause: error,
      },
    );
  }
}

/**
 * Archives a copy of every file in a skill folder, `evals/` included, under
 * `<store>/<name>/<id>`. The copy is built in a hidden staging folder, checked against the hash
 * of the source taken before copying, and only then renamed into place, so a snapshot is either
 * complete or absent. A snapshot is never changed afterwards. When the store already holds an
 * intact snapshot of identical content, that snapshot is returned instead of a new one.
 */
export async function createSnapshot(
  skillDir: string,
  options: CreateSnapshotOptions,
): Promise<SnapshotRecord & { created: boolean }> {
  const source = await canonicalize(skillDir);
  const info = await stat(source).catch(() => null);
  if (!info?.isDirectory()) {
    throw new SkillforgeError("NOT_FOUND", `Not a folder: ${skillDir}`);
  }
  const name = path.basename(source);
  if (skillNameProblem(name)) {
    throw new SkillforgeError(
      "INVALID_SKILL",
      `${skillDir} is not a skill folder: its name, ${JSON.stringify(name)}, is not a skill name.`,
    );
  }
  const skillMd = await stat(path.join(source, "SKILL.md")).catch(() => null);
  if (!skillMd?.isFile()) {
    throw new SkillforgeError(
      "INVALID_SKILL",
      `${skillDir} is not a skill folder: it has no SKILL.md.`,
    );
  }
  const store = path.resolve(options.store);
  const canonicalStore = await canonicalize(store);
  if (isInside(source, canonicalStore)) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `The snapshot store ${store} is inside the skill folder ${skillDir}; choose a store outside it.`,
    );
  }
  if (isInside(canonicalStore, source)) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `${skillDir} is inside the snapshot store ${store}; snapshots are archived copies, not skills to snapshot.`,
    );
  }

  const expected = await hashTree(source);
  const existing = await listSnapshots(store, name);
  for (const candidate of existing.snapshots.toReversed()) {
    if (candidate.manifest.treeSha256 !== expected.sha256) continue;
    if ((await verifySnapshot(candidate)).ok) return { ...candidate, created: false };
  }

  const now = (options.now ?? (() => new Date()))();
  const id = `${stamp(now)}-${expected.sha256.slice(0, 8)}`;
  const nameDir = path.join(store, name);
  const finalDir = path.join(nameDir, id);
  const staging = path.join(nameDir, `.${id}.partial-${randomBytes(4).toString("hex")}`);
  try {
    await mkdir(nameDir, { recursive: true });
    const copied = await copyTreeSafe(source, path.join(staging, name));
    if (treeDigest(copied) !== expected.sha256) {
      throw new SkillforgeError(
        "ENVIRONMENT",
        `${skillDir} changed while it was being copied. Nothing was archived; try again.`,
      );
    }
    const report = await validateSkillDir(path.join(staging, name));
    const manifest: SnapshotManifest = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      id,
      name,
      createdAt: now.toISOString(),
      reason: options.reason,
      note: options.note ?? null,
      source,
      treeSha256: expected.sha256,
      offeredSha256: treeDigest(copied.filter((file) => !isToolSidePath(file.relativePath))),
      files: copied.toSorted((a, b) => (a.relativePath < b.relativePath ? -1 : 1)),
      bytes: copied.reduce((sum, file) => sum + file.bytes, 0),
      valid: report.ok,
      tool: { name: "skillforge", version: options.toolVersion },
    };
    await writeJsonImmutable(path.join(staging, SNAPSHOT_MANIFEST), manifest);
    if (await stat(finalDir).catch(() => null)) {
      throw new SkillforgeError("ARTIFACT_EXISTS", `A snapshot already exists at ${finalDir}.`);
    }
    await renameWithRetry(staging, finalDir, options.rename ?? rename);
    return { ...record(store, manifest), created: true };
  } catch (error) {
    if (error instanceof SkillforgeError) throw error;
    throw new SkillforgeError(
      "ENVIRONMENT",
      `Could not archive ${skillDir}: ${errorMessage(error)}. Nothing was archived.`,
      { cause: error },
    );
  } finally {
    await removeDirRobust(staging).catch(() => undefined);
  }
}
