import { describe, expect, it } from "vitest";
import {
  type Certainty,
  type CertaintyCurrent,
  certaintyStatus,
  checkCertainty,
  wilson95,
} from "../../src/schemas/certainty.ts";

const anchorA = { id: "refund-liked", sha256: "a".repeat(64) };
const anchorB = { id: "refund-stiff", sha256: "b".repeat(64) };
const heldA = { id: "late-train", sha256: "c".repeat(64), verdict: "liked" } as const;
const heldB = { id: "booking", sha256: "d".repeat(64), verdict: "not-me" } as const;
const differentDigest = "e".repeat(64);

type ModelResult = Certainty["results"][number];
const judgedA: ModelResult["examples"][number] = {
  id: heldA.id,
  labels: ["liked", null],
  agrees: true,
};
const judgedB: ModelResult["examples"][number] = {
  id: heldB.id,
  labels: ["liked", "liked"],
  agrees: false,
};
const modelResult: ModelResult = {
  model: "some-model",
  examples: [judgedA, judgedB],
  agreed: 1,
  total: 2,
  rate: 0.5,
  lowerBound: 0.094531,
  upperBound: 0.905469,
  meetsBar: true,
};
const record: Certainty = {
  schemaVersion: 1,
  skill: { name: "plain-english" },
  createdAt: "2026-01-01T10:00:00.000Z",
  judge: { promptSha256: "0".repeat(64) },
  styleNoteSha256: "1".repeat(64),
  anchors: [anchorA, anchorB],
  heldAside: [heldA, heldB],
  repeats: 2,
  bar: { minHeldAside: 2, minLowerBound: 0.09 },
  results: [modelResult],
};
const current: CertaintyCurrent = {
  requiredBar: record.bar,
  model: modelResult.model,
  promptSha256: record.judge.promptSha256,
  styleNoteSha256: record.styleNoteSha256,
  anchors: record.anchors,
  examples: new Map<string, Omit<Certainty["heldAside"][number], "id">>([
    [anchorA.id, { sha256: anchorA.sha256, verdict: "liked" }],
    [anchorB.id, { sha256: anchorB.sha256, verdict: "not-me" }],
    [heldA.id, heldA],
    [heldB.id, heldB],
  ]),
};

function withResult(change: Partial<ModelResult>): Certainty {
  return { ...record, results: [{ ...modelResult, ...change }] };
}

describe("wilson95", () => {
  it.each([
    [12, 0.76],
    [20, 0.84],
    [30, 0.89],
  ])("estimates the 95%% lower bound for %i perfect agreements", (n, lowerBound) => {
    const interval = wilson95(n, n);
    expect(interval.lowerBound).toBeCloseTo(lowerBound, 2);
    expect(interval.upperBound).toBeCloseTo(1, 6);
  });

  it("reports no evidence when no examples were scored", () => {
    expect(wilson95(0, 0)).toEqual({ rate: 0, lowerBound: 0, upperBound: 1 });
  });
});

describe("checkCertainty", () => {
  it("accepts rounded Wilson bounds and null labels", () => {
    expect(checkCertainty(record)).toEqual({ certainty: record, problem: null });
  });

  it.each([
    [{ ...record, status: "current" }, /status/],
    [{ ...record, heldAside: [{ ...heldA, note: "extra" }, heldB] }, /heldAside\.0.*note/],
  ])("rejects unknown fields (%#)", (value, problem) => {
    expect(checkCertainty(value)).toEqual({
      certainty: null,
      problem: expect.stringMatching(problem),
    });
  });

  it.each([
    ["no anchors", { anchors: [] }, /anchors/],
    [
      "a path traversal anchor id",
      { anchors: [{ ...anchorA, id: "../x" }, anchorB] },
      /anchors\.0\.id:/,
    ],
    [
      "a path traversal held-aside id",
      { heldAside: [{ ...heldA, id: "../x" }, heldB], results: [] },
      /heldAside\.0\.id:/,
    ],
    [
      "a duplicate anchor",
      { anchors: [anchorA, anchorA] },
      /anchors\.1\.id.*refund-liked.*more than once/,
    ],
    [
      "a duplicate held-aside id",
      { heldAside: [heldA, heldA] },
      /heldAside\.1\.id.*late-train.*more than once/,
    ],
    [
      "an anchor held aside",
      { anchors: [{ id: heldA.id, sha256: heldA.sha256 }] },
      /heldAside\.0\.id.*cannot be both an anchor and held aside/,
    ],
    [
      "two results for one model",
      { results: [modelResult, modelResult] },
      /results\.1\.model.*more than one result/,
    ],
    ["zero repeats", { repeats: 0 }, /repeats/],
    ["more than ten repeats", { repeats: 11 }, /repeats/],
  ])("rejects %s", (_description, change, problem) => {
    expect(checkCertainty({ ...record, ...change }).problem).toMatch(problem);
  });

  it("rejects too many distinct model results", () => {
    const results = Array.from({ length: 51 }, (_, index) => ({
      ...modelResult,
      model: `model-${index}`,
    }));
    expect(checkCertainty({ ...record, results }).problem).toMatch(/results.*50/);
  });

  it("caps compact UTF-8 bytes even when the model and example counts fit", () => {
    const heldAside = Array.from({ length: 300 }, (_, index) => ({
      ...heldB,
      id: `held-${index}`,
    }));
    const labels = Array.from({ length: 10 }, () => "not-me" as const);
    const examples = heldAside.map(({ id }) => ({ id, labels, agrees: true }));
    const total = heldAside.length;
    const agreement = wilson95(total, total);
    const results = Array.from({ length: 30 }, (_, index) => ({
      ...agreement,
      model: `model-${index}`,
      examples,
      agreed: total,
      total,
      meetsBar: true,
    }));
    expect(
      checkCertainty({ ...record, heldAside, repeats: labels.length, results }).problem,
    ).toMatch(/byte limit/);
  });

  it("rejects a label outside liked, not-me, and null", () => {
    const examples = [{ ...judgedA, labels: ["approved", null] }, judgedB];
    const invalid = { ...record, results: [{ ...modelResult, examples }] };
    expect(checkCertainty(invalid).problem).toMatch(/results\.0\.examples\.0\.labels\.0/);
  });

  it.each(["anchors", "heldAside"])("limits %s to 300 examples", (field) => {
    const examples = Array.from({ length: 301 }, (_, index) => ({
      ...heldA,
      id: `example-${index}`,
    }));
    const digests =
      field === "anchors" ? examples.map(({ id, sha256 }) => ({ id, sha256 })) : examples;
    expect(checkCertainty({ ...record, results: [], [field]: digests }).problem).toMatch(
      new RegExp(`${field}.*300`),
    );
  });

  it.each([
    ["omits a held-aside id", { examples: [judgedA] }, /booking.*missing/],
    [
      "repeats a held-aside id",
      { examples: [judgedA, judgedB, judgedA] },
      /late-train.*more than once/,
    ],
    [
      "judges a non-held-aside id",
      { examples: [judgedA, { ...judgedB, id: anchorA.id }] },
      /refund-liked.*not a held-aside example/,
    ],
    [
      "does not give one label per repeat",
      { examples: [{ ...judgedA, labels: [null] }, judgedB] },
      /labels.*expected 2 labels/,
    ],
    ["miscounts agrees", { agreed: 2 }, /agreed.*number of examples marked as agreeing/],
    [
      "counts repeats as independent examples",
      { total: 4 },
      /total.*number of held-aside examples/,
    ],
    ["misstates the agreement rate", { rate: 0.500002 }, /rate.*Wilson/],
    ["misstates the lower bound", { lowerBound: 0.094535 }, /lowerBound.*Wilson/],
    ["misstates the upper bound", { upperBound: 0.905473 }, /upperBound.*Wilson/],
    ["misstates whether the bar was met", { meetsBar: false }, /meetsBar.*must be true/],
    ["uses an oversized model name", { model: "m".repeat(201) }, /model/],
  ] satisfies [string, Partial<ModelResult>, RegExp][])(
    "rejects a result that %s",
    (_description, change, problem) => {
      expect(checkCertainty(withResult(change)).problem).toMatch(problem);
    },
  );

  it.each([
    [{ minHeldAside: 3 }, /held-aside examples were checked/],
    [{ minLowerBound: 0.1 }, /lower end of the 95% agreement range/],
  ])("enforces both parts of the recorded bar (%#)", (change, reason) => {
    const bar = { ...record.bar, ...change };
    expect(checkCertainty({ ...record, bar }).problem).toMatch(/meetsBar.*must be false/);
    expect(certaintyStatus({ ...withResult({ meetsBar: false }), bar }, current)).toEqual({
      state: "below-bar",
      reasons: [expect.stringMatching(reason)],
    });
  });
});

describe("certaintyStatus", () => {
  it("reports when no check has been saved", () => {
    expect(certaintyStatus(null, current)).toEqual({
      state: "missing",
      reasons: [expect.stringMatching(/No certainty check has been saved/)],
    });
  });

  it("does not use another model's result", () => {
    expect(certaintyStatus(record, { ...current, model: "different-model" })).toEqual({
      state: "no-result-for-model",
      reasons: [expect.stringMatching(/different-model/)],
    });
  });

  it.each([{ minHeldAside: 1 }, { minLowerBound: 0 }])(
    "is stale when either part of the saved bar is weaker (%#)",
    (threshold) => {
      const weaker = checkCertainty({ ...record, bar: { ...record.bar, ...threshold } });
      expect(weaker.problem).toBeNull();
      expect(certaintyStatus(weaker.certainty, current)).toEqual({
        state: "stale",
        reasons: [expect.stringMatching(/weaker bar/)],
      });
    },
  );

  it("stays current when unrelated new examples are added", () => {
    const examples = new Map(current.examples).set("unused", {
      sha256: differentDigest,
      verdict: "liked",
    });
    expect(certaintyStatus(record, { ...current, examples })).toEqual({
      state: "current",
      reasons: [],
    });
  });

  const missingExample = new Map(current.examples);
  missingExample.delete(heldA.id);

  it.each([
    ["the judge prompt has changed", { promptSha256: differentDigest }, /judge prompt/],
    ["the style note has been removed", { styleNoteSha256: null }, /style note/],
    [
      "an anchor id has changed",
      { anchors: [{ ...anchorA, id: "other-anchor" }, anchorB] },
      /anchor examples/,
    ],
    ["the anchors are reordered", { anchors: [anchorB, anchorA] }, /anchor examples.*order/],
    [
      "an anchor's digest has changed",
      { anchors: [{ ...anchorA, sha256: differentDigest }, anchorB] },
      /anchor examples/,
    ],
    [
      "the anchors now include the held-aside examples",
      { anchors: [...record.anchors, ...record.heldAside] },
      /anchor examples/,
    ],
    ["a held-aside example disappeared", { examples: missingExample }, /late-train.*missing/],
    [
      "a held-aside example's digest changed",
      { examples: new Map(current.examples).set(heldA.id, { ...heldA, sha256: differentDigest }) },
      /late-train.*changed/,
    ],
    [
      "a held-aside example was relabelled",
      {
        examples: new Map(current.examples).set(heldA.id, {
          sha256: differentDigest,
          verdict: "not-me",
        }),
      },
      /late-train.*relabelled/,
    ],
  ])("is stale when %s", (_description, change, reason) => {
    expect(certaintyStatus(record, { ...current, ...change })).toEqual({
      state: "stale",
      reasons: [expect.stringMatching(reason)],
    });
  });
});
