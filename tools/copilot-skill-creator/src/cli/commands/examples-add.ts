import path from "node:path";
import { parseArgs } from "node:util";
import { addExamples } from "../../skills/add-examples.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { showControls } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { Command } from "../context.ts";

export const EXAMPLES_ADD_HELP = `Usage: skillforge examples add <skill> (--from <examples.json> | --review <run>) [--dry-run] [--json]

Merge examples into the skill's evals/examples.json without changing skill instructions.
--from reads a full examples store; --review uses only saved decisions marked saveAsExample.
Deduplicates by content, refuses conflicting ids/style notes, never truncates text.
Starts no model sessions.

Options:
  --from <file>  A full schemaVersion 1 examples store for this skill.
  --review <run> A run with validated saved verdicts.json (use review load first).
  --dry-run      Fully validate the merge without writing.
  --json         Print added/skipped ids, warnings, total and write result as JSON.
  -h, --help     Show this help.

Exit codes: 0 validated/merged, 2 usage, 3 invalid input, 6 unsafe path.
`;

export const examplesAddCommand: Command = {
  summary: "Add labelled examples from a file or explicitly selected review outputs.",
  async run(args, ctx) {
    const { values, positionals } = usageErrors(() =>
      parseArgs({
        args: [...args],
        options: {
          from: { type: "string" },
          review: { type: "string" },
          "dry-run": { type: "boolean" },
          json: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
        allowPositionals: true,
        strict: true,
      }),
    );
    if (values.help) {
      ctx.io.stdout(EXAMPLES_ADD_HELP);
      return ExitCode.Ok;
    }
    if (
      positionals.length !== 1 ||
      !positionals[0]?.trim() ||
      (values.from === undefined) === (values.review === undefined) ||
      (values.from ?? values.review)?.trim() === ""
    ) {
      throw new SkillforgeError("USAGE", "Give one skill and exactly one of --from or --review.");
    }
    const source =
      values.from !== undefined
        ? { from: path.resolve(ctx.cwd, values.from) }
        : { review: path.resolve(ctx.cwd, values.review ?? "") };
    const result = await addExamples(path.resolve(ctx.cwd, positionals[0]), source, {
      dryRun: values["dry-run"],
    });
    ctx.io.stdout(
      values.json
        ? `${JSON.stringify({ schemaVersion: 1, ...result }, null, 2)}\n`
        : `${result.dryRun ? "Preview" : result.written ? "Saved" : "Unchanged"}: ${showControls(result.file)}\nAdded ${result.added.length}: ${result.added.join(", ") || "none"}\nSkipped ${result.skipped.length}: ${result.skipped.join(", ") || "none"}\nTotal: ${result.total}\n`,
    );
    if (!values.json) {
      for (const warning of result.warnings) ctx.io.stderr(`warning: ${showControls(warning)}\n`);
    }
    return ExitCode.Ok;
  },
};
