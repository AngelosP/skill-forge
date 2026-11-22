import { describe, expect, it } from "vitest";
import {
  type BenchmarkSummary,
  summarizeBenchmark,
  type TrialResult,
} from "../../src/evals/analytics.ts";
import { buildAxes } from "../../src/reporting/axes.ts";
import { type Arm, type Manifest, manifestSchema, type RunRecord } from "../../src/schemas/run.ts";
import {
  execTrial,
  executionCase,
  makeManifest,
  makeSuite,
  planOf,
  triggerCase,
  triggerTrial,
} from "../support/records.ts";
import { evalInput, previousVersionInput, summarizeAgain } from "../support/render-input.ts";

const QUESTIONS = [
  "Was the skill offered to the model?",
  "Was the skill actually invoked?",
  "Did it use the skill's own files?",
  "Did it complete the task?",
  "Did it do better than no skill?",
  "Did it cause side effects?",
];

interface EvalSetup {
  arms?: readonly Arm[];
  repeats?: number;
  /** Builds each trial from its place in the plan; the default passes with the skill and fails without. */
  trial?: (arm: Arm, trial: number) => TrialResult;
  manifest?: Partial<Manifest>;
  recorded?: (all: TrialResult[]) => TrialResult[];
}

function evalSummary(setup: EvalSetup = {}): BenchmarkSummary {
  const arms = setup.arms ?? (["with_skill", "without_skill"] as const);
  const repeats = setup.repeats ?? 2;
  const suite = makeSuite([executionCase("c1")]);
  const plan = planOf(suite.cases, arms, repeats);
  const all = plan.map((p) => (setup.trial ?? defaultTrial)(p.arm, p.trial));
  return summarizeBenchmark({
    manifest: makeManifest({ plan, arms: [...arms], repeats, ...setup.manifest }),
    suite,
    trials: setup.recorded ? setup.recorded(all) : all,
    generatedAt: "2026-11-15T12:00:00.000Z",
  });
}

function defaultTrial(arm: Arm, trial: number): TrialResult {
  return execTrial({ evalId: "c1", arm, trial, passed: arm === "with_skill" });
}

function withRun(trial: TrialResult, patch: Partial<RunRecord>): TrialResult {
  return { ...trial, run: { ...trial.run, ...patch } };
}

function triggerSummary(): BenchmarkSummary {
  const suite = makeSuite([triggerCase("pos", true), triggerCase("neg", false)]);
  const plan = planOf(suite.cases, ["with_skill"], 1);
  return summarizeBenchmark({
    manifest: makeManifest({ kind: "trigger", plan, arms: ["with_skill"], repeats: 1 }),
    suite,
    trials: [
      triggerTrial({ evalId: "pos", outcome: "TP" }),
      triggerTrial({ evalId: "neg", outcome: "TN" }),
    ],
    generatedAt: "2026-11-15T12:00:00.000Z",
  });
}

function axis(summary: BenchmarkSummary, index: number) {
  const found = buildAxes(summary)[index];
  if (!found) throw new Error(`no axis ${index}`);
  return found;
}

describe("buildAxes", () => {
  it("always answers the six questions, in order, for every kind of benchmark", () => {
    const summaries = [
      evalSummary(),
      evalSummary({ arms: ["with_skill"] }),
      evalSummary({ recorded: () => [] }),
      triggerSummary(),
    ];
    for (const summary of summaries) {
      expect(buildAxes(summary).map((a) => a.question)).toEqual(QUESTIONS);
    }
  });

  it("answers the first three questions about the new version, not both arms", () => {
    const { summary } = previousVersionInput();
    expect(axis(summary, 0).answer).toBe(
      "In all 5 new-version trials the runtime listed exactly the expected skill.",
    );
    expect(axis(summary, 1).answer).toBe(
      "Across 5 valid new-version trials: invoked in 5, not invoked in 0.",
    );
    expect(axis(summary, 2).answer).toBe(
      "5 of 5 trials that used the new version also read a file from its folder.",
    );
  });

  it("asks whether the new version beat the previous one, with rates and paired outcomes", () => {
    const { summary } = previousVersionInput();
    const expected = [...QUESTIONS];
    expected[4] = "Did the new version beat the previous version?";
    expect(buildAxes(summary).map((a) => a.question)).toEqual(expected);
    expect(axis(summary, 4).answer).toBe(
      "Pass rate 60% for the new version and 40% for the previous version (+20 pp), from 5 and 5 scored trials. " +
        "Of 5 paired (case, trial) comparisons: only the new version passed 2, only the previous version passed 1, both passed 1, neither passed 1.",
    );
    expect(axis(summary, 3).answer).toContain("With the new version, 3 of 5 scored trials");
  });

  it("gives every answer some evidence for where to check it", () => {
    for (const summary of [evalSummary(), triggerSummary(), evalSummary({ recorded: () => [] })]) {
      for (const a of buildAxes(summary)) {
        expect(a.answer.length, a.question).toBeGreaterThan(0);
        expect(a.evidence.length, a.question).toBeGreaterThan(0);
      }
    }
  });

  it("never merges the answers into one score", () => {
    const text = JSON.stringify(buildAxes(evalSummary()));
    expect(text).not.toMatch(/overall|quality score|grade:/i);
  });
});

describe("a paired evaluation", () => {
  const summary = evalSummary();

  it("says the skill was offered when the runtime listed exactly the expected skill", () => {
    expect(axis(summary, 0).answer).toBe(
      "In all 2 with-skill trials the runtime listed exactly the expected skill.",
    );
  });

  it("counts invocations over the valid with-skill trials only", () => {
    expect(axis(summary, 1).answer).toBe(
      "Across 2 valid with-skill trials: invoked in 2, not invoked in 0.",
    );
  });

  it("reports completion from the with-skill arm", () => {
    expect(axis(summary, 3).answer).toBe(
      "With the skill, 2 of 2 scored trials passed every check (100%).",
    );
  });

  it("compares the arms and names the paired outcome counts, claiming no significance", () => {
    const outperformed = axis(summary, 4);
    expect(outperformed.answer).toContain("Pass rate 100% with the skill and 0% without (+100 pp)");
    expect(outperformed.answer).toContain("from 2 and 2 scored trials");
    expect(outperformed.answer).toContain(
      "only the skill passed in 2, only the baseline in 0, both in 0, neither in 0",
    );
    expect(outperformed.evidence).toContain("no significance is claimed");
  });

  it("reports a clean run of side effects plainly", () => {
    expect(axis(summary, 5).answer).toBe(
      "No permission request was denied; in the trials' sandbox workspaces: 0 files created, 0 modified, no fixture file deleted.",
    );
  });

  it("says the counts describe the sandbox copies and that the source fixture is re-checked", () => {
    const { evidence } = axis(summary, 5);
    expect(evidence).toContain("describe each trial's own disposable workspace");
    expect(evidence).toContain("the source fixture is checked again after every trial");
    expect(evidence).toContain("a trial that changed it is reported as invalid");
  });
});

describe("a comparison with an earlier version", () => {
  const summary = evalSummary({ arms: ["with_skill", "previous_skill"] });

  it("asks whether it beat the earlier version and names both versions in the answer", () => {
    const outperformed = axis(summary, 4);
    expect(outperformed.question).toBe("Did the new version beat the previous version?");
    expect(outperformed.answer).toContain(
      "Pass rate 100% for the new version and 0% for the previous version (+100 pp)",
    );
    expect(outperformed.answer).toContain(
      "only the new version passed 2, only the previous version passed 0, both passed 0, neither passed 0",
    );
  });
});

describe("the two arms' outputs compared blind", () => {
  const ESTIMATE =
    " The blind comparison is a model's preference between the two outputs, shown as A and B: an estimate that does not change pass or fail.";

  it("adds what the comparator preferred to the comparison, as an estimate", () => {
    const outperformed = axis(
      evalInput(undefined, { blindCompared: true, clean: true }).summary,
      4,
    );
    expect(outperformed.answer).toMatch(
      /neither in \d+\. Compared blind by gpt-5-mini, the output with the skill was preferred in 1 of 2 pairs, the one without in 0, and 1 was a tie\.$/,
    );
    expect(outperformed.evidence.endsWith(ESTIMATE)).toBe(true);
    expect(axis(evalInput().summary, 4).evidence).not.toContain("blind");
  });

  it("names the versions when the baseline is the earlier one", () => {
    const input = evalInput(undefined, {
      blindCompared: true,
      clean: true,
      arms: ["with_skill", "previous_skill"],
    });
    expect(axis(input.summary, 4).answer).toMatch(
      / Compared blind by gpt-5-mini, this version's output was preferred in 1 of 2 pairs, the earlier version's in 0, and 1 was a tie\.$/,
    );
  });

  it("says so when no comparison gave a usable answer, whether one failed or none was recorded", () => {
    const input = evalInput(undefined, { blindCompared: true });
    const failed = input.comparisons.filter((c) => c.preferred === null);
    for (const comparisons of [failed, []]) {
      const outperformed = axis(summarizeAgain({ ...input, comparisons }, input.trials), 4);
      expect(outperformed.answer).toMatch(
        /neither in \d+\. No blind comparison gave a usable answer\.$/,
      );
      expect(outperformed.evidence.endsWith(ESTIMATE)).toBe(true);
    }
  });
});

describe("what is not measured", () => {
  it("says there was no baseline when only the with-skill arm ran", () => {
    const a = axis(evalSummary({ arms: ["with_skill"] }), 4);
    expect(a.answer).toBe("Not measured: no without-skill baseline was run.");
    expect(a.evidence).toBe("A comparison needs both arms, run on the same cases and repeats.");
  });

  it("does not claim a version comparison when the recorded manifest lists only the reference arm", () => {
    const input = previousVersionInput();
    // The planner requires with_skill, but the schema used when reading run folders does not.
    const manifest = manifestSchema.parse({
      ...input.manifest,
      arms: ["previous_skill"],
      plan: input.manifest.plan.filter((entry) => entry.arm === "previous_skill"),
    });
    const trials = input.trials.filter(({ run }) => run.arm === "previous_skill");
    const result = axis(summarizeAgain({ ...input, manifest }, trials), 4);
    expect(result.question).toBe("Did the new version beat the previous version?");
    expect(result.answer).toBe("Not measured: no previous-version comparison was run.");
  });

  it("points a trigger test at the A/B evaluation for completion and comparison", () => {
    const summary = triggerSummary();
    const completed = axis(summary, 3);
    const outperformed = axis(summary, 4);
    expect(completed.answer).toMatch(/^Not measured: a trigger test checks activation/);
    expect(outperformed.answer).toBe("Not measured: a trigger test has no baseline arm.");
    for (const a of [completed, outperformed]) {
      expect(a.evidence).toContain("skillforge eval run");
      expect(a.evidence).not.toMatch(/deterministic checks|pass rates of the two arms/i);
    }
  });

  it("says so when no with-skill trial has been recorded", () => {
    const summary = evalSummary({ recorded: () => [] });
    expect(axis(summary, 0).answer).toBe("No with-skill trial has been recorded.");
    expect(axis(summary, 1).answer).toBe("No valid with-skill trial to judge.");
    expect(axis(summary, 2).answer).toBe(
      "No trial used the skill, so there is nothing to observe.",
    );
  });
});

describe("the offer, the invocation and the skill's own files", () => {
  it("does not count a trial whose catalog was wrong as an offer, and says those are invalid", () => {
    const summary = evalSummary({
      repeats: 2,
      trial: (arm, trial) => {
        const base = defaultTrial(arm, trial);
        return arm === "with_skill" && trial === 2
          ? withRun(base, {
              validForScoring: false,
              invalidReasons: ["the runtime catalog did not match"],
              catalog: { ...base.run.catalog, ok: false, problems: ["extra skill listed"] },
            })
          : base;
      },
    });
    expect(axis(summary, 0).answer).toBe(
      "In 1 of 2 with-skill trials the runtime listed exactly the expected skill; the others are invalid.",
    );
    expect(axis(summary, 1).answer).toContain("1 invalid trial not counted.");
  });

  it("counts a forced trial apart from a chosen one", () => {
    const summary = evalSummary({
      arms: ["with_skill"],
      repeats: 2,
      trial: (arm, trial) =>
        execTrial({ evalId: "c1", arm, trial, verdict: trial === 1 ? "forced" : "invoked" }),
    });
    expect(axis(summary, 1).answer).toBe(
      "Across 2 valid with-skill trials: invoked in 1, not invoked in 0, injected (forced) in 1.",
    );
  });

  it("counts a trial that never invoked the skill as not invoked", () => {
    const summary = evalSummary({
      arms: ["with_skill"],
      repeats: 2,
      trial: (arm, trial) =>
        execTrial({ evalId: "c1", arm, trial, verdict: trial === 1 ? "not_invoked" : "invoked" }),
    });
    expect(axis(summary, 1).answer).toBe(
      "Across 2 valid with-skill trials: invoked in 1, not invoked in 1.",
    );
  });

  it("counts how many trials that used the skill also read a file from its folder", () => {
    const summary = evalSummary({
      arms: ["with_skill"],
      repeats: 2,
      trial: (arm, trial) =>
        withRun(execTrial({ evalId: "c1", arm, trial }), {
          skillFilesRead: trial === 1 ? ["references/guide.md"] : [],
        }),
    });
    expect(axis(summary, 2).answer).toBe(
      "1 of 2 trials that used the skill also read a file from its folder.",
    );
    expect(axis(summary, 2).evidence).toContain("does not show its instructions were followed");
  });

  it("says there is nothing to observe when the skill was never used", () => {
    const summary = evalSummary({
      arms: ["with_skill"],
      repeats: 2,
      trial: (arm, trial) => execTrial({ evalId: "c1", arm, trial, verdict: "not_invoked" }),
    });
    expect(axis(summary, 2).answer).toBe(
      "No trial used the skill, so there is nothing to observe.",
    );
  });

  it("counts a trigger trial that loaded the skill late as not invoked, but as having used it", () => {
    const suite = makeSuite([triggerCase("pos", true), triggerCase("neg", false)]);
    const plan = planOf(suite.cases, ["with_skill"], 1);
    const summary = summarizeBenchmark({
      manifest: makeManifest({ kind: "trigger", plan, arms: ["with_skill"], repeats: 1 }),
      suite,
      trials: [
        triggerTrial({ evalId: "pos", outcome: "FN", lateLoad: true }),
        triggerTrial({ evalId: "neg", outcome: "TN" }),
      ],
      generatedAt: "2026-11-15T12:00:00.000Z",
    });
    expect(axis(summary, 1).answer).toBe(
      "Across 2 valid with-skill trials: invoked in 0, not invoked in 2 (1 of them loaded the skill only after another tool call).",
    );
    expect(axis(summary, 2).answer).toBe(
      "0 of 1 trial that used the skill also read a file from its folder.",
    );
  });
});

describe("side effects", () => {
  it("adds up denied permission requests, deleted fixture files and changed files", () => {
    const summary = evalSummary({
      arms: ["with_skill"],
      repeats: 2,
      trial: (arm, trial) =>
        trial === 1
          ? withRun(execTrial({ evalId: "c1", arm, trial }), {
              permissions: {
                total: 3,
                approved: 1,
                rejected: 2,
                rejections: [
                  { kind: "shell", target: "rm -rf /", reason: "not allowed" },
                  { kind: "write", target: "../outside.txt", reason: "outside the workspace" },
                ],
              },
              deletedFixtureFiles: ["data.csv"],
              outputs: [
                {
                  path: "report.json",
                  sha256: "a".repeat(64),
                  bytes: 10,
                  status: "created",
                  saved: true,
                },
                {
                  path: "summary.md",
                  sha256: "d".repeat(64),
                  bytes: 3,
                  status: "created",
                  saved: true,
                },
                {
                  path: "notes.md",
                  sha256: "b".repeat(64),
                  bytes: 5,
                  status: "modified",
                  saved: true,
                },
                {
                  path: "data.csv",
                  sha256: "c".repeat(64),
                  bytes: 7,
                  status: "unchanged",
                  saved: false,
                },
              ],
            })
          : execTrial({ evalId: "c1", arm, trial }),
    });
    expect(axis(summary, 5).answer).toBe(
      "2 permission requests denied in 1 trial; in the trials' sandbox workspaces: 2 files created, 1 modified, 1 fixture file deleted.",
    );
    expect(axis(summary, 5).evidence).toContain("not an operating-system sandbox audit");
  });
});

describe("completion in the with-skill arm", () => {
  it("mentions trials that were not scored", () => {
    const summary = evalSummary({
      arms: ["with_skill"],
      repeats: 3,
      trial: (arm, trial) =>
        trial === 3
          ? execTrial({ evalId: "c1", arm, trial, valid: false })
          : execTrial({ evalId: "c1", arm, trial, passed: trial === 1 }),
    });
    expect(axis(summary, 3).answer).toBe(
      "With the skill, 1 of 2 scored trials passed every check (50%). 1 invalid trial not scored.",
    );
  });
});
