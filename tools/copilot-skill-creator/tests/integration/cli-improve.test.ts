import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IMPROVE_HELP } from "../../src/cli/commands/improve.ts";
import { main } from "../../src/cli/main.ts";
import { shellPath } from "../../src/cli/options.ts";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { cliHarness } from "../support/cli.ts";
import {
  ALWAYS,
  DESCRIPTION,
  HEADER,
  IMPROVE_SUITE,
  improveProject,
  NAME,
  SUM,
  scriptedImprover,
  TRIGGER_CASES,
} from "../support/improve.ts";
import { listDir, type Project } from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

/** Improves <root>/skills/demo-skill into <root>/better/demo-skill with one trial per case. */
function improveArgs(project: Project, extra: string[] = []): string[] {
  return [
    "improve",
    path.join("skills", NAME),
    "--out",
    path.join("better", NAME),
    "--record",
    "record",
    "--sandbox-root",
    project.sandboxRoot,
    "--repeats",
    "1",
    ...extra,
  ];
}

function outDir(project: Project): string {
  return path.join(project.root, "better", NAME);
}

async function exists(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null)) !== null;
}

/** Writes <root>/feedback.json, a review of the skill as it is now unless `snapshotSha256` says otherwise. */
async function writeFeedback(
  project: Project,
  reviews: Array<{ caseId: string; decision: string; comment: string }>,
  { name = NAME, snapshotSha256 }: { name?: string; snapshotSha256?: string } = {},
): Promise<string> {
  const sha = snapshotSha256 ?? (await loadSkill(project.skillDir)).treeSha256;
  const feedback = {
    schemaVersion: 1,
    benchmarkId: "20260101-120000-demo",
    skill: { name, snapshotSha256: sha },
    exportedAt: "2026-01-01T12:30:00.000Z",
    status: reviews.every((review) => review.decision !== "unreviewed")
      ? "complete"
      : "in-progress",
    overall: { decision: "unreviewed", comment: "" },
    reviews,
  };
  await writeFile(path.join(project.root, "feedback.json"), JSON.stringify(feedback, null, 2));
  return "feedback.json";
}

describe("skillforge improve", () => {
  it("places a winner that is still used as the original is, and leaves the source alone", async () => {
    const project = await improveProject(temp, "");
    const before = await hashTree(project.skillDir);
    const notes = path.join(project.root, "style.md");
    await writeFile(notes, "Keep every step short.");
    const fake = scriptedImprover([{ body: HEADER }, { body: `${HEADER}\n${SUM}` }]);
    const h = cliHarness(project, { runtime: { script: fake.script } });

    const code = await main(improveArgs(project, ["--context", notes]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect((await hashTree(project.skillDir)).sha256).toBe(before.sha256);
    const placed = parseSkillMd(await readFile(path.join(outDir(project), "SKILL.md"), "utf8"));
    expect(placed.body).toContain(SUM);
    expect(placed.frontmatter?.description).toBe(DESCRIPTION);
    expect(await exists(path.join(outDir(project), "evals", "evals.json"))).toBe(true);
    expect(fake.sessionPrompts[0]).toContain("Keep every step short.");

    const stdout = h.stdout();
    expect(stdout).toContain("Stopped: perfect.");
    expect(stdout).toMatch(/original\s+0 of 2/);
    expect(stdout).toMatch(/iteration 2 \(best\)\s+2 of 2/);
    expect(stdout).toContain("1. promoted: passed 1 of 2 scored trials, up from 0 of 2.");
    expect(stdout).toContain("When the skill is used:");
    expect(stdout).toContain(`Winner (iteration 2) placed in ${outDir(project)}`);
    expect(stdout).toContain(
      `skillforge apply ${shellPath(outDir(project))} --to ${shellPath(project.skillDir)}`,
    );
    expect(h.stderr()).toContain("Benchmark 00-original:");
    expect(h.stderr()).toContain("Benchmark trigger-winner:");
    const [record] = await listDir(path.join(project.root, "record"));
    const saved = JSON.parse(
      await readFile(path.join(project.root, "record", record ?? "", "improve.json"), "utf8"),
    ) as { notes: boolean; winner: { offered: boolean } };
    expect(saved.notes).toBe(true);
    expect(saved.winner.offered).toBe(true);
  });

  it("keeps a winner that is used where it should not be out of --out", async () => {
    const project = await improveProject(temp, "");
    const fake = scriptedImprover([{ body: `${HEADER}\n${SUM}\n${ALWAYS}` }]);
    const h = cliHarness(project, { runtime: { script: fake.script } });

    const code = await main([...improveArgs(project), "--json"], h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(await exists(outDir(project))).toBe(false);
    const result = JSON.parse(h.stdout()) as {
      exitCode: number;
      out: string | null;
      notes: string[];
      improvement: { stop: { reason: string }; winner: { iteration: number; offered: boolean } };
    };
    expect(result.exitCode).toBe(ExitCode.Ok);
    expect(result.out).toBeNull();
    expect(result.improvement.stop.reason).toBe("perfect");
    expect(result.improvement.winner).toMatchObject({ iteration: 1, offered: false });
    expect(result.notes.join("\n")).toContain(
      "The best revision (iteration 1) was not placed: Trigger accuracy fell",
    );
  });

  it("warns when there are no trigger cases to check the winner against", async () => {
    const project = await improveProject(temp, SUM, {
      ...IMPROVE_SUITE,
      cases: IMPROVE_SUITE.cases.filter((testCase) => testCase.kind === "execution"),
    });
    const fake = scriptedImprover([{ body: `${HEADER}\n${SUM}` }]);
    const h = cliHarness(project, { runtime: { script: fake.script } });

    const code = await main(improveArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(await exists(path.join(outDir(project), "SKILL.md"))).toBe(true);
    expect(h.stderr()).toContain("no trigger cases");
    expect(h.stdout()).toContain("no trigger cases");
  });

  it("writes nothing and says so when the skill already passes every check", async () => {
    const project = await improveProject(temp, `${HEADER}\n${SUM}`);
    const fake = scriptedImprover([]);
    const h = cliHarness(project, { runtime: { script: fake.script } });

    const code = await main(improveArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(fake.sessionPrompts).toHaveLength(0);
    expect(await exists(outDir(project))).toBe(false);
    expect(h.stdout()).toContain("Stopped: perfect.");
    expect(h.stdout()).toContain("No revision was tried; nothing was written to");
  });

  it("exits 5 on cancellation and places nothing", async () => {
    const project = await improveProject(temp, "");
    const controller = new AbortController();
    const fake = scriptedImprover([{ body: HEADER }], {
      onTrial: (body) => {
        if (body.includes(HEADER)) controller.abort();
      },
    });
    const h = cliHarness(project, { runtime: { script: fake.script }, signal: controller.signal });

    const code = await main(improveArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Incomplete);
    expect(await exists(outDir(project))).toBe(false);
    expect(h.stdout()).toContain("Stopped: cancelled.");
    expect(h.stderr()).toMatch(/^skillforge: .*cancelled/im);
  });

  it("shows the cases and the most sessions in a dry run, without loading the runtime", async () => {
    const project = await improveProject(temp, "");
    const h = cliHarness(project);

    const code = await main([...improveArgs(project), "--dry-run", "--json"], h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.loads()).toBe(0);
    const plan = JSON.parse(h.stdout()) as {
      cases: { execution: string[]; trigger: string[] };
      maxSessions: number;
      description: string;
    };
    expect(plan.cases).toEqual({
      execution: ["exec-total", "exec-sum"],
      trigger: ["t-pos", "t-neg"],
    });
    // 2 trials for the original, 2 x (1 session + 2 repairs + 2 trials), 2 x 2 trigger trials.
    expect(plan.maxSessions).toBe(2 + 2 * (3 + 2) + 2 * 2);
    expect(plan.description).toBe(DESCRIPTION);
    expect(await exists(path.join(project.root, "record"))).toBe(false);

    const text = cliHarness(project);
    expect(await main([...improveArgs(project), "--dry-run"], text.ctx)).toBe(ExitCode.Ok);
    expect(text.stdout()).toContain("at most 16 (--max-runs 60)");
  });

  it("shows every improvement session the review and records it, while the checks decide", async () => {
    const project = await improveProject(temp, "");
    const feedback = await writeFeedback(project, [
      { caseId: "exec-total", decision: "needs-work", comment: "Count the data rows only." },
      { caseId: "exec-sum", decision: "good", comment: "" },
    ]);
    const fake = scriptedImprover([{ body: HEADER }, { body: `${HEADER}\n${SUM}` }]);
    const h = cliHarness(project, { runtime: { script: fake.script } });

    const code = await main([...improveArgs(project, ["--feedback", feedback]), "--json"], h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(fake.sessionPrompts).toHaveLength(2);
    for (const prompt of fake.sessionPrompts) {
      expect(prompt).toContain("# A person's review of the output");
      expect(prompt).toContain("this very version of the skill");
      expect(prompt).toContain("## Reviewed task `exec-total`: needs work");
      expect(prompt).toContain("```text\nCount the data rows only.\n```");
      expect(prompt).toContain("## Reviewed task `exec-sum`: good");
      expect(prompt).not.toContain("{{");
    }
    const result = JSON.parse(h.stdout()) as {
      record: string;
      notes: string[];
      improvement: { review: Record<string, unknown>; iterations: Array<{ outcome: string }> };
    };
    const expected = {
      file: "feedback.json",
      benchmarkId: "20260101-120000-demo",
      status: "complete",
      sameVersion: true,
      overall: "unreviewed",
      cases: { needsWork: ["exec-total"], good: ["exec-sum"], unreviewed: [] },
      leftOut: [],
    };
    expect(result.improvement.review).toMatchObject(expected);
    expect(result.improvement.iterations.map((i) => i.outcome)).toEqual(["promoted", "promoted"]);
    expect(result.notes).toEqual([]);
    const saved = JSON.parse(await readFile(path.join(result.record, "improve.json"), "utf8")) as {
      review: unknown;
    };
    expect(saved.review).toMatchObject(expected);
    expect(await readFile(path.join(result.record, "report.md"), "utf8")).toContain(
      "A person's review: feedback.json from benchmark 20260101-120000-demo (1 needing work, 1 good, 0 not reviewed), shown to every improvement session; it never decides a promotion.",
    );
  });

  it("says why a review that asks for work changes nothing when every check passes", async () => {
    const project = await improveProject(temp, `${HEADER}\n${SUM}`);
    const feedback = await writeFeedback(
      project,
      [{ caseId: "exec-sum", decision: "needs-work", comment: "Round to whole units." }],
      { snapshotSha256: "0".repeat(64) },
    );
    const fake = scriptedImprover([]);
    const h = cliHarness(project, { runtime: { script: fake.script } });

    const code = await main(improveArgs(project, ["--feedback", feedback]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(fake.sessionPrompts).toHaveLength(0);
    expect(h.stderr()).toContain("which ran a different version of the skill");
    const stdout = h.stdout();
    expect(stdout).toContain("Stopped: perfect.");
    expect(stdout).toContain(
      "The review asks for work on 1 case (exec-sum), but no revision was tried",
    );
    expect(stdout).toContain("Add checks to the suite for what the review asks for");
  });

  it("shows the review in a dry run", async () => {
    const project = await improveProject(temp, "");
    const feedback = await writeFeedback(project, [
      { caseId: "exec-total", decision: "needs-work", comment: "Too long." },
    ]);
    const h = cliHarness(project);

    const code = await main(
      [...improveArgs(project, ["--feedback", feedback]), "--dry-run"],
      h.ctx,
    );

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.loads()).toBe(0);
    expect(h.stdout()).toMatch(
      /Review\s+feedback\.json from benchmark 20260101-120000-demo, of this version: 1 needing work, 0 good, 1 not reviewed/,
    );
  });

  it("refuses a --feedback file that is not a review of this skill", async () => {
    const project = await improveProject(temp, "");
    const other = await writeFeedback(
      project,
      [{ caseId: "exec-total", decision: "good", comment: "" }],
      {
        name: "other-skill",
      },
    );
    const wrongSkill = cliHarness(project);
    expect(await main(improveArgs(project, ["--feedback", other]), wrongSkill.ctx)).toBe(
      ExitCode.Usage,
    );
    expect(wrongSkill.stderr()).toContain(
      'is a review of the skill "other-skill", not "demo-skill"',
    );
    expect(wrongSkill.loads()).toBe(0);

    await writeFile(path.join(project.root, "broken.json"), "{ not json");
    const broken = cliHarness(project);
    expect(await main(improveArgs(project, ["--feedback", "broken.json"]), broken.ctx)).toBe(
      ExitCode.Usage,
    );
    expect(broken.stderr()).toContain("broken.json is not a feedback.json saved from review.html");

    await writeFile(path.join(project.root, "plain.json"), JSON.stringify({ schemaVersion: 1 }));
    const plain = cliHarness(project);
    expect(await main(improveArgs(project, ["--feedback", "plain.json"]), plain.ctx)).toBe(
      ExitCode.Usage,
    );
    expect(plain.stderr()).toContain("it does not match the feedback format");
  });

  it.each([
    { why: "a plan larger than --max-runs", extra: ["--max-runs", "3"], message: "--max-runs 16" },
    {
      why: "a record inside the skill",
      extra: ["--record", path.join("skills", NAME, "record")],
      message: "--record",
    },
    { why: "too many iterations", extra: ["--iterations", "6"], message: "--iterations" },
    { why: "a missing --context file", extra: ["--context", "nope.md"], message: "nope.md" },
    { why: "a missing --feedback file", extra: ["--feedback", "nope.json"], message: "nope.json" },
  ])("refuses $why before anything starts", async ({ extra, message }) => {
    const project = await improveProject(temp, "");
    const h = cliHarness(project);

    const code = await main([...improveArgs(project), ...extra], h.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain(message);
    expect(h.loads()).toBe(0);
  });

  it("refuses a suite with no execution cases", async () => {
    const project = await improveProject(temp, "", { ...IMPROVE_SUITE, cases: TRIGGER_CASES });
    const h = cliHarness(project);

    const code = await main([...improveArgs(project), "--dry-run"], h.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain("skillforge optimize description");
    expect(h.loads()).toBe(0);
  });

  it("prints its help, and is listed among the commands", async () => {
    const project = await improveProject(temp, "");
    const h = cliHarness(project);
    expect(await main(["improve", "--help"], h.ctx)).toBe(ExitCode.Ok);
    expect(h.stdout()).toBe(IMPROVE_HELP);

    const top = cliHarness(project);
    expect(await main(["--help"], top.ctx)).toBe(ExitCode.Ok);
    expect(top.stdout()).toMatch(/^ {2}improve {2,}\S/m);
  });
});
