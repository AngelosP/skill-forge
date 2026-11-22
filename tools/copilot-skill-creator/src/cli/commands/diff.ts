import path from "node:path";
import { parseArgs } from "node:util";
import { diffTrees } from "../../skills/diff.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { DEFAULT_PATCH_LINES, diffJson, diffTextLines } from "../diff-output.ts";
import { parseWhole } from "../options.ts";
import { labelled } from "../output.ts";

export const DIFF_HELP = `Usage: skillforge diff <before> <after> [options]

Compares two skill folders file by file, evals/ included, and prints what changed: a line per file
and a unified diff of the text files. Use it to review a candidate from "skillforge edit", or a
snapshot against the current folder. It writes nothing and costs no premium requests.

Options:
${labelled([
  ["--stat", "List the changed files only, without the line-by-line diff."],
  ["--max-lines <n>", `Lines of the diff to print. Default ${DEFAULT_PATCH_LINES}.`],
  ["--json", "Print the whole comparison as JSON."],
  ["-h, --help", "Show this help."],
])}

Text from the files is shown with control characters made visible. Files that are not UTF-8 text,
or larger than 256 KiB, are named but not compared line by line.

Exit codes: 0 compared (whether or not anything differs), 2 usage error, 3 a folder does not
exist, 6 a folder holds a link (symlink or junction), which is refused.
`;

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        stat: { type: "boolean" },
        "max-lines": { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(DIFF_HELP);
    return ExitCode.Ok;
  }
  const [beforeArg, afterArg, ...extra] = positionals;
  if (beforeArg === undefined || afterArg === undefined || extra.length > 0) {
    throw new SkillforgeError(
      "USAGE",
      "Give exactly two folders: skillforge diff <before> <after>.",
    );
  }
  const maxLines = parseWhole("--max-lines", values["max-lines"], DEFAULT_PATCH_LINES);
  const diff = await diffTrees(path.resolve(ctx.cwd, beforeArg), path.resolve(ctx.cwd, afterArg));

  if (values.json) {
    ctx.io.stdout(
      `${JSON.stringify({ schemaVersion: 1, command: "diff", ...diffJson(diff) }, null, 2)}\n`,
    );
    return ExitCode.Ok;
  }
  const lines = [
    "skillforge diff",
    "",
    `Before: ${diff.before}`,
    `After:  ${diff.after}`,
    "",
    ...diffTextLines(diff, {
      patch: values.stat !== true,
      maxLines,
      more: "Pass a larger --max-lines, or --json, to see everything.",
    }),
  ];
  ctx.io.stdout(`${lines.join("\n")}\n`);
  return ExitCode.Ok;
}

export const diffCommand: Command = {
  summary: "Show what differs between two skill folders. No model sessions are used.",
  run,
};
