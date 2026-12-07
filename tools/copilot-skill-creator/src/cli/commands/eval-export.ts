import { lstat, mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { type LoadedSuite, loadSuite } from "../../evals/suite.ts";
import {
  type AnthropicExport,
  anthropicJson,
  nativeToAnthropic,
  SUITE_FILE_NAME,
  SUITE_FOLDER,
} from "../../interop/anthropic.ts";
import { type LoadedSkill, loadSkill } from "../../skills/repository.ts";
import { isToolSidePath } from "../../skills/validator.ts";
import { ExitCode, errorMessage, SkillforgeError } from "../../utils/errors.ts";
import { canonicalize, isInside, toPosix } from "../../utils/paths.ts";
import { plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { countsText, diagnosticLines, labelled, tally } from "../output.ts";

/** Anthropic's file names: evals.json in a skill's evals/ folder, and the eval set its review page saves. */
const EVALS_NAME = "evals.json";
const EVAL_SET_NAME = "eval_set.json";

export const EVAL_EXPORT_HELP = `Usage: skillforge eval export <skilldir> --out <dir> [options]

Writes a skillforge suite in the formats of Anthropic's skill-creator. The suite is not changed.

  - Execution cases become <dir>/${EVALS_NAME}. A case named eval-<n> keeps its number; any other
    is numbered after the highest. The case's description becomes expected_output, and the files
    of its fixture become the eval's files, named relative to the skill folder.
  - Every check but a taste check becomes an expectation. A rubric criterion is copied as it is.
    Each expected artifact, and each check that skillforge decides by reading a file, is written as
    a statement that Anthropic's grader judges by reading the outputs.
  - Taste checks are left out, with a warning naming each one, since Anthropic's formats have no
    place for them. A case whose only check is a taste check is refused.
  - The "Input files:" line that "skillforge eval import" adds to a prompt is taken off again.
  - Trigger cases become <dir>/${EVAL_SET_NAME}, the trigger eval set that Anthropic's description
    optimizer reads with --eval-set.
  - What the formats have no place for (the suite's id and description, tags, and the descriptions
    and fixtures of trigger cases) is left out, with a warning.

The suite is <skilldir>/${SUITE_FOLDER}/${SUITE_FILE_NAME} unless --suite names another. The export
never replaces a file: if either file is already in <dir>, nothing is written.

Options:
${labelled([
  [
    "--out <dir>",
    `The folder to write to; it is made if needed. Inside the skill folder it must be under ${SUITE_FOLDER}/, because the model reads everything else there.`,
  ],
  ["--suite <file>", "The suite to export."],
  ["--dry-run", "Show what the export would write, and exit. Nothing is written."],
  ["--json", "Print the result as JSON on stdout."],
  ["-h, --help", "Show this help."],
])}

No model session starts.

Exit codes: 0 exported, 1 the export failed while writing (what it wrote is removed), 2 usage
error, 3 the skill or the suite is invalid, 6 refused by a safety policy (a file the export would
write is already there, or --out is inside the skill folder but outside ${SUITE_FOLDER}/).
`;

const OPTIONS = {
  out: { type: "string" },
  suite: { type: "string" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

async function isFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null))?.isFile() === true;
}

/** The files of each execution case's fixture, by case id, relative to the skill folder. */
async function fixtureFiles(
  loaded: LoadedSuite,
  skill: LoadedSkill,
): Promise<Map<string, string[]>> {
  const base = await canonicalize(skill.dir);
  const files = new Map<string, string[]>();
  for (const testCase of loaded.executionCases) {
    const fixture = loaded.fixtureOf(testCase);
    if (fixture === null) continue;
    const absolute = (await stat(fixture.path)).isDirectory()
      ? fixture.files.map((file) => path.join(fixture.path, file.relativePath))
      : [fixture.path];
    files.set(
      testCase.id,
      absolute.map((file) => toPosix(path.relative(base, file))),
    );
  }
  return files;
}

/** Refuses a folder the model would read: inside the skill but outside evals/. */
async function checkOut(skill: LoadedSkill, out: string): Promise<void> {
  const info = await stat(out).catch(() => null);
  if (info !== null && !info.isDirectory()) throw usage(`--out ${out} is not a folder.`);
  const base = await canonicalize(skill.dir);
  const real = await canonicalize(out);
  if (isInside(base, real) && !isToolSidePath(toPosix(path.relative(base, real)))) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `Refusing to export into ${out}: it is inside the skill folder but outside ${SUITE_FOLDER}/, so every benchmark would show the expectations to the model they grade. Choose a folder outside the skill, or one under ${path.join(skill.dir, SUITE_FOLDER)}.`,
    );
  }
}

interface Output {
  file: string;
  text: string;
}

function outputsOf(result: AnthropicExport, out: string): Output[] {
  const outputs: Output[] = [];
  if (result.evals !== null) {
    outputs.push({ file: path.join(out, EVALS_NAME), text: anthropicJson(result.evals) });
  }
  if (result.triggerSet !== null) {
    outputs.push({ file: path.join(out, EVAL_SET_NAME), text: anthropicJson(result.triggerSet) });
  }
  return outputs;
}

/** Checks every file before writing any, so a refusal leaves nothing half written. */
async function checkOutputs(outputs: readonly Output[]): Promise<void> {
  for (const { file } of outputs) {
    const there = await lstat(file).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (there) {
      throw new SkillforgeError(
        "ARTIFACT_EXISTS",
        `${file} already exists, and an export never replaces a file. Nothing was written: choose another --out folder, or move the file away first.`,
      );
    }
  }
}

/** Writes the files; if one fails, the files and folders written before it are removed again. */
async function write(out: string, outputs: readonly Output[]): Promise<void> {
  const made = await mkdir(out, { recursive: true });
  const written: string[] = [];
  try {
    for (const output of outputs) {
      await writeFile(output.file, output.text, { flag: "wx" });
      written.push(output.file);
    }
  } catch (error) {
    const left: string[] = [];
    for (const file of written) await rm(file, { force: true }).catch(() => left.push(file));
    if (made !== undefined) {
      await rm(made, { recursive: true, force: true }).catch(() => left.push(made));
    }
    const after =
      left.length === 0
        ? "Everything it wrote was removed again."
        : `These could not be removed: ${left.join(", ")}`;
    throw new Error(`The export failed: ${errorMessage(error)}. ${after}`, { cause: error });
  }
}

interface ExportCounts {
  evals: number;
  expectations: number;
  queries: number;
  shouldTrigger: number;
  shouldNotTrigger: number;
}

function countsOf(result: AnthropicExport): ExportCounts {
  const evals = result.evals?.evals ?? [];
  const queries = result.triggerSet ?? [];
  const shouldTrigger = queries.filter((query) => query.should_trigger).length;
  return {
    evals: evals.length,
    expectations: evals.reduce((sum, item) => sum + item.expectations.length, 0),
    queries: queries.length,
    shouldTrigger,
    shouldNotTrigger: queries.length - shouldTrigger,
  };
}

interface Outcome {
  dryRun: boolean;
  skill: LoadedSkill;
  suiteFile: string;
  out: string;
  result: AnthropicExport;
}

const evalsFile = (outcome: Outcome): string | null =>
  outcome.result.evals === null ? null : path.join(outcome.out, EVALS_NAME);

const evalSetFile = (outcome: Outcome): string | null =>
  outcome.result.triggerSet === null ? null : path.join(outcome.out, EVAL_SET_NAME);

function printJson(outcome: Outcome, ctx: CliContext): void {
  ctx.io.stdout(
    `${JSON.stringify(
      {
        schemaVersion: 1,
        command: "eval export",
        exitCode: ExitCode.Ok,
        dryRun: outcome.dryRun,
        name: outcome.skill.name,
        skillDir: outcome.skill.dir,
        suiteFile: outcome.suiteFile,
        out: outcome.out,
        files: { evals: evalsFile(outcome), evalSet: evalSetFile(outcome) },
        counts: countsOf(outcome.result),
        diagnostics: outcome.result.diagnostics,
      },
      null,
      2,
    )}\n`,
  );
}

function printText(outcome: Outcome, ctx: CliContext): void {
  const { result, skill, dryRun } = outcome;
  const counts = countsOf(result);
  const evals = evalsFile(outcome);
  const evalSet = evalSetFile(outcome);
  const lines = [
    `skillforge eval export${dryRun ? " (dry run)" : ""}`,
    "",
    `${dryRun ? "Would export" : "Exported"} the suite of "${skill.name}" to Anthropic's formats`,
    labelled([
      ["Skill", `${skill.name} (${skill.dir})`],
      ["Suite", outcome.suiteFile],
      [
        "Evals",
        evals === null
          ? "none: the suite has no execution cases"
          : `${evals}: ${plural(counts.evals, "eval")} (${plural(counts.expectations, "expectation")})`,
      ],
      [
        "Eval set",
        evalSet === null
          ? "none: the suite has no trigger cases"
          : `${evalSet}: ${plural(counts.queries, "query", "queries")} (${counts.shouldTrigger} should trigger, ${counts.shouldNotTrigger} should not)`,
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
  if (dryRun) {
    lines.push("", "Nothing was written. Run again without --dry-run to export.");
    ctx.io.stdout(`${lines.join("\n")}\n`);
    return;
  }
  const notes: string[] = [];
  if (evals !== null) {
    notes.push(
      `Anthropic's skill-creator reads ${EVALS_NAME} from the skill's ${SUITE_FOLDER}/ folder, where skillforge keeps its own suite, and names input files relative to the skill folder.`,
    );
  }
  if (evalSet !== null) {
    notes.push(`Anthropic's description optimizer takes the eval set as --eval-set ${evalSet}.`);
  }
  lines.push("", "Notes", ...notes.map((note) => `  - ${note}`));
  ctx.io.stdout(`${lines.join("\n")}\n`);
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true }),
  );
  if (values.help) {
    ctx.io.stdout(EVAL_EXPORT_HELP);
    return ExitCode.Ok;
  }
  const [skillArg, ...extra] = positionals;
  if (skillArg === undefined || extra.length > 0) {
    throw usage(
      'Give exactly one skill folder: skillforge eval export <skilldir> --out <dir>. Run "skillforge eval export --help" for the options.',
    );
  }
  if (values.out === undefined) {
    throw usage(
      "Give the folder to write Anthropic's files to: skillforge eval export <skilldir> --out <dir>.",
    );
  }
  const dryRun = values["dry-run"] === true;
  const skill = await loadSkill(path.resolve(ctx.cwd, skillArg));
  const out = path.resolve(ctx.cwd, values.out);
  const defaultSuite = path.join(skill.dir, SUITE_FOLDER, SUITE_FILE_NAME);
  if (values.suite === undefined && !(await isFile(defaultSuite))) {
    throw usage(`No suite was given, and there is none at ${defaultSuite}. Pass --suite <file>.`);
  }
  const suiteFile = values.suite === undefined ? defaultSuite : path.resolve(ctx.cwd, values.suite);
  const loaded = await loadSuite(suiteFile, {
    skillName: skill.name,
    skillDir: skill.dir,
    allowTaste: true,
  });
  await checkOut(skill, out);

  const files = await fixtureFiles(loaded, skill);
  const result = nativeToAnthropic(loaded.suite, (testCase) => files.get(testCase.id) ?? []);
  const outputs = outputsOf(result, out);
  await checkOutputs(outputs);
  if (!dryRun) await write(out, outputs);

  const outcome: Outcome = { dryRun, skill, suiteFile, out, result };
  if (values.json) printJson(outcome, ctx);
  else printText(outcome, ctx);
  return ExitCode.Ok;
}

export const evalExportCommand: Command = {
  summary: "Write a suite in the eval formats of Anthropic's skill-creator.",
  run,
};
