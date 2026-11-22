import { describe, expect, it } from "vitest";
import {
  checkProposal,
  describeResults,
  type ProposerInput,
  proposerPrompt,
} from "../../src/optimize/proposer.ts";

const SKILL_MD =
  "---\nname: demo-skill\ndescription: Use when the user asks for a demo.\n---\n\n# Demo\n";

const input: ProposerInput = {
  name: "demo-skill",
  body: "# Demo\n\nBuild the report.\n",
  current: {
    description: "Use when the user asks for a demo.",
    cases: [
      { prompt: "make the quarterly demo report", shouldInvoke: true, graded: 3, invoked: 1 },
      { prompt: "what is the weather", shouldInvoke: false, graded: 3, invoked: 2 },
      { prompt: "build a demo from my csv", shouldInvoke: true, graded: 3, invoked: 3 },
      { prompt: "timed out request", shouldInvoke: true, graded: 0, invoked: 0 },
    ],
  },
  earlier: [],
};

describe("describeResults", () => {
  it("groups the requests by what went wrong and counts the trials", () => {
    const text = describeResults(input.current.cases);
    expect(text).toContain("Correct in 5 of 9 scored trials.");
    const missed = text.indexOf("## Should have used the skill, but did not");
    const wrong = text.indexOf("## Used the skill, but should not have");
    const right = text.indexOf("## Handled correctly");
    const unscored = text.indexOf("## No usable result");
    expect(missed).toBeGreaterThan(-1);
    expect(wrong).toBeGreaterThan(missed);
    expect(right).toBeGreaterThan(wrong);
    expect(unscored).toBeGreaterThan(right);
    expect(text.slice(missed, wrong)).toContain("make the quarterly demo report");
    expect(text.slice(missed, wrong)).toContain("used it in 1 of 3 trials");
    expect(text.slice(wrong, right)).toContain("what is the weather");
    expect(text.slice(wrong, right)).toContain("used it in 2 of 3 trials");
    expect(text.slice(right, unscored)).toContain("build a demo from my csv");
    expect(text.slice(unscored)).toContain("timed out request");
  });

  it("leaves out a group that is empty", () => {
    const text = describeResults([
      { prompt: "build a demo", shouldInvoke: true, graded: 2, invoked: 2 },
    ]);
    expect(text).not.toContain("Should have used");
    expect(text).not.toContain("No usable result");
  });
});

describe("proposerPrompt", () => {
  it("shows the body, the current description and its train results", async () => {
    const prompt = await proposerPrompt(input, null);
    expect(prompt).toContain("Build the report.");
    expect(prompt).toContain("Use when the user asks for a demo.");
    expect(prompt).toContain("make the quarterly demo report");
    expect(prompt).toMatch(/# Descriptions tried before, and how they did\s+none/);
    expect(prompt).toMatch(/# Problems with your previous proposal \(may be "none"\)\s+none/);
  });

  it("lists earlier attempts with the requests each got wrong", async () => {
    const prompt = await proposerPrompt(
      {
        ...input,
        earlier: [
          {
            description: "An earlier try about demos.",
            cases: [
              { prompt: "earlier miss", shouldInvoke: true, graded: 2, invoked: 0 },
              { prompt: "earlier hit", shouldInvoke: true, graded: 2, invoked: 2 },
            ],
          },
        ],
      },
      null,
    );
    expect(prompt).toContain("An earlier try about demos.");
    expect(prompt).toContain("Correct in 2 of 4 scored trials.");
    expect(prompt).toContain("earlier miss");
    expect(prompt).not.toContain("earlier hit");
  });

  it("explains why the previous proposal was rejected", async () => {
    const prompt = await proposerPrompt(input, {
      previous: "Too similar.",
      problems: ["It is the same as the current description."],
    });
    expect(prompt).toContain("Too similar.");
    expect(prompt).toContain("It is the same as the current description.");
  });
});

describe("checkProposal", () => {
  const context = { skillMd: SKILL_MD, known: ["Use when the user asks for a demo."] };

  it("accepts a new description and puts it on one line", () => {
    const checked = checkProposal(
      JSON.stringify({
        description: "  Use when the user\n  wants a demo report. ",
        rationale: "r",
      }),
      context,
    );
    expect(checked.problems).toEqual([]);
    expect(checked.blocking).toBe(false);
    expect(checked.value).toEqual({
      description: "Use when the user wants a demo report.",
      rationale: "r",
    });
  });

  it.each([
    ["no file", null, /did not write proposal\.json/],
    ["text that is not JSON", "{oops", /not valid JSON/],
    ["no description", JSON.stringify({ rationale: "r" }), /"description"/],
    ["an empty description", JSON.stringify({ description: "  " }), /empty/],
    ["a description that is too long", JSON.stringify({ description: "x".repeat(1025) }), /1024/],
    [
      "a description already tried",
      JSON.stringify({ description: "Use when the user  asks for a demo." }),
      /already been tried/,
    ],
  ])("rejects %s", (_label, text, problem) => {
    const checked = checkProposal(text, context);
    expect(checked.blocking).toBe(true);
    expect(checked.problems.join("\n")).toMatch(problem);
  });
});
