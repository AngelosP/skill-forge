import { lstat, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { placeTree, replaceTree } from "../../authoring/place.ts";
import {
  LeftOutRules,
  readPackage,
  type Selection,
  selectFromFiles,
  selectFromFolder,
  selectionWarnings,
  stageSkill,
} from "../../publish/package.ts";
import { diffTrees } from "../../skills/diff.ts";
import { createSnapshot, DEFAULT_SNAPSHOT_STORE } from "../../skills/snapshots.ts";
import { validateSkillDir } from "../../skills/validator.ts";
import { ExitCode, errorCode, SkillforgeError } from "../../utils/errors.ts";
import { hashTree, removeDirRobust } from "../../utils/fs-safe.ts";
import { sha256Hex } from "../../utils/hash.ts";
import { canonicalize, isInside, samePath } from "../../utils/paths.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { DEFAULT_ZIP_LIMITS } from "../../utils/zip.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { DEFAULT_PATCH_LINES, diffJson, diffTextLines } from "../diff-output.ts";
import { parseWhole, shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, OK_MARKER, tally, warningLine } from "../output.ts";
import { skillSource } from "../skill-folders.ts";
import { leftOutLines } from "./package.ts";

type Scope = "project" | "personal" | "target";

/** Skill folders Copilot reads in a project, relative to the project's root. */
const PROJECT_SKILL_ROOTS = [".github/skills", ".claude/skills", ".agents/skills"];
/** Skill folders Copilot reads for one person, relative to the home folder. */
const PERSONAL_SKILL_ROOTS = [".copilot/skills", ".claude/skills", ".agents/skills"];

/** Room for a package's own bookkeeping on top of the most its files may hold. */
const MAX_ARCHIVE_BYTES = DEFAULT_ZIP_LIMITS.maxTotalBytes + 16 * 1024 * 1024;

/** Files listed by name in the text output; --json lists them all. */
const LISTED_FILES = 40;

const NEW_CHAT =
  "A Copilot session reads its skills when it starts: start a new chat session (or run /skills reload in the Copilot CLI) to use this version.";

export const INSTALL_HELP = `Usage: skillforge install <skilldir | package.zip | file.skill> [options]

Installs a skill where Copilot finds it. The source is a skill's folder, a package made by
"skillforge package" (checked file by file against its manifest first), or any zip of one skill,
such as a ".skill" file. Without --apply it only shows where the skill would go and what would
change, and writes nothing.

Where it goes:
${labelled([
  [
    "--scope project",
    "<project>/.github/skills/<name>, the default. The project is the nearest folder above the current one that has .git, or the current folder.",
  ],
  ["--scope personal", "~/.copilot/skills/<name>, for every project on this computer."],
  ["--target <folder>", "<folder>/<name>, anywhere else Copilot is told to look for skills."],
])}

What is installed is what "skillforge package" packages: the skill's evals/ folder (its tests,
fixtures, logs and labelled examples), files that commonly hold secrets and clutter are left out
unless you keep them with --include. The files are validated as a skill, and an invalid skill is
refused unless you pass --allow-invalid.
A skill of the same name elsewhere in the folders Copilot reads is reported, because two skills
with one name make it ambiguous which one is used.

An installed skill is never replaced silently. If the destination already holds a different
version, the preview shows the difference and --apply refuses; --apply --replace archives the
installed version as a snapshot first and prints the command that puts it back. A folder there
that is not a skill (it has no SKILL.md) is never replaced.

Options:
${labelled([
  ["--apply", "Install. Without it, nothing is written."],
  ["--dry-run", "Preview only, which is also what happens without --apply."],
  ["--replace", "With --apply, replace a different version that is already installed."],
  ["--scope <scope>", "project (the default) or personal."],
  ["--project <folder>", "The project to install into, instead of the one found from here."],
  ["--target <folder>", "Install into this skills folder instead of a scope's."],
  ["--include <path>", "Install a path that is left out by default. Repeat for more."],
  ["--allow-invalid", "Install a skill that fails validation."],
  [
    "--store <dir>",
    `Where a replaced version is archived. Default: ./${DEFAULT_SNAPSHOT_STORE.replaceAll("\\", "/")}.`,
  ],
  ["--max-lines <n>", `Lines of the diff to print. Default ${DEFAULT_PATCH_LINES}.`],
  ["--json", "Print the result as JSON."],
  ["-h, --help", "Show this help."],
])}

Exit codes: 0 previewed, installed, or already installed, 2 usage error, 3 the skill or package is
not valid, or the source does not exist, 6 refused by a safety policy (for example a different
version is installed and --replace was not given, or a link in the source).
`;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

interface Source {
  kind: "folder" | "package";
  /** Canonical. */
  path: string;
  name: string;
  selection: Selection;
  manifest: boolean;
  /** Clutter beside the skill's folder in an archive, such as `__MACOSX/`, which was not read. */
  ignored: string[];
}

async function readSource(arg: string, ctx: CliContext, rules: LeftOutRules): Promise<Source> {
  const resolved = await canonicalize(path.resolve(ctx.cwd, arg));
  const info = await stat(resolved).catch(() => null);
  if (!info) throw new SkillforgeError("NOT_FOUND", `There is nothing at ${arg}.`);
  if (info.isDirectory()) {
    const source = await skillSource(arg, ctx.cwd, "");
    return {
      kind: "folder",
      path: source.dir,
      name: source.name,
      selection: await selectFromFolder(source.dir, rules),
      manifest: false,
      ignored: [],
    };
  }
  if (!info.isFile()) throw usage(`${arg} is neither a folder nor a file.`);
  if (path.basename(resolved).toLowerCase() === "skill.md") {
    throw usage(
      `${arg} is a skill's SKILL.md. Install takes the skill's folder, or a package of it.`,
    );
  }
  if (info.size > MAX_ARCHIVE_BYTES) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `${arg} is ${plural(info.size, "byte")}; a package may be at most ${plural(MAX_ARCHIVE_BYTES, "byte")}.`,
    );
  }
  const opened = readPackage(await readFile(resolved));
  return {
    kind: "package",
    path: resolved,
    name: opened.name,
    selection: selectFromFiles(opened.files, rules),
    manifest: opened.manifest !== null,
    ignored: opened.ignored,
  };
}

/** The nearest folder from `start` upward that has `.git`, not looking at home or above it. */
async function nearestRepository(start: string, home: string): Promise<string | null> {
  for (let dir = start; ; ) {
    if (samePath(dir, home)) return null;
    if (await lstat(path.join(dir, ".git")).catch(() => null)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

interface Placement {
  scope: Scope;
  /** The skills folder the skill goes into, canonical. */
  root: string;
  /** The project, for --scope project. */
  project: string | null;
  /** How the project was chosen, for the reader. */
  projectFrom: "--project" | ".git" | "current folder" | null;
  /** The other skills folders where a skill of the same name would collide. */
  collisionRoots: string[];
}

async function placement(
  values: { scope?: string; project?: string; target?: string },
  ctx: CliContext,
): Promise<Placement> {
  const personalRoots = PERSONAL_SKILL_ROOTS.map((root) => path.join(ctx.home, root));
  const projectRoots = (project: string) =>
    PROJECT_SKILL_ROOTS.map((root) => path.join(project, root));
  const others = async (roots: string[], own: string) =>
    (await Promise.all(roots.map((root) => canonicalize(root)))).filter(
      (root) => !samePath(root, own),
    );

  if (values.target !== undefined) {
    if (values.scope !== undefined || values.project !== undefined) {
      throw usage("--target names the skills folder itself; leave out --scope and --project.");
    }
    const root = await canonicalize(path.resolve(ctx.cwd, values.target));
    return {
      scope: "target",
      root,
      project: null,
      projectFrom: null,
      collisionRoots: await others(personalRoots, root),
    };
  }
  const scope = values.scope ?? "project";
  if (scope === "personal") {
    if (values.project !== undefined) {
      throw usage("--project chooses the project for --scope project; leave it out here.");
    }
    const root = await canonicalize(personalRoots[0] ?? "");
    return {
      scope,
      root,
      project: null,
      projectFrom: null,
      collisionRoots: await others(personalRoots, root),
    };
  }
  if (scope !== "project") {
    throw usage(`--scope must be project or personal, not "${oneLine(scope, 40)}".`);
  }
  let project: string;
  let projectFrom: Placement["projectFrom"];
  if (values.project !== undefined) {
    project = await canonicalize(path.resolve(ctx.cwd, values.project));
    if (!(await stat(project).catch(() => null))?.isDirectory()) {
      throw new SkillforgeError("NOT_FOUND", `--project is not a folder: ${values.project}`);
    }
    projectFrom = "--project";
  } else {
    const cwd = await canonicalize(ctx.cwd);
    const found = await nearestRepository(cwd, await canonicalize(ctx.home));
    project = found ?? cwd;
    projectFrom = found ? ".git" : "current folder";
  }
  const root = await canonicalize(path.join(project, ".github", "skills"));
  return {
    scope: "project",
    root,
    project,
    projectFrom,
    collisionRoots: await others([...projectRoots(project), ...personalRoots], root),
  };
}

type DestinationState = "new" | "identical" | "different";

/** What is at the destination now; anything that is not a skill folder is refused. */
async function destinationState(destination: string, wanted: string): Promise<DestinationState> {
  const info = await lstat(destination).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (info === null) return "new";
  if (info.isSymbolicLink()) {
    throw new SkillforgeError(
      "LINK_REFUSED",
      `Refusing to install at ${destination}: it is a link. Remove the link, or install somewhere else.`,
    );
  }
  if (!info.isDirectory()) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `Refusing to install at ${destination}: a file is there. Move it away, or install somewhere else.`,
    );
  }
  if ((await readdir(destination)).length === 0) return "new";
  if (!(await stat(path.join(destination, "SKILL.md")).catch(() => null))?.isFile()) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `Refusing to install at ${destination}: the folder there has no SKILL.md, so it is not a skill, and install only ever replaces a skill. Move it away, or install somewhere else.`,
    );
  }
  return (await hashTree(destination)).sha256 === wanted ? "identical" : "different";
}

function fileLines(selection: Selection): string[] {
  const lines = selection.files
    .slice(0, LISTED_FILES)
    .map((file) => `  ${oneLine(file.path, 200)}  (${plural(file.data.length, "byte")})`);
  const more = selection.files.length - LISTED_FILES;
  if (more > 0) lines.push(`  ... and ${plural(more, "more file")} (--json lists them all)`);
  return lines;
}

function placeText(where: Placement): string {
  if (where.scope === "personal") return "personal: every project on this computer";
  if (where.scope === "target") return "the folder given with --target";
  const how =
    where.projectFrom === ".git"
      ? "the nearest folder with .git"
      : where.projectFrom === "--project"
        ? "given with --project"
        : "the current folder; no folder above it has .git";
  return `project ${where.project} (${how})`;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        apply: { type: "boolean" },
        "dry-run": { type: "boolean" },
        replace: { type: "boolean" },
        scope: { type: "string" },
        project: { type: "string" },
        target: { type: "string" },
        include: { type: "string", multiple: true },
        "allow-invalid": { type: "boolean" },
        store: { type: "string" },
        "max-lines": { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(INSTALL_HELP);
    return ExitCode.Ok;
  }
  const [sourceArg, ...extra] = positionals;
  if (sourceArg === undefined || extra.length > 0) {
    throw usage("Give exactly one skill folder or package: skillforge install <source>.");
  }
  const maxLines = parseWhole("--max-lines", values["max-lines"], DEFAULT_PATCH_LINES);
  if (values["dry-run"] && values.apply) {
    throw usage("--dry-run only previews and --apply writes; give one of them.");
  }
  const rules = new LeftOutRules(values.include ?? []);
  const where = await placement(values, ctx);
  const writing = values.apply === true;
  const replacing = values.replace === true;
  const allowInvalid = values["allow-invalid"] === true;

  const source = await readSource(sourceArg, ctx, rules);
  const unused = rules.unused();
  if (unused.length > 0) {
    throw usage(
      `--include ${unused.map((value) => JSON.stringify(value)).join(", ")} kept nothing: no path that is left out by default matches. Paths are relative to the skill's folder, for example --include evals.`,
    );
  }
  const destination = path.join(where.root, source.name);
  if (source.kind === "folder") {
    if (samePath(source.path, destination)) {
      throw usage(`${source.path} is already where it would be installed.`);
    }
    if (isInside(source.path, destination) || isInside(destination, source.path)) {
      throw usage(
        `The skill's folder ${source.path} and where it would go, ${destination}, must not be inside each other.`,
      );
    }
  }

  const staged = await stageSkill(source.name, source.selection.files, "install");
  try {
    const report = await validateSkillDir(staged.dir, { collisionRoots: where.collisionRoots });
    const wanted = (await hashTree(staged.dir)).sha256;
    const counts = tally(report.diagnostics);
    const state = await destinationState(destination, wanted);
    const header = writing
      ? "skillforge install"
      : "skillforge install (preview: nothing was written)";
    const places = labelled([
      [
        "Source",
        `${source.path} (${source.kind === "folder" ? "folder" : source.manifest ? "package, checked against its manifest" : "archive without a manifest"})`,
      ],
      ["Destination", destination],
      ["Scope", placeText(where)],
    ]);
    const validationLines = [
      report.ok
        ? `  ${OK_MARKER} "${source.name}" is a valid skill (${countsText(counts)})`
        : `  "${source.name}" is NOT a valid skill (${countsText(counts)})`,
      ...diagnosticLines(report.diagnostics),
    ];
    const contentLines = [
      `Files to install: ${plural(source.selection.files.length, "file")}, ${plural(
        source.selection.files.reduce((sum, file) => sum + file.data.length, 0),
        "byte",
      )}:`,
      ...fileLines(source.selection),
      ...(source.selection.leftOut.length > 0
        ? ["Left out (keep one with --include <path>):", ...leftOutLines(source.selection.leftOut)]
        : []),
      ...(source.ignored.length > 0
        ? [
            "Not read, as clutter beside the skill's folder in the archive:",
            ...source.ignored.slice(0, LISTED_FILES).map((entry) => `  ${oneLine(entry, 200)}`),
          ]
        : []),
    ];
    const warnings = selectionWarnings(source.selection.files);
    if (!values.json) {
      for (const warning of warnings) ctx.io.stderr(warningLine(warning));
    }
    const base = {
      schemaVersion: 1,
      command: "install",
      source: source.path,
      sourceKind: source.kind,
      manifest: source.manifest,
      name: source.name,
      scope: where.scope,
      project: where.project,
      destination,
      files: source.selection.files.map((file) => ({
        path: file.path,
        bytes: file.data.length,
        sha256: sha256Hex(file.data),
      })),
      leftOut: source.selection.leftOut,
      ignored: source.ignored,
      treeSha256: wanted,
      validation: { ok: report.ok, counts, diagnostics: report.diagnostics },
      ...(warnings.length === 0 ? {} : { warnings }),
      state,
    };
    const print = (json: Record<string, unknown>, lines: readonly string[]): void => {
      ctx.io.stdout(
        values.json
          ? `${JSON.stringify({ ...base, replaced: false, ...json }, null, 2)}\n`
          : `${[header, "", places, ...validationLines, "", ...contentLines, "", ...lines].join("\n")}\n`,
      );
    };

    if (!report.ok && !allowInvalid) {
      print({ exitCode: ExitCode.Invalid, applied: false, refused: "invalid-skill" }, [
        "Refusing to install a skill that is not valid. Fix it, or pass --allow-invalid.",
      ]);
      return ExitCode.Invalid;
    }
    if (state === "identical") {
      print({ exitCode: ExitCode.Ok, applied: false }, [
        `Nothing to install: ${destination} already holds exactly these files.`,
      ]);
      return ExitCode.Ok;
    }

    const command = [
      "skillforge install",
      shellPath(source.path),
      ...(where.scope === "personal" ? ["--scope personal"] : []),
      ...(where.scope === "target" ? [`--target ${shellPath(where.root)}`] : []),
      ...(where.projectFrom === "--project" && where.project
        ? [`--project ${shellPath(where.project)}`]
        : []),
      ...(values.include ?? []).map((include) => `--include ${shellPath(include)}`),
      ...(allowInvalid ? ["--allow-invalid"] : []),
    ].join(" ");

    if (state === "new") {
      if (!writing) {
        print({ exitCode: ExitCode.Ok, applied: false }, [
          "To install it:",
          `  ${command} --apply`,
        ]);
        return ExitCode.Ok;
      }
      await placeTree(staged.dir, destination);
      if ((await hashTree(destination)).sha256 !== wanted) {
        throw new SkillforgeError(
          "INTERNAL",
          `${destination} does not match what was meant to be installed. Delete it and try again.`,
        );
      }
      print({ exitCode: ExitCode.Ok, applied: true }, [
        `Installed "${source.name}" at ${destination}.`,
        NEW_CHAT,
        `To remove it, delete ${destination}.`,
      ]);
      return ExitCode.Ok;
    }

    const diff = await diffTrees(destination, staged.dir);
    const diffLines = (patch: boolean) =>
      diffTextLines(diff, {
        patch,
        maxLines,
        more: "Pass a larger --max-lines to see more.",
      });
    if (!writing || !replacing) {
      const lines = [
        `${destination} already holds a different version of "${source.name}". Installing would change it:`,
        ...diffLines(true),
        "",
      ];
      if (!writing) {
        print({ exitCode: ExitCode.Ok, applied: false, diff: diffJson(diff) }, [
          ...lines,
          "To replace it (the installed version is archived as a snapshot first):",
          `  ${command} --apply --replace`,
        ]);
        return ExitCode.Ok;
      }
      print(
        {
          exitCode: ExitCode.Refused,
          applied: false,
          refused: "different-version-installed",
          diff: diffJson(diff),
        },
        [
          ...lines,
          "Refusing to replace an installed skill without --replace. Nothing was written. To replace it (the installed version is archived as a snapshot first):",
          `  ${command} --apply --replace`,
        ],
      );
      return ExitCode.Refused;
    }

    const store = path.resolve(ctx.cwd, values.store ?? DEFAULT_SNAPSHOT_STORE);
    const archived = await createSnapshot(destination, {
      store,
      reason: "before-install",
      toolVersion: ctx.version,
    });
    if ((await hashTree(destination)).sha256 !== archived.manifest.treeSha256) {
      throw new SkillforgeError(
        "ENVIRONMENT",
        `${destination} changed while it was being archived. Nothing was installed; try again.`,
      );
    }
    await replaceTree(staged.dir, destination);
    const undo = `skillforge apply ${shellPath(archived.skillDir)} --to ${shellPath(destination)} --apply`;
    if ((await hashTree(destination)).sha256 !== wanted) {
      throw new SkillforgeError(
        "INTERNAL",
        `${destination} does not match what was meant to be installed. Restore the archived version with: ${undo}`,
      );
    }
    print(
      {
        exitCode: ExitCode.Ok,
        applied: true,
        replaced: true,
        diff: diffJson(diff),
        snapshot: {
          id: archived.manifest.id,
          created: archived.created,
          dir: archived.dir,
          skillDir: archived.skillDir,
        },
        undo,
      },
      [
        `Replaced "${source.name}" at ${destination}. ${diffLines(false).join("\n")}`,
        NEW_CHAT,
        "",
        `The previous version is archived as snapshot ${archived.manifest.id}${archived.created ? "" : " (it was already archived)"}:`,
        `  ${archived.skillDir}`,
        "To put it back:",
        `  ${undo}`,
      ],
    );
    return ExitCode.Ok;
  } finally {
    await removeDirRobust(staged.root).catch(() => undefined);
  }
}

export const installCommand: Command = {
  summary: "Install a skill folder or package where Copilot finds it, after a preview.",
  run,
};
