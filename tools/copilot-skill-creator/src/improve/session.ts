import path from "node:path";
import { z } from "zod";
import {
  bulletList,
  checkSkill,
  collectSkill,
  type SkillCheck,
  type SkillWork,
  skillFolders,
} from "../authoring/draft.ts";
import { editRepairs, type FoundIn } from "../authoring/edit.ts";
import { type LoopResult, runLoop } from "../authoring/loop.ts";
import { renderPrompt } from "../authoring/prompts.ts";
import type { AuthoringRun } from "../authoring/session.ts";
import { fence } from "../evals/transcript.ts";
import { errorMessage } from "../utils/errors.ts";
import { readTextLimited } from "../utils/fs-safe.ts";
import { clip, plural } from "../utils/text.ts";
import {
  type Analysis,
  type CaseCause,
  isStrongRejection,
  STYLE_DISAGREEMENT,
} from "./analysis.ts";

export const IMPROVEMENT_FILE = "improvement.json";
const MAX_IMPROVEMENT_BYTES = 256 * 1024;

/** The most failing cases, and trials per case, one improvement session is shown. */
export const MAX_SHOWN_CASES = 20;
export const MAX_SHOWN_TRIALS = 3;
const MAX_PROMPT_CHARS = 4000;
const MAX_CHECK_CHARS = 600;
const MAX_ANSWER_CHARS = 2000;
const MAX_REFUSALS = 5;

/**
 * The causes a change to the skill's content can address. A skill that was not used needs a new
 * description, and a case that could not be scored has no evidence to learn from.
 */
export const IMPROVABLE_CAUSES: ReadonlySet<CaseCause> = new Set([
  "needs-judgement",
  "flaky",
  "permission-tool",
]);

/** With taste checks, an answer that is not the style wanted is improvable too. */
export const IMPROVABLE_CAUSES_WITH_TASTE: ReadonlySet<CaseCause> = new Set([
  ...IMPROVABLE_CAUSES,
  STYLE_DISAGREEMENT,
]);

/**
 * What a failed taste check says to an improvement session. A judge's own words may quote saved
 * examples, and the session never sees those, so it gets this instead.
 */
export const TASTE_CHECK_MESSAGE = "The answer is not the style wanted.";

/** How failures are shown when the suite has taste checks. */
export interface TasteShowing {
  /** Only these cases may be shown; every other case is held aside. */
  allowed: ReadonlySet<string>;
  /** The note a person saved on one output, if any. */
  noteOf: (caseId: string, trial: number) => string | undefined;
}

/** Why the improvement session thinks a task failed. */
export const DIAGNOSIS_CAUSES = [
  "incorrect-instruction",
  "ambiguous-output-contract",
  "missing-helper",
  "missing-resource",
  "invalid-evaluator",
  "other",
] as const;
export type DiagnosisCause = (typeof DIAGNOSIS_CAUSES)[number];

const ID = z.string().min(1).max(200);
const improvementSchema = z.object({
  diagnosis: z
    .array(
      z.object({
        caseId: ID,
        cause: z.enum(DIAGNOSIS_CAUSES),
        explanation: z.string().max(4000),
      }),
    )
    .max(200),
  changes: z
    .array(
      z.object({
        file: z.string().max(500),
        change: z.string().max(4000),
        cases: z.array(ID).max(200),
      }),
    )
    .max(100),
});
export type Improvement = z.infer<typeof improvementSchema>;

export interface ShownTrial {
  trial: number;
  failedChecks: Array<{ id: string; message: string }>;
  /** Requests the sandbox refused that point to a permission or tool problem, as `kind: target`. */
  refused: string[];
  finalAnswer: string | null;
  /** With taste checks only: the note a person saved on this answer. */
  note?: string;
}

/** One failing case as the improvement session sees it: the task and its failed trials only. */
export interface ShownFailure {
  caseId: string;
  prompt: string;
  scored: number;
  passed: number;
  trials: ShownTrial[];
}

/**
 * The failures a skill change can address, with the final answer of each failed trial. Only
 * failing cases get here, so a passing case or a trigger case cannot reach the prompt.
 */
export async function shownFailures(
  analysis: Analysis,
  answerOf: (caseId: string, trial: number) => Promise<string | null>,
  taste?: TasteShowing,
): Promise<{ failures: ShownFailure[]; omitted: string[] }> {
  const causes = taste === undefined ? IMPROVABLE_CAUSES : IMPROVABLE_CAUSES_WITH_TASTE;
  const improvable = analysis.findings.filter(
    (finding) =>
      finding.kind === "execution" &&
      causes.has(finding.cause) &&
      (taste === undefined || taste.allowed.has(finding.caseId)),
  );
  const failures: ShownFailure[] = [];
  for (const finding of improvable.slice(0, MAX_SHOWN_CASES)) {
    const trials: ShownTrial[] = [];
    const failed = finding.evidence.filter((evidence) => evidence.result === "failed");
    for (const evidence of failed.slice(0, MAX_SHOWN_TRIALS)) {
      const note = taste?.noteOf(finding.caseId, evidence.trial);
      trials.push({
        trial: evidence.trial,
        failedChecks: evidence.failedChecks.map(({ id, type, message }) => ({
          id,
          message: taste !== undefined && type === "taste" ? TASTE_CHECK_MESSAGE : message,
        })),
        refused: evidence.rejections
          .filter(isStrongRejection)
          .slice(0, MAX_REFUSALS)
          .map((r) => (r.target ? `${r.kind}: ${r.target}` : r.kind)),
        finalAnswer: await answerOf(finding.caseId, evidence.trial),
        ...(note === undefined ? {} : { note }),
      });
    }
    failures.push({
      caseId: finding.caseId,
      prompt: finding.prompt,
      scored: finding.scored,
      passed: finding.passed,
      trials,
    });
  }
  return { failures, omitted: improvable.slice(MAX_SHOWN_CASES).map((f) => f.caseId) };
}

/** The failures as Markdown, with everything that came from the task or the agent in a fence. */
export function describeFailures(
  failures: readonly ShownFailure[],
  omitted: readonly string[],
): string {
  const sections = failures.map((failure) => {
    const parts = [
      `## Task \`${failure.caseId}\``,
      `Failed in ${failure.scored - failure.passed} of ${plural(failure.scored, "scored trial")}. The task:`,
      fence(clip(failure.prompt, MAX_PROMPT_CHARS)),
    ];
    for (const trial of failure.trials) {
      parts.push(`### Trial ${trial.trial}`);
      if (trial.failedChecks.length > 0) {
        const checks = trial.failedChecks.map(
          (check) => `${check.id}: ${clip(check.message, MAX_CHECK_CHARS)}`,
        );
        parts.push("Failed checks:", fence(checks.join("\n")));
      }
      if (trial.refused.length > 0)
        parts.push("Refused requests:", fence(trial.refused.join("\n")));
      parts.push(
        trial.finalAnswer === null
          ? "The agent gave no final answer."
          : `The agent's final answer:\n\n${fence(clip(trial.finalAnswer, MAX_ANSWER_CHARS))}`,
      );
      if (trial.note !== undefined) {
        parts.push(`The reviewer's note on it:\n\n${fence(clip(trial.note, MAX_CHECK_CHARS * 2))}`);
      }
    }
    return parts.join("\n\n");
  });
  if (omitted.length > 0) {
    const count =
      omitted.length === 1 ? "1 more failing task is" : `${omitted.length} more failing tasks are`;
    sections.push(`${count} left out to keep this message short.`);
  }
  return sections.join("\n\n");
}

function listed(ids: readonly string[]): string {
  return ids.join(", ");
}

/**
 * Checks `improvement.json`: its form, and that it diagnoses exactly the tasks the session was
 * shown. Its problems are worth a repair, but never make an attempt unusable on their own.
 */
export function checkImprovement(
  text: string | null,
  caseIds: readonly string[],
): { value: Improvement | null; problems: string[] } {
  if (text === null) {
    return {
      value: null,
      problems: [`The session did not write ${IMPROVEMENT_FILE} in the working directory root.`],
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return {
      value: null,
      problems: [`${IMPROVEMENT_FILE} is not valid JSON: ${errorMessage(error)}`],
    };
  }
  const parsed = improvementSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      value: null,
      problems: [
        `${IMPROVEMENT_FILE} must hold one JSON object with a "diagnosis" list of {"caseId", "cause", "explanation"} and a "changes" list of {"file", "change", "cases"}, where each cause is one of: ${DIAGNOSIS_CAUSES.join(", ")}.`,
      ],
    };
  }
  const value = parsed.data;
  const known = new Set(caseIds);
  const diagnosed = new Set(value.diagnosis.map((entry) => entry.caseId));
  const problems: string[] = [];
  const missing = caseIds.filter((id) => !diagnosed.has(id));
  if (missing.length > 0) {
    problems.push(
      `${IMPROVEMENT_FILE} has no diagnosis for: ${listed(missing)}. Give one entry for every failing task.`,
    );
  }
  const strangers = [...diagnosed].filter((id) => !known.has(id));
  if (strangers.length > 0) {
    problems.push(
      `${IMPROVEMENT_FILE} diagnoses tasks that are not among the failures: ${listed(strangers)}.`,
    );
  }
  const fixed = [...new Set(value.changes.flatMap((change) => change.cases))];
  const unknownFixed = fixed.filter((id) => !known.has(id));
  if (unknownFixed.length > 0) {
    problems.push(
      `${IMPROVEMENT_FILE} says a change fixes tasks that are not among the failures: ${listed(unknownFixed)}.`,
    );
  }
  return { value, problems };
}

async function readImprovement(
  attemptDir: string,
): Promise<{ text: string | null; problem: string | null }> {
  try {
    const read = await readTextLimited(
      path.join(attemptDir, IMPROVEMENT_FILE),
      MAX_IMPROVEMENT_BYTES,
    );
    if (read.truncated) {
      return {
        text: null,
        problem: `${IMPROVEMENT_FILE} is larger than ${MAX_IMPROVEMENT_BYTES / 1024} KB. Keep each explanation and change short.`,
      };
    }
    return { text: read.text, problem: null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: null, problem: null };
    return { text: null, problem: `${IMPROVEMENT_FILE} could not be read: ${errorMessage(error)}` };
  }
}

export interface ImproveSessionInput {
  name: string;
  /** The description, which no attempt may change. */
  description: string;
  failures: readonly ShownFailure[];
  /** Failing cases left out of the prompt. */
  omitted: readonly string[];
  /** The author's notes as rendered context, or "none". */
  notes: string;
  /** A person's review of the output, as `reviewForImprove` renders it, or "none". */
  review: string;
  /** With taste checks only: the prompt's taste section; empty otherwise. */
  taste?: string;
  /** A folder that holds `<name>/`: the skill to improve, without tool-side files. */
  seedDir: string;
  /** What the validator said about the skill before; its warnings are not repaired. */
  baseline: FoundIn;
  maxRepairs: number;
}

export interface ImproveCheck extends SkillCheck {
  improvement: Improvement | null;
}

export interface SkillImprovement {
  loop: LoopResult<ImproveCheck>;
  /** The chosen attempt's skill folder, or null when no attempt was usable. */
  skillDir: string | null;
  improvement: Improvement | null;
}

/**
 * Asks for a revision of the skill from its failures, checks it, and asks for repairs until it
 * passes or the budget is spent. An attempt that changes the description, or does not validate,
 * is unusable; one whose `improvement.json` falls short is usable, but repaired if it can be.
 */
export async function improveSkill(
  run: AuthoringRun,
  input: ImproveSessionInput,
): Promise<SkillImprovement> {
  const { name, description } = input;
  const caseIds = input.failures.map((failure) => failure.caseId);
  const shownDescription = fence(description);
  const attempts = 1 + input.maxRepairs;
  const select = editRepairs(input.baseline, name);
  let checked = 0;
  const loop = await runLoop<SkillWork, ImproveCheck>(run, {
    maxRepairs: input.maxRepairs,
    first: async () => {
      run.say("Asking for a revision of the skill from its failures.");
      return {
        label: "improve",
        prompt: await renderPrompt("improve-from-failures", {
          name,
          description: shownDescription,
          failures: describeFailures(input.failures, input.omitted),
          notes: input.notes,
          review: input.review,
          taste: input.taste ?? "",
        }),
        seedDir: input.seedDir,
        folders: skillFolders(name),
      };
    },
    repair: async (previous) => {
      run.say(`Repairing the revision (attempt ${previous.n + 1} of at most ${attempts}).`);
      return {
        label: "repair",
        prompt: await renderPrompt("repair-improvement", {
          name,
          problems: bulletList(previous.problems),
          description: shownDescription,
        }),
        seedDir: previous.dir,
        folders: skillFolders(name),
      };
    },
    collect: (session, dir) => collectSkill(session, dir, name, IMPROVEMENT_FILE),
    check: async (dir, work) => {
      const skill = await checkSkill(dir, name, work, select);
      const problems = [...skill.problems];
      let blocking = skill.blocking;
      const now = skill.value.report.skill?.description;
      if (now !== undefined && now !== description) {
        problems.push(
          `The description in \`${name}/SKILL.md\` was changed, and it must stay exactly as it was. Restore it.`,
        );
        blocking = true;
      }
      const read = await readImprovement(dir);
      if (read.problem !== null) problems.push(read.problem);
      const improvement =
        read.problem === null
          ? checkImprovement(read.text, caseIds)
          : { value: null, problems: [] };
      problems.push(...improvement.problems);
      checked += 1;
      run.say(
        problems.length === 0
          ? `Attempt ${checked} passes every check.`
          : `Attempt ${checked} has ${plural(problems.length, "problem")} to fix.`,
      );
      return { value: { ...skill.value, improvement: improvement.value }, problems, blocking };
    },
  });
  const chosen = loop.chosen;
  return {
    loop,
    skillDir: chosen === null ? null : path.join(chosen.dir, name),
    improvement: chosen?.value.improvement ?? null,
  };
}
