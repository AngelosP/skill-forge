import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.ts";
import type { BenchmarkSummary } from "../../src/evals/analytics.ts";
import type { SharedResult } from "../../src/evals/compare.ts";
import { feedbackSchema } from "../../src/schemas/feedback.ts";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { type CliHarness, cliHarness } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import {
  HEADER,
  improveSkillMd,
  NAME,
  PROMPTS,
  type ScriptedImprover,
  SUM,
  scriptedImprover,
} from "../support/improve.ts";
import { listDir, makeProject, type Project } from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const REQUEST = "Make the demo report and the demo quantity summary from a CSV export";
const CSV = "sku,qty\nA,1\nB,2\n";
const CASE_COMMENT = "The total counts the header row as an item.";
const OVERALL_COMMENT = "Close, but the numbers are off.";

/** What the scripted model writes for `eval generate`: the improve helpers' prompts, as a suite. */
const SUITE_FILES: Record<string, string> = {
  "suite/evals.json": JSON.stringify(
    {
      schemaVersion: 1,
      skillName: NAME,
      description: "Written by the scripted model.",
      cases: [
        { id: "t-pos", kind: "trigger", prompt: PROMPTS.pos, shouldInvoke: true, tags: ["core"] },
        {
          id: "t-neg",
          kind: "trigger",
          prompt: PROMPTS.neg,
          shouldInvoke: false,
          tags: ["unrelated"],
        },
        {
          id: "exec-total",
          kind: "execution",
          prompt: PROMPTS.total,
          fixture: "fixtures/execution-1",
          expectedArtifacts: ["report.json"],
          assertions: [
            {
              id: "total-is-two",
              type: "json-equals",
              path: "report.json",
              pointer: "/total",
              expected: 2,
            },
          ],
        },
        {
          id: "exec-sum",
          kind: "execution",
          prompt: PROMPTS.sum,
          fixture: "fixtures/execution-2",
          expectedArtifacts: ["summary.json"],
          assertions: [
            {
              id: "sum-is-three",
              type: "json-equals",
              path: "summary.json",
              pointer: "/sum",
              expected: 3,
            },
          ],
        },
      ],
    },
    null,
    2,
  ),
  "suite/fixtures/execution-1/data.csv": CSV,
  "suite/fixtures/execution-2/data.csv": CSV,
  "suite/reference/execution-1/report.json": '{ "total": 2 }\n',
  "suite/reference/execution-2/summary.json": '{ "sum": 3 }\n',
};

/**
 * One model for every command. It drafts the skill for `create` and writes the suite for
 * `eval generate`. Without a skill it does each task the naive way, as a baseline agent would.
 * Trials with the skill, and improvement sessions, are the scripted improver's: a trial does
 * its task right only when the skill it was offered says how.
 */
function scriptedModel(improver: ScriptedImprover): FakeScript {
  return async (ctx) => {
    if (ctx.prompt.includes(REQUEST)) {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, improveSkillMd(""));
      await ctx.writeWorkspaceFile("assumptions.md", "- data.csv has a header row.\n");
      ctx.usage();
      ctx.assistantSays("Drafted the skill.");
      return undefined;
    }
    if (ctx.prompt.includes("suite/reference/execution-2/")) {
      for (const [file, content] of Object.entries(SUITE_FILES)) {
        await ctx.writeWorkspaceFile(file, content);
      }
      ctx.usage();
      ctx.assistantSays("Wrote the suite.");
      return undefined;
    }
    const noSkill = ctx.options.skillDirectories.length === 0;
    if (noSkill && ctx.prompt === PROMPTS.total) {
      await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: 3 }));
      ctx.usage();
      ctx.assistantSays("There are 3 rows.");
      return undefined;
    }
    if (noSkill && ctx.prompt === PROMPTS.sum) {
      await ctx.writeWorkspaceFile("summary.json", JSON.stringify({ sum: 0 }));
      ctx.usage();
      ctx.assistantSays("I could not find quantities to add.");
      return undefined;
    }
    return improver.script(ctx);
  };
}

/** Runs one command from the project's folder, as a user would, and expects it to succeed. */
async function run(project: Project, args: string[], model?: FakeScript): Promise<CliHarness> {
  const h = cliHarness(project, model ? { runtime: { script: model } } : {});
  const code = await main(args, h.ctx);
  expect(code, `skillforge ${args.slice(0, 2).join(" ")}\n${h.stderr()}`).toBe(ExitCode.Ok);
  return h;
}

function json<T>(h: CliHarness): T {
  return JSON.parse(h.stdout()) as T;
}

interface BenchmarkJson {
  runDir: string;
  benchmarkId: string;
  files: { html: string };
  summary: BenchmarkSummary;
}

interface ReviewElement {
  value: string;
  click(): void;
  dispatchEvent(event: object): boolean;
  querySelector(selectors: string): ReviewElement | null;
}

interface ReviewWindow {
  readonly document: { querySelector(selectors: string): ReviewElement | null };
  readonly URL: {
    createObjectURL?: (blob: { text(): Promise<string> }) => string;
    revokeObjectURL?: (url: string) => void;
  };
  readonly Event: new (type: string, init?: { bubbles?: boolean }) => object;
  close(): void;
}

/**
 * Opens a benchmark's review.html as a browser would, running the page's own script, marks
 * `exec-total` and the whole run as needing work, and returns the feedback.json it downloads.
 */
async function reviewOnPage(htmlFile: string): Promise<string> {
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole().on("jsdomError", (error) => {
    errors.push(error.message);
  });
  const dom = new JSDOM(await readFile(htmlFile, "utf8"), {
    url: pathToFileURL(htmlFile).href,
    runScripts: "dangerously",
    virtualConsole,
  });
  const window = dom.window as ReviewWindow;
  try {
    const downloads: { text(): Promise<string> }[] = [];
    window.URL.createObjectURL = (blob) => {
      downloads.push(blob);
      return `blob:null/${downloads.length}`;
    };
    window.URL.revokeObjectURL = () => undefined;
    const find = (selector: string, within?: ReviewElement): ReviewElement => {
      const found = (within ?? window.document).querySelector(selector);
      if (!found) throw new Error(`The page has no ${selector}`);
      return found;
    };
    const choose = (fieldset: string, decision: string, comment: string): void => {
      const box = find(fieldset);
      const select = find("select", box);
      select.value = decision;
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
      const text = find("textarea", box);
      text.value = comment;
      text.dispatchEvent(new window.Event("input", { bubbles: true }));
    };
    choose('fieldset[data-case-id="exec-total"]', "needs-work", CASE_COMMENT);
    choose('fieldset[data-review="overall"]', "needs-work", OVERALL_COMMENT);
    find("#review-export").click();
    expect(downloads).toHaveLength(1);
    const text = await (downloads[0] as { text(): Promise<string> }).text();
    expect(errors).toEqual([]);
    return text;
  } finally {
    window.close();
  }
}

describe("a new user's path from a request to an installed skill", () => {
  it("creates, validates, tests, reviews, improves, compares, packages and installs a skill", async () => {
    const project = await makeProject(temp);
    // Only the project's folders are wanted: the skill is made from nothing.
    await rm(path.join(project.root, "skills"), { recursive: true });
    const skill = path.join("skills", NAME);
    const skillDir = path.join(project.root, skill);
    const sandbox = ["--sandbox-root", project.sandboxRoot];
    const improver = scriptedImprover([{ body: HEADER }, { body: `${HEADER}\n${SUM}` }]);
    const model = scriptedModel(improver);

    // 1. Create the skill from a request.
    await run(
      project,
      ["create", REQUEST, "--out", skill, "--record", "records", ...sandbox],
      model,
    );
    expect(await readFile(path.join(skillDir, "SKILL.md"), "utf8")).toBe(improveSkillMd(""));

    // 2. Validate it.
    const validated = await run(project, ["validate", skill]);
    expect(validated.stdout()).toContain("is a valid skill");

    // 3. Write a first suite for it.
    const generated = json<{
      suiteFile: string;
      counts: Record<string, number>;
      problems: unknown[];
    }>(
      await run(
        project,
        [
          "eval",
          "generate",
          skill,
          "--positives",
          "1",
          "--negatives",
          "1",
          "--near-misses",
          "0",
          "--executions",
          "2",
          "--record",
          "records",
          ...sandbox,
          "--json",
        ],
        model,
      ),
    );
    expect(generated.suiteFile).toBe(path.join(skillDir, "evals", "evals.json"));
    // Each execution case checks its expected file and one value in it.
    expect(generated.counts).toMatchObject({ positive: 1, negative: 1, execution: 2, checks: 4 });
    expect(generated.problems).toEqual([]);

    // 4. Test when it is used, and what it does, against an agent without it.
    const benchmark = ["--repeats", "1", "--out", "runs", ...sandbox, "--json"];
    const triggers = json<BenchmarkJson>(
      await run(project, ["trigger", "test", skill, ...benchmark], model),
    );
    expect(triggers.summary.trigger?.confusion).toEqual({ TP: 1, FN: 0, FP: 0, TN: 1 });
    const evaluate = ["eval", "run", skill, "--seed", "1", ...benchmark];
    const before = json<BenchmarkJson>(await run(project, evaluate, model));
    expect(before.summary.execution?.arms.with_skill).toMatchObject({ scored: 2, passed: 0 });
    expect(before.summary.execution?.arms.without_skill).toMatchObject({ scored: 2, passed: 0 });

    // 5. Review the results on the page, and keep the review next to it.
    const feedback = await reviewOnPage(before.files.html);
    expect(feedbackSchema.safeParse(JSON.parse(feedback)).success).toBe(true);
    const feedbackFile = path.join(before.runDir, "feedback.json");
    await writeFile(feedbackFile, feedback);

    // 6. Improve it with the review, into a folder of its own.
    const improved = json<{
      out: string | null;
      improvement: {
        winner: { iteration: number; offered: boolean };
        review: {
          benchmarkId: string;
          sameVersion: boolean;
          cases: { needsWork: string[]; good: string[]; unreviewed: string[] };
        };
      };
    }>(
      await run(
        project,
        [
          "improve",
          skill,
          "--out",
          path.join("better", NAME),
          "--feedback",
          feedbackFile,
          "--repeats",
          "1",
          "--record",
          "records",
          ...sandbox,
          "--json",
        ],
        model,
      ),
    );
    expect(improved.out).toBe(path.join(project.root, "better", NAME));
    expect(improved.improvement.winner).toMatchObject({ iteration: 2, offered: true });
    expect(improved.improvement.review).toMatchObject({
      benchmarkId: before.benchmarkId,
      sameVersion: true,
      cases: { needsWork: ["exec-total"], good: [], unreviewed: ["exec-sum"] },
    });
    expect(improver.sessionPrompts[0]).toContain(CASE_COMMENT);
    expect(improver.sessionPrompts[0]).toContain(OVERALL_COMMENT);

    // 7. Take the improved version, and measure it the same way.
    await run(project, ["apply", path.join("better", NAME), "--to", skill, "--apply"]);
    const body = parseSkillMd(await readFile(path.join(skillDir, "SKILL.md"), "utf8")).body;
    expect(body).toContain(HEADER);
    expect(body).toContain(SUM);
    const after = json<BenchmarkJson>(await run(project, evaluate, model));
    expect(after.summary.execution?.arms.with_skill).toMatchObject({ scored: 2, passed: 2 });

    // 8. Compare the two measurements.
    const comparison = json<{
      skill: { description: { changed: boolean } };
      execution: { shared: SharedResult } | null;
    }>(await run(project, ["compare", before.runDir, after.runDir, "--json"]));
    expect(comparison.skill.description.changed).toBe(false);
    const shared = comparison.execution?.shared;
    expect(shared?.scoredInBoth).toBe(2);
    expect(shared?.fixed.toSorted()).toEqual(["exec-sum", "exec-total"]);
    expect([shared?.worse, shared?.broken]).toEqual([[], []]);

    // 9. Package it, and install the package into a project.
    const packaged = json<{
      file: string;
      files: { path: string }[];
      leftOut: { path: string }[];
    }>(await run(project, ["package", skill, "--out", "dist", "--json"]));
    expect(packaged.files.map((file) => file.path)).toEqual(["SKILL.md"]);
    expect(packaged.leftOut.map((entry) => entry.path)).toEqual(["evals"]);
    const app = path.join(project.root, "app");
    await mkdir(app);
    const installed = json<{
      sourceKind: string;
      manifest: boolean;
      state: string;
      applied: boolean;
      destination: string;
    }>(await run(project, ["install", packaged.file, "--project", app, "--apply", "--json"]));
    expect(installed).toMatchObject({
      sourceKind: "package",
      manifest: true,
      state: "new",
      applied: true,
      destination: path.join(app, ".github", "skills", NAME),
    });
    expect(await listDir(installed.destination)).toEqual(["SKILL.md"]);
    expect(await readFile(path.join(installed.destination, "SKILL.md"), "utf8")).toBe(
      await readFile(path.join(skillDir, "SKILL.md"), "utf8"),
    );

    // Every session and trial cleaned up after itself.
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  }, 60_000);
});
