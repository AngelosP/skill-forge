import { readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  loadPromptTemplate,
  PROMPT_NAMES,
  type PromptName,
  promptsDir,
  renderPrompt,
  renderTemplate,
} from "../../src/authoring/prompts.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";

function failureOf(run: () => unknown): SkillforgeError {
  try {
    run();
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("expected the call to fail");
}

describe("renderTemplate", () => {
  it("fills every occurrence of every placeholder", () => {
    expect(renderTemplate("{{a}} and {{b}} and {{a}}", { a: "1", b: "2" }, "t")).toBe(
      "1 and 2 and 1",
    );
  });

  it("names the placeholder that has no value", () => {
    const error = failureOf(() => renderTemplate("{{a}} {{b}}", { a: "1" }, "demo"));

    expect(error.code).toBe("INTERNAL");
    expect(error.message).toBe('Prompt template "demo": no value for {{b}}.');
  });

  it("names a value that has no placeholder", () => {
    const error = failureOf(() => renderTemplate("{{a}}", { a: "1", extra: "2" }, "demo"));

    expect(error.message).toBe('Prompt template "demo": no placeholder for extra.');
  });

  it("reports both problems at once", () => {
    const error = failureOf(() => renderTemplate("{{a}}", { b: "2" }, "demo"));

    expect(error.message).toContain("no value for {{a}}");
    expect(error.message).toContain("no placeholder for b");
  });

  it("does not take a name from the prototype as a value", () => {
    const error = failureOf(() => renderTemplate("{{constructor}} {{toString}}", {}, "demo"));

    expect(error.message).toContain("no value for {{constructor}}, {{toString}}");
  });

  it("inserts a value as it is: no second expansion, and no special meaning for $", () => {
    const rendered = renderTemplate("{{a}}|{{b}}", { a: "{{b}}", b: "$& $1 $$ $`" }, "t");

    expect(rendered).toBe("{{b}}|$& $1 $$ $`");
  });

  it("leaves text that only looks like a placeholder", () => {
    const text = "{ {a}} {{ a}} {{1a}} {{a-b}} {x} }}a{{";

    expect(renderTemplate(text, {}, "t")).toBe(text);
  });
});

// What each shipped template is documented to take. A template and its caller must agree.
const PLACEHOLDERS: Record<PromptName, string[]> = {
  interview: ["request", "context", "maxQuestions"],
  author: ["name", "request", "context"],
  "repair-skill": ["name", "problems", "request"],
  improve: ["name", "change", "context"],
  "repair-edit": ["name", "problems", "change"],
  "generate-evals": [
    "name",
    "skillText",
    "positives",
    "negatives",
    "nearMisses",
    "executions",
    "slots",
  ],
  "repair-evals": ["name", "problems", "slots"],
  "grade-rubric": ["task", "answer", "files", "criteria"],
  "compare-blind": ["task", "criteria", "answerA", "filesA", "answerB", "filesB"],
  "propose-description": ["name", "body", "current", "results", "history", "problems"],
  "improve-from-failures": ["name", "description", "failures", "notes", "review"],
  "repair-improvement": ["name", "problems", "description"],
};

// The path each template gives as its example of a path relative to the working directory.
const EXAMPLE_PATH: Record<PromptName, string> = {
  interview: "questions.json",
  author: "{{name}}/SKILL.md",
  "repair-skill": "{{name}}/SKILL.md",
  improve: "{{name}}/SKILL.md",
  "repair-edit": "{{name}}/SKILL.md",
  "generate-evals": "suite/evals.json",
  "repair-evals": "suite/evals.json",
  "grade-rubric": "verdict.json",
  "compare-blind": "comparison.json",
  "propose-description": "proposal.json",
  "improve-from-failures": "{{name}}/SKILL.md",
  "repair-improvement": "{{name}}/SKILL.md",
};

describe("the shipped prompt templates", () => {
  it("are exactly the ones the tool knows about", async () => {
    const files = (await readdir(promptsDir())).toSorted();

    expect(files).toEqual(PROMPT_NAMES.map((name) => `${name}.md`).toSorted());
    expect(Object.keys(PLACEHOLDERS).toSorted()).toEqual([...PROMPT_NAMES].toSorted());
  });

  it.each(PROMPT_NAMES)("%s renders with exactly its documented placeholders", async (name) => {
    const values = Object.fromEntries(PLACEHOLDERS[name].map((key) => [key, `«${key}»`]));

    const text = await renderPrompt(name, values);

    for (const key of PLACEHOLDERS[name]) expect(text).toContain(`«${key}»`);
    expect(text).not.toMatch(/\{\{[A-Za-z]/);
  });

  it.each(PROMPT_NAMES)("%s refuses a value its template has no place for", async (name) => {
    const values = Object.fromEntries(PLACEHOLDERS[name].map((key) => [key, "x"]));

    await expect(renderPrompt(name, { ...values, surprise: "x" })).rejects.toMatchObject({
      code: "INTERNAL",
    });
  });

  it.each(PROMPT_NAMES)("%s tells the model to stay out of the shell", async (name) => {
    const text = await loadPromptTemplate(name);

    expect(text).toMatch(/do not run anything|file reading and writing tools only/i);
  });

  it.each(PROMPT_NAMES)(
    "%s says where the working directory is and that only it is kept",
    async (name) => {
      const text = await loadPromptTemplate(name);

      expect(text).toContain("The working directory is the folder that `.` refers to.");
      expect(text).toContain(`Give every path relative to it, as in \`${EXAMPLE_PATH[name]}\``);
      expect(text).toContain("a path that begins with `/` or a drive letter points outside it");
      expect(text).toContain(
        "Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.",
      );
    },
  );
});
