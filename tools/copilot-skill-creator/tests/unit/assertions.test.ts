import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  evaluateAssertion,
  evaluateExpectedArtifact,
  type FinalWorkspace,
  MAX_ASSERTION_FILE_BYTES,
  normalizeRelative,
  workspaceOf,
} from "../../src/evals/assertions.ts";
import { collectOutputs } from "../../src/runtime/isolation/workspace.ts";
import type { FileAssertion } from "../../src/schemas/suite.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

/** Builds a workspace the way a run leaves one: fixture files first, then what the model wrote. */
async function workspace(
  fixture: Record<string, string>,
  written: Record<string, string> = {},
): Promise<FinalWorkspace> {
  const dir = await temp.make("assert");
  await writeTree(dir, fixture);
  const baseline = (await hashTree(dir)).files;
  await writeTree(dir, written);
  return workspaceOf(await collectOutputs(dir, baseline));
}

const exists = (path: string): FileAssertion => ({ id: "a", type: "file-exists", path });
const contains = (
  path: string,
  extra: { match?: string; regex?: string; flags?: string },
): FileAssertion => ({ id: "a", type: "file-contains", path, ...extra });
const equals = (path: string, expected: unknown, pointer = ""): FileAssertion => ({
  id: "a",
  type: "json-equals",
  path,
  pointer,
  expected: expected as never,
});
const schema = (path: string, body: Record<string, unknown>): FileAssertion => ({
  id: "a",
  type: "json-schema",
  path,
  schema: body as never,
});

describe("normalizeRelative", () => {
  it("treats ./, doubled and backslash separators as the same path", () => {
    expect(normalizeRelative("./out/report.json")).toBe("out/report.json");
    expect(normalizeRelative("out\\report.json")).toBe("out/report.json");
    expect(normalizeRelative("out//report.json")).toBe("out/report.json");
    expect(normalizeRelative("out/./a.txt")).toBe("out/a.txt");
  });
});

describe("file-exists", () => {
  it("passes for a file and reports its size", async () => {
    const ws = await workspace({}, { "report.json": "{}" });
    const outcome = await evaluateAssertion(exists("report.json"), ws);
    expect(outcome).toMatchObject({ passed: true, type: "file-exists" });
    expect(outcome.message).toContain("2 bytes");
  });

  it("passes for a folder that holds files and for any path spelling", async () => {
    const ws = await workspace({}, { "out/deep/a.txt": "x" });
    expect((await evaluateAssertion(exists("out"), ws)).passed).toBe(true);
    expect((await evaluateAssertion(exists("./out/deep/a.txt"), ws)).passed).toBe(true);
    expect((await evaluateAssertion(exists("out\\deep\\a.txt"), ws)).passed).toBe(true);
  });

  it("fails for a missing file and lists what is there", async () => {
    const ws = await workspace({ "inventory.csv": "x" }, { "other.txt": "y" });
    const outcome = await evaluateAssertion(exists("report.json"), ws);
    expect(outcome.passed).toBe(false);
    expect(outcome.message).toContain("inventory.csv");
    expect(outcome.message).toContain("other.txt");
  });

  it("is case-sensitive on every platform, and says so", async () => {
    const ws = await workspace({}, { "Report.json": "{}" });
    const outcome = await evaluateAssertion(exists("report.json"), ws);
    expect(outcome.passed).toBe(false);
    expect(outcome.message).toContain('"Report.json"');
    expect(outcome.message).toContain("case-sensitive");
  });

  it("is satisfied by a fixture file the run never touched", async () => {
    const ws = await workspace({ "inventory.csv": "x" });
    expect((await evaluateAssertion(exists("inventory.csv"), ws)).passed).toBe(true);
  });

  it("shortens a long file listing", async () => {
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.txt`, "x"]));
    const ws = await workspace({}, many);
    const outcome = await evaluateAssertion(exists("nope.txt"), ws);
    expect(outcome.message).toContain("and 4 more");
  });
});

describe("file-contains", () => {
  it("matches a literal substring, case-sensitively", async () => {
    const ws = await workspace({}, { "r.md": "Low stock: BOLT-M8\n" });
    expect((await evaluateAssertion(contains("r.md", { match: "BOLT-M8" }), ws)).passed).toBe(true);
    expect((await evaluateAssertion(contains("r.md", { match: "bolt-m8" }), ws)).passed).toBe(
      false,
    );
  });

  it("treats the match as plain text, not as a pattern", async () => {
    const ws = await workspace({}, { "r.md": "total (5)" });
    expect((await evaluateAssertion(contains("r.md", { match: "(5)" }), ws)).passed).toBe(true);
    expect((await evaluateAssertion(contains("r.md", { match: "5+" }), ws)).passed).toBe(false);
  });

  it("matches across Windows line endings", async () => {
    const ws = await workspace({}, { "r.txt": "line one\r\nline two\r\n" });
    const outcome = await evaluateAssertion(contains("r.txt", { match: "one\nline two" }), ws);
    expect(outcome.passed).toBe(true);
  });

  it("supports a regex with flags", async () => {
    const ws = await workspace({}, { "r.txt": "Items: 5\nitems: 6" });
    expect((await evaluateAssertion(contains("r.txt", { regex: "^items: \\d$" }), ws)).passed).toBe(
      false,
    );
    expect(
      (await evaluateAssertion(contains("r.txt", { regex: "^items: \\d$", flags: "im" }), ws))
        .passed,
    ).toBe(true);
  });

  it("fails clearly for a missing file, a folder and an oversized file", async () => {
    const ws = await workspace({}, { "dir/a.txt": "x" });
    expect((await evaluateAssertion(contains("none.txt", { match: "x" }), ws)).message).toContain(
      "was not created",
    );
    expect((await evaluateAssertion(contains("dir", { match: "x" }), ws)).message).toContain(
      "is a folder",
    );

    const dir = await temp.make("big");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "big.txt"), Buffer.alloc(MAX_ASSERTION_FILE_BYTES + 1, "a"));
    const big = workspaceOf(await collectOutputs(dir, []));
    const outcome = await evaluateAssertion(contains("big.txt", { match: "a" }), big);
    expect(outcome.passed).toBe(false);
    expect(outcome.message).toContain("more than");
  });

  it("does not fail on a UTF-8 byte-order mark", async () => {
    const ws = await workspace({}, { "r.txt": "\uFEFFhello" });
    expect((await evaluateAssertion(contains("r.txt", { regex: "^hello" }), ws)).passed).toBe(true);
  });
});

describe("json-equals", () => {
  const doc = JSON.stringify({
    report: "stock-level-report/v1",
    lowStockCount: 5,
    lowStock: [
      { sku: "BOLT-M8", shortfall: 60 },
      { sku: "WID-001", shortfall: 7 },
    ],
    note: null,
  });

  it("compares the whole document, ignoring key order", async () => {
    const ws = await workspace({}, { "o.json": doc });
    const reordered = {
      note: null,
      lowStockCount: 5,
      report: "stock-level-report/v1",
      lowStock: [
        { shortfall: 60, sku: "BOLT-M8" },
        { sku: "WID-001", shortfall: 7 },
      ],
    };
    expect((await evaluateAssertion(equals("o.json", reordered), ws)).passed).toBe(true);
  });

  it("looks inside the document with a pointer, including null values", async () => {
    const ws = await workspace({}, { "o.json": doc });
    expect((await evaluateAssertion(equals("o.json", 5, "/lowStockCount"), ws)).passed).toBe(true);
    expect(
      (await evaluateAssertion(equals("o.json", "WID-001", "/lowStock/1/sku"), ws)).passed,
    ).toBe(true);
    expect((await evaluateAssertion(equals("o.json", null, "/note"), ws)).passed).toBe(true);
  });

  it("does not let a number pass as a string or the reverse", async () => {
    const ws = await workspace({}, { "o.json": doc });
    expect((await evaluateAssertion(equals("o.json", "5", "/lowStockCount"), ws)).passed).toBe(
      false,
    );
  });

  it("reports what it found and where the first difference is", async () => {
    const ws = await workspace({}, { "o.json": doc });
    const wrong = await evaluateAssertion(equals("o.json", 4, "/lowStockCount"), ws);
    expect(wrong.passed).toBe(false);
    expect(wrong.message).toContain("is 5, expected 4");

    const nested = await evaluateAssertion(
      equals(
        "o.json",
        [
          { sku: "BOLT-M8", shortfall: 61 },
          { sku: "WID-001", shortfall: 7 },
        ],
        "/lowStock",
      ),
      ws,
    );
    expect(nested.passed).toBe(false);
    expect(nested.message).toContain('first difference at "/0/shortfall"');
  });

  it("fails with a reason when the pointer leads nowhere, or the file is not JSON", async () => {
    const ws = await workspace({}, { "o.json": doc, "bad.json": "{ nope" });
    expect((await evaluateAssertion(equals("o.json", 1, "/missing"), ws)).message).toContain(
      'no property "missing"',
    );
    expect((await evaluateAssertion(equals("o.json", 1, "/lowStock/9"), ws)).message).toContain(
      "past the end",
    );
    expect((await evaluateAssertion(equals("bad.json", 1), ws)).message).toContain(
      "is not valid JSON",
    );
    expect((await evaluateAssertion(equals("absent.json", 1), ws)).message).toContain(
      "was not created",
    );
  });
});

describe("json-schema", () => {
  const body = {
    type: "object",
    required: ["report", "lowStock"],
    properties: {
      report: { const: "stock-level-report/v1" },
      lowStock: {
        type: "array",
        items: {
          type: "object",
          required: ["sku", "shortfall"],
          properties: { sku: { type: "string" }, shortfall: { type: "integer", minimum: 1 } },
        },
      },
    },
  };

  it("passes a conforming document", async () => {
    const ws = await workspace(
      {},
      {
        "o.json": JSON.stringify({
          report: "stock-level-report/v1",
          lowStock: [{ sku: "A", shortfall: 3 }],
        }),
      },
    );
    expect((await evaluateAssertion(schema("o.json", body), ws)).passed).toBe(true);
  });

  it("names the violating location", async () => {
    const ws = await workspace(
      {},
      {
        "o.json": JSON.stringify({
          report: "stock-level-report/v1",
          lowStock: [{ sku: "A", shortfall: 0 }, { sku: 7 }],
        }),
      },
    );
    const outcome = await evaluateAssertion(schema("o.json", body), ws);
    expect(outcome.passed).toBe(false);
    expect(outcome.message).toContain("/lowStock/0/shortfall");
    expect(outcome.message).toContain("/lowStock/1/sku");
  });

  it("fails for a file that is not JSON or is missing", async () => {
    const ws = await workspace({}, { "o.json": "sku,n" });
    expect((await evaluateAssertion(schema("o.json", body), ws)).message).toContain(
      "is not valid JSON",
    );
    expect((await evaluateAssertion(schema("missing.json", body), ws)).passed).toBe(false);
  });

  it("evaluates the same FileAssertion repeatedly with the same answer", async () => {
    const ws = await workspace({}, { "o.json": JSON.stringify({ report: "x", lowStock: [] }) });
    const FileAssertion = schema("o.json", body);
    const first = await evaluateAssertion(FileAssertion, ws);
    const second = await evaluateAssertion(FileAssertion, ws);
    expect(first).toEqual(second);
    expect(first.passed).toBe(false);
  });
});

describe("evaluateAssertion", () => {
  it("turns an unexpected exception into a failed check instead of throwing", async () => {
    const ws = await workspace({}, { "r.txt": "abc" });
    const outcome = await evaluateAssertion(contains("r.txt", { regex: "(" }), ws);
    expect(outcome.passed).toBe(false);
    expect(outcome.message).toContain("could not be checked");
  });

  it("keeps the id and type of the FileAssertion in its result", async () => {
    const ws = await workspace({});
    const outcome = await evaluateAssertion({ ...exists("x"), id: "my-check" }, ws);
    expect(outcome).toMatchObject({ id: "my-check", type: "file-exists" });
  });
});

describe("expected artifacts", () => {
  it("accepts a file the run created or modified", async () => {
    const ws = await workspace({ "data.csv": "a" }, { "report.json": "{}", "data.csv": "changed" });
    expect(evaluateExpectedArtifact("report.json", ws)).toMatchObject({
      passed: true,
      id: "artifact:report.json",
      type: "expected-artifact",
    });
    expect(evaluateExpectedArtifact("data.csv", ws).passed).toBe(true);
  });

  it("rejects a fixture file the run left alone, unlike file-exists", async () => {
    const ws = await workspace({ "data.csv": "a" });
    const outcome = evaluateExpectedArtifact("data.csv", ws);
    expect(outcome.passed).toBe(false);
    expect(outcome.message).toContain("unchanged fixture file");
    expect((await evaluateAssertion(exists("data.csv"), ws)).passed).toBe(true);
  });

  it("rejects a file that was never produced", async () => {
    const ws = await workspace({});
    const outcome = evaluateExpectedArtifact("report.json", ws);
    expect(outcome.passed).toBe(false);
    expect(outcome.message).toContain("was not produced");
  });

  it("accepts a folder when something under it was produced", async () => {
    const ws = await workspace({ "out/old.txt": "a" }, { "out/new.txt": "b" });
    expect(evaluateExpectedArtifact("out", ws).passed).toBe(true);
    const idle = await workspace({ "out/old.txt": "a" });
    expect(evaluateExpectedArtifact("out", idle).passed).toBe(false);
  });
});
