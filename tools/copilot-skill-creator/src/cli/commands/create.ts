import path from "node:path";
import { parseArgs } from "node:util";
import {
  type Answer,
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
import { draftSkill, type SkillDraft } from "../../authoring/draft.ts";
import {
  type AuthoringExamples,
  readAuthoringExamples,
  stageExamplesCandidate,
} from "../../authoring/examples.ts";
import { askQuestions, MAX_QUESTIONS, planInterview } from "../../authoring/interview.ts";
import { assertFree, placeTree } from "../../authoring/place.ts";
import { type AuthoringDeps, AuthoringRun } from "../../authoring/session.ts";
import { preflightGate } from "../../doctor/gate.ts";
import { shortHash } from "../../reporting/format.ts";
import { DEFAULT_MODEL } from "../../runtime/compat.ts";
import { resolveGitHubToken } from "../../runtime/isolation/env.ts";
import { describeLeftover } from "../../runtime/isolation/leftover.ts";
import { assertSafeSandboxRoot, defaultSandboxRoot } from "../../runtime/isolation/workspace.ts";
import { MAX_NAME_LENGTH, skillNameProblem, validateSkillDir } from "../../skills/validator.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { canonicalize, isInside } from "../../utils/paths.ts";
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
import { parseTimeoutMs, parseWhole, shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, OK_MARKER, tally, warningLine } from "../output.ts";

export const DEFAULT_SESSION_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_REPAIRS = 2;
export const MAX_REPAIRS = 5;

export const CREATE_HELP = `Usage: skillforge create "<what the skill should do>" --out <skill-folder> [options]

Asks a model to write an Agent Skill from your description, checks it with the same validator as
"skillforge validate", and asks for repairs until it passes. The model works in a temporary folder
with file tools only: it cannot run commands, use the network or touch your files. Nothing is
written to --out until a draft has passed the validation.

The last part of --out is the skill's name, so it must be lowercase letters, digits and single
hyphens, at most ${MAX_NAME_LENGTH} characters: "pdf-summary", not "PDF Summary".

Options:
${labelled([
  ["--out <folder>", "Where the skill is created. It must not exist yet, or be empty. Required."],
  [
    "--context <file>",
    `Background for the model: a style guide, sample data, notes. UTF-8 text, at most ${MAX_CONTEXT_FILE_BYTES / 1024} KiB each and ${MAX_CONTEXT_TOTAL_BYTES / 1024} KiB in all. Repeat it for several, at most ${MAX_CONTEXT_FILES}.`,
  ],
  [
    "--examples <file>",
    "Labelled examples JSON for this skill: learn the style, don't copy it. At most 100 KiB; guidance and rendered context together at most 200 KiB. Saved in evals/examples.json after authoring.",
  ],
  [
    "--interview",
    `Let the model ask up to ${MAX_QUESTIONS} questions first, answered on this terminal or as lines on stdin. It costs one more session. Without --interview, questions are asked only when run from a terminal.`,
  ],
  ["--no-interview", "Never ask questions."],
  ["--model <id>", `The model. Default: ${DEFAULT_MODEL}.`],
  [
    "--timeout <seconds>",
    `The longest one session may take. Default ${DEFAULT_SESSION_TIMEOUT_MS / 1000}.`,
  ],
  [
    "--max-repairs <n>",
    `Repair sessions that may follow the first draft, 0 to ${MAX_REPAIRS}. Default ${DEFAULT_MAX_REPAIRS}.`,
  ],
  ["--record <dir>", "Where the record of the sessions is kept. Default: ./.skillforge/authoring."],
  [
    "--sandbox-root <dir>",
    "Where each session's temporary workspace is made. Default: <temp>/skillforge.",
  ],
  ["--dry-run", "Show the plan and exit. No model session starts and no sign-in is needed."],
  ["--json", "Print the result as JSON on stdout. Progress and questions still go to stderr."],
  ["-h, --help", "Show this help."],
])}

Every model session counts against your Copilot premium requests, at the model's rate. The
description, the --context files and the model's output are all untrusted text: read the skill
before you use it. Nothing the model wrote is ever run by skillforge.

Exit codes: 0 created, 2 usage error, 3 no draft passed the validation (nothing was written),
4 this machine cannot run sessions (see "skillforge doctor"), 5 a session timed out, was cancelled
or could not be used, 6 refused by a safety policy (for example --out already has files).
`;

const OPTIONS = {
  out: { type: "string" },
  context: { type: "string", multiple: true },
  examples: { type: "string" },
  interview: { type: "boolean" },
  "no-interview": { type: "boolean" },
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

export interface Places {
  /** Where the skill goes, as the user typed it, made absolute. */
  skillDir: string;
  recordBase: string;
  sandboxRoot: string;
}

/**
 * Refuses a bad destination before any session is paid for: the folder must be free, and neither
 * the record nor the sandboxes may be made inside it, because it has to stay empty until the
 * finished skill is moved in.
 */
export async function checkPlaces(places: Places, home: string): Promise<Places> {
  await assertFree(places.skillDir);
  const skill = await canonicalize(places.skillDir);
  const record = await canonicalize(places.recordBase);
  const sandboxRoot = await assertSafeSandboxRoot(places.sandboxRoot, home);
  if (isInside(skill, record)) {
    throw usage(
      `The record folder ${record} is inside the skill folder ${skill}, which must stay empty until the skill is placed. Choose another place with --record <dir>.`,
    );
  }
  if (isInside(skill, sandboxRoot)) {
    throw usage(
      `The sandbox folder ${sandboxRoot} is inside the skill folder ${skill}, which must stay empty until the skill is placed. Choose another place with --sandbox-root <dir>.`,
    );
  }
  return { skillDir: places.skillDir, recordBase: record, sandboxRoot };
}

interface Plan {
  name: string;
  places: Places;
  model: string;
  maxRepairs: number;
  interview: boolean;
  contextFiles: readonly ContextFile[];
  examples: AuthoringExamples | null;
}

function maxSessions(plan: Pick<Plan, "interview" | "maxRepairs">): number {
  return (plan.interview ? 1 : 0) + 1 + plan.maxRepairs;
}

function printDryRun(plan: Plan, json: boolean, ctx: CliContext): void {
  const sessions = maxSessions(plan);
  if (json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "create",
          dryRun: true,
          name: plan.name,
          skillDir: plan.places.skillDir,
          model: plan.model,
          interview: plan.interview,
          maxRepairs: plan.maxRepairs,
          maxSessions: sessions,
          record: plan.places.recordBase,
          sandboxRoot: plan.places.sandboxRoot,
          contextFiles: plan.contextFiles.map(({ label, bytes }) => ({ label, bytes })),
          ...(plan.examples
            ? {
                examples: {
                  count: plan.examples.loaded.store.examples.length,
                  sha256: plan.examples.loaded.sha256,
                },
              }
            : {}),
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
  ctx.io.stdout(
    `${[
      "skillforge create (dry run)",
      "",
      labelled([
        ["Skill", plan.name],
        ["Folder", `${plan.places.skillDir} (nothing is written there until a draft passes)`],
        ["Model", plan.model],
        [
          "Interview",
          plan.interview ? `yes, up to ${MAX_QUESTIONS} questions` : "no (see --interview)",
        ],
        [
          "Sessions",
          `at most ${sessions}: ${plan.interview ? "1 interview, " : ""}1 draft, up to ${plural(plan.maxRepairs, "repair")}`,
        ],
        ["Context", context],
        ...(plan.examples
          ? [
              [
                "Examples",
                `${plan.examples.loaded.store.examples.length} labelled examples; saved after authoring`,
              ] as const,
            ]
          : []),
        ["Record", plan.places.recordBase],
        ["Sandboxes", plan.places.sandboxRoot],
      ]),
      "",
      "Nothing was started. Run again without --dry-run to write the skill.",
    ].join("\n")}\n`,
  );
}

function wantsInterview(
  values: { interview?: boolean | undefined; "no-interview"?: boolean | undefined },
  ctx: CliContext,
): boolean {
  if (values["no-interview"]) return false;
  if (values.interview) return true;
  return ctx.prompter?.isInteractive() === true;
}

function failureFor(draft: SkillDraft, run: AuthoringRun): SkillforgeError {
  return noUsableAttempt("skill", "INVALID_SKILL", draft.loop, run);
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true }),
  );
  if (values.help) {
    ctx.io.stdout(CREATE_HELP);
    return ExitCode.Ok;
  }
  const [requestArg, ...extra] = positionals;
  if (requestArg === undefined || extra.length > 0) {
    throw usage(
      'Give the description as one quoted argument: skillforge create "<what the skill should do>" --out <folder>. Run "skillforge create --help" for the options.',
    );
  }
  const request = requestArg.trim();
  if (request === "") throw usage("The description is empty. Say what the skill should do.");
  if (request.length > MAX_REQUEST_CHARS) {
    throw usage(
      `The description is ${request.length} characters; the limit is ${MAX_REQUEST_CHARS}. Put the detail in a file and pass it with --context.`,
    );
  }
  if (values.out === undefined) {
    throw usage(
      "--out <folder> is required: it is where the skill is created, and its last part is the skill's name.",
    );
  }
  if (values.interview && values["no-interview"]) {
    throw usage("--interview and --no-interview contradict each other. Use one of them.");
  }
  const model = values.model ?? DEFAULT_MODEL;
  const timeoutMs = parseTimeoutMs("--timeout", values.timeout, DEFAULT_SESSION_TIMEOUT_MS);
  const maxRepairs = parseWhole("--max-repairs", values["max-repairs"], DEFAULT_MAX_REPAIRS);
  if (maxRepairs > MAX_REPAIRS) {
    throw usage(`--max-repairs must be between 0 and ${MAX_REPAIRS}, not ${maxRepairs}.`);
  }

  const skillDir = path.resolve(ctx.cwd, values.out);
  const name = path.basename(skillDir);
  const nameProblem = skillNameProblem(name);
  if (nameProblem === "device") {
    throw usage(
      `"${name}" is a reserved Windows device name, so the skill cannot be called that: Windows can fail to create, open or delete a file or folder with that name. Choose another name, for example "${name}-helper".`,
    );
  }
  if (nameProblem === "shape") {
    throw usage(
      `The last part of --out is the skill's name, and "${oneLine(name, 80)}" is not a valid one. Use lowercase letters, digits and single hyphens, at most ${MAX_NAME_LENGTH} characters, for example "my-skill".`,
    );
  }
  const contextFiles = await readContextFiles(values.context ?? [], ctx.cwd);
  const examples =
    values.examples === undefined
      ? null
      : await readAuthoringExamples(path.resolve(ctx.cwd, values.examples), name);
  if (examples !== null) assertContextBudget(contextFiles, examples.guidance);
  const places = await checkPlaces(
    {
      skillDir,
      recordBase: path.resolve(ctx.cwd, values.record ?? path.join(".skillforge", "authoring")),
      sandboxRoot: path.resolve(ctx.cwd, values["sandbox-root"] ?? defaultSandboxRoot()),
    },
    ctx.home,
  );
  const plan: Plan = {
    name,
    places,
    model,
    maxRepairs,
    interview: wantsInterview(values, ctx),
    contextFiles,
    examples,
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
      { baseDir: places.recordBase, kind: "create", name },
    );
    ctx.io.stderr(`Record: ${authoring.dir}\n`);

    let answers: Answer[] = [];
    if (plan.interview) {
      try {
        const interview = await planInterview(authoring, {
          request,
          context: renderContext(contextFiles),
        });
        warnings.push(...interview.warnings);
        if (interview.questions.length > 0) {
          const asked = await askQuestions(interview.questions, {
            show: (text) => ctx.io.stderr(text),
            ask: async (prompt) => (ctx.prompter ? ctx.prompter.ask(prompt) : null),
          });
          answers = asked.answers;
          warnings.push(...asked.warnings);
        }
      } finally {
        // Nothing more is asked, so stop reading the terminal during the long drafting sessions.
        ctx.prompter?.close();
      }
    }

    const draft = await draftSkill(authoring, {
      name,
      request,
      context: renderContext(contextFiles, answers),
      ...(examples ? { examplesGuidance: examples.guidance } : {}),
      maxRepairs,
    });
    const chosen = draft.loop.chosen;
    if (draft.skillDir === null || chosen === null) throw failureFor(draft, authoring);

    const copyGuard = examples
      ? await scanCopiedPassages(draft.skillDir, examples.loaded.store.examples)
      : null;
    if (copyGuard) warnings.push(...copyGuardWarnings(copyGuard));
    let candidate = draft.skillDir;
    if (examples) {
      candidate = path.join(authoring.dir, "candidate", name);
      await stageExamplesCandidate(draft.skillDir, candidate, examples.loaded.store);
    }
    const placed = await placeTree(candidate, skillDir);
    const final = await validateSkillDir(placed.dir);
    const counts = tally(final.diagnostics);
    const usageNow = authoring.usage();
    const notes = attemptNotes(draft.loop);
    const code = final.ok ? ExitCode.Ok : ExitCode.Invalid;

    showNewWarnings();

    if (values.json) {
      ctx.io.stdout(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            command: "create",
            exitCode: code,
            name,
            skillDir: placed.dir,
            files: placed.files,
            bytes: placed.bytes,
            treeSha256: placed.treeSha256,
            validation: { ok: final.ok, counts, diagnostics: final.diagnostics },
            chosenAttempt: chosen.n,
            attempts: draft.loop.attempts.map((attempt) => ({
              n: attempt.n,
              session: attempt.session,
              usable: !attempt.blocking,
              problems: attempt.problems,
            })),
            assumptions: draft.assumptions,
            interview: plan.interview ? { answers } : null,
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
      "skillforge create",
      "",
      `Created "${name}" in ${placed.dir}`,
      `  ${plural(placed.files, "file")}, ${placed.bytes} bytes, tree ${shortHash(placed.treeSha256)}, from attempt ${chosen.n} of ${draft.loop.attempts.length}`,
      final.ok
        ? `  ${OK_MARKER} "${oneLine(name, 80)}" is a valid skill (${countsText(counts)})`
        : `  Not valid (${countsText(counts)})`,
      ...diagnosticLines(final.diagnostics),
      "",
      "Review first: the decisions the model made that you did not state",
      ...recordedLines(draft.assumptions, "the model did not record any assumptions"),
    ];
    if (notes.length > 0) lines.push("", "Notes", ...notes.map((note) => `  - ${note}`));
    const spent = spentText(usageNow);
    lines.push(
      "",
      `Authoring used ${spent}. Record: ${authoring.dir}`,
      "",
      "Next steps",
      `  skillforge eval generate ${shellPath(placed.dir)}${examples ? ` --out ${shellPath(path.join(path.dirname(placed.dir), `${name}-evals`))}` : ""}`,
      `  skillforge trigger test ${shellPath(placed.dir)} --dry-run`,
    );
    ctx.io.stdout(`${lines.join("\n")}\n`);
    return code;
  } finally {
    showNewWarnings();
  }
}

export const createCommand: Command = {
  summary: "Write a new skill from a plain-English description.",
  run,
};
