import { describe, expect, it } from "vitest";
import {
  checkVerdicts,
  reconcileVerdicts,
  type VerdictOutput,
  type VerdictRun,
  type VerdictRunOutput,
  type Verdicts,
} from "../../src/schemas/verdicts.ts";

const withSkill: VerdictRunOutput = {
  evalId: "refund",
  arm: "with_skill",
  trial: 1,
  answerSha256: "a".repeat(64),
};
const retry: VerdictRunOutput = { ...withSkill, trial: 2 };
const withoutSkill: VerdictRunOutput = { ...withSkill, arm: "without_skill", answerSha256: null };
const approved: VerdictOutput = {
  ...withSkill,
  verdict: "approved",
  note: "Exactly my tone.",
  saveAsExample: true,
};
const rejected: VerdictOutput = { ...withoutSkill, verdict: "rejected", saveAsExample: false };
const unreviewed: VerdictOutput = { ...retry, verdict: "pending" };
const record: Verdicts = {
  schemaVersion: 1,
  benchmarkId: "20260101-120000-0123abcd",
  skill: { name: "plain-english", snapshotSha256: "b".repeat(64) },
  savedAt: "2026-01-01T10:00:00.000Z",
  outputs: [approved, rejected, unreviewed],
};
const run: VerdictRun = {
  benchmarkId: record.benchmarkId,
  snapshotSha256: record.skill.snapshotSha256,
  outputs: [withSkill, withoutSkill, retry],
};

function withOutputs(outputs: unknown[]) {
  return { ...record, outputs };
}

describe("checkVerdicts", () => {
  it("accepts distinct arms and trials, including a trial with no final answer", () => {
    expect(checkVerdicts(record)).toEqual({ verdicts: record, problem: null });
  });

  it.each([
    ["file", { ...record, status: "complete" }, /status/],
    ["output", withOutputs([{ ...approved, comment: "extra" }]), /outputs\.0.*comment/],
  ])("rejects unknown fields on the %s", (_where, value, problem) => {
    expect(checkVerdicts(value)).toEqual({
      verdicts: null,
      problem: expect.stringMatching(problem),
    });
  });

  it("rejects ids that cannot name a benchmark folder", () => {
    for (const benchmarkId of ["../../etc", "old..new", "nul", "a".repeat(129)]) {
      expect(checkVerdicts({ ...record, benchmarkId }).problem).toMatch(/benchmarkId.*folder name/);
    }
  });

  it("caps compact UTF-8 bytes even when the entry count and note lengths fit", () => {
    const note = "\u00e9".repeat(1000);
    const outputs = Array.from({ length: 2500 }, (_, index) => ({
      ...approved,
      trial: index + 1,
      note,
    }));
    expect(checkVerdicts(withOutputs(outputs)).problem).toMatch(/byte limit/);
  });

  it("rejects a second verdict for the same output even with a different answer digest", () => {
    const duplicate = { ...approved, answerSha256: "c".repeat(64), verdict: "rejected" };
    expect(checkVerdicts(withOutputs([approved, duplicate])).problem).toMatch(
      /outputs\.1.*refund.*with_skill.*trial 1.*more than one verdict/,
    );
  });

  it.each([true, false])("rejects saveAsExample=%s for a pending verdict", (saveAsExample) => {
    expect(checkVerdicts(withOutputs([{ ...unreviewed, saveAsExample }])).problem).toMatch(
      /outputs\.0\.saveAsExample.*approved or rejected/,
    );
  });

  it.each([
    ["an oversized note", { note: "x".repeat(1001) }, /outputs\.0\.note/],
    [
      "a malformed answer digest",
      { answerSha256: "g".repeat(64) },
      /outputs\.0\.answerSha256.*SHA-256/,
    ],
  ])("rejects %s", (_description, change, problem) => {
    expect(checkVerdicts(withOutputs([{ ...approved, ...change }])).problem).toMatch(problem);
  });

  it("rejects more than 5,000 output entries", () => {
    const outputs = Array.from({ length: 5001 }, (_, index) => ({
      ...unreviewed,
      trial: index + 1,
    }));
    expect(checkVerdicts(withOutputs(outputs)).problem).toMatch(/outputs.*5000/);
  });
});

describe("reconcileVerdicts", () => {
  it("keeps missing or changed answers pending and reports unknown entries", () => {
    const changed = { ...withSkill, answerSha256: null };
    const unknown = { ...approved, evalId: "different-task" };
    const reconciled = reconcileVerdicts(
      { ...record, outputs: [approved, unknown, rejected] },
      { ...run, outputs: [withoutSkill, retry, changed] },
    );

    expect(reconciled.usable).toBe(true);
    expect(reconciled.complete).toBe(false);
    expect(reconciled.outputs).toEqual([
      rejected,
      { ...retry, verdict: "pending" },
      { ...changed, verdict: "pending" },
    ]);
    expect(reconciled.problems).toHaveLength(2);
    expect(reconciled.problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/unknown output.*different-task/),
        expect.stringMatching(/answer digest does not match.*refund.*trial 1/),
      ]),
    );
  });

  it.each([
    ["benchmark", { benchmarkId: "other-benchmark" }, /different benchmark/],
    ["snapshot", { snapshotSha256: "c".repeat(64) }, /different skill snapshot/],
  ])("does not use a record bound to a different %s", (_identity, change, problem) => {
    expect(reconcileVerdicts(record, { ...run, ...change })).toEqual({
      usable: false,
      complete: false,
      outputs: run.outputs.map((output) => ({ ...output, verdict: "pending" })),
      problems: [expect.stringMatching(problem)],
    });
  });

  it("is complete only once every eligible output is approved or rejected", () => {
    expect(reconcileVerdicts(record, run).complete).toBe(false);
    const decided = { ...retry, verdict: "approved" } as const;
    const reviewed = { ...record, outputs: [approved, rejected, decided] };
    expect(reconcileVerdicts(reviewed, run)).toEqual({
      usable: true,
      complete: true,
      outputs: [approved, rejected, decided],
      problems: [],
    });
  });
});
