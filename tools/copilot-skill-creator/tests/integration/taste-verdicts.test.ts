import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBenchmark, trialPaths } from "../../src/evals/artifacts.ts";
import { executeBenchmark } from "../../src/evals/executor.ts";
import { parseFinalAnswer } from "../../src/evals/transcript.ts";
import type { Verdicts } from "../../src/schemas/verdicts.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { executeDeps, executeOptions, fakeRuntime } from "../support/project.ts";
import { makeTasteProject } from "../support/taste.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

describe("saved human taste verdicts", () => {
  it.each([
    "partial",
    "pending",
    "stale",
    "other-run",
    "other-snapshot",
    "missing-answer",
    "raw-answer",
    "null-digest",
  ] as const)(
    "keeps %s evidence pending and matches only the parsed saved answer",
    async (change) => {
      const p = await makeTasteProject(temp);
      const rawAnswer = `password: example-secret\n${"x".repeat(21_000)}`;
      const { runner } = fakeRuntime({
        script: async ({ writeWorkspaceFile }) => {
          await writeWorkspaceFile("report.json", "{}");
          return { finalAnswer: rawAnswer };
        },
      });
      const result = await executeBenchmark(
        executeOptions(p, { tasteJudge: "human" }),
        executeDeps(p, runner),
      );
      const loaded = await readBenchmark(result.runDir);
      const outputs: Verdicts["outputs"] = [];
      for (const { run } of loaded.trials) {
        const paths = trialPaths(result.runDir, run.evalId, run.arm, run.trial);
        const answer = parseFinalAnswer(await readFile(paths.transcriptFile, "utf8"));
        expect(answer).not.toBe(rawAnswer);
        outputs.push({
          evalId: run.evalId,
          arm: run.arm,
          trial: run.trial,
          answerSha256: answer === null ? null : sha256Hex(answer),
          verdict: "approved",
        });
      }
      const record: Verdicts = {
        schemaVersion: 1,
        benchmarkId: loaded.manifest.benchmarkId,
        skill: { name: p.skill.name, snapshotSha256: loaded.manifest.skill.snapshotSha256 },
        savedAt: new Date().toISOString(),
        outputs,
      };
      if (change === "partial") record.outputs = outputs.slice(0, 1);
      if (change === "pending") for (const o of outputs) o.verdict = "pending";
      if (change === "stale") for (const o of outputs) o.answerSha256 = "a".repeat(64);
      if (change === "other-run") record.benchmarkId = "another-run";
      if (change === "other-snapshot") record.skill.snapshotSha256 = "a".repeat(64);
      if (change === "raw-answer") for (const o of outputs) o.answerSha256 = sha256Hex(rawAnswer);
      if (change === "missing-answer" || change === "null-digest") {
        for (const { run } of loaded.trials)
          await rm(trialPaths(result.runDir, run.evalId, run.arm, run.trial).transcriptFile);
        if (change === "null-digest") for (const o of outputs) o.answerSha256 = null;
      }
      await writeFile(path.join(result.runDir, "verdicts.json"), JSON.stringify(record));
      const reread = await readBenchmark(result.runDir);
      expect(reread.trials.filter((t) => t.grading.graded)).toHaveLength(
        change === "partial" ? 1 : 0,
      );
      expect(reread.trials.every((t) => t.run.validForScoring)).toBe(true);
      if (["stale", "other-run", "other-snapshot", "raw-answer"].includes(change))
        expect(reread.warnings.join(" ")).toMatch(/digest|different/);
    },
  );
});
