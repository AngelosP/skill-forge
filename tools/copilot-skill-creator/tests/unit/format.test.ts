import { describe, expect, it } from "vitest";
import {
  armLabel,
  decimal,
  fraction,
  kindLabel,
  percent,
  points,
  premium,
  seconds,
  shortHash,
  signedDecimal,
  signedSeconds,
  signedWhole,
  whole,
} from "../../src/reporting/format.ts";

describe("rates", () => {
  it("shows a missing rate as n/a, never as 0%", () => {
    expect(percent(null)).toBe("n/a");
    expect(percent(0)).toBe("0%");
    expect(percent(1)).toBe("100%");
  });

  it("rounds to whole percentages", () => {
    expect(percent(2 / 3)).toBe("67%");
    expect(percent(1 / 3)).toBe("33%");
  });

  it("writes a fraction with its percentage, and a bare count when there is no total", () => {
    expect(fraction(2, 3)).toBe("2/3 (67%)");
    expect(fraction(0, 5)).toBe("0/5 (0%)");
    expect(fraction(0, 0)).toBe("0/0");
  });
});

describe("points", () => {
  it("signs a difference in percentage points", () => {
    expect(points(0.25)).toBe("+25 pp");
    expect(points(-0.5)).toBe("-50 pp");
    expect(points(null)).toBe("n/a");
  });

  it("shows a difference that rounds to nothing as 0 pp, with no sign", () => {
    expect(points(0)).toBe("0 pp");
    expect(points(0.004)).toBe("0 pp");
    expect(points(-0.004)).toBe("0 pp");
  });
});

describe("durations", () => {
  it("prints seconds to one decimal and n/a when unknown", () => {
    expect(seconds(1500)).toBe("1.5 s");
    expect(seconds(0)).toBe("0.0 s");
    expect(seconds(null)).toBe("n/a");
  });

  it("signs a difference, and shows one that rounds to zero as plain 0.0 s", () => {
    expect(signedSeconds(1500)).toBe("+1.5 s");
    expect(signedSeconds(-2000)).toBe("-2.0 s");
    expect(signedSeconds(null)).toBe("n/a");
    // These used to print "+0.0 s" and "-0.0 s", which reads as a real, tiny difference.
    expect(signedSeconds(0)).toBe("0.0 s");
    expect(signedSeconds(10)).toBe("0.0 s");
    expect(signedSeconds(-10)).toBe("0.0 s");
  });

  it("never prints a negative zero", () => {
    expect(seconds(-1)).toBe("0.0 s");
  });
});

describe("counts", () => {
  it("groups thousands in a fixed locale and rounds", () => {
    expect(whole(1234567)).toBe("1,234,567");
    expect(whole(1234.6)).toBe("1,235");
    expect(whole(0)).toBe("0");
    expect(whole(null)).toBe("n/a");
  });

  it("signs a difference", () => {
    expect(signedWhole(5)).toBe("+5");
    expect(signedWhole(-1200)).toBe("-1,200");
    expect(signedWhole(0)).toBe("0");
    expect(signedWhole(null)).toBe("n/a");
  });

  it("never prints -0 or +0 for a difference that rounds to nothing", () => {
    expect(whole(-0.2)).toBe("0");
    expect(whole(-0)).toBe("0");
    expect(signedWhole(0.2)).toBe("0");
    expect(signedWhole(-0.2)).toBe("0");
  });

  it("keeps a real negative that merely starts with zero digits after rounding", () => {
    expect(whole(-0.6)).toBe("-1");
    expect(signedWhole(-1234.4)).toBe("-1,234");
  });
});

describe("decimal", () => {
  it("fixes the number of digits, with two by default", () => {
    expect(decimal(0.8333)).toBe("0.83");
    expect(decimal(1, 0)).toBe("1");
    expect(decimal(2.5, 1)).toBe("2.5");
    expect(decimal(null)).toBe("n/a");
  });

  it("does not print a negative zero", () => {
    expect(decimal(-0.001)).toBe("0.00");
    expect(decimal(-0.5, 1)).toBe("-0.5");
  });
});

describe("signedDecimal", () => {
  it("signs a positive difference, and leaves a negative one with its own sign", () => {
    expect(signedDecimal(0.5)).toBe("+0.50");
    expect(signedDecimal(-0.3)).toBe("-0.30");
    expect(signedDecimal(0.8333, 1)).toBe("+0.8");
    expect(signedDecimal(null)).toBe("n/a");
  });

  it("shows a difference that rounds to nothing as plain zero, with no sign", () => {
    expect(signedDecimal(0)).toBe("0.00");
    expect(signedDecimal(0.004)).toBe("0.00");
    expect(signedDecimal(-0.004)).toBe("0.00");
    expect(signedDecimal(0.004, 1)).toBe("0.0");
  });
});

describe("premium", () => {
  it("prints fractions of a request without floating-point noise", () => {
    expect(premium(3 * 0.33)).toBe("0.99");
    expect(premium(0.33)).toBe("0.33");
    expect(premium(1.5)).toBe("1.5");
    expect(premium(0)).toBe("0");
    expect(premium(1)).toBe("1");
  });

  it("says so when the runtime reported nothing, instead of showing 0", () => {
    expect(premium(null)).toBe("not reported");
  });
});

describe("labels", () => {
  it("shortens a hash to twelve characters", () => {
    expect(shortHash("a".repeat(64))).toBe("a".repeat(12));
    expect(shortHash(null)).toBe("n/a");
  });

  it("names the two kinds of benchmark", () => {
    expect(kindLabel("trigger")).toBe("Trigger test");
    expect(kindLabel("eval")).toBe("A/B evaluation");
  });

  it("keeps the existing labels when there is no previous version", () => {
    const arms = ["with_skill", "without_skill"] as const;
    expect(armLabel("with_skill", ["with_skill"])).toBe("With skill");
    expect(armLabel("with_skill", arms)).toBe("With skill");
    expect(armLabel("without_skill", arms)).toBe("Without skill");
  });

  it("labels both versions when comparing with an earlier version", () => {
    const arms = ["with_skill", "previous_skill"] as const;
    expect(armLabel("with_skill", arms)).toBe("New version");
    expect(armLabel("previous_skill", arms)).toBe("Previous version");
  });
});
