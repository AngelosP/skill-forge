import { showControls } from "../utils/text.ts";

/**
 * Markup that is already safe to insert. The only way to make one from a string is `raw`, which is
 * used for the page's own fixed fragments; everything else goes through `html`, which escapes.
 */
export class SafeHtml {
  readonly value: string;

  constructor(value: string) {
    this.value = value;
  }

  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return showControls(text).replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

/** Marks a string as markup. Only for fixed fragments written in this package, never for data. */
export function raw(markup: string): SafeHtml {
  return new SafeHtml(markup);
}

export type Fragment =
  | SafeHtml
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly Fragment[];

function render(fragment: Fragment): string {
  if (fragment instanceof SafeHtml) return fragment.value;
  if (fragment === null || fragment === undefined || fragment === false || fragment === true) {
    return "";
  }
  if (typeof fragment === "number") return escapeHtml(String(fragment));
  if (typeof fragment === "string") return escapeHtml(fragment);
  return fragment.map(render).join("");
}

/**
 * A template tag that escapes every interpolated value unless it is already `SafeHtml`, so text
 * from a prompt, a file or a model can only ever appear as text. Arrays are joined, and null,
 * undefined and booleans render as nothing, which lets `cond && html\`…\`` work.
 */
export function html(strings: TemplateStringsArray, ...values: Fragment[]): SafeHtml {
  let out = "";
  for (const [index, text] of strings.entries()) {
    out += text;
    if (index < values.length) out += render(values[index]);
  }
  return new SafeHtml(out);
}

/** Joins fragments with a separator that is itself markup. */
export function joinHtml(items: readonly Fragment[], separator = ""): SafeHtml {
  return new SafeHtml(items.map(render).join(separator));
}
