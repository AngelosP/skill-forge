import { describe, expect, it } from "vitest";
import type { BenchmarkComparison } from "../../src/evals/compare.ts";
import {
  COMPARE_CONTENT_SECURITY_POLICY,
  type CompareReport,
  renderCompareConsole,
  renderCompareHtml,
  renderCompareMarkdown,
} from "../../src/reporting/compare.ts";
import type { TriggerOutcome } from "../../src/schemas/run.ts";
import type { TreeDiff } from "../../src/skills/diff.ts";
import {
  afterRun,
  beforeRun,
  compareRuns,
  type RunSetup,
  SKILL_MD_CHANGED,
} from "../support/comparisons.ts";
import { executionCase, HASH_A, HASH_C, triggerCase, triggerTrial } from "../support/records.ts";

const HOSTILE = "<img src=x onerror=alert(1)> | **bold** `tick`";
const TWO = [executionCase("c1"), executionCase("c2")];

const PATCHED: TreeDiff = {
  ...SKILL_MD_CHANGED,
  counts: { added: 0, removed: 0, modified: 1, unchanged: 1 },
  changes: [
    {
      path: "SKILL.md",
      status: "modified",
      toolSide: false,
      before: { sha256: HASH_A, bytes: 120 },
      after: { sha256: HASH_C, bytes: 140 },
      content: {
        kind: "text",
        added: 1,
        removed: 1,
        notes: [],
        hunks: [
          {
            aStart: 3,
            aLen: 2,
            bStart: 3,
            bLen: 2,
            ops: [
              { kind: "same", text: "# Demo", a: 3, b: 3 },
              { kind: "del", text: "old line <b>", a: 4 },
              { kind: "add", text: "new line <b>", b: 4 },
            ],
          },
        ],
      },
    },
  ],
};

/** c1 passes in both runs; c2 fails every trial before and passes every one after. */
function improved(setup: Partial<RunSetup> = {}): CompareReport {
  const comparison = compareRuns(
    beforeRun({ cases: TWO, passes: (id) => id === "c1", ...setup }),
    afterRun({ cases: TWO, ...setup }),
    PATCHED,
  );
  return { comparison, files: PATCHED };
}

function triggerReport(): CompareReport {
  const cases = [triggerCase("pos", true), triggerCase("neg", false)];
  const setup = (outcomes: Record<string, TriggerOutcome[]>): RunSetup => ({
    cases,
    arms: ["with_skill"],
    manifest: { kind: "trigger" },
    trial: (evalId, _arm, trial) =>
      triggerTrial({
        evalId,
        trial,
        outcome: outcomes[evalId]?.[trial - 1] ?? "TN",
        expected: evalId === "pos",
      }),
  });
  const comparison = compareRuns(
    beforeRun(setup({ pos: ["FN", "FN", "FN"], neg: ["TN", "TN", "TN"] })),
    afterRun(setup({ pos: ["TP", "TP", "TP"], neg: ["FP", "TN", "TN"] })),
  );
  return { comparison, files: SKILL_MD_CHANGED };
}

function withCaveats(report: CompareReport): CompareReport {
  const comparison: BenchmarkComparison = {
    ...report.comparison,
    caveats: [
      { code: "DIFFERENT_MODEL", severity: "warning", message: `Models differ ${HOSTILE}` },
      { code: "DIFFERENT_RUNTIME", severity: "info", message: "Versions differ." },
    ],
    before: {
      ...report.comparison.before,
      caveats: ["The skill snapshot no longer matches its hash."],
    },
  };
  return { ...report, comparison };
}

describe("renderCompareConsole", () => {
  it("prints each shared case's change, the totals and the six questions, never one score", () => {
    const text = renderCompareConsole(improved());
    const lines = text.split("\n");

    expect(lines[0]).toBe("Skillforge comparison of two A/B evaluations: demo-skill");
    expect(text).toMatch(/^ {2}c1 +3\/3 \(100%\) +3\/3 \(100%\) +same$/m);
    expect(text).toMatch(/^ {2}c2 +0\/3 \(0%\) +3\/3 \(100%\) +better$/m);
    expect(text).toContain(
      "2 cases are the same task in both runs and scored in both. With the skill they passed every check in 3/6 (50%) of trials before and 6/6 (100%) after: a higher share after.",
    );
    expect(text).toContain("fixed (passed no scored trial before, every one after): c2");
    expect(text).toMatch(
      /^ {2}With skill +passed every check +3\/6 \(50%\) +6\/6 \(100%\) +\+50 pp$/m,
    );
    expect(text).toContain("M SKILL.md  +1 -1");
    expect(text).toContain("Six separate questions (not combined into one score)");
    expect(text).toContain("Two runs of the same version also differ by chance");
    expect(text).not.toContain("Read this first");
  });

  it("lists the comparison's caveats and each run's own first, with control characters made visible", () => {
    const report = withCaveats(improved({ description: "Use when \u001b[2J asked." }));
    const text = renderCompareConsole(report, {
      files: { json: "out/compare.json", markdown: "out/compare.md", html: "out/compare.html" },
    });

    expect(text).toContain("\nRead this first\n");
    expect(text).toContain("  ! Models differ <img src=x onerror=alert(1)>");
    expect(text).toContain("  - Versions differ.");
    expect(text).toContain("  ! before run: The skill snapshot no longer matches its hash.");
    expect(text).not.toContain("\u001b");
    expect(text).toMatch(/open in a browser +out\/compare\.html/);
  });

  it("names a case that is a different task in each run and why", () => {
    const comparison = compareRuns(
      beforeRun({ cases: TWO }),
      afterRun({ cases: [executionCase("c1"), executionCase("c2", "a different prompt")] }),
    );
    const text = renderCompareConsole({ comparison, files: SKILL_MD_CHANGED });

    expect(text).toMatch(/^ {2}c2 +3\/3 \(100%\) +3\/3 \(100%\) +different task$/m);
    expect(text).toContain(
      "c2 is not compared: its definition changed (prompt, expected answer, fixture path, expected files or checks)",
    );
  });

  it("prints a trigger comparison as rates and false positives on the shared cases", () => {
    const text = renderCompareConsole(triggerReport());

    expect(text.split("\n")[0]).toBe("Skillforge comparison of two trigger tests: demo-skill");
    expect(text).toMatch(/^ {2}recall +0% +100% +\+100 pp$/m);
    expect(text).toMatch(/^ {2}precision +n\/a +75% +n\/a$/m);
    expect(text).toContain(
      "On the shared cases that should not use the skill, it was used in 0 of 3 trials before and 1 of 3 after.",
    );
    expect(text).toMatch(/^ {2}neg +no +3\/3 \(100%\) +2\/3 \(67%\) +worse$/m);
  });
});

describe("renderCompareMarkdown", () => {
  it("escapes the skill's description and the cases' prompts", () => {
    const comparison = compareRuns(
      beforeRun({
        cases: [executionCase("c1", HOSTILE), executionCase("c2")],
        description: "Old description.",
      }),
      afterRun({
        cases: [executionCase("c1", HOSTILE), executionCase("c2")],
        description: HOSTILE,
      }),
    );
    const text = renderCompareMarkdown({ comparison, files: SKILL_MD_CHANGED });

    expect(text.startsWith("# Skillforge comparison: demo-skill\n")).toBe(true);
    expect(text).not.toMatch(/(?<!\\)<img/);
    expect(text).toContain("\\<img src=x onerror=alert(1)\\> \\| \\*\\*bold\\*\\* \\`tick\\`");
    expect(text).toMatch(/^\| `c1` \| 3\/3 \(100%\) \| 3\/3 \(100%\) \| same \| \\<img .* \|$/m);
    expect(text).toContain("| `SKILL.md` | modified |  |");
    expect(text).toContain("| `evals/evals.json` | added | evals: never shown to the model |");
  });

  it("states the caveats as warnings and notes before the results", () => {
    const text = renderCompareMarkdown(withCaveats(improved()));

    const caveatsAt = text.indexOf("## Read this first");
    expect(caveatsAt).toBeGreaterThan(0);
    expect(caveatsAt).toBeLessThan(text.indexOf("## Results"));
    expect(text).toContain("- **Warning:** Models differ \\<img");
    expect(text).toContain("- **Note:** Versions differ.");
    expect(text).toContain(
      "- **Warning (before run):** The skill snapshot no longer matches its hash.",
    );
    expect(text).toContain("## Six separate questions");
  });
});

describe("renderCompareHtml", () => {
  it("is one self-contained page with no script and a strict policy", () => {
    const page = renderCompareHtml(improved());

    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(COMPARE_CONTENT_SECURITY_POLICY).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
    );
    expect(page).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${COMPARE_CONTENT_SECURITY_POLICY}">`,
    );
    expect(page.toLowerCase()).not.toContain("<script");
    expect(page).not.toMatch(/\s(src|href)="(https?:)?\/\//);
  });

  it("escapes every untrusted value", () => {
    const report = withCaveats(improved({ description: HOSTILE }));
    const page = renderCompareHtml(report);

    expect(page).not.toContain("<img");
    expect(page).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("shows the line-by-line difference of the tested skill's files", () => {
    const page = renderCompareHtml(improved());

    expect(page).toContain('<span class="file">--- a/SKILL.md</span>');
    expect(page).toContain('<span class="del">-old line &lt;b&gt;</span>');
    expect(page).toContain('<span class="add">+new line &lt;b&gt;</span>');
    expect(page).toContain("1 file changed: 1 modified; 1 unchanged.");
  });

  it("says why the files could not be compared", () => {
    const report = improved();
    const page = renderCompareHtml({
      ...report,
      files: { problem: "the before run's skill snapshot is missing" },
    });

    expect(page).toContain("the before run&#39;s skill snapshot is missing");
    expect(page).not.toContain('class="diff"');
  });

  it("shows a trigger comparison's rates and cases", () => {
    const page = renderCompareHtml(triggerReport());

    expect(page).toContain("Skillforge comparison of two trigger tests");
    expect(page).toContain("<td>Recall</td><td>0%</td><td>100%</td><td>+100 pp</td>");
    expect(page).toMatch(/<td><code>neg<\/code><\/td><td>no<\/td>/);
  });
});
