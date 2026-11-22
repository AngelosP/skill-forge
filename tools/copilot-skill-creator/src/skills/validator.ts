import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { SkillforgeError } from "../utils/errors.ts";
import { walkTree } from "../utils/fs-safe.ts";
import {
  canonicalize,
  DEVICE_NAME_RULE,
  isReservedDeviceName,
  NOT_A_DEVICE_NAME,
  relativePathProblem,
  samePath,
  toPosix,
} from "../utils/paths.ts";
import { type Diagnostic, parseSkillMd } from "./frontmatter.ts";

/** Fields the Agent Skills specification and the Copilot runtime understand. */
export const KNOWN_FRONTMATTER_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
  "user-invocable",
  "disable-model-invocation",
  "argument-hint",
]);

/**
 * Lowercase letters and digits in hyphen-separated groups, as the Agent Skills specification
 * requires, and not a Windows device name: the name becomes a folder name, and Windows reserves
 * the device names (see `NOT_A_DEVICE_NAME`).
 */
const NAME_SHAPE = "[a-z0-9]+(?:-[a-z0-9]+)*";
export const SKILL_NAME_PATTERN = new RegExp(`^${NOT_A_DEVICE_NAME}${NAME_SHAPE}$`);
export const SKILL_NAME_RULE = `must be a skill name: lowercase letters, digits, '-', and ${DEVICE_NAME_RULE}`;
const NAME_SHAPE_PATTERN = new RegExp(`^${NAME_SHAPE}$`);
export const MAX_NAME_LENGTH = 64;

/** Why a skill name is refused: its characters or length, or the device name it would be on Windows. */
export function skillNameProblem(name: string): "shape" | "device" | null {
  if (name.length > MAX_NAME_LENGTH || !NAME_SHAPE_PATTERN.test(name)) return "shape";
  return isReservedDeviceName(name) ? "device" : null;
}
export const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_BODY_LINES = 500;
const MAX_FILES = 500;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const RISKY_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".msi",
  ".bat",
  ".cmd",
  ".ps1",
  ".vbs",
  ".scr",
  ".com",
  ".lnk",
]);
const SCRIPT_EXTENSIONS = new Set([
  ".sh",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".rb",
  ".pl",
  ".psm1",
]);

/** Top-level skill folders that hold tool-side data, such as suites with expected answers. */
const TOOL_SIDE_DIRS: ReadonlySet<string> = new Set(["evals"]);

/**
 * True for paths the model must never be offered: a snapshot is readable by the agent, so a
 * skill's own `evals/` folder would hand it the assertions it is being graded against. A skill
 * is therefore described, hashed and validated without these paths.
 * Case-insensitive, because Windows treats `Evals` and `evals` as the same folder.
 */
export function isToolSidePath(relativePath: string): boolean {
  const [first] = relativePath.split("/");
  return first !== undefined && TOOL_SIDE_DIRS.has(first.toLowerCase());
}

export interface ValidateOptions {
  /** Directories of installed skills; a skill with the same name elsewhere is reported. */
  collisionRoots?: readonly string[];
}

export interface ValidationReport {
  path: string;
  ok: boolean;
  skill: { name: string; description: string } | null;
  diagnostics: Diagnostic[];
  stats: { files: number; bytes: number; scriptFiles: number; bodyLines: number };
}

function add(list: Diagnostic[], diagnostic: Diagnostic): void {
  list.push(diagnostic);
}

/** Maps an offset in `text` to its 0-based line index. */
function lineIndexer(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  };
}

interface ResourceRef {
  target: string;
  firm: boolean;
}

/** A resource reference and the offset in the body where it is written. */
interface LocatedRef extends ResourceRef {
  offset: number;
}

/**
 * Whether a link target is a URL or an in-page anchor, which name nothing in the skill folder.
 * A drive letter (`C:\…`, `C:/…`), a `file:` URL and a `//host/share` path are local absolute
 * paths on Windows, so they are not skipped and fail the safe-relative-path check instead.
 */
function isNonLocalLink(target: string): boolean {
  if (/^(?:[a-z]:|file:)/i.test(target)) return false;
  return /^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target);
}

/** A link destination as written, where it starts, and the index just after its syntax. */
interface ParsedLink {
  destination: string;
  start: number;
  end: number;
}

function skipSpaces(text: string, from: number): number {
  let i = from;
  while (text[i] === " " || text[i] === "\t") i++;
  return i;
}

/** Skips spaces and tabs with at most one line ending among them, so never a blank line. */
function skipLinkSpace(text: string, from: number): number {
  let i = skipSpaces(text, from);
  if (text[i] === "\r") i++;
  if (text[i] === "\n") i++;
  return skipSpaces(text, i);
}

function atLineEnd(text: string, index: number): boolean {
  return index >= text.length || text[index] === "\n" || text[index] === "\r";
}

/**
 * The nesting limit cmark applies to parentheses in a link destination. Without it, every `](`
 * in a long run such as `[](a([](a(…` would be rescanned to the end of the run.
 */
const MAX_PAREN_DEPTH = 32;

/**
 * Reads a CommonMark link destination at `from`: either `<…>` on one line, or a run without
 * spaces or control characters in which parentheses balance. Backslashes are kept as written,
 * not treated as escapes, so a Windows path such as `C:\work\` stays whole.
 */
function readDestination(text: string, from: number): ParsedLink | null {
  if (text[from] === "<") {
    for (let i = from + 1; i < text.length; i++) {
      const c = text[i];
      if (c === ">") return { destination: text.slice(from + 1, i), start: from + 1, end: i + 1 };
      if (c === "<" || c === "\n" || c === "\r") return null;
    }
    return null;
  }
  let depth = 0;
  let i = from;
  for (; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) break;
    if (code === 0x28) {
      if (++depth > MAX_PAREN_DEPTH) return null;
    } else if (code === 0x29) {
      if (depth === 0) break;
      depth--;
    }
  }
  return depth === 0 ? { destination: text.slice(from, i), start: from, end: i } : null;
}

/**
 * Reads a link title in `"…"`, `'…'` or `(…)` at `from` and returns the index after it, or -1.
 * Like CommonMark, a title may continue onto the next line but not across a blank line.
 */
function readTitle(text: string, from: number): number {
  const open = text[from];
  const close = open === '"' ? '"' : open === "'" ? "'" : open === "(" ? ")" : undefined;
  if (close === undefined) return -1;
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === close) return i + 1;
    else if (open === "(" && c === "(") return -1;
    else if (c === "\n" && atLineEnd(text, skipSpaces(text, i + 1))) return -1;
  }
  return -1;
}

/** Reads the `destination "title")` of an inline link, starting just after its `(`. */
function readInlineLink(text: string, from: number): ParsedLink | null {
  const link = readDestination(text, skipLinkSpace(text, from));
  if (!link) return null;
  let end = skipLinkSpace(text, link.end);
  if (end > link.end) {
    const title = readTitle(text, end);
    if (title !== -1) end = skipLinkSpace(text, title);
  }
  return text[end] === ")" ? { ...link, end: end + 1 } : null;
}

/**
 * Reads the `destination "title"` of a reference definition, starting just after its `:`. The
 * destination and the title may each start on the next line; the definition ends at a line end.
 */
function readDefinition(text: string, from: number): ParsedLink | null {
  const start = skipLinkSpace(text, from);
  const link = readDestination(text, start);
  if (!link || link.end === start) return null;
  const titleStart = skipLinkSpace(text, link.end);
  if (titleStart > link.end) {
    const title = readTitle(text, titleStart);
    const end = title === -1 ? -1 : skipSpaces(text, title);
    if (end !== -1 && atLineEnd(text, end)) return { ...link, end };
  }
  const end = skipSpaces(text, link.end);
  return atLineEnd(text, end) ? { ...link, end } : null;
}

/** `<scheme:…>`: a CommonMark autolink, whose scheme has 2 to 32 characters. */
const AUTOLINK = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<> \p{Cc}]*)>/uy;

function readAutolink(text: string, from: number): ParsedLink | null {
  AUTOLINK.lastIndex = from;
  const match = AUTOLINK.exec(text);
  if (!match) return null;
  return { destination: match[1] ?? "", start: from + 1, end: from + match[0].length };
}

/** Decodes each run of `%XX` escapes; a run that is not valid UTF-8 is kept as written. */
function percentDecode(value: string): string {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
/** `[label]:` at the start of a line; `[^…]:` starts a footnote instead. */
const DEFINITION_LABEL = /^ {0,3}\[(?!\^)[^[\]\r\n]+\]:/;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;

/**
 * Tracks fenced code blocks line by line: the fence still open after `line`, given the fence open
 * before it (null outside a block). A line is code when either is open.
 */
function fenceAfter(line: string, fence: string | null): string | null {
  const match = CODE_FENCE.exec(line);
  const run = match?.[1];
  const rest = match ? line.slice(match[0].length) : "";
  if (fence !== null) {
    const closes =
      run !== undefined &&
      run[0] === fence[0] &&
      run.length >= fence.length &&
      /^[ \t]*$/.test(rest);
    return closes ? null : fence;
  }
  return run !== undefined && !(run[0] === "`" && rest.includes("`")) ? run : null;
}

/** Calls `visit` with the start, end and text (without `\r`) of each line of `text`. */
function forEachLine(
  text: string,
  visit: (start: number, end: number, line: string) => number | undefined,
): void {
  let start = 0;
  while (start <= text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    start = visit(start, end, text.slice(start, end).replace(/\r$/, "")) ?? end + 1;
  }
}

/**
 * Maps the start of each backtick run that opens a CommonMark code span to the index just after
 * the run that closes it: the next run of the same length in the same paragraph. Fenced code
 * blocks are left out, so inline links inside them are read as before.
 */
function codeSpanEnds(body: string): Map<number, number> {
  const runs: { start: number; length: number; paragraph: number }[] = [];
  let paragraph = 0;
  let fence: string | null = null;
  forEachLine(body, (start, _end, line) => {
    const after = fenceAfter(line, fence);
    if (fence !== null || after !== null || /^[ \t]*$/.test(line)) paragraph++;
    else {
      for (let i = line.indexOf("`"); i !== -1; i = line.indexOf("`", i)) {
        let runEnd = i + 1;
        while (line[runEnd] === "`") runEnd++;
        runs.push({ start: start + i, length: runEnd - i, paragraph });
        i = runEnd;
      }
    }
    fence = after;
    return undefined;
  });
  const ends = new Map<number, number>();
  const nextEndOfLength = new Map<number, number>();
  let current = -1;
  for (let r = runs.length - 1; r >= 0; r--) {
    const run = runs[r];
    if (!run) continue;
    if (run.paragraph !== current) {
      nextEndOfLength.clear();
      current = run.paragraph;
    }
    const close = nextEndOfLength.get(run.length);
    if (close !== undefined) ends.set(run.start, close);
    nextEndOfLength.set(run.length, run.start + run.length);
  }
  return ends;
}

/**
 * Reports the reference definitions in `body`. Like CommonMark, a definition cannot continue a
 * paragraph, so it must follow a blank line, the start of the body, another definition or an ATX
 * heading, and lines inside a fenced code block are code.
 */
function scanDefinitions(body: string, found: (link: ParsedLink, start: number) => void): void {
  let fence: string | null = null;
  let previous: "blank" | "definition" | "heading" | "other" = "blank";
  forEachLine(body, (lineStart, _lineEnd, line) => {
    const after = fenceAfter(line, fence);
    if (fence !== null || after !== null) {
      fence = after;
      previous = "other";
    } else if (/^[ \t]*$/.test(line)) {
      previous = "blank";
    } else {
      const label = previous === "other" ? null : DEFINITION_LABEL.exec(line);
      const link = label ? readDefinition(body, lineStart + label[0].length) : null;
      if (link) {
        found(link, lineStart);
        previous = "definition";
        const newline = body.indexOf("\n", link.end);
        return newline === -1 ? body.length + 1 : newline + 1;
      }
      previous = ATX_HEADING.test(line) ? "heading" : "other";
    }
    return undefined;
  });
}

/** Resources a SKILL.md points at, each with the offset in `body` where it is written. */
function scanResourceRefs(body: string): LocatedRef[] {
  const refs = new Map<string, LocatedRef>();
  const remember = (target: string, firm: boolean, offset: number): void => {
    const pathPart = target.replace(/[#?].*$/, "");
    // A link destination is exact; trailing punctuation only ends a prose mention. "." is the
    // skill folder itself.
    const cleaned = firm ? percentDecode(pathPart) : pathPart.replace(/[.,;:)\]]+$/, "");
    if (cleaned.length === 0 || cleaned === ".") return;
    const existing = refs.get(cleaned);
    if (!existing || (firm && !existing.firm)) {
      refs.set(cleaned, { target: cleaned, firm, offset });
    }
  };
  const spans: [number, number][] = [];
  const addLink = (link: ParsedLink, start: number): void => {
    spans.push([start, link.end]);
    if (!isNonLocalLink(link.destination)) remember(link.destination, true, link.start);
  };
  // Open `[` and `![` since the last blank line; true marks an image.
  const openers: boolean[] = [];
  const codeEnds = codeSpanEnds(body);
  let escaped = -1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\\") {
      const next = body[i + 1];
      if (next !== undefined && ASCII_PUNCTUATION.test(next)) escaped = ++i;
    } else if (c === "`") {
      let runEnd = i + 1;
      while (body[runEnd] === "`") runEnd++;
      // A run that follows an escaped backtick is left literal.
      const close = body[i - 1] === "`" ? undefined : codeEnds.get(i);
      i = (close ?? runEnd) - 1;
    } else if (c === "[") {
      openers.push(body[i - 1] === "!" && escaped !== i - 1);
    } else if (c === "]") {
      const image = openers.pop();
      if (image === undefined || body[i + 1] !== "(") continue;
      const link = readInlineLink(body, i + 2);
      if (!link) continue;
      addLink(link, i + 1);
      // As in CommonMark, a link cannot contain another link, so earlier openers are spent.
      if (!image) openers.length = 0;
      i = link.end - 1;
    } else if (c === "<") {
      const link = readAutolink(body, i);
      if (!link) continue;
      addLink(link, i);
      i = link.end - 1;
    } else if (c === "\n" && atLineEnd(body, skipSpaces(body, i + 1))) {
      openers.length = 0;
    }
  }
  scanDefinitions(body, addLink);
  // Blank the parsed links so that a destination is not read a second time as a prose mention.
  let prose = "";
  let copied = 0;
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (end <= copied) continue;
    const from = Math.max(start, copied);
    prose += body.slice(copied, from) + body.slice(from, end).replace(/[^\r\n]/g, " ");
    copied = end;
  }
  prose += body.slice(copied);
  for (const match of prose.matchAll(
    /(?<![\w/.:-])((?:\.\/)?(?:references|scripts|assets)\/[\w./-]+)/g,
  )) {
    remember((match[1] ?? "").replace(/^\.\//, ""), false, match.index);
  }
  return [...refs.values()];
}

/**
 * Resources a SKILL.md points at. Markdown links, images, autolinks and reference definitions are
 * firm; prose and code mentions are soft.
 */
export function extractResourceRefs(body: string): ResourceRef[] {
  return scanResourceRefs(body).map(({ target, firm }) => ({ target, firm }));
}

export async function validateSkillDir(
  dir: string,
  options: ValidateOptions = {},
): Promise<ValidationReport> {
  const diagnostics: Diagnostic[] = [];
  const stats = { files: 0, bytes: 0, scriptFiles: 0, bodyLines: 0 };
  const report = (skill: ValidationReport["skill"], resolved: string): ValidationReport => ({
    path: resolved,
    ok: !diagnostics.some((d) => d.severity === "error"),
    skill,
    diagnostics,
    stats,
  });

  const resolved = await canonicalize(dir);
  const dirInfo = await stat(resolved).catch(() => null);
  if (!dirInfo?.isDirectory()) {
    add(diagnostics, {
      severity: "error",
      code: "SKILL_DIR_MISSING",
      message: `Skill directory not found: ${dir}`,
    });
    return report(null, resolved);
  }

  let files: Awaited<ReturnType<typeof walkTree>>["files"] = [];
  try {
    files = (
      await walkTree(resolved, {
        maxFiles: MAX_FILES * 4,
        maxTotalBytes: MAX_TOTAL_BYTES * 10,
        exclude: isToolSidePath,
      })
    ).files;
  } catch (error) {
    if (error instanceof SkillforgeError && error.code === "LINK_REFUSED") {
      add(diagnostics, {
        severity: "error",
        code: "LINK_REFUSED",
        message: error.message,
        hint: "Skills must contain regular files only; replace links with copies.",
      });
      return report(null, resolved);
    }
    throw error;
  }
  stats.files = files.length;
  stats.bytes = files.reduce((sum, f) => sum + f.bytes, 0);
  if (files.length > MAX_FILES || stats.bytes > MAX_TOTAL_BYTES) {
    add(diagnostics, {
      severity: "warning",
      code: "TREE_LARGE",
      message: `Skill folder has ${files.length} files / ${stats.bytes} bytes (limits: ${MAX_FILES} files / ${MAX_TOTAL_BYTES} bytes).`,
      hint: "Large skills load slowly and are hard to review; move bulk data out of the skill.",
    });
  }

  const skillMd = files.find((f) => f.relativePath === "SKILL.md");
  if (!skillMd) {
    const wrongCase = files.find((f) => f.relativePath.toLowerCase() === "skill.md");
    add(diagnostics, {
      severity: "error",
      code: wrongCase ? "SKILL_MD_CASE" : "SKILL_MD_MISSING",
      message: wrongCase
        ? `Found '${wrongCase.relativePath}' but the file must be named exactly 'SKILL.md'.`
        : "SKILL.md not found in the skill folder.",
    });
    return report(null, resolved);
  }

  const bytes = await readFile(skillMd.absolutePath);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    add(diagnostics, {
      severity: "error",
      code: "ENCODING_INVALID",
      file: "SKILL.md",
      message: "SKILL.md is not valid UTF-8.",
    });
    return report(null, resolved);
  }
  if (text.includes("\0")) {
    add(diagnostics, {
      severity: "error",
      code: "ENCODING_INVALID",
      file: "SKILL.md",
      message: "SKILL.md contains NUL characters.",
    });
    return report(null, resolved);
  }

  const parsed = parseSkillMd(text);
  diagnostics.push(...parsed.diagnostics);
  stats.bodyLines = parsed.body.length === 0 ? 0 : parsed.body.split("\n").length;
  const fm = parsed.frontmatter;
  let skill: ValidationReport["skill"] = null;

  if (fm) {
    const name = fm.name;
    const description = fm.description;
    const folderName = path.basename(resolved);

    if (name === undefined || name === null) {
      add(diagnostics, {
        severity: "error",
        code: "NAME_MISSING",
        file: "SKILL.md",
        message: "Frontmatter is missing the required 'name' field.",
      });
    } else if (typeof name !== "string") {
      add(diagnostics, {
        severity: "error",
        code: "FIELD_TYPE",
        file: "SKILL.md",
        message: `'name' must be a string, found ${typeof name}.`,
        hint: "Quote the value.",
      });
    } else {
      const nameProblem = skillNameProblem(name);
      if (nameProblem !== null) {
        add(diagnostics, {
          severity: "error",
          code: "NAME_INVALID",
          file: "SKILL.md",
          message:
            nameProblem === "device"
              ? `'name' "${name}" is a reserved Windows device name, and Windows can fail to create, open or delete a file or folder with that name.`
              : `'name' "${name}" must be 1-${MAX_NAME_LENGTH} lowercase letters, digits and single hyphens, not starting or ending with a hyphen.`,
          ...(nameProblem === "device"
            ? { hint: `Choose another name, for example "${name}-helper".` }
            : {}),
        });
      }
      if (name !== folderName) {
        add(diagnostics, {
          severity: "error",
          code: "NAME_DIR_MISMATCH",
          file: "SKILL.md",
          message: `'name' "${name}" must match the folder name "${folderName}".`,
          hint: "Rename the folder or the frontmatter value; installers and the Agent Skills spec require them to match.",
        });
      }
    }

    if (description === undefined || description === null) {
      add(diagnostics, {
        severity: "error",
        code: "DESCRIPTION_MISSING",
        file: "SKILL.md",
        message: "Frontmatter is missing the required 'description' field.",
      });
    } else if (typeof description !== "string") {
      add(diagnostics, {
        severity: "error",
        code: "FIELD_TYPE",
        file: "SKILL.md",
        message: `'description' must be a string, found ${typeof description}.`,
        hint: "Quote the value.",
      });
    } else {
      const trimmed = description.trim();
      if (trimmed.length === 0) {
        add(diagnostics, {
          severity: "error",
          code: "DESCRIPTION_MISSING",
          file: "SKILL.md",
          message: "'description' is empty.",
        });
      } else {
        if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
          add(diagnostics, {
            severity: "error",
            code: "DESCRIPTION_TOO_LONG",
            file: "SKILL.md",
            message: `'description' is ${trimmed.length} characters; the limit is ${MAX_DESCRIPTION_LENGTH}.`,
          });
        }
        if (trimmed.length < 20) {
          add(diagnostics, {
            severity: "warning",
            code: "DESCRIPTION_SHORT",
            file: "SKILL.md",
            message:
              "'description' is very short; the model selects skills from it, so state what the skill does and when to use it.",
          });
        }
      }
      const sourceLine = parsed.frontmatterLines.findIndex((l) => /^description\s*:/.test(l));
      const source = sourceLine === -1 ? "" : (parsed.frontmatterLines[sourceLine] ?? "");
      if (/^description\s*:\s*[>|][+-]?\d*\s*$/.test(source)) {
        add(diagnostics, {
          severity: "warning",
          code: "DESCRIPTION_MULTILINE",
          file: "SKILL.md",
          line: sourceLine + 2,
          message: "'description' is written as a multi-line YAML scalar.",
          hint: "Use a single-line description; some installers and tools only read the first line.",
        });
      }
    }

    for (const key of Object.keys(fm)) {
      if (!KNOWN_FRONTMATTER_FIELDS.has(key)) {
        const line = parsed.frontmatterLines.findIndex((l) => l.startsWith(`${key}:`));
        const diagnostic: Diagnostic = {
          severity: "warning",
          code: "FIELD_UNKNOWN",
          file: "SKILL.md",
          message: `Frontmatter field '${key}' is not part of the Agent Skills spec or the Copilot runtime and may be ignored.`,
        };
        if (line !== -1) diagnostic.line = line + 2;
        add(diagnostics, diagnostic);
      }
    }
    if ("allowed-tools" in fm) {
      add(diagnostics, {
        severity: "warning",
        code: "ALLOWED_TOOLS_NOT_GRANTED",
        file: "SKILL.md",
        message:
          "'allowed-tools' does not give a skillforge run extra access: the tools it offers are fixed and its permission callback allows only the workspace and the skill snapshot.",
        hint: "Expect permission denials for tools listed here, such as a shell, during skillforge runs; do not rely on the field for access. docs/sdk-compatibility.md records what was observed.",
      });
    }
    if (fm["disable-model-invocation"] === true) {
      add(diagnostics, {
        severity: "warning",
        code: "MODEL_INVOCATION_DISABLED",
        file: "SKILL.md",
        message:
          "'disable-model-invocation: true' prevents the model from selecting this skill automatically.",
        hint: "Trigger tests will measure 0% activation; only explicit user invocation can load it.",
      });
    }
    if (
      typeof name === "string" &&
      typeof description === "string" &&
      name.length > 0 &&
      description.trim().length > 0
    ) {
      skill = { name, description: description.trim() };
    }
  }

  if (parsed.body.trim().length === 0 && fm) {
    add(diagnostics, {
      severity: "warning",
      code: "BODY_EMPTY",
      file: "SKILL.md",
      message: "SKILL.md has no instructions after the frontmatter.",
    });
  }
  if (stats.bodyLines > MAX_BODY_LINES) {
    add(diagnostics, {
      severity: "warning",
      code: "BODY_LONG",
      file: "SKILL.md",
      message: `SKILL.md body is ${stats.bodyLines} lines; keep it under ${MAX_BODY_LINES} and move detail into references/.`,
    });
  }

  const bodyLine = lineIndexer(parsed.body);
  for (const ref of scanResourceRefs(parsed.body)) {
    const problem = relativePathProblem(ref.target);
    const base: Pick<Diagnostic, "file" | "line"> = {
      file: "SKILL.md",
      line: parsed.bodyStartLine + bodyLine(ref.offset),
    };
    if (problem) {
      add(diagnostics, {
        severity: "error",
        code: "RESOURCE_UNSAFE",
        ...base,
        message: `Reference "${ref.target}" is not a safe relative path: ${problem}.`,
      });
      continue;
    }
    const wanted = toPosix(ref.target).replace(/\/+$/, "");
    const exists = files.some(
      (f) => f.relativePath === wanted || f.relativePath.startsWith(`${wanted}/`),
    );
    if (!exists) {
      add(diagnostics, {
        severity: ref.firm ? "error" : "warning",
        code: "RESOURCE_MISSING",
        ...base,
        message: `Referenced resource "${ref.target}" does not exist in the skill folder.`,
        hint: ref.firm
          ? isToolSidePath(wanted)
            ? "Files under evals/ are never offered to the model, so a skill cannot rely on them. Move the file out of evals/."
            : "Fix the link or add the file."
          : "If this is an output path rather than a bundled file, ignore this warning.",
      });
    }
  }

  const risky = files.filter((f) =>
    RISKY_EXTENSIONS.has(path.extname(f.relativePath).toLowerCase()),
  );
  const scripts = files.filter(
    (f) =>
      f.relativePath.startsWith("scripts/") ||
      SCRIPT_EXTENSIONS.has(path.extname(f.relativePath).toLowerCase()),
  );
  const riskyPaths = new Set(risky.map((f) => f.relativePath));
  const plainScripts = scripts.filter((f) => !riskyPaths.has(f.relativePath));
  stats.scriptFiles = riskyPaths.size + plainScripts.length;
  for (const file of risky) {
    add(diagnostics, {
      severity: "warning",
      code: "EXECUTABLE_BUNDLED",
      file: file.relativePath,
      message: `Bundled executable or script host file "${file.relativePath}".`,
      hint: "skillforge never executes bundled programs; review this file before installing the skill.",
    });
  }
  if (plainScripts.length > 0) {
    add(diagnostics, {
      severity: "info",
      code: "SCRIPTS_BUNDLED",
      message: `${plainScripts.length} bundled script file(s). Evaluations expose no shell tool, so these are never run by skillforge.`,
    });
  }

  if (skill) {
    for (const root of options.collisionRoots ?? []) {
      const owner = await findSkillNamed(root, skill.name, resolved);
      if (owner) {
        add(diagnostics, {
          severity: "warning",
          code: "NAME_COLLISION",
          message: `Another skill named "${skill.name}" exists at ${owner}.`,
          hint: "Two skills with one name make activation ambiguous; rename one or remove the other.",
        });
      }
    }
  }
  return report(skill, resolved);
}

async function findSkillNamed(root: string, name: string, except: string): Promise<string | null> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(root, entry.name);
    if (samePath(await canonicalize(candidate), except)) continue;
    const text = await readFile(path.join(candidate, "SKILL.md"), "utf8").catch(() => null);
    if (text === null) continue;
    const found = parseSkillMd(text).frontmatter?.name;
    if (found === name) return candidate;
  }
  return null;
}

export interface RootValidation {
  root: string;
  reports: ValidationReport[];
  diagnostics: Diagnostic[];
  ok: boolean;
}

/** Validates every skill folder directly under `root` and rejects duplicate names among them. */
export async function validateSkillsRoot(
  root: string,
  options: ValidateOptions = {},
): Promise<RootValidation> {
  const resolved = await canonicalize(root);
  const entries = (await readdir(resolved, { withFileTypes: true })).filter((e) => e.isDirectory());
  const reports: ValidationReport[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    reports.push(await validateSkillDir(path.join(resolved, entry.name), options));
  }
  const diagnostics: Diagnostic[] = [];
  const byName = new Map<string, string[]>();
  for (const r of reports) {
    if (!r.skill) continue;
    byName.set(r.skill.name, [...(byName.get(r.skill.name) ?? []), r.path]);
  }
  for (const [name, paths] of byName) {
    if (paths.length > 1) {
      diagnostics.push({
        severity: "error",
        code: "NAME_DUPLICATE",
        message: `Skill name "${name}" is declared by ${paths.length} folders: ${paths.join(", ")}.`,
      });
    }
  }
  const ok = reports.every((r) => r.ok) && diagnostics.every((d) => d.severity !== "error");
  return { root: resolved, reports, diagnostics, ok };
}
