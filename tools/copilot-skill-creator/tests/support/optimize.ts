import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";
import type { FakeScript, FakeScriptContext } from "./fake-port.ts";

export const POSITIVE = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
export const NEGATIVE = ["golf", "hotel", "india", "juliet", "kilo", "lima"];
export const KEYWORDS = [...POSITIVE, ...NEGATIVE];

export function positivePrompt(keyword: string): string {
  return `Build the ${keyword} demo report from the CSV export.`;
}
export function negativePrompt(keyword: string): string {
  return `Plan a ${keyword} weekend trip with friends.`;
}

/** Twelve trigger cases, six of each kind, for the demo skill. */
export const OPTIMIZE_SUITE = {
  schemaVersion: 1,
  id: "optimize-suite",
  skillName: "demo-skill",
  cases: [
    ...POSITIVE.map((keyword) => ({
      id: `pos-${keyword}`,
      kind: "trigger",
      prompt: positivePrompt(keyword),
      shouldInvoke: true,
    })),
    ...NEGATIVE.map((keyword) => ({
      id: `neg-${keyword}`,
      kind: "trigger",
      prompt: negativePrompt(keyword),
      shouldInvoke: false,
    })),
  ],
};

/** A description that names every positive keyword and no negative one. */
export const ALL_POSITIVE = `Use for the ${POSITIVE.join(", ")} demo reports built from a CSV export.`;

function keywordOf(prompt: string): string | null {
  return KEYWORDS.find((keyword) => prompt.includes(` ${keyword} `)) ?? null;
}

/** The description of the skill a trial was offered. */
async function offeredDescription(ctx: FakeScriptContext): Promise<string> {
  for (const root of ctx.options.skillDirectories) {
    for (const dir of await readdir(root)) {
      const text = await readFile(path.join(root, dir, "SKILL.md"), "utf8").catch(() => null);
      if (text === null) continue;
      const description = parseSkillMd(text).frontmatter?.description;
      return typeof description === "string" ? description : "";
    }
  }
  return "";
}

export type Reply = { description: string; rationale?: string } | { raw: string } | "hang";

export interface Scripted {
  script: FakeScript;
  /** Every proposer prompt, in order. */
  proposerPrompts: string[];
  /** The descriptions offered to trials, one entry per trial. */
  trialDescriptions: string[];
}

/**
 * Trials use the skill exactly when its description names the keyword of the request. Proposer
 * sessions (offered no skill) write the next scripted reply into proposal.json.
 */
export function scriptedOptimizer(
  replies: Reply[],
  onTrial?: (description: string, prompt: string) => void,
): Scripted {
  const proposerPrompts: string[] = [];
  const trialDescriptions: string[] = [];
  const queue = [...replies];
  const script: FakeScript = async (ctx) => {
    ctx.usage();
    if (ctx.options.skillDirectories.length === 0) {
      proposerPrompts.push(ctx.prompt);
      const reply = queue.shift() ?? { raw: "no reply scripted" };
      if (reply === "hang") return ctx.hang();
      const text = "raw" in reply ? reply.raw : JSON.stringify(reply);
      await ctx.writeWorkspaceFile("proposal.json", text);
      ctx.assistantSays("Wrote proposal.json.");
      return undefined;
    }
    const description = await offeredDescription(ctx);
    trialDescriptions.push(description);
    onTrial?.(description, ctx.prompt);
    const keyword = keywordOf(ctx.prompt);
    if (keyword !== null && description.includes(keyword)) ctx.invokeSkill("demo-skill");
    ctx.assistantSays("Done.");
    return undefined;
  };
  return { script, proposerPrompts, trialDescriptions };
}
