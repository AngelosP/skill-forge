import { describe, expect, it } from "vitest";
import { formatDoctorText } from "../../src/doctor/format.ts";
import type { CheckStatus, DoctorCheck, DoctorReport } from "../../src/doctor/types.ts";

const FACTS: DoctorReport["facts"] = {
  node: "26.0.0",
  platform: "win32",
  sdk: null,
  runtime: null,
  protocol: null,
  model: "m",
  authType: null,
  tokenSource: null,
};

function report(checks: DoctorCheck[]): DoctorReport {
  const counts: Record<CheckStatus, number> = { pass: 0, warn: 0, fail: 0, info: 0, skip: 0 };
  for (const check of checks) counts[check.status] += 1;
  return { schemaVersion: 1, ok: counts.fail === 0, checks, counts, facts: FACTS };
}

const check = (
  id: string,
  title: string,
  status: CheckStatus,
  detail: string,
  hint?: string,
): DoctorCheck => ({ id, title, status, detail, ...(hint === undefined ? {} : { hint }) });

describe("formatDoctorText", () => {
  const sample = report([
    check("node", "Node.js", "pass", "Node 26.0.0."),
    check("auth", "Authentication", "fail", "Nobody is signed in.", "Run `gh auth login`."),
    check("path", "PATH", "info", "Nothing appended."),
    check("model", "Model", "skip", "Not authenticated."),
    check("sandbox", "Sandbox", "warn", "Inside a repository."),
  ]);
  const lines = formatDoctorText(sample).split("\n");

  it("marks each status with a distinct ASCII label", () => {
    const text = formatDoctorText(sample);
    for (const marker of ["[ok]", "[FAIL]", "[info]", "[skip]", "[warn]"]) {
      expect(text).toContain(marker);
    }
    expect(/^[\n\x20-\x7e]*$/.test(text)).toBe(true);
  });

  it("aligns every detail in one column and puts a hint on its own line under it", () => {
    const column = (detail: string) => lines.findIndex((line) => line.includes(detail));
    const detailColumn = (detail: string) => lines[column(detail)]?.indexOf(detail);

    const details = [
      "Node 26.0.0.",
      "Nobody is signed in.",
      "Nothing appended.",
      "Not authenticated.",
    ];
    expect(new Set(details.map(detailColumn)).size).toBe(1);

    const hintLine = lines[column("Nobody is signed in.") + 1] ?? "";
    expect(hintLine.trim()).toBe("-> Run `gh auth login`.");
    expect(hintLine.indexOf("->")).toBe(detailColumn("Nobody is signed in."));
  });

  it("ends with a not-ready verdict and a tally when a check failed", () => {
    const last = lines.filter((line) => line !== "").at(-1);
    expect(last).toBe(
      "Not ready: 1 check failed (1 passed, 1 warning, 1 failed, 1 info, 1 skipped).",
    );
  });

  it("ends with a ready verdict, pluralising, when nothing failed", () => {
    const text = formatDoctorText(
      report([
        check("a", "A", "pass", "fine"),
        check("b", "B", "warn", "meh"),
        check("c", "C", "warn", "meh"),
      ]),
    );
    expect(text.trimEnd().split("\n").at(-1)).toBe(
      "Ready: no check failed (1 passed, 2 warnings, 0 failed, 0 info, 0 skipped).",
    );
  });

  it("pluralises the number of failed checks", () => {
    const text = formatDoctorText(
      report([check("a", "A", "fail", "x"), check("b", "B", "fail", "y")]),
    );
    expect(text).toContain("Not ready: 2 checks failed");
  });

  it("ends with exactly one newline", () => {
    expect(formatDoctorText(sample).endsWith("\n")).toBe(true);
    expect(formatDoctorText(sample).endsWith("\n\n")).toBe(false);
  });
});
