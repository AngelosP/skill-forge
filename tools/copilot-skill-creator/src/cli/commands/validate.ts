import { stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { EXAMPLES_PATH, validateExamplesFile } from "../../evals/examples.ts";
import { validateSuiteFile } from "../../evals/suite.ts";
import { validateSkillDir } from "../../skills/validator.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { countsText, diagnosticLines, OK_MARKER, tally } from "../output.ts";

export const VALIDATE_HELP = `Usage: skillforge validate <skilldir> [options]

Checks a skill folder against the Agent Skills format and, when it has one, its evaluation suite.
It also checks evals/examples.json when present.
It sends no prompt, so it costs no premium requests.

Options:
  --suite <file>   The suite to check. Default: <skilldir>/evals/evals.json, when that file exists.
  --strict         Treat warnings as failures.
  --json           Print the result as JSON.
  -h, --help       Show this help.

Exit codes: 0 valid, 2 usage error, 3 invalid skill, suite, or examples store (or warnings with --strict).
`;

async function isFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null))?.isFile() === true;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        suite: { type: "string" },
        strict: { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(VALIDATE_HELP);
    return ExitCode.Ok;
  }
  const [skillArg, ...extra] = positionals;
  if (skillArg === undefined || extra.length > 0) {
    throw new SkillforgeError(
      "USAGE",
      "Give exactly one skill folder: skillforge validate <skilldir>.",
    );
  }

  const skill = await validateSkillDir(path.resolve(ctx.cwd, skillArg));
  const given = values.suite !== undefined;
  const suiteFile = given
    ? path.resolve(ctx.cwd, values.suite ?? "")
    : path.join(skill.path, "evals", "evals.json");
  const suite =
    given || (await isFile(suiteFile))
      ? await validateSuiteFile(suiteFile, {
          skillDir: skill.path,
          allowTaste: true,
          ...(skill.skill ? { skillName: skill.skill.name } : {}),
        })
      : null;

  const examples = await validateExamplesFile(skill.path);
  const counts = tally([
    ...skill.diagnostics,
    ...(suite?.diagnostics ?? []),
    ...(examples?.diagnostics ?? []),
  ]);
  const strict = values.strict === true;
  const ok = counts.errors === 0 && !(strict && counts.warnings > 0);

  if (values.json) {
    const loaded = suite?.loaded ?? null;
    const result = {
      schemaVersion: 1,
      ok,
      strict,
      counts,
      skill: {
        path: skill.path,
        ok: skill.ok,
        name: skill.skill?.name ?? null,
        description: skill.skill?.description ?? null,
        stats: skill.stats,
        diagnostics: skill.diagnostics,
      },
      suite:
        suite === null
          ? null
          : {
              file: suite.file,
              ok: suite.ok,
              id: loaded?.id ?? null,
              cases: loaded
                ? { trigger: loaded.triggerCases.length, execution: loaded.executionCases.length }
                : null,
              diagnostics: suite.diagnostics,
            },
      ...(examples === null
        ? {}
        : {
            examples: { file: examples.file, ok: examples.ok, diagnostics: examples.diagnostics },
          }),
    };
    ctx.io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    return ok ? ExitCode.Ok : ExitCode.Invalid;
  }

  const lines = ["skillforge validate", "", `Skill: ${skill.path}`];
  if (skill.ok && skill.skill) {
    lines.push(
      `  ${OK_MARKER} "${oneLine(skill.skill.name, 80)}" is a valid skill (${plural(skill.stats.files, "file")})`,
    );
  }
  lines.push(...diagnosticLines(skill.diagnostics));
  if (suite !== null) {
    lines.push(`Suite: ${suite.file}`);
    if (suite.loaded) {
      lines.push(
        `  ${OK_MARKER} "${oneLine(suite.loaded.id, 80)}" is a valid suite (${plural(suite.loaded.triggerCases.length, "trigger case")}, ${plural(suite.loaded.executionCases.length, "execution case")})`,
      );
    }
    lines.push(...diagnosticLines(suite.diagnostics, suite.file));
  }
  if (examples !== null) {
    lines.push(`Examples: ${examples.file}`);
    if (examples.loaded) {
      lines.push(
        `  ${OK_MARKER} Valid examples store (${plural(examples.loaded.store.examples.length, "example")})`,
      );
    }
    lines.push(...diagnosticLines(examples.diagnostics, EXAMPLES_PATH));
  }
  lines.push("");
  if (ok) {
    const advice = counts.warnings > 0 ? " Pass --strict to treat warnings as failures." : "";
    lines.push(`Valid (${countsText(counts)}).${advice}`);
  } else if (counts.errors === 0) {
    lines.push(`Not valid under --strict (${countsText(counts)}).`);
  } else {
    lines.push(`Not valid (${countsText(counts)}).`);
  }
  ctx.io.stdout(`${lines.join("\n")}\n`);
  return ok ? ExitCode.Ok : ExitCode.Invalid;
}

export const validateCommand: Command = {
  summary: "Check a skill folder and its evaluation suite. No model sessions are used.",
  run,
};
