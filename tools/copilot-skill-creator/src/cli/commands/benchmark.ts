import { randomInt } from "node:crypto";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  checkOptions,
  checkPlacement,
  DEFAULT_CONCURRENCY,
  DEFAULT_TIMEOUT_MS,
  type ExecuteDeps,
  type ExecuteOptions,
  type ExecutionResult,
  executeBenchmark,
  gradingWarnings,
  MAX_CONCURRENCY,
} from "../../evals/executor.ts";
import {
  buildPlan,
  DEFAULT_MAX_RUNS,
  DEFAULT_REPEATS,
  judgeSessionsText,
  MAX_REPEATS,
  type Selection,
} from "../../evals/plan.ts";
import { loadSuite } from "../../evals/suite.ts";
import { prepareTaste } from "../../evals/taste-config.ts";
import { parseTasteJudge } from "../../evals/taste-judge.ts";
import { finalizeBenchmark } from "../../reporting/benchmark.ts";
import { renderConsole } from "../../reporting/console.ts";
import { armLabel } from "../../reporting/format.ts";
import { DEFAULT_MODEL } from "../../runtime/compat.ts";
import type { ActivationMode } from "../../runtime/copilot/types.ts";
import { resolveGitHubToken } from "../../runtime/isolation/env.ts";
import { describeLeftover } from "../../runtime/isolation/leftover.ts";
import type { Arm, BenchmarkKind, TriggerRule } from "../../schemas/run.ts";
import { assertComparableBaseline, type LoadedSkill, loadSkill } from "../../skills/repository.ts";
import { resolveSkillVersion } from "../../skills/snapshots.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { canonicalize, isInside } from "../../utils/paths.ts";
import { oneLine, plural, showControls } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext } from "../context.ts";
import { listValues, parseTimeoutMs, parseWhole, shellPath } from "../options.ts";
import { formatProgress, labelled, warningLine } from "../output.ts";
import { CERTAINTY_OPTIONS, certaintyBar } from "./certainty.ts";

export interface BenchmarkSpec {
  kind: BenchmarkKind;
  /** How the command is typed, for messages. */
  name: "trigger test" | "eval run";
  help: string;
}

const OPTIONS = {
  ...CERTAINTY_OPTIONS,
  certainty: { type: "string" },
  suite: { type: "string" },
  repeats: { type: "string" },
  model: { type: "string" },
  timeout: { type: "string" },
  out: { type: "string" },
  "sandbox-root": { type: "string" },
  seed: { type: "string" },
  concurrency: { type: "string" },
  "max-runs": { type: "string" },
  case: { type: "string", multiple: true },
  tags: { type: "string", multiple: true },
  baseline: { type: "string" },
  "skip-baseline": { type: "boolean" },
  "grader-model": { type: "string" },
  "blind-compare": { type: "boolean" },
  "taste-judge": { type: "string" },
  activation: { type: "string" },
  "trigger-rule": { type: "string" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

function parseActivation(value: string | undefined): ActivationMode | undefined {
  if (value === undefined || value === "auto" || value === "forced") return value;
  throw usage(`--activation must be auto or forced, not ${JSON.stringify(value)}.`);
}

function parseTriggerRule(value: string | undefined): TriggerRule | undefined {
  if (value === undefined || value === "any-time" || value === "first-tool") return value;
  throw usage(`--trigger-rule must be any-time or first-tool, not ${JSON.stringify(value)}.`);
}

const COMMON_OPTION_ROWS: readonly (readonly [string, string])[] = [
  ["--suite <file>", "The evaluation suite. Default: <skilldir>/evals/evals.json."],
  ["--repeats <n>", `Trials per case. Default ${DEFAULT_REPEATS}, at most ${MAX_REPEATS}.`],
  ["--model <id>", `The model. Default: ${DEFAULT_MODEL}.`],
  ["--timeout <seconds>", `The longest one trial may take. Default ${DEFAULT_TIMEOUT_MS / 1000}.`],
  ["--case <id>", "Run only this case. Repeat the option, or use commas, for several."],
  ["--tags <a,b>", "Run only the cases that carry one of these tags."],
  ["--out <dir>", "Where the benchmark folder is made. Default: ./.skillforge/runs."],
  [
    "--sandbox-root <dir>",
    "Where each trial's temporary workspace is made. Default: <temp>/skillforge.",
  ],
  [
    "--concurrency <n>",
    `Trials to run at once. Default ${DEFAULT_CONCURRENCY}, at most ${MAX_CONCURRENCY}. A high number may trigger rate limits, and a trial that fails that way is not scored.`,
  ],
  ["--max-runs <n>", `Refuse a plan of more than n model sessions. Default ${DEFAULT_MAX_RUNS}.`],
  ["--dry-run", "Show the plan and exit. No model session starts and no sign-in is needed."],
  ["--json", "Print the result as JSON on stdout. Progress still goes to stderr."],
  ["-h, --help", "Show this help."],
];

/** The help text of a benchmark command: its own intro and options, then the shared ones. */
export function benchmarkHelp(
  name: BenchmarkSpec["name"],
  intro: string,
  ownRows: readonly (readonly [string, string])[] = [],
): string {
  return `Usage: skillforge ${name} <skilldir> [options]

${intro}

Options:
${labelled([...COMMON_OPTION_ROWS.slice(0, 1), ...ownRows, ...COMMON_OPTION_ROWS.slice(1)])}

The progress of the run goes to stderr and the report to stdout. A skill that is not picked, or
that fails its checks, is a result and does not change the exit code.

Exit codes: 0 every planned trial ran and could be scored, 2 usage error, 3 invalid skill or suite,
4 this machine cannot run sessions (see "skillforge doctor"), 5 some trials could not be scored or
the run stopped early, 6 refused by a safety policy.
`;
}

async function isFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null))?.isFile() === true;
}

interface ArmOptions {
  baseline?: string | undefined;
  "skip-baseline"?: boolean | undefined;
  seed?: string | undefined;
}

function armsFor(spec: BenchmarkSpec, values: ArmOptions): Arm[] {
  const { baseline } = values;
  const skip = values["skip-baseline"] === true;
  if (spec.kind === "trigger") {
    if (skip) {
      throw usage(
        "--skip-baseline does not apply to a trigger test. Omit --baseline to run only the candidate.",
      );
    }
    if (baseline === "none" || baseline?.trim() === "") {
      throw usage(
        "For a trigger test, --baseline needs a skill folder or a snapshot path. Omit it to run only the candidate.",
      );
    }
    if (baseline !== undefined) return ["with_skill", "previous_skill"];
    if (values.seed !== undefined) {
      throw usage(
        "--seed only decides which arm of a pair runs first. Give --baseline <folder> to pair a trigger test.",
      );
    }
    return ["with_skill"];
  }
  if (skip) {
    if (baseline !== undefined) {
      throw usage("--skip-baseline runs no baseline, so --baseline has nothing to choose.");
    }
    return ["with_skill"];
  }
  if (baseline === undefined || baseline === "none") return ["with_skill", "without_skill"];
  if (baseline.trim() === "") throw usage("--baseline needs a folder path or none.");
  return ["with_skill", "previous_skill"];
}

async function loadBaseline(
  folder: string,
  cwd: string,
  candidate: LoadedSkill,
): Promise<NonNullable<ExecuteOptions["baseline"]>> {
  try {
    const { skillDir, storeSnapshotId, offeredSha256 } = await resolveSkillVersion(
      path.resolve(cwd, folder),
    );
    const skill = await loadSkill(skillDir);
    if (offeredSha256 !== null && skill.treeSha256 !== offeredSha256) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        "The snapshot changed after it was verified; choose an intact snapshot or create a new one.",
      );
    }
    assertComparableBaseline(candidate, skill);
    return { skill, storeSnapshotId };
  } catch (error) {
    if (!(error instanceof SkillforgeError)) throw error;
    throw new SkillforgeError(error.code, `--baseline ${shellPath(folder)}: ${error.message}`, {
      cause: error,
      details: error.details,
    });
  }
}

function listIds(ids: readonly string[], limit = 12): string {
  const shown = ids.slice(0, limit).join(", ");
  return ids.length > limit ? `${shown}, and ${ids.length - limit} more` : shown;
}

/** A finish with anything left behind is not a clean one: a process may run on, or a folder remain. */
function exitCodeFor(result: ExecutionResult): number {
  const complete =
    !result.aborted &&
    result.recorded === result.planned &&
    result.invalid === 0 &&
    (result.tasteFailures ?? 0) === 0 &&
    result.leftovers.length === 0;
  return complete ? ExitCode.Ok : ExitCode.Incomplete;
}

/** Tells the reader how to get the report of a benchmark that did not finish cleanly. */
function withReportHint(error: unknown, runDir: string | undefined): unknown {
  if (!(error instanceof SkillforgeError) || runDir === undefined) return error;
  return new SkillforgeError(
    error.code,
    `${error.message}\nTo report what was recorded, run: skillforge report ${shellPath(runDir)}`,
    { details: error.details, cause: error },
  );
}

function recordedRunDir(error: unknown): string | undefined {
  const runDir = error instanceof SkillforgeError ? error.details?.runDir : undefined;
  return typeof runDir === "string" ? runDir : undefined;
}

interface Planned {
  cases: readonly { id: string }[];
  trials: number;
  /** The most sessions that grade rubric criteria, besides the trials. */
  graderSessions: number;
  tasteSessions: number;
  /** The most blind comparison sessions, besides the trials. */
  comparisonSessions: number;
}

/** What the grader model does in this plan, for the dry run. */
function graderJobs(planned: Planned): string {
  const jobs = [
    ...(planned.graderSessions > 0 ? ["grades the rubric criteria"] : []),
    ...(planned.tasteSessions > 0 ? ["judges taste"] : []),
    ...(planned.comparisonSessions > 0 ? ["compares the outputs blind"] : []),
  ];
  return jobs.join(" and ");
}

function printDryRun(
  spec: BenchmarkSpec,
  options: ExecuteOptions,
  planned: Planned,
  json: boolean,
  ctx: CliContext,
  baselineFolder: string | undefined,
): void {
  const baseline =
    options.baseline === undefined
      ? undefined
      : {
          name: options.baseline.skill.name,
          dir: options.baseline.skill.dir,
          storeSnapshotId: options.baseline.storeSnapshotId,
        };
  const armLabels = Object.fromEntries(
    options.arms.map((arm) => [arm, armLabel(arm, options.arms)]),
  );
  const extraSessions = planned.graderSessions + planned.comparisonSessions + planned.tasteSessions;
  const graderModel = extraSessions > 0 ? (options.graderModel ?? options.model) : null;
  if (json) {
    const result = {
      schemaVersion: 1,
      command: spec.name,
      dryRun: true,
      skill: { name: options.skill.name, dir: options.skill.dir },
      suite: { id: options.suite.id, file: options.suite.file },
      model: options.model,
      graderModel,
      blindCompare: options.blindCompare === true,
      activationMode: options.activationMode ?? "auto",
      ...(options.kind === "trigger" ? { triggerRule: options.triggerRule ?? "any-time" } : {}),
      repeats: options.repeats,
      arms: options.arms,
      ...(baseline === undefined ? {} : { baseline, armLabels }),
      cases: planned.cases.map((testCase) => testCase.id),
      trials: planned.trials,
      graderSessions: planned.graderSessions,
      ...(options.tasteJudge === undefined
        ? {}
        : { tasteSessions: planned.tasteSessions, tasteJudge: options.tasteJudge }),
      comparisonSessions: planned.comparisonSessions,
      sessions: planned.trials + extraSessions,
      concurrency: options.concurrency,
      timeoutMs: options.timeoutMs,
      maxRuns: options.maxRuns,
      outDir: options.baseDir,
    };
    ctx.io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const caseNoun = options.kind === "trigger" ? "trigger case" : "execution case";
  const shape = `${plural(planned.cases.length, "case")} x ${plural(options.repeats, "repeat")} x ${plural(options.arms.length, "arm")}`;
  const extras = judgeSessionsText(planned);
  const sessions =
    extras === null
      ? `${planned.trials}  (${shape})`
      : `${planned.trials + extraSessions}  (${plural(planned.trials, "trial")}: ${shape}, ${extras})`;
  const rows: (readonly [string, string])[] = [
    ["skill", `${oneLine(options.skill.name, 80)}  (${options.skill.dir})`],
    ...(baseline === undefined
      ? []
      : [
          [
            "baseline",
            `${baseline.name}  (${showControls(baselineFolder ?? baseline.dir)}${baseline.storeSnapshotId === null ? "" : `; snapshot ${baseline.storeSnapshotId}`})`,
          ] as const,
        ]),
    ["suite", `${oneLine(options.suite.id, 80)}  (${options.suite.file})`],
    [
      "cases",
      `${plural(planned.cases.length, caseNoun)}: ${listIds(planned.cases.map((c) => c.id))}`,
    ],
    ["repeats", String(options.repeats)],
    ["arms", Object.values(armLabels).join(", ")],
    ...(options.kind === "trigger"
      ? [["trigger rule", options.triggerRule ?? "any-time"] as const]
      : []),
    ...(options.activationMode === "forced"
      ? [
          [
            "activation",
            `forced  (the skill is injected into ${baseline ? "both versions' trials" : "each with-skill trial"}, as /${options.skill.name} would)`,
          ] as const,
        ]
      : []),
    ["model", options.model],
    ...(graderModel === null
      ? []
      : [["grader model", `${graderModel}  (${graderJobs(planned)})`] as const]),
    ["model sessions", sessions],
    ["concurrency", String(options.concurrency)],
    ["results go to", options.baseDir],
  ];
  ctx.io.stdout(
    [
      `skillforge ${spec.name}: dry run, no model session was started`,
      "",
      labelled(rows),
      "",
      "Each model session uses your Copilot quota; skillforge does not estimate what that costs.",
      "Run the same command without --dry-run to start.",
      "",
    ].join("\n"),
  );
}

export async function runBenchmarkCommand(
  spec: BenchmarkSpec,
  args: readonly string[],
  ctx: CliContext,
): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true }),
  );
  if (values.help) {
    ctx.io.stdout(spec.help);
    return ExitCode.Ok;
  }
  const [skillArg, ...extra] = positionals;
  if (skillArg === undefined || extra.length > 0) {
    throw usage(
      `Give exactly one skill folder: skillforge ${spec.name} <skilldir>. Run "skillforge ${spec.name} --help" for the options.`,
    );
  }
  const arms = armsFor(spec, values);
  const repeats = parseWhole("--repeats", values.repeats, DEFAULT_REPEATS);
  const concurrency = parseWhole("--concurrency", values.concurrency, DEFAULT_CONCURRENCY);
  const maxRuns = parseWhole("--max-runs", values["max-runs"], DEFAULT_MAX_RUNS);
  const seed = parseWhole("--seed", values.seed, randomInt(2 ** 31));
  const timeoutMs = parseTimeoutMs("--timeout", values.timeout, DEFAULT_TIMEOUT_MS);
  const selection: Selection = { caseIds: listValues(values.case), tags: listValues(values.tags) };
  const activationMode = parseActivation(values.activation);
  const triggerRule = parseTriggerRule(values["trigger-rule"]);
  const tasteJudge = parseTasteJudge(values["taste-judge"]);

  const skill = await loadSkill(path.resolve(ctx.cwd, skillArg));
  const baselineFolder = values.baseline === "none" ? undefined : values.baseline;
  const baseline =
    baselineFolder === undefined ? undefined : await loadBaseline(baselineFolder, ctx.cwd, skill);
  const defaultSuite = path.join(skill.dir, "evals", "evals.json");
  if (values.suite === undefined && !(await isFile(defaultSuite))) {
    throw usage(`No suite was given, and there is none at ${defaultSuite}. Pass --suite <file>.`);
  }
  const suite = await loadSuite(
    values.suite === undefined ? defaultSuite : path.resolve(ctx.cwd, values.suite),
    { skillName: skill.name, skillDir: skill.dir, allowTaste: spec.kind === "eval" },
  );

  const baseDir = path.resolve(ctx.cwd, values.out ?? path.join(".skillforge", "runs"));
  if (values.out === undefined && isInside(skill.dir, await canonicalize(baseDir))) {
    throw usage(
      `The default results folder ${baseDir} is inside the skill folder ${skill.dir}. ` +
        "Run skillforge from another folder, or choose where results go with --out <dir>.",
    );
  }

  const options: ExecuteOptions = {
    skill,
    ...(baseline === undefined ? {} : { baseline }),
    suite,
    kind: spec.kind,
    baseDir,
    model: values.model ?? DEFAULT_MODEL,
    repeats,
    seed,
    concurrency,
    timeoutMs,
    maxRuns,
    arms,
    selection,
    ...(tasteJudge === undefined ? {} : { tasteJudge }),
    ...(values["anchor-count"] === undefined
      ? {}
      : { anchorCount: parseWhole("--anchor-count", values["anchor-count"], 2) }),
    ...(values.certainty === undefined
      ? {}
      : { certaintyFile: path.resolve(ctx.cwd, values.certainty) }),
    certaintyBar: certaintyBar(values),
    ...(values["grader-model"] === undefined ? {} : { graderModel: values["grader-model"] }),
    ...(values["blind-compare"] === true ? { blindCompare: true } : {}),
    ...(activationMode === undefined ? {} : { activationMode }),
    ...(triggerRule === undefined ? {} : { triggerRule }),
    ...(values["sandbox-root"] === undefined
      ? {}
      : { sandboxRoot: path.resolve(ctx.cwd, values["sandbox-root"]) }),
  };

  // The plan and the places for results and workspaces are checked before the SDK is loaded, so
  // a bad --case, --max-runs or --out fails at once, and a dry run reports it too.
  checkOptions(options);
  if (
    tasteJudge !== "ai" &&
    [
      values.certainty,
      values["anchor-count"],
      values["min-held-aside"],
      values["min-lower-bound"],
    ].some((v) => v !== undefined)
  ) {
    throw usage("--certainty, --anchor-count and certainty bar options require --taste-judge ai.");
  }
  const plan = buildPlan(suite, {
    kind: spec.kind,
    repeats,
    arms,
    seed,
    selection,
    maxRuns,
    ...(tasteJudge === undefined ? {} : { tasteJudge }),
    ...(options.blindCompare === true ? { blindCompare: true } : {}),
  });
  const taste = await prepareTaste(options, skill.dir, options.graderModel ?? options.model);
  await checkPlacement(options, plan, ctx.home);
  if (values["dry-run"]) {
    if (taste !== null && "certainty" in taste && taste.certainty.state !== "current") {
      ctx.io.stderr(
        warningLine(
          `judge unverified (${taste.certainty.state}): ${taste.certainty.reasons.join("; ")}`,
        ),
      );
    }
    for (const warning of gradingWarnings(options, plan)) {
      ctx.io.stderr(warningLine(warning));
    }
    printDryRun(
      spec,
      options,
      {
        cases: plan.cases,
        trials: plan.trials.length,
        graderSessions: plan.graderSessions,
        tasteSessions: plan.tasteSessions,
        comparisonSessions: plan.comparisonSessions,
      },
      values.json === true,
      ctx,
      baselineFolder,
    );
    return ExitCode.Ok;
  }

  const created = await ctx.loadRuntime();
  const token = resolveGitHubToken(ctx.env, ctx.platform);
  let finished = 0;
  let compared = 0;
  const deps: ExecuteDeps = {
    runner: created.runner,
    sdkVersion: created.sdkVersion,
    toolVersion: ctx.version,
    environment: { os: `${os.type()} ${os.release()} ${os.arch()}`, node: ctx.nodeVersion },
    platform: ctx.platform,
    home: ctx.home,
    knownSecrets: token ? [token.token] : [],
    tokenSource: created.tokenSource,
    runtimeVariables: created.influentialVariables,
    addedPathDirs: created.addedPathDirs,
    onProgress: (event) => {
      if (event.type === "trial-done") finished += 1;
      if (event.type === "compare-done") compared += 1;
      const line = formatProgress(
        event,
        event.type === "compare-done" ? compared : finished,
        options.arms,
      );
      if (line !== null) ctx.io.stderr(`${line}\n`);
    },
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  };

  let result: ExecutionResult;
  try {
    result = await executeBenchmark(options, deps);
  } catch (error) {
    throw withReportHint(error, recordedRunDir(error));
  }
  for (const warning of result.warnings) ctx.io.stderr(warningLine(warning));
  // The real folder is shown here and nowhere else: it is on this screen, not in any artifact.
  for (const leftover of result.leftovers) ctx.io.stderr(warningLine(describeLeftover(leftover)));

  let finalized: Awaited<ReturnType<typeof finalizeBenchmark>>;
  try {
    finalized = await finalizeBenchmark(result.runDir);
  } catch (error) {
    throw withReportHint(error, result.runDir);
  }

  const code = exitCodeFor(result);
  if (values.json) {
    const output = {
      schemaVersion: 1,
      command: spec.name,
      exitCode: code,
      runDir: result.runDir,
      benchmarkId: result.benchmarkId,
      planned: result.planned,
      recorded: result.recorded,
      invalid: result.invalid,
      ...(result.tasteFailures === undefined ? {} : { tasteFailures: result.tasteFailures }),
      aborted: result.aborted,
      warnings: result.warnings,
      leftovers: result.leftovers,
      files: finalized.files,
      notes: finalized.notes,
      summary: finalized.documentSummary,
    };
    ctx.io.stdout(`${JSON.stringify(output, null, 2)}\n`);
  } else {
    ctx.io.stdout(
      renderConsole(finalized.summary, { notes: finalized.notes, files: finalized.files }),
    );
  }
  return code;
}
