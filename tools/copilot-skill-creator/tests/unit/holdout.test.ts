import { describe, expect, it } from "vitest";
import { splitHoldout } from "../../src/evals/holdout.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";

const ids = Array.from({ length: 12 }, (_, index) => `task-${String(index).padStart(2, "0")}`);

describe("splitHoldout", () => {
  it("gives the same split for the same seed and ids, in any order", () => {
    const first = splitHoldout(ids, { seed: "s1" });
    expect(splitHoldout([...ids].reverse(), { seed: "s1" })).toEqual(first);
    expect(first.seed).toBe("s1");
    expect(first.holdout).toHaveLength(3);
    const others = ["s2", "s3", "s4", "s5"].map((seed) => splitHoldout(ids, { seed }).holdout);
    expect(others.some((holdout) => holdout.join() !== first.holdout.join())).toBe(true);
  });

  it("keeps the parts disjoint, sorted and together equal to the input", () => {
    const { train, holdout } = splitHoldout(ids, { seed: "s1", holdoutShare: 0.4 });
    expect(holdout).toHaveLength(5);
    expect(train.filter((id) => holdout.includes(id))).toEqual([]);
    expect([...train, ...holdout].sort()).toEqual(ids);
    expect(train).toEqual([...train].sort());
    expect(holdout).toEqual([...holdout].sort());
  });

  it("holds one task aside from two, even when the share rounds to none or all", () => {
    for (const holdoutShare of [0.01, 0.99]) {
      const split = splitHoldout(["b", "a"], { seed: "x", holdoutShare });
      expect(split.train).toHaveLength(1);
      expect(split.holdout).toHaveLength(1);
    }
  });

  it("refuses fewer than two tasks, naming how many there are", () => {
    for (const few of [[], ["only"]]) {
      expect(() => splitHoldout(few, { seed: "x" })).toThrow(SkillforgeError);
    }
    expect(() => splitHoldout(["only"], { seed: "x" })).toThrow(
      /1 task.*one learning task and one separate held-aside task/,
    );
  });

  it("refuses duplicate or empty ids and a share outside (0, 1)", () => {
    expect(() => splitHoldout(["a", "b", "a"], { seed: "x" })).toThrow(
      /"a" appears more than once/,
    );
    expect(() => splitHoldout(["a", ""], { seed: "x" })).toThrow(SkillforgeError);
    for (const holdoutShare of [0, 1, Number.NaN]) {
      expect(() => splitHoldout(ids, { seed: "x", holdoutShare })).toThrow(SkillforgeError);
    }
  });
});
