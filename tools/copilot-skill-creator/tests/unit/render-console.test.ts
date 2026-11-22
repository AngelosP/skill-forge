import { describe, expect, it } from "vitest";
import { buildAxes } from "../../src/reporting/axes.ts";
import { renderConsole } from "../../src/reporting/console.ts";
import { oneLine } from "../../src/utils/text.ts";
import {
  canary,
  evalInput,
  forcedAndInvalidTriggerInput,
  hostile,
  KINDS,
  marked,
  marker,
  previousVersionInput,
  previousVersionWithInvalidTrialInput,
  type RenderInput,
  sneaky,
  summarizeAgain,
  triggerInput,
  UNSAFE_CHARACTERS,
} from "../support/render-input.ts";

const FILES = { json: "/run/benchmark.json", markdown: "/run/report.md", html: "/run/review.html" };

function show(input: RenderInput, summary = input.summary, files?: typeof FILES): string {
  return renderConsole(summary, { notes: input.notes, ...(files ? { files } : {}) });
}

const QUESTIONS = "Six separate questions (not combined into one score)";
const INVALID = "Invalid trials (not scored, and not counted as failures of the skill)";

/** The lines that start in the first column: the title, then each heading. */
const topLevel = (text: string) =>
  text.split("\n").filter((line) => line !== "" && !line.startsWith(" "));

/** The lines under a heading, up to the next one, with the blank lines inside the section. */
function linesUnder(text: string, heading: string): string[] {
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`The report has no "${heading}"`);
  const found: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== "" && !line.startsWith(" ")) break;
    found.push(line);
  }
  while (found.at(-1) === "") found.pop();
  return found;
}

/** Columns are separated by two spaces or more; a cell holds single spaces only. A blank line has none. */
const cellsOf = (line: string) => (line.trim() === "" ? [] : line.trim().split(/ {2,}/));

const rowsUnder = (text: string, heading: string) => linesUnder(text, heading).map(cellsOf);

/** What each line of the key and value block under the title says. */
const headerOf = (text: string) => text.split("\n").slice(1, 7).map(cellsOf);

/** Where each cell of a line starts. */
const startsOf = (line: string) => [...line.matchAll(/\S+(?: \S+)*/g)].map((cell) => cell.index);

/** The empty line, or how far a line is indented: the shape of the output, whatever it says. */
const shapeOf = (text: string) =>
  text.split("\n").map((line) => (line === "" ? -1 : line.length - line.trimStart().length));

describe("an evaluation printed for the terminal", () => {
  const input = evalInput();
  const text = show(input);

  it("has its sections in a fixed order, and ends with how to read the numbers", () => {
    expect(topLevel(text)).toEqual([
      "Skillforge a/b evaluation: demo-skill",
      "Read this first",
      "Evaluation results",
      INVALID,
      QUESTIONS,
      input.summary.statisticsNote,
    ]);
  });

  it("says what ran", () => {
    expect(headerOf(text)).toEqual([
      ["benchmark", "2026-11-15-demo-skill-abc123"],
      ["model", "claude-haiku-4.5"],
      ["runtime", "SDK 1.0.34, runtime 1.0.112"],
      ["settings", "3 repeats, concurrency 1, timeout 180.0 s, seed 7"],
      ["trials", "6 of 6 trials recorded"],
      ["cost", "1.98 premium requests (reported by 6 of 6 trials)"],
    ]);
  });

  it("says when the skill was injected into the trials", () => {
    const settings = { ...input.summary.settings, activationMode: "forced" as const };
    expect(headerOf(show(input, { ...input.summary, settings }))[3]).toEqual([
      "settings",
      "3 repeats, concurrency 1, timeout 180.0 s, seed 7, activation forced",
    ]);
  });

  it("marks each caveat as a warning or a note, then what reading the folder turned up", () => {
    expect(linesUnder(text, "Read this first")).toEqual([
      ...input.summary.caveats.map((c) => `  ${c.severity === "warning" ? "!" : "-"} ${c.message}`),
      "  ! stock-report/with_skill/trial-004 started but never finished",
      "  - A trial folder had an unexpected extra file.",
    ]);
    expect(input.summary.caveats.map((c) => c.severity)).toEqual([
      "warning",
      "warning",
      "warning",
      "info",
    ]);
  });

  it("shows the two arms side by side, and the difference with its sign", () => {
    expect(rowsUnder(text, "Evaluation results")).toEqual([
      ["WITH SKILL", "WITHOUT SKILL"],
      ["scored", "2", "3"],
      ["invalid", "1", "0"],
      ["passed every check", "2/2 (100%)", "0/3 (0%)"],
      ["mean share of checks passed", "100%", "50%"],
      ["mean wall time", "10.0 s", "10.0 s"],
      ["mean tokens", "1,200", "1,200"],
      ["premium requests", "0.99", "0.99"],
      [],
      ["pass rate difference (with minus without): +100 pp"],
      ["paired comparisons: 2; only the skill passed 2, only the baseline 0, both 0, neither 0"],
      [],
      ["CASE", "WITH SKILL", "WITHOUT SKILL", "DIFFERENCE"],
      ["stock-report", "2/2 (100%)", "0/3 (0%)", "+100 pp"],
    ]);
  });

  it("lists the invalid trial apart, with the reason it was left out", () => {
    expect(rowsUnder(text, INVALID)).toEqual([
      ["stock-report with_skill #3 [timed_out]: the run ended as timed_out"],
    ]);
  });

  it("answers the six questions as the summary words them", () => {
    const axes = buildAxes(input.summary);
    expect(axes).toHaveLength(6);
    expect(linesUnder(text, QUESTIONS)).toEqual(
      axes.flatMap((axis) => [`  ${axis.question}`, `    ${axis.answer}`]),
    );
  });

  it("aligns every column, whatever the text in it", () => {
    for (const kind of [undefined, hostile]) {
      const lines = linesUnder(show(evalInput(kind)), "Evaluation results");
      const [header, ...rows] = lines.slice(0, 8).map(startsOf);
      expect(rows).toHaveLength(7);
      for (const row of rows) expect(row.slice(-2)).toEqual(header);
      const at = lines.findIndex((line) => line.trim().startsWith("CASE"));
      const cases = lines.slice(at).map(startsOf);
      expect(new Set(cases.map((starts) => starts.join(","))).size).toBe(1);
    }
  });
});

describe("a previous-version evaluation printed for the terminal", () => {
  it("shows both labelled rates, their difference, and what happened in the pairs", () => {
    const text = show(previousVersionInput());
    const rows = rowsUnder(text, "Evaluation results");
    expect(rows[0]).toEqual(["NEW VERSION", "PREVIOUS VERSION"]);
    expect(rows).toContainEqual(["passed every check", "3/5 (60%)", "2/5 (40%)"]);
    expect(rows).toContainEqual(["stock-report", "3/5 (60%)", "2/5 (40%)", "+20 pp"]);
    expect(rows).toContainEqual(["pass rate difference (new minus previous): +20 pp"]);
    expect(rows).toContainEqual([
      "paired comparisons: 5; only the new version passed 2, only the previous version passed 1, both passed 1, neither passed 1",
    ]);
    expect(text).toContain("Did the new version beat the previous version?");
    expect(text).not.toContain("WITHOUT SKILL");
    expect(linesUnder(text, "Evaluation results")).toContain(
      "  checks that failed with the new version (trials failed/trials scored)",
    );
  });

  it("labels an invalid reference trial as the previous version and gives its reason", () => {
    const text = show(previousVersionWithInvalidTrialInput());
    expect(linesUnder(text, INVALID)).toEqual([
      '  stock-report Previous version #2 [completed]: an unexpected skill "other-skill" was activated (<sandbox>/other-skill/SKILL.md)',
    ]);
  });

  it("identifies the baseline with its short hash and the store id when present", () => {
    expect(headerOf(show(previousVersionInput()))).toContainEqual([
      "baseline",
      "demo-skill, store snapshot demo-skill-20261114-abcd, snapshot sha256 cccccccccccc",
    ]);
    expect(headerOf(show(previousVersionInput(undefined, null)))).toContainEqual([
      "baseline",
      "demo-skill, snapshot sha256 cccccccccccc",
    ]);
  });
});

describe("a trigger test printed for the terminal", () => {
  const input = triggerInput();
  const text = show(input);

  it("has its sections in a fixed order, with no evaluation results", () => {
    expect(topLevel(text)).toEqual([
      "Skillforge trigger test: demo-skill",
      "Read this first",
      "Trigger results",
      "Activation observations",
      QUESTIONS,
      input.summary.statisticsNote,
    ]);
  });

  it("says what ran", () => {
    expect(headerOf(text)).toEqual([
      ["benchmark", "2026-11-15-demo-skill-abc123"],
      ["model", "claude-haiku-4.5"],
      ["runtime", "SDK 1.0.34, runtime 1.0.112"],
      ["settings", "2 repeats, concurrency 1, timeout 180.0 s, seed 7"],
      ["trials", "4 of 4 trials recorded"],
      ["cost", "1.32 premium requests (reported by 4 of 4 trials)"],
    ]);
  });

  it("raises the notes about few repeats and few cases", () => {
    expect(linesUnder(text, "Read this first")).toEqual(
      input.summary.caveats.map((c) => `  - ${c.message}`),
    );
    expect(input.summary.caveats.map((c) => c.code)).toEqual(["LOW_REPEATS", "FEW_TRIGGER_CASES"]);
  });

  it("shows the metrics, the matrix, and how each case went", () => {
    expect(rowsUnder(text, "Trigger results")).toEqual([
      ["precision 100%", "recall 50%", "specificity 100%", "F1 67%"],
      ["TP 1", "FN 1", "FP 0", "TN 2", "(forced 0 and invalid 0 are not in the matrix)"],
      ["A trial counts as invoked only when the model's first tool call loaded the skill."],
      [],
      ["CASE", "SHOULD", "INVOKED", "NOT", "FORCED", "INVALID", "PATTERN"],
      ["asks-for-report", "yes", "1", "1", "0", "0", "mixed"],
      ["unrelated", "no", "0", "2", "0", "0", "never"],
    ]);
  });

  it("says plainly that the task and baseline questions were not measured", () => {
    const answers = linesUnder(text, QUESTIONS).filter((line) => line.startsWith("    "));
    expect(answers[3]).toBe(
      "    Not measured: a trigger test checks activation, not whether the task was done.",
    );
    expect(answers[4]).toBe("    Not measured: a trigger test has no baseline arm.");
  });

  it("aligns every column, whatever the text in it", () => {
    for (const kind of [undefined, hostile]) {
      const lines = linesUnder(show(triggerInput(kind)), "Trigger results");
      const at = lines.findIndex((line) => line.trim().startsWith("CASE"));
      const starts = lines.slice(at).map(startsOf);
      expect(new Set(starts.map((cells) => cells.join(","))).size).toBe(1);
    }
  });
});

describe("the checks that failed with the skill", () => {
  const HEADING = "  checks that failed with the skill (trials failed/trials scored)";
  const input = evalInput(undefined, { skillFails: true });

  it("names each failed check and how many scored trials failed it, under the case table", () => {
    expect(linesUnder(show(input), "Evaluation results").slice(-5)).toEqual([
      "  CASE          WITH SKILL  WITHOUT SKILL  DIFFERENCE",
      "  stock-report  0/2 (0%)    0/3 (0%)       0 pp",
      "",
      HEADING,
      "    stock-report: has-report (2/2)",
    ]);
  });

  it("shows how many checks passed on average, so a near miss is not read as no effect", () => {
    const rows = Object.fromEntries(
      rowsUnder(show(input), "Evaluation results").map(([label = "", ...cells]) => [label, cells]),
    );
    expect(rows["passed every check"]).toEqual(["0/2 (0%)", "0/3 (0%)"]);
    expect(rows["mean share of checks passed"]).toEqual(["50%", "50%"]);
  });

  it("is left out when the skill passed every check", () => {
    expect(show(evalInput())).not.toContain("checks that failed");
  });

  it("is left out when the baseline did not run, and names the checks of the skill arm alone", () => {
    const text = show(evalInput(undefined, { skillFails: true, arms: ["with_skill"] }));
    expect(linesUnder(text, "Evaluation results").slice(-2)).toEqual([
      HEADING,
      "    stock-report: has-report (2/2)",
    ]);
  });

  it("prints the check as the words it holds, on one line, whatever the text says", () => {
    const expected = shapeOf(show(input));
    const marks = show(evalInput(sneaky, { skillFails: true }));
    expect(shapeOf(marks)).toEqual(expected);
    expect(shapeOf(show(evalInput(hostile, { skillFails: true })))).toEqual(expected);
    expect(marks).toContain("checkId\\u{1b}[31m\\u{202e}\\u{7}\\u{85}end (2/2)");
    expect(UNSAFE_CHARACTERS.test(marks)).toBe(false);
    const long = (label: string) => `${label} ${"_".repeat(10_000)}`;
    const lines = show(evalInput(long, { skillFails: true })).split("\n");
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(1000);
  });
});

describe("rubric criteria graded by a model", () => {
  const text = show(evalInput(undefined, { modelGraded: true }));

  it("names the grader and what its sessions cost, under the trials' cost", () => {
    const header = text.split("\n").slice(1, 8).map(cellsOf);
    expect(header.slice(-2)).toEqual([
      ["cost", "1.98 premium requests (reported by 6 of 6 trials)"],
      [
        "grading",
        "gpt-5-mini: 5 grading sessions, 5 with a usable verdict; 1.65 premium requests (reported by 5 of 5 sessions), not counted in the trials' cost",
      ],
    ]);
    expect(linesUnder(text, "Read this first")).toContainEqual(
      expect.stringMatching(/^ {2}- 5 rubric verdicts were given by gpt-5-mini, not checked/),
    );
  });

  it("marks a failed rubric criterion as model-graded", () => {
    expect(linesUnder(text, "Evaluation results").at(-1)).toBe(
      "    stock-report: clear-summary (model-graded, 1/2)",
    );
  });

  it("adds no grading line when nothing was graded by a model", () => {
    expect(show(evalInput())).not.toMatch(/^ {2}grading /m);
  });
});

describe("the two arms' outputs compared blind", () => {
  const BLIND = "Blind comparison (an estimate; it does not change pass or fail)";
  const text = show(evalInput(undefined, { blindCompared: true }));

  it("names the comparator and what its sessions cost, under the trials' cost", () => {
    const header = text.split("\n").slice(1, 8).map(cellsOf);
    expect(header.slice(-2)).toEqual([
      ["cost", "1.98 premium requests (reported by 6 of 6 trials)"],
      [
        "blind comparison",
        "gpt-5-mini: 2 pairs scored in both arms: 1 compared, 1 with no usable answer; 2 comparison sessions, 0.66 premium requests (reported by 2 of 2 sessions), not counted in the trials' cost",
      ],
    ]);
    expect(linesUnder(text, "Read this first")).toContainEqual(
      "  - 1 pair of outputs was compared blind by gpt-5-mini, which preferred the output with the skill in 1, the one without in 0, and called it a tie in 0. A blind comparison is an estimate and does not change pass or fail: the comparator saw the two outputs only as A and B, in a seeded order, but it can be wrong, and it may guess. 1 comparison gave no usable answer.",
    );
  });

  it("counts what the comparator preferred, in total and by case, after the evaluation results", () => {
    const sections = topLevel(text);
    expect(sections.indexOf(BLIND)).toBe(sections.indexOf("Evaluation results") + 1);
    expect(rowsUnder(text, BLIND)).toEqual([
      ["gpt-5-mini preferred: with skill 1, without skill 0, tie 0; no usable answer 1"],
      [],
      ["CASE", "WITH SKILL", "WITHOUT SKILL", "TIE", "NO ANSWER"],
      ["stock-report", "1", "0", "0", "1"],
    ]);
  });

  it("names the earlier version where the baseline is one", () => {
    const input = evalInput(undefined, {
      blindCompared: true,
      clean: true,
      arms: ["with_skill", "previous_skill"],
    });
    expect(rowsUnder(show(input), BLIND)).toEqual([
      ["gpt-5-mini preferred: with skill 1, previous version 0, tie 1; no usable answer 1"],
      [],
      ["CASE", "WITH SKILL", "PREVIOUS VERSION", "TIE", "NO ANSWER"],
      ["stock-report", "1", "0", "1", "1"],
    ]);
  });

  it("shows a comparison that gave no usable answer, and leaves out the section when none was recorded", () => {
    const input = evalInput(undefined, { blindCompared: true });
    const failed = input.comparisons.filter((c) => c.preferred === null);
    const unusable = summarizeAgain({ ...input, comparisons: failed }, input.trials);
    expect(rowsUnder(show(input, unusable), BLIND)[0]).toEqual([
      "gpt-5-mini preferred: with skill 0, without skill 0, tie 0; no usable answer 1",
    ]);

    const none = summarizeAgain({ ...input, comparisons: [] }, input.trials);
    const output = show(input, none);
    expect(topLevel(output)).not.toContain(BLIND);
    expect(output.split("\n").slice(1, 8).map(cellsOf).at(-1)).toEqual([
      "blind comparison",
      "gpt-5-mini: 2 pairs scored in both arms: 0 compared, 2 not compared; no comparison session ran",
    ]);
    expect(linesUnder(output, "Read this first")).toContainEqual(
      "  - No pair of outputs was compared blind by gpt-5-mini. 2 pairs scored in both arms were not compared: the run stopped first, or their outputs could not be gathered.",
    );
  });

  it("adds no comparison line or section when nothing was compared blind", () => {
    const plain = show(evalInput());
    expect(plain).not.toMatch(/^ {2}blind comparison /m);
    expect(topLevel(plain)).not.toContain(BLIND);
  });
});

describe("reports that need a caution", () => {
  it("says an incomplete benchmark is incomplete, and counts only the trials that exist", () => {
    const input = evalInput();
    const text = show(input, summarizeAgain(input, input.trials.slice(0, 4)));
    expect(headerOf(text)[4]).toEqual(["trials", "INCOMPLETE: 4 of 6 trials recorded"]);
    expect(linesUnder(text, "Read this first")[0]).toBe(
      "  ! Incomplete: 4 of 6 planned trials have results. The numbers below cover only those.",
    );
    expect(topLevel(text)).not.toContain(INVALID);
  });

  it("does not compare with a baseline that did not run", () => {
    const text = show(evalInput(undefined, { arms: ["with_skill"] }));
    expect(text).not.toContain("pass rate difference");
    expect(text).not.toContain("paired comparisons");
    expect(rowsUnder(text, "Evaluation results")).toEqual([
      ["WITH SKILL", "WITHOUT SKILL"],
      ["scored", "2", "-"],
      ["invalid", "1", "-"],
      ["passed every check", "2/2 (100%)", "-"],
      ["mean share of checks passed", "100%", "-"],
      ["mean wall time", "10.0 s", "-"],
      ["mean tokens", "1,200", "-"],
      ["premium requests", "0.99", "-"],
      [],
      ["CASE", "WITH SKILL", "WITHOUT SKILL", "DIFFERENCE"],
      ["stock-report", "2/2 (100%)", "-", "n/a"],
    ]);
    expect(linesUnder(text, QUESTIONS)[9]).toBe(
      "    Not measured: no without-skill baseline was run.",
    );
  });

  it("raises no caveat and lists no invalid trial for a clean run", () => {
    const text = show(evalInput(undefined, { clean: true }));
    expect(topLevel(text)).toEqual([
      "Skillforge a/b evaluation: demo-skill",
      "Evaluation results",
      QUESTIONS,
      evalInput().summary.statisticsNote,
    ]);
  });

  it("says when the runtime reported no tokens or premium requests, instead of showing zero", () => {
    const text = show(evalInput(undefined, { clean: true, unreported: true }));
    expect(headerOf(text)[5]).toEqual(["cost", "not reported by the runtime"]);
    const rows = Object.fromEntries(
      rowsUnder(text, "Evaluation results").map(([label = "", ...cells]) => [label, cells]),
    );
    expect(rows["mean tokens"]).toEqual(["n/a", "n/a"]);
    expect(rows["premium requests"]).toEqual(["not reported", "not reported"]);
  });

  it("counts forced and invalid trials apart from the matrix, and says when a case has no data", () => {
    const input = forcedAndInvalidTriggerInput();
    expect(input.summary.caveats.map((c) => c.code)).toEqual([
      "INVALID_TRIALS",
      "LOW_REPEATS",
      "FORCED_TRIALS",
      "FEW_TRIGGER_CASES",
      "NO_POSITIVE_TRIGGER_TRIALS",
    ]);
    const text = show(input);
    expect(linesUnder(text, "Read this first").map((line) => line.slice(2, 3))).toEqual([
      "!",
      "-",
      "!",
      "-",
      "!",
    ]);
    expect(rowsUnder(text, "Trigger results")).toEqual([
      ["precision 0%", "recall n/a", "specificity 0%", "F1 n/a"],
      ["TP 0", "FN 0", "FP 1", "TN 0", "(forced 2 and invalid 1 are not in the matrix)"],
      ["A trial counts as invoked only when the model's first tool call loaded the skill."],
      [],
      ["CASE", "SHOULD", "INVOKED", "NOT", "FORCED", "INVALID", "PATTERN"],
      ["asks-for-report", "yes", "0", "0", "2", "0", "no data"],
      ["unrelated", "no", "1", "0", "0", "1", "always"],
    ]);
    expect(rowsUnder(text, INVALID)).toEqual([
      ["unrelated with_skill #1 [timed_out]: the run ended as timed_out"],
    ]);
  });
});

describe("the layout", () => {
  for (const [name, make] of KINDS) {
    it(`${name}: starts each section after a blank line, and keeps the key and value block together`, () => {
      const lines = show(make()).split("\n");
      for (const [index, line] of lines.entries()) {
        if (index > 0 && line !== "" && !line.startsWith(" ")) {
          expect(lines[index - 1], `the line before "${line}"`).toBe("");
        }
      }
      const end = lines.indexOf("");
      expect(end).toBeGreaterThanOrEqual(7);
      expect(lines.slice(1, end).every((line) => /^ {2}\S/.test(line))).toBe(true);
    });
  }
});

describe("the report files", () => {
  it("are listed at the end, only when they were written", () => {
    const input = triggerInput();
    expect(topLevel(show(input))).not.toContain("Report");
    const text = show(input, input.summary, FILES);
    expect(topLevel(text).at(-1)).toBe("Report");
    expect(rowsUnder(text, "Report")).toEqual([
      ["open in a browser", "/run/review.html"],
      ["markdown", "/run/report.md"],
      ["data", "/run/benchmark.json"],
    ]);
  });

  it("make a control character in a path visible instead of printing it", () => {
    const input = evalInput();
    const text = show(input, input.summary, {
      json: "/run/\u001b[2Jbenchmark.json",
      markdown: "/run/\u001b[2Jreport.md",
      html: "/run/\u001b[2Jreview.html",
    });
    expect(UNSAFE_CHARACTERS.test(text)).toBe(false);
    expect(rowsUnder(text, "Report")).toEqual([
      ["open in a browser", "/run/\\u{1b}[2Jreview.html"],
      ["markdown", "/run/\\u{1b}[2Jreport.md"],
      ["data", "/run/\\u{1b}[2Jbenchmark.json"],
    ]);
  });
});

describe("untrusted text", () => {
  const EVALUATION_FIELDS = [
    "benchmarkId",
    "caseId",
    "interruptedFolder",
    "invalidReason",
    "model",
    "noteWarning",
    "runtimeVersion",
    "sdkVersion",
    "skillName",
  ];
  const TRIGGER_FIELDS = ["benchmarkId", "negativeId", "positiveId", "skillName"];

  const printed = (input: RenderInput) =>
    input.labels.filter((label) => show(input).includes(marker(label))).sort();

  it("is limited to the fields the terminal summary prints", () => {
    expect(evalInput(marked).labels.length).toBeGreaterThan(30);
    expect(printed(evalInput(marked))).toEqual(EVALUATION_FIELDS);
    expect(printed(triggerInput(marked))).toEqual(TRIGGER_FIELDS);
    // The comparator's reasoning and errors are left to the written reports.
    expect(printed(evalInput(marked, { blindCompared: true }))).toEqual(
      [...EVALUATION_FIELDS, "comparatorModel"].sort(),
    );
  });

  for (const [name, make] of KINDS) {
    it(`${name}: leaves the lines and their indentation as they are, whatever the text says`, () => {
      const expected = shapeOf(show(make()));
      expect(expected.length).toBeGreaterThan(30);
      for (const text of [hostile, sneaky]) {
        expect(shapeOf(show(make(text)))).toEqual(expected);
      }
    });

    it(`${name}: ends with one newline, with no trailing spaces or runs of blank lines`, () => {
      for (const text of [undefined, hostile, sneaky]) {
        const output = show(make(text), undefined, FILES);
        expect(output.endsWith("\n")).toBe(true);
        expect(output.endsWith("\n\n")).toBe(false);
        expect(output).not.toMatch(/[ \t]$/m);
        expect(output).not.toContain("\n\n\n");
      }
    });

    it(`${name}: never prints a control character or a text-direction override`, () => {
      const output = show(make(sneaky));
      const unsafe = output.split("\n").filter((line) => UNSAFE_CHARACTERS.test(line));
      expect(unsafe, "lines with a control character left in").toEqual([]);
      const unmarked = printed(make(marked)).filter(
        (label) => !output.includes(`${label}\\u{1b}[31m`),
      );
      expect(unmarked, "fields printed without being made safe").toEqual([]);
      expect(output).toContain("skillName\\u{1b}[31m\\u{202e}\\u{7}\\u{85}end");
    });

    it(`${name}: keeps every line short however long the text is`, () => {
      const long = (label: string) => `${label} ${"_".repeat(10_000)}`;
      const lines = show(make(long), undefined, FILES).split("\n");
      expect(Math.max(...lines.map((line) => line.length)), name).toBeLessThan(1000);
    });
  }

  it("is printed as the words it holds, on one line, cut at the field's limit", () => {
    const text = show(evalInput(hostile));
    expect(text).toContain(`benchmark  ${oneLine(canary("benchmarkId"), 120)}`);
    expect(text).toContain(`model      ${oneLine(canary("model"), 80)}`);
    expect(text).toContain(`- ${oneLine(canary("noteWarning"), 400)}`);
    expect(text).toContain(
      `! ${oneLine(canary("interruptedFolder"), 200)} started but never finished`,
    );
    expect(oneLine(canary("model"), 80).endsWith("…")).toBe(true);
  });
});

describe("the printed report is a pure function of its input", () => {
  it("gives the same text twice and leaves the summary and notes alone", () => {
    const input = evalInput(hostile);
    const before = JSON.stringify([input.summary, input.notes]);
    const first = show(input, input.summary, FILES);
    expect(show(input, input.summary, FILES)).toBe(first);
    expect(JSON.stringify([input.summary, input.notes])).toBe(before);
  });
});
