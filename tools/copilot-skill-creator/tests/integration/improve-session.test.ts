import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AuthoringRun } from "../../src/authoring/session.ts";
import {
  IMPROVEMENT_FILE,
  improveSkill,
  type ShownFailure,
  type SkillImprovement,
} from "../../src/improve/session.ts";
import { validateSkillDir } from "../../src/skills/validator.ts";
import type { FakeScript, FakeScriptContext } from "../support/fake-port.ts";
import { DEMO_MODEL, fakeRuntime } from "../support/project.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const NAME = "demo-skill";
const DESCRIPTION =
  "Use when the user asks for a demo report built from a CSV export. Writes report.json.";
const BODY = "# Demo\n\nRead data.csv and write report.json.\n";
const BETTER = "# Demo\n\nRead data.csv, count the data rows only, and write report.json.\n";

function skillMd(body: string, description = DESCRIPTION): string {
  return `---\nname: ${NAME}\ndescription: ${description}\n---\n${body}`;
}

const FAILURES: ShownFailure[] = [
  {
    caseId: "exec-1",
    prompt: "Build the demo report from data.csv.",
    scored: 3,
    passed: 1,
    trials: [
      {
        trial: 1,
        failedChecks: [{ id: "total-is-two", message: 'report.json at "/total" is 3, expected 2' }],
        refused: [],
        finalAnswer: "I counted every line.",
      },
    ],
  },
  {
    caseId: "exec-2",
    prompt: "Make the demo report for the March export.",
    scored: 3,
    passed: 0,
    trials: [
      { trial: 2, failedChecks: [], refused: ["shell: python count.py"], finalAnswer: null },
    ],
  },
];

function improvementJson(caseIds: readonly string[]): string {
  return JSON.stringify({
    diagnosis: caseIds.map((caseId) => ({
      caseId,
      cause: "incorrect-instruction",
      explanation: "The skill never says to skip the header row.",
    })),
    changes: [{ file: `${NAME}/SKILL.md`, change: "Count data rows only.", cases: [...caseIds] }],
  });
}

type Step = (ctx: FakeScriptContext) => Promise<void>;

/** Each authoring session runs the next step, and every prompt is kept. */
function scripted(steps: Step[]): { script: FakeScript; prompts: string[] } {
  const prompts: string[] = [];
  const queue = [...steps];
  const script: FakeScript = async (ctx) => {
    ctx.usage();
    prompts.push(ctx.prompt);
    const step = queue.shift();
    if (step) await step(ctx);
    ctx.assistantSays("Done.");
    return undefined;
  };
  return { script, prompts };
}

const writes =
  (files: Record<string, string>): Step =>
  async (ctx) => {
    for (const [file, text] of Object.entries(files)) await ctx.writeWorkspaceFile(file, text);
  };

async function improve(
  steps: Step[],
  { maxRepairs = 2, omitted = [] as string[] } = {},
): Promise<{ result: SkillImprovement; prompts: string[] }> {
  const root = await temp.make("improve-session");
  const seedDir = path.join(root, "seed");
  await writeTree(path.join(seedDir, NAME), { "SKILL.md": skillMd(BODY) });
  const report = await validateSkillDir(path.join(seedDir, NAME));
  const { script, prompts } = scripted(steps);
  const { runner } = fakeRuntime({ script });
  const run = await AuthoringRun.start(
    {
      runner,
      sdkVersion: "1.0.34",
      toolVersion: "0.0.0-test",
      platform: process.platform,
      home: path.join(root, "home"),
    },
    { model: DEMO_MODEL, timeoutMs: 5_000, sandboxRoot: path.join(root, "sandbox") },
    { baseDir: path.join(root, "record"), kind: "improve", name: NAME },
  );
  const result = await improveSkill(run, {
    name: NAME,
    description: DESCRIPTION,
    failures: FAILURES,
    omitted,
    notes: "none",
    review: "none",
    seedDir,
    baseline: { diagnostics: report.diagnostics, root: report.path },
    maxRepairs,
  });
  return { result, prompts };
}

describe("improveSkill", () => {
  it("takes a clean revision from the first session, which saw the failures and nothing else", async () => {
    const { result, prompts } = await improve(
      [
        writes({
          [`${NAME}/SKILL.md`]: skillMd(BETTER),
          [IMPROVEMENT_FILE]: improvementJson(["exec-1", "exec-2"]),
        }),
      ],
      { omitted: ["exec-3"] },
    );

    expect(result.loop.attempts).toHaveLength(1);
    expect(result.loop.chosen?.problems).toEqual([]);
    expect(await readFile(path.join(result.skillDir ?? "", "SKILL.md"), "utf8")).toBe(
      skillMd(BETTER),
    );
    expect(result.improvement?.diagnosis.map((entry) => entry.caseId)).toEqual([
      "exec-1",
      "exec-2",
    ]);

    const [prompt] = prompts;
    expect(prompts).toHaveLength(1);
    expect(prompt).toContain(`\`\`\`text\n${DESCRIPTION}\n\`\`\``);
    expect(prompt).toContain("## Task `exec-1`");
    expect(prompt).toContain('total-is-two: report.json at "/total" is 3, expected 2');
    expect(prompt).toContain("shell: python count.py");
    expect(prompt).toContain("1 more failing task is left out to keep this message short.");
    expect(prompt).not.toContain("exec-3");
    expect(prompt).not.toContain("{{");
  });

  it("refuses a changed description and shows the frozen one in the repair", async () => {
    const { result, prompts } = await improve([
      writes({
        [`${NAME}/SKILL.md`]: skillMd(BETTER, "Use for any CSV report at all."),
        [IMPROVEMENT_FILE]: improvementJson(["exec-1", "exec-2"]),
      }),
      writes({ [`${NAME}/SKILL.md`]: skillMd(BETTER) }),
    ]);

    const [first, second] = result.loop.attempts;
    expect(first?.blocking).toBe(true);
    expect(first?.problems.join("\n")).toContain(
      "The description in `demo-skill/SKILL.md` was changed",
    );
    expect(second?.problems).toEqual([]);
    expect(result.loop.chosen?.n).toBe(2);
    // The repair started from the first attempt, so its improvement.json was kept.
    expect(result.improvement?.changes).toHaveLength(1);

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("was changed, and it must stay exactly as it was");
    expect(prompts[1]).toContain(`\`\`\`text\n${DESCRIPTION}\n\`\`\``);
  });

  it("uses a revision whose improvement.json falls short when no repair is left", async () => {
    const { result } = await improve(
      [
        writes({
          [`${NAME}/SKILL.md`]: skillMd(BETTER),
          [IMPROVEMENT_FILE]: improvementJson(["exec-1"]),
        }),
      ],
      { maxRepairs: 0 },
    );

    expect(result.loop.chosen?.blocking).toBe(false);
    expect(result.loop.chosen?.problems).toEqual([
      "improvement.json has no diagnosis for: exec-2. Give one entry for every failing task.",
    ]);
    expect(result.skillDir).not.toBeNull();
    expect(result.improvement?.diagnosis).toHaveLength(1);
  });

  it("offers nothing when every attempt changed the description or broke the skill", async () => {
    const { result } = await improve(
      [
        writes({
          [`${NAME}/SKILL.md`]: skillMd(BETTER, "Use for any CSV report at all."),
          [IMPROVEMENT_FILE]: improvementJson(["exec-1", "exec-2"]),
        }),
        writes({ [`${NAME}/SKILL.md`]: "no frontmatter at all\n" }),
      ],
      { maxRepairs: 1 },
    );

    expect(result.loop.attempts).toHaveLength(2);
    expect(result.loop.attempts.every((attempt) => attempt.blocking)).toBe(true);
    expect(result.loop.chosen).toBeNull();
    expect(result.skillDir).toBeNull();
    expect(result.improvement).toBeNull();
  });

  it("asks for an improvement.json that is missing, without blocking the revision", async () => {
    const { result } = await improve([writes({ [`${NAME}/SKILL.md`]: skillMd(BETTER) })], {
      maxRepairs: 0,
    });

    expect(result.loop.chosen?.problems).toEqual([
      "The session did not write improvement.json in the working directory root.",
    ]);
    expect(result.skillDir).not.toBeNull();
    expect(result.improvement).toBeNull();
  });
});
