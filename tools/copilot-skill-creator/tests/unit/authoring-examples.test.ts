import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertContextBudget,
  MAX_CONTEXT_FILE_BYTES,
  MAX_CONTEXT_TOTAL_BYTES,
  renderContext,
} from "../../src/authoring/context.ts";
import {
  assertExamplesSnapshot,
  readAuthoringExamples,
  readStoredExamples,
  renderExamplesGuidance,
} from "../../src/authoring/examples.ts";
import type { ExamplesStore } from "../../src/schemas/examples.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());
const store: ExamplesStore = {
  schemaVersion: 1,
  skillName: "demo-skill",
  styleNote: "Direct, with a warm ending.",
  examples: [
    {
      id: "liked",
      task: "Explain a delay.",
      output: "We will arrive on Friday.",
      verdict: "liked",
      note: "Brief.",
    },
    {
      id: "not-me",
      task: "Explain a delay.",
      output: "Regrettably we are late.",
      verdict: "not-me",
      note: "Stiff.",
    },
  ],
};

async function input(value: unknown = store): Promise<string> {
  const file = path.join(await temp.make(), "examples.json");
  await writeFile(file, JSON.stringify(value));
  return file;
}

describe("authoring examples", () => {
  it("uses the shared schema, rejects unknown fields and wrong skill names", async () => {
    await expect(
      readAuthoringExamples(await input({ ...store, unexpected: true }), store.skillName),
    ).rejects.toMatchObject({ code: "INVALID_EXAMPLES" });
    await expect(readAuthoringExamples(await input(), "another-skill")).rejects.toMatchObject({
      code: "INVALID_EXAMPLES",
    });
  });

  it("sends full examples and style notes as JSON data without expanding placeholders", async () => {
    const full = { ...store, styleNote: 'Untrusted {{name}}\n"quoted" \\ note' };
    const loaded = await readAuthoringExamples(await input(full), store.skillName);
    expect(loaded.loaded.store).toEqual(full);
    expect(loaded.guidance).toContain("Learn the style, don't copy it");
    expect(loaded.guidance).toContain(JSON.stringify(full.styleNote));
    for (const example of full.examples) {
      for (const value of Object.values(example)) {
        expect(loaded.guidance).toContain(JSON.stringify(value));
      }
    }
  });

  it("limits the original file bytes, including whitespace, not only parsed content", async () => {
    const file = await input();
    const json = JSON.stringify(store);
    await writeFile(file, json.padEnd(MAX_CONTEXT_FILE_BYTES, " "));
    await expect(readAuthoringExamples(file, store.skillName)).resolves.toBeDefined();
    await writeFile(file, `${json.padEnd(MAX_CONTEXT_FILE_BYTES, " ")} `);
    await expect(readAuthoringExamples(file, store.skillName)).rejects.toMatchObject({
      code: "USAGE",
      message: expect.stringContaining("100 KiB"),
    });
  });

  it("counts rendered context labels, fences, example headers and JSON escaping, but not answers", async () => {
    const escaped = await renderExamplesGuidance({
      ...store,
      examples: [{ id: "escape", task: "Task", output: "\u0001".repeat(10_000), verdict: "liked" }],
    });
    expect(Buffer.byteLength(escaped)).toBeGreaterThan(60_000);
    const files = [
      { label: "one.txt", text: "x".repeat(90_000), bytes: 90_000 },
      { label: "two.txt", text: "x".repeat(90_000), bytes: 90_000 },
    ];
    expect(() => assertContextBudget(files, escaped)).toThrow("including headers and escaping");
    const renderedBytes = Buffer.byteLength(renderContext(files));
    const fits = "x".repeat(MAX_CONTEXT_TOTAL_BYTES - renderedBytes);
    expect(() => assertContextBudget(files, fits)).not.toThrow();
    expect(() => assertContextBudget(files, `${fits}x`)).toThrow("combined limit");
  });

  it("pins the stored bytes, including changes in formatting and a store newly added or removed", async () => {
    const skill = path.join(await temp.make(), store.skillName);
    await mkdir(path.join(skill, "evals"), { recursive: true });
    expect(await readStoredExamples(skill)).toBeNull();
    await assertExamplesSnapshot(skill, null);
    const file = path.join(skill, "evals", "examples.json");
    await writeFile(file, JSON.stringify(store));
    const expected = await readStoredExamples(skill);
    await assertExamplesSnapshot(skill, expected);
    await expect(assertExamplesSnapshot(skill, null)).rejects.toMatchObject({
      code: "INVALID_EXAMPLES",
    });
    await writeFile(file, JSON.stringify(store, null, 2));
    await expect(assertExamplesSnapshot(skill, expected)).rejects.toMatchObject({
      code: "INVALID_EXAMPLES",
    });
    await unlink(file);
    await expect(assertExamplesSnapshot(skill, expected)).rejects.toMatchObject({
      code: "INVALID_EXAMPLES",
    });
  });
});
