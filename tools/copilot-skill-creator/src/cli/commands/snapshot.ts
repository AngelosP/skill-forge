import path from "node:path";
import { parseArgs } from "node:util";
import { shortHash } from "../../reporting/format.ts";
import {
  createSnapshot,
  DEFAULT_SNAPSHOT_STORE,
  listSnapshots,
  type SnapshotRecord,
  verifySnapshot,
} from "../../skills/snapshots.ts";
import { skillNameProblem } from "../../skills/validator.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { shellPath } from "../options.ts";
import { labelled, OK_MARKER } from "../output.ts";

export const MAX_NOTE_CHARS = 200;

const STORE_ROW = [
  "--store <dir>",
  `Where snapshots are kept. Default: ./${DEFAULT_SNAPSHOT_STORE.replaceAll("\\", "/")}.`,
] as const;

export const SNAPSHOT_CREATE_HELP = `Usage: skillforge snapshot create <skilldir> [options]

Archives a copy of every file in a skill folder, evals/ included, so that this version can be
restored later with "skillforge apply". The folder itself is not changed, and a snapshot is never
changed once taken. When the folder is the same as its latest intact snapshot, no new one is made.

Options:
${labelled([
  ["--note <text>", `A note to keep with the snapshot, at most ${MAX_NOTE_CHARS} characters.`],
  STORE_ROW,
  ["--json", "Print the result as JSON."],
  ["-h, --help", "Show this help."],
])}

Exit codes: 0 archived (or already archived), 2 usage error, 3 not a skill folder, 6 refused by a
safety policy (a link in the folder, or a store inside it).
`;

export const SNAPSHOT_LIST_HELP = `Usage: skillforge snapshot list [<name>] [options]

Lists the snapshots in the store, oldest first, for every skill or for the one named.

Options:
${labelled([
  STORE_ROW,
  ["--verify", "Re-hash every copy and compare it with its manifest."],
  ["--json", "Print the list as JSON."],
  ["-h, --help", "Show this help."],
])}

Exit codes: 0 listed, 2 usage error, 3 with --verify, a copy no longer matches its manifest or an
entry in the store could not be read.
`;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

/** A note is one line of plain text: it is shown in lists, so it must not span or break them. */
function parseNote(text: string | undefined): string | null {
  if (text === undefined) return null;
  const note = text.trim();
  if (note === "") throw usage("--note is empty. Leave it out, or say what this snapshot is.");
  if (note.length > MAX_NOTE_CHARS) {
    throw usage(`--note is ${note.length} characters; the limit is ${MAX_NOTE_CHARS}.`);
  }
  return note;
}

function restoreLines(snapshot: SnapshotRecord, target: string): string[] {
  return [
    "To restore this version later (add --apply to write it; without it you see a preview):",
    `  skillforge apply ${shellPath(snapshot.skillDir)} --to ${shellPath(target)}`,
  ];
}

async function runCreate(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        note: { type: "string" },
        store: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(SNAPSHOT_CREATE_HELP);
    return ExitCode.Ok;
  }
  const [skillArg, ...extra] = positionals;
  if (skillArg === undefined || extra.length > 0) {
    throw usage("Give exactly one skill folder: skillforge snapshot create <skilldir>.");
  }
  const note = parseNote(values.note);
  const store = path.resolve(ctx.cwd, values.store ?? DEFAULT_SNAPSHOT_STORE);
  const made = await createSnapshot(path.resolve(ctx.cwd, skillArg), {
    store,
    reason: "manual",
    note,
    toolVersion: ctx.version,
  });
  const { manifest } = made;

  if (values.json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "snapshot create",
          created: made.created,
          dir: made.dir,
          skillDir: made.skillDir,
          manifest,
        },
        null,
        2,
      )}\n`,
    );
    return ExitCode.Ok;
  }
  const lines = [
    "skillforge snapshot create",
    "",
    made.created
      ? `Archived "${manifest.name}" as ${manifest.id}`
      : `Nothing changed since snapshot ${manifest.id}, so no new one was made.`,
    `  ${plural(manifest.files.length, "file")}, ${manifest.bytes} bytes, tree ${shortHash(manifest.treeSha256)}; ${manifest.valid ? "a valid skill when archived" : "NOT a valid skill when archived"}`,
    ...(manifest.note === null ? [] : [`  Note: ${oneLine(manifest.note, MAX_NOTE_CHARS)}`]),
    `  Copy: ${made.skillDir}`,
  ];
  if (!made.created && note !== null) {
    lines.push("  The --note was not kept: the existing snapshot is never changed.");
  }
  lines.push("", ...restoreLines(made, manifest.source));
  ctx.io.stdout(`${lines.join("\n")}\n`);
  return ExitCode.Ok;
}

async function runList(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        store: { type: "string" },
        verify: { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(SNAPSHOT_LIST_HELP);
    return ExitCode.Ok;
  }
  const [name, ...extra] = positionals;
  if (extra.length > 0) {
    throw usage("Give at most one skill name: skillforge snapshot list [<name>].");
  }
  if (name !== undefined && skillNameProblem(name)) {
    throw usage(
      `"${oneLine(name, 80)}" is not a skill name. Give the name of a skill, such as "my-skill", not a path.`,
    );
  }
  const store = path.resolve(ctx.cwd, values.store ?? DEFAULT_SNAPSHOT_STORE);
  const { snapshots, problems } = await listSnapshots(store, name);
  const verify = values.verify === true;
  const checks = new Map<SnapshotRecord, { ok: boolean; problem: string | null }>();
  if (verify) {
    for (const snapshot of snapshots) checks.set(snapshot, await verifySnapshot(snapshot));
  }
  const broken = [...checks.values()].filter((check) => !check.ok).length;
  const ok = !verify || (broken === 0 && problems.length === 0);
  const code = ok ? ExitCode.Ok : ExitCode.Invalid;

  if (values.json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "snapshot list",
          store,
          ok,
          snapshots: snapshots.map((snapshot) => {
            const { files, ...manifest } = snapshot.manifest;
            return {
              ...manifest,
              files: files.length,
              dir: snapshot.dir,
              skillDir: snapshot.skillDir,
              verified: checks.get(snapshot) ?? null,
            };
          }),
          problems,
        },
        null,
        2,
      )}\n`,
    );
    return code;
  }

  const lines = ["skillforge snapshot list", "", `Store: ${store}`];
  const names = [...new Set(snapshots.map((snapshot) => snapshot.manifest.name))];
  for (const skill of names) {
    const mine = snapshots.filter((snapshot) => snapshot.manifest.name === skill);
    lines.push("", `${skill} (${plural(mine.length, "snapshot")})`);
    for (const snapshot of mine) {
      const { manifest } = snapshot;
      const parts = [
        manifest.id,
        manifest.reason,
        plural(manifest.files.length, "file"),
        manifest.valid ? "valid" : "NOT valid",
      ];
      if (manifest.note !== null) parts.push(`"${oneLine(manifest.note, MAX_NOTE_CHARS)}"`);
      const check = checks.get(snapshot);
      if (check) parts.push(check.ok ? `${OK_MARKER.trim()} intact` : "[FAIL] changed");
      lines.push(`  ${parts.join("  ")}`);
      if (check?.problem) lines.push(`      ${oneLine(check.problem, 600)}`);
    }
  }
  if (problems.length > 0) {
    lines.push("", "Entries that could not be read");
    for (const problem of problems) {
      lines.push(`  [warn] ${oneLine(problem.path, 400)}: ${oneLine(problem.message, 400)}`);
    }
  }
  lines.push("");
  if (snapshots.length === 0) {
    lines.push(name === undefined ? "No snapshots." : `No snapshots of "${name}".`);
  } else {
    lines.push(
      `${plural(snapshots.length, "snapshot")} of ${plural(names.length, "skill")}.`,
      "Restore one with: skillforge apply <store>/<name>/<id>/<name> --to <skill folder>",
    );
  }
  if (verify && (snapshots.length > 0 || !ok)) {
    lines.push(
      ok
        ? "Every copy matches its manifest."
        : `${plural(broken, "copy", "copies")} no longer ${broken === 1 ? "matches its" : "match their"} manifest; ${plural(problems.length, "entry", "entries")} could not be read.`,
    );
  }
  ctx.io.stdout(`${lines.join("\n")}\n`);
  return code;
}

export const snapshotCreateCommand: Command = {
  summary: "Archive a copy of a skill folder, to restore later. No model sessions are used.",
  run: runCreate,
};

export const snapshotListCommand: Command = {
  summary: "List the archived snapshots, and check them with --verify.",
  run: runList,
};
