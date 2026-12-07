import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { MAX_SUITE_BYTES, type SuiteValidation, validateSuiteFile } from "../../evals/suite.ts";
import {
  ANTHROPIC_EVALS_NAME,
  anthropicToNative,
  type NativeImport,
  SUITE_FILE_NAME,
  SUITE_FOLDER,
} from "../../interop/anthropic.ts";
import { rubricCriteriaOf, type Suite, tasteChecksOf } from "../../schemas/suite.ts";
import type { Diagnostic } from "../../skills/frontmatter.ts";
import { type LoadedSkill, loadSkill } from "../../skills/repository.ts";
import { isToolSidePath } from "../../skills/validator.ts";
import { ExitCode, errorMessage, SkillforgeError } from "../../utils/errors.ts";
import { readTextLimited } from "../../utils/fs-safe.ts";
import { canonicalize, isInside, resolveInside, samePath, toPosix } from "../../utils/paths.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, OK_MARKER, tally } from "../output.ts";

export const EVAL_IMPORT_HELP = `Usage: skillforge eval import <skilldir> [options]

Turns the eval files of Anthropic's skill-creator into a skillforge suite: its evals/evals.json,
and the trigger eval set its description optimizer reads. Nothing is guessed: an eval that cannot
be carried over faithfully stops the import, or is left out with a warning.

  - Each eval becomes an execution case, eval-<id>. Each of its expectations becomes a rubric
    criterion, which a separate model session judges after every run, and expected_output becomes
    the case's description. An eval with no expectations is left out, because a case needs a check.
  - A run sees only the prompt, so the prompt of an eval with input files gains an "Input files:"
    line that names them. One input file under evals/ is used where it is; other input files are
    copied into evals/fixtures/eval-<id>/.
  - Each query of the trigger eval set becomes a trigger case, trigger-<n>.

By default the import reads <skilldir>/evals/evals.json, moves it aside to
evals/${ANTHROPIC_EVALS_NAME} and writes the suite in its place, where the benchmark commands look.
It never replaces a file or writes into a folder that is already there, and if a step fails,
everything it wrote is removed again.

Options:
${labelled([
  [
    "--from <file>",
    "Anthropic's evals.json somewhere else. It is left where it is, and the suite is written to <skilldir>/evals/evals.json, which must not exist yet. Input files are still named relative to the skill folder.",
  ],
  [
    "--trigger-set <file>",
    'A trigger eval set: a JSON list of {"query", "should_trigger"}. With no evals.json, the suite has trigger cases only.',
  ],
  ["--dry-run", "Show what the import would write, and exit. Nothing is written."],
  ["--json", "Print the result as JSON on stdout."],
  ["-h, --help", "Show this help."],
])}

No model session starts. Running the suite does: "skillforge eval run" grades each rubric criterion
with a model session, which counts against your Copilot premium requests.

Exit codes: 0 imported, 1 the import failed while writing (what it wrote is removed), 2 usage error,
3 the skill or the files are invalid, or an input file is missing (nothing was written), or the
suite it wrote does not validate, 6 refused by a safety policy (a file or folder the import would
write is already there, or a link leads out of the skill).
`;

const OPTIONS = {
  from: { type: "string" },
  "trigger-set": { type: "string" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

interface Places {
  suiteDir: string;
  suiteFile: string;
  movedFile: string;
}

interface Source {
  /** Anthropic's evals.json, or null for a trigger eval set alone. */
  file: string | null;
  raw?: unknown;
  /** True when the file is the skill's evals/evals.json, which the suite replaces. */
  move: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isSkillforgeSuite = (raw: unknown): boolean => isRecord(raw) && "schemaVersion" in raw;

async function existing(file: string) {
  return lstat(file).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
}

async function readJson(file: string): Promise<unknown> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new SkillforgeError("NOT_FOUND", `File not found: ${file}`);
  const { text, bytes, truncated } = await readTextLimited(file, MAX_SUITE_BYTES);
  if (truncated) {
    throw new SkillforgeError(
      "INVALID_SUITE",
      `${file} is ${bytes} bytes; the limit is ${MAX_SUITE_BYTES}.`,
    );
  }
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    throw new SkillforgeError("INVALID_SUITE", `${file} is not valid JSON: ${errorMessage(error)}`);
  }
}

/**
 * Reads Anthropic's evals.json: the skill's own, which the suite replaces, or the one --from names,
 * which stays where it is. A skillforge suite in the skill's place is never replaced.
 */
async function chooseSource(
  places: Places,
  from: string | null,
  hasTriggerSet: boolean,
): Promise<Source> {
  const atSuite = await existing(places.suiteFile);
  if (from !== null && !samePath(from, places.suiteFile)) {
    if (atSuite) {
      throw new SkillforgeError(
        "ARTIFACT_EXISTS",
        `${places.suiteFile} already exists, and the import writes the suite there; it never replaces a file. If that file is Anthropic's evals.json, import it without --from; otherwise move it away first.`,
      );
    }
    const raw = await readJson(from);
    if (isSkillforgeSuite(raw)) {
      throw new SkillforgeError(
        "INVALID_SUITE",
        `${from} is a skillforge suite already, not Anthropic's evals.json, so there is nothing to import.`,
      );
    }
    return { file: from, raw, move: false };
  }
  if (!atSuite) {
    if (from !== null) throw new SkillforgeError("NOT_FOUND", `File not found: ${from}`);
    if (hasTriggerSet) return { file: null, move: false };
    throw new SkillforgeError(
      "NOT_FOUND",
      `There is no ${places.suiteFile}. Name Anthropic's evals.json with --from <file>, or a trigger eval set with --trigger-set <file>.`,
    );
  }
  if (!atSuite.isFile()) {
    throw new SkillforgeError(
      "LINK_REFUSED",
      `Refusing to import ${places.suiteFile}: it is a link or a folder, not a regular file.`,
    );
  }
  const raw = await readJson(places.suiteFile);
  if (isSkillforgeSuite(raw)) {
    throw new SkillforgeError(
      "ARTIFACT_EXISTS",
      `${places.suiteFile} is already a skillforge suite, so there is nothing to import there, and an import never replaces a suite.`,
    );
  }
  return { file: places.suiteFile, raw, move: true };
}

/** A file the import reads but leaves inside the skill and outside evals/ is shown to the model. */
async function visibilityWarnings(skill: LoadedSkill, files: readonly string[]) {
  const diagnostics: Diagnostic[] = [];
  const base = await canonicalize(skill.dir);
  for (const file of files) {
    const real = await canonicalize(file);
    if (!isInside(base, real) || isToolSidePath(toPosix(path.relative(base, real)))) continue;
    diagnostics.push({
      severity: "warning",
      code: "ANTHROPIC_SOURCE_VISIBLE",
      message: `${file} is inside the skill folder but outside evals/, so every benchmark shows it, expectations and all, to the model it grades`,
      file,
      hint: `Move it under ${path.join(skill.dir, SUITE_FOLDER)}, or out of the skill folder.`,
    });
  }
  return diagnostics;
}

interface Copy {
  from: string;
  to: string;
}

/** Resolves a path the eval names, refusing a link that leads out of `base`. */
async function inside(base: string, relative: string, named: string): Promise<string> {
  try {
    return await resolveInside(base, relative);
  } catch (error) {
    if (error instanceof SkillforgeError && error.code === "PATH_ESCAPE") {
      throw new SkillforgeError(
        "PATH_ESCAPE",
        `The input file "${named}" leads out of ${base} through a link; an import uses only files inside the skill.`,
      );
    }
    throw error;
  }
}

/**
 * Checks that every input file is there before anything is written. A missing file is an error
 * in the report; a link out of the skill is refused.
 */
async function checkInputs(
  skill: LoadedSkill,
  places: Places,
  suite: Suite,
  imported: NativeImport,
  file: string | undefined,
): Promise<{ copies: Copy[]; diagnostics: Diagnostic[] }> {
  const copies: Copy[] = [];
  const diagnostics: Diagnostic[] = [];
  const problem = (code: string, message: string): void => {
    diagnostics.push({ severity: "error", code, message, ...(file === undefined ? {} : { file }) });
  };
  const check = async (caseId: string, named: string, absolute: string, folderOk: boolean) => {
    const info = await stat(absolute).catch(() => null);
    if (info === null) {
      problem(
        "ANTHROPIC_FILE_MISSING",
        `${caseId}: the input file "${named}" is not there (${absolute})`,
      );
    } else if (!info.isFile() && !(folderOk && info.isDirectory())) {
      problem("ANTHROPIC_FILE_NOT_FILE", `${caseId}: the input file "${named}" is not a file`);
    }
  };
  for (const testCase of suite.cases) {
    if (testCase.kind !== "execution" || testCase.fixture === undefined) continue;
    const fixture = testCase.fixture;
    if (!imported.folders.includes(fixture)) {
      const named = `${SUITE_FOLDER}/${fixture}`;
      await check(testCase.id, named, await inside(places.suiteDir, fixture, named), true);
      continue;
    }
    for (const copy of imported.copies.filter((c) => c.to.startsWith(`${fixture}/`))) {
      const from = await inside(skill.dir, copy.from, copy.from);
      await check(testCase.id, copy.from, from, false);
      copies.push({ from, to: await inside(places.suiteDir, copy.to, copy.to) });
    }
  }
  return { copies, diagnostics };
}

/** Refuses a destination that is already there, so the import never replaces or merges. */
async function checkDestinations(places: Places, folders: readonly string[], move: boolean) {
  const absolute: string[] = [];
  for (const folder of folders) {
    const dir = await inside(places.suiteDir, folder, folder);
    if (await existing(dir)) {
      throw new SkillforgeError(
        "ARTIFACT_EXISTS",
        `${dir} already exists. The import copies an eval's input files into a new folder of the case's own, and never into one that is there: move it away first.`,
      );
    }
    absolute.push(dir);
  }
  if (move && (await existing(places.movedFile))) {
    throw new SkillforgeError(
      "ARTIFACT_EXISTS",
      `${places.movedFile} already exists. The import moves Anthropic's evals.json there and never replaces a file: move it away first.`,
    );
  }
  return absolute;
}

/** Defaults the schema fills in are left out, so the file reads like one written by hand. */
const DEFAULTED: ReadonlySet<string> = new Set(["tags", "expectedArtifacts"]);

function suiteText(suite: Suite): string {
  const replacer = (key: string, value: unknown): unknown =>
    DEFAULTED.has(key) && Array.isArray(value) && value.length === 0 ? undefined : value;
  return `${JSON.stringify(suite, replacer, 2)}\n`;
}

interface Plan {
  skill: LoadedSkill;
  places: Places;
  source: Source;
  triggerSet: string | null;
  suite: Suite;
  copies: Copy[];
  folders: string[];
}

/** What was made, newest last, so a failure can remove it again. */
interface Made {
  files: string[];
  dirs: string[];
}

async function makeDir(dir: string, made: Made): Promise<void> {
  const first = await mkdir(dir, { recursive: true });
  if (first !== undefined) made.dirs.push(first);
}

/**
 * Writes the import. Anthropic's file is copied aside before the suite replaces it in one rename,
 * so it is never lost, and the steps before that only add files and folders that were not there.
 */
async function write(plan: Plan, made: Made): Promise<void> {
  const { places } = plan;
  await makeDir(places.suiteDir, made);
  for (const folder of plan.folders) await makeDir(folder, made);
  for (const copy of plan.copies) {
    await copyFile(copy.from, copy.to, constants.COPYFILE_EXCL);
    made.files.push(copy.to);
  }
  const text = suiteText(plan.suite);
  if (!plan.source.move) {
    await writeFile(places.suiteFile, text, { flag: "wx" });
    return;
  }
  await copyFile(places.suiteFile, places.movedFile, constants.COPYFILE_EXCL);
  made.files.push(places.movedFile);
  const temporary = `${places.suiteFile}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temporary, text, { flag: "wx" });
  made.files.push(temporary);
  await rename(temporary, places.suiteFile);
}

async function undo(made: Made): Promise<string[]> {
  const left: string[] = [];
  for (const file of made.files.toReversed()) {
    await rm(file, { force: true }).catch(() => left.push(file));
  }
  for (const dir of made.dirs.toReversed()) {
    await rm(dir, { recursive: true, force: true }).catch(() => left.push(dir));
  }
  return left;
}

interface ImportCounts {
  execution: number;
  rubricCriteria: number;
  trigger: number;
  positive: number;
  negative: number;
}

function countsOf(suite: Suite): ImportCounts {
  const counts = { execution: 0, rubricCriteria: 0, trigger: 0, positive: 0, negative: 0 };
  for (const testCase of suite.cases) {
    if (testCase.kind === "execution") {
      const [taste] = tasteChecksOf(testCase);
      if (taste !== undefined) {
        throw new SkillforgeError(
          "INVALID_SUITE",
          `Case "${testCase.id}" has taste check "${taste.id}", but an import never creates taste checks: Anthropic's formats have none.`,
        );
      }
      counts.execution += 1;
      counts.rubricCriteria += rubricCriteriaOf(testCase).length;
    } else {
      counts.trigger += 1;
      if (testCase.shouldInvoke) counts.positive += 1;
      else counts.negative += 1;
    }
  }
  return counts;
}

function casesText(counts: ImportCounts): string {
  const parts: string[] = [];
  if (counts.execution > 0) {
    parts.push(
      `${plural(counts.execution, "execution case")} (${plural(counts.rubricCriteria, "rubric criterion", "rubric criteria")})`,
    );
  }
  if (counts.trigger > 0) {
    parts.push(
      `${plural(counts.trigger, "trigger case")} (${counts.positive} should pick the skill, ${counts.negative} should not)`,
    );
  }
  return parts.join(", ");
}

function notesFor(plan: Plan, counts: ImportCounts): string[] {
  const notes: string[] = [];
  if (counts.rubricCriteria > 0) {
    notes.push(
      'Each expectation is now a rubric criterion. After every run a separate model session judges it: the trial model, or the one "eval run --grader-model" names. Those sessions count against your premium requests.',
    );
  }
  if (plan.suite.cases.some((c) => c.kind === "execution" && c.fixture !== undefined)) {
    notes.push(
      "Anthropic's executor is told an eval's input files, but a skillforge run sees only the prompt, so the prompts of evals with input files now end with an \"Input files:\" line that names them.",
    );
  }
  if (plan.source.move) {
    notes.push(
      `Anthropic's file is kept as evals/${ANTHROPIC_EVALS_NAME}. The benchmark commands read only evals/${SUITE_FILE_NAME}, and nothing under evals/ is shown to the model.`,
    );
  }
  return notes;
}

function summaryRows(
  skill: LoadedSkill,
  source: Source,
  triggerSet: string | null,
  places: Places,
): [string, string][] {
  const rows: [string, string][] = [["Skill", `${skill.name} (${skill.dir})`]];
  if (source.file !== null) rows.push(["Evals", source.file]);
  if (triggerSet !== null) rows.push(["Trigger set", triggerSet]);
  rows.push(["Suite", places.suiteFile]);
  return rows;
}

interface Outcome {
  code: number;
  dryRun: boolean;
  skill: LoadedSkill;
  places: Places;
  source: Source;
  triggerSet: string | null;
  imported: NativeImport;
  diagnostics: Diagnostic[];
  plan: Plan | null;
  validation: SuiteValidation | null;
}

function printJson(outcome: Outcome, ctx: CliContext): void {
  const { plan, validation } = outcome;
  ctx.io.stdout(
    `${JSON.stringify(
      {
        schemaVersion: 1,
        command: "eval import",
        exitCode: outcome.code,
        dryRun: outcome.dryRun,
        name: outcome.skill.name,
        skillDir: outcome.skill.dir,
        source: outcome.source.file,
        triggerSet: outcome.triggerSet,
        suiteFile: outcome.places.suiteFile,
        moved: plan?.source.move ? outcome.places.movedFile : null,
        copies: plan?.copies ?? [],
        skipped: outcome.imported.skipped,
        counts: plan ? countsOf(plan.suite) : null,
        diagnostics: outcome.diagnostics,
        validation: validation
          ? {
              ok: validation.ok,
              counts: tally(validation.diagnostics),
              diagnostics: validation.diagnostics,
            }
          : null,
      },
      null,
      2,
    )}\n`,
  );
}

function printText(outcome: Outcome, ctx: CliContext): void {
  const { plan, validation, skill, places } = outcome;
  const heading = `skillforge eval import${outcome.dryRun ? " (dry run)" : ""}`;
  const counts = tally(outcome.diagnostics);
  const importLines = diagnosticLines(outcome.diagnostics, outcome.source.file ?? undefined);
  const rows = summaryRows(skill, outcome.source, outcome.triggerSet, places);

  if (plan === null) {
    ctx.io.stdout(
      `${[
        heading,
        "",
        `Could not import Anthropic's evals for "${skill.name}" (${countsText(counts)})`,
        labelled(rows),
        ...importLines,
        "",
        "Nothing was written.",
      ].join("\n")}\n`,
    );
    return;
  }

  const suiteCounts = countsOf(plan.suite);
  const folders = [...new Set(plan.copies.map((copy) => path.dirname(copy.to)))];
  rows.push(["Cases", casesText(suiteCounts)]);
  if (outcome.imported.skipped.length > 0) {
    rows.push(["Left out", outcome.imported.skipped.join(", ")]);
  }
  if (plan.source.move) {
    rows.push(["Original", `${outcome.dryRun ? "moves" : "moved"} to ${places.movedFile}`]);
  }
  if (plan.copies.length > 0) {
    rows.push([
      "Input files",
      `${plural(plan.copies.length, "file")} ${outcome.dryRun ? "to copy" : "copied"} into ${folders.join(", ")}`,
    ]);
  }
  const lines = [
    heading,
    "",
    `${outcome.dryRun ? "Would import" : "Imported"} Anthropic's evals for "${skill.name}"`,
    labelled(rows),
  ];
  if (outcome.diagnostics.length > 0) {
    lines.push("", `Import (${countsText(counts)})`, ...importLines);
  }
  if (outcome.dryRun) {
    lines.push("", "Nothing was written. Run again without --dry-run to import.");
    ctx.io.stdout(`${lines.join("\n")}\n`);
    return;
  }
  if (validation) {
    const validationCounts = tally(validation.diagnostics);
    lines.push(
      "",
      "Suite",
      validation.ok && validation.loaded
        ? `  ${OK_MARKER} "${oneLine(validation.loaded.id, 80)}" is a valid suite (${countsText(validationCounts)})`
        : `  Not valid (${countsText(validationCounts)})`,
      ...diagnosticLines(validation.diagnostics, places.suiteFile),
    );
  }
  const notes = notesFor(plan, suiteCounts);
  if (notes.length > 0) lines.push("", "Notes", ...notes.map((note) => `  - ${note}`));
  lines.push("", "Next steps");
  if (suiteCounts.execution > 0)
    lines.push(`  skillforge eval run ${shellPath(skill.dir)} --dry-run`);
  if (suiteCounts.trigger > 0) {
    lines.push(`  skillforge trigger test ${shellPath(skill.dir)} --dry-run`);
  }
  ctx.io.stdout(`${lines.join("\n")}\n`);
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true }),
  );
  if (values.help) {
    ctx.io.stdout(EVAL_IMPORT_HELP);
    return ExitCode.Ok;
  }
  const [skillArg, ...extra] = positionals;
  if (skillArg === undefined || extra.length > 0) {
    throw usage(
      'Give exactly one skill folder: skillforge eval import <skilldir>. Run "skillforge eval import --help" for the options.',
    );
  }
  const dryRun = values["dry-run"] === true;
  const skill = await loadSkill(path.resolve(ctx.cwd, skillArg));
  const suiteDir = path.join(skill.dir, SUITE_FOLDER);
  const places: Places = {
    suiteDir,
    suiteFile: path.join(suiteDir, SUITE_FILE_NAME),
    movedFile: path.join(suiteDir, ANTHROPIC_EVALS_NAME),
  };
  const from = values.from === undefined ? null : path.resolve(ctx.cwd, values.from);
  const triggerSet =
    values["trigger-set"] === undefined ? null : path.resolve(ctx.cwd, values["trigger-set"]);

  const source = await chooseSource(places, from, triggerSet !== null);
  const triggerRaw = triggerSet === null ? undefined : await readJson(triggerSet);
  const imported = anthropicToNative({
    skillName: skill.name,
    ...(source.file === null ? {} : { evals: source.raw, evalsFile: source.file }),
    ...(triggerSet === null ? {} : { triggerSet: triggerRaw, triggerSetFile: triggerSet }),
  });
  const read = source.move || source.file === null ? [] : [source.file];
  if (triggerSet !== null) read.push(triggerSet);
  const diagnostics = [...(await visibilityWarnings(skill, read)), ...imported.diagnostics];

  const outcome: Outcome = {
    code: ExitCode.Invalid,
    dryRun,
    skill,
    places,
    source,
    triggerSet,
    imported,
    diagnostics,
    plan: null,
    validation: null,
  };
  const report = (): number => {
    if (values.json) printJson(outcome, ctx);
    else printText(outcome, ctx);
    return outcome.code;
  };

  const suite = imported.suite;
  if (suite === null) return report();
  const inputs = await checkInputs(skill, places, suite, imported, source.file ?? undefined);
  diagnostics.push(...inputs.diagnostics);
  if (inputs.diagnostics.length > 0) return report();
  const folders = await checkDestinations(places, imported.folders, source.move);

  outcome.plan = { skill, places, source, triggerSet, suite, copies: inputs.copies, folders };
  if (dryRun) {
    outcome.code = ExitCode.Ok;
    return report();
  }

  const made: Made = { files: [], dirs: [] };
  try {
    await write(outcome.plan, made);
  } catch (error) {
    const left = await undo(made);
    const after =
      left.length === 0
        ? "Everything it wrote was removed again."
        : `These could not be removed: ${left.join(", ")}`;
    throw new Error(`The import failed: ${errorMessage(error)}. ${after}`, { cause: error });
  }
  outcome.validation = await validateSuiteFile(places.suiteFile, {
    skillName: skill.name,
    skillDir: skill.dir,
  });
  outcome.code = outcome.validation.ok ? ExitCode.Ok : ExitCode.Invalid;
  return report();
}

export const evalImportCommand: Command = {
  summary: "Turn the eval files of Anthropic's skill-creator into a skillforge suite.",
  run,
};
