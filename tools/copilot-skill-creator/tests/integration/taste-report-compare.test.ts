import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.ts";
import { summarizeBenchmark } from "../../src/evals/analytics.ts";
import { type LoadedBenchmark, readBenchmark, trialPaths } from "../../src/evals/artifacts.ts";
import { executeBenchmark } from "../../src/evals/executor.ts";
import { parseFinalAnswer } from "../../src/evals/transcript.ts";
import { planAnthropicBenchmark } from "../../src/interop/anthropic-benchmark.ts";
import type { Arm } from "../../src/schemas/run.ts";
import type { Verdicts } from "../../src/schemas/verdicts.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { cliHarness } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { executeDeps, executeOptions, fakeRuntime, type Project } from "../support/project.ts";
import { makeTasteProject } from "../support/taste.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const OTHER_CASE = {
  id: "other",
  kind: "execution",
  prompt: "Create notes.txt with one line.",
  assertions: [{ id: "notes", type: "file-exists", path: "notes.txt" }],
};

type Verdict = "approved" | "rejected" | "pending";

/** The AI judge's free-text rationale, which may paraphrase private examples. */
const RATIONALE = "PRIVATE_RATIONALE_quotes the held-aside note";

const script =
  (contaminate = false): FakeScript =>
  async ({ prompt, options, writeWorkspaceFile, invokeSkill }) => {
    if (prompt.startsWith("Judge whether")) {
      await writeWorkspaceFile(
        "taste.json",
        JSON.stringify({ label: "liked", evidence: RATIONALE }),
      );
      return { finalAnswer: "Judged." };
    }
    if (prompt.startsWith("Create notes.txt")) {
      await writeWorkspaceFile("notes.txt", "one line");
      return { finalAnswer: "Notes written." };
    }
    if (contaminate && options.skillDirectories?.length === 0) invokeSkill("other-skill");
    await writeWorkspaceFile("report.json", '{"total":2}');
    return { finalAnswer: "Sorry it is late. I will check today." };
  };

async function humanRun(p: Project, contaminate = false): Promise<string> {
  const { runner } = fakeRuntime({ script: script(contaminate) });
  const result = await executeBenchmark(
    executeOptions(p, { tasteJudge: "human" }),
    executeDeps(p, runner),
  );
  return result.runDir;
}

/** An AI-judged run with no certainty record, so every judgment is unverified. */
async function unverifiedAiRun(p: Project): Promise<string> {
  const { runner } = fakeRuntime({ script: script() });
  const result = await executeBenchmark(
    executeOptions(p, { tasteJudge: "ai" }),
    executeDeps(p, runner),
  );
  return result.runDir;
}

/** Saves a verdict for every recorded output, as the review page does, taste case or not. */
async function saveVerdicts(
  p: Project,
  runDir: string,
  verdictOf: (evalId: string, arm: Arm) => Verdict,
  reversed = false,
): Promise<void> {
  const loaded = await readBenchmark(runDir);
  const outputs: Verdicts["outputs"] = [];
  for (const { run } of loaded.trials) {
    const paths = trialPaths(runDir, run.evalId, run.arm, run.trial);
    const answer = parseFinalAnswer(await readFile(paths.transcriptFile, "utf8"));
    outputs.push({
      evalId: run.evalId,
      arm: run.arm,
      trial: run.trial,
      answerSha256: answer === null ? null : sha256Hex(answer),
      verdict: verdictOf(run.evalId, run.arm),
    });
  }
  const record: Verdicts = {
    schemaVersion: 1,
    benchmarkId: loaded.manifest.benchmarkId,
    skill: {
      name: loaded.manifest.skill.name,
      snapshotSha256: loaded.manifest.skill.snapshotSha256,
    },
    savedAt: new Date().toISOString(),
    outputs: reversed ? outputs.reverse() : outputs,
  };
  const file = path.join(runDir, "incoming-verdicts.json");
  await writeFile(file, JSON.stringify(record));
  const h = cliHarness(p);
  expect(await main(["review", "load", runDir, "--from", file], h.ctx)).toBe(0);
  expect(h.stdout()).toContain(`Next: skillforge report ${runDir} rebuilds the report`);
  await rm(file);
}

function summaryOf(loaded: LoadedBenchmark) {
  return summarizeBenchmark({
    manifest: loaded.manifest,
    suite: loaded.suite,
    trials: loaded.trials,
    comparisons: loaded.comparisons,
    generatedAt: "2026-12-01T00:00:00.000Z",
  });
}

const trialOf = (loaded: LoadedBenchmark, evalId: string, arm: Arm) => {
  const found = loaded.trials.find((t) => t.run.evalId === evalId && t.run.arm === arm);
  if (found === undefined) throw new Error(`no ${evalId} ${arm}`);
  return found;
};

describe("saved human taste verdicts in a mixed suite", () => {
  it("reconciles verdicts for every recorded output and applies only the taste case's", async () => {
    const p = await makeTasteProject(temp, [], [OTHER_CASE]);
    const runDir = await humanRun(p);
    await saveVerdicts(p, runDir, (evalId) => (evalId === "reply" ? "approved" : "rejected"));
    const loaded = await readBenchmark(runDir);
    expect(loaded.warnings).toEqual([]);
    for (const arm of ["with_skill", "without_skill"] as const) {
      expect(trialOf(loaded, "reply", arm).grading).toMatchObject({ graded: true, passed: true });
      // A verdict on an output without a taste check never changes its automatic grade.
      expect(trialOf(loaded, "other", arm).grading).toMatchObject({ graded: true, passed: true });
    }
    const summary = summaryOf(loaded);
    expect(summary.taste?.totals).toMatchObject({ approved: 2, pending: 0, missing: 0 });
    expect(summary.taste?.reviewComplete).toBe(true);
    expect(summary.caveats.map((c) => c.code)).toContain("TASTE_HUMAN_REVIEWED");
    expect(summary.caveats.map((c) => c.code)).not.toContain("TASTE_PENDING");
  });

  it("applies verdicts saved in a different order from the recorded outputs", async () => {
    const p = await makeTasteProject(temp, [], [OTHER_CASE]);
    const runDir = await humanRun(p);
    await saveVerdicts(
      p,
      runDir,
      (evalId, arm) => (evalId === "reply" && arm === "with_skill" ? "rejected" : "approved"),
      true,
    );
    const loaded = await readBenchmark(runDir);
    expect(loaded.warnings).toEqual([]);
    expect(trialOf(loaded, "reply", "with_skill").grading).toMatchObject({ passed: false });
    expect(trialOf(loaded, "reply", "without_skill").grading).toMatchObject({ passed: true });
    expect(summaryOf(loaded).taste?.totals).toMatchObject({ approved: 1, rejected: 1 });
  });

  it("accepts a verdict for an invalid trial and leaves that output out of the counts", async () => {
    const p = await makeTasteProject(temp, [], [OTHER_CASE]);
    const runDir = await humanRun(p, true);
    const before = await readBenchmark(runDir);
    expect(trialOf(before, "reply", "without_skill").run.validForScoring).toBe(false);
    await saveVerdicts(p, runDir, () => "approved");
    const loaded = await readBenchmark(runDir);
    expect(loaded.warnings).toEqual([]);
    expect(trialOf(loaded, "reply", "with_skill").grading).toMatchObject({ graded: true });
    expect(trialOf(loaded, "reply", "without_skill").grading).toMatchObject({ passed: null });
    expect(summaryOf(loaded).taste?.totals).toMatchObject({ approved: 1, invalid: 1 });
  });

  it("reports a planned output that was never recorded as missing, apart from pending", async () => {
    const p = await makeTasteProject(temp, [], [OTHER_CASE]);
    const runDir = await humanRun(p);
    const gone = trialPaths(runDir, "reply", "without_skill", 1);
    await rm(path.dirname(gone.runFile), { recursive: true, force: true });
    await saveVerdicts(p, runDir, () => "approved");
    const summary = summaryOf(await readBenchmark(runDir));
    expect(summary.status).toBe("incomplete");
    expect(summary.taste?.totals).toMatchObject({ approved: 1, pending: 0, missing: 1 });
    // Review is complete: every recorded output has a verdict; the missing one is not pending.
    expect(summary.taste?.reviewComplete).toBe(true);
    expect(summary.caveats.map((c) => c.code)).not.toContain("TASTE_PENDING");
  });

  it("asks for a review while outputs are pending, and never counts them", async () => {
    const p = await makeTasteProject(temp);
    const runDir = await humanRun(p);
    const summary = summaryOf(await readBenchmark(runDir));
    expect(summary.taste?.totals).toMatchObject({ approved: 0, rejected: 0, pending: 2 });
    expect(summary.execution?.arms.with_skill).toMatchObject({ scored: 0, passed: 0 });
    const caveat = summary.caveats.find((c) => c.code === "TASTE_PENDING");
    expect(caveat?.severity).toBe("warning");
    expect(caveat?.message).toMatch(/review load.*report/);
  });
});

describe("exporting a taste run in Anthropic's benchmark format", () => {
  async function planOf(runDir: string) {
    const loaded = await readBenchmark(runDir);
    return planAnthropicBenchmark({
      manifest: loaded.manifest,
      suite: loaded.suite,
      trials: loaded.trials,
      comparisons: loaded.comparisons,
      interrupted: loaded.interrupted,
      warnings: loaded.warnings,
      skillPath: "../run/candidate.snapshot/demo-skill",
    });
  }

  it("leaves taste out of expectations and pass rates, warning by case and check", async () => {
    const p = await makeTasteProject(temp);
    const runDir = await humanRun(p);
    const pending = await planOf(runDir);
    await saveVerdicts(p, runDir, () => "rejected");
    const rejected = await planOf(runDir);
    for (const plan of [pending, rejected]) {
      expect(plan.leftOut).toEqual([]);
      expect(plan.runs).toHaveLength(2);
      for (const run of plan.runs) {
        expect(run.grading.expectations).toHaveLength(2);
        expect(run.grading.summary).toMatchObject({ passed: 2, total: 2, pass_rate: 1 });
      }
      expect(plan.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "ANTHROPIC_TASTE_LEFT_OUT",
          severity: "warning",
          message: expect.stringContaining('case "reply" check "voice"'),
        }),
      );
    }
  });

  it("refuses a case whose only check is a taste check", async () => {
    const p = await makeTasteProject(
      temp,
      [],
      [
        {
          id: "voice-only",
          kind: "execution",
          prompt: "Say hello.",
          assertions: [{ id: "tone", type: "taste" }],
        },
      ],
    );
    const runDir = await humanRun(p);
    await expect(planOf(runDir)).rejects.toThrow(/case "voice-only" has only a taste check/);
  });

  it("never copies the AI judge's rationale into notes or needs_review", async () => {
    const p = await makeTasteProject(temp);
    const plan = await planOf(await unverifiedAiRun(p));
    // `source` is the recorded trial kept for writing files; it is not exported itself.
    const exported = JSON.stringify({
      ...plan,
      runs: plan.runs.map(({ source: _source, ...run }) => run),
    });
    expect(exported).not.toContain("PRIVATE_RATIONALE");
    expect(exported).toContain("taste judge unverified (missing)");
  });
});

describe("rebuilding reports and comparing after taste verdicts", () => {
  it("changes pass counts when the same run's verdicts are reloaded and the report rebuilt", async () => {
    const p = await makeTasteProject(temp);
    const runDir = await humanRun(p);
    const h = cliHarness(p);
    await saveVerdicts(p, runDir, () => "approved");
    expect(await main(["report", runDir], h.ctx)).toBe(0);
    const approved = JSON.parse(await readFile(path.join(runDir, "benchmark.json"), "utf8"));
    expect(approved.execution.arms.with_skill).toMatchObject({ scored: 1, passed: 1 });
    expect(approved.taste.totals).toMatchObject({ approved: 2, rejected: 0 });

    await saveVerdicts(p, runDir, () => "rejected");
    expect(await main(["report", runDir], h.ctx)).toBe(0);
    const rejected = JSON.parse(await readFile(path.join(runDir, "benchmark.json"), "utf8"));
    expect(rejected.execution.arms.with_skill).toMatchObject({ scored: 1, passed: 0 });
    expect(rejected.taste.totals).toMatchObject({ approved: 0, rejected: 2 });
    const markdown = await readFile(path.join(runDir, "benchmark.md"), "utf8");
    expect(markdown).toContain("## Taste");
    expect(markdown).toContain("rejected (not me)");
    const html = await readFile(path.join(runDir, "review.html"), "utf8");
    expect(html).toContain('id="taste"');
    expect(html).toMatch(/<td><code>reply<\/code><\/td>/);
  });

  it("keeps the AI judge's rationale out of an unverified run's report", async () => {
    const p = await makeTasteProject(temp);
    const runDir = await unverifiedAiRun(p);
    const h = cliHarness(p);
    expect(await main(["report", runDir], h.ctx)).toBe(0);
    expect(h.stdout()).toMatch(/judge unverified|missing/);
    for (const file of ["benchmark.md", "review.html", "benchmark.json"]) {
      const text = await readFile(path.join(runDir, file), "utf8");
      expect(text, file).toMatch(/missing/);
      expect(text, file).not.toContain("PRIVATE_RATIONALE");
    }
    expect(h.stdout()).not.toContain("PRIVATE_RATIONALE");
  });

  it("finds a taste regression from recomputed grading, not a label on unchanged scores", async () => {
    const p = await makeTasteProject(temp);
    const before = await humanRun(p);
    const after = await humanRun(p);
    await saveVerdicts(p, before, () => "approved");
    await saveVerdicts(p, after, () => "rejected");
    const h = cliHarness(p);
    expect(await main(["compare", before, after, "--json"], h.ctx)).toBe(0);
    const comparison = JSON.parse(h.stdout());
    expect(comparison.taste).toMatchObject({
      before: { mode: "human" },
      after: { mode: "human" },
      withheld: null,
      cases: [{ caseId: "reply", checkId: "voice", change: "regression" }],
    });
    const caveat = comparison.caveats.find((c: { code: string }) => c.code === "TASTE_REGRESSION");
    expect(caveat.message).toMatch(
      /smaller share of outputs is approved than before, so previously approved outputs are now worse \(reply\)/,
    );
    // The effective grading changed too, so the per-case pass counts show it.
    expect(comparison.execution.cases[0]).toMatchObject({
      before: { scored: 1, passed: 1 },
      after: { scored: 1, passed: 0 },
      change: "worse",
    });
    expect(comparison.statisticsNote).not.toMatch(/significan(t|ce) (improvement|regression)/);
  });

  it("calls a change unknown, not a regression, while verdicts are pending", async () => {
    const p = await makeTasteProject(temp);
    const before = await humanRun(p);
    const after = await humanRun(p);
    await saveVerdicts(p, before, () => "approved");
    const h = cliHarness(p);
    expect(await main(["compare", before, after], h.ctx)).toBe(0);
    const text = h.stdout();
    expect(text).toContain("Taste (shared cases)");
    expect(text).toMatch(/unknown \(pending\)/);
    expect(text).toMatch(
      /taste change is unknown, not a regression, in 1 case: reply \(human verdicts pending\)/,
    );
    expect(text).not.toContain("Taste got worse");
  });

  it("withholds a human-versus-AI taste comparison and never calls it worse", async () => {
    const p = await makeTasteProject(temp);
    const before = await humanRun(p);
    await saveVerdicts(p, before, () => "approved");
    const after = await unverifiedAiRun(p);
    const h = cliHarness(p);
    expect(await main(["compare", before, after], h.ctx)).toBe(0);
    const text = h.stdout();
    expect(text).toMatch(/Taste results are not compared because/);
    expect(text).toMatch(/may come from the judge change alone: reply/);
    expect(text).toContain("not compared:");
    expect(text).not.toContain("Taste got worse");
    expect(text).not.toMatch(/taste[^\n]*\bworse\b/i);
    const json = cliHarness(p);
    expect(await main(["compare", before, after, "--json"], json.ctx)).toBe(0);
    const comparison = JSON.parse(json.stdout());
    expect(comparison.caveats.map((c: { code: string }) => c.code)).toContain(
      "DIFFERENT_TASTE_JUDGE",
    );
    expect(comparison.caveats.map((c: { code: string }) => c.code)).not.toContain(
      "TASTE_REGRESSION",
    );
    expect(comparison.taste).toMatchObject({ before: { mode: "human" }, after: { mode: "ai" } });
  });
});
