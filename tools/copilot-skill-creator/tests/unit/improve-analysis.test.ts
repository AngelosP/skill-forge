import { describe, expect, it } from "vitest";
import type { TrialResult } from "../../src/evals/analytics.ts";
import {
  analyzeBenchmark,
  CASE_CAUSES,
  CASE_CAUSES_WITH_TASTE,
  type CaseFinding,
  STYLE_DISAGREEMENT,
} from "../../src/improve/analysis.ts";
import type { Manifest, RunRecord } from "../../src/schemas/run.ts";
import type { Diagnostic } from "../../src/skills/frontmatter.ts";
import { loadedBenchmark as bench, execTrial, triggerTrial } from "../support/records.ts";

function finding(trials: TrialResult[], id: string, manifest: Partial<Manifest> = {}): CaseFinding {
  const found = analyzeBenchmark(bench(trials, manifest)).findings.find((f) => f.caseId === id);
  if (!found) throw new Error(`no finding for ${id}`);
  return found;
}

const shellDenied: Partial<RunRecord> = {
  permissions: {
    total: 2,
    approved: 1,
    rejected: 1,
    rejections: [
      {
        kind: "shell",
        target: "python scripts/build.py",
        reason: "shell commands are not permitted in evaluations",
      },
    ],
  },
};
const readDenied: Partial<RunRecord> = {
  permissions: {
    total: 2,
    approved: 1,
    rejected: 1,
    rejections: [
      { kind: "read", target: "<home>/notes.txt", reason: "read outside the workspace" },
    ],
  },
};
const toolFailed: Partial<RunRecord> = {
  toolCalls: { total: 3, failed: 1, byTool: { view: 2, create: 1 } },
};

describe("analyzeBenchmark: execution cases", () => {
  it("lists a case whose scored trials all passed as passing, and makes no finding for it", () => {
    const analysis = analyzeBenchmark(
      bench([
        execTrial({ evalId: "ok", trial: 1 }),
        execTrial({ evalId: "ok", trial: 2 }),
        execTrial({ evalId: "ok", trial: 3, valid: false }),
      ]),
    );
    expect(analysis.passing).toEqual(["ok"]);
    expect(analysis.findings).toEqual([]);
    expect(analysis.cases).toBe(1);
    expect(analysis.suggestions).toEqual([]);
  });

  it("calls a case with no scored trial not-scored and gives the reasons", () => {
    const f = finding(
      [
        execTrial({ evalId: "slow", trial: 1, valid: false, status: "timed_out" }),
        execTrial({ evalId: "slow", trial: 2, valid: false, status: "timed_out" }),
      ],
      "slow",
    );
    expect(f.cause).toBe("not-scored");
    expect(f.scored).toBe(0);
    expect(f.explanation).toContain("the run ended as timed_out");
    expect(f.evidence.map((e) => e.result)).toEqual(["not-scored", "not-scored"]);
  });

  it("says when a rubric grader gave no usable verdict", () => {
    const trial = execTrial({ evalId: "rubric", valid: false });
    trial.grading = {
      ...trial.grading,
      kind: "execution",
      modelGrader: {
        model: "claude-haiku-4.5",
        record: null,
        status: "failed",
        usable: false,
        wallTimeMs: 0,
        premiumRequests: null,
      },
    } as TrialResult["grading"];
    const f = finding([trial], "rubric");
    expect(f.cause).toBe("not-scored");
    expect(f.explanation).toContain("rubric grader");
  });

  it("calls it nonactivation when the skill was not used in any failing trial", () => {
    const f = finding(
      [
        execTrial({ evalId: "quiet", trial: 1, passed: false, verdict: "not_invoked" }),
        execTrial({ evalId: "quiet", trial: 2, passed: false, verdict: "not_invoked" }),
        execTrial({ evalId: "quiet", trial: 3, passed: true, verdict: "invoked" }),
      ],
      "quiet",
    );
    expect(f.cause).toBe("nonactivation");
    expect(f.passed).toBe(1);
    expect(f.explanation).toContain("not used");
  });

  it("puts nonactivation ahead of a permission problem", () => {
    const f = finding(
      [
        execTrial({
          evalId: "both",
          trial: 1,
          passed: false,
          verdict: "not_invoked",
          run: shellDenied,
        }),
      ],
      "both",
    );
    expect(f.cause).toBe("nonactivation");
  });

  it("calls it permission-tool when every failing trial asked for a forbidden kind and no passing one did", () => {
    const f = finding(
      [
        execTrial({ evalId: "shell", trial: 1, passed: false, run: shellDenied }),
        execTrial({ evalId: "shell", trial: 2, passed: false, run: shellDenied }),
      ],
      "shell",
    );
    expect(f.cause).toBe("permission-tool");
    expect(f.explanation).toContain("shell commands are not permitted in evaluations");
    expect(f.evidence[0]?.rejections[0]?.kind).toBe("shell");
  });

  it("does not blame permissions when passing trials were refused the same way", () => {
    const f = finding(
      [
        execTrial({ evalId: "mixed", trial: 1, passed: false, run: shellDenied }),
        execTrial({ evalId: "mixed", trial: 2, passed: true, run: shellDenied }),
      ],
      "mixed",
    );
    expect(f.cause).toBe("flaky");
  });

  it("treats denied reads as too weak to blame", () => {
    const f = finding(
      [
        execTrial({ evalId: "reads", trial: 1, passed: false, run: readDenied }),
        execTrial({ evalId: "reads", trial: 2, passed: false, run: readDenied }),
      ],
      "reads",
    );
    expect(f.cause).toBe("needs-judgement");
  });

  it("blames failed tool calls only against passing trials that had none", () => {
    expect(
      finding(
        [
          execTrial({ evalId: "tools", trial: 1, passed: false, run: toolFailed }),
          execTrial({ evalId: "tools", trial: 2, passed: true }),
        ],
        "tools",
      ).cause,
    ).toBe("permission-tool");
    expect(
      finding(
        [
          execTrial({ evalId: "tools", trial: 1, passed: false, run: toolFailed }),
          execTrial({ evalId: "tools", trial: 2, passed: false, run: toolFailed }),
        ],
        "tools",
      ).cause,
    ).toBe("needs-judgement");
  });

  it("calls a case flaky when it both passed and failed with the skill in use", () => {
    const f = finding(
      [
        execTrial({ evalId: "coin", trial: 1, passed: true }),
        execTrial({ evalId: "coin", trial: 2, passed: false }),
        execTrial({ evalId: "coin", trial: 3, passed: true }),
      ],
      "coin",
    );
    expect(f.cause).toBe("flaky");
    expect(f.explanation).toContain("2 of 3");
  });

  it("suspects the evaluator when a check fails in every scored trial of both arms", () => {
    const trials = [
      execTrial({ evalId: "odd", trial: 1, failedChecks: ["check-1"] }),
      execTrial({ evalId: "odd", trial: 2, failedChecks: ["check-1"] }),
      execTrial({ evalId: "odd", trial: 1, arm: "without_skill", failedChecks: ["check-1"] }),
      execTrial({ evalId: "odd", trial: 2, arm: "without_skill", failedChecks: ["check-1"] }),
    ];
    const f = finding(trials, "odd", { arms: ["with_skill", "without_skill"] });
    expect(f.cause).toBe("suspect-evaluator");
    expect(f.explanation).toContain("check-1");
  });

  it("does not suspect the evaluator without a baseline, or when the baseline passed the check", () => {
    const withSkill = [
      execTrial({ evalId: "odd", trial: 1, failedChecks: ["check-1"] }),
      execTrial({ evalId: "odd", trial: 2, failedChecks: ["check-1"] }),
    ];
    expect(finding(withSkill, "odd").cause).toBe("needs-judgement");
    const baselinePassed = [
      ...withSkill,
      execTrial({ evalId: "odd", trial: 1, arm: "without_skill", failedChecks: ["check-1"] }),
      execTrial({ evalId: "odd", trial: 2, arm: "without_skill", passed: true }),
    ];
    expect(finding(baselinePassed, "odd", { arms: ["with_skill", "without_skill"] }).cause).toBe(
      "needs-judgement",
    );
  });

  it("leaves the rest to judgement, with every failed check and its message", () => {
    const f = finding(
      [
        execTrial({ evalId: "hard", trial: 1, failedChecks: ["artifact:report.json", "check-1"] }),
        execTrial({ evalId: "hard", trial: 2, failedChecks: ["check-1"] }),
      ],
      "hard",
    );
    expect(f.cause).toBe("needs-judgement");
    expect(f.failedChecks.map((c) => [c.id, c.failures, c.of])).toEqual([
      ["check-1", 2, 2],
      ["artifact:report.json", 1, 2],
    ]);
    expect(f.evidence[0]?.failedChecks.map((c) => c.message)).toEqual([
      "artifact:report.json",
      "check-1",
    ]);
    expect(f.prompt).toBe("prompt for hard");
  });

  it("classifies only the with-skill arm", () => {
    const analysis = analyzeBenchmark(
      bench(
        [
          execTrial({ evalId: "a", trial: 1 }),
          execTrial({ evalId: "a", trial: 1, arm: "without_skill", passed: false }),
        ],
        { arms: ["with_skill", "without_skill"] },
      ),
    );
    expect(analysis.passing).toEqual(["a"]);
    expect(analysis.findings).toEqual([]);
    expect(analysis.baselineArm).toBe("without_skill");
  });
});

describe("analyzeBenchmark: trigger cases", () => {
  it("calls a missed positive nonactivation and a wrong use false-activation", () => {
    const analysis = analyzeBenchmark(
      bench(
        [
          triggerTrial({ evalId: "pos", trial: 1, outcome: "TP" }),
          triggerTrial({ evalId: "pos", trial: 2, outcome: "FN" }),
          triggerTrial({ evalId: "neg", trial: 1, outcome: "FP" }),
          triggerTrial({ evalId: "neg-ok", trial: 1, outcome: "TN" }),
          triggerTrial({ evalId: "pos-ok", trial: 1, outcome: "TP" }),
        ],
        { kind: "trigger" },
      ),
    );
    const causes = Object.fromEntries(analysis.findings.map((f) => [f.caseId, f.cause]));
    expect(causes).toEqual({ pos: "nonactivation", neg: "false-activation" });
    expect(analysis.passing).toEqual(["neg-ok", "pos-ok"]);
    const pos = analysis.findings.find((f) => f.caseId === "pos");
    expect(pos?.shouldInvoke).toBe(true);
    expect(pos?.explanation).toContain("1 of 2");
  });

  it("calls a trigger case with no graded trial not-scored", () => {
    const f = finding(
      [
        triggerTrial({ evalId: "t", trial: 1, outcome: "invalid" }),
        triggerTrial({ evalId: "t", trial: 2, outcome: "forced", expected: true }),
      ],
      "t",
      { kind: "trigger" },
    );
    expect(f.cause).toBe("not-scored");
  });
});

describe("analyzeBenchmark: summary", () => {
  it("counts the causes and suggests the next step for each kind of cause", () => {
    const analysis = analyzeBenchmark(
      bench(
        [
          execTrial({ evalId: "quiet", passed: false, verdict: "not_invoked" }),
          execTrial({ evalId: "hard", passed: false }),
          execTrial({ evalId: "odd", failedChecks: ["check-1"] }),
          execTrial({ evalId: "odd", arm: "without_skill", failedChecks: ["check-1"] }),
          execTrial({ evalId: "slow", valid: false }),
        ],
        { arms: ["with_skill", "without_skill"] },
      ),
    );
    expect(analysis.counts).toMatchObject({
      nonactivation: 1,
      "needs-judgement": 1,
      "suspect-evaluator": 1,
      "not-scored": 1,
      flaky: 0,
    });
    expect(analysis.suggestions.map((s) => [s.action, s.cases])).toEqual([
      ["optimize-description", ["quiet"]],
      ["improve", ["hard"]],
      ["review-checks", ["odd"]],
      ["rerun", ["slow"]],
    ]);
  });

  it("reports missing bundled files from the validator and suggests improving the skill", () => {
    const diagnostics: Diagnostic[] = [
      {
        severity: "error",
        code: "RESOURCE_MISSING",
        file: "SKILL.md",
        line: 12,
        message: 'Referenced resource "references/api.md" does not exist in the skill folder.',
      },
      { severity: "warning", code: "BODY_LONG", file: "SKILL.md", message: "long" },
    ];
    const analysis = analyzeBenchmark(bench([execTrial({ evalId: "ok" })]), { diagnostics });
    expect(analysis.skillFindings).toEqual([
      {
        cause: "missing-resource",
        code: "RESOURCE_MISSING",
        severity: "error",
        file: "SKILL.md",
        line: 12,
        message: 'Referenced resource "references/api.md" does not exist in the skill folder.',
      },
    ]);
    expect(analysis.suggestions.map((s) => s.action)).toEqual(["improve"]);
  });

  it("notes interrupted trials and keeps the suite order", () => {
    const loaded = bench([
      execTrial({ evalId: "b", passed: false }),
      execTrial({ evalId: "a", passed: false }),
    ]);
    loaded.interrupted = ["cases/a/with_skill/trial-002"];
    const analysis = analyzeBenchmark(loaded);
    expect(analysis.findings.map((f) => f.caseId)).toEqual(["b", "a"]);
    expect(analysis.notes.join(" ")).toContain("1 trial");
  });
});

function tasteTrial(
  evalId: string,
  trial: number,
  label: "liked" | "not-me" | null,
  failedChecks: string[] = [],
): TrialResult {
  const result = execTrial({ evalId, trial, failedChecks });
  if (result.grading.kind !== "execution") throw new Error("not an execution trial");
  const taste = {
    mode: "human" as const,
    state: label === null ? ("pending" as const) : ("current" as const),
    label,
    session: null,
    reasons: label === "not-me" ? ["too formal"] : [],
  };
  const assertions =
    label === null
      ? result.grading.assertions
      : [
          ...result.grading.assertions,
          { id: "taste", type: "taste", passed: label === "liked", message: "too formal" },
        ];
  const passedCount = assertions.filter((a) => a.passed).length;
  result.grading = {
    ...result.grading,
    graded: label !== null,
    skippedReason: label === null ? "human taste pending" : null,
    passed: label === null ? null : passedCount === assertions.length,
    passedCount,
    totalCount: assertions.length,
    assertions,
    taste,
  };
  return result;
}

describe("analyzeBenchmark: taste checks", () => {
  it("leaves the counts of a benchmark without taste checks as they were", () => {
    const analysis = analyzeBenchmark(bench([execTrial({ evalId: "hard", passed: false })]));
    expect(Object.keys(analysis.counts)).toEqual([...CASE_CAUSES]);
    expect(JSON.stringify(analysis)).not.toContain(STYLE_DISAGREEMENT);
  });

  it("calls a case style-disagreement when a taste check rejected every failing trial", () => {
    const analysis = analyzeBenchmark(
      bench([tasteTrial("tone", 1, "not-me"), tasteTrial("tone", 2, "liked")]),
    );
    const f = analysis.findings.find((x) => x.caseId === "tone");
    expect(f?.cause).toBe("style-disagreement");
    expect(f?.explanation).toContain("too formal");
    expect(Object.keys(analysis.counts)).toEqual([...CASE_CAUSES_WITH_TASTE]);
    expect(analysis.counts["style-disagreement"]).toBe(1);
    expect(analysis.suggestions.map((s) => [s.action, s.cases])).toEqual([["improve", ["tone"]]]);
  });

  it("never counts a pending taste result, or a liked one with a failed check, as style-disagreement", () => {
    const analysis = analyzeBenchmark(
      bench([
        tasteTrial("waiting", 1, null),
        tasteTrial("broken", 1, "liked", ["check-1"]),
        tasteTrial("broken", 2, "liked", ["check-1"]),
      ]),
    );
    expect(analysis.findings.map((f) => [f.caseId, f.cause])).toEqual([
      ["waiting", "not-scored"],
      ["broken", "needs-judgement"],
    ]);
    expect(analysis.counts["style-disagreement"]).toBe(0);
  });
});
