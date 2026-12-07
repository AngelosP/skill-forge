import { describe, expect, it } from "vitest";
import {
  assessTrial,
  gradeExecution,
  gradeTrigger,
  scoredVerdict,
  skipExecution,
  type TrialFacts,
  triggerOutcome,
} from "../../src/evals/grader.ts";
import type { MediationReport, UnmediatedCall } from "../../src/runtime/copilot/types.ts";
import { emptyMediation } from "../../src/runtime/isolation/mediation.ts";
import type { OutputFile } from "../../src/runtime/isolation/workspace.ts";
import type { ExecutionCase, TriggerCase } from "../../src/schemas/suite.ts";

const expectedActivation = {
  name: "stock-level-report",
  path: "/run/candidate.snapshot/stock-level-report/SKILL.md",
  matchesExpected: true,
};

const facts = (overrides: Partial<TrialFacts> = {}): TrialFacts => ({
  arm: "with_skill",
  caseKind: "execution",
  activationMode: "auto",
  status: "completed",
  verdict: "invoked",
  activationReason: "The model invoked the skill on its own.",
  activations: [expectedActivation],
  catalogOk: true,
  surfaceOk: true,
  mediation: emptyMediation(),
  sourceFixtureUnchanged: true,
  snapshotUnchanged: true,
  executorErrors: [],
  ...overrides,
});

describe("assessTrial", () => {
  it("accepts a clean, completed with-skill trial", () => {
    expect(assessTrial(facts())).toEqual({ validForScoring: true, invalidReasons: [] });
  });

  it("keeps a completed run where the skill was simply not used: that is a result", () => {
    const outcome = assessTrial(facts({ verdict: "not_invoked", activations: [] }));
    expect(outcome.validForScoring).toBe(true);
  });

  it("keeps a completed previous-skill run where the skill was not used", () => {
    const outcome = assessTrial(
      facts({ arm: "previous_skill", verdict: "not_invoked", activations: [] }),
    );
    expect(outcome).toEqual({ validForScoring: true, invalidReasons: [] });
  });

  it.each(["with_skill", "previous_skill"] as const)(
    "rejects an unexpected activation in %s even if the runner returned an invoked verdict",
    (arm) => {
      const unexpected = {
        name: "other-skill",
        path: "/elsewhere/other-skill/SKILL.md",
        matchesExpected: false,
      };
      expect(assessTrial(facts({ arm, activations: [expectedActivation, unexpected] }))).toEqual({
        validForScoring: false,
        invalidReasons: [expect.stringContaining('unexpected skill "other-skill"')],
      });
    },
  );

  it("keeps an injected activation in a completed run, to be counted on its own axis", () => {
    expect(assessTrial(facts({ verdict: "forced" })).validForScoring).toBe(true);
  });

  it.each([
    ["timed_out", "the run timed out"],
    ["failed", "the run failed"],
    ["cancelled", "the run was cancelled"],
    ["blocked", "the run was blocked"],
  ] as const)(
    "rejects an execution trial that ended as %s, and says so in words",
    (status, sentence) => {
      const outcome = assessTrial(facts({ status, verdict: "unknown" }));
      expect(outcome.validForScoring).toBe(false);
      expect(outcome.invalidReasons).toEqual([sentence]);
    },
  );

  it("gives a baseline that did not finish the same sentence", () => {
    const outcome = assessTrial(
      facts({
        arm: "without_skill",
        status: "timed_out",
        verdict: "not_invoked",
        activations: [],
      }),
    );
    expect(outcome.invalidReasons).toEqual(["the run timed out"]);
  });

  it("rejects a completed run whose activation cannot be determined", () => {
    const outcome = assessTrial(
      facts({ verdict: "unknown", activationReason: "no recognised trigger" }),
    );
    expect(outcome.validForScoring).toBe(false);
    expect(outcome.invalidReasons[0]).toContain("no recognised trigger");
  });

  describe("a run that asked for the skill to be injected", () => {
    const forced = (overrides: Partial<TrialFacts> = {}) =>
      facts({ activationMode: "forced", verdict: "forced", ...overrides });

    it("accepts a completed trial in which the runtime reported the injection", () => {
      expect(assessTrial(forced())).toEqual({ validForScoring: true, invalidReasons: [] });
    });

    it.each(["invoked", "not_invoked"] as const)(
      "rejects a completed trial whose verdict is %s: it did not test the injected skill",
      (verdict) => {
        expect(assessTrial(forced({ verdict, activations: [] }))).toEqual({
          validForScoring: false,
          invalidReasons: [
            `the skill was to be injected, and the runtime reported no injection (verdict ${verdict})`,
          ],
        });
      },
    );

    it("gives a run that did not finish only the reason it did not finish", () => {
      expect(assessTrial(forced({ status: "failed", verdict: "unknown" })).invalidReasons).toEqual([
        "the run failed",
      ]);
    });

    it("leaves the without-skill arm alone: nothing was offered to inject", () => {
      const outcome = assessTrial(
        forced({ arm: "without_skill", verdict: "not_invoked", activations: [] }),
      );
      expect(outcome).toEqual({ validForScoring: true, invalidReasons: [] });
    });

    it("holds the earlier version to the same rule", () => {
      const outcome = assessTrial(forced({ arm: "previous_skill", verdict: "invoked" }));
      expect(outcome.validForScoring).toBe(false);
    });
  });

  describe("trigger cases", () => {
    it("counts an observed model-chosen activation even when the run later timed out", () => {
      const outcome = assessTrial(facts({ caseKind: "trigger", status: "timed_out" }));
      expect(outcome.validForScoring).toBe(true);
    });

    it("never counts a missing activation from a run that did not finish", () => {
      const outcome = assessTrial(
        facts({ caseKind: "trigger", status: "timed_out", verdict: "unknown", activations: [] }),
      );
      expect(outcome.validForScoring).toBe(false);
    });

    it("does not keep a timed-out trigger trial with both expected and unexpected activations", () => {
      const outcome = assessTrial(
        facts({
          caseKind: "trigger",
          status: "timed_out",
          activations: [
            expectedActivation,
            { ...expectedActivation, matchesExpected: false, path: "" },
          ],
        }),
      );
      expect(outcome.validForScoring).toBe(false);
      expect(outcome.invalidReasons).toEqual([
        'an unexpected skill "stock-level-report" was activated (no path reported)',
      ]);
    });

    it("counts a decided negative after the first call went elsewhere only under first-tool", () => {
      const partial = facts({
        caseKind: "trigger",
        status: "timed_out",
        verdict: "not_invoked",
        activations: [],
      });
      expect(assessTrial({ ...partial, triggerRule: "first-tool" }).validForScoring).toBe(true);
      expect(assessTrial(partial).validForScoring).toBe(false);
    });

    it.each([
      ["timed_out", "the run timed out and its tool surface was not verified"],
      ["failed", "the run failed and its tool surface was not verified"],
      ["blocked", "the run was blocked and its tool surface was not verified"],
    ] as const)(
      "does not count a decided verdict from a run that ended as %s before its surface was verified",
      (status, sentence) => {
        const outcome = assessTrial(facts({ caseKind: "trigger", status, surfaceOk: null }));
        expect(outcome).toEqual({ validForScoring: false, invalidReasons: [sentence] });
      },
    );

    it("does not count a decided verdict from an unfinished run whose surface broke the policy", () => {
      const outcome = assessTrial(
        facts({ caseKind: "trigger", status: "timed_out", surfaceOk: false }),
      );
      expect(outcome).toEqual({
        validForScoring: false,
        invalidReasons: ["the tools or MCP servers the runtime offered broke the isolation policy"],
      });
    });

    it("keeps an injected activation whatever the status, for the separate forced count", () => {
      const outcome = assessTrial(
        facts({ caseKind: "trigger", status: "failed", verdict: "forced" }),
      );
      expect(outcome.validForScoring).toBe(true);
    });

    it("still rejects a trigger trial with a contaminated catalog, even if the skill fired", () => {
      const outcome = assessTrial(facts({ caseKind: "trigger", catalogOk: false }));
      expect(outcome.validForScoring).toBe(false);
    });
  });

  describe("baseline arm", () => {
    const baseline = (overrides: Partial<TrialFacts> = {}) =>
      facts({ arm: "without_skill", verdict: "not_invoked", activations: [], ...overrides });

    it("accepts a completed baseline in which no skill was activated", () => {
      expect(assessTrial(baseline()).validForScoring).toBe(true);
    });

    it("rejects a baseline in which any skill was activated", () => {
      const outcome = assessTrial(baseline({ activations: [expectedActivation] }));
      expect(outcome.validForScoring).toBe(false);
      expect(outcome.invalidReasons.join(" ")).toContain("contaminated");
    });

    it("rejects a baseline that did not complete", () => {
      const outcome = assessTrial(baseline({ status: "timed_out", verdict: "unknown" }));
      expect(outcome.validForScoring).toBe(false);
    });
  });

  describe("isolation", () => {
    it("rejects a trial whose skill catalog was not the expected set", () => {
      expect(assessTrial(facts({ catalogOk: false })).validForScoring).toBe(false);
    });

    it("rejects a trial whose tool or MCP surface broke the policy, but not one that is unreadable", () => {
      expect(assessTrial(facts({ surfaceOk: false })).validForScoring).toBe(false);
      expect(assessTrial(facts({ surfaceOk: null })).validForScoring).toBe(true);
    });

    it("rejects a trial in which the source fixture or the snapshot changed", () => {
      expect(assessTrial(facts({ sourceFixtureUnchanged: false })).validForScoring).toBe(false);
      expect(assessTrial(facts({ snapshotUnchanged: false })).validForScoring).toBe(false);
      expect(assessTrial(facts({ sourceFixtureUnchanged: null })).validForScoring).toBe(true);
    });

    describe("file tools the permission policy was never asked about", () => {
      const outsideCall = (target: string): UnmediatedCall => ({
        tool: "view",
        place: "outside",
        path: target,
      });
      const breach = (calls: UnmediatedCall[], total = calls.length): MediationReport => ({
        fileCalls: total,
        mediated: 0,
        unmediated: { sessionFolder: 0, inScope: 0, outside: total },
        sessionFolderWrites: 0,
        calls,
      });

      it("rejects a trial in which one reached outside the allowed folders, and names the call", () => {
        const outcome = assessTrial(
          facts({ mediation: breach([outsideCall("C:\\Users\\me\\secret.txt")]) }),
        );

        expect(outcome).toEqual({
          validForScoring: false,
          invalidReasons: [
            "the permission policy was not asked about 1 file-tool call that ran outside the allowed folders: view C:\\Users\\me\\secret.txt",
          ],
        });
      });

      it("names the first three calls and counts the rest, including the ones that were not listed", () => {
        const listed = ["a", "b", "c", "d", "e"].map(outsideCall);

        const outcome = assessTrial(facts({ mediation: breach(listed, 40) }));

        expect(outcome.invalidReasons).toEqual([
          "the permission policy was not asked about 40 file-tool calls that ran outside the allowed folders: view a; view b; view c (and 37 more)",
        ]);
      });

      it("does not say 'more' when every call was named", () => {
        const outcome = assessTrial(facts({ mediation: breach(["a", "b", "c"].map(outsideCall)) }));

        expect(outcome.invalidReasons).toEqual([
          "the permission policy was not asked about 3 file-tool calls that ran outside the allowed folders: view a; view b; view c",
        ]);
      });

      it("rejects a baseline trial too", () => {
        const outcome = assessTrial(
          facts({
            arm: "without_skill",
            verdict: "not_invoked",
            activations: [],
            mediation: breach([outsideCall("..\\secret.txt")]),
          }),
        );

        expect(outcome.validForScoring).toBe(false);
        expect(outcome.invalidReasons).toHaveLength(1);
      });

      it("keeps a trial in which the runtime used its own session folder or the workspace without asking", () => {
        const outcome = assessTrial(
          facts({
            mediation: {
              fileCalls: 6,
              mediated: 1,
              unmediated: { sessionFolder: 3, inScope: 2, outside: 0 },
              sessionFolderWrites: 1,
              calls: [],
            },
          }),
        );

        expect(outcome).toEqual({ validForScoring: true, invalidReasons: [] });
      });
    });

    it("rejects a trial the harness itself failed to record, and says what failed", () => {
      const outcome = assessTrial(facts({ executorErrors: ["could not read outputs"] }));
      expect(outcome.validForScoring).toBe(false);
      expect(outcome.invalidReasons[0]).toContain("could not read outputs");
    });

    it("reports every reason, not only the first", () => {
      const outcome = assessTrial(
        facts({ catalogOk: false, surfaceOk: false, status: "failed", verdict: "unknown" }),
      );
      expect(outcome.invalidReasons.length).toBeGreaterThanOrEqual(3);
    });
  });
});

const output = (relativePath: string, status: OutputFile["status"]): OutputFile => ({
  relativePath,
  absolutePath: `/nowhere/${relativePath}`,
  sha256: "0".repeat(64),
  bytes: 1,
  status,
});

const executionCase = (overrides: Partial<ExecutionCase> = {}): ExecutionCase => ({
  id: "report",
  kind: "execution",
  prompt: "p",
  tags: [],
  expectedArtifacts: ["report.json"],
  assertions: [{ id: "has-report", type: "file-exists", path: "report.json" }],
  ...overrides,
});

describe("gradeExecution", () => {
  it("counts artifact checks first and passes only when every check passes", async () => {
    const grading = await gradeExecution(executionCase(), [output("report.json", "created")]);
    expect(grading).toMatchObject({
      kind: "execution",
      graded: true,
      passed: true,
      passedCount: 2,
      totalCount: 2,
      skippedReason: null,
    });
    expect(grading.assertions.map((a) => a.id)).toEqual(["artifact:report.json", "has-report"]);
  });

  it("fails when any check fails and keeps the passing ones in the count", async () => {
    const grading = await gradeExecution(
      executionCase({
        assertions: [
          { id: "has-report", type: "file-exists", path: "report.json" },
          { id: "has-notes", type: "file-exists", path: "notes.txt" },
        ],
      }),
      [output("report.json", "created")],
    );
    expect(grading).toMatchObject({ passed: false, passedCount: 2, totalCount: 3 });
  });

  it("fails an empty workspace for every check", async () => {
    const grading = await gradeExecution(executionCase(), []);
    expect(grading).toMatchObject({ passed: false, passedCount: 0, totalCount: 2 });
  });

  it("fails closed if a taste check reaches grading", async () => {
    const withTaste = executionCase({ assertions: [{ id: "sounds-like-me", type: "taste" }] });
    await expect(gradeExecution(withTaste, [])).rejects.toMatchObject({
      code: "INTERNAL",
      message: expect.stringContaining('Taste check "sounds-like-me" reached runtime'),
    });
  });

  it("records no model grader for a case without rubric criteria", async () => {
    const grading = await gradeExecution(executionCase(), [output("report.json", "created")]);
    expect(grading).not.toHaveProperty("modelGrader");
  });
});

describe("gradeExecution with rubric criteria", () => {
  const judged = executionCase({
    assertions: [
      { id: "accurate", type: "rubric", criterion: "The totals match the input." },
      { id: "has-report", type: "file-exists", path: "report.json" },
      { id: "polite", type: "rubric", criterion: "The answer explains what changed." },
    ],
  });
  const grader = {
    model: "claude-haiku-4.5",
    record: "model-grading/sessions/01-report-with_skill-trial-001",
    status: "completed" as const,
    usable: true,
    wallTimeMs: 1200,
    premiumRequests: 0.33,
  };

  it("merges the model's verdicts in suite order, with its evidence as the message", async () => {
    const grading = await gradeExecution(judged, [output("report.json", "created")], {
      verdicts: [
        { id: "polite", passed: false, evidence: "The answer says nothing about changes." },
        { id: "accurate", passed: true, evidence: "report.json total is 2, as data.csv has." },
      ],
      grader,
    });

    expect(grading.assertions).toEqual([
      expect.objectContaining({ id: "artifact:report.json", passed: true }),
      {
        id: "accurate",
        type: "rubric",
        passed: true,
        message: "report.json total is 2, as data.csv has.",
      },
      expect.objectContaining({ id: "has-report", type: "file-exists", passed: true }),
      {
        id: "polite",
        type: "rubric",
        passed: false,
        message: "The answer says nothing about changes.",
      },
    ]);
    expect(grading).toMatchObject({ passed: false, passedCount: 3, totalCount: 4 });
    expect(grading.modelGrader).toEqual(grader);
  });

  it("refuses to grade a rubric criterion that has no verdict", async () => {
    await expect(gradeExecution(judged, [], null)).rejects.toThrow(
      'Rubric criterion "accurate" has no verdict from the model grader.',
    );
    await expect(
      gradeExecution(judged, [], {
        verdicts: [{ id: "accurate", passed: true, evidence: "yes" }],
        grader,
      }),
    ).rejects.toThrow('Rubric criterion "polite" has no verdict from the model grader.');
  });
});

describe("skipExecution", () => {
  it("records why a trial was not graded and how many checks it planned", () => {
    expect(skipExecution(executionCase(), "the run timed out")).toMatchObject({
      graded: false,
      passed: null,
      passedCount: 0,
      totalCount: 2,
      skippedReason: "the run timed out",
      assertions: [],
    });
  });

  it("keeps the record of a model grader that ran and failed", () => {
    const grader = {
      model: "m",
      record: "model-grading/sessions/01-x",
      status: "timed_out" as const,
      usable: false,
      wallTimeMs: 5000,
      premiumRequests: null,
    };

    const skipped = skipExecution(executionCase(), "the grader failed", grader);

    expect(skipped.modelGrader).toEqual(grader);
    expect(skipExecution(executionCase(), "no")).not.toHaveProperty("modelGrader");
  });
});

describe("triggerOutcome", () => {
  it("forms the confusion matrix from expectation and verdict", () => {
    expect(triggerOutcome(true, "invoked")).toBe("TP");
    expect(triggerOutcome(false, "invoked")).toBe("FP");
    expect(triggerOutcome(true, "not_invoked")).toBe("FN");
    expect(triggerOutcome(false, "not_invoked")).toBe("TN");
    expect(triggerOutcome(true, "forced")).toBe("forced");
    expect(triggerOutcome(false, "forced")).toBe("forced");
    expect(triggerOutcome(true, "unknown")).toBe("invalid");
  });
});

describe("gradeTrigger", () => {
  const triggerCase = (shouldInvoke: boolean): TriggerCase => ({
    id: "t",
    kind: "trigger",
    prompt: "p",
    shouldInvoke,
    tags: [],
  });
  const valid = { validForScoring: true, invalidReasons: [] };

  it("grades an invoked and a not-invoked trial against the expectation", () => {
    expect(gradeTrigger(triggerCase(true), "invoked", valid)).toMatchObject({
      graded: true,
      observed: true,
      outcome: "TP",
    });
    expect(gradeTrigger(triggerCase(false), "invoked", valid)).toMatchObject({ outcome: "FP" });
    expect(gradeTrigger(triggerCase(true), "not_invoked", valid)).toMatchObject({
      observed: false,
      outcome: "FN",
    });
    expect(gradeTrigger(triggerCase(false), "not_invoked", valid)).toMatchObject({ outcome: "TN" });
  });

  it("does not grade a forced activation, and says it is counted apart", () => {
    const grading = gradeTrigger(triggerCase(true), "forced", valid);
    expect(grading).toMatchObject({ graded: false, observed: null, outcome: "forced" });
    expect(grading.skippedReason).toContain("counted apart");
  });

  it("does not grade an invalid trial, whatever the verdict says", () => {
    const grading = gradeTrigger(triggerCase(true), "invoked", {
      validForScoring: false,
      invalidReasons: ["the run ended as failed", "the catalog was wrong"],
    });
    expect(grading).toMatchObject({ graded: false, observed: null, outcome: "invalid" });
    expect(grading.skippedReason).toContain("the run ended as failed; the catalog was wrong");
  });

  it("treats an unknown verdict as invalid even if the validity check let it through", () => {
    expect(gradeTrigger(triggerCase(true), "unknown", valid)).toMatchObject({
      graded: false,
      outcome: "invalid",
    });
  });

  it.each(["any-time", "first-tool"] as const)(
    "records %s even on forced or invalid trigger trials",
    (rule) => {
      const invalid = { validForScoring: false, invalidReasons: ["x"] };
      for (const grading of [
        gradeTrigger(triggerCase(true), "invoked", valid, rule),
        gradeTrigger(triggerCase(true), "forced", valid, rule),
        gradeTrigger(triggerCase(true), "unknown", valid, rule),
        gradeTrigger(triggerCase(true), "invoked", invalid, rule),
      ]) {
        expect(grading.rule).toBe(rule);
      }
    },
  );
});

describe("scoredVerdict", () => {
  const activation = {
    verdict: "invoked" as const,
    reason: "any time",
    firstToolVerdict: { verdict: "not_invoked" as const, reason: "first tool" },
  };

  it("scores first-tool only when explicitly selected, not merely when the evidence exists", () => {
    expect(scoredVerdict("trigger", activation, "first-tool")).toEqual(activation.firstToolVerdict);
    expect(scoredVerdict("trigger", activation)).toEqual({
      verdict: "invoked",
      reason: "any time",
    });
  });

  it("keeps the any-time verdict for an execution trial", () => {
    expect(scoredVerdict("execution", activation)).toEqual({
      verdict: "invoked",
      reason: "any time",
    });
  });

  it("falls back to the any-time verdict for a record written before the first-tool rule", () => {
    expect(scoredVerdict("trigger", { verdict: "invoked", reason: "any time" })).toEqual({
      verdict: "invoked",
      reason: "any time",
    });
  });
});
