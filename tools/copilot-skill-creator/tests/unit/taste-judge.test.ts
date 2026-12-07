import { describe, expect, it } from "vitest";
import { chooseTasteJudge, parseTasteJudge } from "../../src/evals/taste-judge.ts";
import { archivedManifestSchema, manifestSchema, type TasteJudge } from "../../src/schemas/run.ts";
import type { ExecutionCase } from "../../src/schemas/suite.ts";
import { executionCase, HASH_A, HASH_B, makeManifest } from "../support/records.ts";

const fileCase = executionCase("file-check");
const tasteCase: ExecutionCase = {
  ...executionCase("taste-check"),
  expectedArtifacts: [],
  assertions: [{ id: "sounds-like-me", type: "taste" }],
};

describe("choosing a taste judge", () => {
  it("requires an explicit judge when a selected case has a taste check", () => {
    expect(() => chooseTasteJudge(undefined, [fileCase, tasteCase])).toThrow(
      expect.objectContaining({
        code: "USAGE",
        message: "--taste-judge is required for taste checks. Choose ai or human.",
      }),
    );
  });

  it("refuses a judge when none of the selected cases has a taste check", () => {
    expect(() => chooseTasteJudge("human", [fileCase])).toThrow(
      expect.objectContaining({
        code: "USAGE",
        message:
          "--taste-judge applies only to suites with taste checks. None of the selected cases has one.",
      }),
    );
    expect(chooseTasteJudge(undefined, [fileCase])).toBeUndefined();
  });

  it.each(["ai", "human"])("honors an explicit %s judge", (mode) => {
    expect(chooseTasteJudge(parseTasteJudge(mode), [tasteCase])).toBe(mode);
  });

  it("names both modes when rejecting another value", () => {
    expect(() => parseTasteJudge("auto")).toThrow(
      expect.objectContaining({
        code: "USAGE",
        message: '--taste-judge must be ai or human, not "auto".',
      }),
    );
  });
});

describe("the manifest's taste judge", () => {
  const older = makeManifest();
  const human = { mode: "human" } satisfies TasteJudge;
  const ai = {
    mode: "ai",
    model: "grader-model",
    promptSha256: HASH_A,
    examples: { snapshotFile: "examples.snapshot.json", sha256: HASH_B },
  } satisfies TasteJudge;

  it("still parses a manifest with no taste judge without adding a field", () => {
    expect(manifestSchema.parse(older)).toStrictEqual(older);
  });

  it.each([human, ai])("preserves a $mode judge in both manifest formats", (tasteJudge) => {
    const manifest = { ...older, tasteJudge };
    expect(manifestSchema.parse(manifest)).toStrictEqual(manifest);
    expect(archivedManifestSchema.parse(manifest)).toStrictEqual({ ...manifest, reportFormat: 2 });
  });

  it.each([
    ["a model in human mode", { ...human, model: ai.model }],
    ["an extra AI field", { ...ai, extra: true }],
    ["an extra snapshot field", { ...ai, examples: { ...ai.examples, extra: true } }],
    [
      "a different snapshot filename",
      { ...ai, examples: { ...ai.examples, snapshotFile: "examples.json" } },
    ],
    ["a malformed prompt digest", { ...ai, promptSha256: "bad-hash" }],
    ["a malformed snapshot digest", { ...ai, examples: { ...ai.examples, sha256: "bad-hash" } }],
  ])("refuses %s", (_name, tasteJudge) => {
    expect(manifestSchema.safeParse({ ...older, tasteJudge }).success).toBe(false);
  });
});
