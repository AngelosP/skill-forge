import path from "node:path";
import type { Diagnostic } from "../skills/frontmatter.ts";
import { isToolSidePath, type ValidationReport, validateSkillDir } from "../skills/validator.ts";
import { readTextLimited } from "../utils/fs-safe.ts";
import { toPosix } from "../utils/paths.ts";
import { oneLine, plural } from "../utils/text.ts";
import { type Checked, type LoopResult, runLoop } from "./loop.ts";
import { renderPrompt } from "./prompts.ts";
import { type AuthoringRun, copyOutputs, type SessionOutput } from "./session.ts";

/** Warnings worth a repair session. The rest are shown to the user, who can decide about them. */
const REPAIRABLE_WARNINGS: ReadonlySet<string> = new Set([
  "DESCRIPTION_SHORT",
  "DESCRIPTION_MULTILINE",
  "FIELD_UNKNOWN",
  "FRONTMATTER_YAML_WARNING",
  "BODY_EMPTY",
  "BODY_LONG",
  "EXECUTABLE_BUNDLED",
]);

export const ASSUMPTIONS_FILE = "assumptions.md";
const MAX_ASSUMPTIONS_BYTES = 64 * 1024;

const SKILL_SUBFOLDERS = ["references", "assets", "scripts"] as const;

/** The folders a drafted skill may use. The model cannot make a folder, so the tool makes them. */
export function skillFolders(name: string): string[] {
  return [name, ...SKILL_SUBFOLDERS.map((subfolder) => `${name}/${subfolder}`)];
}

export interface SkillWork {
  /** Files copied from `<name>/`. */
  files: number;
  /** Tool-side files the model wrote into the skill folder; they are never shipped. */
  droppedToolSide: string[];
  /** Files written outside `<name>/`. */
  stray: string[];
  /** Files written outside the working directory altogether, which are never collected. */
  writtenElsewhere: string[];
  /** Commands and other actions the model tried that the sandbox refused. */
  rejected: string[];
}

export interface SkillCheck {
  report: ValidationReport;
  work: SkillWork;
}

export interface SkillDraftInput {
  name: string;
  request: string;
  context: string;
  /** Rendered, preflight-budgeted untrusted examples fragment; absent preserves the old prompt. */
  examplesGuidance?: string;
  maxRepairs: number;
}

export interface SkillDraft {
  loop: LoopResult<SkillCheck>;
  /** The chosen attempt's skill folder, or null when no attempt was usable. */
  skillDir: string | null;
  assumptions: string | null;
}

/** Shows a path in a diagnostic as the model knows it, instead of where the tool keeps the draft. */
export function relativizeText(text: string, root: string, shown: string): string {
  const spellings = [...new Set([root, toPosix(root)])].sort((a, b) => b.length - a.length);
  return spellings.reduce((current, spelling) => current.split(spelling).join(shown), text);
}

export function describeProblem(d: Diagnostic, root: string, shown: string): string {
  const clean = (text: string) => oneLine(relativizeText(text, root, shown), 500);
  const where = d.line === undefined ? "" : ` (line ${d.line})`;
  const hint = d.hint ? ` ${clean(d.hint)}` : "";
  return `[${d.code}] ${clean(d.message)}${where}${hint}`;
}

/** What a repair session is asked to fix: every error, plus the warnings worth fixing. */
export function repairable(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return diagnostics.filter(
    (d) => d.severity === "error" || (d.severity === "warning" && REPAIRABLE_WARNINGS.has(d.code)),
  );
}

/**
 * Copies a session's skill files into `attemptDir`. Besides `<name>/`, only `rootFile`, the note the
 * model was asked to leave beside the skill, is kept; tool-side files are never shipped.
 */
export async function collectSkill(
  session: SessionOutput,
  attemptDir: string,
  name: string,
  rootFile: string,
): Promise<SkillWork> {
  const prefix = `${name}/`;
  const work: SkillWork = {
    files: 0,
    droppedToolSide: [],
    stray: [],
    writtenElsewhere: session.writtenElsewhere,
    rejected: session.rejected,
  };
  await copyOutputs(session.outputs, attemptDir, (relative) => {
    if (relative.startsWith(prefix)) {
      if (isToolSidePath(relative.slice(prefix.length))) {
        work.droppedToolSide.push(relative);
        return null;
      }
      work.files += 1;
      return relative;
    }
    if (relative === rootFile) return relative;
    work.stray.push(relative);
    return null;
  });
  return work;
}

/** Chooses, from a report's diagnostics, the ones a repair session must fix. */
export type RepairSelector = (diagnostics: readonly Diagnostic[], root: string) => Diagnostic[];

export async function checkSkill(
  attemptDir: string,
  name: string,
  work: SkillWork,
  select: RepairSelector = repairable,
): Promise<Checked<SkillCheck>> {
  const skillDir = path.join(attemptDir, name);
  const report = await validateSkillDir(skillDir);
  const blocking = report.diagnostics.some((d) => d.severity === "error");
  if (work.files === 0) {
    // Only files are copied out, so the attempt has no folder even though the model had one.
    // The checker's "directory not found" would tell a model in an existing folder that it is missing.
    const misplaced = [...work.stray, ...work.writtenElsewhere];
    const elsewhere =
      misplaced.length > 0
        ? ` These files were written elsewhere: ${misplaced
            .slice(0, 10)
            .map((file) => `\`${file}\``)
            .join(", ")}.`
        : "";
    return {
      value: { report, work },
      problems: [
        `Nothing was written inside \`${name}/\`, which exists and is empty.${elsewhere} Write the skill to \`${name}/SKILL.md\`.`,
      ],
      blocking,
    };
  }
  const problems = select(report.diagnostics, report.path).map((d) =>
    describeProblem(d, report.path, name),
  );
  return { value: { report, work }, problems, blocking };
}

export function bulletList(items: readonly string[]): string {
  return items.map((item) => `- ${item}`).join("\n");
}

/** Drafts a skill, checks it, and asks for repairs until it validates or the budget is spent. */
export async function draftSkill(run: AuthoringRun, input: SkillDraftInput): Promise<SkillDraft> {
  const { name, request, context } = input;
  const attempts = 1 + input.maxRepairs;
  let checked = 0;
  const loop = await runLoop<SkillWork, SkillCheck>(run, {
    maxRepairs: input.maxRepairs,
    first: async () => {
      run.say("Drafting the skill.");
      return {
        label: "draft",
        prompt:
          (await renderPrompt("author", { name, request, context })) +
          (input.examplesGuidance ?? ""),
        folders: skillFolders(name),
      };
    },
    repair: async (previous) => {
      run.say(`Repairing the draft (attempt ${previous.n + 1} of at most ${attempts}).`);
      return {
        label: "repair",
        prompt:
          (await renderPrompt("repair-skill", {
            name,
            request,
            problems: bulletList(previous.problems),
          })) + (input.examplesGuidance ?? ""),
        seedDir: previous.dir,
        folders: skillFolders(name),
      };
    },
    collect: (session, dir) => collectSkill(session, dir, name, ASSUMPTIONS_FILE),
    check: async (dir, work) => {
      const result = await checkSkill(dir, name, work);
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
  if (chosen === null) return { loop, skillDir: null, assumptions: null };
  const assumptions = await readTextLimited(
    path.join(chosen.dir, ASSUMPTIONS_FILE),
    MAX_ASSUMPTIONS_BYTES,
  )
    .then((read) => read.text.trim())
    .catch(() => null);
  return {
    loop,
    skillDir: path.join(chosen.dir, name),
    assumptions: assumptions === "" ? null : assumptions,
  };
}
