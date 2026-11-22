import { describe, expect, it } from "vitest";
import {
  type BenchmarkInput,
  mean,
  ratio,
  sampleStdDev,
  summarizeBenchmark,
  summarizeExecution,
  summarizeTriggers,
  type TrialResult,
  triggerMetrics,
} from "../../src/evals/analytics.ts";
import {
  type Arm,
  type BaselineArm,
  type Comparison,
  comparisonSchema,
  gradingSchema,
  manifestSchema,
  type RunRecord,
  runRecordSchema,
} from "../../src/schemas/run.ts";
import {
  BENCHMARK,
  execTrial,
  executionCase,
  HASH_A,
  HASH_B,
  makeBaseline,
  makeManifest,
  makeRun,
  makeSuite,
  planOf,
  SKILL,
  triggerCase,
  triggerTrial,
} from "../support/records.ts";

describe("the record builders", () => {
  it("produce what the real schemas accept, so tests cannot drift from the format", () => {
    expect(() => runRecordSchema.parse(makeRun())).not.toThrow();
    expect(() => runRecordSchema.parse(makeRun({ arm: "without_skill" }))).not.toThrow();
    expect(() => manifestSchema.parse(makeManifest())).not.toThrow();
    expect(() =>
      manifestSchema.parse(
        makeManifest({
          arms: ["with_skill", "previous_skill"],
          baseline: makeBaseline(),
        }),
      ),
    ).not.toThrow();
    for (const trial of [
      execTrial(),
      execTrial({ arm: "previous_skill" }),
      execTrial({ valid: false }),
      triggerTrial({ outcome: "TP" }),
      triggerTrial({ outcome: "TP", anyTime: true }),
      triggerTrial({ outcome: "FN", lateLoad: true }),
      triggerTrial({ outcome: "forced" }),
      triggerTrial({ outcome: "invalid" }),
    ]) {
      expect(() => runRecordSchema.parse(trial.run)).not.toThrow();
      expect(() => gradingSchema.parse(trial.grading)).not.toThrow();
    }
  });
});

describe("arithmetic helpers", () => {
  it("returns null instead of dividing by zero", () => {
    expect(ratio(1, 0)).toBeNull();
    expect(ratio(0, 0)).toBeNull();
    expect(ratio(0, 5)).toBe(0);
    expect(ratio(1, 4)).toBe(0.25);
  });

  it("averages, and has no mean of nothing", () => {
    expect(mean([])).toBeNull();
    expect(mean([1, 2, 3])).toBe(2);
  });

  it("uses the sample standard deviation, which needs two values", () => {
    expect(sampleStdDev([])).toBeNull();
    expect(sampleStdDev([5])).toBeNull();
    expect(sampleStdDev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(Math.sqrt(32 / 7), 10);
    expect(sampleStdDev([3, 3, 3])).toBe(0);
  });
});

describe("triggerMetrics", () => {
  it("computes precision, recall, specificity and F1 from the matrix", () => {
    const m = triggerMetrics({ TP: 8, FN: 2, FP: 1, TN: 9 });
    expect(m.precision).toBeCloseTo(8 / 9, 12);
    expect(m.recall).toBeCloseTo(0.8, 12);
    expect(m.specificity).toBeCloseTo(0.9, 12);
    expect(m.f1).toBeCloseTo(16 / 19, 12);
  });

  it("leaves everything undefined for an empty matrix", () => {
    expect(triggerMetrics({ TP: 0, FN: 0, FP: 0, TN: 0 })).toEqual({
      precision: null,
      recall: null,
      specificity: null,
      f1: null,
    });
  });

  it("has no recall or F1 without positive cases, but still has precision", () => {
    expect(triggerMetrics({ TP: 0, FN: 0, FP: 2, TN: 3 })).toEqual({
      precision: 0,
      recall: null,
      specificity: 0.6,
      f1: null,
    });
  });

  it("scores a skill that never fires as recall 0 and F1 0, with precision undefined", () => {
    expect(triggerMetrics({ TP: 0, FN: 4, FP: 0, TN: 3 })).toEqual({
      precision: null,
      recall: 0,
      specificity: 1,
      f1: 0,
    });
  });

  it("has no specificity without negative cases", () => {
    const m = triggerMetrics({ TP: 3, FN: 1, FP: 0, TN: 0 });
    expect(m.specificity).toBeNull();
    expect(m.precision).toBe(1);
    expect(m.recall).toBe(0.75);
    expect(m.f1).toBeCloseTo(6 / 7, 12);
  });
});

describe("summarizeTriggers", () => {
  const cases = new Map(
    [
      triggerCase("t-pos", true),
      triggerCase("t-neg", false),
      triggerCase("t-flaky", true),
      triggerCase("t-forced", true),
      triggerCase("t-idle", true),
    ].map((c) => [c.id, c] as const),
  );
  const ids = [...cases.keys()];
  const trials: TrialResult[] = [
    triggerTrial({ evalId: "t-pos", trial: 1, outcome: "TP" }),
    triggerTrial({ evalId: "t-pos", trial: 2, outcome: "TP" }),
    triggerTrial({ evalId: "t-pos", trial: 3, outcome: "TP" }),
    triggerTrial({ evalId: "t-neg", trial: 1, outcome: "TN" }),
    triggerTrial({ evalId: "t-neg", trial: 2, outcome: "FP" }),
    triggerTrial({ evalId: "t-neg", trial: 3, outcome: "TN" }),
    triggerTrial({ evalId: "t-flaky", trial: 1, outcome: "TP" }),
    triggerTrial({ evalId: "t-flaky", trial: 2, outcome: "FN" }),
    triggerTrial({ evalId: "t-flaky", trial: 3, outcome: "invalid", expected: true }),
    triggerTrial({ evalId: "t-forced", trial: 1, outcome: "forced" }),
    triggerTrial({ evalId: "t-forced", trial: 2, outcome: "forced" }),
  ];

  it("builds the matrix from valid, model-chosen trials and keeps the rest apart", () => {
    const summary = summarizeTriggers(trials, cases, ids);
    expect(summary).not.toBeNull();
    expect(summary?.confusion).toEqual({ TP: 4, FN: 1, FP: 1, TN: 2 });
    expect(summary?.graded).toBe(8);
    expect(summary?.forced).toBe(2);
    expect(summary?.invalid).toBe(1);
    expect(summary?.invalidByStatus).toEqual({ timed_out: 1 });
    expect(summary?.trials).toBe(11);
    expect(summary?.metrics.precision).toBeCloseTo(0.8, 12);
    expect(summary?.metrics.recall).toBeCloseTo(0.8, 12);
    expect(summary?.metrics.specificity).toBeCloseTo(2 / 3, 12);
    expect(summary?.metrics.f1).toBeCloseTo(0.8, 12);
  });

  it("reports each prompt's invocation rate and how consistent it was", () => {
    const byId = new Map(summarizeTriggers(trials, cases, ids)?.cases.map((c) => [c.caseId, c]));
    expect(byId.get("t-pos")).toMatchObject({
      graded: 3,
      invoked: 3,
      invocationRate: 1,
      consistency: "always",
      matchedExpectation: 3,
      expected: true,
    });
    expect(byId.get("t-neg")).toMatchObject({
      graded: 3,
      invoked: 1,
      notInvoked: 2,
      consistency: "mixed",
      matchedExpectation: 2,
      expected: false,
    });
    expect(byId.get("t-neg")?.invocationRate).toBeCloseTo(1 / 3, 12);
    expect(byId.get("t-flaky")).toMatchObject({
      graded: 2,
      invalid: 1,
      invocationRate: 0.5,
      consistency: "mixed",
    });
    expect(byId.get("t-forced")).toMatchObject({
      graded: 0,
      forced: 2,
      invocationRate: null,
      consistency: "no_data",
    });
    expect(byId.get("t-idle")).toMatchObject({ trials: 0, graded: 0, consistency: "no_data" });
  });

  it("labels a prompt that never fired as 'never'", () => {
    const summary = summarizeTriggers(
      [
        triggerTrial({ evalId: "t-pos", trial: 1, outcome: "FN" }),
        triggerTrial({ evalId: "t-pos", trial: 2, outcome: "FN" }),
      ],
      cases,
      ["t-pos"],
    );
    expect(summary?.cases[0]).toMatchObject({ consistency: "never", invocationRate: 0 });
  });

  it("follows the planned case order, not the order trials arrived in", () => {
    const summary = summarizeTriggers([...trials].reverse(), cases, ids);
    expect(summary?.cases.map((c) => c.caseId)).toEqual(ids);
  });

  it("is absent when the benchmark has no trigger cases", () => {
    const executionOnly = new Map([["c1", executionCase("c1")]]);
    expect(summarizeTriggers([], executionOnly, ["c1"])).toBeNull();
  });

  it("refuses results for a case that was not planned", () => {
    expect(() =>
      summarizeTriggers([triggerTrial({ evalId: "ghost", outcome: "TP" })], cases, ids),
    ).toThrow(/unplanned case "ghost"/);
  });

  it("refuses a trigger trial that carries execution grading", () => {
    const mixed: TrialResult = {
      run: makeRun({ evalId: "t-pos", caseKind: "trigger" }),
      grading: execTrial().grading,
    };
    expect(() => summarizeTriggers([mixed], cases, ids)).toThrow(/execution grading/);
  });

  describe("the rule the trials were graded by", () => {
    it("is first-tool, and counts the skill loaded after another tool call as a late load", () => {
      const summary = summarizeTriggers(
        [
          triggerTrial({ evalId: "t-pos", trial: 1, outcome: "TP" }),
          triggerTrial({ evalId: "t-pos", trial: 2, outcome: "FN", lateLoad: true }),
          triggerTrial({ evalId: "t-pos", trial: 3, outcome: "FN" }),
          triggerTrial({ evalId: "t-neg", trial: 1, outcome: "TN", lateLoad: true }),
        ],
        cases,
        ["t-pos", "t-neg"],
      );
      expect(summary?.rule).toBe("first-tool");
      expect(summary?.confusion).toEqual({ TP: 1, FN: 2, FP: 0, TN: 1 });
      expect(summary?.lateLoads).toBe(2);
      expect(summary?.cases.map((c) => [c.caseId, c.lateLoads])).toEqual([
        ["t-pos", 1],
        ["t-neg", 1],
      ]);
    });

    it("is any-time for gradings written before the rule, which have no late loads", () => {
      const summary = summarizeTriggers(
        [
          triggerTrial({ evalId: "t-pos", outcome: "TP", anyTime: true }),
          triggerTrial({ evalId: "t-neg", outcome: "TN", anyTime: true }),
        ],
        cases,
        ["t-pos", "t-neg"],
      );
      expect(summary?.rule).toBe("any-time");
      expect(summary?.lateLoads).toBe(0);
    });

    it("is mixed when the gradings disagree, counting forced and invalid trials too", () => {
      const summary = summarizeTriggers(
        [
          triggerTrial({ evalId: "t-pos", outcome: "TP" }),
          triggerTrial({ evalId: "t-forced", outcome: "forced", anyTime: true }),
        ],
        cases,
        ["t-pos", "t-forced"],
      );
      expect(summary?.rule).toBe("mixed");
    });

    it("does not invent a grading rule when no trial has been recorded yet", () => {
      expect(summarizeTriggers([], cases, ["t-pos"])?.rule).toBe("no-data");
    });
  });
});

describe("summarizeExecution", () => {
  const cases = new Map([executionCase("c1"), executionCase("c2")].map((c) => [c.id, c] as const));
  const ids = ["c1", "c2"];

  // Each row: with-skill result and without-skill result for one (case, trial) pair.
  const trials: TrialResult[] = [
    // c1 trial 1: skill wins
    execTrial({
      evalId: "c1",
      trial: 1,
      run: { wallTimeMs: 4000, skillFilesRead: ["references/guide.md"] },
    }),
    execTrial({ evalId: "c1", trial: 1, arm: "without_skill", passed: false }),
    // c1 trial 2: both fail; the skill arm got one check of two, and had two requests denied
    execTrial({
      evalId: "c1",
      trial: 2,
      passed: false,
      passedCount: 1,
      run: {
        skillFilesRead: ["references/guide.md", "scripts/x.py"],
        permissions: {
          total: 3,
          approved: 1,
          rejected: 2,
          rejections: [
            { kind: "shell", target: null, reason: "x" },
            { kind: "url", target: null, reason: "y" },
          ],
        },
      },
    }),
    execTrial({ evalId: "c1", trial: 2, arm: "without_skill", passed: false }),
    // c1 trial 3: the skill arm timed out, so the pair is unpaired
    execTrial({
      evalId: "c1",
      trial: 3,
      valid: false,
      status: "timed_out",
      verdict: "unknown",
      run: { wallTimeMs: 180_000, skillFilesRead: ["ignored.md"] },
    }),
    execTrial({ evalId: "c1", trial: 3, arm: "without_skill", passed: false }),
    // c2 trial 1: both pass; the model did not use the skill
    execTrial({ evalId: "c2", trial: 1, verdict: "not_invoked", run: { wallTimeMs: 6000 } }),
    execTrial({ evalId: "c2", trial: 1, arm: "without_skill" }),
    // c2 trial 2: skill injected and passes; the baseline was contaminated
    execTrial({ evalId: "c2", trial: 2, verdict: "forced", run: { tokenUsage: null } }),
    execTrial({
      evalId: "c2",
      trial: 2,
      arm: "without_skill",
      valid: false,
      verdict: "unknown",
      run: { invalidReasons: ["the baseline was contaminated: skill demo-skill was activated"] },
    }),
    // c2 trial 3: the baseline wins; the skill arm also deleted a fixture file
    execTrial({
      evalId: "c2",
      trial: 3,
      passed: false,
      run: { deletedFixtureFiles: ["inventory.csv"] },
    }),
    execTrial({ evalId: "c2", trial: 3, arm: "without_skill" }),
  ];
  const summary = summarizeExecution(trials, cases, ids, ["with_skill", "without_skill"]);
  const withSkill = summary?.arms.with_skill;
  const without = summary?.arms.without_skill;

  it("scores only valid trials and counts the others as invalid, by status", () => {
    expect(withSkill).toMatchObject({ trials: 6, scored: 5, invalid: 1, passed: 3 });
    expect(withSkill?.invalidByStatus).toEqual({ timed_out: 1 });
    expect(withSkill?.passRate).toBeCloseTo(0.6, 12);
    expect(without).toMatchObject({ trials: 6, scored: 5, invalid: 1, passed: 2 });
    expect(without?.invalidByStatus).toEqual({ completed: 1 });
    expect(without?.passRate).toBeCloseTo(0.4, 12);
  });

  it("reports mean score and its spread, so a partial pass is visible", () => {
    expect(withSkill?.meanScore).toBeCloseTo(0.7, 12);
    expect(withSkill?.scoreStdDev).toBeCloseTo(Math.sqrt(0.2), 12);
    expect(without?.meanScore).toBeCloseTo(0.4, 12);
  });

  it("measures wall time over scored trials only, not the timeout", () => {
    expect(withSkill?.wallTimeMs.mean).toBeCloseTo(8000, 6);
    expect(withSkill?.wallTimeMs.stdDev).toBeGreaterThan(0);
  });

  it("counts spend over every trial but token means only over scored trials that reported", () => {
    expect(withSkill?.premiumRequests.trialsReporting).toBe(5);
    expect(withSkill?.premiumRequests.total).toBeCloseTo(1.65, 10);
    expect(withSkill?.tokens.trialsReporting).toBe(4);
    expect(withSkill?.tokens.meanTotal).toBe(1200);
    expect(without?.premiumRequests.total).toBeCloseTo(1.98, 10);
  });

  it("reports a null where nothing was reported rather than zero", () => {
    const silent = summarizeExecution(
      [execTrial({ evalId: "c1", run: { tokenUsage: null } })],
      cases,
      ["c1"],
      ["with_skill"],
    );
    const arm = silent?.arms.with_skill;
    expect(arm?.premiumRequests).toEqual({ total: null, trialsReporting: 0 });
    expect(arm?.tokens.meanTotal).toBeNull();
  });

  it("separates the activation verdicts and what task success looked like under each", () => {
    expect(withSkill?.verdicts).toEqual({ invoked: 3, not_invoked: 1, forced: 1, unknown: 1 });
    expect(withSkill?.activationQuality).toEqual({
      invoked: { passed: 1, failed: 2 },
      forced: { passed: 1, failed: 0 },
      not_invoked: { passed: 1, failed: 0 },
    });
    expect(without?.verdicts.unknown).toBe(1);
  });

  it("lists the skill files the model read, counting only scored trials", () => {
    expect(withSkill?.skillFilesRead.trials).toBe(2);
    expect(withSkill?.skillFilesRead.files).toEqual([
      { path: "references/guide.md", trials: 2 },
      { path: "scripts/x.py", trials: 1 },
    ]);
  });

  it("surfaces side effects: denied permissions by kind, and deleted fixture files", () => {
    expect(withSkill?.sideEffects).toEqual({
      trialsWithPermissionDenials: 1,
      permissionDenials: 2,
      deniedByKind: { shell: 1, url: 1 },
      trialsDeletingFixtureFiles: 1,
      deletedFixtureFiles: 1,
    });
    expect(without?.sideEffects.trialsWithPermissionDenials).toBe(0);
  });

  it("counts catalog discoverability separately from invocation", () => {
    expect(withSkill?.catalog).toEqual({ ok: 6, notOk: 0 });
  });

  it("compares the arms with sample counts, deltas and paired outcomes", () => {
    const comparison = summary?.comparison;
    expect(comparison).not.toHaveProperty("referenceArm");
    expect(summary?.baselineArm).toBe("without_skill");
    expect(comparison?.referenceArm ?? "without_skill").toBe("without_skill");
    expect(comparison?.nWithSkill).toBe(5);
    expect(comparison?.nWithoutSkill).toBe(5);
    expect(comparison?.passRateDelta).toBeCloseTo(0.2, 12);
    expect(comparison?.meanScoreDelta).toBeCloseTo(0.3, 12);
    expect(comparison?.paired).toEqual({
      pairs: 4,
      withSkillOnlyPassed: 1,
      withoutSkillOnlyPassed: 1,
      bothPassed: 1,
      bothFailed: 1,
      unpaired: 2,
    });
  });

  it("compares with the previous version, only pairing scored repeats of the same case", () => {
    const previous = (evalId: string, trial: number, passed: boolean, valid = true) =>
      execTrial({ evalId, arm: "previous_skill", trial, passed, valid, run: { wallTimeMs: 4000 } });
    const results = [
      ...trials.filter((t) => t.run.arm === "with_skill"),
      previous("c1", 1, false),
      previous("c1", 2, false),
      previous("c1", 3, false),
      previous("c2", 1, true),
      // c2#2 has only a candidate, c2#3 is valid on both sides, c2#4 only has a reference.
      previous("c2", 3, true),
      previous("c2", 4, true),
      previous("c1", 4, true, false),
    ];
    const versions = summarizeExecution(results.reverse(), cases, ids, [
      "previous_skill",
      "with_skill",
    ]);
    expect(versions?.arms.previous_skill).toMatchObject({ scored: 6, passed: 3, invalid: 1 });
    expect(versions?.arms.without_skill).toBeNull();
    expect(versions?.comparison).toMatchObject({
      referenceArm: "previous_skill",
      nWithSkill: 5,
      nWithoutSkill: 6,
      wallTimeMeanDeltaMs: 4000,
      paired: {
        pairs: 4,
        withSkillOnlyPassed: 1,
        withoutSkillOnlyPassed: 1,
        bothPassed: 1,
        bothFailed: 1,
        unpaired: 4,
      },
    });
    expect(versions?.comparison?.passRateDelta).toBeCloseTo(0.1);
    expect(versions?.comparison?.meanScoreDelta).toBeCloseTo(0.2);
    expect(versions?.cases.map((c) => c.passRateDelta)).toEqual([0.5, 2 / 3 - 1]);
  });

  it("compares with an earlier version of the skill when that is the baseline", () => {
    const asOld = (trial: TrialResult): TrialResult =>
      trial.run.arm === "without_skill"
        ? { ...trial, run: { ...trial.run, arm: "previous_skill", skillName: "demo-skill" } }
        : trial;
    const versus = summarizeExecution(trials.map(asOld), cases, ids, [
      "with_skill",
      "previous_skill",
    ]);

    expect(versus?.baselineArm).toBe("previous_skill");
    expect(versus?.arms.without_skill).toBeNull();
    expect(versus?.arms.previous_skill).toMatchObject({ trials: 6, scored: 5, passed: 2 });
    expect(versus?.comparison).toMatchObject({ referenceArm: "previous_skill", nWithoutSkill: 5 });
    expect(versus?.comparison?.passRateDelta).toBeCloseTo(0.2, 12);
    expect(versus?.comparison?.paired).toEqual(summary?.comparison?.paired);
    const c1 = versus?.cases.find((c) => c.caseId === "c1");
    expect(c1?.arms.previous_skill).toMatchObject({ scored: 3, passed: 0 });
    expect(c1?.passRateDelta).toBe(0.5);
  });

  it("summarizes each case per arm, with the checks that failed most", () => {
    const c1 = summary?.cases.find((c) => c.caseId === "c1");
    expect(c1?.arms.with_skill).toMatchObject({ trials: 3, scored: 2, invalid: 1, passed: 1 });
    expect(c1?.arms.with_skill?.passRate).toBe(0.5);
    expect(c1?.arms.with_skill?.meanScore).toBeCloseTo(0.75, 12);
    expect(c1?.arms.with_skill?.failedChecks).toEqual([
      { id: "check-1", type: "file-exists", failures: 1, of: 2 },
    ]);
    expect(c1?.arms.without_skill?.failedChecks.map((f) => [f.id, f.failures, f.of])).toEqual([
      ["artifact:report.json", 3, 3],
      ["check-1", 3, 3],
    ]);
    expect(c1?.passRateDelta).toBe(0.5);

    const c2 = summary?.cases.find((c) => c.caseId === "c2");
    expect(c2?.arms.with_skill?.passRate).toBeCloseTo(2 / 3, 12);
    expect(c2?.arms.without_skill).toMatchObject({ scored: 2, invalid: 1, passRate: 1 });
    expect(c2?.passRateDelta).toBeCloseTo(2 / 3 - 1, 12);
  });

  it("makes no comparison when the baseline was not run", () => {
    const only = summarizeExecution(
      trials.filter((t) => t.run.arm === "with_skill"),
      cases,
      ids,
      ["with_skill"],
    );
    expect(only?.comparison).toBeNull();
    expect(only?.baselineArm).toBeNull();
    expect(only?.arms.without_skill).toBeNull();
    expect(only?.cases[0]?.arms.without_skill).toBeNull();
    expect(only?.cases[0]?.passRateDelta).toBeNull();
  });

  it("leaves rates undefined, not zero, when nothing could be scored", () => {
    const all = summarizeExecution(
      [execTrial({ evalId: "c1", valid: false, status: "failed", verdict: "unknown" })],
      cases,
      ["c1"],
      ["with_skill"],
    );
    expect(all?.arms.with_skill).toMatchObject({
      scored: 0,
      invalid: 1,
      passRate: null,
      meanScore: null,
      scoreStdDev: null,
    });
    expect(all?.arms.with_skill?.wallTimeMs).toEqual({ mean: null, stdDev: null });
  });

  it("is absent when the benchmark has no execution cases", () => {
    const triggerOnly = new Map([["t", triggerCase("t", true)]]);
    expect(summarizeExecution([], triggerOnly, ["t"], ["with_skill"])).toBeNull();
  });

  it("refuses results for an unplanned case or the wrong grading kind", () => {
    expect(() =>
      summarizeExecution([execTrial({ evalId: "ghost" })], cases, ids, ["with_skill"]),
    ).toThrow(/unplanned case "ghost"/);
    const mixed: TrialResult = {
      run: makeRun({ evalId: "c1" }),
      grading: triggerTrial({ outcome: "TP" }).grading,
    };
    expect(() => summarizeExecution([mixed], cases, ids, ["with_skill"])).toThrow(
      /trigger grading/,
    );
  });
});

describe("summarizeBenchmark", () => {
  const suite = makeSuite([executionCase("c1"), executionCase("c2")]);
  const plan = planOf(suite.cases, ["with_skill", "without_skill"], 2);
  const manifest = makeManifest({ plan, repeats: 3 });
  const full = (): TrialResult[] =>
    plan.map((p) =>
      execTrial({
        evalId: p.evalId,
        arm: p.arm,
        trial: p.trial,
        passed: p.arm === "with_skill",
        verdict: p.arm === "with_skill" ? "invoked" : "not_invoked",
      }),
    );
  const withRun = (trial: TrialResult, patch: Partial<TrialResult["run"]>): TrialResult => ({
    ...trial,
    run: { ...trial.run, ...patch },
  });
  const input = (overrides: Partial<BenchmarkInput> = {}): BenchmarkInput => ({
    manifest,
    suite,
    trials: full(),
    generatedAt: "2026-11-15T12:00:00.000Z",
    ...overrides,
  });

  it("describes a complete benchmark", () => {
    const summary = summarizeBenchmark(input());
    expect(summary).toMatchObject({
      benchmarkId: BENCHMARK,
      kind: "eval",
      status: "complete",
      progress: { planned: 8, recorded: 8, missing: 0 },
      model: "claude-haiku-4.5",
      generatedAt: "2026-11-15T12:00:00.000Z",
    });
    expect(summary.trigger).toBeNull();
    expect(summary.execution?.comparison?.passRateDelta).toBe(1);
    expect(summary.cost.trials).toBe(8);
    expect(summary.cost.premiumRequests).toBeCloseTo(8 * 0.33, 10);
    expect(summary.modelGrading).toBeNull();
    expect(summary.blindComparison).toBeNull();
    expect(summary.caveats).toEqual([]);
  });

  describe("with rubric criteria graded by a model", () => {
    const grader = (usable: boolean, premiumRequests: number | null) => ({
      model: "gpt-5-mini",
      record: "model-grading/sessions/01-c1",
      status: "completed" as const,
      usable,
      wallTimeMs: 1000,
      premiumRequests,
    });
    /** Adds a rubric verdict and the session that gave it; an unusable grader leaves the trial unscored. */
    const graded = (
      trial: TrialResult,
      verdict: boolean,
      usable = true,
      premiumRequests: number | null = 0.33,
    ): TrialResult => {
      if (trial.grading.kind !== "execution") throw new Error("not an execution trial");
      const session = grader(usable, premiumRequests);
      if (!usable) {
        return {
          run: { ...trial.run, validForScoring: false, invalidReasons: ["grader failed"] },
          grading: {
            ...trial.grading,
            graded: false,
            skippedReason: "grader failed",
            passed: null,
            passedCount: 0,
            assertions: [],
            modelGrader: session,
          },
        };
      }
      const assertions = [
        ...trial.grading.assertions,
        { id: "tone", type: "rubric", passed: verdict, message: "model said so" },
      ];
      return {
        ...trial,
        grading: {
          ...trial.grading,
          passed: assertions.every((a) => a.passed),
          passedCount: assertions.filter((a) => a.passed).length,
          totalCount: assertions.length,
          assertions,
          modelGrader: session,
        },
      };
    };
    const gradedManifest = makeManifest({
      plan,
      repeats: 3,
      modelGrading: { model: "gpt-5-mini" },
    });

    it("counts the grading sessions, their verdicts and their cost apart from the trials'", () => {
      const trials = full().map((trial, index) => {
        if (index === 0) return graded(trial, true, true, null);
        if (index === 7) return graded(trial, false, false);
        return graded(trial, trial.run.arm === "with_skill");
      });
      for (const trial of trials) expect(() => gradingSchema.parse(trial.grading)).not.toThrow();

      const summary = summarizeBenchmark(input({ manifest: gradedManifest, trials }));

      expect(summary.modelGrading).toEqual({
        model: "gpt-5-mini",
        sessions: 8,
        usable: 7,
        premiumRequests: expect.closeTo(7 * 0.33, 10),
        sessionsReporting: 7,
        verdicts: 7,
        passed: 4,
      });
      expect(summary.cost.premiumRequests).toBeCloseTo(8 * 0.33, 10);
      const caveat = summary.caveats.find((c) => c.code === "MODEL_GRADED");
      expect(caveat?.severity).toBe("info");
      expect(caveat?.message).toBe(
        "7 rubric verdicts were given by gpt-5-mini, not checked by a program, and count toward pass or fail. They are estimates: the grader was not told which arm did the work, but it can be wrong, and it may guess. 1 grading session gave no usable verdict, so that trial was not scored.",
      );
    });

    it("is planned but empty when no trial reached a grader", () => {
      const summary = summarizeBenchmark(input({ manifest: gradedManifest, trials: [] }));

      expect(summary.modelGrading).toEqual({
        model: "gpt-5-mini",
        sessions: 0,
        usable: 0,
        premiumRequests: null,
        sessionsReporting: 0,
        verdicts: 0,
        passed: 0,
      });
      expect(summary.caveats.map((c) => c.code)).not.toContain("MODEL_GRADED");
    });
  });

  describe("with the two arms' outputs compared blind", () => {
    const blindManifest = makeManifest({
      plan,
      repeats: 3,
      blindComparison: { model: "gpt-5-mini" },
    });
    /** A comparison record; with no winner, it is one that gave no usable answer. */
    const comparison = (
      evalId: string,
      trial: number,
      winner: Comparison["winner"],
      options: { first?: Arm; baseline?: BaselineArm; premiumRequests?: number | null } = {},
    ): Comparison => {
      const baseline = options.baseline ?? "without_skill";
      const first = options.first ?? "with_skill";
      const labels: Comparison["labels"] =
        first === "with_skill"
          ? { A: "with_skill", B: baseline }
          : { A: baseline, B: "with_skill" };
      return {
        schemaVersion: 1,
        evalId,
        trial,
        labels,
        winner,
        preferred: winner === null ? null : winner === "tie" ? "tie" : labels[winner],
        reasoning:
          winner === null ? null : winner === "tie" ? "Neither is better." : `${winner} is better.`,
        error:
          winner === null
            ? { code: "INVALID_ARTIFACT", message: "The comparator did not write comparison.json." }
            : null,
        comparator: {
          model: "gpt-5-mini",
          record: `model-grading/sessions/0${trial}-compare-${evalId}-trial-00${trial}`,
          status: "completed",
          usable: winner !== null,
          wallTimeMs: 1500,
          premiumRequests: options.premiumRequests === undefined ? 0.33 : options.premiumRequests,
        },
      };
    };

    it("counts which output the comparator preferred, apart from pass or fail", () => {
      // c2's second pair has no scored baseline trial, so it was not due a comparison.
      const trials = full().map((trial) =>
        trial.run.evalId === "c2" && trial.run.trial === 2 && trial.run.arm === "without_skill"
          ? withRun(trial, { validForScoring: false, invalidReasons: ["timed out"] })
          : trial,
      );
      const comparisons = [
        comparison("c1", 1, "A"),
        comparison("c1", 2, "tie", { first: "without_skill" }),
        comparison("c2", 1, null, { premiumRequests: null }),
      ];
      for (const record of comparisons) {
        expect(() => comparisonSchema.parse(record)).not.toThrow();
      }

      const summary = summarizeBenchmark(input({ manifest: blindManifest, trials, comparisons }));

      expect(summary.blindComparison).toEqual({
        model: "gpt-5-mini",
        baselineArm: "without_skill",
        eligible: 3,
        compared: 2,
        withSkillPreferred: 1,
        baselinePreferred: 0,
        ties: 1,
        failed: 1,
        notCompared: 0,
        sessions: 3,
        premiumRequests: expect.closeTo(2 * 0.33, 10),
        sessionsReporting: 2,
        cases: [
          {
            evalId: "c1",
            compared: 2,
            withSkillPreferred: 1,
            baselinePreferred: 0,
            ties: 1,
            failed: 0,
          },
          {
            evalId: "c2",
            compared: 0,
            withSkillPreferred: 0,
            baselinePreferred: 0,
            ties: 0,
            failed: 1,
          },
        ],
        rows: [
          {
            evalId: "c1",
            trial: 1,
            shownFirst: "with_skill",
            preferred: "with_skill",
            reasoning: "A is better.",
            error: null,
            record: "model-grading/sessions/01-compare-c1-trial-001",
          },
          {
            evalId: "c1",
            trial: 2,
            shownFirst: "without_skill",
            preferred: "tie",
            reasoning: "Neither is better.",
            error: null,
            record: "model-grading/sessions/02-compare-c1-trial-002",
          },
          {
            evalId: "c2",
            trial: 1,
            shownFirst: "with_skill",
            preferred: null,
            reasoning: null,
            error: "The comparator did not write comparison.json.",
            record: "model-grading/sessions/01-compare-c2-trial-001",
          },
        ],
      });
      // The comparator's sessions are not in the trials' cost, and the trials keep their scores.
      expect(summary.cost.premiumRequests).toBeCloseTo(8 * 0.33, 10);
      expect(summary.execution?.comparison?.passRateDelta).toBe(1);
      const caveat = summary.caveats.find((c) => c.code === "BLIND_COMPARED");
      expect(caveat?.severity).toBe("info");
      expect(caveat?.message).toBe(
        "2 pairs of outputs were compared blind by gpt-5-mini, which preferred the output with the skill in 1, the one without in 0, and called it a tie in 1. A blind comparison is an estimate and does not change pass or fail: the comparator saw the two outputs only as A and B, in a seeded order, but it can be wrong, and it may guess. 1 comparison gave no usable answer.",
      );
    });

    it("names the earlier version, and the scored pairs that were never compared", () => {
      const arms: Arm[] = ["with_skill", "previous_skill"];
      const oldPlan = planOf(suite.cases, arms, 2);
      const manifest = makeManifest({
        plan: oldPlan,
        repeats: 3,
        arms,
        blindComparison: { model: "gpt-5-mini" },
      });
      const trials = oldPlan.map((p) =>
        execTrial({ evalId: p.evalId, arm: p.arm, trial: p.trial, passed: true }),
      );

      const summary = summarizeBenchmark(
        input({
          manifest,
          trials,
          comparisons: [comparison("c1", 1, "B", { baseline: "previous_skill" })],
        }),
      );

      expect(summary.blindComparison).toMatchObject({
        baselineArm: "previous_skill",
        eligible: 4,
        compared: 1,
        withSkillPreferred: 0,
        baselinePreferred: 1,
        notCompared: 3,
      });
      expect(summary.caveats.find((c) => c.code === "BLIND_COMPARED")?.message).toBe(
        "1 pair of outputs was compared blind by gpt-5-mini, which preferred this version in 0, the earlier version in 1, and called it a tie in 0. A blind comparison is an estimate and does not change pass or fail: the comparator saw the two outputs only as A and B, in a seeded order, but it can be wrong, and it may guess. 3 pairs scored in both arms were not compared: the run stopped first, or their outputs could not be gathered.",
      );
    });

    it("is planned but empty, with no caveat, when no pair was scored in both arms", () => {
      const summary = summarizeBenchmark(input({ manifest: blindManifest, trials: [] }));

      expect(summary.blindComparison).toMatchObject({
        eligible: 0,
        compared: 0,
        sessions: 0,
        premiumRequests: null,
        cases: [],
        rows: [],
      });
      expect(summary.caveats.map((c) => c.code)).not.toContain("BLIND_COMPARED");
    });

    it("refuses comparisons the benchmark did not plan, or of a pair that was not scored", () => {
      expect(() => summarizeBenchmark(input({ comparisons: [comparison("c1", 1, "A")] }))).toThrow(
        /planned no blind comparison/,
      );
      const trials = full().map((trial) =>
        trial.run.evalId === "c1" && trial.run.trial === 1 && trial.run.arm === "with_skill"
          ? withRun(trial, { validForScoring: false, invalidReasons: ["timed out"] })
          : trial,
      );
      expect(() =>
        summarizeBenchmark(
          input({ manifest: blindManifest, trials, comparisons: [comparison("c1", 1, "A")] }),
        ),
      ).toThrow(/compares trial 1 of c1, which was not scored in both arms/);
      expect(() =>
        summarizeBenchmark(
          input({
            manifest: blindManifest,
            comparisons: [comparison("c1", 1, "A"), comparison("c1", 1, "B")],
          }),
        ),
      ).toThrow(/compares trial 1 of c1 more than once/);
    });
  });

  it("says plainly when it is incomplete, and counts only what exists", () => {
    const summary = summarizeBenchmark(input({ trials: full().slice(0, 5) }));
    expect(summary.status).toBe("incomplete");
    expect(summary.progress).toEqual({ planned: 8, recorded: 5, missing: 3 });
    expect(summary.caveats.map((c) => c.code)).toContain("INCOMPLETE");
    expect(summary.caveats.find((c) => c.code === "INCOMPLETE")?.message).toContain("5 of 8");
  });

  it("orders rows by case, then trial, then arm, however the trials arrive", () => {
    const summary = summarizeBenchmark(input({ trials: full().reverse() }));
    expect(summary.trials.map((r) => `${r.evalId}/${r.trial}/${r.arm}`)).toEqual([
      "c1/1/with_skill",
      "c1/1/without_skill",
      "c1/2/with_skill",
      "c1/2/without_skill",
      "c2/1/with_skill",
      "c2/1/without_skill",
      "c2/2/with_skill",
      "c2/2/without_skill",
    ]);
  });

  it("carries the exact skill.invoked evidence into each row", () => {
    const row = summarizeBenchmark(input()).trials[0];
    expect(row?.activationEvidence).toEqual([
      {
        name: "demo-skill",
        trigger: "agent-invoked",
        eventId: "evt-1",
        invokedAtTurn: 1,
        matchesExpected: true,
      },
    ]);
    expect(row).toMatchObject({ verdict: "invoked", passed: true, score: 1, failedChecks: [] });
  });

  it("records whether the runtime offered the catalog that was expected, per trial", () => {
    const [first, ...rest] = full();
    if (!first) throw new Error("the fixture has no trials");
    const broken = withRun(first, {
      catalog: { ...first.run.catalog, ok: false, problems: ["an extra skill was listed"] },
    });
    const rows = summarizeBenchmark(input({ trials: [broken, ...rest] })).trials;
    expect(rows.find((r) => r.runId === broken.run.runId)?.catalogOk).toBe(false);
    expect(rows.filter((r) => r.catalogOk)).toHaveLength(rows.length - 1);
  });

  it("raises a caveat for each reason a reader should be careful", () => {
    const trials = [
      ...full().slice(0, 6),
      execTrial({
        evalId: "c2",
        trial: 2,
        valid: false,
        status: "timed_out",
        verdict: "unknown",
        run: {
          permissions: {
            total: 2,
            approved: 1,
            rejected: 1,
            rejections: [{ kind: "shell", target: null, reason: "no" }],
          },
        },
      }),
      execTrial({
        evalId: "c2",
        trial: 2,
        arm: "without_skill",
        run: { deletedFixtureFiles: ["a.csv"] },
      }),
    ];
    const codes = summarizeBenchmark(
      input({ trials, manifest: makeManifest({ plan, repeats: 1 }) }),
    ).caveats.map((c) => c.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "INVALID_TRIALS",
        "LOW_REPEATS",
        "PERMISSION_DENIALS",
        "DELETED_FIXTURE_FILES",
        "UNPAIRED_TRIALS",
      ]),
    );
    expect(codes).not.toContain("INCOMPLETE");
  });

  it("names the invalid reasons and the denied permission kinds in the caveat text", () => {
    const trials = [
      execTrial({
        evalId: "c1",
        valid: false,
        status: "timed_out",
        verdict: "unknown",
        run: {
          permissions: {
            total: 1,
            approved: 0,
            rejected: 1,
            rejections: [{ kind: "shell", target: null, reason: "no" }],
          },
        },
      }),
    ];
    const caveats = summarizeBenchmark(
      input({
        trials,
        manifest: makeManifest({ plan: plan.slice(0, 1), arms: ["with_skill"], repeats: 3 }),
      }),
    ).caveats;
    expect(caveats.find((c) => c.code === "NO_VALID_TRIALS")).toBeDefined();
    expect(caveats.find((c) => c.code === "PERMISSION_DENIALS")?.message).toContain("shell ×1");
  });

  it("words the invalid-trials caveat to agree with how many trials were invalid", () => {
    const invalidate = (count: number): string | undefined => {
      const trials = full().map((trial, index) =>
        index < count
          ? execTrial({
              evalId: trial.run.evalId,
              arm: trial.run.arm,
              trial: trial.run.trial,
              valid: false,
              status: "timed_out",
              verdict: "unknown",
            })
          : trial,
      );
      return summarizeBenchmark(input({ trials })).caveats.find((c) => c.code === "INVALID_TRIALS")
        ?.message;
    };
    expect(invalidate(1)).toMatch(/^1 of 8 trials was invalid and is left out .* It says nothing/);
    expect(invalidate(2)).toMatch(
      /^2 of 8 trials were invalid and are left out .* They say nothing/,
    );
  });

  it("says in words how a run ended when its record gives no reason", () => {
    const [first, ...rest] = full();
    const trials = [
      withRun(
        execTrial({
          evalId: first?.run.evalId ?? "",
          arm: first?.run.arm ?? "with_skill",
          trial: first?.run.trial ?? 1,
          valid: false,
          status: "timed_out",
          verdict: "unknown",
        }),
        { invalidReasons: [] },
      ),
      ...rest,
    ];

    const caveat = summarizeBenchmark(input({ trials })).caveats.find(
      (c) => c.code === "INVALID_TRIALS",
    );

    expect(caveat?.message).toContain("(the run timed out \u00d71)");
  });

  it("flags forced activation as not being automatic triggering", () => {
    const trials = full();
    trials[0] = execTrial({ evalId: "c1", trial: 1, verdict: "forced" });
    const forced = summarizeBenchmark(input({ trials })).caveats.find(
      (c) => c.code === "FORCED_TRIALS",
    );
    expect(forced?.message).toContain("not automatic triggering");
  });

  describe("a run that injected the skill", () => {
    const injected = (trials: TrialResult[]): TrialResult[] =>
      trials.map((trial) =>
        trial.run.arm === "with_skill"
          ? withRun(trial, {
              activationMode: "forced",
              activation: { verdict: "forced", reason: "injected" },
            })
          : trial,
      );

    it("reads a manifest written before the mode was recorded as an automatic run", () => {
      expect("activationMode" in manifest).toBe(false);
      expect(summarizeBenchmark(input()).settings.activationMode).toBe("auto");
    });

    it("says what the run measures, as a note, instead of warning about injected trials", () => {
      const summary = summarizeBenchmark(
        input({ manifest: { ...manifest, activationMode: "forced" }, trials: injected(full()) }),
      );

      expect(summary.settings.activationMode).toBe("forced");
      expect(summary.caveats).toEqual([
        {
          code: "FORCED_ACTIVATION",
          severity: "info",
          message: `The skill was injected into every with-skill trial before the case prompt, as /${SKILL} would inject it. This run measures what the skill does once it is in use, not whether the model picks it; trigger test measures that.`,
        },
      ]);
    });

    it("names the earlier version's trials when they were injected too", () => {
      const twoVersions = makeSuite([executionCase("c1")]);
      const oldPlan = planOf(twoVersions.cases, ["with_skill", "previous_skill"], 1);
      const summary = summarizeBenchmark({
        manifest: makeManifest({
          plan: oldPlan,
          repeats: 3,
          arms: ["with_skill", "previous_skill"],
          activationMode: "forced",
          baseline: {
            name: SKILL,
            skillMdSha256: HASH_B,
            snapshotSha256: HASH_A,
            snapshotDir: "baseline.snapshot",
            storeSnapshotId: null,
          },
        }),
        suite: twoVersions,
        trials: [],
        generatedAt: "2026-11-15T12:00:00.000Z",
      });

      expect(summary.caveats.find((c) => c.code === "FORCED_ACTIVATION")?.message).toContain(
        "every with-skill and earlier-version trial",
      );
    });
  });

  describe("a runtime or a workspace that was left behind", () => {
    const cleanup = (patch: Partial<RunRecord["cleanup"]>): RunRecord["cleanup"] => ({
      disconnected: true,
      sessionDeleted: true,
      stopped: true,
      forced: false,
      errors: [],
      sandboxRemoved: true,
      ...patch,
    });
    /** The caveat for a benchmark in which the trials at these positions ended with this cleanup. */
    const caveatFor = (patches: Record<number, Partial<RunRecord["cleanup"]>>) => {
      const trials = full().map((trial, index) => {
        const patch = patches[index];
        return patch ? withRun(trial, { cleanup: cleanup(patch) }) : trial;
      });
      return summarizeBenchmark(input({ trials })).caveats.find((c) => c.code === "CLEANUP_FAILED");
    };

    it("names the trial and says a copilot process may still be running", () => {
      const caveat = caveatFor({ 0: { stopped: false, errors: ["stop: a", "forceStop: b"] } });

      expect(caveat?.severity).toBe("warning");
      expect(caveat?.message).toContain("c1 with_skill #1");
      expect(caveat?.message).toContain("a copilot process may still be running");
      expect(caveat?.message).not.toContain("workspace");
    });

    it("names the trial and says its temporary workspace is still on disk", () => {
      const caveat = caveatFor({ 1: { sandboxRemoved: false } });

      expect(caveat?.severity).toBe("warning");
      expect(caveat?.message).toContain("c1 without_skill #1");
      expect(caveat?.message).toContain("temporary workspace");
      expect(caveat?.message).not.toContain("copilot process");
    });

    it("counts the trials and names both problems when there are two", () => {
      const caveat = caveatFor({ 0: { stopped: false }, 1: { sandboxRemoved: false } });

      expect(caveat?.message).toMatch(/^2 trials left something behind/);
      expect(caveat?.message).toContain("c1 with_skill #1");
      expect(caveat?.message).toContain("c1 without_skill #1");
      expect(caveat?.message).toContain("copilot process");
      expect(caveat?.message).toContain("temporary workspace");
    });

    it("says nothing when no runtime was started, or when a force-stop did the job", () => {
      expect(caveatFor({ 0: { stopped: null } })).toBeUndefined();
      expect(
        caveatFor({ 0: { stopped: true, forced: true, errors: ["stop: late"] } }),
      ).toBeUndefined();
      expect(caveatFor({})).toBeUndefined();
    });

    it("gives only the advice that applies", () => {
      const runtimeOnly = caveatFor({ 0: { stopped: false } })?.message;
      const workspaceOnly = caveatFor({ 1: { sandboxRemoved: false } })?.message;
      const both = caveatFor({ 0: { stopped: false }, 1: { sandboxRemoved: false } })?.message;

      expect(runtimeOnly).toContain("Task Manager");
      expect(runtimeOnly).not.toContain("Delete");
      expect(workspaceOnly).toContain("Delete the leftover folders");
      expect(workspaceOnly).not.toContain("Task Manager");
      expect(both).toContain("Task Manager");
      expect(both).toContain("Delete the leftover folders");
    });

    it("says it does not change what the trial measured, in the singular and the plural", () => {
      expect(caveatFor({ 0: { stopped: false } })?.message).toContain(
        "It does not change what that trial measured.",
      );
      expect(caveatFor({ 0: { stopped: false }, 1: { stopped: false } })?.message).toContain(
        "It does not change what they measured.",
      );
    });

    it("names the first five trials and counts the rest", () => {
      const message = caveatFor({
        0: { stopped: false },
        1: { stopped: false },
        2: { stopped: false },
        3: { stopped: false },
        4: { stopped: false },
        5: { stopped: false },
      })?.message;

      expect(message).toMatch(/^6 trials left something behind: /);
      expect(message?.match(/ #\d+ \(/g)).toHaveLength(5);
      expect(message).toContain("; and 1 more.");
    });

    it("never calls the trial invalid: what it measured is unaffected", () => {
      const summary = summarizeBenchmark(
        input({
          trials: full().map((trial, index) =>
            index === 0 ? withRun(trial, { cleanup: cleanup({ stopped: false }) }) : trial,
          ),
        }),
      );

      expect(summary.caveats.map((c) => c.code)).not.toContain("INVALID_TRIALS");
      expect(summary.progress).toEqual({ planned: 8, recorded: 8, missing: 0 });
    });
  });

  it("summarizes a trigger benchmark and its caveats", () => {
    const triggerSuite = makeSuite([triggerCase("neg", false), triggerCase("pos", true)]);
    const triggerPlan = planOf(triggerSuite.cases, ["with_skill"], 2);
    const trials = [
      triggerTrial({ evalId: "neg", trial: 1, outcome: "TN" }),
      triggerTrial({ evalId: "neg", trial: 2, outcome: "TN" }),
      triggerTrial({ evalId: "pos", trial: 1, outcome: "invalid", expected: true }),
      triggerTrial({ evalId: "pos", trial: 2, outcome: "invalid", expected: true }),
    ];
    const summary = summarizeBenchmark({
      manifest: makeManifest({
        kind: "trigger",
        arms: ["with_skill"],
        plan: triggerPlan,
        repeats: 2,
      }),
      suite: triggerSuite,
      trials,
      generatedAt: "2026-11-15T12:00:00.000Z",
    });
    expect(summary.kind).toBe("trigger");
    expect(summary.execution).toBeNull();
    expect(summary.trigger?.confusion).toEqual({ TP: 0, FN: 0, FP: 0, TN: 2 });
    expect(summary.trigger?.metrics.recall).toBeNull();
    const codes = summary.caveats.map((c) => c.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "FEW_TRIGGER_CASES",
        "NO_POSITIVE_TRIGGER_TRIALS",
        "INVALID_TRIALS",
        "LOW_REPEATS",
      ]),
    );
    expect(codes).not.toContain("NO_NEGATIVE_TRIGGER_TRIALS");
    expect(codes).not.toContain("MIXED_TRIGGER_RULE");
  });

  describe("a trigger benchmark scored by the first-tool rule", () => {
    const triggerSuite = makeSuite([triggerCase("neg", false), triggerCase("pos", true)]);
    const summarize = (trials: TrialResult[]) =>
      summarizeBenchmark({
        manifest: makeManifest({
          kind: "trigger",
          arms: ["with_skill"],
          plan: planOf(triggerSuite.cases, ["with_skill"], 2),
          repeats: 2,
        }),
        suite: triggerSuite,
        trials,
        generatedAt: "2026-11-15T12:00:00.000Z",
      });

    it("gives each row the verdict it was scored by, and marks a late load", () => {
      const summary = summarize([
        triggerTrial({ evalId: "neg", trial: 1, outcome: "TN" }),
        triggerTrial({ evalId: "pos", trial: 1, outcome: "FN", lateLoad: true }),
      ]);
      const late = summary.trials.find((row) => row.evalId === "pos");
      expect(late).toMatchObject({
        verdict: "not_invoked",
        activationReason: "late",
        lateLoad: true,
        outcome: "FN",
      });
      expect(summary.trials.find((row) => row.evalId === "neg")?.lateLoad).toBe(false);
    });

    it("keeps the any-time verdict in rows written before the rule", () => {
      const summary = summarize([
        triggerTrial({ evalId: "pos", trial: 1, outcome: "TP", anyTime: true }),
      ]);
      expect(summary.trials[0]).toMatchObject({ verdict: "invoked", lateLoad: false });
    });

    it("keeps both observations for a late load without changing the grade the run recorded", () => {
      const late = triggerTrial({ evalId: "pos", outcome: "FN", lateLoad: true });
      if (late.grading.kind !== "trigger") throw new Error("expected trigger grading");
      const first = summarize([late]);
      const any = summarize([
        { ...late, grading: { ...late.grading, rule: "any-time", outcome: "TP", observed: true } },
      ]);
      for (const summary of [first, any]) {
        expect(summary.trigger?.observedActivation).toEqual({
          trials: 1,
          anyTime: 1,
          firstTool: 0,
        });
        expect(summary.trials[0]).toMatchObject({
          lateLoad: true,
          firstToolVerdict: "not_invoked",
          anyTimeVerdict: "invoked",
        });
      }
      expect(first.trigger?.confusion.FN).toBe(1);
      expect(first.trials[0]?.verdict).toBe("not_invoked");
      expect(any.trigger?.confusion.TP).toBe(1);
      expect(any.trials[0]?.verdict).toBe("invoked");
    });

    it("warns when the trials were graded by different rules", () => {
      const summary = summarize([
        triggerTrial({ evalId: "neg", trial: 1, outcome: "TN" }),
        triggerTrial({ evalId: "pos", trial: 1, outcome: "TP", anyTime: true }),
      ]);
      expect(summary.caveats.find((c) => c.code === "MIXED_TRIGGER_RULE")?.severity).toBe(
        "warning",
      );
    });
  });

  it("names the denied permission kinds in a trigger benchmark, which has no execution summary", () => {
    const triggerSuite = makeSuite([triggerCase("neg", false), triggerCase("pos", true)]);
    const triggerPlan = planOf(triggerSuite.cases, ["with_skill"], 2);
    const trials = [
      triggerTrial({
        evalId: "neg",
        trial: 1,
        outcome: "TN",
        run: {
          permissions: {
            total: 2,
            approved: 0,
            rejected: 2,
            rejections: [
              { kind: "read", target: "/home", reason: "no" },
              { kind: "read", target: "/", reason: "no" },
            ],
          },
        },
      }),
      triggerTrial({ evalId: "neg", trial: 2, outcome: "TN" }),
      triggerTrial({
        evalId: "pos",
        trial: 1,
        outcome: "TP",
        run: {
          permissions: {
            total: 2,
            approved: 1,
            rejected: 1,
            rejections: [{ kind: "read", target: "/", reason: "no" }],
          },
        },
      }),
      triggerTrial({
        evalId: "pos",
        trial: 2,
        outcome: "TP",
        run: {
          permissions: {
            total: 1,
            approved: 0,
            rejected: 1,
            rejections: [{ kind: "shell", target: null, reason: "no" }],
          },
        },
      }),
    ];
    const summary = summarizeBenchmark({
      manifest: makeManifest({
        kind: "trigger",
        arms: ["with_skill"],
        plan: triggerPlan,
        repeats: 2,
      }),
      suite: triggerSuite,
      trials,
      generatedAt: "2026-11-15T12:00:00.000Z",
    });
    expect(summary.execution).toBeNull();
    expect(summary.caveats.find((c) => c.code === "PERMISSION_DENIALS")?.message).toContain(
      "3 trials had permission requests denied (read \u00d73, shell \u00d71).",
    );
  });

  describe("refuses artifacts that contradict each other", () => {
    it("a trial from another benchmark", () => {
      const trials = full().map((t, i) =>
        i === 0 ? withRun(t, { benchmarkId: "someone-else" }) : t,
      );
      expect(() => summarizeBenchmark(input({ trials }))).toThrow(
        /belongs to benchmark "someone-else"/,
      );
    });

    it("a trial that is not in the plan", () => {
      const trials = [...full(), execTrial({ evalId: "c1", trial: 9 })];
      expect(() => summarizeBenchmark(input({ trials }))).toThrow(
        /not part of the benchmark's plan/,
      );
    });

    it("the same trial twice", () => {
      const trials = full();
      trials.push(...trials.slice(0, 1));
      expect(() => summarizeBenchmark(input({ trials }))).toThrow(/more than once/);
    });

    it("a trial whose case kind disagrees with the suite", () => {
      const trials = full().map((t, i) => (i === 0 ? withRun(t, { caseKind: "trigger" }) : t));
      expect(() => summarizeBenchmark(input({ trials }))).toThrow(/does not match the suite/);
    });

    it("a plan that names a case the suite does not have", () => {
      const bad = makeManifest({
        plan: [...plan, { evalId: "ghost", caseKind: "execution", arm: "with_skill", trial: 1 }],
      });
      expect(() => summarizeBenchmark(input({ manifest: bad }))).toThrow(
        /"ghost", which is not in the suite/,
      );
    });

    it("a plan that disagrees with the suite on a case's kind", () => {
      const bad = makeManifest({
        plan: plan.map((p) => (p.evalId === "c1" ? { ...p, caseKind: "trigger" as const } : p)),
      });
      expect(() => summarizeBenchmark(input({ manifest: bad }))).toThrow(/is a trigger case/);
    });
  });

  it("is deterministic, leaves its input alone, and produces only finite numbers", () => {
    const trials = full().reverse();
    const before = JSON.stringify(trials);
    const a = summarizeBenchmark(input({ trials }));
    const b = summarizeBenchmark(input({ trials }));
    expect(a).toEqual(b);
    expect(JSON.stringify(trials)).toBe(before);

    const bad: string[] = [];
    const walk = (value: unknown, where: string): void => {
      if (typeof value === "number") {
        if (!Number.isFinite(value)) bad.push(where);
      } else if (Array.isArray(value)) {
        for (const [index, item] of value.entries()) walk(item, `${where}[${index}]`);
      } else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value)) walk(item, `${where}.${key}`);
      }
    };
    walk(a, "summary");
    expect(bad).toEqual([]);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
  });
});
