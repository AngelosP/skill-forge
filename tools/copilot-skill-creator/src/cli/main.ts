import { ExitCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { redactText } from "../utils/redact.ts";
import { analyzeCommand } from "./commands/analyze.ts";
import { applyCommand } from "./commands/apply.ts";
import { certaintyCommand } from "./commands/certainty.ts";
import { compareCommand } from "./commands/compare.ts";
import { createCommand } from "./commands/create.ts";
import { diffCommand } from "./commands/diff.ts";
import { doctorCommand } from "./commands/doctor.ts";
import { editCommand } from "./commands/edit.ts";
import { evalRunCommand } from "./commands/eval.ts";
import { evalExportCommand } from "./commands/eval-export.ts";
import { evalGenerateCommand } from "./commands/eval-generate.ts";
import { evalImportCommand } from "./commands/eval-import.ts";
import { examplesAddCommand } from "./commands/examples-add.ts";
import { importCommand } from "./commands/import.ts";
import { improveCommand } from "./commands/improve.ts";
import { installCommand } from "./commands/install.ts";
import { optimizeDescriptionCommand } from "./commands/optimize.ts";
import { packageCommand } from "./commands/package.ts";
import { reportCommand } from "./commands/report.ts";
import { reviewLoadCommand } from "./commands/review-load.ts";
import { snapshotCreateCommand, snapshotListCommand } from "./commands/snapshot.ts";
import { triggerTestCommand } from "./commands/trigger.ts";
import { validateCommand } from "./commands/validate.ts";
import type { CliContext, Command } from "./context.ts";

/** A key with two words, such as "trigger test", is a command that sits under a group name. */
const COMMANDS: ReadonlyMap<string, Command> = new Map([
  ["doctor", doctorCommand],
  ["validate", validateCommand],
  ["create", createCommand],
  ["import", importCommand],
  ["edit", editCommand],
  ["diff", diffCommand],
  ["apply", applyCommand],
  ["snapshot create", snapshotCreateCommand],
  ["snapshot list", snapshotListCommand],
  ["trigger test", triggerTestCommand],
  ["eval run", evalRunCommand],
  ["eval certainty", certaintyCommand],
  ["eval generate", evalGenerateCommand],
  ["eval import", evalImportCommand],
  ["eval export", evalExportCommand],
  ["optimize description", optimizeDescriptionCommand],
  ["improve", improveCommand],
  ["report", reportCommand],
  ["review load", reviewLoadCommand],
  ["examples add", examplesAddCommand],
  ["analyze", analyzeCommand],
  ["compare", compareCommand],
  ["package", packageCommand],
  ["install", installCommand],
]);

function listCommands(keys: readonly string[]): string {
  const width = Math.max(...keys.map((key) => key.length));
  return keys
    .map((key) => `  ${key.padEnd(width)}  ${COMMANDS.get(key)?.summary ?? ""}`)
    .join("\n");
}

function topLevelHelp(): string {
  const commands = listCommands([...COMMANDS.keys()]);
  return `skillforge: author, test and evaluate Copilot skills.

Usage: skillforge <command> [options]

Commands:
${commands}

Options:
  -h, --help       Show help. Use "skillforge <command> --help" for a command's options.
  -v, --version    Show the version.

Exit codes: ${ExitCode.Ok} ok, ${ExitCode.Failure} unexpected error, ${ExitCode.Usage} usage error, ${ExitCode.Invalid} invalid skill or suite,
${ExitCode.Environment} environment cannot run live sessions, ${ExitCode.Incomplete} incomplete (invalid or blocked trials, or something left behind), ${ExitCode.Refused} refused by a safety policy.
`;
}

/** Finds the command a command line names, and the arguments that are left for it. */
function findCommand(
  argv: readonly string[],
): { command: Command; rest: readonly string[] } | null {
  const [first, second] = argv;
  if (first === undefined) return null;
  if (second !== undefined) {
    const grouped = COMMANDS.get(`${first} ${second}`);
    if (grouped) return { command: grouped, rest: argv.slice(2) };
  }
  const single = COMMANDS.get(first);
  return single ? { command: single, rest: argv.slice(1) } : null;
}

function groupHelp(group: string, keys: readonly string[]): string {
  return `Usage: skillforge ${group} <command> [options]

Commands:
${listCommands(keys)}

Run "skillforge ${keys[0] ?? group} --help" for a command's options.
`;
}

/** Runs one command line and returns the process exit code. It never throws. */
export async function main(argv: readonly string[], ctx: CliContext): Promise<number> {
  const [name, ...rest] = argv;
  try {
    if (name === undefined) {
      ctx.io.stderr(topLevelHelp());
      return ExitCode.Usage;
    }
    if (name === "--help" || name === "-h") {
      ctx.io.stdout(topLevelHelp());
      return ExitCode.Ok;
    }
    if (name === "--version" || name === "-v") {
      ctx.io.stdout(`${ctx.version}\n`);
      return ExitCode.Ok;
    }
    const found = findCommand(argv);
    if (found) return await found.command.run(found.rest, ctx);

    const group = [...COMMANDS.keys()].filter((key) => key.startsWith(`${name} `));
    if (group.length > 0) {
      const [next] = rest;
      if (next === undefined) {
        ctx.io.stderr(groupHelp(name, group));
        return ExitCode.Usage;
      }
      if (next === "--help" || next === "-h") {
        ctx.io.stdout(groupHelp(name, group));
        return ExitCode.Ok;
      }
      throw new SkillforgeError(
        "USAGE",
        `Unknown command "${name} ${next}". Run "skillforge ${name} --help" to list the "${name}" commands.`,
      );
    }
    throw new SkillforgeError(
      "USAGE",
      `Unknown command "${name}". Run "skillforge --help" to list the commands.`,
    );
  } catch (error) {
    ctx.io.stderr(`skillforge: ${redactText(errorMessage(error))}\n`);
    return error instanceof SkillforgeError ? error.exitCode : ExitCode.Failure;
  }
}
