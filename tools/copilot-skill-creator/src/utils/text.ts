/**
 * Control characters (Unicode category Cc: C0, DEL and C1) and the bidirectional overrides and
 * isolates. A terminal acts on the first and a reader is misled by the second, and both can arrive
 * in a prompt, a file or a model's answer. Tab, newline and a CRLF pair are ordinary text; a lone
 * carriage return is not, because on a terminal it overwrites the line.
 */
const UNSAFE = /(?![\t\n]|\r\n)\p{Cc}|[\u202A-\u202E\u2066-\u2069]/gu;

/** Replaces each control or bidirectional-override character with a visible `\u{…}` marker. */
export function showControls(text: string): string {
  return text.replace(UNSAFE, (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`);
}

/** Cuts to `max` UTF-16 units without leaving half of a surrogate pair at the end. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  const keep = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return `${text.slice(0, keep)}\u2026`;
}

/** Untrusted text as one safe line: whitespace collapsed, controls made visible, and cut. */
export function oneLine(text: string, max = 200): string {
  return clip(showControls(text.replace(/\s+/g, " ").trim()), max);
}

/** `1 trial`, `2 trials`; pass `many` for a plural that is not just an added `s`. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
