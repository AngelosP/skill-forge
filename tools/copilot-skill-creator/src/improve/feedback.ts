import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fence } from "../evals/transcript.ts";
import {
  checkFeedback,
  FEEDBACK_FILE,
  type Feedback,
  type FeedbackDecision,
  MAX_FEEDBACK_BYTES,
} from "../schemas/feedback.ts";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";
import { clip, oneLine, plural } from "../utils/text.ts";

/** The longest task a review shows, as for a failing case. */
const MAX_TASK_CHARS = 4000;
/** The review as the prompt shows it. A longer one is refused, not cut: the cut could fall on what matters most. */
export const MAX_REVIEW_CHARS = 100_000;
const MAX_LISTED = 10;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

/** What improve.json records of the review that every improvement session was shown. */
export interface ReviewRecord {
  /** The file's own name, never its folder. */
  file: string;
  sha256: string;
  benchmarkId: string;
  exportedAt: string;
  status: Feedback["status"];
  /** Whether the reviewed benchmark ran the very version of the skill that is improved. */
  sameVersion: boolean;
  overall: FeedbackDecision;
  /** Every execution case of the suite, by its decision; a case the review does not mention is unreviewed. */
  cases: { needsWork: string[]; good: string[]; unreviewed: string[] };
  /** Cases the review decides or comments on that are not execution cases of the suite. */
  leftOut: string[];
}

export interface ImproveReview {
  record: ReviewRecord;
  /** The review as the prompt of every improvement session shows it. */
  text: string;
  warnings: string[];
}

export interface FeedbackSource {
  /** The file's own name, as messages and the record show it. */
  label: string;
  sha256: string;
  feedback: Feedback;
}

/** Reads a feedback.json saved from a review page. Anything that makes it unusable stops the command. */
export async function readFeedbackFile(file: string, cwd: string): Promise<FeedbackSource> {
  const shown = oneLine(file, 200);
  const resolved = path.resolve(cwd, file);
  const notReview = (why: string) =>
    usage(`--feedback ${shown} is not a ${FEEDBACK_FILE} saved from review.html: ${why}.`);
  const info = await stat(resolved).catch(() => null);
  if (info === null || !info.isFile()) {
    throw usage(
      `--feedback ${shown} is not a file that can be read. Give the ${FEEDBACK_FILE} saved from a benchmark's review.html.`,
    );
  }
  if (info.size > MAX_FEEDBACK_BYTES) throw notReview("it is larger than 1 MiB");
  const bytes = await readFile(resolved);
  if (bytes.length > MAX_FEEDBACK_BYTES) throw notReview("it is larger than 1 MiB");
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw notReview(`it is not valid JSON (${oneLine(errorMessage(error), 200)})`);
  }
  const checked = checkFeedback(parsed);
  if (checked.feedback === null) throw notReview(oneLine(checked.problem, 400));
  return {
    label: oneLine(path.basename(resolved), 80),
    sha256: sha256Hex(bytes),
    feedback: checked.feedback,
  };
}

const DECISION_TEXT: Record<FeedbackDecision, string> = {
  "needs-work": "needs work",
  good: "good",
  unreviewed: "no decision, only a comment",
};

function listed(ids: readonly string[]): string {
  const shown = ids.slice(0, MAX_LISTED).map((id) => oneLine(id, 80));
  const more = ids.length - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

/**
 * The review as the improvement sessions see it, and as improve.json records it. Only the
 * execution cases of the suite count: the sessions revise what the skill does, never when it is
 * used. A case without a decision is never read as approval.
 */
export function reviewForImprove(
  source: FeedbackSource,
  skill: { name: string; treeSha256: string },
  cases: readonly { id: string; prompt: string }[],
): ImproveReview {
  const { feedback, label } = source;
  if (feedback.skill.name !== skill.name) {
    throw usage(
      `--feedback ${label} is a review of the skill "${feedback.skill.name}", not "${skill.name}".`,
    );
  }
  const byId = new Map(feedback.reviews.map((review) => [review.caseId, review]));
  const known = new Set(cases.map((testCase) => testCase.id));
  const said = (entry: { decision: FeedbackDecision; comment: string }) =>
    entry.decision !== "unreviewed" || entry.comment.trim() !== "";

  const groups: ReviewRecord["cases"] = { needsWork: [], good: [], unreviewed: [] };
  for (const testCase of cases) {
    const decision = byId.get(testCase.id)?.decision ?? "unreviewed";
    if (decision === "needs-work") groups.needsWork.push(testCase.id);
    else if (decision === "good") groups.good.push(testCase.id);
    else groups.unreviewed.push(testCase.id);
  }
  const leftOut = feedback.reviews
    .filter((review) => !known.has(review.caseId) && said(review))
    .map((review) => review.caseId);
  const reviewed = cases.filter((testCase) => {
    const review = byId.get(testCase.id);
    return review !== undefined && said(review);
  });
  if (!said(feedback.overall) && reviewed.length === 0) {
    throw usage(
      `--feedback ${label} holds no decision and no comment on the execution cases of this suite, so it has nothing to tell the improvement sessions.`,
    );
  }

  const sameVersion = feedback.skill.snapshotSha256 === skill.treeSha256;
  const warnings: string[] = [];
  if (!sameVersion) {
    warnings.push(
      `--feedback ${label} is a review of benchmark ${oneLine(feedback.benchmarkId, 200)}, which ran a different version of the skill; what it says may concern text that has changed since.`,
    );
  }
  if (leftOut.length > 0) {
    warnings.push(
      `--feedback ${label} reviews ${plural(leftOut.length, "case")} that ${leftOut.length === 1 ? "is not an execution case" : "are not execution cases"} of this suite, so ${leftOut.length === 1 ? "it is" : "they are"} left out: ${listed(leftOut)}.`,
    );
  }

  const parts = [
    `A person read what the agent produced with ${sameVersion ? "this very version of the skill" : "an earlier or different version of the skill, so some of what they say may concern text that has changed since"}, and judged it.`,
  ];
  const overall = feedback.overall;
  const verdict =
    overall.decision === "unreviewed" ? "no verdict" : DECISION_TEXT[overall.decision];
  parts.push(
    overall.comment.trim() === ""
      ? `Overall: ${verdict}.`
      : `Overall: ${verdict}. Their comment:\n\n${fence(overall.comment)}`,
  );
  const order: FeedbackDecision[] = ["needs-work", "good", "unreviewed"];
  for (const decision of order) {
    for (const testCase of reviewed) {
      const review = byId.get(testCase.id);
      if (review === undefined || review.decision !== decision) continue;
      parts.push(
        `## Reviewed task \`${testCase.id}\`: ${DECISION_TEXT[decision]}`,
        `The task:\n\n${fence(clip(testCase.prompt, MAX_TASK_CHARS))}`,
        review.comment.trim() === "" ? "No comment." : `Their comment:\n\n${fence(review.comment)}`,
      );
    }
  }
  const silent = groups.unreviewed.filter((id) => !reviewed.some((testCase) => testCase.id === id));
  if (silent.length > 0) {
    parts.push(
      `Not reviewed, which says nothing either way: ${silent.map((id) => `\`${id}\``).join(", ")}.`,
    );
  }
  const text = parts.join("\n\n");
  if (text.length > MAX_REVIEW_CHARS) {
    throw usage(
      `--feedback ${label} comes to ${text.length} characters in the prompt; the limit is ${MAX_REVIEW_CHARS}. Shorten its comments.`,
    );
  }

  return {
    record: {
      file: label,
      sha256: source.sha256,
      benchmarkId: feedback.benchmarkId,
      exportedAt: feedback.exportedAt,
      status: feedback.status,
      sameVersion,
      overall: overall.decision,
      cases: groups,
      leftOut,
    },
    text,
    warnings,
  };
}

/**
 * Why a review that asks for work led to no revision, or null. The loop revises a skill only from
 * failing checks and keeps a revision only when it passes more of them, so a review alone cannot
 * move it.
 */
export function untriedReviewNote(
  review: ReviewRecord | null,
  stop: string,
  iterations: number,
): string | null {
  if (review === null || iterations > 0) return null;
  if (stop !== "perfect" && stop !== "nothing-to-fix") return null;
  const cases = review.cases.needsWork;
  if (review.overall !== "needs-work" && cases.length === 0) return null;
  const where = cases.length > 0 ? ` on ${plural(cases.length, "case")} (${listed(cases)})` : "";
  return `The review asks for work${where}, but no revision was tried: improve revises a skill only from checks that fail in a way a change could fix, and keeps a revision only when it passes more of them. Add checks to the suite for what the review asks for, then run improve again.`;
}
