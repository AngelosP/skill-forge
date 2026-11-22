import path from "node:path";
import { parseArgs } from "node:util";
import { readBenchmark } from "../../evals/artifacts.ts";
import {
  type AnthropicExportResult,
  checkAnthropicExport,
  exportAnthropicBenchmark,
} from "../../reporting/anthropic-export.ts";
import { finalizeBenchmark } from "../../reporting/benchmark.ts";
import { renderConsole } from "../../reporting/console.ts";
import { ExitCode, errorMessage, SkillforgeError } from "../../utils/errors.ts";
import { oneLine, plural, showControls } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, tally } from "../output.ts";

export const REPORT_HELP = `Usage: skillforge report <run-dir> [options]

Rebuilds benchmark.json, benchmark.md and review.html in a benchmark folder from the trials
recorded there, and prints the summary. It starts no model session, so it also works on a run that
was stopped before it finished. A feedback.json saved from review.html in the folder is checked and
shown again on the page; it never changes a number.

Options:
  --anthropic <dir>  Also export the evaluation in the benchmark layout of Anthropic's
                     skill-creator, which its aggregate_benchmark.py and review viewer read: one
                     folder per eval, configuration and run, and a benchmark.json and benchmark.md.
                     The folder must be new or empty. Runs that were not scored are left out, and
                     the notes in its benchmark.json say which and why.
  --open             Open review.html in the default browser.
  --json             Print the summary as JSON.
  -h, --help         Show this help.

Exit codes: 0 the report was written, 1 the export failed while writing (what it wrote is removed),
2 usage error (also: --anthropic names a file, or the benchmark is a trigger test), 3 the folder is
missing or is not a benchmark, 6 refused because a report file's place is taken by a link or a
folder, or the --anthropic folder is not empty or lies inside the benchmark's recorded trials or
snapshots.
`;

function anthropicText(result: AnthropicExportResult): string {
  const leftOut = result.leftOut.length;
  const lines = [
    "",
    "Anthropic export",
    labelled([
      ["folder", showControls(result.dir)],
      [
        "exported",
        `${plural(result.evals, "eval")}, ${plural(result.runs, "run")} (${result.configurations.join(", ") || "no configuration"})`,
      ],
      [
        "left out",
        leftOut === 0
          ? "nothing"
          : `${plural(leftOut, "run")} that ${leftOut === 1 ? "was" : "were"} not scored; the notes in benchmark.json say why`,
      ],
    ]),
  ];
  if (result.diagnostics.length > 0) {
    lines.push(
      "",
      `Export (${countsText(tally(result.diagnostics))})`,
      ...diagnosticLines(result.diagnostics),
    );
  }
  lines.push(
    "",
    "To review it in Anthropic's viewer, run this in the skill-creator skill's folder:",
    `  python eval-viewer/generate_review.py ${shellPath(showControls(result.dir))} --benchmark ${shellPath(showControls(result.files.json))}`,
  );
  return `${lines.join("\n")}\n`;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        anthropic: { type: "string" },
        open: { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(REPORT_HELP);
    return ExitCode.Ok;
  }
  const [runArg, ...extra] = positionals;
  if (runArg === undefined || extra.length > 0) {
    throw new SkillforgeError(
      "USAGE",
      "Give exactly one benchmark folder: skillforge report <run-dir>.",
    );
  }
  if (values.anthropic?.trim() === "") {
    throw new SkillforgeError("USAGE", "Give the folder to export to: --anthropic <dir>.");
  }

  const runDir = path.resolve(ctx.cwd, runArg);
  const anthropicDir =
    values.anthropic === undefined ? null : path.resolve(ctx.cwd, values.anthropic);
  const loaded = await readBenchmark(runDir);
  // Checked before the reports are rebuilt, so a refused export changes nothing.
  if (anthropicDir !== null) await checkAnthropicExport(loaded, anthropicDir);
  const finalized = await finalizeBenchmark(runDir, { loaded });
  const exported =
    anthropicDir === null ? null : await exportAnthropicBenchmark(loaded, anthropicDir);

  if (values.json) {
    const { files, notes, summary } = finalized;
    const document = {
      schemaVersion: 1,
      runDir: finalized.runDir,
      files,
      notes,
      summary,
      ...(exported === null ? {} : { anthropic: exported }),
    };
    ctx.io.stdout(`${JSON.stringify(document, null, 2)}\n`);
  } else {
    ctx.io.stdout(
      renderConsole(finalized.summary, { notes: finalized.notes, files: finalized.files }),
    );
    if (exported !== null) ctx.io.stdout(anthropicText(exported));
  }

  if (values.open) {
    try {
      await ctx.open(finalized.files.html);
    } catch (error) {
      ctx.io.stderr(
        `warning: could not open the report (${oneLine(errorMessage(error), 300)}). Open ${finalized.files.html} in a browser yourself.\n`,
      );
    }
  }
  return ExitCode.Ok;
}

export const reportCommand: Command = {
  summary: "Rebuild the report of a benchmark folder (JSON, Markdown, HTML) and print its summary.",
  run,
};
