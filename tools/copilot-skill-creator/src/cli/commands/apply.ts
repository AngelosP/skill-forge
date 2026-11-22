import { stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { replaceTree } from "../../authoring/place.ts";
import { diffTrees } from "../../skills/diff.ts";
import {
  createSnapshot,
  DEFAULT_SNAPSHOT_STORE,
  snapshotOf,
  verifySnapshot,
} from "../../skills/snapshots.ts";
import { validateSkillDir } from "../../skills/validator.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { hashTree } from "../../utils/fs-safe.ts";
import { canonicalize, isInside, samePath } from "../../utils/paths.ts";
import { oneLine } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { DEFAULT_PATCH_LINES, diffJson, diffTextLines } from "../diff-output.ts";
import { parseWhole, shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, OK_MARKER, tally } from "../output.ts";

export const APPLY_HELP = `Usage: skillforge apply <candidate> --to <skilldir> [options]

Replaces a skill folder with a candidate: a working copy, the output of "skillforge edit", or a
snapshot you want back. Without --apply it only shows what would change and writes nothing. With
--apply it first archives the folder as a snapshot, then swaps the candidate in whole, and prints
the command that puts the archived version back.

Both folders must end in the same name, the folder being replaced must already be a skill (it has
a SKILL.md), and a candidate that fails validation is refused unless you pass --allow-invalid.
Every file is replaced, evals/ included: a file the candidate does not have is removed.

Options:
${labelled([
  ["--to <folder>", "The skill folder to replace. Required."],
  ["--apply", "Write the change. Without it, nothing is written."],
  ["--allow-invalid", "Accept a candidate that fails validation."],
  [
    "--store <dir>",
    `Where the replaced folder is archived. Default: ./${DEFAULT_SNAPSHOT_STORE.replaceAll("\\", "/")}.`,
  ],
  ["--max-lines <n>", `Lines of the diff to print. Default ${DEFAULT_PATCH_LINES}.`],
  ["--json", "Print the result as JSON."],
  ["-h, --help", "Show this help."],
])}

Exit codes: 0 previewed, applied, or nothing to apply, 2 usage error, 3 the candidate is not valid,
or a folder does not exist, 6 refused by a safety policy (for example --to is not a skill folder).
`;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

async function isDir(target: string): Promise<boolean> {
  return (await stat(target).catch(() => null))?.isDirectory() === true;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        to: { type: "string" },
        apply: { type: "boolean" },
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
    ctx.io.stdout(APPLY_HELP);
    return ExitCode.Ok;
  }
  const [candidateArg, ...extra] = positionals;
  if (candidateArg === undefined || extra.length > 0) {
    throw usage("Give exactly one candidate folder: skillforge apply <candidate> --to <skilldir>.");
  }
  if (values.to === undefined) {
    throw usage("--to <skilldir> is required: it is the skill folder the candidate replaces.");
  }
  const maxLines = parseWhole("--max-lines", values["max-lines"], DEFAULT_PATCH_LINES);
  const writing = values.apply === true;

  const candidate = await canonicalize(path.resolve(ctx.cwd, candidateArg));
  const target = await canonicalize(path.resolve(ctx.cwd, values.to));
  if (!(await isDir(candidate))) {
    throw new SkillforgeError("NOT_FOUND", `The candidate is not a folder: ${candidateArg}`);
  }
  if (!(await isDir(target))) {
    throw new SkillforgeError(
      "NOT_FOUND",
      `There is no folder to replace at ${values.to}. Apply only replaces an existing skill folder; to start one from a copy, use "skillforge import".`,
    );
  }
  if (samePath(candidate, target)) throw usage("The candidate and --to are the same folder.");
  if (isInside(candidate, target) || isInside(target, candidate)) {
    throw usage(`The candidate ${candidate} and --to ${target} must not be inside each other.`);
  }
  if (path.basename(candidate) !== path.basename(target)) {
    throw usage(
      `The candidate's folder is "${oneLine(path.basename(candidate), 80)}" but --to's is "${oneLine(path.basename(target), 80)}". A skill's folder is its name, so both must end in the same name.`,
    );
  }
  if (!(await stat(path.join(target, "SKILL.md")).catch(() => null))?.isFile()) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `Refusing to replace ${target}: it has no SKILL.md, so it is not a skill folder. Apply only replaces a skill folder; to start one from a copy, use "skillforge import".`,
    );
  }
  const store = path.resolve(ctx.cwd, values.store ?? DEFAULT_SNAPSHOT_STORE);
  const storeCanonical = await canonicalize(store);
  if (isInside(target, storeCanonical)) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `The snapshot store ${store} is inside ${target}, so the archived copy would be replaced with it. Choose another place with --store.`,
    );
  }
  if (isInside(storeCanonical, target)) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `Refusing to replace ${target}: it is inside the snapshot store, and a snapshot is never changed.`,
    );
  }
  const fromSnapshot = await snapshotOf(candidate);
  if (fromSnapshot) {
    const check = await verifySnapshot(fromSnapshot);
    if (!check.ok) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `Refusing to apply snapshot ${fromSnapshot.manifest.id}: ${check.problem ?? "it does not match its manifest."}`,
      );
    }
  }

  const report = await validateSkillDir(candidate);
  const counts = tally(report.diagnostics);
  const allowInvalid = values["allow-invalid"] === true;
  const header = writing ? "skillforge apply" : "skillforge apply (preview: nothing was written)";
  const places = labelled([
    [
      "Candidate",
      `${candidate}${fromSnapshot ? ` (snapshot ${fromSnapshot.manifest.id}, verified)` : ""}`,
    ],
    ["Target", target],
  ]);
  const validationLines = [
    report.ok
      ? `  ${OK_MARKER} the candidate is a valid skill (${countsText(counts)})`
      : `  The candidate is NOT a valid skill (${countsText(counts)})`,
    ...diagnosticLines(report.diagnostics),
  ];
  const base = {
    schemaVersion: 1,
    command: "apply",
    candidate,
    target,
    candidateSnapshot: fromSnapshot ? fromSnapshot.manifest.id : null,
    validation: { ok: report.ok, counts, diagnostics: report.diagnostics },
  };
  const print = (json: Record<string, unknown>, lines: readonly string[]): void => {
    ctx.io.stdout(
      values.json
        ? `${JSON.stringify({ ...base, ...json }, null, 2)}\n`
        : `${[header, "", places, ...validationLines, "", ...lines].join("\n")}\n`,
    );
  };

  if (!report.ok && !allowInvalid) {
    print({ exitCode: ExitCode.Invalid, applied: false, refused: "invalid-candidate" }, [
      "Refusing to apply a candidate that is not a valid skill. Fix it, or pass --allow-invalid.",
    ]);
    return ExitCode.Invalid;
  }

  const diff = await diffTrees(target, candidate);
  if (diff.identical) {
    print({ exitCode: ExitCode.Ok, applied: false, identical: true, diff: diffJson(diff) }, [
      `Nothing to apply: ${target} already matches the candidate.`,
    ]);
    return ExitCode.Ok;
  }
  const command = `skillforge apply ${shellPath(candidate)} --to ${shellPath(target)}`;
  if (!writing) {
    print({ exitCode: ExitCode.Ok, applied: false, identical: false, diff: diffJson(diff) }, [
      ...diffTextLines(diff, {
        patch: true,
        maxLines,
        more: `Pass a larger --max-lines, or run "skillforge diff ${shellPath(target)} ${shellPath(candidate)}".`,
      }),
      "",
      "To write this change (the target is archived as a snapshot first):",
      `  ${command} --apply${allowInvalid ? " --allow-invalid" : ""}`,
    ]);
    return ExitCode.Ok;
  }

  const archived = await createSnapshot(target, {
    store,
    reason: "before-apply",
    toolVersion: ctx.version,
  });
  if ((await hashTree(target)).sha256 !== archived.manifest.treeSha256) {
    throw new SkillforgeError(
      "ENVIRONMENT",
      `${target} changed while it was being archived. Nothing was applied; try again.`,
    );
  }
  const expected = await hashTree(candidate);
  await replaceTree(candidate, target);
  const undo = `skillforge apply ${shellPath(archived.skillDir)} --to ${shellPath(target)} --apply`;
  if ((await hashTree(target)).sha256 !== expected.sha256) {
    throw new SkillforgeError(
      "INTERNAL",
      `${target} does not match the candidate after applying it. Restore the archived version with: ${undo}`,
    );
  }
  print(
    {
      exitCode: ExitCode.Ok,
      applied: true,
      identical: false,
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
      `Applied. ${diffTextLines(diff, { patch: false, maxLines: 0, more: "" }).join("\n")}`,
      "",
      `The previous version is archived as snapshot ${archived.manifest.id}${archived.created ? "" : " (it was already archived)"}:`,
      `  ${archived.skillDir}`,
      "To put it back:",
      `  ${undo}`,
    ],
  );
  return ExitCode.Ok;
}

export const applyCommand: Command = {
  summary: "Replace a skill folder with a candidate, after a preview and a snapshot.",
  run,
};
