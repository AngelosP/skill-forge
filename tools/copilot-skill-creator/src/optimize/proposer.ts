import { writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type LoopResult, runLoop } from "../authoring/loop.ts";
import { renderPrompt } from "../authoring/prompts.ts";
import { type AuthoringRun, readOutputText } from "../authoring/session.ts";
import { fence } from "../evals/transcript.ts";
import { MAX_DESCRIPTION_LENGTH } from "../skills/validator.ts";
import { errorMessage } from "../utils/errors.ts";
import { oneLine, plural } from "../utils/text.ts";
import { replaceDescription } from "./candidate.ts";

export const PROPOSAL_FILE = "proposal.json";

/** One train request and how a description did on it. Dev and holdout requests never get here. */
export interface TrainCase {
  prompt: string;
  shouldInvoke: boolean;
  /** Trials that could be scored. */
  graded: number;
  /** Scored trials in which the skill was used. */
  invoked: number;
}

export interface TrainResults {
  description: string;
  cases: readonly TrainCase[];
}

/**
 * Everything the proposer is shown. It holds train results only, so a dev or holdout request
 * cannot reach a proposer prompt by accident.
 */
export interface ProposerInput {
  name: string;
  /** The body of SKILL.md, without its frontmatter. */
  body: string;
  current: TrainResults;
  /** Descriptions proposed before, oldest first, with their train results. */
  earlier: readonly TrainResults[];
}

export interface Proposal {
  description: string;
  rationale: string;
}

export interface Retry {
  previous: string | null;
  problems: readonly string[];
}

const proposalSchema = z.object({
  description: z.string(),
  rationale: z.string().max(4000).optional(),
});

const HISTORY_PROMPT_CHARS = 160;

function correct(testCase: TrainCase): number {
  return testCase.shouldInvoke ? testCase.invoked : testCase.graded - testCase.invoked;
}

type Group = "missed" | "wrong" | "right" | "unscored";

function groupOf(testCase: TrainCase): Group {
  if (testCase.graded === 0) return "unscored";
  if (correct(testCase) === testCase.graded) return "right";
  return testCase.shouldInvoke ? "missed" : "wrong";
}

function score(cases: readonly TrainCase[]): string {
  const graded = cases.reduce((sum, testCase) => sum + testCase.graded, 0);
  const right = cases.reduce((sum, testCase) => sum + correct(testCase), 0);
  return `Correct in ${right} of ${plural(graded, "scored trial")}.`;
}

function caseLine(testCase: TrainCase): string {
  if (testCase.graded === 0) return "No trial of this request could be scored:";
  const should = testCase.shouldInvoke ? "Should use the skill" : "Should not use the skill";
  return `${should}; used it in ${testCase.invoked} of ${plural(testCase.graded, "trial")}:`;
}

const HEADINGS: ReadonlyArray<[Group, string]> = [
  ["missed", "## Should have used the skill, but did not"],
  ["wrong", "## Used the skill, but should not have"],
  ["right", "## Handled correctly"],
  ["unscored", "## No usable result"],
];

/** The results of one description, grouped by what went wrong, each request in a fence. */
export function describeResults(cases: readonly TrainCase[]): string {
  const sections = [score(cases)];
  for (const [group, heading] of HEADINGS) {
    const members = cases.filter((testCase) => groupOf(testCase) === group);
    if (members.length === 0) continue;
    const entries = members.map((testCase) => `${caseLine(testCase)}\n\n${fence(testCase.prompt)}`);
    sections.push([heading, ...entries].join("\n\n"));
  }
  return sections.join("\n\n");
}

function describeEarlier(earlier: readonly TrainResults[]): string {
  if (earlier.length === 0) return "none";
  return earlier
    .map((attempt, index) => {
      const failures = attempt.cases
        .filter((testCase) => {
          const group = groupOf(testCase);
          return group === "missed" || group === "wrong";
        })
        .map(
          (testCase) =>
            `- ${groupOf(testCase) === "missed" ? "missed" : "wrongly used"} (${testCase.invoked} of ${testCase.graded} used it): ${oneLine(testCase.prompt, HISTORY_PROMPT_CHARS)}`,
        );
      const outcome =
        failures.length === 0
          ? "It got every scored request right."
          : `The requests it got wrong:\n\n${fence(failures.join("\n"))}`;
      return `## Attempt ${index + 1}\n\n${fence(attempt.description)}\n\n${score(attempt.cases)} ${outcome}`;
    })
    .join("\n\n");
}

function describeRetry(retry: Retry | null): string {
  if (retry === null) return "none";
  const shown =
    retry.previous === null
      ? "Your previous proposal could not be read."
      : `Your previous proposal was:\n\n${fence(retry.previous)}`;
  const problems = retry.problems.map((problem) => `- ${problem}`).join("\n");
  return `${shown}\n\nIt was rejected because:\n\n${problems}\n\nWrite a new proposal that fixes this.`;
}

export async function proposerPrompt(input: ProposerInput, retry: Retry | null): Promise<string> {
  return renderPrompt("propose-description", {
    name: input.name,
    body: fence(input.body, "markdown"),
    current: fence(input.current.description),
    results: describeResults(input.current.cases),
    history: describeEarlier(input.earlier),
    problems: describeRetry(retry),
  });
}

/** Whitespace, line breaks included, collapsed to single spaces. */
export function normalizeDescription(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export interface ProposalContext {
  /** The source SKILL.md, which the description must fit into. */
  skillMd: string;
  /** Descriptions already evaluated, which a proposal must not repeat. */
  known: readonly string[];
}

/** Checks a proposal; every problem blocks it, because a repair costs only one more session. */
export function checkProposal(
  text: string | null,
  context: ProposalContext,
): { value: Proposal | null; problems: string[]; blocking: boolean } {
  const rejected = (problem: string, value: Proposal | null = null) => ({
    value,
    problems: [problem],
    blocking: true,
  });
  if (text === null) return rejected(`The session did not write ${PROPOSAL_FILE}.`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return rejected(`${PROPOSAL_FILE} is not valid JSON: ${errorMessage(error)}`);
  }
  const parsed = proposalSchema.safeParse(raw);
  if (!parsed.success) {
    return rejected(
      `${PROPOSAL_FILE} must hold one JSON object with a "description" string and an optional "rationale" string.`,
    );
  }
  const value: Proposal = {
    description: normalizeDescription(parsed.data.description),
    rationale: parsed.data.rationale?.trim() ?? "",
  };
  const problems: string[] = [];
  if (value.description.length === 0) problems.push("The description is empty.");
  if (value.description.length > MAX_DESCRIPTION_LENGTH) {
    problems.push(
      `The description is ${value.description.length} characters; the limit is ${MAX_DESCRIPTION_LENGTH}.`,
    );
  }
  if (/\p{Cc}/u.test(value.description)) {
    problems.push("The description contains control characters.");
  }
  if (context.known.some((known) => normalizeDescription(known) === value.description)) {
    problems.push(
      "That description has already been tried: it is the current one or an earlier attempt.",
    );
  }
  if (problems.length === 0) {
    try {
      replaceDescription(context.skillMd, value.description);
    } catch (error) {
      problems.push(errorMessage(error));
    }
  }
  return { value, problems, blocking: problems.length > 0 };
}

/**
 * Asks for one new description: a proposer session, and one repair session if the proposal is
 * unusable. The proposal file is copied into the attempt folder so the record keeps it.
 */
export async function proposeDescription(
  run: AuthoringRun,
  input: ProposerInput,
  context: ProposalContext,
): Promise<LoopResult<Proposal | null>> {
  return runLoop<string | null, Proposal | null>(run, {
    maxRepairs: 1,
    first: async () => ({ label: "propose", prompt: await proposerPrompt(input, null) }),
    repair: async (previous) => ({
      label: "repair-proposal",
      prompt: await proposerPrompt(input, {
        previous: previous.value?.description ?? null,
        problems: previous.problems,
      }),
    }),
    collect: async (session, attemptDir) => {
      const text = await readOutputText(session.outputs, PROPOSAL_FILE);
      if (text !== null) await writeFile(path.join(attemptDir, PROPOSAL_FILE), text);
      return text;
    },
    check: async (_attemptDir, text) => checkProposal(text, context),
  });
}
