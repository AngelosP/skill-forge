import path from "node:path";
import { parseArgs } from "node:util";
import { CASES_DIR, readBenchmark } from "../../evals/artifacts.ts";
import {
  type Analysis,
  analyzeRecordedBenchmark,
  type CaseFinding,
  countedCaseCauses,
} from "../../improve/analysis.ts";
import type { Diagnostic } from "../../skills/frontmatter.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { oneLine, showControls } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { diagnosticLines, labelled } from "../output.ts";

export const ANALYZE_HELP = `Usage: skillforge analyze <run-dir> [options]

Explains why cases of a benchmark's with-skill arm failed or could not be scored, from the trials
recorded in the folder, and suggests what to do next. It starts no model session and changes
nothing.

Each case that fell short gets one cause, the first of these that fits:
  not-scored         no trial of the case could be scored
  nonactivation      the skill was not used in any failing trial; for a trigger case, the skill
                     should have been used and was not
  false-activation   a trigger case used the skill although it should not have
  permission-tool    every failing trial was refused a command, network or MCP request, or had a
                     tool call fail where the passing trials had none
  style-disagreement a taste check rejected the answer in every failing trial
  flaky              the case both passed and failed with the skill in use
  suspect-evaluator  a check failed in every scored trial of both arms
  needs-judgement    anything else: the fault lies in what the skill says, or in the case
It also reports files that SKILL.md mentions and the skill does not have.

Options:
  --json      Print the analysis as JSON.
  -h, --help  Show this help.

Exit codes: 0 the analysis was printed, 2 usage error, 3 the folder is missing or is not a
benchmark, 6 refused because the folder holds a link where a file belongs.
`;

const MAX_MESSAGES_PER_CHECK = 2;

function findingLines(finding: CaseFinding): string[] {
  const lines = [
    "",
    `${finding.caseId}  ${finding.cause}`,
    `  ${oneLine(finding.explanation, 1200)}`,
    `  Prompt: ${oneLine(finding.prompt, 300)}`,
  ];
  for (const check of finding.failedChecks) {
    const messages = [
      ...new Set(
        finding.evidence.flatMap((e) =>
          e.failedChecks.filter((c) => c.id === check.id).map((c) => c.message),
        ),
      ),
    ].slice(0, MAX_MESSAGES_PER_CHECK);
    for (const message of messages) lines.push(`  ${check.id}: ${oneLine(message, 300)}`);
  }
  lines.push(`  Trials: ${CASES_DIR}/${finding.caseId}/with_skill/`);
  return lines;
}

const SUGGESTION_COMMAND: Record<Analysis["suggestions"][number]["action"], string> = {
  "optimize-description": "optimize description",
  improve: "improve",
  "review-checks": "review the checks",
  rerun: "run again",
};

function analysisText(analysis: Analysis, runDir: string): string {
  const failing = analysis.findings.length;
  const causes = countedCaseCauses(analysis)
    .map((cause) => `${cause} ${analysis.counts[cause]}`)
    .join(", ");
  const rows: [string, string][] = [
    ["folder", showControls(runDir)],
    ["cases", `${analysis.cases} (${analysis.passing.length} passing, ${failing} falling short)`],
  ];
  if (causes !== "") rows.push(["causes", causes]);
  if (analysis.activationMode === "forced") {
    rows.push(["activation", "forced: the skill was injected into every trial"]);
  }
  const lines = [
    `Analysis of benchmark ${analysis.benchmarkId}: ${analysis.skill} (${analysis.benchmarkKind === "trigger" ? "trigger test" : "evaluation"})`,
    labelled(rows),
  ];
  if (failing === 0) {
    lines.push(
      "",
      analysis.cases === 0
        ? "No with-skill trial is on record."
        : "Every case passed in every scored trial.",
    );
  }
  for (const finding of analysis.findings) lines.push(...findingLines(finding));
  if (analysis.skillFindings.length > 0) {
    const diagnostics: Diagnostic[] = analysis.skillFindings.map((f) => ({
      severity: f.severity,
      code: f.code,
      message: f.message,
      ...(f.file === null ? {} : { file: f.file }),
      ...(f.line === null ? {} : { line: f.line }),
    }));
    lines.push("", "Skill", ...diagnosticLines(diagnostics));
  }
  if (analysis.suggestions.length > 0) {
    lines.push("", "Next steps");
    for (const s of analysis.suggestions) {
      const which = s.cases.length > 0 ? ` (${s.cases.join(", ")})` : "";
      lines.push(`  ${SUGGESTION_COMMAND[s.action]}${which}: ${oneLine(s.text, 600)}`);
    }
  }
  if (analysis.notes.length > 0) {
    lines.push("", "Notes", ...analysis.notes.map((note) => `  ${oneLine(note, 600)}`));
  }
  return `${lines.join("\n")}\n`;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(ANALYZE_HELP);
    return ExitCode.Ok;
  }
  const [runArg, ...extra] = positionals;
  if (runArg === undefined || extra.length > 0) {
    throw new SkillforgeError(
      "USAGE",
      "Give exactly one benchmark folder: skillforge analyze <run-dir>.",
    );
  }

  const runDir = path.resolve(ctx.cwd, runArg);
  const loaded = await readBenchmark(runDir);
  const analysis = await analyzeRecordedBenchmark(loaded);

  ctx.io.stdout(
    values.json ? `${JSON.stringify(analysis, null, 2)}\n` : analysisText(analysis, loaded.dir),
  );
  return ExitCode.Ok;
}

export const analyzeCommand: Command = {
  summary: "Explain why a benchmark's cases failed and suggest the next step (starts no session).",
  run,
};
