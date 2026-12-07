import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { renameWithRetry } from "../../authoring/place.ts";
import {
  encodePackage,
  LEFT_OUT_REASONS,
  type LeftOut,
  LeftOutRules,
  type PackageFormat,
  readPackage,
  type Selection,
  selectFromFolder,
  selectionWarnings,
  stageSkill,
} from "../../publish/package.ts";
import { validateSkillDir } from "../../skills/validator.ts";
import { ExitCode, errorCode, SkillforgeError } from "../../utils/errors.ts";
import { removeDirRobust, writeDerivedFile } from "../../utils/fs-safe.ts";
import { sha256Hex } from "../../utils/hash.ts";
import { canonicalize, isInside } from "../../utils/paths.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, OK_MARKER, tally, warningLine } from "../output.ts";
import { skillSource } from "../skill-folders.ts";

export const DEFAULT_PACKAGE_DIR = path.join(".skillforge", "packages");

/** Files listed by name in the text output; --json lists them all. */
const LISTED_FILES = 40;

export const PACKAGE_HELP = `Usage: skillforge package <skilldir> [options]

Packs a skill's folder into a zip that "skillforge install" can install and any unzip tool can
open: the folder itself, everything in it, and beside it skillforge-package.json, which lists each
file with its SHA-256. The same files always make the same bytes. The file is named after the
skill and the start of its own SHA-256, and <file>.sha256 beside it holds the whole hash in the
format sha256sum reads.

Left out unless you keep them with --include: the skill's evals/ folder (its tests, fixtures, logs
and labelled examples), files that commonly hold secrets (.env, *.pem, *.key, id_rsa, .npmrc and
the like), and clutter (.git, node_modules, __pycache__, .DS_Store and the like). A link anywhere
in what is packaged is refused. The packaged files are validated as a skill, and an invalid skill
is refused unless you pass --allow-invalid.

Options:
${labelled([
  [
    "--out <folder>",
    `Where the package goes. Default: ./${DEFAULT_PACKAGE_DIR.replaceAll("\\", "/")}.`,
  ],
  [
    "--format <format>",
    'zip (the default) adds the manifest. skill writes only the folder, as Anthropic\'s packager makes a ".skill" file.',
  ],
  ["--include <path>", "Package a path that is left out by default. Repeat for more."],
  ["--allow-invalid", "Package a skill that fails validation."],
  ["--dry-run", "Check everything and show what would be packaged. Nothing is written."],
  ["--json", "Print the result as JSON."],
  ["-h, --help", "Show this help."],
])}

Exit codes: 0 packaged, already packaged, or previewed, 2 usage error, 3 the skill is not valid or
does not exist, 6 refused by a safety policy (for example a link in the skill).
`;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

function parseFormat(text: string | undefined): PackageFormat {
  if (text === undefined || text === "zip") return "zip";
  if (text === "skill") return "skill";
  throw usage(`--format must be zip or skill, not "${oneLine(text, 40)}".`);
}

/** The left-out entries as lines, a folder ending in "/". */
export function leftOutLines(leftOut: readonly LeftOut[]): string[] {
  const shown = leftOut.map((entry) => [
    `${oneLine(entry.path, 200)}${entry.kind === "folder" ? "/" : ""}`,
    LEFT_OUT_REASONS[entry.reason],
  ]);
  const width = Math.max(0, ...shown.map(([name = ""]) => name.length));
  return shown.map(([name = "", why = ""]) => `  ${name.padEnd(width)}  ${why}`);
}

function fileLines(selection: Selection): string[] {
  const lines = selection.files
    .slice(0, LISTED_FILES)
    .map((file) => `  ${oneLine(file.path, 200)}  (${plural(file.data.length, "byte")})`);
  const more = selection.files.length - LISTED_FILES;
  if (more > 0) lines.push(`  ... and ${plural(more, "more file")} (--json lists them all)`);
  return lines;
}

/**
 * Writes the package beside its final name, reads it back and checks it, then renames it into
 * place. A file already there with the same bytes is kept; one with other bytes is refused.
 */
async function writePackage(file: string, bytes: Buffer, sha256: string): Promise<boolean> {
  await mkdir(path.dirname(file), { recursive: true });
  const existing = await lstat(file).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    if (!existing.isFile()) {
      throw new SkillforgeError(
        "LINK_REFUSED",
        `Refusing to write ${file}: something that is not a regular file is already there.`,
      );
    }
    if (sha256Hex(await readFile(file)) !== sha256) {
      throw new SkillforgeError(
        "ARTIFACT_EXISTS",
        `${file} already exists with other content. Move it away, or choose another --out.`,
      );
    }
    return true;
  }
  const temporary = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    const written = await readFile(temporary);
    if (sha256Hex(written) !== sha256) {
      throw new SkillforgeError("ENVIRONMENT", `${temporary} did not read back as written.`);
    }
    readPackage(written);
    await renameWithRetry(temporary, file, rename);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
  return false;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        out: { type: "string" },
        format: { type: "string" },
        include: { type: "string", multiple: true },
        "allow-invalid": { type: "boolean" },
        "dry-run": { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(PACKAGE_HELP);
    return ExitCode.Ok;
  }
  const [skillArg, ...extra] = positionals;
  if (skillArg === undefined || extra.length > 0) {
    throw usage("Give exactly one skill folder: skillforge package <skilldir>.");
  }
  const format = parseFormat(values.format);
  const rules = new LeftOutRules(values.include ?? []);
  const dryRun = values["dry-run"] === true;
  const allowInvalid = values["allow-invalid"] === true;

  const source = await skillSource(
    skillArg,
    ctx.cwd,
    "Package takes the skill's folder, the one that holds SKILL.md.",
  );
  const outDir = path.resolve(ctx.cwd, values.out ?? DEFAULT_PACKAGE_DIR);
  if (isInside(source.dir, await canonicalize(outDir))) {
    throw usage(
      `--out ${outDir} is inside the skill's folder. Choose a folder outside it${values.out === undefined ? ", or run from another folder" : ""}.`,
    );
  }

  const selection = await selectFromFolder(source.dir, rules);
  const unused = rules.unused();
  if (unused.length > 0) {
    throw usage(
      `--include ${unused.map((value) => JSON.stringify(value)).join(", ")} kept nothing: no path that is left out by default matches. Paths are relative to the skill's folder, for example --include evals.`,
    );
  }

  const staged = await stageSkill(source.name, selection.files, "package");
  let report: Awaited<ReturnType<typeof validateSkillDir>>;
  try {
    report = await validateSkillDir(staged.dir);
  } finally {
    await removeDirRobust(staged.root).catch(() => undefined);
  }
  const counts = tally(report.diagnostics);
  const validationLines = [
    report.ok
      ? `  ${OK_MARKER} "${source.name}" is a valid skill (${countsText(counts)})`
      : `  "${source.name}" is NOT a valid skill (${countsText(counts)})`,
    ...diagnosticLines(report.diagnostics),
  ];
  const header = `skillforge package${dryRun ? " (dry run: nothing was written)" : ""}`;
  const places = labelled([
    ["Skill", source.dir],
    ["Format", format === "zip" ? "zip, with skillforge-package.json" : "skill, the folder only"],
  ]);
  const warnings = selectionWarnings(selection.files);
  if (!values.json) {
    for (const warning of warnings) ctx.io.stderr(warningLine(warning));
  }
  const base = {
    schemaVersion: 1,
    command: "package",
    skill: source.dir,
    name: source.name,
    format,
    dryRun,
    files: selection.files.map((file) => ({
      path: file.path,
      bytes: file.data.length,
      sha256: sha256Hex(file.data),
    })),
    leftOut: selection.leftOut,
    validation: { ok: report.ok, counts, diagnostics: report.diagnostics },
    ...(warnings.length === 0 ? {} : { warnings }),
  };
  const contentLines = [
    `Packaged ${plural(selection.files.length, "file")}, ${plural(
      selection.files.reduce((sum, file) => sum + file.data.length, 0),
      "byte",
    )}:`,
    ...fileLines(selection),
    ...(selection.leftOut.length > 0
      ? ["Left out (keep one with --include <path>):", ...leftOutLines(selection.leftOut)]
      : []),
  ];
  const print = (json: Record<string, unknown>, lines: readonly string[]): void => {
    ctx.io.stdout(
      values.json
        ? `${JSON.stringify({ ...base, ...json }, null, 2)}\n`
        : `${[header, "", places, ...validationLines, "", ...lines].join("\n")}\n`,
    );
  };

  if (!report.ok && !allowInvalid) {
    print({ exitCode: ExitCode.Invalid, file: null, refused: "invalid-skill" }, [
      "Refusing to package a skill that is not valid. Fix it, or pass --allow-invalid.",
    ]);
    return ExitCode.Invalid;
  }

  const { bytes } = encodePackage({
    name: source.name,
    description: report.skill?.description ?? null,
    files: selection.files,
    leftOut: selection.leftOut,
    validation: { ok: report.ok, errors: counts.errors, warnings: counts.warnings },
    toolVersion: ctx.version,
    format,
  });
  readPackage(bytes);
  const sha256 = sha256Hex(bytes);
  const file = path.join(outDir, `${source.name}-${sha256.slice(0, 8)}.${format}`);
  const checksumFile = `${file}.sha256`;
  const install = `skillforge install ${shellPath(file)}`;

  if (dryRun) {
    print(
      { exitCode: ExitCode.Ok, file, sha256, bytes: bytes.length, reused: false, checksumFile },
      [
        ...contentLines,
        "",
        `Would write ${file}`,
        `  ${plural(bytes.length, "byte")}, sha256 ${sha256}`,
      ],
    );
    return ExitCode.Ok;
  }

  const reused = await writePackage(file, bytes, sha256);
  await writeDerivedFile(checksumFile, `${sha256}  ${path.basename(file)}\n`);
  print({ exitCode: ExitCode.Ok, file, sha256, bytes: bytes.length, reused, checksumFile }, [
    ...contentLines,
    "",
    reused ? `Already packaged, with the same bytes: ${file}` : `Wrote ${file}`,
    `  sha256 ${sha256}, also in ${path.basename(checksumFile)}`,
    "",
    "To see where it would go in a project and what it would change:",
    `  ${install}`,
  ]);
  return ExitCode.Ok;
}

export const packageCommand: Command = {
  summary: "Pack a skill's folder into a checked, reproducible zip with a manifest.",
  run,
};
