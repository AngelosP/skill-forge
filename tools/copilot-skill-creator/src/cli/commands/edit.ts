import path from "node:path";
import { parseArgs } from "node:util";
import {
  assertContextBudget,
  type ContextFile,
  MAX_CONTEXT_FILE_BYTES,
  MAX_CONTEXT_FILES,
  MAX_CONTEXT_TOTAL_BYTES,
  MAX_REQUEST_CHARS,
  readContextFiles,
  renderContext,
} from "../../authoring/context.ts";
import { scanCopiedPassages } from "../../authoring/copy-guard.ts";
import { editSkill } from "../../authoring/edit.ts";
import {
  type AuthoringExamples,
  assertExamplesSnapshot,
  readAuthoringExamples,
  readStoredExamples,
} from "../../authoring/examples.ts";
import { placeTree } from "../../authoring/place.ts";
import {
  composeCandidate,
  MAX_SEED_BYTES,
  MAX_SEED_FILES,
  measureSource,
  type SourceSize,
} from "../../authoring/seed.ts";
import { type AuthoringDeps, AuthoringRun } from "../../authoring/session.ts";
import { preflightGate } from "../../doctor/gate.ts";
import { shortHash } from "../../reporting/format.ts";
import { DEFAULT_MODEL } from "../../runtime/compat.ts";
import { resolveGitHubToken } from "../../runtime/isolation/env.ts";
import { describeLeftover } from "../../runtime/isolation/leftover.ts";
import { defaultSandboxRoot, MAX_OUTPUT_FILE_BYTES } from "../../runtime/isolation/workspace.ts";
import { diffTrees } from "../../skills/diff.ts";
import { isToolSidePath, validateSkillDir } from "../../skills/validator.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { copyTreeSafe, hashTree } from "../../utils/fs-safe.ts";
import { treeDigest } from "../../utils/hash.ts";
import { isInside } from "../../utils/paths.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import {
  attemptNotes,
  copyGuardWarnings,
  noUsableAttempt,
  recordedLines,
  spentText,
} from "../authoring-output.ts";
import type { CliContext, Command } from "../context.ts";
import { DEFAULT_PATCH_LINES, diffJson, diffTextLines } from "../diff-output.ts";
import { parseTimeoutMs, parseWhole, shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, OK_MARKER, tally, warningLine } from "../output.ts";
import { copyDestination, type SkillSource, skillSource } from "../skill-folders.ts";
import {
  checkPlaces,
  DEFAULT_MAX_REPAIRS,
  DEFAULT_SESSION_TIMEOUT_MS,
  MAX_REPAIRS,
  type Places,
} from "./create.ts";

const MIB = 1024 * 1024;

export const EDIT_HELP = `Usage: skillforge edit <skill-folder> "<what to change>" --out <folder> [options]

Asks a model to make a change to an existing skill, checks the result with the same validator as
"skillforge validate", and asks for repairs until it passes. The skill folder is never changed:
the edited copy goes to --out, where you can compare it with "skillforge diff" and write it back
with "skillforge apply". The last part of --out must be the skill's name.

The model works on a copy of the skill in a temporary folder with file tools only: it cannot run
commands, use the network or touch your files. It does not see evals/: the skill's tests are
copied into the result unchanged, so that they can still judge it. Stored evals/examples.json
automatically guides authoring through the prompt, even though the file is hidden from the model.
Its tools cannot delete or
rename a file, so it lists such changes in changes.md for you to make. Every error in the result
is repaired, but only the warnings the edit brought in; warnings the skill already had are left.
Without evals/, the skill may have at most ${MAX_SEED_FILES} files and ${MAX_SEED_BYTES / MIB} MiB, each file at most ${MAX_OUTPUT_FILE_BYTES / MIB} MiB.

Options:
${labelled([
  [
    "--out <folder>",
    "Where the edited copy goes. It must not exist yet, or be empty, and not be inside the skill. Required.",
  ],
  [
    "--examples <file>",
    "Replace stored examples as prompt guidance for this edit only (an empty list clears them). Never changes the stored file. At most 100 KiB; rendered guidance and context together at most 200 KiB.",
  ],
  [
    "--context <file>",
    `Background for the model: a style guide, sample data, notes. UTF-8 text, at most ${MAX_CONTEXT_FILE_BYTES / 1024} KiB each and ${MAX_CONTEXT_TOTAL_BYTES / 1024} KiB in all. Repeat it for several, at most ${MAX_CONTEXT_FILES}.`,
  ],
  ["--model <id>", `The model. Default: ${DEFAULT_MODEL}.`],
  [
    "--timeout <seconds>",
    `The longest one session may take. Default ${DEFAULT_SESSION_TIMEOUT_MS / 1000}.`,
  ],
  [
    "--max-repairs <n>",
    `Repair sessions that may follow the edit, 0 to ${MAX_REPAIRS}. Default ${DEFAULT_MAX_REPAIRS}.`,
  ],
  [
    "--record <dir>",
    "Where the record of the sessions is kept, with a copy of the skill as it was. Default: ./.skillforge/authoring.",
  ],
  [
    "--sandbox-root <dir>",
    "Where each session's temporary workspace is made. Default: <temp>/skillforge.",
  ],
  ["--dry-run", "Check the skill and the places, show the plan and exit. No session starts."],
  ["--json", "Print the result as JSON on stdout. Progress still goes to stderr."],
  ["-h, --help", "Show this help."],
])}

Every model session counts against your Copilot premium requests, at the model's rate. The
change, the --context files and the model's output are all untrusted text: read the diff before
you apply it. Nothing the model wrote is ever run by skillforge.

Exit codes: 0 edited, 2 usage error, 3 the source is not a skill folder, or no attempt passed the
validation (nothing was written), 4 this machine cannot run sessions (see "skillforge doctor"),
5 a session timed out, was cancelled or could not be used, 6 refused by a safety policy (for
example --out already has files, a link in the skill, or a skill too large for the workspace).
`;

const OPTIONS = {
  out: { type: "string" },
  context: { type: "string", multiple: true },
  examples: { type: "string" },
  model: { type: "string" },
  timeout: { type: "string" },
  "max-repairs": { type: "string" },
  record: { type: "string" },
  "sandbox-root": { type: "string" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

interface Plan {
  source: SkillSource;
  places: Places;
  size: SourceSize;
  model: string;
  maxRepairs: number;
  contextFiles: readonly ContextFile[];
  examples: AuthoringExamples | null;
  examplesSource: "file" | "stored";
  validation: { ok: boolean; counts: ReturnType<typeof tally> };
}

function carriedText(count: number): string {
  return `evals/ (${plural(count, "file")})`;
}

function printDryRun(plan: Plan, json: boolean, ctx: CliContext): void {
  const sessions = 1 + plan.maxRepairs;
  if (json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "edit",
          dryRun: true,
          name: plan.source.name,
          source: plan.source.dir,
          out: plan.places.skillDir,
          model: plan.model,
          maxRepairs: plan.maxRepairs,
          maxSessions: sessions,
          record: plan.places.recordBase,
          sandboxRoot: plan.places.sandboxRoot,
          contextFiles: plan.contextFiles.map(({ label, bytes }) => ({ label, bytes })),
          ...(plan.examples
            ? {
                examples: {
                  source: plan.examplesSource,
                  count: plan.examples.loaded.store.examples.length,
                  sha256: plan.examples.loaded.sha256,
                },
              }
            : {}),
          seed: { files: plan.size.files, bytes: plan.size.bytes },
          carried: plan.size.carried,
          validation: plan.validation,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  const context =
    plan.contextFiles.length === 0
      ? "none"
      : plan.contextFiles.map((file) => `${file.label} (${file.bytes} bytes)`).join(", ");
  const kept =
    plan.size.carried > 0
      ? `; ${carriedText(plan.size.carried)} is kept from the model and copied over unchanged`
      : "";
  ctx.io.stdout(
    `${[
      "skillforge edit (dry run)",
      "",
      labelled([
        ["Skill", `"${plan.source.name}"`],
        ["Source", `${plan.source.dir} (never changed)`],
        [
          "Edited copy",
          `${plan.places.skillDir} (nothing is written there until an attempt passes)`,
        ],
        ["The model sees", `${plural(plan.size.files, "file")}, ${plan.size.bytes} bytes${kept}`],
        [
          "Validation",
          plan.validation.ok
            ? `valid (${countsText(plan.validation.counts)})`
            : `NOT valid (${countsText(plan.validation.counts)}): the edit must fix the errors too`,
        ],
        ["Model", plan.model],
        ["Sessions", `at most ${sessions}: 1 edit, up to ${plural(plan.maxRepairs, "repair")}`],
        ["Context", context],
        ...(plan.examples
          ? [
              [
                "Examples",
                `${plan.examples.loaded.store.examples.length} labelled examples (${plan.examplesSource}); stored file unchanged`,
              ] as const,
            ]
          : []),
        ["Record", plan.places.recordBase],
        ["Sandboxes", plan.places.sandboxRoot],
      ]),
      "",
      "Nothing was started. Run again without --dry-run to make the edit.",
    ].join("\n")}\n`,
  );
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true }),
  );
  if (values.help) {
    ctx.io.stdout(EDIT_HELP);
    return ExitCode.Ok;
  }
  const [sourceArg, changeArg, ...extra] = positionals;
  if (sourceArg === undefined || changeArg === undefined || extra.length > 0) {
    throw usage(
      'Give the skill folder, then the change as one quoted argument: skillforge edit <skill-folder> "<what to change>" --out <folder>. Run "skillforge edit --help" for the options.',
    );
  }
  const change = changeArg.trim();
  if (change === "") throw usage("The change is empty. Say what to change in the skill.");
  if (change.length > MAX_REQUEST_CHARS) {
    throw usage(
      `The change is ${change.length} characters; the limit is ${MAX_REQUEST_CHARS}. Put the detail in a file and pass it with --context.`,
    );
  }
  if (values.out === undefined) {
    throw usage(
      "--out <folder> is required: it is where the edited copy goes, and its last part must be the skill's name.",
    );
  }
  const model = values.model ?? DEFAULT_MODEL;
  const timeoutMs = parseTimeoutMs("--timeout", values.timeout, DEFAULT_SESSION_TIMEOUT_MS);
  const maxRepairs = parseWhole("--max-repairs", values["max-repairs"], DEFAULT_MAX_REPAIRS);
  if (maxRepairs > MAX_REPAIRS) {
    throw usage(`--max-repairs must be between 0 and ${MAX_REPAIRS}, not ${maxRepairs}.`);
  }

  const source = await skillSource(sourceArg, ctx.cwd, "Edit takes a skill folder.");
  const out = await copyDestination(values.out, ctx.cwd, source);
  const contextFiles = await readContextFiles(values.context ?? [], ctx.cwd);
  const storedExamples = await readStoredExamples(source.dir);
  const examples =
    values.examples !== undefined
      ? await readAuthoringExamples(path.resolve(ctx.cwd, values.examples), source.name)
      : storedExamples === null
        ? null
        : await readAuthoringExamples(storedExamples.file, source.name);
  if (values.examples === undefined && examples?.loaded.sha256 !== storedExamples?.sha256) {
    throw new SkillforgeError(
      "INVALID_EXAMPLES",
      "Stored examples changed during preflight. Nothing was started; retry the edit.",
    );
  }
  if (examples !== null) assertContextBudget(contextFiles, examples.guidance);
  const places = await checkPlaces(
    {
      skillDir: out,
      recordBase: path.resolve(ctx.cwd, values.record ?? path.join(".skillforge", "authoring")),
      sandboxRoot: path.resolve(ctx.cwd, values["sandbox-root"] ?? defaultSandboxRoot()),
    },
    ctx.home,
  );
  // The record keeps a copy of the source, and a sandbox is made and removed per session: either
  // inside the source would change the very folder this command promises to leave alone.
  if (isInside(source.dir, places.recordBase)) {
    throw usage(
      `The record folder ${places.recordBase} is inside the source ${source.dir}, which is never changed. Choose another place with --record <dir>.`,
    );
  }
  if (isInside(source.dir, places.sandboxRoot)) {
    throw usage(
      `The sandbox folder ${places.sandboxRoot} is inside the source ${source.dir}, which is never changed. Choose another place with --sandbox-root <dir>.`,
    );
  }
  const size = await measureSource(source);
  const before = await validateSkillDir(source.dir);
  const plan: Plan = {
    source,
    places,
    size,
    model,
    maxRepairs,
    contextFiles,
    examples,
    examplesSource: values.examples === undefined ? "stored" : "file",
    validation: { ok: before.ok, counts: tally(before.diagnostics) },
  };
  if (values["dry-run"]) {
    printDryRun(plan, values.json === true, ctx);
    return ExitCode.Ok;
  }

  const created = await ctx.loadRuntime();
  const token = resolveGitHubToken(ctx.env, ctx.platform);
  const gate = await preflightGate(
    { runner: created.runner, tokenSource: created.tokenSource },
    places.sandboxRoot,
    model,
    undefined,
  );
  const warnings = [...gate.warnings, ...gate.leftovers.map(describeLeftover)];
  let authoring: AuthoringRun | null = null;
  let shown = 0;
  // The sessions' own warnings come last. They are told on every way out of the command, because a
  // command that fails or is cancelled has still left a runtime running or a folder on disk.
  const allWarnings = (): string[] => [...warnings, ...(authoring?.warnings ?? [])];
  const showNewWarnings = (): void => {
    const all = allWarnings();
    for (const warning of all.slice(shown)) ctx.io.stderr(warningLine(warning));
    shown = all.length;
  };
  try {
    const deps: AuthoringDeps = {
      runner: created.runner,
      sdkVersion: created.sdkVersion,
      toolVersion: ctx.version,
      platform: ctx.platform,
      home: ctx.home,
      knownSecrets: token ? [token.token] : [],
      tokenSource: created.tokenSource,
      onProgress: (message) => ctx.io.stderr(`${message}\n`),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    };
    authoring = await AuthoringRun.start(
      deps,
      { model, timeoutMs, sandboxRoot: places.sandboxRoot },
      { baseDir: places.recordBase, kind: "edit", name: source.name },
    );
    ctx.io.stderr(`Record: ${authoring.dir}\n`);

    // Everything below works from this copy, so the result does not depend on when the source is read.
    const sourceCopy = path.join(authoring.dir, "source", source.name);
    const sourceSha256 = treeDigest(await copyTreeSafe(source.dir, sourceCopy));
    await assertExamplesSnapshot(sourceCopy, storedExamples);
    const seedDir = path.join(authoring.dir, "seed");
    const seedSkill = path.join(seedDir, source.name);
    await copyTreeSafe(sourceCopy, seedSkill, { exclude: isToolSidePath });
    const baseline = await validateSkillDir(seedSkill);

    const edit = await editSkill(authoring, {
      name: source.name,
      change,
      context: renderContext(contextFiles),
      ...(examples ? { examplesGuidance: examples.guidance } : {}),
      seedDir,
      baseline: { diagnostics: baseline.diagnostics, root: baseline.path },
      maxRepairs,
    });
    const chosen = edit.loop.chosen;
    if (edit.skillDir === null || chosen === null) {
      throw noUsableAttempt("edit", "INVALID_SKILL", edit.loop, authoring);
    }
    const copyGuard = examples
      ? await scanCopiedPassages(edit.skillDir, examples.loaded.store.examples)
      : null;
    if (copyGuard) warnings.push(...copyGuardWarnings(copyGuard));

    const candidate = path.join(authoring.dir, "candidate", source.name);
    const carried = await composeCandidate(edit.skillDir, sourceCopy, candidate);
    const diff = await diffTrees(sourceCopy, candidate);
    const touched = diff.changes.filter((entry) => entry.toolSide).map((entry) => entry.path);
    if (touched.length > 0) {
      throw new SkillforgeError(
        "INTERNAL",
        `The edited copy differs from the source in files the model never had: ${touched.join(", ")}. Nothing was written.`,
      );
    }
    const placed = await placeTree(candidate, out);
    const final = await validateSkillDir(placed.dir);
    const counts = tally(final.diagnostics);
    const usageNow = authoring.usage();
    const code = final.ok ? ExitCode.Ok : ExitCode.Invalid;

    const notes = attemptNotes(edit.loop);
    if (carried.length > 0) {
      notes.push(
        examples
          ? `${carriedText(carried.length)} was copied from the source unchanged. The model saw examples only as prompt guidance, never the stored file or the suite; check that the cases still fit the edited skill.`
          : `${carriedText(carried.length)} was copied from the source unchanged. The model never saw it, so check that its cases still fit the edited skill.`,
      );
    }
    if (diff.identical) {
      notes.push("The model changed nothing, so the edited copy is the same as the source.");
    }
    const sourceNow = await hashTree(source.dir)
      .then((hash) => hash.sha256)
      .catch(() => null);
    if (sourceNow !== sourceSha256) {
      notes.push(
        `The source changed while the model was working, or can no longer be read. The edited copy was made from the source as it was when the edit started, which the record keeps in ${sourceCopy}. Compare before you apply.`,
      );
    }
    const diffShown = { ...diffJson(diff), before: source.dir, after: placed.dir };

    showNewWarnings();

    if (values.json) {
      ctx.io.stdout(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            command: "edit",
            exitCode: code,
            name: source.name,
            source: source.dir,
            out: placed.dir,
            files: placed.files,
            bytes: placed.bytes,
            treeSha256: placed.treeSha256,
            validation: { ok: final.ok, counts, diagnostics: final.diagnostics },
            chosenAttempt: chosen.n,
            attempts: edit.loop.attempts.map((attempt) => ({
              n: attempt.n,
              session: attempt.session,
              usable: !attempt.blocking,
              problems: attempt.problems,
            })),
            changes: edit.changes,
            diff: diffShown,
            carried,
            notes,
            ...(copyGuard ? { copyGuard } : {}),
            warnings: allWarnings(),
            usage: usageNow,
            record: authoring.dir,
          },
          null,
          2,
        )}\n`,
      );
      return code;
    }

    const lines = [
      "skillforge edit",
      "",
      `Edited "${source.name}" into ${placed.dir}`,
      `  From ${source.dir} (not changed)`,
      `  ${plural(placed.files, "file")}, ${placed.bytes} bytes, tree ${shortHash(placed.treeSha256)}, from attempt ${chosen.n} of ${edit.loop.attempts.length}`,
      final.ok
        ? `  ${OK_MARKER} "${oneLine(source.name, 80)}" is a valid skill (${countsText(counts)})`
        : `  Not valid (${countsText(counts)})`,
      ...diagnosticLines(final.diagnostics),
      "",
      "What changed",
      ...diffTextLines(diff, {
        patch: true,
        maxLines: DEFAULT_PATCH_LINES,
        more: `Run "skillforge diff ${shellPath(source.dir)} ${shellPath(placed.dir)}" to see it all.`,
      }),
      "",
      "The model's account of its changes (changes.md)",
      ...recordedLines(edit.changes, "the model did not write changes.md"),
    ];
    if (notes.length > 0) lines.push("", "Notes", ...notes.map((note) => `  - ${note}`));
    lines.push(
      "",
      `Authoring used ${spentText(usageNow)}. Record: ${authoring.dir}`,
      "",
      "Next steps",
      `  skillforge diff ${shellPath(source.dir)} ${shellPath(placed.dir)}`,
      `  skillforge validate ${shellPath(placed.dir)}`,
      `  skillforge apply ${shellPath(placed.dir)} --to ${shellPath(source.dir)}   (preview; add --apply to write back)`,
    );
    ctx.io.stdout(`${lines.join("\n")}\n`);
    return code;
  } finally {
    showNewWarnings();
  }
}

export const editCommand: Command = {
  summary: "Ask a model to change an existing skill, into a new folder. The source is not changed.",
  run,
};
