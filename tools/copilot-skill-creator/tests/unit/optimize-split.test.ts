import { describe, expect, it } from "vitest";
import { type QuerySplit, splitTriggerCases } from "../../src/optimize/split.ts";
import type { TriggerCase } from "../../src/schemas/suite.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { triggerCase } from "../support/records.ts";

function cases(positives: number, negatives: number, nearMisses = 0): TriggerCase[] {
  const made: TriggerCase[] = [];
  for (let i = 0; i < positives; i += 1) made.push(triggerCase(`pos-${i}`, true));
  for (let i = 0; i < negatives; i += 1) {
    const testCase = triggerCase(`neg-${i}`, false);
    made.push(i < nearMisses ? { ...testCase, tags: ["Near-Miss"] } : testCase);
  }
  return made;
}

function partsOf(split: QuerySplit): string[][] {
  return [split.train, split.dev, split.holdout];
}

function expectInvariants(all: readonly TriggerCase[], split: QuerySplit): void {
  const total = all.length;
  const evaluation = Math.round(total / 4);
  expect(split.dev).toHaveLength(evaluation);
  expect(split.holdout).toHaveLength(evaluation);
  expect(split.train).toHaveLength(total - 2 * evaluation);
  const placed = partsOf(split).flat();
  expect(new Set(placed).size).toBe(total);
  expect([...placed].sort()).toEqual(all.map((c) => c.id).sort());
  const positive = new Set(all.filter((c) => c.shouldInvoke).map((c) => c.id));
  for (const part of partsOf(split)) {
    expect(part.some((id) => positive.has(id))).toBe(true);
    expect(part.some((id) => !positive.has(id))).toBe(true);
  }
}

describe("splitTriggerCases", () => {
  it("splits 50/25/25 into a partition with both kinds of case in every part", () => {
    const all = cases(10, 10);
    const split = splitTriggerCases(all, 42);
    expect(split.seed).toBe(42);
    expectInvariants(all, split);
    expect(split.train).toHaveLength(10);
    expect(split.dev).toHaveLength(5);
  });

  it("keeps those guarantees for every mix from the minimum upwards", () => {
    for (let positives = 3; positives <= 12; positives += 1) {
      for (let negatives = 3; negatives <= 12; negatives += 1) {
        for (const seed of [0, 1, 99]) {
          const all = cases(positives, negatives, Math.floor(negatives / 2));
          expectInvariants(all, splitTriggerCases(all, seed));
        }
      }
    }
  });

  it("gives the smallest suite one positive and one negative per part", () => {
    const split = splitTriggerCases(cases(3, 3), 5);
    for (const part of partsOf(split)) expect(part).toHaveLength(2);
  });

  it("refuses copies of a training prompt under other ids before making a holdout", () => {
    const all = cases(3, 3);
    all[0] = triggerCase("minutes", true, "Write meeting minutes.");
    all[1] = triggerCase("minutes-again", true, "  WRITE meeting\nminutes. ");
    expect(() => splitTriggerCases(all, 7)).toThrow(/"minutes" and "minutes-again".*same prompt/);
  });

  it("is the same for the same seed and does not depend on suite order", () => {
    const all = cases(8, 9, 3);
    const first = splitTriggerCases(all, 7);
    expect(splitTriggerCases(all, 7)).toEqual(first);
    const reordered = splitTriggerCases([...all].reverse(), 7);
    for (const [index, part] of partsOf(reordered).entries()) {
      expect([...part].sort()).toEqual([...(partsOf(first)[index] ?? [])].sort());
    }
  });

  it("lists each part in suite order and changes with the seed", () => {
    const all = cases(10, 10);
    const split = splitTriggerCases(all, 3);
    const order = new Map(all.map((c, index) => [c.id, index]));
    for (const part of partsOf(split)) {
      const positions = part.map((id) => order.get(id) ?? -1);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    }
    const seeds = [1, 2, 3, 4, 5].map((seed) => splitTriggerCases(all, seed).holdout.join());
    expect(new Set(seeds).size).toBeGreaterThan(1);
  });

  it("spreads near-miss negatives over dev and holdout as well as train", () => {
    const all = cases(10, 10, 4);
    const nearMiss = new Set(["neg-0", "neg-1", "neg-2", "neg-3"]);
    for (const seed of [0, 1, 2, 3, 4]) {
      const split = splitTriggerCases(all, seed);
      for (const part of partsOf(split)) expect(part.some((id) => nearMiss.has(id))).toBe(true);
    }
  });

  it("refuses a suite with fewer than three of either kind", () => {
    const attempt = (all: TriggerCase[]) => {
      try {
        splitTriggerCases(all, 1);
      } catch (error) {
        expect(error).toBeInstanceOf(SkillforgeError);
        expect((error as SkillforgeError).code).toBe("USAGE");
        return (error as SkillforgeError).message;
      }
      throw new Error("expected a usage error");
    };
    expect(attempt(cases(2, 10))).toMatch(/2 positive.*at least 3/s);
    expect(attempt(cases(10, 1))).toMatch(/1 negative.*at least 3/s);
  });
});
