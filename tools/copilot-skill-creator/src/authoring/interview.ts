import { z } from "zod";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import { oneLine } from "../utils/text.ts";
import type { Answer } from "./context.ts";
import { renderPrompt } from "./prompts.ts";
import { type AuthoringRun, readOutputText } from "./session.ts";

export const MAX_QUESTIONS = 4;
export const QUESTIONS_FILE = "questions.json";
/** More than this is a sign the file is not what was asked for; fewer than the maximum are kept. */
const MAX_LISTED = 20;
const MAX_ANSWER_CHARS = 2_000;

const questionsSchema = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().min(1).max(64).optional(),
        question: z.string().min(1).max(500),
        default: z.string().min(1).max(500),
      }),
    )
    .max(MAX_LISTED),
});

export interface Question {
  id: string;
  question: string;
  /** What the model will assume if the question is skipped. */
  default: string;
}

export interface InterviewPlan {
  questions: Question[];
  /** Why there are fewer questions than the model meant to ask, or none. */
  warnings: string[];
}

export function parseQuestions(text: string, max: number): InterviewPlan {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return {
      questions: [],
      warnings: [`${QUESTIONS_FILE} is not valid JSON (${oneLine(errorMessage(error), 200)}).`],
    };
  }
  const parsed = questionsSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
    return {
      questions: [],
      warnings: [`${QUESTIONS_FILE} does not have the expected shape${where}: ${issue?.message}.`],
    };
  }
  const all = parsed.data.questions.map((item, index) => ({
    id: item.id ?? `question-${index + 1}`,
    question: item.question,
    default: item.default,
  }));
  const warnings =
    all.length > max
      ? [`The model listed ${all.length} questions; only the first ${max} are asked.`]
      : [];
  return { questions: all.slice(0, max), warnings };
}

/**
 * One model session that decides what, if anything, is worth asking before the skill is written.
 * It is advice: a session that fails, or a file that is missing or malformed, means no questions,
 * and the skill is written from the request alone. Only a cancellation stops the command.
 */
export async function planInterview(
  run: AuthoringRun,
  input: { request: string; context: string; maxQuestions?: number },
): Promise<InterviewPlan> {
  const maxQuestions = input.maxQuestions ?? MAX_QUESTIONS;
  const prompt = await renderPrompt("interview", {
    request: input.request,
    context: input.context,
    maxQuestions: String(maxQuestions),
  });
  let found: { text: string | null; elsewhere: string[] };
  try {
    found = await run.session({ label: "interview", prompt }, async (session) => ({
      text: await readOutputText(session.outputs, QUESTIONS_FILE),
      elsewhere: session.writtenElsewhere,
    }));
  } catch (error) {
    if (error instanceof SkillforgeError && error.code === "CANCELLED") throw error;
    return {
      questions: [],
      warnings: [
        `The interview session failed, so nothing was asked: ${oneLine(errorMessage(error), 300)}`,
      ],
    };
  }
  if (found.text === null) {
    const misplaced =
      found.elsewhere.length > 0
        ? ` It wrote ${found.elsewhere
            .slice(0, 5)
            .map((file) => `\`${oneLine(file, 120)}\``)
            .join(", ")} outside its working directory instead, where nothing is kept.`
        : "";
    return {
      questions: [],
      warnings: [
        `The interview session did not write ${QUESTIONS_FILE}, so nothing was asked.${misplaced}`,
      ],
    };
  }
  const plan = parseQuestions(found.text, maxQuestions);
  if (plan.questions.length === 0 && plan.warnings.length > 0) {
    plan.warnings[0] = `${plan.warnings[0]} Nothing was asked.`;
  }
  return plan;
}

export interface AskIo {
  /** Shows text to the person; progress and questions go to stderr, never to stdout. */
  show(text: string): void;
  /** The next line they typed or piped in, or null when the input has ended. */
  ask(prompt: string): Promise<string | null>;
}

/**
 * Asks each question in turn. An empty line takes the model's default, and so does the end of the
 * input for this question and every one after it, so a closed stdin never blocks the command.
 * The model wrote the questions, so they are shown as plain single lines.
 */
export async function askQuestions(
  questions: readonly Question[],
  io: AskIo,
): Promise<{ answers: Answer[]; warnings: string[] }> {
  const answers: Answer[] = [];
  const warnings: string[] = [];
  let ended = false;
  for (const [index, item] of questions.entries()) {
    io.show(
      `\nQuestion ${index + 1} of ${questions.length}: ${oneLine(item.question, 500)}\n` +
        `  Press Enter to assume: ${oneLine(item.default, 500)}\n`,
    );
    const line = ended ? null : await io.ask("> ");
    if (line === null) ended = true;
    const typed = line?.trim() ?? "";
    if (typed === "") {
      answers.push({ question: item.question, answer: item.default, assumed: true });
      continue;
    }
    if (typed.length > MAX_ANSWER_CHARS) {
      warnings.push(
        `The answer to question ${index + 1} was cut to ${MAX_ANSWER_CHARS} characters.`,
      );
    }
    answers.push({
      question: item.question,
      answer: typed.slice(0, MAX_ANSWER_CHARS),
      assumed: false,
    });
  }
  if (ended && questions.length > 0) {
    warnings.push("The input ended before every question was answered; the rest were assumed.");
  }
  return { answers, warnings };
}
