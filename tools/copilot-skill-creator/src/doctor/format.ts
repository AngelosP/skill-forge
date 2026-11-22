import type { CheckStatus, DoctorReport } from "./types.ts";

/** Plain ASCII so the output survives any Windows console code page. */
const MARKER: Record<CheckStatus, string> = {
  pass: "[ok]  ",
  warn: "[warn]",
  fail: "[FAIL]",
  info: "[info]",
  skip: "[skip]",
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function formatDoctorText(report: DoctorReport): string {
  const width = Math.max(...report.checks.map((c) => c.title.length));
  const hintIndent = " ".repeat(MARKER.pass.length + 1 + width + 2);
  const lines = ["skillforge doctor", ""];
  for (const check of report.checks) {
    lines.push(`${MARKER[check.status]} ${check.title.padEnd(width)}  ${check.detail}`);
    if (check.hint) lines.push(`${hintIndent}-> ${check.hint}`);
  }

  const { counts } = report;
  const tally = [
    `${counts.pass} passed`,
    plural(counts.warn, "warning"),
    `${counts.fail} failed`,
    `${counts.info} info`,
    `${counts.skip} skipped`,
  ].join(", ");
  lines.push("");
  lines.push(
    report.ok
      ? `Ready: no check failed (${tally}).`
      : `Not ready: ${plural(counts.fail, "check")} failed (${tally}).`,
  );
  return `${lines.join("\n")}\n`;
}
