import path from "node:path";
import { parseArgs } from "node:util";
import { assertFree, placeTree } from "../../authoring/place.ts";
import { type AuthoringDeps, AuthoringRun, copyOutputs } from "../../authoring/session.ts";
import {
  countCases,
  generateSuite,
  isNearMiss,
  type SuiteCounts,
  type SuiteGeneration,
} from "../../authoring/suite-generator.ts";
import { preflightGate } from "../../doctor/gate.ts";
import { type LoadedSuite, validateSuiteFile } from "../../evals/suite.ts";
import { shortHash } from "../../reporting/format.ts";
import { DEFAULT_MODEL } from "../../runtime/compat.ts";
import { resolveGitHubToken } from "../../runtime/isolation/env.ts";
import { describeLeftover } from "../../runtime/isolation/leftover.ts";
import {
  assertSafeSandboxRoot,
  defaultSandboxRoot,
  type OutputFile,
} from "../../runtime/isolation/workspace.ts";
import type { SuiteCase } from "../../schemas/suite.ts";
import { type LoadedSkill, loadSkill } from "../../skills/repository.ts";
import { isToolSidePath } from "../../skills/validator.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { hashTree } from "../../utils/fs-safe.ts";
import { canonicalize, isInside, samePath, toPosix } from "../../utils/paths.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import { listed, noUsableAttempt, spentText } from "../authoring-output.ts";
import type { CliContext, Command } from "../context.ts";
import { parseTimeoutMs, parseWhole, shellPath } from "../options.ts";
import { countsText, diagnosticLines, labelled, OK_MARKER, tally, warningLine } from "../output.ts";

const DEFAULT_POSITIVES = 10;
const DEFAULT_NEGATIVES = 10;
/** The share of negatives that should be near-misses: prompts close to the skill's job, but not it. */
const NEAR_MISS_SHARE = 0.75;
const DEFAULT_EXECUTIONS = 3;
const MAX_TRIGGER_CASES = 25;
const MAX_EXECUTIONS = 5;
const DEFAULT_SESSION_TIMEOUT_MS = 600_000;
const DEFAULT_MAX_REPAIRS = 2;
const MAX_REPAIRS = 5;
const SHOWN_PROMPT_CHARS = 100;

export const EVAL_GENERATE_HELP = `Usage: skillforge eval generate <skilldir> [options]

Asks a model to write an evaluation suite for a skill: trigger cases, prompts that should and should
not make Copilot pick the skill, and execution cases, tasks with input files and checks of the
result. The model is shown the skill as a benchmark offers it, without its evals/ folder, and works
in a temporary folder with file tools only: it cannot run commands, use the network or touch your
files.

Each execution case comes with a reference output, the files a correct run creates or changes.
Every check is run on the untouched input files, where it must fail, and on the input files with
the reference output laid over them, where it must pass. A check that fails either test, or a suite
that "skillforge validate" rejects, is sent back for repair. Too few cases, or prompts that name the
skill, are sent back too, but do not stop the suite from being written. Nothing is written to the
suite's folder until an attempt is usable.

Options:
${labelled([
  [
    "--out <file>",
    "The suite file to write. Its folder must not exist yet, or be empty, because the fixture and reference folders go beside it. Default: <skilldir>/evals/evals.json, where the benchmark commands look.",
  ],
  [
    "--positives <n>",
    `Trigger cases the skill should be picked for, 0 to ${MAX_TRIGGER_CASES}. Default ${DEFAULT_POSITIVES}.`,
  ],
  [
    "--negatives <n>",
    `Trigger cases it should not be picked for, 0 to ${MAX_TRIGGER_CASES}. Default ${DEFAULT_NEGATIVES}.`,
  ],
  [
    "--near-misses <n>",
    `How many of the negatives must be near-misses, close to the skill's job but not it. Default: ${NEAR_MISS_SHARE * 100}% of --negatives, rounded up.`,
  ],
  [
    "--executions <n>",
    `Execution cases, each with its own input files and reference output, 0 to ${MAX_EXECUTIONS}. Default ${DEFAULT_EXECUTIONS}.`,
  ],
  ["--model <id>", `The model. Default: ${DEFAULT_MODEL}.`],
  [
    "--timeout <seconds>",
    `The longest one session may take. Default ${DEFAULT_SESSION_TIMEOUT_MS / 1000}.`,
  ],
  [
    "--max-repairs <n>",
    `Repair sessions that may follow the first attempt, 0 to ${MAX_REPAIRS}. Default ${DEFAULT_MAX_REPAIRS}.`,
  ],
  ["--record <dir>", "Where the record of the sessions is kept. Default: ./.skillforge/authoring."],
  [
    "--sandbox-root <dir>",
    "Where each session's temporary workspace is made. Default: <temp>/skillforge.",
  ],
  ["--dry-run", "Show the plan and exit. No model session starts and no sign-in is needed."],
  ["--json", "Print the result as JSON on stdout. Progress still goes to stderr."],
  ["-h, --help", "Show this help."],
])}

Every model session counts against your Copilot premium requests, at the model's rate. The suite is
the model's output: read its prompts and checks before you trust a score measured with it. The
checks are only ever evaluated by skillforge; nothing the model wrote is run.

Exit codes: 0 written, 2 usage error, 3 the skill is invalid or no attempt produced a usable suite
(nothing was written), 4 this machine cannot run sessions (see "skillforge doctor"), 5 a session
timed out, was cancelled or could not be used, 6 refused by a safety policy (for example the suite's
folder already has files).
`;

const OPTIONS = {
  out: { type: "string" },
  positives: { type: "string" },
  negatives: { type: "string" },
  "near-misses": { type: "string" },
  executions: { type: "string" },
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

function bounded(flag: string, text: string | undefined, fallback: number, max: number): number {
  const value = parseWhole(flag, text, fallback);
  if (value > max) throw usage(`${flag} must be between 0 and ${max}, not ${value}.`);
  return value;
}

function parseCounts(values: {
  positives?: string | undefined;
  negatives?: string | undefined;
  "near-misses"?: string | undefined;
  executions?: string | undefined;
}): SuiteCounts {
  const positives = bounded("--positives", values.positives, DEFAULT_POSITIVES, MAX_TRIGGER_CASES);
  const negatives = bounded("--negatives", values.negatives, DEFAULT_NEGATIVES, MAX_TRIGGER_CASES);
  const executions = bounded("--executions", values.executions, DEFAULT_EXECUTIONS, MAX_EXECUTIONS);
  if (positives + negatives + executions === 0) {
    throw usage("Ask for at least one case: --positives, --negatives and --executions are all 0.");
  }
  const nearMisses = parseWhole(
    "--near-misses",
    values["near-misses"],
    Math.ceil(negatives * NEAR_MISS_SHARE),
  );
  if (nearMisses > negatives) {
    throw usage(
      `--near-misses cannot be more than --negatives (${negatives}): a near-miss is a negative case.`,
    );
  }
  return { positives, negatives, nearMisses, executions };
}

interface Places {
  /** The suite file, as the user named it, made absolute. */
  suiteFile: string;
  suiteDir: string;
  recordBase: string;
  sandboxRoot: string;
}

/**
 * Refuses a bad destination before any session is paid for. A suite inside the skill but outside
 * evals/ would be offered to the model with the skill. The suite's folder must be free, and the
 * record and the sandboxes may be made neither in the skill, nor in the suite's folder, which has
 * to stay empty until the finished suite is moved in.
 */
async function checkPlaces(
  skill: LoadedSkill,
  wanted: { suiteFile: string; recordBase: string; sandboxRoot: string },
  home: string,
): Promise<Places> {
  const suiteDir = path.dirname(wanted.suiteFile);
  const canonicalFile = await canonicalize(wanted.suiteFile);
  if (isInside(skill.dir, canonicalFile)) {
    const relative = toPosix(path.relative(skill.dir, canonicalFile));
    if (!isToolSidePath(relative)) {
      throw usage(
        `The suite file ${wanted.suiteFile} is inside the skill folder but outside evals/, so every benchmark would show it, with the checks, to the model it grades. Put it under ${path.join(skill.dir, "evals")}, or outside the skill folder.`,
      );
    }
  }
  const canonicalSuiteDir = path.dirname(canonicalFile);
  const record = await canonicalize(wanted.recordBase);
  const sandboxRoot = await assertSafeSandboxRoot(wanted.sandboxRoot, home);
  const helpers: ReadonlyArray<readonly [string, string, string]> = [
    ["record folder", record, "--record"],
    ["sandbox folder", sandboxRoot, "--sandbox-root"],
  ];
  for (const [what, dir, flag] of helpers) {
    if (isInside(skill.dir, dir)) {
      throw usage(
        `The ${what} ${dir} is inside the skill folder ${skill.dir}. It holds copies of the skill and the suite, so keep it out of the skill: choose another place with ${flag} <dir>.`,
      );
    }
    if (isInside(canonicalSuiteDir, dir)) {
      throw usage(
        `The ${what} ${dir} is inside the suite's folder ${suiteDir}, which must stay empty until the suite is placed. Choose another place with ${flag} <dir>.`,
      );
    }
  }
  try {
    await assertFree(suiteDir);
  } catch (error) {
    if (!(error instanceof SkillforgeError) || error.code !== "ARTIFACT_EXISTS") throw error;
    const elsewhere = path.join(skill.dir, "evals", "generated", "evals.json");
    throw new SkillforgeError(
      "ARTIFACT_EXISTS",
      `${error.message} The suite's fixture and reference folders go beside the suite file, so its folder must be new or empty. Write it somewhere else with --out <file>, for example --out ${shellPath(elsewhere)}.`,
    );
  }
  return { suiteFile: wanted.suiteFile, suiteDir, recordBase: record, sandboxRoot };
}

interface Plan {
  skill: LoadedSkill;
  places: Places;
  counts: SuiteCounts;
  model: string;
  maxRepairs: number;
}

function wantedText(counts: SuiteCounts): string {
  return `${counts.positives} positive, ${counts.negatives} negative (at least ${counts.nearMisses} near-miss${
    counts.nearMisses === 1 ? "" : "es"
  }), ${counts.executions} execution`;
}

function printDryRun(plan: Plan, json: boolean, ctx: CliContext): void {
  const sessions = 1 + plan.maxRepairs;
  if (json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "eval generate",
          dryRun: true,
          name: plan.skill.name,
          suiteFile: plan.places.suiteFile,
          counts: plan.counts,
          model: plan.model,
          maxRepairs: plan.maxRepairs,
          maxSessions: sessions,
          record: plan.places.recordBase,
          sandboxRoot: plan.places.sandboxRoot,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  ctx.io.stdout(
    `${[
      "skillforge eval generate (dry run)",
      "",
      labelled([
        ["Skill", `${plan.skill.name} (${plan.skill.dir})`],
        [
          "Suite file",
          `${plan.places.suiteFile} (nothing is written there until an attempt is usable)`,
        ],
        ["Cases", wantedText(plan.counts)],
        ["Model", plan.model],
        ["Sessions", `at most ${sessions}: 1 to write, up to ${plural(plan.maxRepairs, "repair")}`],
        ["Record", plan.places.recordBase],
        ["Sandboxes", plan.places.sandboxRoot],
      ]),
      "",
      "Nothing was started. Run again without --dry-run to write the suite.",
    ].join("\n")}\n`,
  );
}

/** What the model did that the person should know about, in plain sentences. */
function notesFor(generation: SuiteGeneration): string[] {
  const notes: string[] = [];
  const work = generation.loop.chosen?.value.work;
  if (work && work.skillChanged.length > 0) {
    notes.push(
      `The model changed ${plural(work.skillChanged.length, "file")} of the skill, which it was told not to touch. The changes were thrown away: ${listed(work.skillChanged)}.`,
    );
  }
  if (work && work.stray.length > 0) {
    notes.push(
      `The model wrote ${plural(work.stray.length, "file")} outside suite/evals.json, suite/fixtures/ and suite/reference/. They were left out: ${listed(work.stray)}.`,
    );
  }
  if (work && work.writtenElsewhere.length > 0) {
    notes.push(
      `The model wrote ${plural(work.writtenElsewhere.length, "file")} outside its working directory, where nothing is kept: ${listed(work.writtenElsewhere)}.`,
    );
  }
  if (work && work.rejected.length > 0) {
    notes.push(
      `The sandbox refused ${plural(work.rejected.length, "action")} the model tried: ${listed(work.rejected)}.`,
    );
  }
  if (generation.loop.stoppedBy) {
    notes.push(
      `A repair session failed, so the earlier attempt was used: ${oneLine(generation.loop.stoppedBy.message, 300)}`,
    );
  }
  return notes;
}

/** Copies the chosen attempt's suite, files only, with the suite file under the name --out gives. */
async function stage(suiteDir: string, staging: string, fileName: string): Promise<void> {
  const tree = await hashTree(suiteDir);
  const files: OutputFile[] = tree.files.map((file) => ({
    ...file,
    absolutePath: path.join(suiteDir, ...file.relativePath.split("/")),
    status: "unchanged",
  }));
  await copyOutputs(files, staging, (relative) =>
    relative === "evals.json" ? fileName : relative,
  );
}

function checksOf(testCase: SuiteCase): number {
  return testCase.kind === "execution"
    ? testCase.assertions.length + testCase.expectedArtifacts.length
    : 0;
}

function casesJson(loaded: LoadedSuite): unknown[] {
  return loaded.suite.cases.map((testCase) =>
    testCase.kind === "trigger"
      ? {
          id: testCase.id,
          kind: testCase.kind,
          prompt: testCase.prompt,
          shouldInvoke: testCase.shouldInvoke,
          nearMiss: isNearMiss(testCase),
          fixture: testCase.fixture ?? null,
        }
      : {
          id: testCase.id,
          kind: testCase.kind,
          prompt: testCase.prompt,
          fixture: testCase.fixture ?? null,
          checks: checksOf(testCase),
        },
  );
}

function caseLines(loaded: LoadedSuite): string[] {
  const cases = loaded.suite.cases;
  const width = Math.max(...cases.map((c) => c.id.length));
  return cases.map((testCase) => {
    const prompt = oneLine(testCase.prompt, SHOWN_PROMPT_CHARS);
    if (testCase.kind === "execution") {
      return `  = ${testCase.id.padEnd(width)}  ${prompt} (${plural(checksOf(testCase), "check")})`;
    }
    const marker = testCase.shouldInvoke ? "+" : "-";
    const tag = isNearMiss(testCase) ? " (near-miss)" : "";
    return `  ${marker} ${testCase.id.padEnd(width)}  ${prompt}${tag}`;
  });
}

function summaryText(loaded: LoadedSuite): string {
  const counts = countCases(loaded);
  const executions =
    counts.execution === 0
      ? "no execution cases"
      : `${counts.execution} execution with ${plural(counts.checks, "check")}`;
  return `${plural(counts.trigger + counts.execution, "case")}: ${counts.trigger} trigger (${counts.positive} positive, ${counts.negative} negative, ${counts.nearMiss} near-miss), ${executions}`;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true }),
  );
  if (values.help) {
    ctx.io.stdout(EVAL_GENERATE_HELP);
    return ExitCode.Ok;
  }
  const [skillArg, ...extra] = positionals;
  if (skillArg === undefined || extra.length > 0) {
    throw usage(
      'Give exactly one skill folder: skillforge eval generate <skilldir>. Run "skillforge eval generate --help" for the options.',
    );
  }
  if (values.out !== undefined && path.extname(values.out).toLowerCase() !== ".json") {
    throw usage(
      `--out must name a .json file, such as evals.json, not "${oneLine(values.out, 200)}". The fixture and reference folders go beside it.`,
    );
  }
  const counts = parseCounts(values);
  const model = values.model ?? DEFAULT_MODEL;
  const timeoutMs = parseTimeoutMs("--timeout", values.timeout, DEFAULT_SESSION_TIMEOUT_MS);
  const maxRepairs = bounded(
    "--max-repairs",
    values["max-repairs"],
    DEFAULT_MAX_REPAIRS,
    MAX_REPAIRS,
  );

  const skill = await loadSkill(path.resolve(ctx.cwd, skillArg));
  const defaultSuiteFile = path.join(skill.dir, "evals", "evals.json");
  const places = await checkPlaces(
    skill,
    {
      suiteFile: values.out === undefined ? defaultSuiteFile : path.resolve(ctx.cwd, values.out),
      recordBase: path.resolve(ctx.cwd, values.record ?? path.join(".skillforge", "authoring")),
      sandboxRoot: path.resolve(ctx.cwd, values["sandbox-root"] ?? defaultSandboxRoot()),
    },
    ctx.home,
  );
  const plan: Plan = { skill, places, counts, model, maxRepairs };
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
      { baseDir: places.recordBase, kind: "eval-generate", name: skill.name },
    );
    ctx.io.stderr(`Record: ${authoring.dir}\n`);

    const generation = await generateSuite(authoring, { skill, counts, maxRepairs });
    const chosen = generation.loop.chosen;
    if (generation.suiteDir === null || chosen === null) {
      throw noUsableAttempt("suite", "INVALID_SUITE", generation.loop, authoring);
    }

    const staging = path.join(authoring.dir, "output");
    await stage(generation.suiteDir, staging, path.basename(places.suiteFile));
    const placed = await placeTree(staging, places.suiteDir);
    const final = await validateSuiteFile(places.suiteFile, {
      skillName: skill.name,
      skillDir: skill.dir,
    });
    const loaded = final.loaded ?? chosen.value.validation.loaded;
    const validationCounts = tally(final.diagnostics);
    const usageNow = authoring.usage();
    const notes = notesFor(generation);
    const code = final.ok ? ExitCode.Ok : ExitCode.Invalid;

    showNewWarnings();

    if (values.json) {
      ctx.io.stdout(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            command: "eval generate",
            exitCode: code,
            name: skill.name,
            suiteFile: places.suiteFile,
            files: placed.files,
            bytes: placed.bytes,
            treeSha256: placed.treeSha256,
            counts: loaded ? countCases(loaded) : null,
            validation: { ok: final.ok, counts: validationCounts, diagnostics: final.diagnostics },
            chosenAttempt: chosen.n,
            attempts: generation.loop.attempts.map((attempt) => ({
              n: attempt.n,
              session: attempt.session,
              usable: !attempt.blocking,
              problems: attempt.problems,
            })),
            problems: chosen.problems,
            cases: loaded ? casesJson(loaded) : [],
            proofs: chosen.value.proofs,
            notes,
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
      "skillforge eval generate",
      "",
      `Wrote a suite for "${skill.name}" to ${places.suiteFile}`,
      `  ${plural(placed.files, "file")}, ${placed.bytes} bytes, tree ${shortHash(placed.treeSha256)}, from attempt ${chosen.n} of ${generation.loop.attempts.length}`,
    ];
    if (loaded) lines.push(`  ${summaryText(loaded)}`);
    if (chosen.value.proofs.length > 0) {
      lines.push("  every check fails on the untouched fixture and passes on the reference output");
    }
    lines.push(
      final.ok && final.loaded
        ? `  ${OK_MARKER} "${oneLine(final.loaded.id, 80)}" is a valid suite (${countsText(validationCounts)})`
        : `  Not valid (${countsText(validationCounts)})`,
      ...diagnosticLines(final.diagnostics, places.suiteFile),
    );
    if (chosen.problems.length > 0) {
      lines.push(
        "",
        "Still to fix: the suite is usable, but these were not settled",
        ...chosen.problems.map((problem) => `  - ${oneLine(problem, 600)}`),
      );
    }
    if (loaded) {
      lines.push(
        "",
        "Review first: the cases (+ should pick the skill, - should not, = execution)",
        ...caseLines(loaded),
      );
    }
    if (notes.length > 0) lines.push("", "Notes", ...notes.map((note) => `  - ${note}`));
    const suiteFlag = samePath(places.suiteFile, defaultSuiteFile)
      ? ""
      : ` --suite ${shellPath(places.suiteFile)}`;
    lines.push(
      "",
      `Authoring used ${spentText(usageNow)}. Record: ${authoring.dir}`,
      "",
      "Next steps",
      `  skillforge trigger test ${shellPath(skill.dir)}${suiteFlag} --dry-run`,
      `  skillforge eval run ${shellPath(skill.dir)}${suiteFlag} --dry-run`,
    );
    ctx.io.stdout(`${lines.join("\n")}\n`);
    return code;
  } finally {
    showNewWarnings();
  }
}

export const evalGenerateCommand: Command = {
  summary: "Write an evaluation suite for a skill, with checks proven on reference outputs.",
  run,
};
