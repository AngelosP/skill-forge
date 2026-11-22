import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { initializeBenchmark, trialPaths, writeTrialArtifacts } from "../../src/evals/artifacts.ts";
import { finalizeBenchmark } from "../../src/reporting/benchmark.ts";
import { renderConsole } from "../../src/reporting/console.ts";
import type { TriggerOutcome } from "../../src/schemas/run.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import { makeProject } from "../support/project.ts";
import { makeManifest, planOf, triggerTrial } from "../support/records.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

type ArmOutcomes = Record<"positive" | "negative", TriggerOutcome[]>;
type VersionOutcomes = Record<"with_skill" | "previous_skill", ArmOutcomes>;
const regression: VersionOutcomes = {
  with_skill: { positive: ["TP", "FN", "FN"], negative: ["FP", "invalid", "TN"] },
  previous_skill: { positive: ["TP", "forced", "TP"], negative: ["TN", "TN", "FP"] },
};

/** Rebuild from recorded artifacts, independently of the CLI, planner and runtime. */
async function reportVersions(overrides: Partial<VersionOutcomes> = {}) {
  const outcomes = { ...regression, ...overrides };
  const project = await makeProject(temp);
  const previous = path.join(project.root, "previous", project.skill.name);
  await writeTree(previous, {
    "SKILL.md": `${await readFile(project.skill.skillMdPath, "utf8")}\nPrevious instructions.\n`,
  });
  const arms = ["with_skill", "previous_skill"] as const;
  const {
    benchmarkId,
    skill: _skill,
    suite: _suite,
    schemaVersion: _v,
    ...settings
  } = makeManifest({
    kind: "trigger",
    arms: [...arms],
    repeats: 3,
    plan: planOf(project.suite.triggerCases, arms, 3),
  });
  const { dir, manifest } = await initializeBenchmark({
    baseDir: project.base,
    makeId: () => benchmarkId,
    skill: project.skill,
    suite: project.suite,
    baseline: { skill: await loadSkill(previous), storeSnapshotId: null },
    settings,
  });
  for (const { arm, evalId, trial } of manifest.plan) {
    const candidate = arm === "with_skill";
    const paths = trialPaths(dir, evalId, arm, trial);
    const expected = evalId === "t-pos";
    const outcome =
      outcomes[candidate ? "with_skill" : "previous_skill"][expected ? "positive" : "negative"][
        trial - 1
      ];
    if (outcome === undefined) continue;
    const { run, grading } = triggerTrial({
      evalId,
      trial,
      expected,
      outcome,
      run: {
        arm,
        eventsFile: paths.eventsRelative,
        skillSha256: (candidate ? manifest.skill : manifest.baseline)?.snapshotSha256 ?? null,
        skillFilesRead: outcome === "TP" || outcome === "invalid" ? ["SKILL.md"] : [],
        deletedFixtureFiles: candidate && outcome === "FP" ? ["data.csv"] : [],
        ...(outcome === "invalid"
          ? {
              status: "completed",
              activation: { verdict: "invoked", reason: "The model invoked the skill." },
              isolation: { snapshotUnchanged: false, sourceFixtureUnchanged: null },
              invalidReasons: [
                `the ${candidate ? "candidate" : "baseline"} snapshot changed while the trial ran`,
              ],
            }
          : {}),
      },
    });
    await writeTrialArtifacts(paths, { record: run, grading, events: "", transcript: "" });
  }
  const { summary, notes, files } = await finalizeBenchmark(dir);
  expect(notes.warnings).toEqual([]);
  const json = JSON.parse(await readFile(files.json, "utf8"));
  const text = [
    renderConsole(summary, { notes }),
    await readFile(files.markdown, "utf8"),
    await readFile(files.html, "utf8"),
  ] as const;
  return { json, text };
}

// Compare the visible cells, not console padding, Markdown delimiters or HTML tags.
function cells(section: string): string {
  return section.replace(/<[^>]+>|[|`]/g, " ").replace(/\s+/g, " ");
}

it("reports a new version that misses positives and fires on negatives without pooling either arm", async () => {
  const { json, text } = await reportVersions();
  expect(json.execution).toBeNull();
  expect(json.trigger).toMatchObject({
    trials: 6,
    graded: 5,
    forced: 0,
    invalid: 1,
    invalidByStatus: { completed: 1 },
    confusion: { TP: 1, FN: 2, FP: 1, TN: 1 },
    metrics: { precision: 0.5, recall: 1 / 3, specificity: 0.5, f1: 0.4 },
    cases: [
      { caseId: "t-pos", invoked: 1, notInvoked: 2, invocationRate: 1 / 3 },
      { caseId: "t-neg", invoked: 1, invalid: 1, invocationRate: 0.5 },
    ],
    previous_skill: {
      trials: 6,
      graded: 5,
      forced: 1,
      invalid: 0,
      invalidByStatus: {},
      confusion: { TP: 2, FN: 0, FP: 1, TN: 2 },
      metrics: { precision: 2 / 3, recall: 1, specificity: 2 / 3, f1: 0.8 },
      cases: [
        { caseId: "t-pos", invoked: 2, forced: 1, invocationRate: 1 },
        { caseId: "t-neg", invoked: 1, notInvoked: 2, invocationRate: 1 / 3 },
      ],
    },
  });
  for (const report of text) {
    const start = report.indexOf("Trigger results: New version");
    const next = report.indexOf("Trigger results: Previous version");
    expect(start).toBeGreaterThan(-1);
    expect(next).toBeGreaterThan(start);
    const candidate = cells(report.slice(start, next));
    const previous = cells(report.slice(next));
    expect(candidate).toMatch(/precision 50%.*recall 33%.*specificity 50%.*F1 40%/i);
    expect(previous).toMatch(/precision 67%.*recall 100%.*specificity 67%.*F1 80%/i);
    expect(candidate).toMatch(/TP 1.*FN 2.*FP 1.*TN 1/);
    expect(previous).toMatch(/TP 2.*FN 0.*FP 1.*TN 2/);
    expect(candidate).toContain("t-pos yes 1 2 0 0");
    expect(candidate).toContain("t-neg no 1 1 0 1");
    expect(previous).toContain("t-pos yes 2 0 1 0");
    expect(previous).toContain("t-neg no 1 2 0 0");
    expect(report).toContain("New version: In all 6 trials");
    expect(report).toContain(
      "Previous version: Across 6 valid trials: invoked in 3, not invoked in 2, injected (forced) in 1",
    );
    expect(report).toContain(
      "Previous version: 2 of 4 trials that used the skill also read a file",
    );
    expect(report).toContain("Not measured: a trigger test checks activation");
    expect(report).toContain(
      "New version: recall 33% (1/3 positive trials), specificity 50% (1/2 negative trials). Previous version: recall 100% (2/2 positive trials), specificity 67% (2/3 negative trials).",
    );
    expect(report).toMatch(
      /1 fixture file deleted\. Previous version: [^\n<]*no fixture file deleted\./,
    );
    expect(report).not.toContain("a trigger test has no baseline arm");
  }
});

it("keeps the planned previous version visible when none of its trials finished", async () => {
  const { json, text } = await reportVersions({ previous_skill: { positive: [], negative: [] } });
  expect(json.status).toBe("incomplete");
  expect(json.progress).toEqual({ planned: 12, recorded: 6, missing: 6 });
  expect(json.trigger.previous_skill).toMatchObject({
    progress: { planned: 6, recorded: 0, missing: 6 },
    trials: 0,
    graded: 0,
    forced: 0,
    invalid: 0,
    confusion: { TP: 0, FN: 0, FP: 0, TN: 0 },
    metrics: { recall: null, precision: null, specificity: null, f1: null },
    cases: [
      { caseId: "t-pos", trials: 0, invocationRate: null, consistency: "no_data" },
      { caseId: "t-neg", trials: 0, invocationRate: null, consistency: "no_data" },
    ],
  });

  for (const report of text) {
    expect(report).toContain("Trigger results: Previous version");
    expect(report).toContain("6 of 6 planned slots have no result");
    expect(report).toContain(
      "New version: 1 of 2 trials that used the skill also read a file from its folder. Previous version: No trials recorded.",
    );
    expect(report).toContain(
      "Previous version: recall n/a (0/0 positive trials), specificity n/a (0/0 negative trials).",
    );
    expect(report).toContain("Previous version: No graded trial expected the skill to fire");
    expect(report).not.toContain("New version: No graded trial expected the skill to fire");
  }
});

it("distinguishes no valid resource evidence from non-use in valid recorded trials", async () => {
  const { text } = await reportVersions({
    with_skill: { positive: ["invalid"], negative: ["invalid"] },
    previous_skill: { positive: ["invalid", "FN"], negative: ["TN"] },
  });
  for (const report of text) {
    const answers = report.match(/New version: [^<|\n]*? Previous version: [^<|\n]*/g);
    expect(answers).toContainEqual(
      expect.stringContaining(
        "New version: No valid trials to judge resource use. Previous version: No valid trial used the skill",
      ),
    );
  }
});

it("explains an undefined F1 with false positives but no graded positive trials", async () => {
  const {
    json,
    text: [, markdown, html],
  } = await reportVersions({ previous_skill: { positive: ["forced"], negative: ["FP"] } });
  expect(json.trigger.previous_skill.metrics.f1).toBeNull();
  for (const report of [markdown, html]) {
    const previous = cells(report.slice(report.indexOf("Trigger results: Previous version")));
    expect(previous.match(/F1 n\/a (.{0,60})/)?.[1]).toMatch(/^no graded positive trials/i);
  }
});
