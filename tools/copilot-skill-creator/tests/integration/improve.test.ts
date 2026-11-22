import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSuite } from "../../src/evals/suite.ts";
import {
  IMPROVE_JSON,
  IMPROVE_MD,
  type ImproveDeps,
  type ImproveResult,
  type ImproveSettings,
  improveSkillLoop,
} from "../../src/improve/improver.ts";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import {
  ALWAYS,
  DESCRIPTION,
  EXECUTION_CASES,
  HEADER,
  improveProject,
  NAME,
  PROMPTS,
  type ScriptedImprover as Scripted,
  IMPROVE_SUITE as SUITE,
  SUM,
  scriptedImprover as scripted,
  TRIGGER_CASES,
} from "../support/improve.ts";
import { DEMO_MODEL, executeDeps, fakeRuntime, listDir, type Project } from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

function project(body: string, suite: unknown = SUITE): Promise<Project> {
  return improveProject(temp, body, suite);
}

function settings(made: Project, overrides: Partial<ImproveSettings> = {}): ImproveSettings {
  return {
    model: DEMO_MODEL,
    repeats: 1,
    iterations: 2,
    maxRepairs: 2,
    seed: 7,
    concurrency: 2,
    trialTimeoutMs: 5_000,
    sessionTimeoutMs: 5_000,
    maxRuns: 500,
    sandboxRoot: made.sandboxRoot,
    ...overrides,
  };
}

async function improve(
  made: Project,
  fake: Scripted,
  overrides: Partial<ImproveSettings> = {},
  extraDeps: Partial<ImproveDeps> = {},
  notes = "none",
): Promise<ImproveResult> {
  const { runner } = fakeRuntime({ script: fake.script });
  // A benchmark's progress callback takes events; the improver's takes lines of text.
  const { onProgress: _events, ...base } = executeDeps(made, runner);
  return improveSkillLoop(
    {
      sourceDir: made.skillDir,
      name: NAME,
      suite: made.suite,
      recordBase: path.join(made.root, "improve"),
      notes,
      review: null,
      settings: settings(made, overrides),
    },
    { ...base, ...extraDeps },
  );
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

describe("improveSkillLoop", () => {
  it("promotes revisions that pass more checks, and shows each session only the failures", async () => {
    const made = await project("");
    const fake = scripted([{ body: HEADER }, { body: `${HEADER}\n${SUM}` }]);
    const result = await improve(
      made,
      fake,
      {},
      {},
      "File `notes.md`:\n\n```text\nKeep it short.\n```",
    );

    expect(result.error).toBeNull();
    const { record } = result;
    expect(record.stop.reason).toBe("perfect");
    expect(record.original.evaluation?.score).toMatchObject({ scored: 2, passed: 0 });
    expect(record.iterations.map((i) => i.outcome)).toEqual(["promoted", "promoted"]);
    expect(record.iterations.map((i) => i.evaluation?.score.passed)).toEqual([1, 2]);
    // The second session started from the first revision, so it saw only what still failed.
    expect(record.iterations.map((i) => i.shown)).toEqual([
      ["exec-total", "exec-sum"],
      ["exec-sum"],
    ]);
    expect(record.iterations[0]?.improvement?.diagnosis).toHaveLength(2);
    expect(record.iterations[1]?.changed).toEqual({ added: 0, removed: 0, modified: 1 });
    expect(record.notes).toBe(true);

    // The winner kept the description, carried the suite over, and is still used as before.
    expect(record.triggers?.holds).toBe(true);
    expect(record.winner).toMatchObject({ iteration: 2, offered: true });
    expect(result.winner?.iteration).toBe(2);
    const winnerDir = result.winner?.dir ?? "";
    const winnerMd = parseSkillMd(await readFile(path.join(winnerDir, "SKILL.md"), "utf8"));
    expect(winnerMd.frontmatter?.description).toBe(DESCRIPTION);
    expect(winnerMd.body).toContain(SUM);
    const evals = async (dir: string) =>
      (await hashTree(dir)).files
        .filter((file) => file.relativePath.startsWith("evals/"))
        .map((file) => `${file.relativePath} ${file.sha256}`);
    expect(await evals(winnerDir)).toEqual(await evals(made.skillDir));
    expect(await evals(winnerDir)).not.toEqual([]);

    expect(await listDir(path.join(result.dir, "benchmarks"))).toEqual([
      "00-original",
      "01-candidate",
      "02-candidate",
      "trigger-original",
      "trigger-winner",
    ]);
    // 2 trials for each of three versions, 2 sessions, and 2 trigger trials for each of two.
    expect(record.usage.sessions).toBe(12);
    expect(record.maxSessions).toBe(2 + 2 * (1 + 2 + 2) + 2 * 2);

    // The sessions saw the failing tasks, the failed checks, the final answers and the notes...
    const [first, second] = fake.sessionPrompts;
    expect(fake.sessionPrompts).toHaveLength(2);
    expect(first).toContain(PROMPTS.total);
    expect(first).toContain("total-is-two");
    expect(first).toContain("I counted 3 rows, header included.");
    expect(first).toContain("Keep it short.");
    expect(first).toContain(DESCRIPTION);
    // ...but not a passing task, a trigger request, or the suite, which never reached their workspace.
    expect(second).not.toContain(PROMPTS.total);
    for (const prompt of fake.sessionPrompts) {
      expect(prompt).not.toContain(PROMPTS.pos);
      expect(prompt).not.toContain(PROMPTS.neg);
      expect(prompt).not.toContain("improve-suite");
      expect(prompt).not.toContain("evals.json");
    }
    expect(fake.sessionFiles).toEqual([[`${NAME}/SKILL.md`], [`${NAME}/SKILL.md`]]);

    const json = await readJson(path.join(result.dir, IMPROVE_JSON));
    expect(json).toMatchObject({ skill: NAME, stop: { reason: "perfect" } });
    expect(JSON.stringify(json)).not.toContain(made.root.replaceAll("\\", "\\\\"));
    const report = await readFile(path.join(result.dir, IMPROVE_MD), "utf8");
    expect(report).toContain("# Skill improvement: demo-skill");
    expect(report).toContain("| `exec-sum` | 0/1 | 0/1 | 1/1 |");
    expect(report).toContain("## Winner");
    expect(report).toContain("There is no holdout");
  });

  it("rejects revisions that do no better, and stops after two in a row", async () => {
    const made = await project(HEADER);
    // The first passes a different case instead; the second breaks the one that passed.
    const fake = scripted([{ body: SUM }, { body: "" }]);
    const result = await improve(made, fake, { iterations: 4 });

    expect(result.error).toBeNull();
    const { record } = result;
    expect(record.stop.reason).toBe("patience");
    expect(record.stop.message).toMatch(
      /^The last 2 revisions did not beat the original skill, which passed \d+ of \d+ scored trials\.$/,
    );
    expect(record.iterations.map((i) => i.outcome)).toEqual(["not-promoted", "not-promoted"]);
    expect(record.iterations[0]?.reason).toContain("not a higher share");
    expect(record.iterations[1]?.evaluation?.score.passed).toBe(0);
    // Both sessions worked from the original, so both were shown the same failure.
    expect(record.iterations.map((i) => i.shown)).toEqual([["exec-sum"], ["exec-sum"]]);
    expect(record.winner).toBeNull();
    expect(result.winner).toBeNull();
    expect(record.triggers).toBeNull();
    expect(await listDir(path.join(result.dir, "benchmarks"))).toEqual([
      "00-original",
      "01-candidate",
      "02-candidate",
    ]);
  });

  it("counts a revision that changes nothing, or the description, as an iteration without promotion", async () => {
    const made = await project(SUM);
    const fake = scripted(["unchanged", { body: HEADER, description: "Use for any CSV task." }]);
    const result = await improve(made, fake, { maxRepairs: 0 });

    expect(result.error).toBeNull();
    const [unchanged, described] = result.record.iterations;
    expect(unchanged).toMatchObject({ outcome: "no-change", evaluation: null, candidate: null });
    expect(unchanged?.changed).toEqual({ added: 0, removed: 0, modified: 0 });
    expect(described?.outcome).toBe("no-revision");
    expect(described?.reason).toContain("must stay exactly as it was");
    expect(result.record.stop.reason).toBe("patience");
    expect(result.winner).toBeNull();
    // Neither was evaluated.
    expect(await listDir(path.join(result.dir, "benchmarks"))).toEqual(["00-original"]);
    expect(result.record.usage.sessions).toBe(4);
  });

  it("holds back a winner that is now used where it should not be", async () => {
    const made = await project(SUM);
    const fake = scripted([{ body: `${HEADER}\n${SUM}\n${ALWAYS}` }]);
    const result = await improve(made, fake);

    expect(result.error).toBeNull();
    const { record } = result;
    expect(record.stop.reason).toBe("perfect");
    expect(record.iterations[0]?.outcome).toBe("promoted");
    expect(record.triggers?.holds).toBe(false);
    expect(record.triggers?.reason).toBe("Trigger accuracy fell from 2 of 2 to 1 of 2.");
    expect(record.winner).toMatchObject({ iteration: 1, offered: false });
    expect(record.winner?.reason).toMatch(/^Not offered/);
    expect(result.winner).toBeNull();
    const report = await readFile(result.files.markdown, "utf8");
    expect(report).toContain("## When the skill is used");
  });

  it("offers a winner unchecked when the suite has no trigger cases", async () => {
    const made = await project(SUM, { ...SUITE, cases: EXECUTION_CASES });
    const fake = scripted([{ body: `${HEADER}\n${SUM}` }]);
    const result = await improve(made, fake);

    expect(result.record.triggers).toBeNull();
    expect(result.record.winner).toMatchObject({ iteration: 1, offered: true });
    expect(result.record.winner?.reason).toContain("unchecked");
    expect(result.winner?.iteration).toBe(1);
  });

  it("starts no session when the original already passes everything", async () => {
    const made = await project(`${HEADER}\n${SUM}`);
    const fake = scripted([]);
    const result = await improve(made, fake);

    expect(result.record.stop.reason).toBe("perfect");
    expect(result.record.iterations).toEqual([]);
    expect(fake.sessionPrompts).toEqual([]);
    expect(result.record.usage.sessions).toBe(2);
    expect(result.winner).toBeNull();
  });

  it("starts no session when no failure is one the instructions could fix", async () => {
    const made = await project("");
    const fake = scripted([{ body: HEADER }], { invokes: false });
    const result = await improve(made, fake);

    expect(result.record.stop.reason).toBe("nothing-to-fix");
    expect(result.record.stop.message).toContain("skillforge optimize description");
    expect(fake.sessionPrompts).toEqual([]);
    expect(result.record.iterations).toEqual([]);
  });

  it("on cancellation keeps the record and offers no winner", async () => {
    const made = await project("");
    const controller = new AbortController();
    const fake = scripted([{ body: `${HEADER}\n${SUM}` }], {
      onTrial: (body) => {
        if (body.includes(HEADER)) controller.abort();
      },
    });
    const result = await improve(made, fake, { concurrency: 1 }, { signal: controller.signal });

    expect(result.error?.code).toBe("CANCELLED");
    expect(result.record.stop.reason).toBe("cancelled");
    expect(result.record.stop.error?.code).toBe("CANCELLED");
    expect(result.record.triggers).toBeNull();
    expect(result.winner).toBeNull();
    expect(await readJson(result.files.json)).toMatchObject({ stop: { reason: "cancelled" } });
  });

  it("refuses a run larger than --max-runs before it makes a record", async () => {
    const made = await project("");
    const fake = scripted([]);
    const run = improve(made, fake, { maxRuns: 10 });
    await expect(run).rejects.toBeInstanceOf(SkillforgeError);
    await expect(run).rejects.toMatchObject({ code: "USAGE" });
    await expect(run).rejects.toThrow(/pass --max-runs 16/);
    expect(await listDir(made.root)).not.toContain("improve");
    expect(fake.trialPrompts).toEqual([]);
  });

  it("refuses a suite without execution cases", async () => {
    const made = await project("", { ...SUITE, cases: TRIGGER_CASES });
    const suite = await loadSuite(made.suiteFile, { skillName: NAME });
    expect(suite.executionCases).toEqual([]);
    await expect(improve(made, scripted([]))).rejects.toThrow(/skillforge optimize/);
  });
});
