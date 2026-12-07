import { mkdir } from "node:fs/promises";
import path from "node:path";
import { assertFree } from "../../src/authoring/place.ts";
import { loadSuite } from "../../src/evals/suite.ts";
import type { ExamplesStore } from "../../src/schemas/examples.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import type { Project } from "./project.ts";
import { type TempDirs, writeTree } from "./tmp.ts";

/** Made-up examples: two guidance anchors and one independent held-aside output. */
export const TINY_EXAMPLES: ExamplesStore = {
  schemaVersion: 1,
  skillName: "demo-skill",
  styleNote: "Plain, helpful and short.",
  examples: [
    {
      id: "anchor-liked",
      task: "Reply to a late delivery.",
      output: "Sorry it is late. I will check today.",
      verdict: "liked",
      note: "Direct and practical.",
    },
    {
      id: "anchor-not-me",
      task: "Reply to a late delivery.",
      output: "Esteemed patron, our exceptional logistics constellation awaits!",
      verdict: "not-me",
      note: "Too ornate.",
    },
    {
      id: "held-one",
      task: "Reply to a missing receipt.",
      output: "I will send a copy today.",
      verdict: "liked",
      note: "HELD_NOTE_NEVER_SHOW",
    },
  ],
};

/** Standalone offline smoke generator; accepts only a new or empty caller-selected folder. */
export async function writeTasteSmokeFixture(
  root: string,
  extraAssertions: unknown[] = [],
  extraCases: unknown[] = [],
) {
  await assertFree(root);
  const skillDir = path.join(root, "demo-skill");
  const suiteFile = path.join(skillDir, "evals", "evals.json");
  const suite = {
    schemaVersion: 1,
    skillName: "demo-skill",
    id: "taste-suite",
    cases: [
      {
        id: "reply",
        kind: "execution",
        prompt: "Write a short delivery reply and create report.json with total 2.",
        fixture: "fixtures/data",
        expectedArtifacts: ["report.json"],
        assertions: [
          { id: "report", type: "file-exists", path: "report.json" },
          { id: "voice", type: "taste" },
          ...extraAssertions,
        ],
      },
      ...extraCases,
    ],
  };
  await writeTree(skillDir, {
    "SKILL.md":
      '---\nname: demo-skill\ndescription: Use when asked for a short delivery reply and report.json.\n---\nWrite one short, helpful delivery reply in everyday words as the final answer. Also create report.json containing {"total":2}. Use file tools only, never a shell.\n',
  });
  await writeTree(path.dirname(suiteFile), {
    "evals.json": JSON.stringify(suite),
    "examples.json": JSON.stringify(TINY_EXAMPLES),
    "fixtures/data/data.csv": "sku,qty\nA,1\nB,2\n",
  });
  return {
    root,
    skillDir,
    suiteFile,
    fixtureDir: path.join(skillDir, "evals", "fixtures", "data"),
    base: path.join(root, "runs"),
    sandboxRoot: path.join(root, "sandbox"),
    certaintyDir: path.join(root, "certainty"),
  };
}

export async function makeTasteProject(
  temp: TempDirs,
  extraAssertions: unknown[] = [],
  extraCases: unknown[] = [],
): Promise<Project> {
  const paths = await writeTasteSmokeFixture(await temp.make("taste"), extraAssertions, extraCases);
  const home = path.join(paths.root, "home");
  await mkdir(home);
  const skill = await loadSkill(paths.skillDir);
  const suite = await loadSuite(paths.suiteFile, {
    skillName: skill.name,
    skillDir: paths.skillDir,
    allowTaste: true,
  });
  return { ...paths, home, skill, suite };
}
