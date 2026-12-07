import { describe, expect, it } from "vitest";
import type { BenchmarkSummary } from "../../src/evals/analytics.ts";
import { classifyTaste, compareTaste } from "../../src/evals/taste-compare.ts";
import { emptyTasteCounts, type TasteCounts } from "../../src/evals/taste-summary.ts";
import { renderCompareConsole } from "../../src/reporting/compare.ts";
import type { TasteJudge } from "../../src/schemas/run.ts";
import type { SuiteCase } from "../../src/schemas/suite.ts";
import { afterRun, beforeRun, compareRuns, SKILL_MD_CHANGED } from "../support/comparisons.ts";
import { executionCase } from "../support/records.ts";

const counts = (init: Partial<TasteCounts>): TasteCounts => ({ ...emptyTasteCounts(), ...init });

const AI: TasteJudge = {
  mode: "ai",
  model: "judge-a",
  promptSha256: "a".repeat(64),
  examples: { snapshotFile: "examples.snapshot.json", sha256: "b".repeat(64) },
};

function summaryWith(withSkill: Partial<TasteCounts>): BenchmarkSummary {
  const arm = counts(withSkill);
  return {
    taste: {
      certainty: null,
      totals: arm,
      checks: [{ evalId: "reply", checkId: "voice", arms: { with_skill: arm } }],
    },
  } as unknown as BenchmarkSummary;
}

describe("classifyTaste", () => {
  it.each([
    [{ approved: 2 }, { rejected: 1, approved: 1 }, "regression", []],
    [{ rejected: 2 }, { approved: 2 }, "better", []],
    [{ approved: 2 }, { approved: 2 }, "same", []],
    [{ approved: 1, rejected: 1 }, { approved: 1, rejected: 1 }, "same", []],
    [{ approved: 2, rejected: 1 }, { approved: 1, rejected: 2 }, "regression", []],
    [{ approved: 1, rejected: 2 }, { approved: 2, rejected: 1 }, "better", []],
    [{ approved: 1, rejected: 1 }, { approved: 2, rejected: 2 }, "same", []],
    [{ approved: 2 }, { rejected: 1, pending: 1 }, "unknown", ["pending"]],
    [{ rejected: 1, unverified: 1 }, { approved: 2 }, "unknown", ["unverified"]],
    [{ approved: 1 }, {}, "unknown", ["missing"]],
  ] as const)("%o then %o is %s", (before, after, change, because) => {
    expect(classifyTaste(counts(before), counts(after))).toEqual({
      change,
      unknownBecause: [...because],
    });
  });
});

describe("compareTaste", () => {
  const approved = summaryWith({ approved: 1 });
  const rejected = summaryWith({ rejected: 1 });

  it("compares runs judged the same way, case by case", () => {
    const result = compareTaste({ before: AI, after: AI }, approved, rejected, ["reply"]);
    expect(result?.withheld).toBeNull();
    expect(result?.cases).toMatchObject([{ caseId: "reply", change: "regression" }]);
  });

  it.each([
    ["human then AI", { mode: "human" } as TasteJudge, AI, /change of judge, never a regression/],
    ["different models", AI, { ...AI, model: "judge-b" }, /different models/],
    ["different prompts", AI, { ...AI, promptSha256: "c".repeat(64) }, /judge prompts/],
    [
      "different examples",
      AI,
      { ...AI, examples: { ...AI.examples, sha256: "d".repeat(64) } },
      /different examples/,
    ],
  ] as const)("withholds the comparison for %s", (_name, before, after, why) => {
    const result = compareTaste({ before, after }, approved, rejected, ["reply"]);
    expect(result?.withheld).toMatch(why);
    expect(result?.cases).toEqual([]);
  });

  it("is null when neither run has taste checks", () => {
    expect(compareTaste({ before: undefined, after: undefined }, approved, rejected, [])).toBe(
      null,
    );
  });

  it("warns about different judges in a comparison instead of claiming a regression", () => {
    const base = executionCase("reply");
    const tasted: SuiteCase = {
      ...base,
      assertions: [...base.assertions, { id: "voice", type: "taste" }],
    } as SuiteCase;
    const setup = (tasteJudge: TasteJudge) => ({ cases: [tasted], manifest: { tasteJudge } });
    const comparison = compareRuns(beforeRun(setup({ mode: "human" })), afterRun(setup(AI)));
    const caveat = comparison.caveats.find((c) => c.code === "DIFFERENT_TASTE_JUDGE");
    expect(caveat?.severity).toBe("warning");
    expect(caveat?.message).toMatch(/may come from the judge change alone: reply\./);
    expect(comparison.caveats.map((c) => c.code)).not.toContain("TASTE_REGRESSION");
    expect(comparison.taste).toMatchObject({
      before: { mode: "human" },
      after: { mode: "ai", model: "judge-a" },
      cases: [],
    });
  });

  it("keeps an untrusted judge model on one line in the console", () => {
    const tasted: SuiteCase = {
      ...executionCase("reply"),
      assertions: [{ id: "voice", type: "taste" }],
    } as SuiteCase;
    const judge: TasteJudge = { ...AI, model: "judge\nFORGED LINE\u001b[31m" };
    const setup = { cases: [tasted], manifest: { tasteJudge: judge } };
    const comparison = compareRuns(beforeRun(setup), afterRun(setup));
    const text = renderCompareConsole({ comparison, files: SKILL_MD_CHANGED });
    expect(text).not.toMatch(/^FORGED LINE/m);
    expect(text).not.toContain("\u001b");
    expect(text).toMatch(/judge\s+AI judge judge.*FORGED LINE/);
  });
});
