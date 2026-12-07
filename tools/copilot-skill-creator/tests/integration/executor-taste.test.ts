import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPromptTemplate } from "../../src/authoring/prompts.ts";
import { main } from "../../src/cli/main.ts";
import { summarizeBenchmark } from "../../src/evals/analytics.ts";
import { readBenchmark, trialPaths } from "../../src/evals/artifacts.ts";
import { exampleDigest, partitionExamples } from "../../src/evals/certainty.ts";
import { styleNoteSha256 } from "../../src/evals/examples.ts";
import { executeBenchmark } from "../../src/evals/executor.ts";
import { parseFinalAnswer } from "../../src/evals/transcript.ts";
import { type Certainty, wilson95 } from "../../src/schemas/certainty.ts";
import type { ExecutionGrading } from "../../src/schemas/run.ts";
import type { Verdicts } from "../../src/schemas/verdicts.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { cliHarness } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import {
  DEMO_MODEL,
  executeDeps,
  executeOptions,
  fakeRuntime,
  type Project,
} from "../support/project.ts";
import { makeTasteProject, TINY_EXAMPLES } from "../support/taste.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());
const bar = { minHeldAside: 1, minLowerBound: 0 };

async function certaintyFile(p: Project, change?: (record: Certainty) => void) {
  const { anchors, heldAside } = partitionExamples(TINY_EXAMPLES);
  const record: Certainty = {
    schemaVersion: 1,
    skill: { name: p.skill.name },
    createdAt: "2026-01-01T00:00:00.000Z",
    judge: { promptSha256: sha256Hex(await loadPromptTemplate("taste-judge")) },
    styleNoteSha256: styleNoteSha256(TINY_EXAMPLES),
    anchors: anchors.map(exampleDigest),
    heldAside: heldAside.map((e) => ({ ...exampleDigest(e), verdict: e.verdict })),
    repeats: 1,
    bar,
    results: [
      {
        model: DEMO_MODEL,
        agreed: 1,
        total: 1,
        ...wilson95(1, 1),
        meetsBar: true,
        examples: [{ id: "held-one", labels: ["liked"], agrees: true }],
      },
    ],
  };
  change?.(record);
  const file = path.join(p.root, "certainty.json");
  await writeFile(file, JSON.stringify(record));
  return file;
}

const scripted: FakeScript = async ({ prompt, options, writeWorkspaceFile }) => {
  if (prompt.startsWith("Judge whether")) {
    expect(options.skillDirectories).toEqual([]);
    expect(prompt).not.toContain("HELD_NOTE_NEVER_SHOW");
    expect(prompt).not.toContain("I will send a copy today.");
    expect(prompt).not.toContain("ARTIFACT_CONTENT_NOT_JUDGED");
    await writeWorkspaceFile("taste.json", JSON.stringify({ label: "liked", evidence: "Direct." }));
    return { finalAnswer: "Judged." };
  }
  expect(prompt).not.toContain("Sorry it is late");
  expect(prompt).not.toContain("HELD_NOTE");
  await writeWorkspaceFile("report.json", "ARTIFACT_CONTENT_NOT_JUDGED");
  return { finalAnswer: "I will check today." };
};

async function runTaste(p: Project, tasteJudge: "ai" | "human", file?: string, script = scripted) {
  const { runner, fake } = fakeRuntime({ script });
  const result = await executeBenchmark(
    executeOptions(p, {
      tasteJudge,
      certaintyBar: bar,
      ...(file === undefined ? {} : { certaintyFile: file }),
    }),
    executeDeps(p, runner),
  );
  const loaded = await readBenchmark(result.runDir);
  return { result, loaded, fake };
}

function execution(grading: unknown): ExecutionGrading {
  return grading as ExecutionGrading;
}

describe("taste evaluation", () => {
  it("counts execution, rubric, taste and blind sessions together while keeping grader records separate", async () => {
    const p = await makeTasteProject(temp, [
      { id: "clarity", type: "rubric", criterion: "Be clear." },
    ]);
    const file = await certaintyFile(p, (record) => {
      if (record.results[0]) record.results[0].model = "cheap-judge";
    });
    const h = cliHarness(p, {
      runtime: {
        models: [
          { id: DEMO_MODEL, name: "trial", enabled: true },
          { id: "cheap-judge", name: "judge", enabled: true },
        ],
        script: async (ctx) => {
          if (ctx.prompt.includes("`comparison.json`")) {
            expect(ctx.options.model).toBe("cheap-judge");
            await ctx.writeWorkspaceFile(
              "comparison.json",
              JSON.stringify({ winner: "tie", reasoning: "Equivalent." }),
            );
            return { finalAnswer: "Compared." };
          }
          if (ctx.prompt.includes("`verdict.json`")) {
            expect(ctx.options.model).toBe("cheap-judge");
            await ctx.writeWorkspaceFile(
              "verdict.json",
              JSON.stringify({ criteria: [{ id: "clarity", passed: true, evidence: "Clear." }] }),
            );
            return { finalAnswer: "Graded." };
          }
          expect(ctx.options.model).toBe(
            ctx.prompt.startsWith("Judge whether") ? "cheap-judge" : DEMO_MODEL,
          );
          ctx.usage();
          return scripted(ctx);
        },
      },
    });
    const args = [
      "eval",
      "run",
      p.skillDir,
      "--taste-judge",
      "ai",
      "--grader-model",
      "cheap-judge",
      "--certainty",
      file,
      "--min-held-aside",
      "1",
      "--min-lower-bound",
      "0",
      "--blind-compare",
      "--repeats",
      "1",
      "--max-runs",
      "7",
      "--out",
      p.base,
      "--sandbox-root",
      p.sandboxRoot,
      "--json",
    ];
    const preview = cliHarness(p);
    expect(await main([...args, "--dry-run"], preview.ctx)).toBe(0);
    expect(JSON.parse(preview.stdout())).toMatchObject({
      trials: 2,
      graderSessions: 2,
      tasteSessions: 2,
      comparisonSessions: 1,
      sessions: 7,
    });
    expect(await main(args, h.ctx), h.stderr()).toBe(0);
    expect(h.fake()?.ports.flatMap((port) => port.prompts)).toHaveLength(7);
    const loaded = await readBenchmark(JSON.parse(h.stdout()).runDir);
    const grade = execution(loaded.trials[0]?.grading);
    expect(grade.modelGrader?.record).toMatch(/^model-grading\//);
    expect(grade.taste?.session?.record).toMatch(/^taste-grading\//);
    expect(grade.graded).toBe(true);

    // The taste judge's sessions are a separate cost line, counted once in the total.
    const { cost, modelGrading, blindComparison } = summarizeBenchmark({
      ...loaded,
      generatedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(cost.tasteJudge).toBeCloseTo(0.66);
    expect(cost.total).toBeCloseTo(
      (cost.premiumRequests ?? 0) +
        (modelGrading?.premiumRequests ?? 0) +
        (blindComparison?.premiumRequests ?? 0) +
        0.66,
    );
    const report = cliHarness(p);
    expect(await main(["report", loaded.dir], report.ctx)).toBe(0);
    expect(report.stdout()).toMatch(/taste judge .*0\.66 premium requests/);
    expect(report.stdout()).toMatch(/total cost\s+1\.32 premium requests \(trials \+ /);
  });

  it("returns incomplete for a failed AI judge while preserving valid execution evidence", async () => {
    const p = await makeTasteProject(temp);
    const h = cliHarness(p, {
      runtime: {
        script: async (ctx) =>
          ctx.prompt.startsWith("Judge whether") ? { finalAnswer: "No verdict." } : scripted(ctx),
      },
    });
    expect(
      await main(
        [
          "eval",
          "run",
          p.skillDir,
          "--taste-judge",
          "ai",
          "--repeats",
          "1",
          "--skip-baseline",
          "--json",
          "--out",
          p.base,
          "--sandbox-root",
          p.sandboxRoot,
        ],
        h.ctx,
      ),
    ).toBe(5);
    expect(JSON.parse(h.stdout())).toMatchObject({ invalid: 0, tasteFailures: 1 });
    expect(h.stderr()).toContain("judge unverified (failed)");
  });

  it("runs human taste with only execution sessions, retains deterministic evidence and applies saved verdicts on report", async () => {
    const p = await makeTasteProject(temp);
    const h = cliHarness(p, { runtime: { script: scripted } });
    const args = [
      "eval",
      "run",
      p.skillDir,
      "--taste-judge",
      "human",
      "--repeats",
      "1",
      "--json",
      "--out",
      p.base,
      "--sandbox-root",
      p.sandboxRoot,
    ];
    expect(await main(args, h.ctx)).toBe(0);
    const out = JSON.parse(h.stdout());
    const loaded = await readBenchmark(out.runDir);
    expect(h.fake()?.ports.flatMap((port) => port.prompts)).toHaveLength(2);
    expect(loaded.manifest.tasteJudge).toEqual({ mode: "human" });
    expect(loaded.trials.every((t) => t.run.validForScoring)).toBe(true);
    for (const t of loaded.trials) {
      expect(t.grading).toMatchObject({
        graded: false,
        passed: null,
        passedCount: 2,
        totalCount: 2,
        skippedReason: "human taste pending",
      });
      expect(execution(t.grading).assertions.every((a) => a.type !== "taste")).toBe(true);
    }
    const before = await Promise.all(
      loaded.trials.map((t) =>
        readFile(trialPaths(out.runDir, t.run.evalId, t.run.arm, t.run.trial).gradingFile, "utf8"),
      ),
    );
    const verdicts: Verdicts = {
      schemaVersion: 1,
      benchmarkId: loaded.manifest.benchmarkId,
      skill: { name: p.skill.name, snapshotSha256: loaded.manifest.skill.snapshotSha256 },
      savedAt: new Date().toISOString(),
      outputs: await Promise.all(
        loaded.trials.map(async ({ run }) => {
          const answer = parseFinalAnswer(
            await readFile(
              trialPaths(out.runDir, run.evalId, run.arm, run.trial).transcriptFile,
              "utf8",
            ),
          );
          return {
            evalId: run.evalId,
            arm: run.arm,
            trial: run.trial,
            answerSha256: answer === null ? null : sha256Hex(answer),
            verdict: run.arm === "with_skill" ? "approved" : "rejected",
          };
        }),
      ),
    };
    await writeFile(path.join(out.runDir, "verdicts.json"), JSON.stringify(verdicts));
    const report = cliHarness(p);
    expect(await main(["report", out.runDir], report.ctx)).toBe(0);
    expect(report.loads()).toBe(0);
    const reread = await readBenchmark(out.runDir);
    expect(reread.trials.find((t) => t.run.arm === "with_skill")?.grading).toMatchObject({
      graded: true,
      passed: true,
      passedCount: 3,
      totalCount: 3,
    });
    expect(reread.trials.find((t) => t.run.arm === "without_skill")?.grading).toMatchObject({
      graded: true,
      passed: false,
      passedCount: 2,
      totalCount: 3,
    });
    expect(
      await Promise.all(
        loaded.trials.map((t) =>
          readFile(
            trialPaths(out.runDir, t.run.evalId, t.run.arm, t.run.trial).gradingFile,
            "utf8",
          ),
        ),
      ),
    ).toEqual(before);
  });

  it.each([
    "current",
    "missing",
    "stale",
    "below-bar",
    "no-result-for-model",
    "forged",
    "changed-prompt",
    "changed-anchor",
    "changed-anchor-order",
    "changed-held-output",
    "changed-held-label",
  ] as const)(
    "AI keeps certainty state %s and counts no unverified taste result",
    async (state) => {
      const p = await makeTasteProject(temp);
      const file =
        state === "missing"
          ? undefined
          : await certaintyFile(p, (record) => {
              if (state === "stale") record.styleNoteSha256 = null;
              if (state === "below-bar") {
                record.bar = { minHeldAside: 2, minLowerBound: 0 };
                if (record.results[0]) record.results[0].meetsBar = false;
              }
              if (state === "no-result-for-model" && record.results[0])
                record.results[0].model = "another-model";
              if (state === "forged" && record.results[0]?.examples[0])
                record.results[0].examples[0].labels = ["not-me"];
              if (state === "changed-prompt") record.judge.promptSha256 = "a".repeat(64);
            });
      if (state.startsWith("changed-") && state !== "changed-prompt") {
        const store = structuredClone(TINY_EXAMPLES);
        const first = store.examples[0];
        const held = store.examples[2];
        if (!first || !held) throw new Error("Missing synthetic examples");
        if (state === "changed-anchor") first.output += " Changed anchor.";
        if (state === "changed-anchor-order")
          store.examples = [...store.examples.slice(0, 2).reverse(), held];
        if (state === "changed-held-output") held.output += " Changed held output.";
        if (state === "changed-held-label") held.verdict = "not-me";
        await writeFile(path.join(p.skillDir, "evals", "examples.json"), JSON.stringify(store));
      }
      const expectedState =
        state === "forged" ? "missing" : state.startsWith("changed-") ? "stale" : state;
      const { result, loaded, fake } = await runTaste(p, "ai", file);
      expect(fake.ports.flatMap((port) => port.prompts)).toHaveLength(4);
      expect(loaded.manifest).not.toHaveProperty("modelGrading");
      for (const t of loaded.trials) {
        const grade = execution(t.grading);
        expect(t.run.validForScoring).toBe(true);
        expect(grade.taste).toMatchObject({
          mode: "ai",
          state: expectedState,
          label: "liked",
          session: { usable: true, model: DEMO_MODEL },
        });
        expect(grade).not.toHaveProperty("modelGrader");
        expect(grade.graded).toBe(state === "current");
        expect(grade.passed).toBe(state === "current" ? true : null);
        expect(grade.assertions.filter((a) => a.type === "taste")).toHaveLength(
          state === "current" ? 1 : 0,
        );
        if (state !== "current")
          expect(grade).toMatchObject({
            skippedReason: "judge unverified",
            passedCount: 2,
            totalCount: 2,
          });
      }
      const snapshot = await readFile(path.join(result.runDir, "examples.snapshot.json"), "utf8");
      expect(snapshot).not.toContain("held-one");
      expect(snapshot).not.toContain("HELD_NOTE");
      const h = cliHarness(p);
      expect(await main(["report", result.runDir], h.ctx)).toBe(0);
      expect(h.loads()).toBe(0);
      const summary = JSON.parse(
        await readFile(path.join(result.runDir, "benchmark.json"), "utf8"),
      );
      expect(summary.execution.arms.with_skill).toMatchObject({
        trials: 1,
        scored: state === "current" ? 1 : 0,
        invalid: 0,
        passed: state === "current" ? 1 : 0,
        passRate: state === "current" ? 1 : null,
      });
    },
  );

  it.each([
    "changed-answer",
    "missing-answer",
    "transplanted",
    "transplanted-with-id",
    "missing-evidence",
    "changed-evidence",
    "missing-binding",
  ] as const)(
    "replays %s AI judgments as unverified, retaining deterministic checks",
    async (change) => {
      const p = await makeTasteProject(temp);
      const { result, loaded } = await runTaste(p, "ai", await certaintyFile(p));
      const first = loaded.trials[0];
      const target = loaded.trials[1];
      if (!first || !target) throw new Error("Missing trials");
      const files = trialPaths(result.runDir, target.run.evalId, target.run.arm, target.run.trial);
      const grade = execution(target.grading);
      if (change === "changed-answer")
        await writeFile(
          files.transcriptFile,
          (await readFile(files.transcriptFile, "utf8")).replaceAll(
            "I will check today.",
            "A different answer.",
          ),
        );
      if (change === "missing-answer") await rm(files.transcriptFile);
      if (change === "transplanted" || change === "transplanted-with-id") {
        grade.taste = structuredClone(execution(first.grading).taste);
        if (change === "transplanted-with-id" && grade.taste?.binding)
          grade.taste.binding.runId = target.run.runId;
        await writeFile(files.gradingFile, JSON.stringify(grade));
      }
      if (change === "missing-binding") {
        if (grade.taste) delete grade.taste.binding;
        await writeFile(files.gradingFile, JSON.stringify(grade));
      }
      if (change === "missing-evidence" || change === "changed-evidence") {
        const record = grade.taste?.session?.record;
        if (!record) throw new Error("Missing judge record");
        const verdict = path.join(result.runDir, record, "files", "taste.json");
        if (change === "missing-evidence") await rm(verdict);
        else await writeFile(verdict, JSON.stringify({ label: "not-me", evidence: "Changed." }));
      }
      const reread = await readBenchmark(result.runDir);
      expect(
        reread.trials.find(({ run }) => run.runId === target.run.runId)?.grading,
      ).toMatchObject({
        graded: false,
        passed: null,
        skippedReason: "judge unverified",
        passedCount: 2,
        totalCount: 2,
        taste: { state: "failed" },
      });
      expect(reread.trials.find(({ run }) => run.runId === first.run.runId)?.grading.graded).toBe(
        true,
      );
      expect(reread.warnings.join(" ")).toContain("Cannot verify saved taste evidence");
    },
  );

  it("binds saved clipped/redacted answers separately from the original cleaned judge target", async () => {
    const p = await makeTasteProject(temp);
    const secret = "synthetic-secret-long-enough-to-exceed-the-transcript-limit";
    const answer = secret.repeat(500);
    const { runner } = fakeRuntime({
      script: async (ctx) => {
        if (ctx.prompt.startsWith("Judge whether")) {
          expect(ctx.prompt).not.toContain(secret);
          await ctx.writeWorkspaceFile(
            "taste.json",
            JSON.stringify({ label: "liked", evidence: "Direct." }),
          );
          return { finalAnswer: "Judged." };
        }
        await ctx.writeWorkspaceFile("report.json", "{}");
        return { finalAnswer: answer };
      },
    });
    const result = await executeBenchmark(
      executeOptions(p, {
        tasteJudge: "ai",
        certaintyFile: await certaintyFile(p),
        certaintyBar: bar,
      }),
      { ...executeDeps(p, runner), knownSecrets: [secret] },
    );
    const loaded = await readBenchmark(result.runDir);
    const trial = loaded.trials[0];
    if (!trial) throw new Error("Missing trial");
    const savedAnswer = parseFinalAnswer(
      await readFile(
        trialPaths(result.runDir, trial.run.evalId, trial.run.arm, trial.run.trial).transcriptFile,
        "utf8",
      ),
    );
    expect(savedAnswer).toContain("more characters not shown");
    expect(trial.grading.graded).toBe(true);
    const binding = execution(trial.grading).taste?.binding;
    expect(binding?.answerSha256).toBe(sha256Hex(savedAnswer ?? ""));
    expect(binding?.judgedAnswerSha256).not.toBe(binding?.answerSha256);
  });

  it("records failed taste judgments without invalidating the trial or inventing pass/fail", async () => {
    const p = await makeTasteProject(temp);
    const file = await certaintyFile(p);
    const { loaded, fake } = await runTaste(p, "ai", file, async (ctx) => {
      if (ctx.prompt.startsWith("Judge whether")) return { finalAnswer: "No usable verdict." };
      return scripted(ctx);
    });
    expect(fake.ports.flatMap((port) => port.prompts)).toHaveLength(4);
    expect(loaded.trials[0]?.run.validForScoring).toBe(true);
    expect(loaded.trials[0]?.grading).toMatchObject({
      graded: false,
      passed: null,
      skippedReason: "judge unverified",
      passedCount: 2,
      taste: { state: "failed", label: null },
    });
    expect(loaded.warnings.join(" ")).toContain("did not write taste.json");
  });

  it.each(["rubric", "blind"] as const)(
    "rejects human plus %s and caps all AI sessions before loading a runtime",
    async (kind) => {
      const p = await makeTasteProject(
        temp,
        kind === "rubric" ? [{ id: "clarity", type: "rubric", criterion: "Be clear." }] : [],
      );
      const args = [
        "eval",
        "run",
        p.skillDir,
        "--repeats",
        "1",
        "--out",
        p.base,
        "--sandbox-root",
        p.sandboxRoot,
        ...(kind === "blind" ? ["--blind-compare"] : []),
      ];
      const human = cliHarness(p);
      expect(await main([...args, "--taste-judge", "human"], human.ctx)).toBe(2);
      expect(human.stderr()).toContain("never starts judge sessions");
      expect(human.loads()).toBe(0);
      const ai = cliHarness(p);
      expect(await main([...args, "--taste-judge", "ai", "--dry-run", "--json"], ai.ctx)).toBe(0);
      const planned = JSON.parse(ai.stdout());
      expect(planned).toMatchObject({
        trials: 2,
        tasteSessions: 2,
        sessions: kind === "rubric" ? 6 : 5,
      });
      const cap = cliHarness(p);
      expect(
        await main(
          [...args, "--taste-judge", "ai", "--max-runs", String(planned.sessions - 1)],
          cap.ctx,
        ),
      ).toBe(2);
      expect(cap.loads()).toBe(0);
    },
  );

  it.each(["missing", "changed", "no-choice"] as const)(
    "refuses saved AI results with %s snapshot or judge metadata",
    async (change) => {
      const p = await makeTasteProject(temp);
      const { result } = await runTaste(p, "ai", await certaintyFile(p));
      if (change === "missing") await rm(path.join(result.runDir, "examples.snapshot.json"));
      if (change === "changed")
        await writeFile(path.join(result.runDir, "examples.snapshot.json"), "{}");
      if (change === "no-choice") {
        const file = path.join(result.runDir, "manifest.json");
        const record = JSON.parse(await readFile(file, "utf8"));
        delete record.tasteJudge;
        await writeFile(file, JSON.stringify(record));
      }
      await expect(readBenchmark(result.runDir)).rejects.toMatchObject({
        code: "INVALID_ARTIFACT",
      });
    },
  );
});
