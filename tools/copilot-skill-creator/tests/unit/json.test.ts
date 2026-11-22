import { describe, expect, it } from "vitest";
import {
  firstJsonDifference,
  jsonDeepEqual,
  parseJsonPointer,
  previewJson,
  resolveJsonPointer,
} from "../../src/utils/json.ts";

describe("parseJsonPointer", () => {
  it("accepts the whole-document pointer and plain paths", () => {
    expect(parseJsonPointer("")).toEqual([]);
    expect(parseJsonPointer("/a/b")).toEqual(["a", "b"]);
    expect(parseJsonPointer("/")).toEqual([""]);
  });

  it("decodes ~1 and ~0 in that order", () => {
    expect(parseJsonPointer("/a~1b")).toEqual(["a/b"]);
    expect(parseJsonPointer("/m~0n")).toEqual(["m~n"]);
    // "~01" is a '~' followed by '1', not a '/'.
    expect(parseJsonPointer("/~01")).toEqual(["~1"]);
  });

  it("rejects pointers that do not start with a slash or that misuse '~'", () => {
    expect(parseJsonPointer("a/b")).toBeNull();
    expect(parseJsonPointer("/a~")).toBeNull();
    expect(parseJsonPointer("/a~2")).toBeNull();
  });
});

describe("resolveJsonPointer", () => {
  const doc = {
    "a/b": 1,
    "m~n": 2,
    list: [{ sku: "X" }, { sku: "Y" }],
    nothing: null,
    "": "empty key",
  };

  it("finds values, including null and falsy ones", () => {
    expect(resolveJsonPointer(doc, "")).toEqual({ found: true, value: doc });
    expect(resolveJsonPointer(doc, "/a~1b")).toEqual({ found: true, value: 1 });
    expect(resolveJsonPointer(doc, "/m~0n")).toEqual({ found: true, value: 2 });
    expect(resolveJsonPointer(doc, "/list/1/sku")).toEqual({ found: true, value: "Y" });
    expect(resolveJsonPointer(doc, "/nothing")).toEqual({ found: true, value: null });
    expect(resolveJsonPointer(doc, "/")).toEqual({ found: true, value: "empty key" });
  });

  it("explains why a pointer cannot be followed", () => {
    const missing = resolveJsonPointer(doc, "/lst");
    expect(missing.found).toBe(false);
    expect(missing).toMatchObject({ reason: expect.stringContaining('no property "lst"') });

    const past = resolveJsonPointer(doc, "/list/2");
    expect(past).toMatchObject({ found: false, reason: expect.stringContaining("past the end") });

    const notIndex = resolveJsonPointer(doc, "/list/first");
    expect(notIndex).toMatchObject({
      found: false,
      reason: expect.stringContaining("array index"),
    });

    const throughScalar = resolveJsonPointer(doc, "/list/0/sku/length");
    expect(throughScalar).toMatchObject({
      found: false,
      reason: expect.stringContaining("cannot read"),
    });

    expect(resolveJsonPointer(doc, "bad")).toMatchObject({ found: false });
  });

  it("rejects array indices with leading zeros or signs", () => {
    expect(resolveJsonPointer([1, 2, 3], "/01").found).toBe(false);
    expect(resolveJsonPointer([1, 2, 3], "/-1").found).toBe(false);
    expect(resolveJsonPointer([1, 2, 3], "/+1").found).toBe(false);
    expect(resolveJsonPointer([1, 2, 3], "/0")).toEqual({ found: true, value: 1 });
  });

  it("does not read inherited properties", () => {
    expect(resolveJsonPointer({}, "/constructor").found).toBe(false);
    expect(resolveJsonPointer({}, "/__proto__").found).toBe(false);
    expect(resolveJsonPointer([], "/length").found).toBe(false);
  });
});

describe("jsonDeepEqual", () => {
  it("ignores object key order but not array order", () => {
    expect(jsonDeepEqual({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(jsonDeepEqual([1, 2], [2, 1])).toBe(false);
  });

  it("distinguishes types, null and missing keys", () => {
    expect(jsonDeepEqual(1, "1")).toBe(false);
    expect(jsonDeepEqual(null, {})).toBe(false);
    expect(jsonDeepEqual(null, null)).toBe(true);
    expect(jsonDeepEqual({ a: undefined }, { b: undefined })).toBe(false);
    expect(jsonDeepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(jsonDeepEqual([], {})).toBe(false);
    expect(jsonDeepEqual(0, false)).toBe(false);
  });

  it("compares numbers by value", () => {
    expect(jsonDeepEqual(1, 1.0)).toBe(true);
    expect(jsonDeepEqual(0.1 + 0.2, 0.3)).toBe(false);
  });
});

describe("firstJsonDifference", () => {
  it("returns null for equal values", () => {
    expect(firstJsonDifference({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBeNull();
  });

  it("points at the first place the values differ", () => {
    const diff = firstJsonDifference(
      {
        items: [
          { sku: "A", n: 1 },
          { sku: "B", n: 2 },
        ],
      },
      {
        items: [
          { sku: "A", n: 1 },
          { sku: "B", n: 3 },
        ],
      },
    );
    expect(diff).toEqual({ pointer: "/items/1/n", expected: 2, actual: 3 });
  });

  it("reports a missing key and a length mismatch at the containing value", () => {
    expect(firstJsonDifference({ a: 1 }, {})).toMatchObject({ pointer: "" });
    expect(firstJsonDifference([1, 2, 3], [1, 2])).toMatchObject({ pointer: "" });
  });

  it("escapes keys that contain '/' or '~'", () => {
    expect(firstJsonDifference({ "a/b": 1 }, { "a/b": 2 })?.pointer).toBe("/a~1b");
  });
});

describe("previewJson", () => {
  it("shortens long values and survives values JSON cannot print", () => {
    expect(previewJson("x".repeat(200), 20)).toHaveLength(20);
    expect(previewJson({ a: 1 })).toBe('{"a":1}');
    expect(previewJson(undefined)).toBe("undefined");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(previewJson(cyclic)).toBe("[object Object]");
  });
});
