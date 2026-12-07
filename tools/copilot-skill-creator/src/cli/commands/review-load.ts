import path from "node:path";
import { parseArgs } from "node:util";
import { loadVerdicts } from "../../reporting/verdicts.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { showControls } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { Command } from "../context.ts";

export const REVIEW_LOAD_HELP = `Usage: skillforge review load <run> --from <verdicts.json> [--dry-run] [--json]

Validate per-output decisions and save canonical verdicts.json beside the run.
Missing decisions remain pending. Wrong bindings, unknown outputs and changed answer digests
are rejected. The recorded grading files and feedback.json are never changed. In a run judged by
human taste review, the saved verdicts decide its taste results when the report is rebuilt, so
run skillforge report <run> next. Starts no model sessions.

Options:
  --from <file>  Required verdicts.json downloaded from the review page.
  --dry-run      Fully validate without writing.
  --json         Print the record, pending count, completeness and write result as JSON.
  -h, --help     Show this help.

Exit codes: 0 validated, 2 usage, 3 invalid record, 6 unsafe path.
`;

export const reviewLoadCommand: Command = {
  summary: "Validate and save per-output human verdicts without changing grades.",
  async run(args, ctx) {
    const { values, positionals } = usageErrors(() =>
      parseArgs({
        args: [...args],
        options: {
          from: { type: "string" },
          "dry-run": { type: "boolean" },
          json: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
        allowPositionals: true,
        strict: true,
      }),
    );
    if (values.help) {
      ctx.io.stdout(REVIEW_LOAD_HELP);
      return ExitCode.Ok;
    }
    if (positionals.length !== 1 || !positionals[0]?.trim() || !values.from?.trim()) {
      throw new SkillforgeError("USAGE", "Give one run and --from <verdicts.json>.");
    }
    const result = await loadVerdicts(
      path.resolve(ctx.cwd, positionals[0]),
      path.resolve(ctx.cwd, values.from),
      { dryRun: values["dry-run"] },
    );
    ctx.io.stdout(
      values.json
        ? `${JSON.stringify({ schemaVersion: 1, ...result }, null, 2)}\n`
        : `${result.dryRun ? "Validated (dry run)" : result.written ? "Saved" : "Unchanged"}: ${showControls(result.file)}\n${result.record.outputs.length - result.pending} decided; ${result.pending} pending; ${result.complete ? "complete" : "in progress"}.\n${result.dryRun ? "" : `Next: skillforge report ${showControls(positionals[0] ?? "")} rebuilds the report with these verdicts.\n`}`,
    );
    return ExitCode.Ok;
  },
};
