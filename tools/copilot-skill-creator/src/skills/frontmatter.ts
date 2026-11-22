import { parseDocument } from "yaml";

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  hint?: string;
}

export interface ParsedSkillMd {
  /** The parsed YAML mapping, or null when it is missing or unusable. */
  frontmatter: Record<string, unknown> | null;
  body: string;
  /** 1-based line number of the first body line. */
  bodyStartLine: number;
  diagnostics: Diagnostic[];
  /** Source lines of the frontmatter block, used for line-accurate follow-up checks. */
  frontmatterLines: string[];
}

const FENCE = /^---[ \t]*$/;
const CLOSING_FENCE = /^(?:---|\.\.\.)[ \t]*$/;

export function parseSkillMd(rawText: string, file = "SKILL.md"): ParsedSkillMd {
  const diagnostics: Diagnostic[] = [];
  let text = rawText;
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
    diagnostics.push({
      severity: "warning",
      code: "BOM",
      file,
      message: "File starts with a UTF-8 byte order mark.",
      hint: "Save SKILL.md as UTF-8 without BOM so the opening '---' is the first byte.",
    });
  }
  const lines = text.split(/\r?\n/);
  if (!FENCE.test(lines[0] ?? "")) {
    diagnostics.push({
      severity: "error",
      code: "FRONTMATTER_MISSING",
      file,
      line: 1,
      message: "SKILL.md must start with a YAML frontmatter block delimited by '---' lines.",
      hint: "Add '---', then 'name:' and 'description:', then a closing '---' as the first lines.",
    });
    return { frontmatter: null, body: text, bodyStartLine: 1, diagnostics, frontmatterLines: [] };
  }
  const closing = lines.findIndex((line, index) => index > 0 && CLOSING_FENCE.test(line));
  if (closing === -1) {
    diagnostics.push({
      severity: "error",
      code: "FRONTMATTER_UNCLOSED",
      file,
      line: 1,
      message: "The opening '---' has no matching closing '---' line.",
    });
    return {
      frontmatter: null,
      body: "",
      bodyStartLine: lines.length + 1,
      diagnostics,
      frontmatterLines: lines.slice(1),
    };
  }
  const frontmatterLines = lines.slice(1, closing);
  const body = lines.slice(closing + 1).join("\n");
  const bodyStartLine = closing + 2;
  const yamlSource = frontmatterLines.join("\n");

  const doc = parseDocument(yamlSource, { uniqueKeys: true });
  for (const error of doc.errors) {
    const position = error.linePos?.[0];
    const line = position ? position.line + 1 : undefined;
    const sourceLine = position ? (frontmatterLines[position.line - 1] ?? "") : "";
    const diagnostic: Diagnostic = {
      severity: "error",
      code: error.code === "DUPLICATE_KEY" ? "FRONTMATTER_DUPLICATE_KEY" : "FRONTMATTER_YAML",
      file,
      message: `Invalid YAML in frontmatter: ${error.message.split("\n")[0]?.replace(/ at line \d+, column \d+:?$/, "")}`,
    };
    if (line !== undefined) diagnostic.line = line;
    if (position) diagnostic.column = position.col;
    if (error.code === "BLOCK_AS_IMPLICIT_KEY" && /^\s*description\s*:/.test(sourceLine)) {
      diagnostic.hint =
        "An unquoted description cannot contain ': '. Wrap it in double quotes or use a '>-' block scalar.";
    }
    diagnostics.push(diagnostic);
  }
  for (const warning of doc.warnings) {
    diagnostics.push({
      severity: "warning",
      code: "FRONTMATTER_YAML_WARNING",
      file,
      message: warning.message.split("\n")[0] ?? warning.message,
    });
  }
  if (doc.errors.length > 0) {
    return { frontmatter: null, body, bodyStartLine, diagnostics, frontmatterLines };
  }
  const value: unknown = doc.toJS();
  if (value === null || value === undefined) {
    diagnostics.push({
      severity: "error",
      code: "FRONTMATTER_EMPTY",
      file,
      line: 2,
      message: "The frontmatter block is empty; 'name' and 'description' are required.",
    });
    return { frontmatter: null, body, bodyStartLine, diagnostics, frontmatterLines };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    diagnostics.push({
      severity: "error",
      code: "FRONTMATTER_NOT_MAPPING",
      file,
      line: 2,
      message: "The frontmatter must be a YAML mapping of keys to values.",
    });
    return { frontmatter: null, body, bodyStartLine, diagnostics, frontmatterLines };
  }
  return {
    frontmatter: value as Record<string, unknown>,
    body,
    bodyStartLine,
    diagnostics,
    frontmatterLines,
  };
}
