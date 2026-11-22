import { describe, expect, it } from "vitest";
import {
  listValues,
  MAX_TIMEOUT_SECONDS,
  parseTimeoutMs,
  parseWhole,
  shellPath,
} from "../../src/cli/options.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";

function usageMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SkillforgeError);
    expect((error as SkillforgeError).code).toBe("USAGE");
    return (error as SkillforgeError).message;
  }
  throw new Error("expected a usage error");
}

describe("parseWhole", () => {
  it("returns the fallback when the option was not given", () => {
    expect(parseWhole("--repeats", undefined, 3)).toBe(3);
  });

  it("reads digits, ignoring the space around them", () => {
    expect(parseWhole("--repeats", "7", 3)).toBe(7);
    expect(parseWhole("--repeats", " 12 ", 3)).toBe(12);
    expect(parseWhole("--seed", "0", 3)).toBe(0);
    expect(parseWhole("--seed", "999999999999999", 3)).toBe(999_999_999_999_999);
  });

  it.each([
    "3x",
    "1e2",
    "-1",
    "+1",
    "",
    "  ",
    "1.5",
    "0x10",
    "\uff11\uff12",
    "1,000",
    "1234567890123456",
    "NaN",
  ])("refuses %j rather than guessing what was meant", (text) => {
    const message = usageMessage(() => parseWhole("--repeats", text, 3));
    expect(message).toContain("--repeats");
    expect(message).toContain(`"${text}"`);
  });
});

describe("parseTimeoutMs", () => {
  it("returns the fallback when the option was not given", () => {
    expect(parseTimeoutMs("--timeout", undefined, 180_000)).toBe(180_000);
  });

  it("reads seconds, with decimals, as milliseconds", () => {
    expect(parseTimeoutMs("--timeout", "2", 1)).toBe(2_000);
    expect(parseTimeoutMs("--timeout", "0.5", 1)).toBe(500);
    expect(parseTimeoutMs("--timeout", " 1.25 ", 1)).toBe(1_250);
    expect(parseTimeoutMs("--timeout", String(MAX_TIMEOUT_SECONDS), 1)).toBe(
      MAX_TIMEOUT_SECONDS * 1000,
    );
  });

  it("never rounds a small positive timeout down to no time at all", () => {
    expect(parseTimeoutMs("--timeout", "0.0004", 1_000)).toBe(1);
  });

  it.each([
    "0",
    "0.0",
    "-1",
    "1e3",
    ".5",
    "5.",
    "abc",
    "",
    "Infinity",
    "NaN",
    String(MAX_TIMEOUT_SECONDS + 1),
  ])("refuses %j", (text) => {
    const message = usageMessage(() => parseTimeoutMs("--timeout", text, 1_000));
    expect(message).toContain("--timeout");
    expect(message).toContain(`"${text}"`);
    expect(message).toContain(String(MAX_TIMEOUT_SECONDS));
  });
});

describe("listValues", () => {
  it("gives nothing for an option that was not given", () => {
    expect(listValues(undefined)).toEqual([]);
    expect(listValues([])).toEqual([]);
  });

  it("joins repeated options and comma-separated values, in the order given", () => {
    expect(listValues(["a,b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("drops the space around a value and the empty values", () => {
    expect(listValues([" a , ,b ", "", ","])).toEqual(["a", "b"]);
  });

  it("leaves a value that was given twice for the plan to deal with", () => {
    expect(listValues(["a,a"])).toEqual(["a", "a"]);
  });
});

describe("shellPath", () => {
  it("leaves a path without whitespace as it is", () => {
    expect(shellPath("C:\\runs\\b1")).toBe("C:\\runs\\b1");
  });

  it("quotes a path that a shell would split", () => {
    expect(shellPath("C:\\my runs\\b1")).toBe('"C:\\my runs\\b1"');
    expect(shellPath("/tmp/a\tb")).toBe('"/tmp/a\tb"');
  });
});
