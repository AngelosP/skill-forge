import { realpath } from "node:fs/promises";
import path from "node:path";
import { SkillforgeError } from "./errors.ts";

export type Platform = NodeJS.Platform;

function flavor(platform: Platform): typeof path {
  return platform === "win32" ? path.win32 : path.posix;
}

/** The Copilot runtime reports Windows paths with an extended-length prefix. */
export function stripExtendedPrefix(p: string): string {
  if (p.startsWith("\\\\?\\UNC\\")) return `\\\\${p.slice("\\\\?\\UNC\\".length)}`;
  if (p.startsWith("\\\\?\\")) return p.slice(4);
  return p;
}

/**
 * Lower-cases the ASCII letters only. Windows folds case with its own table, not Unicode's: U+212A
 * KELVIN SIGN lowercases to "k" in JavaScript, yet a folder named with it is a different folder
 * from the one named with a "k". Folding more than ASCII would let such a look-alike pass for
 * the folder it imitates, so letters outside ASCII are compared exactly.
 */
function foldAsciiCase(s: string): string {
  return s.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/**
 * Canonical string form for comparing paths for identity: prefix stripped, separators and dot
 * segments normalised, trailing separator removed, and ASCII case folded on Windows.
 */
export function normalizeForCompare(p: string, platform: Platform = process.platform): string {
  const f = flavor(platform);
  let s = platform === "win32" ? stripExtendedPrefix(p) : p;
  s = f.normalize(s);
  const root = f.parse(s).root;
  if (s.length > root.length) s = s.replace(/[\\/]+$/, "");
  return platform === "win32" ? foldAsciiCase(s) : s;
}

export function samePath(a: string, b: string, platform: Platform = process.platform): boolean {
  return normalizeForCompare(a, platform) === normalizeForCompare(b, platform);
}

/** True when `target` is `base` or lies beneath it. Compares path segments, not string prefixes. */
export function isInside(
  base: string,
  target: string,
  platform: Platform = process.platform,
): boolean {
  const f = flavor(platform);
  // Not `path.relative`: on Windows it lowercases both sides with Unicode rules, which makes a
  // Kelvin sign a "k" again. A normalised form ends with a separator only when it is a root.
  const from = normalizeForCompare(f.resolve(base), platform);
  const to = normalizeForCompare(f.resolve(target), platform);
  if (to === from) return true;
  return to.startsWith(from.endsWith(f.sep) ? from : `${from}${f.sep}`);
}

/** The extended-length spelling of an ordinary drive path: `\\?\C:\...`. */
const EXTENDED_DRIVE_PATH = /^[\\/]{2}\?[\\/][A-Za-z]:([\\/]|$)/;

/**
 * True, on Windows, for a path that names a network share or a device: anything that starts with
 * two separators except the extended-length spelling of a drive path. Resolving such a path asks
 * the network or the device before anything can be decided about it, so a policy that must not
 * reach out judges it by its spelling alone.
 */
export function isRemoteOrDevicePath(p: string, platform: Platform = process.platform): boolean {
  return platform === "win32" && /^[\\/]{2}/.test(p) && !EXTENDED_DRIVE_PATH.test(p);
}

/**
 * Resolves symlinks and junctions in the longest existing ancestor of `p` and re-attaches the
 * non-existent remainder, so containment can be judged on real locations rather than strings.
 */
export async function canonicalize(p: string): Promise<string> {
  const absolute = path.resolve(stripExtendedPrefix(p));
  const remainder: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const real = stripExtendedPrefix(await realpath(current));
      return remainder.length === 0 ? real : path.join(real, ...remainder.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      remainder.push(path.basename(current));
      current = parent;
    }
  }
}

/** Canonical containment check: both sides are resolved through links before comparing. */
export async function isInsideCanonical(base: string, target: string): Promise<boolean> {
  const [b, t] = await Promise.all([canonicalize(base), canonicalize(target)]);
  return isInside(b, t);
}

const DEVICE_NAMES = "con|prn|aux|nul|com[0-9]|lpt[0-9]";
const RESERVED_DEVICE_NAME = new RegExp(`^(?:${DEVICE_NAMES})(?:\\..*)?$`, "i");

/** Whether Windows treats `name` as a device (CON, NUL, COM1, ...), with or without an extension. */
export function isReservedDeviceName(name: string): boolean {
  return RESERVED_DEVICE_NAME.test(name);
}

/**
 * Goes at the start of an anchored, lowercase-only pattern so that it refuses the device names.
 * Microsoft lists them as reserved in every folder. A folder called `nul` can be created from
 * Node, and `rd` and `Remove-Item` cannot remove it, so an id or a skill name that becomes a
 * folder name must never be one.
 */
export const NOT_A_DEVICE_NAME = `(?!(?:${DEVICE_NAMES})(?:\\.|$))`;

/** The sentence that ends the message of every rule built with `NOT_A_DEVICE_NAME`. */
export const DEVICE_NAME_RULE = "not a reserved Windows device name such as con, nul or com1";

/**
 * Validates a suite- or manifest-supplied relative path. Returns a human-readable reason when the
 * path is unsafe, or `null` when it can be joined to a base directory.
 */
export function relativePathProblem(raw: string): string | null {
  if (raw.length === 0) return "path is empty";
  if (raw.includes("\0")) return "path contains a NUL character";
  if (raw.includes(":"))
    return "path contains ':' (drive letters and alternate data streams are not allowed)";
  const unified = raw.replaceAll("\\", "/");
  if (unified.startsWith("/")) return "path is absolute";
  for (const segment of unified.split("/")) {
    if (segment === "") continue;
    if (segment === "..") return "path escapes its base directory ('..')";
    if (/[. ]$/.test(segment) && segment !== ".")
      return `segment "${segment}" ends with a dot or space`;
    if (isReservedDeviceName(segment))
      return `segment "${segment}" is a reserved Windows device name`;
    if (/[<>"|?*]/.test(segment))
      return `segment "${segment}" contains a character that is invalid on Windows`;
  }
  return null;
}

export function toPosix(p: string): string {
  return p.replaceAll("\\", "/");
}

/** Joins an untrusted relative path to `base`, refusing anything that could leave it. */
export async function resolveInside(base: string, relative: string): Promise<string> {
  const problem = relativePathProblem(relative);
  if (problem) throw new SkillforgeError("PATH_ESCAPE", `Unsafe path "${relative}": ${problem}`);
  const candidate = path.resolve(base, ...toPosix(relative).split("/"));
  if (!(await isInsideCanonical(base, candidate))) {
    throw new SkillforgeError("PATH_ESCAPE", `Path "${relative}" resolves outside "${base}"`);
  }
  return candidate;
}
