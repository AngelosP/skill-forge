/** Splits an RFC 6901 JSON Pointer into its reference tokens; null when it is not a valid pointer. */
export function parseJsonPointer(pointer: string): string[] | null {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) return null;
  const tokens: string[] = [];
  for (const raw of pointer.slice(1).split("/")) {
    // '~' only introduces the escapes '~0' (for '~') and '~1' (for '/').
    if (/~(?![01])/.test(raw)) return null;
    tokens.push(raw.replaceAll("~1", "/").replaceAll("~0", "~"));
  }
  return tokens;
}

export function escapePointerToken(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function jsonTypeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export type PointerResult = { found: true; value: unknown } | { found: false; reason: string };

/** Looks `pointer` up in a parsed JSON document without ever throwing. */
export function resolveJsonPointer(document: unknown, pointer: string): PointerResult {
  const tokens = parseJsonPointer(pointer);
  if (!tokens) return { found: false, reason: `"${pointer}" is not a valid JSON Pointer` };
  let current: unknown = document;
  let walked = "";
  for (const token of tokens) {
    const here = walked === "" ? "the document root" : `"${walked}"`;
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(token)) {
        return { found: false, reason: `"${token}" is not an array index (at ${here})` };
      }
      const index = Number(token);
      if (index >= current.length) {
        return {
          found: false,
          reason: `index ${index} is past the end of the ${current.length}-item array at ${here}`,
        };
      }
      current = current[index];
    } else if (current !== null && typeof current === "object") {
      if (!Object.hasOwn(current, token)) {
        return { found: false, reason: `there is no property "${token}" at ${here}` };
      }
      current = (current as Record<string, unknown>)[token];
    } else {
      return {
        found: false,
        reason: `cannot read "${token}" from a ${jsonTypeName(current)} at ${here}`,
      };
    }
    walked += `/${escapePointerToken(token)}`;
  }
  return { found: true, value: current };
}

/** Structural equality of parsed JSON: object key order is ignored, array order is not. */
export function jsonDeepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => jsonDeepEqual(item, b[index]));
  }
  if (typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && jsonDeepEqual(left[key], right[key]));
}

export interface JsonDifference {
  /** JSON Pointer, relative to the compared values, of the first place they differ. */
  pointer: string;
  expected: unknown;
  actual: unknown;
}

/** The first difference between two parsed JSON values, or null when they are equal. */
export function firstJsonDifference(
  expected: unknown,
  actual: unknown,
  pointer = "",
): JsonDifference | null {
  if (jsonDeepEqual(expected, actual)) return null;
  const here: JsonDifference = { pointer, expected, actual };
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const shared = Math.min(expected.length, actual.length);
    for (let index = 0; index < shared; index++) {
      const inner = firstJsonDifference(expected[index], actual[index], `${pointer}/${index}`);
      if (inner) return inner;
    }
    return here;
  }
  if (
    expected !== null &&
    actual !== null &&
    typeof expected === "object" &&
    typeof actual === "object" &&
    !Array.isArray(expected) &&
    !Array.isArray(actual)
  ) {
    const want = expected as Record<string, unknown>;
    const got = actual as Record<string, unknown>;
    for (const key of Object.keys(want)) {
      if (!Object.hasOwn(got, key)) return here;
      const inner = firstJsonDifference(
        want[key],
        got[key],
        `${pointer}/${escapePointerToken(key)}`,
      );
      if (inner) return inner;
    }
    return here;
  }
  return here;
}

/** Renders a value for a one-line message, shortened so a large document cannot flood a report. */
export function previewJson(value: unknown, limit = 80): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
