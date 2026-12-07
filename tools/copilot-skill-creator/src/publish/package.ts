/**
 * What goes into a skill package, and how a package is written and read back. A package is a zip
 * holding the skill's folder, `<name>/...`, with `skillforge-package.json` beside it; a `.skill`
 * archive holds the folder only, as Anthropic's packager makes it. Both leave out the skill's own
 * tests, files that commonly hold secrets, and clutter, unless asked to keep them.
 */
import { lstat, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EXAMPLES_PATH } from "../evals/examples.ts";
import {
  type LeftOut,
  type LeftOutReason,
  PACKAGE_SCHEMA_VERSION,
  type PackageManifest,
  packageManifestSchema,
} from "../schemas/package.ts";
import { parseSkillMd } from "../skills/frontmatter.ts";
import { skillNameProblem } from "../skills/validator.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { removeDirRobust, walkTree } from "../utils/fs-safe.ts";
import { type FileDigest, sha256Hex, treeDigest } from "../utils/hash.ts";
import { oneLine } from "../utils/text.ts";
import {
  DEFAULT_ZIP_LIMITS,
  readZip,
  writeZip,
  type ZipLimits,
  zipPathProblem,
} from "../utils/zip.ts";

export type { LeftOut, LeftOutReason, PackageManifest };

/** The manifest's name at the root of a package. */
export const PACKAGE_MANIFEST = "skillforge-package.json";

export type PackageFormat = "zip" | "skill";

/** One file of a skill, relative to the skill's folder. */
export interface PackageFile {
  path: string;
  data: Buffer;
}

export const LEFT_OUT_REASONS: Readonly<Record<LeftOutReason, string>> = {
  evals: "the skill's tests: suites, fixtures and logs",
  secret: "may hold a secret",
  clutter: "generated or system clutter",
};

const CLUTTER_NAMES: ReadonlySet<string> = new Set([
  ".git",
  ".skillforge",
  ".venv",
  "__macosx",
  "__pycache__",
  "node_modules",
  ".ds_store",
  "desktop.ini",
  "thumbs.db",
]);
const CLUTTER_EXTENSIONS = [".pyc"];
const SECRET_NAMES: ReadonlySet<string> = new Set([
  ".env",
  ".git-credentials",
  ".netrc",
  ".npmrc",
  ".pypirc",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_rsa",
]);
const SECRET_EXTENSIONS = [".kdbx", ".key", ".p12", ".pem", ".pfx"];
/** `.env.example` and its kin document variables; they are meant to be shared. */
const SHARED_ENV_SUFFIXES: ReadonlySet<string> = new Set(["example", "sample", "template"]);

/** Folds ASCII letters only, as Windows compares file names. */
function fold(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function segmentReason(segment: string, index: number): LeftOutReason | null {
  const name = fold(segment);
  if (index === 0 && name === "evals") return "evals";
  if (CLUTTER_NAMES.has(name) || CLUTTER_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return "clutter";
  }
  if (SECRET_NAMES.has(name)) return "secret";
  if (name.startsWith(".env.") && !SHARED_ENV_SUFFIXES.has(name.slice(".env.".length))) {
    return "secret";
  }
  if (SECRET_EXTENSIONS.some((ext) => name.endsWith(ext))) return "secret";
  return null;
}

/**
 * Why a path in a skill's folder is not packaged by default, or null to package it. A path
 * beneath a left-out folder is left out for the folder's reason.
 */
export function leftOutReason(relativePath: string): LeftOutReason | null {
  const segments = relativePath.split("/");
  for (let index = 0; index < segments.length; index += 1) {
    const reason = segmentReason(segments[index] ?? "", index);
    if (reason) return reason;
  }
  return null;
}

/** The left-out rules, with the paths `--include` asks to keep anyway. */
export class LeftOutRules {
  private readonly includes: { raw: string; key: string; used: boolean }[];

  constructor(include: readonly string[] = []) {
    this.includes = include.map((raw) => {
      const normalized = raw
        .replaceAll("\\", "/")
        .replace(/^(?:\.\/)+/u, "")
        .replace(/\/+$/u, "");
      const problem = zipPathProblem(normalized);
      if (problem) {
        throw new SkillforgeError(
          "USAGE",
          `--include ${JSON.stringify(raw)} is not a path inside the skill's folder: ${problem}.`,
        );
      }
      return { raw, key: fold(normalized), used: false };
    });
  }

  /**
   * Why to leave the path out, or null to keep it. Null also for a left-out folder that holds an
   * included path, so that the folder is looked into; what else it holds is left out on its own.
   */
  check(relativePath: string): LeftOutReason | null {
    const reason = leftOutReason(relativePath);
    if (reason === null) return null;
    const key = fold(relativePath);
    let holdsInclude = false;
    for (const include of this.includes) {
      if (key === include.key || key.startsWith(`${include.key}/`)) {
        include.used = true;
        return null;
      }
      if (include.key.startsWith(`${key}/`)) holdsInclude = true;
    }
    return holdsInclude ? null : reason;
  }

  /** The `--include` values that kept nothing, as they were typed. */
  unused(): string[] {
    return this.includes.filter((include) => !include.used).map((include) => include.raw);
  }
}

export interface Selection {
  /** Sorted by path. */
  files: PackageFile[];
  /** Sorted by path; a left-out folder is listed once, not file by file. */
  leftOut: LeftOut[];
}

export function selectionWarnings(files: readonly PackageFile[]): string[] {
  return files.some((file) => fold(file.path) === EXAMPLES_PATH)
    ? [
        `${EXAMPLES_PATH} holds your labelled examples. They are private by default; including this file will share them.`,
      ]
    : [];
}

/** Applies the rules to files already in memory, such as those of an archive. */
export function selectFromFiles(files: readonly PackageFile[], rules: LeftOutRules): Selection {
  const kept: PackageFile[] = [];
  const leftOut = new Map<string, LeftOut>();
  for (const file of files) {
    const segments = file.path.split("/");
    let excluded = false;
    for (let depth = 1; depth <= segments.length && !excluded; depth += 1) {
      const prefix = segments.slice(0, depth).join("/");
      const reason = rules.check(prefix);
      if (reason === null) continue;
      excluded = true;
      const key = fold(prefix);
      if (!leftOut.has(key)) {
        leftOut.set(key, {
          path: prefix,
          kind: depth < segments.length ? "folder" : "file",
          reason,
        });
      }
    }
    if (!excluded) kept.push(file);
  }
  return { files: kept.sort(byPath), leftOut: [...leftOut.values()].sort(byPath) };
}

/**
 * Reads the files of a skill's folder that the rules keep. A left-out folder is not looked into,
 * so a link inside `node_modules` is no obstacle; a link among the kept files is refused.
 */
export async function selectFromFolder(
  dir: string,
  rules: LeftOutRules,
  limits: ZipLimits = {},
): Promise<Selection> {
  const bounds = { ...DEFAULT_ZIP_LIMITS, ...limits };
  const pruned: Array<{ path: string; reason: LeftOutReason }> = [];
  const walked = await walkTree(dir, {
    maxFiles: bounds.maxEntries,
    maxTotalBytes: bounds.maxTotalBytes,
    exclude: (relative) => {
      const reason = rules.check(relative);
      if (reason === null) return false;
      pruned.push({ path: relative, reason });
      return true;
    },
  });
  const files: PackageFile[] = [];
  for (const file of walked.files) {
    if (file.bytes > bounds.maxFileBytes) {
      throw new SkillforgeError(
        "POLICY_REFUSED",
        `${file.relativePath} is ${file.bytes} bytes; the limit for one file in a package is ${bounds.maxFileBytes}.`,
      );
    }
    files.push({ path: file.relativePath, data: await readFile(file.absolutePath) });
  }
  const leftOut: LeftOut[] = [];
  for (const entry of pruned) {
    const info = await lstat(path.join(walked.root, ...entry.path.split("/")));
    leftOut.push({ ...entry, kind: info.isDirectory() ? "folder" : "file" });
  }
  return { files: files.sort(byPath), leftOut: leftOut.sort(byPath) };
}

export interface PackageInput {
  name: string;
  description: string | null;
  files: readonly PackageFile[];
  leftOut: readonly LeftOut[];
  validation: PackageManifest["validation"];
  toolVersion: string;
  format: PackageFormat;
}

function digestsOf(files: readonly PackageFile[]): FileDigest[] {
  return files.map((file) => ({
    relativePath: file.path,
    sha256: sha256Hex(file.data),
    bytes: file.data.length,
  }));
}

/** The archive's bytes, which depend only on the input, and the manifest it holds, if any. */
export function encodePackage(input: PackageInput): {
  bytes: Buffer;
  manifest: PackageManifest | null;
} {
  const files = input.files.toSorted(byPath);
  const entries = files.map((file) => ({ path: `${input.name}/${file.path}`, data: file.data }));
  if (input.format === "skill") return { bytes: writeZip(entries), manifest: null };
  const digests = digestsOf(files);
  const manifest: PackageManifest = {
    schemaVersion: PACKAGE_SCHEMA_VERSION,
    kind: "skillforge-package",
    name: input.name,
    description: input.description,
    treeSha256: treeDigest(digests),
    files: digests.map((digest) => ({
      path: digest.relativePath,
      sha256: digest.sha256,
      bytes: digest.bytes,
    })),
    leftOut: input.leftOut.toSorted(byPath).map((entry) => ({ ...entry })),
    validation: { ...input.validation },
    tool: { name: "skillforge", version: input.toolVersion },
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return {
    bytes: writeZip([...entries, { path: PACKAGE_MANIFEST, data: manifestBytes }]),
    manifest,
  };
}

export interface OpenedPackage {
  /** The skill's name: its folder in the archive, or the manifest's or SKILL.md's name. */
  name: string;
  /** Relative to the skill's folder, sorted. */
  files: PackageFile[];
  manifest: PackageManifest | null;
  /** Clutter beside the skill's folder, such as `__MACOSX/`, which was not read as part of it. */
  ignored: string[];
}

function invalid(message: string): SkillforgeError {
  return new SkillforgeError("INVALID_ARTIFACT", message);
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

function parseManifest(data: Buffer): PackageManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(UTF8.decode(data));
  } catch {
    throw invalid(`The package's ${PACKAGE_MANIFEST} is not valid JSON.`);
  }
  const parsed = packageManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path.join(".") || "(root)";
    throw invalid(`The package's ${PACKAGE_MANIFEST} is not valid: ${where}: ${first?.message}`);
  }
  return parsed.data;
}

function openWithManifest(
  entries: ReturnType<typeof readZip>,
  manifestData: Buffer,
): OpenedPackage {
  const manifest = parseManifest(manifestData);
  const prefix = `${manifest.name}/`;
  const files: PackageFile[] = [];
  for (const entry of entries) {
    if (entry.path === PACKAGE_MANIFEST) continue;
    if (entry.kind === "directory" && entry.path === manifest.name) continue;
    if (!entry.path.startsWith(prefix)) {
      throw invalid(
        `"${entry.path}" is outside the skill's folder, "${prefix}", that the package's manifest names.`,
      );
    }
    if (entry.kind === "file")
      files.push({ path: entry.path.slice(prefix.length), data: entry.data });
  }
  const listed = new Map(manifest.files.map((file) => [file.path, file]));
  for (const file of files) {
    const expected = listed.get(file.path);
    if (!expected) throw invalid(`"${file.path}" is in the package but not in the manifest.`);
    if (expected.bytes !== file.data.length || expected.sha256 !== sha256Hex(file.data)) {
      throw invalid(
        `"${file.path}" does not match the manifest: the package was changed after it was made.`,
      );
    }
    listed.delete(file.path);
  }
  const [missing] = listed.keys();
  if (missing !== undefined) {
    throw invalid(`"${missing}" is listed in the manifest but missing from the package.`);
  }
  if (treeDigest(digestsOf(files)) !== manifest.treeSha256) {
    throw invalid("The package's files do not add up to the tree hash in its manifest.");
  }
  return { name: manifest.name, files: files.sort(byPath), manifest, ignored: [] };
}

function nameFromSkillMd(data: Buffer): string {
  let text: string;
  try {
    text = UTF8.decode(data);
  } catch {
    throw invalid("The SKILL.md at the archive's root is not UTF-8.");
  }
  const name = parseSkillMd(text).frontmatter?.name;
  if (typeof name !== "string") {
    throw invalid(
      "The archive has SKILL.md at its root, but its frontmatter gives no name, so the skill's folder cannot be named. Put the skill in a folder named after it.",
    );
  }
  if (skillNameProblem(name)) {
    throw invalid(
      `The SKILL.md at the archive's root gives "${oneLine(name, 80)}", which is not a skill name.`,
    );
  }
  return name;
}

function openWithoutManifest(entries: ReturnType<typeof readZip>): OpenedPackage {
  const ignored: string[] = [];
  const candidates: PackageFile[] = [];
  for (const entry of entries) {
    if (entry.kind === "directory") continue;
    const [first = ""] = entry.path.split("/");
    if (segmentReason(first, 1) === "clutter") {
      ignored.push(entry.path);
      continue;
    }
    candidates.push({ path: entry.path, data: entry.data });
  }
  const rootSkill = candidates.find((file) => file.path === "SKILL.md");
  if (rootSkill) {
    return { name: nameFromSkillMd(rootSkill.data), files: candidates, manifest: null, ignored };
  }
  const tops = new Set(candidates.map((file) => file.path.split("/")[0] ?? ""));
  const [top] = tops;
  if (
    tops.size !== 1 ||
    top === undefined ||
    !candidates.some((file) => file.path === `${top}/SKILL.md`)
  ) {
    throw invalid(
      "The archive does not hold a skill: expected one folder with a SKILL.md in it, or a SKILL.md at the archive's root.",
    );
  }
  if (skillNameProblem(top)) {
    throw invalid(
      `The archive's folder, "${oneLine(top, 80)}", is not a skill name, so it cannot be a skill's folder.`,
    );
  }
  const files = candidates.map((file) => ({
    path: file.path.slice(top.length + 1),
    data: file.data,
  }));
  return { name: top, files, manifest: null, ignored };
}

/**
 * Reads a package, or any zip of one skill: a `.skill` archive, or a zip of the skill's folder or
 * of its contents. A package with a manifest must match it exactly. Every check of `readZip`
 * applies first: links, unsafe names, sizes and damage are refused.
 */
export function readPackage(bytes: Uint8Array, limits: ZipLimits = {}): OpenedPackage {
  const entries = readZip(bytes, limits);
  const manifest = entries.find(
    (entry) => entry.path === PACKAGE_MANIFEST && entry.kind === "file",
  );
  return manifest ? openWithManifest(entries, manifest.data) : openWithoutManifest(entries);
}

/**
 * Writes the files to `<new temporary folder>/<name>/`, so that they can be validated and
 * copied as a skill's folder. The caller removes `root` when done.
 */
export async function stageSkill(
  name: string,
  files: readonly PackageFile[],
  label = "stage",
): Promise<{ root: string; dir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), `skillforge-${label}-`));
  const dir = path.join(root, name);
  try {
    await mkdir(dir);
    for (const file of files) {
      const problem = zipPathProblem(file.path);
      if (problem) {
        throw new SkillforgeError("PATH_ESCAPE", `Refusing "${file.path}": ${problem}.`);
      }
      const target = path.join(dir, ...file.path.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.data, { flag: "wx" });
    }
  } catch (error) {
    await removeDirRobust(root).catch(() => undefined);
    throw error;
  }
  return { root, dir };
}
