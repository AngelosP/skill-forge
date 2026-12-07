import { describe, expect, it } from "vitest";
import { loadPromptTemplate } from "../../src/authoring/prompts.ts";
import { checkedCertainty, exampleDigest, partitionExamples } from "../../src/evals/certainty.ts";
import { styleNoteSha256 } from "../../src/evals/examples.ts";
import { MAX_TASTE_PROMPT_CHARS, tastePrompt } from "../../src/evals/taste-session.ts";
import { checkCertainty, wilson95 } from "../../src/schemas/certainty.ts";
import type { Example } from "../../src/schemas/examples.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { TINY_EXAMPLES } from "../support/taste.ts";

describe("taste guidance and certainty", () => {
  it("uses first N anchors only, keeps labels/notes off held targets and refuses duplicate output leakage", async () => {
    const { anchors, heldAside } = partitionExamples(TINY_EXAMPLES);
    expect(anchors.map((a) => a.id)).toEqual(["anchor-liked", "anchor-not-me"]);
    const target = heldAside[0];
    if (!target) throw new Error("Missing test target");
    const prompt = tastePrompt(
      {
        template: await loadPromptTemplate("taste-judge"),
        anchors,
        styleNote: TINY_EXAMPLES.styleNote,
      },
      target,
    );
    expect(prompt).toContain(target.output);
    expect(prompt).not.toContain(target.note);
    const targetText = prompt.slice(prompt.indexOf("## Target task"));
    expect(targetText).not.toContain("verdict");
    expect(targetText).not.toContain("HELD_NOTE");
    expect(() =>
      partitionExamples({
        ...TINY_EXAMPLES,
        examples: [...anchors, { ...target, output: anchors[0]?.output ?? "" }],
      }),
    ).toThrow(/Duplicate/);
  });

  it("enforces the inclusive anchor budget plus target and complete prompt limits without truncation", async () => {
    const template = await loadPromptTemplate("taste-judge");
    const anchor: Example = { id: "a", task: "", output: "x".repeat(50_000), verdict: "liked" };
    expect(tastePrompt({ template, anchors: [anchor] }, { task: "", output: "answer" })).toContain(
      anchor.output,
    );
    expect(() =>
      tastePrompt({ template, anchors: [anchor], styleNote: "x" }, { task: "", output: "" }),
    ).toThrow(/50,000/);
    expect(() =>
      tastePrompt({ template, anchors: [] }, { task: "", output: "x".repeat(20_001) }),
    ).toThrow(/material/);
    expect(() =>
      tastePrompt(
        { template, anchors: [anchor] },
        { task: "x".repeat(30_001), output: "x".repeat(20_000) },
      ),
    ).toThrow(/material/);
    expect(() =>
      tastePrompt(
        { template: `${"x".repeat(MAX_TASTE_PROMPT_CHARS)}${template}`, anchors: [] },
        { task: "", output: "" },
      ),
    ).toThrow(/120,000/);
    expect(() =>
      tastePrompt(
        { template, anchors: [{ ...anchor, output: "\u0001".repeat(50_000) }] },
        { task: "", output: "" },
      ),
    ).toThrow(/120,000/);
  });

  it("does not trust forged agrees flags even when all aggregate arithmetic validates", async () => {
    const { anchors, heldAside } = partitionExamples(TINY_EXAMPLES);
    const held = heldAside[0];
    if (!held) throw new Error("Missing test target");
    const record = {
      schemaVersion: 1,
      skill: { name: "demo-skill" },
      createdAt: "2026-01-01T00:00:00.000Z",
      judge: { promptSha256: sha256Hex(await loadPromptTemplate("taste-judge")) },
      styleNoteSha256: styleNoteSha256(TINY_EXAMPLES),
      anchors: anchors.map(exampleDigest),
      heldAside: heldAside.map((e) => ({ ...exampleDigest(e), verdict: e.verdict })),
      repeats: 1,
      bar: { minHeldAside: 1, minLowerBound: 0 },
      results: [
        {
          model: "cheap",
          examples: [{ id: held.id, labels: ["not-me"], agrees: true }],
          agreed: 1,
          total: 1,
          ...wilson95(1, 1),
          meetsBar: true,
        },
      ],
    };
    expect(checkCertainty(record).problem).toBeNull();
    expect(checkedCertainty(record, "demo-skill").problem).toContain("saved labels");
    expect(checkedCertainty(record, "other-skill").problem).toContain("another skill");
  });
});
