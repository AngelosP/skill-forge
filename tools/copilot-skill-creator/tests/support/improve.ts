import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";
import type { FakeScript, FakeScriptContext } from "./fake-port.ts";
import { makeProject, type Project } from "./project.ts";
import type { TempDirs } from "./tmp.ts";

export const NAME = "demo-skill";
export const DESCRIPTION =
  "Use when the user asks for a demo report built from a CSV export. Writes report.json.";

/** What a trial does depends on these phrases in the skill body it was offered. */
export const HEADER = "Skip the header row.";
export const SUM = "Add up the qty column.";
export const ALWAYS = "Use this skill for every request.";

export const PROMPTS = {
  total: "Produce the demo report from data.csv.",
  sum: "Produce the demo quantity summary from data.csv.",
  pos: "Build the demo report from the CSV export.",
  neg: "What is the capital of France?",
};

export const TRIGGER_CASES = [
  { id: "t-pos", kind: "trigger", prompt: PROMPTS.pos, shouldInvoke: true },
  { id: "t-neg", kind: "trigger", prompt: PROMPTS.neg, shouldInvoke: false },
];
export const EXECUTION_CASES = [
  {
    id: "exec-total",
    kind: "execution",
    prompt: PROMPTS.total,
    fixture: "fixtures/data",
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
    fixture: "fixtures/data",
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
];
/** Two execution cases, each passed only when the body has its phrase, and two trigger cases. */
export const IMPROVE_SUITE = {
  schemaVersion: 1,
  id: "improve-suite",
  skillName: NAME,
  cases: [...TRIGGER_CASES, ...EXECUTION_CASES],
};

export function improveSkillMd(body: string, description = DESCRIPTION): string {
  return `---\nname: ${NAME}\ndescription: ${description}\n---\n# Demo\n\nRead data.csv and write the file asked for.\n${body}`;
}

/** The demo project, with `body` appended to the skill's instructions. */
export async function improveProject(
  temp: TempDirs,
  body: string,
  suite: unknown = IMPROVE_SUITE,
): Promise<Project> {
  const made = await makeProject(temp, { suite });
  await writeFile(path.join(made.skillDir, "SKILL.md"), improveSkillMd(body));
  return made;
}

async function bodyOffered(ctx: FakeScriptContext): Promise<string> {
  for (const root of ctx.options.skillDirectories) {
    const text = await readFile(path.join(root, NAME, "SKILL.md"), "utf8").catch(() => null);
    if (text !== null) return parseSkillMd(text).body;
  }
  return "";
}

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      found.push(
        path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
      );
    }
  }
  return found.sort();
}

/** A revision of the body, one that changes nothing, or one that changes the description. */
export type Revision = { body: string; description?: string } | "unchanged";

export interface ScriptedImprover {
  script: FakeScript;
  /** Every improvement session's prompt, in order. */
  sessionPrompts: string[];
  /** The files each improvement session found in its workspace. */
  sessionFiles: string[][];
  /** The prompts trials were given. */
  trialPrompts: string[];
}

/**
 * Trials follow the phrases in the body they were offered: an execution trial writes a right
 * file only when its phrase is there, and a trigger trial uses the skill for the demo report
 * request, or for anything once told to. Improvement sessions (offered no skill) write the next
 * scripted revision and an `improvement.json` that diagnoses every task they were shown.
 */
export function scriptedImprover(
  revisions: Revision[],
  { invokes = true, onTrial }: { invokes?: boolean; onTrial?: (body: string) => void } = {},
): ScriptedImprover {
  const sessionPrompts: string[] = [];
  const sessionFiles: string[][] = [];
  const trialPrompts: string[] = [];
  const queue = [...revisions];
  const script: FakeScript = async (ctx) => {
    ctx.usage();
    if (ctx.options.skillDirectories.length === 0) {
      sessionPrompts.push(ctx.prompt);
      sessionFiles.push(await filesUnder(ctx.workspaceDir));
      const revision = queue.shift() ?? "unchanged";
      if (revision !== "unchanged") {
        await ctx.writeWorkspaceFile(
          `${NAME}/SKILL.md`,
          improveSkillMd(revision.body, revision.description),
        );
      }
      const ids = [...ctx.prompt.matchAll(/^## Task `([^`]+)`/gm)].map((match) => match[1]);
      await ctx.writeWorkspaceFile(
        "improvement.json",
        JSON.stringify({
          diagnosis: ids.map((caseId) => ({
            caseId,
            cause: "incorrect-instruction",
            explanation: "A step was missing.",
          })),
          changes: [{ file: `${NAME}/SKILL.md`, change: "Added the missing step.", cases: ids }],
        }),
      );
      ctx.assistantSays("Revised the skill.");
      return undefined;
    }
    const body = await bodyOffered(ctx);
    trialPrompts.push(ctx.prompt);
    onTrial?.(body);
    if (ctx.prompt.includes(PROMPTS.total)) {
      if (invokes) ctx.invokeSkill(NAME);
      const total = body.includes(HEADER) ? 2 : 3;
      await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total }));
      ctx.assistantSays(`I counted ${total} rows, header included.`);
    } else if (ctx.prompt.includes(PROMPTS.sum)) {
      if (invokes) ctx.invokeSkill(NAME);
      const sum = body.includes(SUM) ? 3 : 0;
      await ctx.writeWorkspaceFile("summary.json", JSON.stringify({ sum }));
      ctx.assistantSays(`The quantities add up to ${sum}.`);
    } else {
      if (ctx.prompt.includes(PROMPTS.pos) || body.includes(ALWAYS)) ctx.invokeSkill(NAME);
      ctx.assistantSays("Done.");
    }
    return undefined;
  };
  return { script, sessionPrompts, sessionFiles, trialPrompts };
}
