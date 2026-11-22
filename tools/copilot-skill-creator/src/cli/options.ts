import { SkillforgeError } from "../utils/errors.ts";

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

/** `setTimeout` cannot wait longer than about 24.8 days; a larger value fires at once instead. */
export const MAX_TIMEOUT_SECONDS = 24 * 60 * 60;

/** A whole number written with digits only: "3x", "1e2", "-1", "+1" and "" are refused, not guessed at. */
export function parseWhole(flag: string, text: string | undefined, fallback: number): number {
  if (text === undefined) return fallback;
  const trimmed = text.trim();
  if (!/^\d{1,15}$/.test(trimmed)) {
    throw usage(`${flag} must be a whole number such as 3, not "${text}".`);
  }
  return Number(trimmed);
}

/** Seconds written as a plain decimal, returned as milliseconds. */
export function parseTimeoutMs(flag: string, text: string | undefined, fallbackMs: number): number {
  if (text === undefined) return fallbackMs;
  const trimmed = text.trim();
  const seconds = /^\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!(seconds > 0) || seconds > MAX_TIMEOUT_SECONDS) {
    throw usage(
      `${flag} must be a number of seconds above 0 and at most ${MAX_TIMEOUT_SECONDS}, not "${text}".`,
    );
  }
  return Math.max(1, Math.round(seconds * 1000));
}

/** Repeated and comma-separated values together: `--case a,b --case c` is a, b, c. */
export function listValues(values: readonly string[] | undefined): string[] {
  return (values ?? [])
    .flatMap((value) => value.split(","))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** A path as it should be typed into a shell again: quoted only when it has whitespace. */
export function shellPath(file: string): string {
  return /\s/.test(file) ? `"${file}"` : file;
}
