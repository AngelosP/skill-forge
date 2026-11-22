import { describe, expect, it } from "vitest";
import {
  blindLabels,
  type ComparedOutput,
  comparisonPrompt,
  MAX_REASONING_CHARS,
  parseComparison,
} from "../../src/evals/comparator.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";

describe("blindLabels", () => {
  it("is the same for the same seed, case and trial, and shows each arm as A in some pairs", () => {
    const labels = Array.from({ length: 40 }, (_, index) =>
      blindLabels(7, "exec-1", index + 1, "without_skill"),
    );

    expect(blindLabels(7, "exec-1", 3, "without_skill")).toEqual(labels[2]);
    for (const pair of labels) {
      expect([pair.A, pair.B].sort()).toEqual(["with_skill", "without_skill"]);
    }
    const skillFirst = labels.filter((pair) => pair.A === "with_skill").length;
    expect(skillFirst).toBeGreaterThan(5);
    expect(skillFirst).toBeLessThan(35);
  });

  it("pairs the skill with an earlier version the same way", () => {
    const pair = blindLabels(1, "exec-1", 1, "previous_skill");

    expect([pair.A, pair.B].sort()).toEqual(["previous_skill", "with_skill"]);
  });

  it("changes with the seed", () => {
    const orders = new Set(
      Array.from({ length: 16 }, (_, seed) => blindLabels(seed, "exec-1", 1, "without_skill").A),
    );

    expect(orders.size).toBe(2);
  });
});

describe("comparisonPrompt", () => {
  const first: ComparedOutput = {
    finalAnswer: "I wrote report.json.",
    files: [
      { path: "report.json", status: "created", text: '{"total":2}', note: null },
      { path: "data.csv", status: "unchanged", text: "sku,qty", note: null },
    ],
    deleted: [],
  };
  const second: ComparedOutput = {
    finalAnswer: null,
    files: [{ path: "report.json", status: "created", text: '{"total":0}', note: null }],
    deleted: ["data.csv"],
  };

  it("lays out the task, the criteria and both outputs as fenced material", async () => {
    const prompt = await comparisonPrompt({
      task: "Produce the report from data.csv.",
      criteria: [{ id: "accurate", type: "rubric", criterion: "The total matches data.csv." }],
      A: first,
      B: second,
    });

    expect(prompt).toContain("```text\nProduce the report from data.csv.\n```");
    expect(prompt).toContain("### `accurate`\n\nThe total matches data.csv.");
    const a = prompt.indexOf("# Output A");
    const b = prompt.indexOf("# Output B");
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    const partA = prompt.slice(a, b);
    const partB = prompt.slice(b);
    expect(partA).toContain("```text\nI wrote report.json.\n```");
    expect(partA).toContain('### `report.json` (created)\n\n```text\n{"total":2}\n```');
    expect(partA).toContain("### `data.csv` (unchanged from the starting folder)");
    expect(partB).toContain("The agent gave no final answer.");
    expect(partB).toContain('```text\n{"total":0}\n```');
    expect(partB).toContain("deleted these files from the starting folder: `data.csv`");
    expect(prompt).toContain("`comparison.json`");
    expect(prompt).not.toMatch(/\{\{[A-Za-z]/);
  });

  it("says when the suite gives no criteria", async () => {
    const prompt = await comparisonPrompt({ task: "Do it.", criteria: [], A: first, B: second });

    expect(prompt).toContain("The suite gives no criteria beyond the task itself.");
  });

  it("never tells the comparator about skills or which configuration made which output", async () => {
    const prompt = await comparisonPrompt({ task: "Do it.", criteria: [], A: first, B: second });

    expect(prompt).not.toMatch(/skill|baseline|\barms?\b|version|candidate/i);
  });
});

function problemOf(run: () => unknown): SkillforgeError {
  try {
    run();
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("expected the comparison to be refused");
}

describe("parseComparison", () => {
  it.each(["A", "B", "tie"] as const)("reads a winner of %s with its reasoning", (winner) => {
    expect(
      parseComparison(JSON.stringify({ winner, reasoning: "  A has the right total. " })),
    ).toEqual({ winner, reasoning: "A has the right total." });
  });

  it("reads a file that starts with a byte order mark", () => {
    expect(parseComparison(`\uFEFF${JSON.stringify({ winner: "B", reasoning: "r" })}`)).toEqual({
      winner: "B",
      reasoning: "r",
    });
  });

  it("shortens long reasoning rather than refusing the answer", () => {
    const { reasoning } = parseComparison(
      JSON.stringify({ winner: "A", reasoning: "r".repeat(MAX_REASONING_CHARS + 10) }),
    );

    expect(reasoning).toHaveLength(MAX_REASONING_CHARS);
    expect(reasoning.endsWith("\u2026")).toBe(true);
  });

  it.each([
    [null, "The comparator did not write comparison.json."],
    ["{not json", "The comparator's comparison.json is not valid JSON"],
    [JSON.stringify({ winner: "C", reasoning: "r" }), "winner"],
    [JSON.stringify({ winner: "a", reasoning: "r" }), "winner"],
    [JSON.stringify({ winner: "A" }), "reasoning"],
    [JSON.stringify({ winner: "A", reasoning: "  " }), "reasoning: must not be empty"],
    [JSON.stringify({ winner: "A", reasoning: "r", arm: "with_skill" }), 'Unrecognized key: "arm"'],
    [JSON.stringify(["A"]), "not in the expected form"],
  ])("refuses %j", (text, message) => {
    const problem = problemOf(() => parseComparison(text));

    expect(problem.code).toBe("INVALID_ARTIFACT");
    expect(problem.message).toContain(message);
  });
});
