import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SkillforgeError } from "../utils/errors.ts";

export const PROMPT_NAMES = [
  "interview",
  "author",
  "repair-skill",
  "improve",
  "repair-edit",
  "generate-evals",
  "repair-evals",
  "grade-rubric",
  "taste-judge",
  "compare-blind",
  "propose-description",
  "improve-from-failures",
  "repair-improvement",
  "authoring-examples",
] as const;
export type PromptName = (typeof PROMPT_NAMES)[number];

const PLACEHOLDER = /\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g;

/** The `prompts/` folder next to `src/` and `dist/`, which sit at the same depth. */
export function promptsDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts");
}

/**
 * Fills `{{name}}` placeholders. It is strict in both directions, so a renamed placeholder or a
 * forgotten value fails a test instead of sending a model "{{name}}" or silently dropping input.
 * Values are inserted as they are, in one pass: a value that contains `{{x}}` is not expanded.
 */
export function renderTemplate(
  template: string,
  values: Readonly<Record<string, string>>,
  label: string,
): string {
  const wanted = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER)) wanted.add(match[1] ?? "");
  const missing = [...wanted].filter((key) => !Object.hasOwn(values, key));
  const unused = Object.keys(values).filter((key) => !wanted.has(key));
  if (missing.length > 0 || unused.length > 0) {
    const parts = [
      missing.length > 0 ? `no value for ${missing.map((key) => `{{${key}}}`).join(", ")}` : "",
      unused.length > 0 ? `no placeholder for ${unused.join(", ")}` : "",
    ].filter((part) => part.length > 0);
    throw new SkillforgeError("INTERNAL", `Prompt template "${label}": ${parts.join("; ")}.`);
  }
  return template.replace(PLACEHOLDER, (_whole, key: string) => values[key] ?? "");
}

export async function loadPromptTemplate(name: PromptName): Promise<string> {
  const file = path.join(promptsDir(), `${name}.md`);
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    throw new SkillforgeError("INTERNAL", `Prompt template is missing or unreadable: ${file}`, {
      cause: error,
    });
  }
}

export async function renderPrompt(
  name: PromptName,
  values: Readonly<Record<string, string>>,
): Promise<string> {
  return renderTemplate(await loadPromptTemplate(name), values, name);
}
