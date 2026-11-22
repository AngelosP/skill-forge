import { canonicalize, samePath } from "../utils/paths.ts";
import { redactHomePath } from "../utils/redact.ts";

export interface PathMapping {
  /** An absolute directory path, as the tool or the runtime may spell it. */
  path: string;
  /** What to write in its place. */
  replacement: string;
}

export type Scrubber = (text: string) => string;

/** `%USERPROFILE%` means nothing on a POSIX system, where the home directory is written `~`. */
export function homePlaceholder(platform: NodeJS.Platform): string {
  return platform === "win32" ? "%USERPROFILE%" : "~";
}

/**
 * The user's home folder in both spellings (as given, and with links resolved, which is how the
 * runtime may report it), each mapped to the platform's placeholder.
 */
export async function homeMappings(
  home: string,
  platform: NodeJS.Platform,
): Promise<PathMapping[]> {
  const placeholder = homePlaceholder(platform);
  const canonicalHome = await canonicalize(home).catch(() => home);
  const mappings: PathMapping[] = [{ path: home, replacement: placeholder }];
  if (!samePath(canonicalHome, home, platform)) {
    mappings.push({ path: canonicalHome, replacement: placeholder });
  }
  return mappings;
}

/** The mappings every artifact needs: the folder the artifact lives in, and the home folder. */
export async function folderAndHomeMappings(
  folder: PathMapping,
  home: string,
  platform: NodeJS.Platform,
): Promise<PathMapping[]> {
  return [folder, ...(await homeMappings(home, platform))];
}

/**
 * Replaces absolute paths so an artifact can be moved or shared without exposing where it was
 * made. The longest path goes first, so a sandbox inside the home directory becomes `<sandbox>`
 * rather than `%USERPROFILE%\...`. It is a textual match: a path spelled some other way, such as
 * a Windows 8.3 short name, is not recognised.
 */
export function createScrubber(mappings: readonly PathMapping[]): Scrubber {
  const ordered = mappings
    .filter((mapping) => mapping.path.length >= 3)
    .toSorted((a, b) => b.path.length - a.path.length);
  return (text) => {
    let out = text;
    for (const { path, replacement } of ordered) {
      // The runtime reports Windows paths in extended-length form, so that spelling goes first.
      out = redactHomePath(out, `\\\\?\\${path}`, replacement);
      out = redactHomePath(out, path, replacement);
    }
    return out;
  };
}

/** Applies a scrubber to every string inside a JSON-compatible value, without changing the input. */
export function scrubDeep<T>(value: T, scrub: Scrubber): T {
  if (typeof value === "string") return scrub(value) as T;
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, scrub)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = scrubDeep(item, scrub);
    return out as T;
  }
  return value;
}
