import { z } from "zod";
import { MAX_NAME_LENGTH, SKILL_NAME_PATTERN, SKILL_NAME_RULE } from "../skills/validator.ts";

/** Bumped when a field changes meaning; a reader refuses versions it does not know. */
export const FEEDBACK_SCHEMA_VERSION = 1;

/** The review page downloads this file; kept in a benchmark folder, the page shows it again. */
export const FEEDBACK_FILE = "feedback.json";

export const MAX_FEEDBACK_BYTES = 1024 * 1024;
export const MAX_FEEDBACK_COMMENT_CHARS = 10_000;
const MAX_REVIEWED_CASES = 1000;

/**
 * "unreviewed" is what a case has until the reviewer chooses: it is never read as approval, so a
 * page left untouched says nothing about the skill.
 */
export const FEEDBACK_DECISIONS = ["unreviewed", "good", "needs-work"] as const;
export const feedbackDecisionSchema = z.enum(FEEDBACK_DECISIONS);
export type FeedbackDecision = z.infer<typeof feedbackDecisionSchema>;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, { message: "must be a SHA-256 hex digest" });
const comment = z.string().max(MAX_FEEDBACK_COMMENT_CHARS);

export const feedbackSchema = z
  .strictObject({
    schemaVersion: z.literal(FEEDBACK_SCHEMA_VERSION),
    benchmarkId: z.string().min(1).max(200),
    skill: z.strictObject({
      name: z.string().max(MAX_NAME_LENGTH).regex(SKILL_NAME_PATTERN, { message: SKILL_NAME_RULE }),
      /** The snapshot the benchmark ran, so feedback on one version is not taken for another's. */
      snapshotSha256: sha256,
    }),
    exportedAt: z.iso.datetime({ offset: true }),
    /** "complete" only when every case has a decision. */
    status: z.enum(["complete", "in-progress"]),
    overall: z.strictObject({ decision: feedbackDecisionSchema, comment }),
    reviews: z
      .array(
        z.strictObject({
          caseId: z.string().min(1).max(200),
          decision: feedbackDecisionSchema,
          comment,
        }),
      )
      .max(MAX_REVIEWED_CASES),
  })
  .superRefine((feedback, ctx) => {
    const seen = new Set<string>();
    for (const [index, review] of feedback.reviews.entries()) {
      if (seen.has(review.caseId)) {
        ctx.addIssue({
          code: "custom",
          path: ["reviews", index, "caseId"],
          message: `case ${review.caseId} is reviewed twice`,
        });
      }
      seen.add(review.caseId);
    }
    const complete = feedback.reviews.every((review) => review.decision !== "unreviewed");
    if ((feedback.status === "complete") !== complete) {
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: complete
          ? 'every case has a decision, so the status is "complete"'
          : 'a case is not reviewed, so the status is "in-progress"',
      });
    }
  });
export type Feedback = z.infer<typeof feedbackSchema>;

/** The feedback in `value`, or the first reason it is not a feedback file. */
export function checkFeedback(
  value: unknown,
): { feedback: Feedback; problem: null } | { feedback: null; problem: string } {
  const result = feedbackSchema.safeParse(value);
  if (result.success) return { feedback: result.data, problem: null };
  const issue = result.error.issues[0];
  return {
    feedback: null,
    problem: `it does not match the feedback format (${issue ? `${issue.path.join(".") || "file"}: ${issue.message}` : "unknown problem"})`,
  };
}
