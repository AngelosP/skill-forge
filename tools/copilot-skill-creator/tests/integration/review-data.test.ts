import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type LoadedBenchmark, readBenchmark } from "../../src/evals/artifacts.ts";
import { executeBenchmark } from "../../src/evals/executor.ts";
import { exportAnthropicBenchmark } from "../../src/reporting/anthropic-export.ts";
import { finalizeBenchmark } from "../../src/reporting/benchmark.ts";
import {
  loadReviewData,
  MAX_PREVIEW_BYTES,
  type OutputPreview,
} from "../../src/reporting/review-data.ts";
import type { Feedback } from "../../src/schemas/feedback.ts";
import { produceBenchmark } from "../support/benchmark.ts";
import type { FakeScript } from "../support/fake-port.ts";
import {
  executeDeps,
  executeOptions,
  fakeRuntime,
  makeBaseline,
  makeProject,
} from "../support/project.ts";
import { PIXEL_PNG_BASE64 } from "../support/render-input.ts";
import { TempDirs, tryLinkDir } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const NOW = () => new Date("2026-11-15T12:00:00.000Z");
const TOKEN = `github_pat_${"A1b2C3d4".repeat(4)}`;
const ONLY_EXEC = { selection: { caseIds: ["exec-1"], tags: [] } };

/** Writes every kind of file the page previews; the test then swaps in bytes text cannot hold. */
const writesFiles: FakeScript = async (ctx) => {
  const withSkill = ctx.options.skillDirectories.length > 0;
  ctx.usage();
  if (withSkill) ctx.invokeSkill("demo-skill");
  await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: withSkill ? 2 : 0 }));
  for (const name of ["notes.md", "big.txt", "chart.png", "blob.bin", "latin1.txt"]) {
    await ctx.writeWorkspaceFile(name, "placeholder");
  }
  await ctx.writeWorkspaceFile("broken.json", "{");
  await ctx.writeWorkspaceFile("gone.txt", "removed after the run");
  await ctx.writeWorkspaceFile("folder.txt", "replaced by a folder after the run");
  ctx.assistantSays("Wrote the files.");
};

function outputsOf(runDir: string, arm: string): string {
  return path.join(runDir, "cases", "exec-1", arm, "trial-001", "outputs");
}

function previewsOf(
  previews: Map<string, Map<string, OutputPreview>>,
  loaded: LoadedBenchmark,
  arm: string,
): Map<string, OutputPreview> {
  const trial = loaded.trials.find(({ run }) => run.evalId === "exec-1" && run.arm === arm);
  const found = trial === undefined ? undefined : previews.get(trial.run.runId);
  if (!found) throw new Error(`No previews for ${arm}`);
  return found;
}

async function benchmarkWithFiles(): Promise<string> {
  const { runDir } = await produceBenchmark(temp, { script: writesFiles, options: ONLY_EXEC });
  const outputs = outputsOf(runDir, "with_skill");
  await writeFile(path.join(outputs, "notes.md"), `# Notes\n\nSigned with ${TOKEN}\n`);
  // The cut at 64 KiB falls inside "é", which takes two bytes.
  const big = Buffer.concat([
    Buffer.alloc(MAX_PREVIEW_BYTES - 1, "a"),
    Buffer.from("é and more", "utf8"),
  ]);
  await writeFile(path.join(outputs, "big.txt"), big);
  await writeFile(path.join(outputs, "chart.png"), Buffer.from(PIXEL_PNG_BASE64, "base64"));
  await writeFile(path.join(outputs, "blob.bin"), Buffer.from([0x50, 0x4b, 0x00, 0x01]));
  await writeFile(path.join(outputs, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  await rm(path.join(outputs, "gone.txt"));
  await rm(path.join(outputs, "folder.txt"));
  await mkdir(path.join(outputs, "folder.txt"));
  return runDir;
}

function feedbackFor(
  benchmarkId: string,
  snapshotSha256: string,
  overrides: Partial<Feedback> = {},
): Feedback {
  return {
    schemaVersion: 1,
    benchmarkId,
    skill: { name: "demo-skill", snapshotSha256 },
    exportedAt: "2026-11-16T09:30:00.000Z",
    status: "complete",
    overall: { decision: "needs-work", comment: "Explain the total." },
    reviews: [
      { caseId: "exec-1", decision: "needs-work", comment: "Say how the total was found." },
    ],
    ...overrides,
  };
}

describe("previews of the files a trial wrote", () => {
  it("shows each saved file as text, an image or the reason it cannot", async () => {
    const runDir = await benchmarkWithFiles();
    const loaded = await readBenchmark(runDir);
    const { previews, notes } = await loadReviewData(loaded);
    const shown = previewsOf(previews, loaded, "with_skill");

    expect(notes).toEqual([]);
    expect(shown.get("report.json")).toEqual({
      kind: "text",
      format: "json",
      text: '{"total":2}',
      truncated: false,
      validJson: true,
    });
    expect(shown.get("broken.json")).toMatchObject({ kind: "text", validJson: false });
    expect(shown.get("notes.md")).toEqual({
      kind: "text",
      format: "markdown",
      text: "# Notes\n\nSigned with [REDACTED:github-token]\n",
      truncated: false,
      validJson: null,
    });
    expect(shown.get("chart.png")).toEqual({
      kind: "image",
      mime: "image/png",
      base64: PIXEL_PNG_BASE64,
    });
    expect(shown.get("blob.bin")).toEqual({ kind: "none", reason: "it is not UTF-8 text" });
    expect(shown.get("latin1.txt")).toEqual({ kind: "none", reason: "it is not UTF-8 text" });
    expect(shown.get("gone.txt")).toEqual({ kind: "none", reason: "the saved copy is missing" });
    expect(shown.get("folder.txt")).toEqual({
      kind: "none",
      reason: "the saved copy is not a regular file, so it is not read",
    });
  });

  it("cuts a long file at 64 KiB without splitting a character", async () => {
    const runDir = await benchmarkWithFiles();
    const loaded = await readBenchmark(runDir);
    const { previews } = await loadReviewData(loaded);
    const big = previewsOf(previews, loaded, "with_skill").get("big.txt");
    expect(big).toMatchObject({ kind: "text", truncated: true, validJson: null });
    if (big?.kind !== "text") throw new Error("big.txt has no text preview");
    expect(big.text).toBe("a".repeat(MAX_PREVIEW_BYTES - 1));
  });

  it("says when a trial's outputs folder is gone, and the PNG the tests embed is one", async () => {
    const runDir = await benchmarkWithFiles();
    await rm(outputsOf(runDir, "without_skill"), { recursive: true });
    const loaded = await readBenchmark(runDir);
    const { previews } = await loadReviewData(loaded);
    expect(previewsOf(previews, loaded, "without_skill").get("report.json")).toEqual({
      kind: "none",
      reason: "the trial's outputs folder is missing or is not a folder",
    });
    const png = Buffer.from(PIXEL_PNG_BASE64, "base64");
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });
});

describe("the difference from an earlier version", () => {
  async function comparedBenchmark(): Promise<string> {
    const project = await makeProject(temp);
    const baseline = await makeBaseline(project);
    const { runner } = fakeRuntime({ script: writesFiles });
    const result = await executeBenchmark(
      executeOptions(project, {
        ...ONLY_EXEC,
        arms: ["with_skill", "previous_skill"],
        baseline: { skill: baseline, storeSnapshotId: null },
      }),
      executeDeps(project, runner),
    );
    return result.runDir;
  }

  it("compares the two snapshots in the benchmark folder", async () => {
    const runDir = await comparedBenchmark();
    const { versions, notes } = await loadReviewData(await readBenchmark(runDir));
    expect(notes).toEqual([]);
    expect(versions).toMatchObject({
      before: { name: "demo-skill", snapshotId: null },
      after: { name: "demo-skill" },
      diff: { identical: false, counts: { modified: 1 } },
    });
    expect(versions?.before.description).toBe(versions?.after.description);
    expect(versions?.diff.changes.map((change) => change.path)).toEqual(["SKILL.md"]);
  });

  it("uses the physical old_skill folder for archived previews, links and exported files", async () => {
    const dir = await comparedBenchmark();
    const manifestFile = path.join(dir, "manifest.json");
    const { reportFormat: _format, ...current } = JSON.parse(await readFile(manifestFile, "utf8"));
    // Reconstruct the earlier writer's contract in this disposable run, not the golden archives.
    await writeFile(
      manifestFile,
      JSON.stringify(current)
        .replaceAll('"previous_skill"', '"old_skill"')
        .replace('"storeSnapshotId"', '"snapshotId"'),
    );
    const arm = path.join(dir, "cases", "exec-1", "old_skill");
    await rename(path.join(dir, "cases", "exec-1", "previous_skill"), arm);
    const file = path.join(arm, "trial-001", "run.json");
    await writeFile(file, (await readFile(file, "utf8")).replaceAll("previous_skill", "old_skill"));
    const loaded = await readBenchmark(dir);
    const previous = loaded.trials.find(({ run }) => run.arm === "previous_skill");
    if (!previous) throw new Error("archived version trial missing");
    expect(loaded.warnings).toEqual([]);
    const review = await loadReviewData(loaded);
    expect(review.previews.get(previous.run.runId)?.get("report.json")).toMatchObject({
      kind: "text",
      validJson: true,
    });
    const { files } = await finalizeBenchmark(dir, { loaded });
    expect(await readFile(files.html, "utf8")).toContain(
      'href="cases/exec-1/old_skill/trial-001/outputs/report.json"',
    );
    const out = await temp.make("archived-export");
    await exportAnthropicBenchmark(loaded, out);
    expect(
      await readFile(path.join(out, "eval-1", "previous_skill", "run-1", "outputs", "report.json")),
    ).toEqual(await readFile(path.join(arm, "trial-001", "outputs", "report.json")));
  });

  it("does not embed a linked snapshot root in a version diff", async () => {
    const dir = await comparedBenchmark();
    const original = path.join(dir, "baseline.snapshot");
    const outside = path.join(await temp.make("other-snapshot"), "baseline");
    await rename(original, outside);
    expect(await tryLinkDir(outside, original, "junction")).toBe(true);
    const review = await loadReviewData(await readBenchmark(dir));
    expect(review.versions).toBeNull();
    expect(review.notes.join("\n")).toContain("Not a plain snapshot file");
  });
  it("is a note, not a failure, when a snapshot is gone, and the report is still written", async () => {
    const runDir = await comparedBenchmark();
    await rm(path.join(runDir, "baseline.snapshot"), { recursive: true });
    const { versions, notes } = await loadReviewData(await readBenchmark(runDir));
    expect(versions).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^The difference from the earlier version could not be read: /);

    const result = await finalizeBenchmark(runDir, { now: NOW });
    const page = await readFile(result.files.html, "utf8");
    expect(page).not.toContain('id="versions"');
    expect(page).toContain(
      "<strong>Note:</strong> The difference from the earlier version could not be read: ",
    );
  });

  it("is left out when the benchmark had no earlier version", async () => {
    const runDir = await benchmarkWithFiles();
    expect((await loadReviewData(await readBenchmark(runDir))).versions).toBeNull();
  });
});

describe("feedback.json in the benchmark folder", () => {
  async function withFeedback(content: string | ((loaded: Feedback) => string)) {
    const runDir = await benchmarkWithFiles();
    const loaded = await readBenchmark(runDir);
    const { benchmarkId, skill } = loaded.manifest;
    const valid = feedbackFor(benchmarkId, skill.snapshotSha256);
    await writeFile(
      path.join(runDir, "feedback.json"),
      typeof content === "string" ? content : content(valid),
    );
    return { runDir, loaded, valid };
  }

  it("is loaded when it is this benchmark's review", async () => {
    const { loaded, valid } = await withFeedback((feedback) => JSON.stringify(feedback));
    const { feedback, notes } = await loadReviewData(loaded);
    expect(notes).toEqual([]);
    expect(feedback).toEqual(valid);
  });

  it.each([
    [
      "is not JSON",
      () => "{",
      /^feedback\.json in this folder is not shown: it is not valid JSON \(/,
    ],
    [
      "is in another format",
      (feedback: Feedback) => JSON.stringify({ ...feedback, extra: true }),
      /^feedback\.json in this folder is not shown: it does not match the feedback format \(/,
    ],
    [
      "claims to be complete with a case unreviewed",
      (feedback: Feedback) =>
        JSON.stringify({
          ...feedback,
          reviews: [{ caseId: "exec-1", decision: "unreviewed", comment: "" }],
        }),
      /it does not match the feedback format \(status: a case is not reviewed, so the status is "in-progress"\)\.$/,
    ],
    [
      "is another benchmark's review",
      (feedback: Feedback) => JSON.stringify({ ...feedback, benchmarkId: "other-benchmark" }),
      /^feedback\.json in this folder is not shown: it is the review of another benchmark, other-benchmark\.$/,
    ],
    [
      "is larger than 1 MiB",
      () => " ".repeat(1024 * 1024 + 1),
      /^feedback\.json in this folder is not shown: it is larger than 1 MiB\.$/,
    ],
  ])("is left alone, with a note, when it %s", async (_, content, note) => {
    const { runDir, loaded } = await withFeedback(content);
    const before = await readFile(path.join(runDir, "feedback.json"), "utf8");
    const { feedback, notes } = await loadReviewData(loaded);
    expect(feedback).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(note);
    expect(await readFile(path.join(runDir, "feedback.json"), "utf8")).toBe(before);
  });

  it("is left alone when it is a folder", async () => {
    const runDir = await benchmarkWithFiles();
    await mkdir(path.join(runDir, "feedback.json"));
    const { feedback, notes } = await loadReviewData(await readBenchmark(runDir));
    expect(feedback).toBeNull();
    expect(notes).toEqual(["feedback.json in this folder is not shown: it is not a regular file."]);
  });
});

describe("the review page a finished benchmark gets", () => {
  it("previews the saved files and starts from the review already in the folder", async () => {
    const runDir = await benchmarkWithFiles();
    const loaded = await readBenchmark(runDir);
    const feedback = feedbackFor(loaded.manifest.benchmarkId, loaded.manifest.skill.snapshotSha256);
    await writeFile(path.join(runDir, "feedback.json"), JSON.stringify(feedback));

    const result = await finalizeBenchmark(runDir, { now: NOW });
    const page = await readFile(result.files.html, "utf8");

    expect(page).toContain(
      '<a href="cases/exec-1/with_skill/trial-001/outputs/report.json"><code>report.json</code></a>',
    );
    expect(page).toContain("{&quot;total&quot;:2}");
    expect(page).toContain(`<img src="data:image/png;base64,${PIXEL_PNG_BASE64}" alt="chart.png">`);
    expect(page).toContain("[REDACTED:github-token]");
    expect(page).not.toContain(TOKEN);
    expect(page).toContain('<option value="needs-work" selected>Needs work</option>');
    expect(page).toContain(">\nSay how the total was found.</textarea>");
    expect(page).toContain(">\nExplain the total.</textarea>");
    expect(await readFile(path.join(runDir, "feedback.json"), "utf8")).toBe(
      JSON.stringify(feedback),
    );
  });
});
