import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { main } from "../../src/cli/main.ts";
import { readBenchmark, trialPaths } from "../../src/evals/artifacts.ts";
import { parseFinalAnswer } from "../../src/evals/transcript.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { cliHarness } from "../support/cli.ts";
import { makeTasteProject } from "../support/taste.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

it("previews a tiny certainty run, checks a judge, evaluates both taste modes, then reloads plain reports", async () => {
  const p = await makeTasteProject(temp);
  const out = path.join(p.root, "certainty");
  const certaintyArgs = [
    "eval",
    "certainty",
    p.skillDir,
    "--out",
    out,
    "--anchor-count",
    "2",
    "--repeats",
    "1",
    "--max-runs",
    "1",
    "--min-held-aside",
    "1",
    "--min-lower-bound",
    "0",
    "--sandbox-root",
    p.sandboxRoot,
    "--json",
  ];
  const preview = cliHarness(p);
  expect(await main([...certaintyArgs, "--dry-run"], preview.ctx)).toBe(0);
  expect(JSON.parse(preview.stdout()).sessions).toBe(1);
  expect(preview.loads()).toBe(0);
  const runtime = {
    script: async (
      ctx: Parameters<NonNullable<import("../support/fake-port.ts").FakeConfig["script"]>>[0],
    ) => {
      if (ctx.prompt.startsWith("Judge whether")) {
        await ctx.writeWorkspaceFile(
          "taste.json",
          JSON.stringify({ label: "liked", evidence: "Direct." }),
        );
      } else {
        await ctx.writeWorkspaceFile("report.json", "{}");
      }
      return { finalAnswer: "I will check today." };
    },
  };
  const certainty = cliHarness(p, { runtime });
  expect(await main(certaintyArgs, certainty.ctx)).toBe(0);
  for (const scenario of ["current", "unverified", "pending", "rejected"] as const) {
    const mode = scenario === "current" || scenario === "unverified" ? "ai" : "human";
    const evalArgs = [
      "eval",
      "run",
      p.skillDir,
      "--taste-judge",
      mode,
      "--skip-baseline",
      "--repeats",
      "1",
      "--max-runs",
      mode === "ai" ? "2" : "1",
      "--out",
      p.base,
      "--sandbox-root",
      p.sandboxRoot,
      "--json",
      ...(scenario === "current"
        ? [
            "--certainty",
            path.join(out, "certainty.json"),
            "--min-held-aside",
            "1",
            "--min-lower-bound",
            "0",
          ]
        : []),
    ];
    const before = cliHarness(p);
    expect(await main([...evalArgs, "--dry-run"], before.ctx)).toBe(0);
    expect(JSON.parse(before.stdout()).sessions).toBe(mode === "ai" ? 2 : 1);
    const h = cliHarness(p, { runtime });
    expect(await main(evalArgs, h.ctx)).toBe(0);
    const result = JSON.parse(h.stdout());
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.trials[0]?.grading.graded).toBe(scenario === "current");
    if (scenario === "rejected") {
      const trial = loaded.trials[0];
      if (!trial) throw new Error("Missing trial");
      const answer = parseFinalAnswer(
        await readFile(
          trialPaths(result.runDir, trial.run.evalId, trial.run.arm, trial.run.trial)
            .transcriptFile,
          "utf8",
        ),
      );
      await writeFile(
        path.join(result.runDir, "verdicts.json"),
        JSON.stringify({
          schemaVersion: 1,
          benchmarkId: loaded.manifest.benchmarkId,
          skill: { name: p.skill.name, snapshotSha256: loaded.manifest.skill.snapshotSha256 },
          savedAt: new Date().toISOString(),
          outputs: [
            {
              evalId: trial.run.evalId,
              arm: trial.run.arm,
              trial: trial.run.trial,
              answerSha256: sha256Hex(answer ?? ""),
              verdict: "rejected",
            },
          ],
        }),
      );
    }
    const report = cliHarness(p);
    expect(await main(["report", result.runDir], report.ctx)).toBe(0);
    expect(report.loads()).toBe(0);
    const [json, html, markdown] = await Promise.all([
      readFile(result.files.json, "utf8"),
      readFile(result.files.html, "utf8"),
      readFile(result.files.markdown, "utf8"),
    ]);
    const summary = JSON.parse(json);
    const known = scenario === "current" || scenario === "rejected";
    expect(summary.execution.arms.with_skill).toMatchObject({
      trials: 1,
      invalid: 0,
      scored: known ? 1 : 0,
      passed: scenario === "current" ? 1 : 0,
      passRate: known ? (scenario === "current" ? 1 : 0) : null,
    });
    expect(summary.trials[0]).toMatchObject({
      valid: true,
      passed: known ? scenario === "current" : null,
    });
    expect(report.stdout()).toMatch(new RegExp(`scored\\s+${known ? 1 : 0}`));
    expect(markdown).toContain(`| Scored (valid) | ${known ? 1 : 0} |`);
    if (scenario === "pending" || scenario === "unverified") {
      expect(html).toContain(
        `not graded: ${scenario === "pending" ? "human taste pending" : "judge unverified"}`,
      );
      expect(html).not.toContain("passed every check</span>");
      expect(markdown).toContain("not scored");
    } else {
      expect(html).toContain(`${scenario === "current" ? 3 : 2} of 3 checks passed`);
      expect(markdown).toContain(scenario === "current" ? "passed every check" : "failed voice");
    }
  }
});
