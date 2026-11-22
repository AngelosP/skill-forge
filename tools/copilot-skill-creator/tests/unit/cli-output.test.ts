import { describe, expect, it } from "vitest";
import { openCommandFor, openInDefaultApp } from "../../src/cli/open.ts";
import { formatProgress, labelled } from "../../src/cli/output.ts";
import type { ProgressEvent } from "../../src/evals/executor.ts";
import type { Arm, TriggerOutcome } from "../../src/schemas/run.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";

type TrialDone = Extract<ProgressEvent, { type: "trial-done" }>;

function done(overrides: Partial<TrialDone> = {}): TrialDone {
  return {
    type: "trial-done",
    index: 3,
    total: 12,
    evalId: "t-pos",
    arm: "with_skill",
    trial: 2,
    status: "completed",
    valid: true,
    verdict: "invoked",
    outcome: "TP",
    passed: null,
    wallTimeMs: 9_300,
    ...overrides,
  };
}

describe("labelled", () => {
  it("lines the values up after the longest label", () => {
    expect(
      labelled([
        ["a", "1"],
        ["longer", "2"],
      ]),
    ).toBe("  a       1\n  longer  2");
  });

  it("leaves no trailing space after a label with no value, and honours the indent", () => {
    expect(
      labelled(
        [
          ["a", ""],
          ["bb", "x"],
        ],
        ">",
      ),
    ).toBe(">a\n>bb  x");
  });
});

describe("formatProgress", () => {
  const plan = (overrides: Partial<Extract<ProgressEvent, { type: "plan" }>> = {}) =>
    ({
      type: "plan",
      benchmarkId: "b1",
      runDir: "C:\\runs\\b1",
      total: 24,
      cases: 8,
      repeats: 3,
      arms: ["with_skill"],
      graderSessions: 0,
      comparisonSessions: 0,
      graderModel: null,
      activationMode: "auto",
      ...overrides,
    }) satisfies ProgressEvent;

  it("opens with the plan and the folder the results go to", () => {
    expect(formatProgress(plan(), 0)).toBe(
      "Benchmark b1: 24 trials (8 cases x 3 repeats x 1 arm)\nResults folder: C:\\runs\\b1",
    );
  });

  it("says when the skill is injected into the trials", () => {
    expect(formatProgress(plan({ activationMode: "forced" }), 0)).toBe(
      "Benchmark b1: 24 trials (8 cases x 3 repeats x 1 arm)\nThe skill is injected into every trial that is offered it, before the case prompt (--activation forced)\nResults folder: C:\\runs\\b1",
    );
  });

  it("names the grader model and its extra sessions when rubric criteria are graded", () => {
    expect(formatProgress(plan({ graderSessions: 6, graderModel: "gpt-x" }), 0)).toBe(
      "Benchmark b1: 24 trials (8 cases x 3 repeats x 1 arm)\nRubric criteria are graded by gpt-x, in up to 6 more sessions\nResults folder: C:\\runs\\b1",
    );
  });

  it("names the comparator and its extra sessions when the outputs are compared blind", () => {
    expect(formatProgress(plan({ comparisonSessions: 4, graderModel: "gpt-x" }), 0)).toBe(
      "Benchmark b1: 24 trials (8 cases x 3 repeats x 1 arm)\nThe two arms' outputs are compared blind by gpt-x, in up to 4 more sessions\nResults folder: C:\\runs\\b1",
    );
    expect(
      formatProgress(plan({ graderSessions: 6, comparisonSessions: 4, graderModel: "gpt-x" }), 0),
    ).toContain("in up to 6 more sessions\nThe two arms' outputs are compared blind by gpt-x");
  });

  it("announces the comparisons once, then counts each as it finishes", () => {
    const start = (index: number) =>
      formatProgress({ type: "compare-start", index, total: 3, evalId: "e", trial: 1 }, 0);
    expect(start(1)).toBe("Comparing 3 pairs of outputs blind, after the trials");
    expect(start(2)).toBeNull();

    const compared = (preferred: Arm | "tie" | null) =>
      formatProgress(
        {
          type: "compare-done",
          index: 2,
          total: 12,
          evalId: "exec-1",
          trial: 2,
          preferred,
          wallTimeMs: 3_100,
        },
        1,
      );
    expect(compared("with_skill")).toBe(
      "[ 1/12] blind comparison, exec-1, trial 2: with skill preferred (3.1 s)",
    );
    expect(compared("previous_skill")).toContain(": previous version preferred (");
    expect(compared("tie")).toContain(": a tie (");
    expect(compared(null)).toContain(": no usable answer (the report says why) (");
  });

  it("counts one of anything in the singular", () => {
    const line = formatProgress(
      plan({ total: 2, cases: 1, repeats: 1, arms: ["with_skill", "without_skill"] }),
      0,
    );
    expect(line).toContain("2 trials (1 case x 1 repeat x 2 arms)");
    expect(
      formatProgress(plan({ total: 1, arms: ["with_skill"], cases: 1, repeats: 1 }), 0),
    ).toContain("1 trial (1 case x 1 repeat x 1 arm)");
  });

  it("says nothing when a trial starts", () => {
    expect(
      formatProgress(
        { type: "trial-start", index: 1, total: 4, evalId: "t-pos", arm: "with_skill", trial: 1 },
        0,
      ),
    ).toBeNull();
  });

  it("numbers the line by how many trials are finished, not by the trial's place in the plan", () => {
    expect(formatProgress(done({ index: 9, total: 12 }), 2)).toMatch(/^\[ 2\/12\] t-pos, /);
  });

  it("pads the counter to the width of the total", () => {
    expect(formatProgress(done({ total: 5 }), 3)).toMatch(/^\[3\/5\] /);
    expect(formatProgress(done({ total: 100 }), 7)).toMatch(/^\[ {2}7\/100\] /);
  });

  it("names the case, the arm, the trial and the time", () => {
    expect(formatProgress(done({ arm: "without_skill", evalId: "exec-1", trial: 3 }), 1)).toBe(
      "[ 1/12] exec-1, without skill, trial 3: skill invoked, as it should be (9.3 s)",
    );
  });

  it.each([
    ["with_skill", "new version"],
    ["previous_skill", "previous version"],
  ] as const)("labels %s in progress for a previous-version evaluation", (arm, label) => {
    const event = done({ arm, evalId: "exec-1", outcome: null, passed: true });
    expect(formatProgress(event, 1, ["with_skill", "previous_skill"])).toBe(
      `[ 1/12] exec-1, ${label}, trial 2: passed every check (9.3 s)`,
    );
  });

  it.each<[TriggerOutcome, string]>([
    ["TP", "skill invoked, as it should be"],
    ["TN", "skill not invoked, as it should be"],
    ["FN", "skill NOT invoked, but it should have been"],
    ["FP", "skill invoked, but it should not have been"],
    ["forced", "skill forced on, so this does not measure discovery"],
    ["invalid", "not scored"],
  ])("describes a trigger trial whose outcome is %s", (outcome, text) => {
    expect(formatProgress(done({ outcome }), 1)).toContain(`: ${text} (`);
  });

  it.each([
    [true, "passed every check"],
    [false, "failed a check"],
    [null, "recorded, not graded"],
  ] as const)("describes an execution trial whose checks gave %s", (passed, text) => {
    expect(formatProgress(done({ outcome: null, passed }), 1)).toContain(`: ${text} (`);
  });

  it("says a trial was not scored, and why when the status says it", () => {
    const line = (status: TrialDone["status"]) =>
      formatProgress(done({ valid: false, outcome: null, status }), 1);
    expect(line("completed")).toContain(": not scored (the report says why) (");
    expect(line("timed_out")).toContain(": not scored (timed out) (");
    expect(line("cancelled")).toContain(": not scored (cancelled) (");
    expect(line("failed")).toContain(": not scored (failed) (");
    expect(line("blocked")).toContain(": not scored (blocked) (");
  });

  it("does not let an outcome describe a trial that was not valid", () => {
    expect(formatProgress(done({ valid: false, outcome: "TP", status: "failed" }), 1)).toContain(
      "not scored (failed)",
    );
  });
});

describe("openCommandFor", () => {
  it("gives the path to explorer.exe as one argument on Windows, so no shell reads it", () => {
    const target = "C:\\runs & more\\100%\\review.html";
    expect(openCommandFor("win32", target)).toEqual({ command: "explorer.exe", args: [target] });
  });

  it("uses open on macOS and xdg-open elsewhere", () => {
    expect(openCommandFor("darwin", "/r/review.html")).toEqual({
      command: "open",
      args: ["/r/review.html"],
    });
    for (const platform of ["linux", "freebsd"] as const) {
      expect(openCommandFor(platform, "/r/review.html")).toEqual({
        command: "xdg-open",
        args: ["/r/review.html"],
      });
    }
  });
});

describe("openInDefaultApp", () => {
  // Windows has no xdg-open, so this is a program that cannot be started.
  it.runIf(process.platform === "win32")(
    "reports a program that is not installed as an environment problem, and does not crash",
    async () => {
      const error = await openInDefaultApp("linux", "review.html").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SkillforgeError);
      expect(error).toMatchObject({ code: "ENVIRONMENT" });
      expect((error as SkillforgeError).message).toContain("Could not open review.html");
    },
  );
});
