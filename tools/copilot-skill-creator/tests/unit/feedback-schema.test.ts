import { describe, expect, it } from "vitest";
import {
  type Feedback,
  feedbackSchema,
  MAX_FEEDBACK_COMMENT_CHARS,
} from "../../src/schemas/feedback.ts";

const VALID: Feedback = {
  schemaVersion: 1,
  benchmarkId: "20261115-120000-eval-demo-skill-ab12",
  skill: { name: "demo-skill", snapshotSha256: "a".repeat(64) },
  exportedAt: "2026-11-16T09:30:00.000Z",
  status: "in-progress",
  overall: { decision: "unreviewed", comment: "" },
  reviews: [
    { caseId: "t-pos", decision: "good", comment: "" },
    { caseId: "t-neg", decision: "unreviewed", comment: "" },
  ],
};

function problemsOf(value: unknown): string[] {
  const result = feedbackSchema.safeParse(value);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

describe("feedback.json", () => {
  it("accepts a review in progress", () => {
    expect(problemsOf(VALID)).toEqual([]);
  });

  it("refuses a case reviewed twice", () => {
    const twice = { ...VALID, reviews: [...VALID.reviews, { ...VALID.reviews[0] }] };
    expect(problemsOf(twice)).toEqual(["reviews.2.caseId: case t-pos is reviewed twice"]);
  });

  it("refuses a status that disagrees with the decisions, either way", () => {
    expect(problemsOf({ ...VALID, status: "complete" })).toEqual([
      'status: a case is not reviewed, so the status is "in-progress"',
    ]);
    const decided = VALID.reviews.map((review) => ({ ...review, decision: "needs-work" }));
    expect(problemsOf({ ...VALID, reviews: decided })).toEqual([
      'status: every case has a decision, so the status is "complete"',
    ]);
  });

  it("refuses an unknown decision, a hash that is not SHA-256, and an over-long comment", () => {
    expect(problemsOf({ ...VALID, overall: { decision: "approved", comment: "" } })).toHaveLength(
      1,
    );
    expect(
      problemsOf({ ...VALID, skill: { ...VALID.skill, snapshotSha256: "A".repeat(64) } }),
    ).toEqual(["skill.snapshotSha256: must be a SHA-256 hex digest"]);
    const long = { decision: "good", comment: "x".repeat(MAX_FEEDBACK_COMMENT_CHARS + 1) };
    expect(problemsOf({ ...VALID, overall: long })).toHaveLength(1);
  });

  it("refuses another version of the format", () => {
    expect(problemsOf({ ...VALID, schemaVersion: 2 })).toHaveLength(1);
  });
});
