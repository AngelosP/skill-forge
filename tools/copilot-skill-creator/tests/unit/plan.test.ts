import { describe, expect, it } from "vitest";
import {
  armOrder,
  buildPlan,
  DEFAULT_MAX_RUNS,
  MAX_REPEATS,
  type PlanSettings,
  selectCases,
} from "../../src/evals/plan.ts";
import type { Arm } from "../../src/schemas/run.ts";
import type { ExecutionCase, TriggerCase } from "../../src/schemas/suite.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { executionCase, triggerCase } from "../support/records.ts";

function tagged<T extends TriggerCase | ExecutionCase>(testCase: T, ...tags: string[]): T {
  return { ...testCase, tags };
}

const suite = {
  triggerCases: [
    tagged(triggerCase("t-yes", true), "core"),
    tagged(triggerCase("t-near", false), "near-miss", "Core"),
    triggerCase("t-other", false),
  ],
  executionCases: [
    tagged(executionCase("e-one"), "smoke"),
    executionCase("e-two"),
    tagged(executionCase("e-three"), "smoke", "slow"),
  ],
};

const BOTH: Arm[] = ["with_skill", "without_skill"];

function settings(overrides: Partial<PlanSettings> = {}): PlanSettings {
  return {
    kind: "eval",
    repeats: 3,
    arms: BOTH,
    seed: 7,
    selection: { caseIds: [], tags: [] },
    maxRuns: DEFAULT_MAX_RUNS,
    ...overrides,
  };
}

function usageMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SkillforgeError);
    expect((error as SkillforgeError).code).toBe("USAGE");
    return (error as SkillforgeError).message;
  }
  throw new Error("expected a usage error");
}

describe("selectCases", () => {
  it("takes every case of the benchmark's kind, in suite order", () => {
    const ids = (kind: "trigger" | "eval") =>
      selectCases(suite, kind, { caseIds: [], tags: [] }).map((c) => c.id);
    expect(ids("trigger")).toEqual(["t-yes", "t-near", "t-other"]);
    expect(ids("eval")).toEqual(["e-one", "e-two", "e-three"]);
  });

  it("keeps suite order whatever order --case was given in, and ignores repeats of an id", () => {
    const chosen = selectCases(suite, "eval", {
      caseIds: ["e-three", "e-one", "e-three"],
      tags: [],
    });
    expect(chosen.map((c) => c.id)).toEqual(["e-one", "e-three"]);
  });

  it("matches a case carrying any of the tags, ignoring letter case", () => {
    const chosen = selectCases(suite, "trigger", { caseIds: [], tags: ["CORE", "nothing"] });
    expect(chosen.map((c) => c.id)).toEqual(["t-yes", "t-near"]);
  });

  it("combines --case and --tags as an intersection", () => {
    const chosen = selectCases(suite, "eval", { caseIds: ["e-one", "e-two"], tags: ["smoke"] });
    expect(chosen.map((c) => c.id)).toEqual(["e-one"]);
  });

  it("names the cases that exist when an id is unknown", () => {
    const message = usageMessage(() =>
      selectCases(suite, "eval", { caseIds: ["e-typo"], tags: [] }),
    );
    expect(message).toContain('"e-typo" is not in the suite');
    expect(message).toContain("e-one, e-two, e-three");
  });

  it("explains which command a case of the other kind belongs to", () => {
    const message = usageMessage(() =>
      selectCases(suite, "eval", { caseIds: ["t-yes"], tags: [] }),
    );
    expect(message).toContain('"t-yes" is a trigger case');
    expect(message).toContain('Use "trigger test"');
    const reverse = usageMessage(() =>
      selectCases(suite, "trigger", { caseIds: ["e-one"], tags: [] }),
    );
    expect(reverse).toContain('Use "eval run"');
  });

  it("refuses a tag no case carries, and lists the tags that are in use", () => {
    const message = usageMessage(() =>
      selectCases(suite, "eval", { caseIds: [], tags: ["missing"] }),
    );
    expect(message).toContain("missing");
    expect(message).toContain("slow, smoke");
  });

  it("refuses a selection that leaves no case", () => {
    const message = usageMessage(() =>
      selectCases(suite, "eval", { caseIds: ["e-two"], tags: ["smoke"] }),
    );
    expect(message).toContain("None of the selected cases");
  });

  it("refuses a suite with nothing of the requested kind", () => {
    const onlyTriggers = { triggerCases: suite.triggerCases, executionCases: [] };
    const message = usageMessage(() =>
      selectCases(onlyTriggers, "eval", { caseIds: [], tags: [] }),
    );
    expect(message).toContain("no execution cases");
  });
});

describe("armOrder", () => {
  it("alternates which arm goes first across repeats", () => {
    const firsts = [1, 2, 3, 4, 5, 6].map((trial) => armOrder(BOTH, 7, "e-one", trial)[0]);
    for (let index = 1; index < firsts.length; index += 1) {
      expect(firsts[index]).not.toBe(firsts[index - 1]);
    }
  });

  it("always contains each arm exactly once", () => {
    for (let trial = 1; trial <= 5; trial += 1) {
      expect([...armOrder(BOTH, 3, "e-two", trial)].sort()).toEqual([...BOTH].sort());
    }
  });

  it("is a pure function of the seed, the case and the repeat", () => {
    expect(armOrder(BOTH, 42, "case-a", 2)).toEqual(armOrder(BOTH, 42, "case-a", 2));
  });

  it("starts with either arm depending on the seed and case, so neither is favoured", () => {
    const starts = new Set<Arm | undefined>();
    for (let seed = 0; seed < 40; seed += 1) starts.add(armOrder(BOTH, seed, "same-case", 1)[0]);
    expect(starts).toEqual(new Set(["with_skill", "without_skill"]));
    const byCase = new Set<Arm | undefined>();
    for (let index = 0; index < 40; index += 1)
      byCase.add(armOrder(BOTH, 7, `case-${index}`, 1)[0]);
    expect(byCase.size).toBe(2);
  });

  it("returns a lone arm unchanged", () => {
    expect(armOrder(["with_skill"], 1, "x", 4)).toEqual(["with_skill"]);
  });
});

describe("buildPlan", () => {
  it("plans every case in every arm for every repeat", () => {
    const plan = buildPlan(suite, settings());
    expect(plan.cases).toHaveLength(3);
    expect(plan.trials).toHaveLength(3 * 3 * 2);
    for (const arm of BOTH) {
      expect(plan.trials.filter((t) => t.arm === arm)).toHaveLength(9);
    }
    expect(new Set(plan.trials.map((t) => t.caseKind))).toEqual(new Set(["execution"]));
  });

  it("runs a full pass over the suite before the next repeat, with each pair back to back", () => {
    const plan = buildPlan(suite, settings({ repeats: 2 }));
    expect(plan.trials.map((t) => `${t.trial}:${t.evalId}`)).toEqual([
      "1:e-one",
      "1:e-one",
      "1:e-two",
      "1:e-two",
      "1:e-three",
      "1:e-three",
      "2:e-one",
      "2:e-one",
      "2:e-two",
      "2:e-two",
      "2:e-three",
      "2:e-three",
    ]);
  });

  it("gives the same plan for the same seed, and a different arm order for another", () => {
    const first = buildPlan(suite, settings({ seed: 5 }));
    expect(buildPlan(suite, settings({ seed: 5 })).trials).toEqual(first.trials);
    const orders = new Set<string>();
    for (let seed = 0; seed < 20; seed += 1) {
      orders.add(
        buildPlan(suite, settings({ seed, repeats: 1 }))
          .trials.map((t) => (t.arm === "with_skill" ? "S" : "B"))
          .join(""),
      );
    }
    expect(orders.size).toBeGreaterThan(1);
  });

  it("keeps a case's arm order when other cases are selected or dropped", () => {
    const full = buildPlan(suite, settings()).trials.filter((t) => t.evalId === "e-two");
    const alone = buildPlan(suite, settings({ selection: { caseIds: ["e-two"], tags: [] } }));
    expect(alone.trials).toEqual(full);
  });

  it("pairs the candidate with the previous version", () => {
    const arms = ["with_skill", "previous_skill"] as const;
    const plan = buildPlan(suite, settings({ arms, repeats: 1 }));
    expect(plan.trials).toHaveLength(6);
    for (const { id } of plan.cases) {
      expect(new Set(plan.trials.filter((t) => t.evalId === id).map((t) => t.arm))).toEqual(
        new Set(arms),
      );
    }
  });

  it("refuses an evaluation with both reference arms", () => {
    const arms = ["with_skill", "without_skill", "previous_skill"] as const;
    expect(usageMessage(() => buildPlan(suite, settings({ arms })))).toContain("but not both");
  });

  it("plans a single-arm trigger test", () => {
    const plan = buildPlan(suite, settings({ kind: "trigger", arms: ["with_skill"], repeats: 2 }));
    expect(plan.trials).toHaveLength(6);
    expect(new Set(plan.trials.map((t) => t.arm))).toEqual(new Set(["with_skill"]));
    expect(new Set(plan.trials.map((t) => t.caseKind))).toEqual(new Set(["trigger"]));
  });

  it("refuses a no-skill baseline for a trigger test", () => {
    const message = usageMessage(() => buildPlan(suite, settings({ kind: "trigger" })));
    expect(message).toContain("no skill to trigger");
  });

  it("pairs and alternates the versions for each selected trigger case, counting both arms", () => {
    const arms = ["with_skill", "previous_skill"] as const;
    const paired = settings({
      kind: "trigger",
      arms,
      repeats: 2,
      selection: { caseIds: ["t-near", "t-other"], tags: ["core"] },
      maxRuns: 4,
    });
    const { trials } = buildPlan(suite, paired);
    expect(trials.map((t) => [t.evalId, t.caseKind, t.trial])).toEqual([
      ["t-near", "trigger", 1],
      ["t-near", "trigger", 1],
      ["t-near", "trigger", 2],
      ["t-near", "trigger", 2],
    ]);
    const first = trials.slice(0, 2).map((t) => t.arm);
    expect(new Set(first)).toEqual(new Set(arms));
    expect(trials.slice(2).map((t) => t.arm)).toEqual(first.toReversed());
    expect(usageMessage(() => buildPlan(suite, { ...paired, maxRuns: 3 }))).toContain(
      "4 model sessions (1 case \u00d7 2 repeats \u00d7 2 arms)",
    );
  });

  it("plans the skill against an earlier version of it, pair by pair", () => {
    const plan = buildPlan(suite, settings({ arms: ["with_skill", "previous_skill"] }));
    expect(plan.trials).toHaveLength(18);
    for (const arm of ["with_skill", "previous_skill"]) {
      expect(plan.trials.filter((t) => t.arm === arm)).toHaveLength(9);
    }
    const firsts = [1, 2, 3].map(
      (trial) => plan.trials.find((t) => t.evalId === "e-one" && t.trial === trial)?.arm,
    );
    expect(new Set(firsts).size, "neither version always runs first").toBe(2);
  });

  it("refuses arms that leave out the candidate, repeat one, or compare with two baselines", () => {
    expect(usageMessage(() => buildPlan(suite, settings({ arms: ["without_skill"] })))).toContain(
      "with_skill arm",
    );
    expect(
      usageMessage(() => buildPlan(suite, settings({ arms: ["with_skill", "with_skill"] }))),
    ).toContain("twice");
    expect(
      usageMessage(() =>
        buildPlan(suite, settings({ arms: ["with_skill", "without_skill", "previous_skill"] })),
      ),
    ).toContain("but not both");
  });

  it("runs a plan exactly as large as --max-runs, and refuses one larger, naming the fix", () => {
    expect(buildPlan(suite, settings({ maxRuns: 18 })).trials).toHaveLength(18);
    const message = usageMessage(() => buildPlan(suite, settings({ maxRuns: 17 })));
    expect(message).toContain("18 model sessions");
    expect(message).toContain("3 cases \u00d7 3 repeats \u00d7 2 arms");
    expect(message).toContain("--max-runs 17");
    expect(message).toContain("--max-runs 18 to confirm");
  });

  it("counts a single case, repeat or arm in the singular", () => {
    const message = usageMessage(() =>
      buildPlan(
        suite,
        settings({
          arms: ["with_skill"],
          repeats: 2,
          maxRuns: 1,
          selection: { caseIds: ["e-one"], tags: [] },
        }),
      ),
    );
    expect(message).toContain("2 model sessions (1 case \u00d7 2 repeats \u00d7 1 arm)");
    const single = usageMessage(() =>
      buildPlan(
        suite,
        settings({
          arms: BOTH,
          repeats: 1,
          maxRuns: 1,
          selection: { caseIds: ["e-one"], tags: [] },
        }),
      ),
    );
    expect(single).toContain("2 model sessions (1 case \u00d7 1 repeat \u00d7 2 arms)");
  });

  it("counts a grading session for every trial of a case with rubric criteria, within --max-runs", () => {
    const judged: ExecutionCase = {
      ...executionCase("e-two"),
      assertions: [{ id: "clear", type: "rubric", criterion: "The answer is clear." }],
    };
    const mixed = { ...suite, executionCases: [executionCase("e-one"), judged] };

    const plan = buildPlan(mixed, settings({ repeats: 2, maxRuns: 12 }));

    expect(plan.trials).toHaveLength(8);
    expect(plan.graderSessions).toBe(4);
    expect(plan.sessions).toBe(12);
    const message = usageMessage(() => buildPlan(mixed, settings({ repeats: 2, maxRuns: 11 })));
    expect(message).toContain(
      "12 model sessions (8 trials: 2 cases \u00d7 2 repeats \u00d7 2 arms, and up to 4 grading sessions)",
    );
    expect(message).toContain("--max-runs 12 to confirm");
  });

  it("plans no grading session when no selected case has rubric criteria", () => {
    const plan = buildPlan(suite, settings());

    expect(plan.graderSessions).toBe(0);
    expect(plan.comparisonSessions).toBe(0);
    expect(plan.sessions).toBe(plan.trials.length);
  });

  it("counts a blind comparison session for every (case, trial) pair, within --max-runs", () => {
    const judged: ExecutionCase = {
      ...executionCase("e-two"),
      assertions: [{ id: "clear", type: "rubric", criterion: "The answer is clear." }],
    };
    const mixed = { ...suite, executionCases: [executionCase("e-one"), judged] };

    const plan = buildPlan(mixed, settings({ repeats: 2, maxRuns: 16, blindCompare: true }));

    expect(plan.trials).toHaveLength(8);
    expect(plan.graderSessions).toBe(4);
    expect(plan.comparisonSessions).toBe(4);
    expect(plan.sessions).toBe(16);
    const message = usageMessage(() =>
      buildPlan(mixed, settings({ repeats: 2, maxRuns: 15, blindCompare: true })),
    );
    expect(message).toContain(
      "16 model sessions (8 trials: 2 cases \u00d7 2 repeats \u00d7 2 arms, up to 4 grading sessions, and up to 4 comparison sessions)",
    );
    const compareOnly = usageMessage(() =>
      buildPlan(suite, settings({ repeats: 1, maxRuns: 8, blindCompare: true })),
    );
    expect(compareOnly).toContain(
      "9 model sessions (6 trials: 3 cases \u00d7 1 repeat \u00d7 2 arms, and up to 3 comparison sessions)",
    );
  });

  it("plans no comparison without a baseline arm to compare with", () => {
    const plan = buildPlan(suite, settings({ arms: ["with_skill"], blindCompare: true }));

    expect(plan.comparisonSessions).toBe(0);
    expect(plan.sessions).toBe(plan.trials.length);
  });

  it.each([
    [{ repeats: 0 }, "--repeats"],
    [{ repeats: 1.5 }, "--repeats"],
    [{ repeats: MAX_REPEATS + 1 }, "--repeats"],
    [{ seed: -1 }, "--seed"],
    [{ seed: 1.5 }, "--seed"],
    [{ maxRuns: 0 }, "--max-runs"],
  ] as const)("rejects %j", (overrides, flag) => {
    expect(usageMessage(() => buildPlan(suite, settings(overrides)))).toContain(flag);
  });

  it("accepts the largest allowed repeat count", () => {
    const plan = buildPlan(suite, settings({ repeats: MAX_REPEATS, maxRuns: 10_000 }));
    expect(plan.trials).toHaveLength(MAX_REPEATS * 6);
  });
});
