const REDACTED = "[REDACTED]";

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[REDACTED:private-key]",
  ],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED:github-token]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[REDACTED:github-token]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, `Bearer ${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[REDACTED:jwt]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED:aws-key]"],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, "[REDACTED:api-key]"],
  [
    /(\bauthorization\b["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token)\s+)?)([^\s"',;]{6,})/gi,
    `$1${REDACTED}`,
  ],
  [
    /(\b(?:api[_-]?key|secret|token|password|passwd|client[_-]?secret)\b["']?\s*[:=]\s*["']?)([^\s"',;]{6,})/gi,
    `$1${REDACTED}`,
  ],
];

export interface RedactOptions {
  /** Exact secret values known to the caller (for example the token handed to the SDK). */
  knownSecrets?: readonly string[];
}

export function redactText(text: string, options: RedactOptions = {}): string {
  let out = text;
  for (const secret of options.knownSecrets ?? []) {
    if (secret.length >= 6) out = out.split(secret).join(REDACTED);
  }
  for (const [pattern, replacement] of PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Redacts every string inside a JSON-compatible value without mutating the input. */
export function redactDeep<T>(value: T, options: RedactOptions = {}): T {
  if (typeof value === "string") return redactText(value, options) as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, options)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = redactDeep(item, options);
    }
    return out as T;
  }
  return value;
}

/** A run of these stands for one separator: `\` and `/`, as written or percent-encoded. */
const SEPARATOR = "(?:[\\\\/]|%5C|%2F)+";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One character, as written or percent-encoded as in a URL. */
function charPattern(char: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(char);
  } catch {
    return escapeRegExp(char);
  }
  return encoded === char ? escapeRegExp(char) : `(?:${escapeRegExp(char)}|${encoded})`;
}

/** A drive is also written `C%3A`, and as Git Bash (`/c`) and WSL (`/mnt/c`) write it. */
function partPattern(part: string, index: number): string {
  if (index === 0 && /^[A-Za-z]:$/.test(part)) {
    const letter = part.charAt(0);
    return `(?:${letter}(?::|%3A)|(?:${SEPARATOR}mnt)?${SEPARATOR}${letter})`;
  }
  return Array.from(part, charPattern).join("");
}

/**
 * Replaces the user's profile directory so evidence can be shared without a username. Works for
 * any directory, not only the profile. A run of `\` and `/` stands for one separator, so the path
 * is found however it was spelled, including inside text that a JSON string escaped two or more
 * times, in a URL that percent-encoded it, and with a drive written the Git Bash or WSL way. A
 * longer name that merely starts with the same characters (`C:\Users\jane` inside
 * `C:\Users\janet`) is left alone.
 */
export function redactHomePath(text: string, home: string, replacement = "%USERPROFILE%"): string {
  if (home.length < 3) return text;
  const pattern = home
    .split(/[\\/]+/)
    .map(partPattern)
    .join(SEPARATOR);
  return text.replace(new RegExp(`${pattern}(?![A-Za-z0-9_-])`, "gi"), replacement);
}
