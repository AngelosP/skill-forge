import path from "node:path";
import { parseArgs } from "node:util";
import { assertFree, placeTree } from "../../authoring/place.ts";
import { shortHash } from "../../reporting/format.ts";
import { createSnapshot, DEFAULT_SNAPSHOT_STORE } from "../../skills/snapshots.ts";
import { validateSkillDir } from "../../skills/validator.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { canonicalize, isInside } from "../../utils/paths.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, OK_MARKER, tally } from "../output.ts";
import { copyDestination, skillSource } from "../skill-folders.ts";
import { MAX_NOTE_CHARS } from "./snapshot.ts";

export const IMPORT_HELP = `Usage: skillforge import <source> --out <folder> [options]

Brings an existing skill under skillforge: archives a snapshot of it, then makes a working copy
at --out for you to edit, test and evaluate. The source folder is never changed. Your edits reach
it only when you run "skillforge apply ... --to <source> --apply", which archives it first.

The source must be a skill folder (archives are not supported yet). The last part of --out must
be the skill's name, the same as the last part of the source, because a skill's folder and its
name must match.

Options:
${labelled([
  ["--out <folder>", "Where the working copy goes. It must not exist yet, or be empty. Required."],
  [
    "--store <dir>",
    `Where the snapshot is kept. Default: ./${DEFAULT_SNAPSHOT_STORE.replaceAll("\\", "/")}.`,
  ],
  ["--note <text>", `A note to keep with the snapshot, at most ${MAX_NOTE_CHARS} characters.`],
  ["--dry-run", "Check the source and the places, show the plan, and write nothing."],
  ["--json", "Print the result as JSON."],
  ["-h, --help", "Show this help."],
])}

Exit codes: 0 imported, 2 usage error, 3 imported but the skill is not valid (fix the copy), or the
source is not a skill folder, 6 refused by a safety policy (a link in the source, or --out not
empty).
`;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        out: { type: "string" },
        store: { type: "string" },
        note: { type: "string" },
        "dry-run": { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(IMPORT_HELP);
    return ExitCode.Ok;
  }
  const [sourceArg, ...extra] = positionals;
  if (sourceArg === undefined || extra.length > 0) {
    throw usage("Give exactly one skill folder: skillforge import <source> --out <folder>.");
  }
  if (values.out === undefined) {
    throw usage("--out <folder> is required: it is where the working copy goes.");
  }
  const note = values.note === undefined ? null : values.note.trim();
  if (note !== null && (note === "" || note.length > MAX_NOTE_CHARS)) {
    throw usage(`--note must be 1 to ${MAX_NOTE_CHARS} characters.`);
  }

  const { dir: source, name } = await skillSource(
    sourceArg,
    ctx.cwd,
    "Import takes a skill folder; archives are not supported yet.",
  );
  const out = await copyDestination(values.out, ctx.cwd, { dir: source, name });
  const store = path.resolve(ctx.cwd, values.store ?? DEFAULT_SNAPSHOT_STORE);
  const [outCanonical, storeCanonical] = [await canonicalize(out), await canonicalize(store)];
  if (isInside(outCanonical, storeCanonical) || isInside(storeCanonical, outCanonical)) {
    throw usage(
      `--out ${out} and the snapshot store ${store} must not be inside each other. Choose another place with --out or --store.`,
    );
  }
  await assertFree(out);
  const before = await validateSkillDir(source);

  if (values["dry-run"]) {
    const plan = {
      schemaVersion: 1,
      command: "import",
      dryRun: true,
      name,
      source,
      out,
      store,
      validation: { ok: before.ok, counts: tally(before.diagnostics) },
    };
    if (values.json) {
      ctx.io.stdout(`${JSON.stringify(plan, null, 2)}\n`);
      return ExitCode.Ok;
    }
    ctx.io.stdout(
      `${[
        "skillforge import (dry run: nothing was written)",
        "",
        labelled([
          ["Skill", `"${name}"`],
          ["Source", `${source} (never changed)`],
          ["Snapshot to", path.join(store, name)],
          ["Working copy", out],
          [
            "Validation",
            `${before.ok ? "valid" : "NOT valid"} (${countsText(tally(before.diagnostics))})`,
          ],
        ]),
      ].join("\n")}\n`,
    );
    return ExitCode.Ok;
  }

  const snapshot = await createSnapshot(source, {
    store,
    reason: "import",
    note,
    toolVersion: ctx.version,
  });
  const placed = await placeTree(snapshot.skillDir, out);
  if (placed.treeSha256 !== snapshot.manifest.treeSha256) {
    throw new SkillforgeError(
      "INTERNAL",
      `The working copy at ${out} does not match the snapshot it was made from.`,
    );
  }
  const report = await validateSkillDir(placed.dir);
  const counts = tally(report.diagnostics);
  const code = report.ok ? ExitCode.Ok : ExitCode.Invalid;

  if (values.json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "import",
          exitCode: code,
          imported: true,
          name,
          source,
          out: placed.dir,
          files: placed.files,
          bytes: placed.bytes,
          treeSha256: placed.treeSha256,
          snapshot: {
            id: snapshot.manifest.id,
            created: snapshot.created,
            dir: snapshot.dir,
            skillDir: snapshot.skillDir,
          },
          validation: { ok: report.ok, counts, diagnostics: report.diagnostics },
        },
        null,
        2,
      )}\n`,
    );
    return code;
  }
  const lines = [
    "skillforge import",
    "",
    `Imported "${name}"`,
    labelled([
      ["From", `${source} (not changed)`],
      [
        "Snapshot",
        `${snapshot.manifest.id}${snapshot.created ? "" : " (already archived; reused)"}: ${snapshot.skillDir}`,
      ],
      ["Working copy", placed.dir],
    ]),
    `  ${plural(placed.files, "file")}, ${placed.bytes} bytes, tree ${shortHash(placed.treeSha256)}`,
    report.ok
      ? `  ${OK_MARKER} "${oneLine(name, 80)}" is a valid skill (${countsText(counts)})`
      : `  Not valid (${countsText(counts)}): the copy was made anyway, so you can fix it there.`,
    ...diagnosticLines(report.diagnostics),
    "",
    "Next steps",
    `  skillforge validate ${shellPath(placed.dir)}`,
    `  skillforge edit ${shellPath(placed.dir)} "<what to change>" --out <candidate>/${name}`,
    `  skillforge apply ${shellPath(placed.dir)} --to ${shellPath(source)}   (preview; add --apply to write back)`,
  ];
  ctx.io.stdout(`${lines.join("\n")}\n`);
  return code;
}

export const importCommand: Command = {
  summary: "Snapshot an existing skill and make a working copy of it. The source is not changed.",
  run,
};
