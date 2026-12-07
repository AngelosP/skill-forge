import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLES_ADD_HELP } from "../../src/cli/commands/examples-add.ts";
import { REVIEW_LOAD_HELP } from "../../src/cli/commands/review-load.ts";
import { main } from "../../src/cli/main.ts";
import {
  type LoadedBenchmark,
  readBenchmark,
  recordedTrialPaths,
} from "../../src/evals/artifacts.ts";
import { exampleSha256 } from "../../src/evals/examples.ts";
import { fence } from "../../src/evals/transcript.ts";
import { finalizeBenchmark } from "../../src/reporting/benchmark.ts";
import { loadReviewData } from "../../src/reporting/review-data.ts";
import {
  loadReviewOutputs,
  loadVerdicts,
  pendingVerdicts,
  validateReviewVerdicts,
} from "../../src/reporting/verdicts.ts";
import type { Example, ExamplesStore } from "../../src/schemas/examples.ts";
import { type Feedback, feedbackSchema } from "../../src/schemas/feedback.ts";
import { type Verdicts, verdictsSchema } from "../../src/schemas/verdicts.ts";
import { addExamples } from "../../src/skills/add-examples.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { produceBenchmark } from "../support/benchmark.ts";
import { cliHarness } from "../support/cli.ts";
import { makeProject } from "../support/project.ts";
import { TempDirs, tryLinkDir, tryLinkFile } from "../support/tmp.ts";

const fail = vi.hoisted(() => ({ rename: false }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const rename: typeof actual.rename = async (...args) => {
    if (fail.rename) throw Object.assign(new Error("rename refused"), { code: "EACCES" });
    return actual.rename(...args);
  };
  return { ...actual, rename };
});

const temp = new TempDirs();
afterAll(() => temp.cleanup());
afterEach(() => {
  fail.rename = false;
});

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const example = (id = "one"): Example => ({
  id,
  task: "Describe a refund.",
  output: "Your refund arrives Friday.",
  verdict: "liked",
});
const store = (examples: Example[] = [example()]): ExamplesStore => ({
  schemaVersion: 1,
  skillName: "demo-skill",
  examples,
});

function firstOf<T>(items: readonly T[]): T {
  const [first] = items;
  if (first === undefined) throw new Error("Missing first fixture entry");
  return first;
}

async function benchmark() {
  const result = await produceBenchmark(temp, {
    script: async (ctx) => {
      ctx.assistantSays("The exact recorded answer.\nNo replacement.");
      await ctx.writeWorkspaceFile("report.json", '{"total":2}');
    },
  });
  const loaded = await readBenchmark(result.runDir);
  const outputs = await loadReviewOutputs(loaded);
  const record = pendingVerdicts(loaded.manifest.skill, loaded.manifest.benchmarkId, outputs);
  const first = record.outputs[0];
  if (!first) throw new Error("Missing first output");
  first.verdict = "approved";
  first.saveAsExample = true;
  first.note = "Keep the tone.";
  const from = path.join(result.project.root, "incoming-verdicts.json");
  await writeFile(from, json(record));
  return { ...result, loaded, outputs, record, first, from };
}

async function source(value: unknown = store()) {
  const project = await makeProject(temp);
  const from = path.join(project.root, "incoming-examples.json");
  await writeFile(from, json(value));
  const file = path.join(project.skillDir, "evals", "examples.json");
  return { project, from, file };
}

async function seedFeedback(loaded: LoadedBenchmark): Promise<Feedback> {
  const caseIds = [...new Set(loaded.trials.map(({ run }) => run.evalId))];
  const feedback: Feedback = {
    schemaVersion: 1,
    benchmarkId: loaded.manifest.benchmarkId,
    skill: {
      name: loaded.manifest.skill.name,
      snapshotSha256: loaded.manifest.skill.snapshotSha256,
    },
    exportedAt: "2026-01-02T03:04:05.000Z",
    status: caseIds.length > 2 ? "in-progress" : "complete",
    overall: { decision: "needs-work", comment: "Independent overall feedback.\nKeep this." },
    reviews: caseIds.map((caseId, index) => ({
      caseId,
      decision: index === 0 ? "good" : index === 1 ? "needs-work" : "unreviewed",
      comment: `Separate case feedback ${index} — café.\nNot an output verdict.`,
    })),
  };
  await writeFile(
    path.join(loaded.dir, "feedback.json"),
    `${JSON.stringify(feedback, null, "\t").replaceAll("\n", "\r\n")}\r\n`,
  );
  return feedback;
}

async function snapshotFiles(root: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else files.set(path.relative(root, file), await readFile(file));
    }
  };
  await walk(root);
  return files;
}

function expectOnlyChanged(
  before: Map<string, Buffer>,
  after: Map<string, Buffer>,
  changed: string[],
): void {
  expect([...after.keys()]).toEqual([...before.keys()]);
  expect(
    [...before.keys()].filter(
      (file) => !before.get(file)?.equals(after.get(file) ?? Buffer.alloc(0)),
    ),
  ).toEqual(changed);
}

interface ReviewElement {
  value: string;
  checked: boolean;
  click(): void;
  dispatchEvent(event: object): boolean;
}

interface ReviewWindow {
  readonly document: { querySelector(selector: string): ReviewElement | null };
  readonly URL: {
    createObjectURL?: (blob: { text(): Promise<string> }) => string;
    revokeObjectURL?: (url: string) => void;
  };
  readonly Event: new (type: string, init?: { bubbles?: boolean }) => object;
  eval(code: string): unknown;
  close(): void;
}

/** Runs the generated file's own script and captures its downloads, as in the user-path test. */
async function onReviewPage<T>(
  file: string,
  use: (page: {
    choose(selector: string, value: string): void;
    selectExample(selector: string): void;
    download(selector: string): Promise<string>;
  }) => Promise<T>,
): Promise<T> {
  const errors: string[] = [];
  const dom = new JSDOM(await readFile(file, "utf8"), {
    url: pathToFileURL(file).href,
    runScripts: "dangerously",
    virtualConsole: new VirtualConsole().on("jsdomError", (error) => errors.push(error.message)),
  });
  const window = dom.window as ReviewWindow;
  try {
    const downloads: { text(): Promise<string> }[] = [];
    window.URL.createObjectURL = (blob) => {
      downloads.push(blob);
      return `blob:null/${downloads.length}`;
    };
    window.URL.revokeObjectURL = () => undefined;
    window.eval(`document.addEventListener("click", (event) => {
      if (event.target.closest("a[download]")) event.preventDefault();
    });`);
    const find = (selector: string) => {
      const element = window.document.querySelector(selector);
      if (!element) throw new Error(`The page has no ${selector}`);
      return element;
    };
    return await use({
      choose: (selector, value) => {
        const element = find(selector);
        element.value = value;
        element.dispatchEvent(new window.Event("input", { bubbles: true }));
        element.dispatchEvent(new window.Event("change", { bubbles: true }));
      },
      selectExample: (selector) => {
        const element = find(selector);
        element.checked = true;
        element.dispatchEvent(new window.Event("change", { bubbles: true }));
      },
      download: async (selector) => {
        const index = downloads.length;
        find(selector).click();
        const blob = downloads[index];
        if (!blob) throw new Error(`No download from ${selector}`);
        return blob.text();
      },
    });
  } finally {
    window.close();
    expect(errors).toEqual([]);
  }
}

describe("offline review load and examples add commands", () => {
  it.each([
    [["review", "load"], REVIEW_LOAD_HELP],
    [["examples", "add"], EXAMPLES_ADD_HELP],
  ])("pins help and rejects missing, extra and unknown arguments: %j", async (command, help) => {
    const project = await makeProject(temp);
    const h = cliHarness(project);
    expect(await main([...command, "--help"], h.ctx)).toBe(0);
    expect(h.stdout()).toBe(help);
    for (const args of [[], ["x"], ["x", "y"], ["x", "--unknown"], ["x", "--from", ""]]) {
      expect(await main([...command, ...args], cliHarness(project).ctx)).toBe(2);
    }
    expect(await main(["examples", "add", "x", "--from", "a", "--review", "b"], h.ctx)).toBe(2);
    expect(h.loads()).toBe(0);
  });

  it("loads canonical verdicts, fills missing pending, rebuilds controls and never rewrites grades", async () => {
    const setup = await benchmark();
    const { project, runDir, loaded, record, first, from } = setup;
    record.outputs = [first];
    await writeFile(from, json(record));
    const gradeFile = recordedTrialPaths(runDir, firstOf(loaded.trials).run).gradingFile;
    const gradesBefore = await readFile(gradeFile);
    const file = path.join(runDir, "verdicts.json");
    const dry = cliHarness(project);
    expect(
      await main(["review", "load", runDir, "--from", from, "--dry-run", "--json"], dry.ctx),
    ).toBe(0);
    expect(JSON.parse(dry.stdout())).toMatchObject({
      dryRun: true,
      written: false,
      complete: false,
      pending: loaded.trials.length - 1,
    });
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    const h = cliHarness(project);
    expect(await main(["review", "load", runDir, "--from", from, "--json"], h.ctx)).toBe(0);
    const saved = JSON.parse(await readFile(file, "utf8")) as Verdicts;
    expect(verdictsSchema.safeParse(saved).success).toBe(true);
    expect(saved.outputs).toHaveLength(loaded.trials.length);
    expect(
      saved.outputs
        .slice(1)
        .every((entry) => entry.verdict === "pending" && !Object.hasOwn(entry, "saveAsExample")),
    ).toBe(true);
    const before = (await stat(file)).mtimeMs;
    expect((await loadVerdicts(runDir, from)).written).toBe(false);
    expect((await stat(file)).mtimeMs).toBe(before);
    const review = await loadReviewData(loaded);
    expect(review.verdicts).toEqual(saved);
    await finalizeBenchmark(runDir);
    const html = await readFile(path.join(runDir, "review.html"), "utf8");
    expect(html).toContain('id="verdicts-export"');
    expect(html).toContain('value="approved" selected');
    expect(await readFile(gradeFile)).toEqual(gradesBefore);
    expect(h.loads() + dry.loads()).toBe(0);
    expect((await readFile(file)).subarray(0, 3)).not.toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  });

  it("hashes the complete parsed answer after a large transcript prefix, not its preview", async () => {
    const setup = await benchmark();
    const run = firstOf(setup.loaded.trials).run;
    const answer = `token=not-a-secret\n${"complete ".repeat(12000)}tail`;
    await writeFile(
      recordedTrialPaths(setup.runDir, run).transcriptFile,
      `${"Earlier messages.\n".repeat(9000)}\n## Final answer\n\n\`\`\`text\n${answer}\n\`\`\`\n`,
    );
    const outputs = await loadReviewOutputs(setup.loaded);
    expect(outputs[0]?.answer).toBe(answer);
    expect(outputs[0]?.answerSha256).toBe(sha256Hex(answer));
    await expect(loadVerdicts(setup.runDir, setup.from)).rejects.toThrow("digest does not match");
    await expect(stat(path.join(setup.runDir, "verdicts.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([
    ["oversized", () => "x".repeat(5 * 1024 * 1024 + 1), "byte limit"],
    ["invalid UTF-8", () => Buffer.from([0xff]), "UTF-8"],
  ] as const)(
    "keeps bounded reporting and case feedback when a full transcript is %s",
    async (_label, transcript, problem) => {
      const setup = await benchmark();
      const feedback = await seedFeedback(setup.loaded);
      await loadVerdicts(setup.runDir, setup.from);
      const previous = await loadReviewData(setup.loaded);
      const paths = recordedTrialPaths(setup.runDir, firstOf(setup.loaded.trials).run);
      const grades = await readFile(paths.gradingFile);
      await writeFile(paths.transcriptFile, transcript());
      const before = await snapshotFiles(setup.project.root);
      await expect(loadVerdicts(setup.runDir, setup.from)).rejects.toThrow(problem);
      await expect(addExamples(setup.project.skillDir, { review: setup.runDir })).rejects.toThrow(
        problem,
      );
      expect(await snapshotFiles(setup.project.root)).toEqual(before);
      await expect(finalizeBenchmark(setup.runDir)).resolves.toMatchObject({
        runDir: setup.runDir,
      });
      const review = await loadReviewData(setup.loaded);
      expect(review).not.toHaveProperty("outputs");
      expect(review).not.toHaveProperty("verdicts");
      expect(review.previews).toEqual(previous.previews);
      expect(review.feedback).toEqual(feedback);
      expect(review.notes.join("\n")).toContain("complete recorded answers");
      expect(review.notes.join("\n")).toContain(problem);
      const html = await readFile(path.join(setup.runDir, "review.html"), "utf8");
      expect(html).toContain("complete recorded answers");
      expect(html).toContain(problem);
      expect(html).toContain('id="review-export"');
      expect(html).toContain(feedback.reviews[0]?.comment);
      expect(html).not.toContain('id="verdicts-export"');
      expect(html).not.toContain('id="verdicts-load"');
      expect(html).not.toContain('<fieldset class="review output-review"');
      expect(await readFile(paths.gradingFile)).toEqual(grades);
      for (const name of ["feedback.json", "verdicts.json"]) {
        const file = path.join(setup.runDir, name);
        expect(await readFile(file)).toEqual(before.get(path.relative(setup.project.root, file)));
      }
    },
  );

  it("preserves every file in dry-run and changes only the intended existing destination on import", async () => {
    const setup = await benchmark();
    await seedFeedback(setup.loaded);
    const verdictFile = path.join(setup.runDir, "verdicts.json");
    await writeFile(
      verdictFile,
      `${JSON.stringify(pendingVerdicts(setup.loaded.manifest.skill, setup.record.benchmarkId, setup.outputs))}\r\n`,
    );
    const examplesFile = path.join(setup.project.skillDir, "evals", "examples.json");
    await writeFile(examplesFile, `${JSON.stringify(store(), null, "\t")}\r\n`);
    const incoming = path.join(setup.project.root, "incoming-examples.json");
    await writeFile(
      incoming,
      json(store([{ ...example("second"), output: "A distinct imported example." }])),
    );
    const commands = [
      { args: ["review", "load", setup.runDir, "--from", setup.from], file: verdictFile },
      {
        args: ["examples", "add", setup.project.skillDir, "--review", setup.runDir],
        file: examplesFile,
      },
      {
        args: ["examples", "add", setup.project.skillDir, "--from", incoming],
        file: examplesFile,
      },
    ];
    for (const { args, file } of commands) {
      const before = await snapshotFiles(setup.project.root);
      const dry = cliHarness(setup.project);
      expect(await main([...args, "--dry-run", "--json"], dry.ctx)).toBe(0);
      expect(JSON.parse(dry.stdout())).toMatchObject({ dryRun: true, written: false });
      expect(await snapshotFiles(setup.project.root)).toEqual(before);
      const write = cliHarness(setup.project);
      expect(await main([...args, "--json"], write.ctx)).toBe(0);
      expect(JSON.parse(write.stdout())).toMatchObject({ written: true });
      expectOnlyChanged(before, await snapshotFiles(setup.project.root), [
        path.relative(setup.project.root, file),
      ]);
      expect(dry.loads() + write.loads()).toBe(0);
    }
  });

  it("round-trips real page downloads through review load, report and examples add twice", async () => {
    const cases = [1, 2, 3].map((number) => ({
      id: `roundtrip-${number}`,
      kind: "execution",
      prompt: `Write report number ${number}.`,
      assertions: [{ id: "report", type: "file-exists", path: "report.json" }],
    }));
    const answerFor = (prompt: string) => `  ${prompt}\nCafé <answer> & "quotes".\n\nExact tail.  `;
    const setup = await produceBenchmark(temp, {
      suite: { schemaVersion: 1, id: "roundtrip", skillName: "demo-skill", cases },
      options: { arms: ["with_skill"] },
      script: async (ctx) => {
        ctx.invokeSkill();
        ctx.assistantSays(answerFor(ctx.prompt));
        await ctx.writeWorkspaceFile("report.json", '{"total":2}');
      },
    });
    const loaded = await readBenchmark(setup.runDir);
    const feedback = await seedFeedback(loaded);
    const feedbackFile = path.join(setup.runDir, "feedback.json");
    const feedbackBytes = await readFile(feedbackFile);
    const outputs = await loadReviewOutputs(loaded);
    expect(outputs).toHaveLength(3);
    expect(outputs.map((output) => output.answer)).toEqual(
      cases.map((testCase) => answerFor(testCase.prompt)),
    );
    const notes = [
      "Keep this.\nCafé <liked>.",
      "Not my tone.\n<script>plain text</script>",
      "Later.",
    ];
    const expected = outputs.map(({ evalId, arm, trial, task }, index) => ({
      evalId,
      arm,
      trial,
      answerSha256: sha256Hex(answerFor(task)),
      verdict: index === 0 ? "approved" : index === 1 ? "rejected" : "pending",
      note: notes[index],
      ...(index < 2 ? { saveAsExample: true } : {}),
    }));
    const examplesFile = path.join(setup.project.skillDir, "evals", "examples.json");
    const from = path.join(setup.project.root, "downloaded-verdicts.json");
    const h = cliHarness(setup.project);
    expect(await main(["report", setup.runDir], h.ctx)).toBe(0);
    let examplesBytes: Buffer | undefined;
    for (const round of [1, 2]) {
      const text = await onReviewPage(path.join(setup.runDir, "review.html"), async (page) => {
        if (round === 1) {
          for (const entry of expected) {
            const box = `[data-output-review][data-eval-id="${entry.evalId}"][data-arm="${entry.arm}"][data-trial="${entry.trial}"]`;
            page.choose(`${box} select`, entry.verdict);
            page.choose(`${box} textarea`, entry.note ?? "");
            if (entry.saveAsExample) page.selectExample(`${box} input[type="checkbox"]`);
          }
        }
        const downloaded = await page.download("#verdicts-export");
        const verdicts = verdictsSchema.parse(JSON.parse(downloaded));
        expect(verdicts.outputs).toEqual(expected);
        const caseFeedback = feedbackSchema.parse(
          JSON.parse(await page.download("#review-export")),
        );
        expect({ ...caseFeedback, exportedAt: feedback.exportedAt }).toEqual(feedback);
        return downloaded;
      });
      await writeFile(from, text);
      const load = cliHarness(setup.project);
      expect(await main(["review", "load", setup.runDir, "--from", from, "--json"], load.ctx)).toBe(
        0,
      );
      expect(JSON.parse(load.stdout())).toMatchObject({ complete: false, pending: 1 });
      const saved = verdictsSchema.parse(
        JSON.parse(await readFile(path.join(setup.runDir, "verdicts.json"), "utf8")),
      );
      expect(saved).toEqual(JSON.parse(text));
      expect(await main(["report", setup.runDir], h.ctx)).toBe(0);
      const add = cliHarness(setup.project);
      expect(
        await main(
          ["examples", "add", setup.project.skillDir, "--review", setup.runDir, "--json"],
          add.ctx,
        ),
      ).toBe(0);
      const result = JSON.parse(add.stdout());
      expect(result).toMatchObject({ written: round === 1, total: 2 });
      expect(result.added).toHaveLength(round === 1 ? 2 : 0);
      expect(result.skipped).toHaveLength(round === 1 ? 0 : 2);
      const bytes = await readFile(examplesFile);
      const examples = (JSON.parse(bytes.toString("utf8")) as ExamplesStore).examples;
      expect(examples).toHaveLength(2);
      for (const [index, entry] of examples.entries()) {
        const output = outputs[index];
        if (!output) throw new Error("Missing recorded output");
        expect(entry).toMatchObject({
          task: output.task,
          output: answerFor(output.task),
          verdict: index === 0 ? "liked" : "not-me",
          note: notes[index],
          source: {
            kind: "review",
            benchmarkId: loaded.manifest.benchmarkId,
            evalId: output.evalId,
            arm: output.arm,
            trial: output.trial,
          },
        });
        expect(sha256Hex(entry.output)).toBe(expected[index]?.answerSha256);
      }
      if (examplesBytes !== undefined) expect(bytes).toEqual(examplesBytes);
      examplesBytes = bytes;
      expect(await readFile(feedbackFile)).toEqual(feedbackBytes);
      expect(load.loads() + add.loads()).toBe(0);
    }
    expect(h.loads()).toBe(0);
  });

  it.each([
    [
      "run",
      (r: Verdicts) => {
        r.benchmarkId = "wrong-run";
      },
    ],
    [
      "snapshot",
      (r: Verdicts) => {
        r.skill.snapshotSha256 = "f".repeat(64);
      },
    ],
    [
      "name",
      (r: Verdicts) => {
        r.skill.name = "wrong-skill";
      },
    ],
    [
      "unknown output",
      (r: Verdicts) => {
        firstOf(r.outputs).trial = 999;
      },
    ],
    [
      "digest",
      (r: Verdicts) => {
        firstOf(r.outputs).answerSha256 = "e".repeat(64);
      },
    ],
    [
      "unknown field",
      (r: Verdicts) => {
        Object.assign(firstOf(r.outputs), { extra: true });
      },
    ],
    [
      "note bound",
      (r: Verdicts) => {
        firstOf(r.outputs).note = "x".repeat(1001);
      },
    ],
  ])("rejects invalid %s even in dry-run", async (_label, mutate) => {
    const setup = await benchmark();
    mutate(setup.record);
    await writeFile(setup.from, json(setup.record));
    const h = cliHarness(setup.project);
    expect(
      await main(["review", "load", setup.runDir, "--from", setup.from, "--dry-run"], h.ctx),
    ).toBe(3);
    await expect(stat(path.join(setup.runDir, "verdicts.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const review = await loadReviewData(setup.loaded);
    expect(review.verdicts).toBeNull();
  });

  it("makes pending/completeness explicit for future resume callers", async () => {
    const { loaded, record, outputs } = await benchmark();
    const partial = validateReviewVerdicts(record, loaded.manifest, outputs);
    expect(partial.complete).toBe(false);
    expect(partial.pending).toBe(outputs.length - 1);
    for (const entry of record.outputs) entry.verdict = "rejected";
    expect(validateReviewVerdicts(record, loaded.manifest, outputs)).toMatchObject({
      complete: true,
      pending: 0,
      problems: [],
    });
  });

  it("reports invalid saved verdicts rather than retaining their decisions on rebuild", async () => {
    const setup = await benchmark();
    setup.first.answerSha256 = "e".repeat(64);
    await writeFile(path.join(setup.runDir, "verdicts.json"), json(setup.record));
    const review = await loadReviewData(setup.loaded);
    expect(review.verdicts).toBeNull();
    expect(review.notes.join("\n")).toContain("digest does not match");
    await expect(addExamples(setup.project.skillDir, { review: setup.runDir })).rejects.toThrow(
      "digest does not match",
    );
  });

  it("requires a saved review and writes no store when nothing was explicitly selected", async () => {
    const setup = await benchmark();
    await expect(addExamples(setup.project.skillDir, { review: setup.runDir })).rejects.toThrow(
      "No saved verdicts.json",
    );
    setup.first.saveAsExample = false;
    await writeFile(setup.from, json(setup.record));
    await loadVerdicts(setup.runDir, setup.from);
    expect(await addExamples(setup.project.skillDir, { review: setup.runDir })).toMatchObject({
      added: [],
      written: false,
      total: 0,
    });
    await expect(
      stat(path.join(setup.project.skillDir, "evals", "examples.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("imports only saved explicitly selected decisions, with exact text, mapping and provenance", async () => {
    const setup = await benchmark();
    await loadVerdicts(setup.runDir, setup.from);
    const h = cliHarness(setup.project);
    expect(
      await main(
        [
          "examples",
          "add",
          setup.project.skillDir,
          "--review",
          setup.runDir,
          "--dry-run",
          "--json",
        ],
        h.ctx,
      ),
    ).toBe(0);
    const file = path.join(setup.project.skillDir, "evals", "examples.json");
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    const added = await addExamples(setup.project.skillDir, { review: setup.runDir });
    expect(added.added).toHaveLength(1);
    const saved = JSON.parse(await readFile(file, "utf8")) as ExamplesStore;
    expect(saved.examples[0]).toMatchObject({
      task: firstOf(setup.outputs).task,
      output: firstOf(setup.outputs).answer,
      verdict: "liked",
      note: "Keep the tone.",
      source: {
        kind: "review",
        benchmarkId: setup.record.benchmarkId,
        evalId: setup.first.evalId,
        arm: setup.first.arm,
        trial: setup.first.trial,
      },
    });
    const before = await readFile(file);
    const repeated = await addExamples(setup.project.skillDir, { review: setup.runDir });
    expect(repeated).toMatchObject({ added: [], written: false });
    expect(repeated.skipped).toHaveLength(1);
    expect(await readFile(file)).toEqual(before);
  });

  it.each([
    ["null", null],
    ["empty", ""],
    ["whitespace", " \t\n  "],
    ["overlong", "x".repeat(10001)],
  ])(
    "maps rejected to not-me and refuses a selected %s answer without changing the store",
    async (_label, answer) => {
      const setup = await benchmark();
      setup.first.verdict = "rejected";
      await writeFile(setup.from, json(setup.record));
      await loadVerdicts(setup.runDir, setup.from);
      await addExamples(setup.project.skillDir, { review: setup.runDir });
      const file = path.join(setup.project.skillDir, "evals", "examples.json");
      expect(JSON.parse(await readFile(file, "utf8")).examples[0].verdict).toBe("not-me");
      const before = await readFile(file);
      const transcript = recordedTrialPaths(
        setup.runDir,
        firstOf(setup.loaded.trials).run,
      ).transcriptFile;
      await writeFile(
        transcript,
        answer === null
          ? "# Transcript without a final answer\n"
          : `## Final answer\n\n${fence(answer)}\n`,
      );
      const outputs = await loadReviewOutputs(setup.loaded);
      expect(firstOf(outputs).answer).toBe(answer);
      setup.first.answerSha256 = firstOf(outputs).answerSha256;
      await writeFile(setup.from, json(setup.record));
      await loadVerdicts(setup.runDir, setup.from);
      await expect(
        addExamples(setup.project.skillDir, { review: setup.runDir }),
      ).rejects.toMatchObject({ code: "INVALID_EXAMPLES" });
      expect(await readFile(file)).toEqual(before);
    },
  );

  it("merges a full store, deduplicates content across ids and preserves style notes", async () => {
    const incoming = { ...store(), styleNote: "Warm, not wordy." };
    const { project, from, file } = await source(incoming);
    const h = cliHarness(project);
    expect(
      await main(
        ["examples", "add", project.skillDir, "--from", from, "--dry-run", "--json"],
        h.ctx,
      ),
    ).toBe(0);
    expect(JSON.parse(h.stdout())).toMatchObject({ added: ["one"], written: false, dryRun: true });
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    const write = cliHarness(project);
    expect(await main(["examples", "add", project.skillDir, "--from", from], write.ctx)).toBe(0);
    expect(write.stdout()).toContain("Added 1: one");
    expect(write.stderr()).toContain("warning:");
    const differentId = example("same-content");
    await writeFile(from, json(store([differentId])));
    const before = await readFile(file);
    expect(await addExamples(project.skillDir, { from })).toMatchObject({
      added: [],
      skipped: ["same-content"],
      written: false,
    });
    expect(await readFile(file)).toEqual(before);
    expect(exampleSha256(differentId)).toBe(exampleSha256(example()));
    await writeFile(from, json({ ...store(), styleNote: "Another style." }));
    await expect(addExamples(project.skillDir, { from })).rejects.toThrow("styleNote");
    await writeFile(from, json(store([{ ...example(), output: "Conflicting output" }])));
    await expect(addExamples(project.skillDir, { from })).rejects.toThrow("Conflicting example id");
    expect(await readFile(file)).toEqual(before);
  });

  it.each([
    ["name", { ...store(), skillName: "wrong-skill" }],
    ["unknown field", { ...store(), unknown: true }],
    ["nested unknown", store([{ ...example(), extra: true } as Example])],
    ["task", store([{ ...example(), task: "x".repeat(4001) }])],
    ["output", store([{ ...example(), output: "x".repeat(10001) }])],
    ["note", store([{ ...example(), note: "x".repeat(1001) }])],
    ["style", { ...store(), styleNote: "x".repeat(2001) }],
    ["duplicate id", store([example(), example()])],
    ["record count", store(Array.from({ length: 301 }, (_, n) => example(`e-${n}`)))],
  ])("rejects invalid examples %s without writing", async (_label, value) => {
    const { project, from, file } = await source(value);
    const h = cliHarness(project);
    expect(
      await main(["examples", "add", project.skillDir, "--from", from, "--dry-run"], h.ctx),
    ).toBe(3);
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("enforces merged record and UTF-8 byte caps before writing", async () => {
    const { project, from, file } = await source();
    const many = Array.from({ length: 300 }, (_, n) => ({
      ...example(`e-${n}`),
      task: `Task ${n}`,
    }));
    await writeFile(file, json(store(many)));
    await expect(addExamples(project.skillDir, { from }, { dryRun: true })).rejects.toThrow("300");
    const bulky = (start: number) =>
      store(
        Array.from({ length: 100 }, (_, n) => ({
          ...example(`large-${start + n}`),
          task: `Task ${start + n}`,
          output: "界".repeat(10000),
        })),
      );
    await writeFile(file, json(bulky(0)));
    await writeFile(from, json(bulky(100)));
    const before = await readFile(file);
    await expect(addExamples(project.skillDir, { from })).rejects.toThrow("5 MiB");
    expect(await readFile(file)).toEqual(before);
  });

  it("bounds raw bytes and rejects malformed UTF-8 in both inputs", async () => {
    const { project, from } = await source();
    await writeFile(from, " ".repeat(5 * 1024 * 1024 + 1));
    await expect(addExamples(project.skillDir, { from })).rejects.toThrow("byte limit");
    await writeFile(from, Buffer.from([0xff]));
    await expect(addExamples(project.skillDir, { from })).rejects.toThrow("UTF-8");
    const setup = await benchmark();
    await writeFile(setup.from, " ".repeat(5 * 1024 * 1024 + 1));
    await expect(loadVerdicts(setup.runDir, setup.from)).rejects.toThrow("byte limit");
    await writeFile(setup.from, Buffer.from([0xff]));
    await expect(loadVerdicts(setup.runDir, setup.from)).rejects.toThrow("UTF-8");
  });

  it("refuses linked inputs, ancestors, and an empty linked evals destination", async (ctx) => {
    const { project, from, file } = await source();
    const target = await temp.make("link-target");
    const link = path.join(project.root, "linked");
    if (!(await tryLinkDir(target, link))) return ctx.skip();
    await writeFile(path.join(target, "examples.json"), json(store()));
    await expect(
      addExamples(project.skillDir, { from: path.join(link, "examples.json") }),
    ).rejects.toMatchObject({ code: "LINK_REFUSED" });
    await rm(path.dirname(file), { recursive: true, force: true });
    await tryLinkDir(target, path.dirname(file));
    await rm(path.join(target, "examples.json"));
    await expect(addExamples(project.skillDir, { from }, { dryRun: true })).rejects.toMatchObject({
      code: "LINK_REFUSED",
    });
    expect(await readdir(target)).toEqual([]);
    const setup = await benchmark();
    const linkedRun = path.join(setup.project.root, "linked-run");
    await tryLinkDir(setup.runDir, linkedRun);
    await expect(loadVerdicts(linkedRun, setup.from)).rejects.toMatchObject({
      code: "LINK_REFUSED",
    });
  });

  it("refuses linked target files and preserves the original on atomic rename failure", async (ctx) => {
    const { project, from, file } = await source();
    if (await tryLinkFile(from, file)) {
      await expect(addExamples(project.skillDir, { from })).rejects.toMatchObject({
        code: "LINK_REFUSED",
      });
      await rm(file);
    } else {
      ctx.annotate("File symlinks unavailable; junction test covers ancestor links.");
    }
    await addExamples(project.skillDir, { from });
    const before = await readFile(file);
    await writeFile(from, json(store([{ ...example("two"), output: "A second answer." }])));
    fail.rename = true;
    await expect(addExamples(project.skillDir, { from })).rejects.toThrow("rename refused");
    expect(await readFile(file)).toEqual(before);
    expect((await readdir(path.dirname(file))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    fail.rename = false;
    const setup = await benchmark();
    await mkdir(path.join(setup.runDir, "verdicts.json"));
    await expect(loadVerdicts(setup.runDir, setup.from, { dryRun: true })).rejects.toMatchObject({
      code: "LINK_REFUSED",
    });
  });
});
