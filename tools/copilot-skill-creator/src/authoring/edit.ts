import path from "node:path";
import type { Diagnostic } from "../skills/frontmatter.ts";
import { readTextLimited } from "../utils/fs-safe.ts";
import { plural } from "../utils/text.ts";
import {
  bulletList,
  checkSkill,
  collectSkill,
  type RepairSelector,
  relativizeText,
  repairable,
  type SkillCheck,
  type SkillWork,
  skillFolders,
} from "./draft.ts";
import { type LoopResult, runLoop } from "./loop.ts";
import { renderPrompt } from "./prompts.ts";
import type { AuthoringRun } from "./session.ts";

export const CHANGES_FILE = "changes.md";
const MAX_CHANGES_BYTES = 64 * 1024;

/** A validation report's diagnostics, and the skill folder they were found in. */
export interface FoundIn {
  diagnostics: readonly Diagnostic[];
  root: string;
}

/**
 * The warnings in `after` that `before` did not have. Each is matched first to an old one of the
 * same kind and text, then to any old one of the same kind that is left, so a warning whose text
 * changed (a body that grew, say) is still the old one. Paths are compared as the model sees them.
 */
export function newWarnings(after: FoundIn, before: FoundIn, name: string): Diagnostic[] {
  const textOf = (d: Diagnostic, root: string) =>
    `${d.code}\u0000${relativizeText(d.message, root, name)}`;
  const left = before.diagnostics.filter((d) => d.severity === "warning");
  const take = (match: (old: Diagnostic) => boolean): boolean => {
    const index = left.findIndex(match);
    if (index < 0) return false;
    left.splice(index, 1);
    return true;
  };
  const warnings = after.diagnostics.filter((d) => d.severity === "warning");
  const unmatched = warnings.filter(
    (d) => !take((old) => textOf(old, before.root) === textOf(d, after.root)),
  );
  return unmatched.filter((d) => !take((old) => old.code === d.code));
}

export interface SkillEditInput {
  name: string;
  change: string;
  context: string;
  /** Rendered, preflight-budgeted untrusted examples fragment; absent preserves the old prompt. */
  examplesGuidance?: string;
  /** A folder that holds `<name>/`: the skill as the model first sees it, without tool-side files. */
  seedDir: string;
  /** What the validator said about the skill before the edit. Its warnings are not repaired. */
  baseline: FoundIn;
  maxRepairs: number;
}

export interface SkillEdit {
  loop: LoopResult<SkillCheck>;
  /** The chosen attempt's skill folder, or null when no attempt was usable. */
  skillDir: string | null;
  /** The model's own account of what it changed. */
  changes: string | null;
}

/**
 * What a repair of an edit must fix: every error, but only the warnings the edit brought in. The
 * skill's old warnings are the user's business, not the model's.
 */
export function editRepairs(baseline: FoundIn, name: string): RepairSelector {
  return (diagnostics, root) => {
    const fresh = new Set(newWarnings({ diagnostics, root }, baseline, name));
    return repairable(diagnostics).filter((d) => d.severity === "error" || fresh.has(d));
  };
}

/**
 * Asks for a change to an existing skill, checks the result, and asks for repairs until it
 * validates or the budget is spent. Every error is repaired, but only the warnings the edit
 * brought in: the skill's old warnings are the user's business, not the model's.
 */
export async function editSkill(run: AuthoringRun, input: SkillEditInput): Promise<SkillEdit> {
  const { name, change, context, baseline } = input;
  const attempts = 1 + input.maxRepairs;
  const select = editRepairs(baseline, name);
  let checked = 0;
  const loop = await runLoop<SkillWork, SkillCheck>(run, {
    maxRepairs: input.maxRepairs,
    first: async () => {
      run.say("Editing the skill.");
      return {
        label: "edit",
        prompt:
          (await renderPrompt("improve", { name, change, context })) +
          (input.examplesGuidance ?? ""),
        seedDir: input.seedDir,
        folders: skillFolders(name),
      };
    },
    repair: async (previous) => {
      run.say(`Repairing the edit (attempt ${previous.n + 1} of at most ${attempts}).`);
      return {
        label: "repair",
        prompt:
          (await renderPrompt("repair-edit", {
            name,
            change,
            problems: bulletList(previous.problems),
          })) + (input.examplesGuidance ?? ""),
        seedDir: previous.dir,
        folders: skillFolders(name),
      };
    },
    collect: (session, dir) => collectSkill(session, dir, name, CHANGES_FILE),
    check: async (dir, work) => {
      const result = await checkSkill(dir, name, work, select);
      checked += 1;
      run.say(
        result.problems.length === 0
          ? `Attempt ${checked} passes every check.`
          : `Attempt ${checked} has ${plural(result.problems.length, "problem")} to fix.`,
      );
      return result;
    },
  });
  const chosen = loop.chosen;
  if (chosen === null) return { loop, skillDir: null, changes: null };
  const changes = await readTextLimited(path.join(chosen.dir, CHANGES_FILE), MAX_CHANGES_BYTES)
    .then((read) => read.text.trim())
    .catch(() => null);
  return {
    loop,
    skillDir: path.join(chosen.dir, name),
    changes: changes === "" ? null : changes,
  };
}
