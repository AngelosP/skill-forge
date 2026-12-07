import { describe, expect, it } from "vitest";
import type { BenchmarkComparison } from "../../src/evals/compare.ts";
import type { Arm, TriggerOutcome } from "../../src/schemas/run.ts";
import type { SuiteCase } from "../../src/schemas/suite.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import {
  AFTER_SKILL,
  AT,
  afterRun,
  BEFORE_ID,
  beforeRun,
  compareRuns as compare,
  type RunSetup,
  runOf,
} from "../support/comparisons.ts";
import {
  execTrial,
  executionCase,
  HASH_A,
  HASH_C,
  makeManifest,
  SKILL,
  triggerCase,
  triggerTrial,
} from "../support/records.ts";

const codes = (comparison: BenchmarkComparison) => comparison.caveats.map((c) => c.code);
const caveat = (comparison: BenchmarkComparison, code: string) => {
  const found = comparison.caveats.find((c) => c.code === code);
  if (!found) throw new Error(`no ${code} caveat in ${codes(comparison).join(", ")}`);
  return found;
};

const TWO = [executionCase("c1"), executionCase("c2")];

describe("compareBenchmarks: evaluations", () => {
  it("matches cases by id and measures the shared ones with the skill", () => {
    const comparison = compare(
      beforeRun({ cases: TWO, passes: (id) => id === "c1" }),
      afterRun({ cases: TWO }),
    );

    expect(comparison.schemaVersion).toBe(1);
    expect(comparison.kind).toBe("eval");
    expect(comparison.generatedAt).toBe(AT);
    expect(comparison.caveats).toEqual([]);
    const execution = comparison.execution;
    expect(execution).not.toBeNull();
    expect(comparison.trigger).toBeNull();
    expect(
      execution?.cases.map((c) => [c.caseId, c.change, c.before, c.after, c.taskChange]),
    ).toEqual([
      ["c1", "same", { scored: 3, passed: 3 }, { scored: 3, passed: 3 }, null],
      ["c2", "better", { scored: 3, passed: 0 }, { scored: 3, passed: 3 }, null],
    ]);
    expect(execution?.cases[0]?.prompt).toBe("prompt for c1");
    expect(execution?.cases[0]?.shouldInvoke).toBeNull();
    expect(execution?.shared).toEqual({
      cases: 2,
      scoredInBoth: 2,
      before: { scored: 6, passed: 3 },
      after: { scored: 6, passed: 6 },
      direction: "higher",
      better: ["c2"],
      worse: [],
      same: ["c1"],
      unscored: [],
      broken: [],
      fixed: ["c2"],
    });
  });

  it("puts each arm's figures and the lift over the baseline side by side", () => {
    const comparison = compare(
      beforeRun({ cases: TWO, passes: (id) => id === "c1" }),
      afterRun({ cases: TWO }),
    );

    const arms = comparison.execution?.arms ?? [];
    expect(arms.map((arm) => arm.arm)).toEqual(["with_skill", "without_skill"]);
    expect(arms[0]?.scored).toEqual({ before: 6, after: 6 });
    expect(arms[0]?.passed).toEqual({ before: 3, after: 6 });
    expect(arms[0]?.passRate).toEqual({ before: 0.5, after: 1, delta: 0.5 });
    expect(arms[0]?.meanScore).toEqual({ before: 0.5, after: 1, delta: 0.5 });
    expect(arms[0]?.wallTimeMs).toEqual({ before: 10_000, after: 10_000, delta: 0 });
    expect(arms[0]?.meanTotalTokens).toEqual({ before: 1200, after: 1200, delta: 0 });
    expect(arms[0]?.premiumRequests.before).toBeCloseTo(1.98);
    expect(arms[1]?.passRate).toEqual({ before: 0, after: 0, delta: 0 });
    expect(comparison.execution?.baselineArm).toEqual({
      before: "without_skill",
      after: "without_skill",
    });
    expect(comparison.execution?.lift).toEqual({ before: 0.5, after: 1, delta: 0.5 });
    expect(comparison.cost.trials.before).toBeCloseTo(3.96);
    expect(comparison.cost.trials.delta).toBeCloseTo(0);
    expect(comparison.cost.modelGrading).toEqual({ before: null, after: null, delta: null });
    // Without taste checks, no taste fields appear at all.
    expect(comparison).not.toHaveProperty("taste");
    expect(comparison.cost).not.toHaveProperty("tasteJudge");
    expect(comparison.cost).not.toHaveProperty("total");
  });

  it("adds the AI taste judge's cost apart from the trials when one run used it", () => {
    const tasted: SuiteCase = {
      ...executionCase("c1"),
      assertions: [{ id: "voice", type: "taste" }],
    } as SuiteCase;
    const judge = {
      mode: "ai",
      model: "judge-a",
      promptSha256: "a".repeat(64),
      examples: { snapshotFile: "examples.snapshot.json", sha256: "b".repeat(64) },
    } as const;
    const judged = (evalId: string, arm: Arm, trial: number) => {
      const made = execTrial({ evalId, arm, trial, passed: true });
      if (made.grading.kind !== "execution") return made;
      return {
        ...made,
        grading: {
          ...made.grading,
          taste: {
            mode: "ai" as const,
            state: "current" as const,
            label: "liked" as const,
            session: {
              model: "judge-a",
              record: `taste-grading/sessions/${evalId}-${arm}-${trial}`,
              status: "completed" as const,
              usable: true,
              wallTimeMs: 1,
              premiumRequests: 0.5,
            },
            reasons: ["Meets the bar."],
          },
        },
      };
    };
    const comparison = compare(
      beforeRun({ cases: [tasted], manifest: { tasteJudge: { mode: "human" } } }),
      afterRun({ cases: [tasted], trial: judged, manifest: { tasteJudge: judge } }),
    );

    expect(comparison.cost.tasteJudge).toEqual({ before: null, after: 3, delta: null });
    const trials = comparison.cost.trials;
    expect(comparison.cost.total?.before).toBeCloseTo(trials.before ?? 0);
    expect(comparison.cost.total?.after).toBeCloseTo((trials.after ?? 0) + 3);
    expect(comparison.cost.total?.delta).toBeCloseTo(3);
  });

  it("keeps the six questions apart, answered for each run", () => {
    const comparison = compare(
      beforeRun({ cases: TWO, passes: (id) => id === "c1" }),
      afterRun({ cases: TWO }),
    );

    expect(comparison.axes.map((axis) => axis.question)).toEqual([
      "Was the skill offered to the model?",
      "Was the skill actually invoked?",
      "Did it use the skill's own files?",
      "Did it complete the task?",
      "Did it do better than no skill?",
      "Did it cause side effects?",
    ]);
    expect(comparison.axes[3]).toEqual({
      question: "Did it complete the task?",
      before: "With the skill, 3 of 6 scored trials passed every check (50%).",
      after: "With the skill, 6 of 6 scored trials passed every check (100%).",
    });
  });

  it("names a case the skill used to pass every time and now fails every time", () => {
    const comparison = compare(
      beforeRun({ cases: TWO, passes: (id) => id === "c1" }),
      afterRun({ cases: TWO, passes: (id) => id === "c2" }),
    );

    const shared = comparison.execution?.shared;
    expect(shared?.direction).toBe("equal");
    expect(shared?.better).toEqual(["c2"]);
    expect(shared?.worse).toEqual(["c1"]);
    expect(shared?.broken).toEqual(["c1"]);
    expect(shared?.fixed).toEqual(["c2"]);
  });

  it("calls a partial change better or worse without calling it fixed or broken", () => {
    const comparison = compare(
      beforeRun({ cases: TWO, passes: (id, trial) => (id === "c1" ? true : trial === 1) }),
      afterRun({ cases: TWO, passes: (id, trial) => (id === "c1" ? trial !== 3 : trial < 3) }),
    );

    const shared = comparison.execution?.shared;
    expect(shared?.worse).toEqual(["c1"]);
    expect(shared?.better).toEqual(["c2"]);
    expect(shared?.broken).toEqual([]);
    expect(shared?.fixed).toEqual([]);
    expect(shared?.before).toEqual({ scored: 6, passed: 4 });
    expect(shared?.after).toEqual({ scored: 6, passed: 4 });
    expect(shared?.direction).toBe("equal");
  });

  it("compares shares exactly, so 2 of 3 and 4 of 6 are equal", () => {
    const one = [executionCase("c1")];
    const comparison = compare(
      beforeRun({ cases: one, passes: (_, trial) => trial !== 3 }),
      afterRun({ cases: one, repeats: 6, passes: (_, trial) => trial % 3 !== 0 }),
    );

    expect(comparison.execution?.cases[0]?.change).toBe("same");
    expect(comparison.execution?.shared.direction).toBe("equal");
    expect(caveat(comparison, "DIFFERENT_REPEATS")).toEqual({
      code: "DIFFERENT_REPEATS",
      severity: "info",
      message:
        "The runs repeated each case a different number of times (3 before, 6 after), so their counts are compared as shares.",
    });
  });

  it("does not compare a case whose prompt or checks changed", () => {
    const changed = { ...executionCase("c2"), prompt: "A different task." };
    const comparison = compare(
      beforeRun({ cases: TWO, passes: (id) => id === "c1" }),
      afterRun({ cases: [executionCase("c1"), changed] }),
    );

    const c2 = comparison.execution?.cases[1];
    expect(c2?.change).toBe("task-changed");
    expect(c2?.taskChange).toBe(
      "its definition changed (prompt, expected answer, fixture path, expected files or checks)",
    );
    expect(c2?.prompt).toBe("A different task.");
    expect(comparison.execution?.shared.cases).toBe(1);
    expect(comparison.execution?.shared.before).toEqual({ scored: 3, passed: 3 });
    expect(codes(comparison)).toEqual(["DIFFERENT_SUITE", "TASKS_CHANGED"]);
    expect(caveat(comparison, "TASKS_CHANGED").message).toBe(
      "1 case is in both runs but is a different task in each, so it is not compared: c2.",
    );
  });

  it("still compares a case whose description or tags alone changed", () => {
    const relabelled = { ...executionCase("c2"), description: "Now with notes.", tags: ["new"] };
    const comparison = compare(
      beforeRun({ cases: TWO, passes: (id) => id === "c1" }),
      afterRun({ cases: [executionCase("c1"), relabelled] }),
    );

    expect(comparison.execution?.cases[1]?.change).toBe("better");
    expect(codes(comparison)).toEqual(["DIFFERENT_SUITE"]);
    expect(caveat(comparison, "DIFFERENT_SUITE").severity).toBe("warning");
  });

  it("does not compare a case whose fixture files changed", () => {
    const fixture = (hash: string) => (evalId: string, arm: Arm, trial: number) =>
      execTrial({ evalId, arm, trial, passed: arm === "with_skill", run: { fixtureSha256: hash } });
    const comparison = compare(
      beforeRun({ cases: [executionCase("c1")], trial: fixture(HASH_A) }),
      afterRun({ cases: [executionCase("c1")], trial: fixture(HASH_C) }),
    );

    expect(comparison.execution?.cases[0]?.change).toBe("task-changed");
    expect(comparison.execution?.cases[0]?.taskChange).toBe("its fixture files changed");
    expect(codes(comparison)).toEqual(["TASKS_CHANGED", "NO_SHARED_CASES"]);
  });

  it("lists cases that only one run has, after the shared ones in suite order", () => {
    const comparison = compare(
      beforeRun({ cases: TWO }),
      afterRun({ cases: [executionCase("c1"), executionCase("c3")] }),
    );

    expect(comparison.execution?.cases.map((c) => [c.caseId, c.change, c.before, c.after])).toEqual(
      [
        ["c1", "same", { scored: 3, passed: 3 }, { scored: 3, passed: 3 }],
        ["c2", "removed", { scored: 3, passed: 3 }, null],
        ["c3", "added", null, { scored: 3, passed: 3 }],
      ],
    );
    expect(comparison.execution?.shared.cases).toBe(1);
    expect(caveat(comparison, "CASES_ADDED_OR_REMOVED")).toEqual({
      code: "CASES_ADDED_OR_REMOVED",
      severity: "info",
      message:
        "Only the before run has c2, and only the after run has c3. They are listed but not compared.",
    });
  });

  it("leaves a shared case that one run could not score out of the totals", () => {
    const comparison = compare(
      beforeRun({ cases: TWO }),
      afterRun({
        cases: TWO,
        trial: (evalId, arm, trial) =>
          execTrial({
            evalId,
            arm,
            trial,
            passed: arm === "with_skill",
            valid: !(evalId === "c1" && arm === "with_skill"),
          }),
      }),
    );

    expect(comparison.execution?.cases[0]?.change).toBe("unscored");
    expect(comparison.execution?.cases[0]?.after).toEqual({ scored: 0, passed: 0 });
    const shared = comparison.execution?.shared;
    expect(shared?.cases).toBe(2);
    expect(shared?.scoredInBoth).toBe(1);
    expect(shared?.unscored).toEqual(["c1"]);
    expect(shared?.before).toEqual({ scored: 3, passed: 3 });
    expect(caveat(comparison, "UNSCORED_CASES").message).toBe(
      "1 shared case has no scored with-skill trial in one of the runs, so the totals leave it out: c1.",
    );
    expect(comparison.after.caveats).toEqual([
      expect.stringMatching(/^3 of 12 trials were invalid and are left out of every rate/),
    ]);
  });

  it("warns when the runs share no case to compare", () => {
    const comparison = compare(
      beforeRun({ cases: [executionCase("c1")] }),
      afterRun({ cases: [executionCase("c2")] }),
    );

    expect(comparison.execution?.shared).toMatchObject({
      cases: 0,
      scoredInBoth: 0,
      direction: null,
    });
    expect(caveat(comparison, "NO_SHARED_CASES").severity).toBe("warning");
  });

  it("does not subtract lifts measured against different baselines", () => {
    const comparison = compare(
      beforeRun({ cases: TWO }),
      afterRun({
        cases: TWO,
        arms: ["with_skill", "previous_skill"],
        manifest: {
          baseline: {
            name: SKILL,
            skillMdSha256: HASH_A,
            snapshotSha256: HASH_A,
            snapshotDir: "baseline.snapshot",
            storeSnapshotId: null,
          },
        },
      }),
    );

    expect(comparison.execution?.baselineArm).toEqual({
      before: "without_skill",
      after: "previous_skill",
    });
    expect(comparison.execution?.lift).toEqual({ before: 1, after: 1, delta: null });
    expect(comparison.execution?.arms.map((arm) => arm.arm)).toEqual([
      "with_skill",
      "without_skill",
      "previous_skill",
    ]);
    expect(comparison.execution?.arms[2]?.passRate).toEqual({
      before: null,
      after: 0,
      delta: null,
    });
    expect(caveat(comparison, "DIFFERENT_BASELINE").message).toBe(
      "The before run compared the skill with no skill and the after run compared it with an earlier version, so their lifts are not compared.",
    );
  });

  it("flags every difference in how the runs were set up", () => {
    const comparison = compare(
      beforeRun({ cases: TWO }),
      afterRun({
        cases: TWO,
        repeats: 1,
        manifest: {
          model: "gpt-5",
          activationMode: "forced",
          runtime: { sdkVersion: "1.0.35", runtimeVersion: "1.0.120", protocolVersion: 3 },
        },
      }),
    );

    expect(codes(comparison)).toEqual([
      "DIFFERENT_MODEL",
      "DIFFERENT_ACTIVATION",
      "DIFFERENT_REPEATS",
      "DIFFERENT_RUNTIME",
      "LOW_REPEATS",
    ]);
    expect(caveat(comparison, "DIFFERENT_MODEL").message).toBe(
      "The runs used different models (claude-haiku-4.5 before, gpt-5 after), so a difference may come from the model rather than the skill.",
    );
    expect(caveat(comparison, "DIFFERENT_ACTIVATION").message).toBe(
      "The before run let the model choose the skill and the after run injected it, so their activation is not comparable.",
    );
    expect(caveat(comparison, "DIFFERENT_RUNTIME")).toEqual({
      code: "DIFFERENT_RUNTIME",
      severity: "info",
      message:
        "The runs used different Copilot versions (SDK 1.0.34, runtime 1.0.112 before; SDK 1.0.35, runtime 1.0.120 after).",
    });
    expect(caveat(comparison, "LOW_REPEATS").message).toBe(
      "The after run repeated each case once, fewer than the 3 a comparison needs; treat any difference as a smoke check.",
    );
  });

  it("warns about runs that did not finish, or tested the same folder or the same files", () => {
    const unfinished = compare(
      beforeRun({ cases: TWO }),
      afterRun({
        cases: TWO,
        trial: (evalId, arm, trial) => (trial === 3 ? null : execTrial({ evalId, arm, trial })),
      }),
    );
    expect(caveat(unfinished, "INCOMPLETE").message).toBe(
      "The after run is incomplete (8 of 12 planned trials recorded), so it may be missing results.",
    );

    const sameFiles = compare(
      beforeRun({ cases: TWO }),
      afterRun({ cases: TWO, manifest: { skill: makeManifest().skill } }),
    );
    expect(caveat(sameFiles, "SAME_SKILL")).toEqual({
      code: "SAME_SKILL",
      severity: "info",
      message:
        "Both runs tested the same skill files, so any difference between them is run-to-run variation, not a change to the skill.",
    });

    const sameRun = compare(beforeRun({ cases: TWO }), runOf(BEFORE_ID, { cases: TWO }));
    expect(codes(sameRun)).toContain("SAME_BENCHMARK");
  });

  it("warns when the runs tested differently named skills or are out of order", () => {
    const comparison = compare(
      beforeRun({ cases: TWO }),
      afterRun({
        cases: TWO,
        manifest: {
          createdAt: "2026-11-14T09:00:00.000Z",
          skill: { ...AFTER_SKILL, name: "other-skill" },
        },
      }),
    );

    expect(codes(comparison)).toEqual(["DIFFERENT_SKILL", "AFTER_STARTED_FIRST"]);
    expect(caveat(comparison, "DIFFERENT_SKILL").message).toBe(
      "The runs tested different skills (demo-skill before, other-skill after).",
    );
    expect(caveat(comparison, "AFTER_STARTED_FIRST").message).toBe(
      "The after run started before the before run; check that the folders are in the order you meant.",
    );
  });

  it("describes both runs, with what reading each one turned up", () => {
    const comparison = compare(
      beforeRun({ cases: TWO, warnings: ["The skill snapshot no longer matches its hash."] }),
      afterRun({ cases: TWO, interrupted: ["cases/c1/with_skill/trial-004"], description: null }),
    );

    expect(comparison.before).toMatchObject({
      runDir: `C:/runs/${BEFORE_ID}`,
      benchmarkId: BEFORE_ID,
      startedAt: "2026-11-15T09:59:00.000Z",
      status: "complete",
      progress: { planned: 12, recorded: 12, missing: 0 },
      skill: { name: SKILL, description: "Use when the user asks for a demo report." },
      model: "claude-haiku-4.5",
      activationMode: "auto",
      repeats: 3,
      arms: ["with_skill", "without_skill"],
      tool: { name: "skillforge", version: "0.1.0" },
    });
    expect(comparison.before.caveats).toEqual(["The skill snapshot no longer matches its hash."]);
    expect(comparison.after.skill.description).toBeNull();
    expect(comparison.after.skill.snapshotSha256).toBe("d".repeat(64));
    expect(comparison.after.caveats).toEqual([
      "The trial in cases/c1/with_skill/trial-004 started but never finished, so it is not counted.",
    ]);
  });
});

describe("compareBenchmarks: the skill itself", () => {
  it("reports the description and the files that changed", () => {
    const comparison = compare(
      beforeRun({ cases: TWO, description: "Old words." }),
      afterRun({ cases: TWO, description: "New words." }),
    );

    expect(comparison.skill).toEqual({
      sameFiles: false,
      name: { before: SKILL, after: SKILL },
      description: { before: "Old words.", after: "New words.", changed: true },
      files: {
        counts: { added: 1, removed: 0, modified: 1, unchanged: 2 },
        changes: [
          { path: "SKILL.md", status: "modified", toolSide: false },
          { path: "evals/evals.json", status: "added", toolSide: true },
        ],
      },
      filesProblem: null,
    });
  });

  it("says why the files could not be compared", () => {
    const comparison = compare(beforeRun({ cases: TWO }), afterRun({ cases: TWO }), {
      problem: "the before run's snapshot is missing",
    });

    expect(comparison.skill.files).toBeNull();
    expect(comparison.skill.filesProblem).toBe("the before run's snapshot is missing");
    expect(comparison.skill.description.changed).toBe(false);
  });
});

describe("compareBenchmarks: trigger tests", () => {
  const triggerCases = [triggerCase("pos", true), triggerCase("neg", false)];
  const triggerRun =
    (outcomes: Record<string, TriggerOutcome[]>) => (evalId: string, _arm: Arm, trial: number) => {
      const outcome = outcomes[evalId]?.[trial - 1];
      if (outcome === undefined) throw new Error(`no outcome for ${evalId} ${trial}`);
      return triggerTrial({ evalId, trial, outcome, expected: evalId === "pos" });
    };
  const triggerSetup = (outcomes: Record<string, TriggerOutcome[]>): RunSetup => ({
    cases: triggerCases,
    arms: ["with_skill"],
    manifest: { kind: "trigger" },
    trial: triggerRun(outcomes),
  });

  it("compares the confusion matrices and each case's matches", () => {
    const comparison = compare(
      beforeRun(triggerSetup({ pos: ["FN", "FN", "FN"], neg: ["TN", "TN", "TN"] })),
      afterRun(triggerSetup({ pos: ["TP", "TP", "TP"], neg: ["FP", "TN", "TN"] })),
    );

    expect(comparison.kind).toBe("trigger");
    expect(comparison.execution).toBeNull();
    const trigger = comparison.trigger;
    expect(trigger?.confusion).toEqual({
      before: { TP: 0, FN: 3, FP: 0, TN: 3 },
      after: { TP: 3, FN: 0, FP: 1, TN: 2 },
    });
    expect(trigger?.recall).toEqual({ before: 0, after: 1, delta: 1 });
    expect(trigger?.precision).toEqual({ before: null, after: 0.75, delta: null });
    expect(trigger?.specificity.after).toBeCloseTo(2 / 3);
    expect(trigger?.specificity.delta).toBeCloseTo(-1 / 3);
    expect(trigger?.f1.before).toBe(0);
    expect(
      trigger?.cases.map((c) => [c.caseId, c.shouldInvoke, c.change, c.before, c.after]),
    ).toEqual([
      ["pos", true, "better", { scored: 3, passed: 0 }, { scored: 3, passed: 3 }],
      ["neg", false, "worse", { scored: 3, passed: 3 }, { scored: 3, passed: 2 }],
    ]);
    expect(trigger?.shared).toMatchObject({
      before: { scored: 6, passed: 3 },
      after: { scored: 6, passed: 5 },
      direction: "higher",
      fixed: ["pos"],
      broken: [],
    });
    expect(trigger?.falsePositives).toEqual({
      before: { graded: 3, invoked: 0 },
      after: { graded: 3, invoked: 1 },
      direction: "higher",
    });
    expect(comparison.axes[3]?.after).toMatch(/^Not measured/);
  });

  it("refuses to compare a trigger test with an evaluation", () => {
    const run = () =>
      compare(
        beforeRun({ cases: TWO }),
        afterRun(triggerSetup({ pos: ["TP", "TP", "TP"], neg: ["TN", "TN", "TN"] })),
      );

    expect(run).toThrow(SkillforgeError);
    expect(run).toThrow(
      "The before run is an A/B evaluation and the after run is a trigger test; compare two runs of the same kind.",
    );
  });

  it("warns when the runs scored triggering by different rules", () => {
    const outcomes: Record<string, TriggerOutcome[]> = {
      pos: ["TP", "TP", "TP"],
      neg: ["TN", "TN", "TN"],
    };
    const earlier: RunSetup = {
      ...triggerSetup(outcomes),
      trial: (evalId, _arm, trial) =>
        triggerTrial({
          evalId,
          trial,
          outcome: outcomes[evalId]?.[trial - 1] ?? "TP",
          expected: evalId === "pos",
          anyTime: true,
        }),
    };

    const comparison = compare(beforeRun(earlier), afterRun(triggerSetup(outcomes)));
    expect(caveat(comparison, "DIFFERENT_TRIGGER_RULE")).toEqual({
      code: "DIFFERENT_TRIGGER_RULE",
      severity: "warning",
      message:
        "The trigger grading rules are not comparable (the skill loaded at any point before, the model's first tool call after). Rate deltas are withheld; case counts and directions describe recorded grades, not a change in skill quality. Rerun both with the same --trigger-rule.",
    });
    expect(comparison.trigger?.recall).toEqual({ before: 1, after: 1, delta: null });
    expect(
      codes(compare(beforeRun(triggerSetup(outcomes)), afterRun(triggerSetup(outcomes)))),
    ).not.toContain("DIFFERENT_TRIGGER_RULE");
  });
});
