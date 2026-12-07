import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { finalizeBenchmark, type ReportFiles } from "../../src/reporting/benchmark.ts";
import { renderConsole } from "../../src/reporting/console.ts";
import { REVIEW_SCRIPT } from "../../src/reporting/review-script.ts";
import { produceBenchmark } from "../support/benchmark.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { listDir } from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const NOW = () => new Date("2026-11-15T12:00:00.000Z");

/** Uses the skill when it is installed, and only then gets the total right. */
const pairedScript: FakeScript = async (ctx) => {
  const withSkill = ctx.options.skillDirectories.length > 0;
  ctx.usage();
  if (withSkill) ctx.invokeSkill("demo-skill");
  await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: withSkill ? 2 : 0 }));
  ctx.assistantSays(withSkill ? "Wrote the report with the skill." : "Wrote the report by hand.");
};

/** Invokes the skill for the prompt that asks for the demo report, and for no other. */
const triggerScript: FakeScript = async (ctx) => {
  ctx.usage();
  if (ctx.prompt.includes("demo report")) ctx.invokeSkill("demo-skill");
  ctx.assistantSays("ok");
};

async function readReports(files: ReportFiles): Promise<ReportFiles> {
  return {
    json: await readFile(files.json, "utf8"),
    markdown: await readFile(files.markdown, "utf8"),
    html: await readFile(files.html, "utf8"),
  };
}

describe("reporting a finished evaluation", () => {
  it("writes the three reports beside the artifacts and leaves nothing else behind", async () => {
    const { runDir } = await produceBenchmark(temp, {
      script: pairedScript,
      options: { repeats: 2 },
    });
    const before = await listDir(runDir);
    expect(before).not.toContain("review.html");

    const result = await finalizeBenchmark(runDir, { now: NOW });

    expect(result.files).toEqual({
      json: path.join(result.runDir, "benchmark.json"),
      markdown: path.join(result.runDir, "benchmark.md"),
      html: path.join(result.runDir, "review.html"),
    });
    const added = (await listDir(runDir)).filter((name) => !before.includes(name));
    expect(added).toEqual(["benchmark.json", "benchmark.md", "review.html"]);
  });

  it("measures the difference the skill makes, and benchmark.json is the summary as it was computed", async () => {
    const { runDir } = await produceBenchmark(temp, {
      script: pairedScript,
      options: { repeats: 2 },
    });
    const result = await finalizeBenchmark(runDir, { now: NOW });
    const { json, markdown } = await readReports(result.files);
    const report = JSON.parse(json);

    expect(report.generatedAt).toBe("2026-11-15T12:00:00.000Z");
    expect(report.artifacts).toEqual({ interruptedTrials: [], warnings: [] });
    expect(report).toEqual({
      ...JSON.parse(JSON.stringify(result.summary)),
      artifacts: { interruptedTrials: [], warnings: [] },
    });
    expect(report.execution.arms.with_skill).toMatchObject({
      trials: 2,
      scored: 2,
      passed: 2,
      passRate: 1,
      meanScore: 1,
      verdicts: { invoked: 2, not_invoked: 0 },
    });
    expect(report.execution.arms.without_skill).toMatchObject({
      trials: 2,
      scored: 2,
      passed: 0,
      passRate: 0,
      verdicts: { invoked: 0, not_invoked: 2 },
    });
    expect(report.execution.arms.without_skill.meanScore).toBeCloseTo(2 / 3);
    expect(markdown).toContain("| Passed every check | 2/2 (100%) | 0/2 (0%) |");
    expect(markdown).toContain("| Pass rate | +100 pp |");
  });

  it("shows each arm its own skill.invoked evidence, side by side, trial by trial", async () => {
    const { runDir } = await produceBenchmark(temp, {
      script: pairedScript,
      options: { repeats: 2 },
    });
    const { html } = await readReports((await finalizeBenchmark(runDir, { now: NOW })).files);

    const cards = html.split('<article class="trial">').slice(1);
    const headings = cards.map((card) => /<h4>(.*?) <span/.exec(card)?.[1]);
    expect(headings).toEqual([
      "With skill, trial 1",
      "Without skill, trial 1",
      "With skill, trial 2",
      "Without skill, trial 2",
    ]);
    for (const [index, card] of cards.entries()) {
      if (index % 2 === 0) {
        expect(card).toContain("<td><code>demo-skill</code></td><td>agent-invoked</td>");
        expect(card).toContain("✓ passed every check");
      } else {
        expect(card).toContain("No skill.invoked event was recorded.");
        expect(card).not.toContain("agent-invoked");
        expect(card).toContain("✗ failed a check");
      }
    }
  });

  it("regenerates identical files from the artifacts alone, replacing whatever was there", async () => {
    const { runDir } = await produceBenchmark(temp, { script: pairedScript });
    const first = await finalizeBenchmark(runDir, { now: NOW });
    const original = await readReports(first.files);
    const names = await listDir(runDir);

    await writeFile(first.files.markdown, "stale");
    await writeFile(first.files.html, "stale");
    await finalizeBenchmark(runDir, { now: NOW });

    expect(await readReports(first.files)).toEqual(original);
    expect(await listDir(runDir)).toEqual(names);

    const later = await finalizeBenchmark(runDir, {
      now: () => new Date("2027-01-02T03:04:05.000Z"),
    });
    expect(JSON.parse((await readReports(later.files)).json)).toEqual({
      ...JSON.parse(original.json),
      generatedAt: "2027-01-02T03:04:05.000Z",
    });
  });
});

describe("reporting text the model and the suite wrote", () => {
  it("shows prompts, descriptions and answers as text and never as markup", async () => {
    const suite = {
      schemaVersion: 1,
      id: "hostile-suite",
      skillName: "demo-skill",
      cases: [
        {
          id: "exec-1",
          kind: "execution",
          description: "<img src=x onerror=alert(2)>",
          prompt: "Produce the demo report from data.csv. </pre><script>alert(1)</script>",
          fixture: "fixtures/data",
          expectedArtifacts: ["report.json"],
          assertions: [
            {
              id: "has-report",
              type: "file-exists",
              path: "report.json",
              description: "<svg onload=alert(3)>",
            },
          ],
        },
      ],
    };
    const script: FakeScript = async (ctx) => {
      ctx.usage();
      await ctx.writeWorkspaceFile("report.json", "{}");
      ctx.assistantSays("Done. <script>alert(4)</script> \u001b[31mred\u001b[0m");
    };
    const { runDir } = await produceBenchmark(temp, { script, suite });

    const { markdown, html } = await readReports((await finalizeBenchmark(runDir)).files);

    const ownScript = `<script>${REVIEW_SCRIPT}</script>`;
    expect(html.split(ownScript)).toHaveLength(2);
    expect(html.replace(ownScript, "")).not.toMatch(/<script|<img |<svg/i);
    expect(html).not.toContain("\u001b");
    for (const shown of [
      "&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;",
      "&lt;img src=x onerror=alert(2)&gt;",
      "&lt;svg onload=alert(3)&gt;",
      "Done. &lt;script&gt;alert(4)&lt;/script&gt; \\u{1b}[31mred\\u{1b}[0m",
    ]) {
      expect(html, shown).toContain(shown);
    }
    expect(markdown).not.toMatch(/(?<!\\)<(?:script|img|svg)/i);
    expect(markdown).toContain("\\</pre\\>\\<script\\>alert(1)\\</script\\>");
    expect(markdown).not.toContain("\u001b");
  });
});

describe("reporting a benchmark that did not finish", () => {
  it("says in every report that a trial started and never finished, and does not count it", async () => {
    const { runDir } = await produceBenchmark(temp, {
      script: triggerScript,
      options: { kind: "trigger", arms: ["with_skill"], repeats: 2 },
    });
    const folder = "cases/t-neg/with_skill/trial-002";
    await rm(path.join(runDir, ...folder.split("/"), "run.json"));

    const result = await finalizeBenchmark(runDir, { now: NOW });
    const { json, markdown, html } = await readReports(result.files);
    const consoleText = renderConsole(result.summary, { notes: result.notes });

    expect(result.notes.interrupted).toEqual([folder]);
    expect(JSON.parse(json).artifacts.interruptedTrials).toEqual([folder]);
    expect(markdown).toContain("**INCOMPLETE**: 3 of 4 planned trials recorded, 1 missing");
    expect(markdown).toContain(`the trial in \`${folder}\` started but never finished`);
    expect(html).toContain(`<code>${folder}</code> started but never finished`);
    expect(consoleText).toContain(`${folder} started but never finished`);
    expect(consoleText).toContain("INCOMPLETE: 3 of 4 trials recorded");
    expect(result.summary.trigger).toMatchObject({
      trials: 3,
      graded: 3,
      confusion: { TP: 2, FN: 0, FP: 0, TN: 1 },
    });
  });
});

describe("a long transcript", () => {
  it("caps transcript previews at 64 KiB while separately previewing the final answer for review", async () => {
    const script: FakeScript = async (ctx) => {
      ctx.usage();
      for (let part = 1; part <= 5; part += 1) {
        ctx.assistantSays(`PART-${part} ${"x".repeat(19_000)}`);
      }
    };
    const { runDir } = await produceBenchmark(temp, {
      script,
      options: { kind: "trigger", arms: ["with_skill"] },
    });
    const { html } = await readReports((await finalizeBenchmark(runDir)).files);
    const onDisk = await readFile(
      path.join(runDir, "cases", "t-pos", "with_skill", "trial-001", "transcript.md"),
      "utf8",
    );

    expect(onDisk).toContain("PART-5");
    expect(html).toContain("PART-1");
    const outsideOutputControls = html.replace(
      /<fieldset class="review output-review"[\s\S]*?<\/fieldset>/g,
      "",
    );
    expect(outsideOutputControls).not.toContain("PART-5");
    expect(html).toContain("Recorded final answer (preview)");
    expect(html).toContain("PART-5");
    expect(html).toContain("Cut here for size; transcript.md in the trial folder has the rest.");
  });
});

describe("when the reports cannot be produced", () => {
  it("writes none of them if an artifact cannot be read", async () => {
    const { runDir } = await produceBenchmark(temp, { script: pairedScript });
    const before = await listDir(runDir);
    await writeFile(
      path.join(runDir, "cases", "exec-1", "with_skill", "trial-001", "run.json"),
      "{ not json",
    );

    await expect(finalizeBenchmark(runDir)).rejects.toMatchObject({ code: "INVALID_ARTIFACT" });

    expect(await listDir(runDir)).toEqual(before);
  });

  it("writes none of them if a transcript cannot be read", async () => {
    const { runDir } = await produceBenchmark(temp, { script: pairedScript });
    const transcript = path.join(
      runDir,
      "cases",
      "exec-1",
      "without_skill",
      "trial-001",
      "transcript.md",
    );
    await rm(transcript);
    await mkdir(transcript);
    const before = await listDir(runDir);

    await expect(finalizeBenchmark(runDir)).rejects.toMatchObject({ code: "LINK_REFUSED" });

    expect(await listDir(runDir)).toEqual(before);
  });

  it("refuses to write over something that is not a file, and names it", async () => {
    const { runDir } = await produceBenchmark(temp, { script: pairedScript });
    await mkdir(path.join(runDir, "review.html"));

    await expect(finalizeBenchmark(runDir)).rejects.toMatchObject({
      code: "LINK_REFUSED",
      message: expect.stringContaining("review.html"),
    });
  });
});
