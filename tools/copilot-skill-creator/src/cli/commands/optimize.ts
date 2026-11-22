import { randomInt } from "node:crypto";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { placeTree } from "../../authoring/place.ts";
import { DEFAULT_CONCURRENCY, DEFAULT_TIMEOUT_MS, MAX_CONCURRENCY } from "../../evals/executor.ts";
import { DEFAULT_MAX_RUNS, MAX_REPEATS } from "../../evals/plan.ts";
import { type LoadedSuite, loadSuite } from "../../evals/suite.ts";
import { assertDescriptionReplaceable, readSkillMd } from "../../optimize/candidate.ts";
import {
  type OptimizationRecord,
  type OptimizeResult,
  type OptimizeSettings,
  optimizeDescription,
} from "../../optimize/optimizer.ts";
import {
  DEFAULT_ITERATIONS,
  MAX_ITERATIONS,
  type OptimizationPlan,
  PATIENCE,
  PROPOSER_SESSIONS,
  planOptimization,
} from "../../optimize/plan.ts";
import { type PartScore, ratioText } from "../../optimize/score.ts";
import { DEFAULT_MODEL } from "../../runtime/compat.ts";
import { resolveGitHubToken } from "../../runtime/isolation/env.ts";
import { defaultSandboxRoot } from "../../runtime/isolation/workspace.ts";
import { loadSkill } from "../../skills/repository.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { isInside } from "../../utils/paths.ts";
import { redactText } from "../../utils/redact.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { MAX_TIMEOUT_SECONDS, parseTimeoutMs, parseWhole, shellPath } from "../options.ts";
import { formatProgress, labelled, warningLine } from "../output.ts";
import { copyDestination, type SkillSource, skillSource } from "../skill-folders.ts";
import { checkPlaces, DEFAULT_SESSION_TIMEOUT_MS, type Places } from "./create.ts";

const MAX_TIME_LIMIT_MINUTES = MAX_TIMEOUT_SECONDS / 60;

export const OPTIMIZE_HELP = `Usage: skillforge optimize description <skill-folder> --out <folder> [options]

Searches for a better description: the text that decides when Copilot picks the skill. Only the
description changes; the rest of the skill is never touched. The skill folder itself is never
changed either: the winner goes to --out, where you compare it with "skillforge diff" and write
it back with "skillforge apply". The last part of --out must be the skill's name.

How it works. The trigger cases of the suite are split, by --seed, into train (about half), dev
and holdout (about a quarter each), positives and negatives alike. The original description is
run on train and dev. Then, in each iteration, a model session that sees the skill and the train
results only proposes a new description, and it is run on train and dev too. A candidate is
promoted when its dev accuracy is higher than the best so far and its false positive rate on dev
is no higher than the original's. The search stops when the best is right in every train and dev
trial, when it is right in every dev trial (no candidate could then do better on dev), after
${PATIENCE} iterations in a row without a promotion, after --iterations, or at --time-limit.
If something was promoted, the original and the winner are then both run on the holdout, which no
proposer ever saw, and the winner is placed in --out. A winner that does worse on the holdout
than the original is still placed, with a warning: review it before you apply it.

Options:
${labelled([
  [
    "--out <folder>",
    "Where the winner goes. It must not exist yet, or be empty, and not be inside the skill. Required.",
  ],
  ["--suite <file>", "The evaluation suite. Default: <skill-folder>/evals/evals.json."],
  [
    "--iterations <n>",
    `The most descriptions to propose, 1 to ${MAX_ITERATIONS}. Default ${DEFAULT_ITERATIONS}.`,
  ],
  [
    "--repeats <n>",
    `Trials of each case per evaluation, 1 to ${MAX_REPEATS}. Default 3: one trial is noisy.`,
  ],
  [
    "--seed <n>",
    "Decides the split, so a run can be repeated with the same one. Default: random, and recorded.",
  ],
  [
    "--max-runs <n>",
    `Refuse a plan that may start more than n model sessions in all. Default ${DEFAULT_MAX_RUNS}.`,
  ],
  ["--model <id>", `The model, for the trials and the proposer. Default: ${DEFAULT_MODEL}.`],
  ["--timeout <seconds>", `The longest one trial may take. Default ${DEFAULT_TIMEOUT_MS / 1000}.`],
  [
    "--session-timeout <seconds>",
    `The longest one proposer session may take. Default ${DEFAULT_SESSION_TIMEOUT_MS / 1000}.`,
  ],
  [
    "--time-limit <minutes>",
    "Start no new iteration after this long. A running iteration and the holdout still finish.",
  ],
  [
    "--concurrency <n>",
    `Trials to run at once. Default ${DEFAULT_CONCURRENCY}, at most ${MAX_CONCURRENCY}. A high number may trigger rate limits.`,
  ],
  [
    "--record <dir>",
    "Where the run's record is kept: every benchmark, proposal and candidate. Default: ./.skillforge/optimize.",
  ],
  [
    "--sandbox-root <dir>",
    "Where each session's temporary workspace is made. Default: <temp>/skillforge.",
  ],
  ["--dry-run", "Check everything, show the split and the plan, and exit. No session starts."],
  ["--json", "Print the result as JSON on stdout. Progress still goes to stderr."],
  ["-h, --help", "Show this help."],
])}

Every trial and every proposer session counts against your Copilot premium requests, at the
model's rate; --dry-run shows the most sessions the run may start. A proposal is untrusted text:
it is checked as a description and never run.

Exit codes: 0 finished (with or without a better description), 2 usage error, 3 the skill or the
suite is invalid, 4 this machine cannot run sessions (see "skillforge doctor"), 5 cancelled, or
the original could not be scored on every dev case, 6 refused by a safety policy (for example
--out already has files). The record is written whatever the outcome.
`;

const OPTIONS = {
  out: { type: "string" },
  suite: { type: "string" },
  iterations: { type: "string" },
  repeats: { type: "string" },
  seed: { type: "string" },
  "max-runs": { type: "string" },
  model: { type: "string" },
  timeout: { type: "string" },
  "session-timeout": { type: "string" },
  "time-limit": { type: "string" },
  concurrency: { type: "string" },
  record: { type: "string" },
  "sandbox-root": { type: "string" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

/** Minutes written as a plain decimal, returned as milliseconds; null when not given. */
function parseTimeLimitMs(text: string | undefined): number | null {
  if (text === undefined) return null;
  const trimmed = text.trim();
  const minutes = /^\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!(minutes > 0) || minutes > MAX_TIME_LIMIT_MINUTES) {
    throw usage(
      `--time-limit must be a number of minutes above 0 and at most ${MAX_TIME_LIMIT_MINUTES}, not "${text}".`,
    );
  }
  return Math.max(1, Math.round(minutes * 60_000));
}

async function isFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null))?.isFile() === true;
}

interface Prepared {
  source: SkillSource;
  description: string;
  suite: LoadedSuite;
  places: Places;
  settings: OptimizeSettings;
  plan: OptimizationPlan;
  seedGiven: boolean;
}

function printDryRun(prepared: Prepared, json: boolean, ctx: CliContext): void {
  const { source, suite, places, settings, plan } = prepared;
  if (json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "optimize description",
          dryRun: true,
          name: source.name,
          source: source.dir,
          out: places.skillDir,
          description: prepared.description,
          suite: { id: suite.id, file: suite.file },
          model: settings.model,
          repeats: settings.repeats,
          iterations: settings.iterations,
          patience: PATIENCE,
          split: plan.split,
          searchTrials: plan.searchTrials,
          holdoutTrials: plan.holdoutTrials,
          maxSessions: plan.maxSessions,
          maxRuns: settings.maxRuns,
          concurrency: settings.concurrency,
          timeoutMs: settings.trialTimeoutMs,
          sessionTimeoutMs: settings.sessionTimeoutMs,
          timeLimitMs: settings.timeLimitMs,
          record: places.recordBase,
          sandboxRoot: places.sandboxRoot,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  const { split } = plan;
  const ids = (list: readonly string[]) => oneLine(list.join(", "), 300);
  ctx.io.stdout(
    `${[
      "skillforge optimize description (dry run)",
      "",
      labelled([
        ["Skill", `"${source.name}"  (${source.dir}, never changed)`],
        ["Description", oneLine(prepared.description, 300)],
        ["Winner goes to", `${places.skillDir} (only if a better description is found)`],
        ["Suite", `${oneLine(suite.id, 80)}  (${suite.file})`],
        [
          "Split",
          `seed ${split.seed}: ${split.train.length} train, ${split.dev.length} dev, ${split.holdout.length} holdout${
            prepared.seedGiven
              ? ""
              : ` (drawn at random; pass --seed ${split.seed} to run this split)`
          }`,
        ],
        ["  train", ids(split.train)],
        ["  dev", ids(split.dev)],
        ["  holdout", ids(split.holdout)],
        ["Model", settings.model],
        [
          "Model sessions",
          `at most ${plan.maxSessions} (--max-runs ${settings.maxRuns}): ${plan.searchTrials} trials of the original; per iteration up to ${PROPOSER_SESSIONS} proposer sessions and ${plan.searchTrials} trials, for up to ${plural(settings.iterations, "iteration")}; ${plan.holdoutTrials} holdout trials each for the original and the winner`,
        ],
        [
          "Stops",
          `when the best is right in every train and dev trial or in every dev trial, after ${PATIENCE} iterations in a row without a promotion${
            settings.timeLimitMs === null
              ? ""
              : `, or when ${settings.timeLimitMs / 60_000} minutes have passed`
          }`,
        ],
        ["Concurrency", String(settings.concurrency)],
        ["Record", places.recordBase],
        ["Sandboxes", places.sandboxRoot],
      ]),
      "",
      "Each model session uses your Copilot quota; skillforge does not estimate what that costs.",
      "Nothing was started. Run again without --dry-run to optimize.",
    ].join("\n")}\n`,
  );
}

async function prepare(
  values: ReturnType<typeof parseValues>["values"],
  sourceArg: string,
  ctx: CliContext,
): Promise<Prepared> {
  if (values.out === undefined) {
    throw usage(
      "--out <folder> is required: it is where the winner goes, and its last part must be the skill's name.",
    );
  }
  const iterations = parseWhole("--iterations", values.iterations, DEFAULT_ITERATIONS);
  const repeats = parseWhole("--repeats", values.repeats, 3);
  const seed = parseWhole("--seed", values.seed, randomInt(2 ** 31));
  const maxRuns = parseWhole("--max-runs", values["max-runs"], DEFAULT_MAX_RUNS);
  const concurrency = parseWhole("--concurrency", values.concurrency, DEFAULT_CONCURRENCY);
  if (concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    throw usage(
      `--concurrency must be a whole number from 1 to ${MAX_CONCURRENCY}, not ${concurrency}.`,
    );
  }
  const trialTimeoutMs = parseTimeoutMs("--timeout", values.timeout, DEFAULT_TIMEOUT_MS);
  const sessionTimeoutMs = parseTimeoutMs(
    "--session-timeout",
    values["session-timeout"],
    DEFAULT_SESSION_TIMEOUT_MS,
  );
  const timeLimitMs = parseTimeLimitMs(values["time-limit"]);

  const source = await skillSource(sourceArg, ctx.cwd, "Optimize takes a skill folder.");
  const out = await copyDestination(values.out, ctx.cwd, source);
  const skill = await loadSkill(source.dir);
  // Refused here, before anything is spent, rather than at the first candidate.
  assertDescriptionReplaceable(await readSkillMd(source.dir));
  const defaultSuite = path.join(source.dir, "evals", "evals.json");
  if (values.suite === undefined && !(await isFile(defaultSuite))) {
    throw usage(`No suite was given, and there is none at ${defaultSuite}. Pass --suite <file>.`);
  }
  const suite = await loadSuite(
    values.suite === undefined ? defaultSuite : path.resolve(ctx.cwd, values.suite),
    { skillName: skill.name, skillDir: skill.dir },
  );
  const plan = planOptimization(suite.triggerCases, { repeats, iterations, seed, maxRuns });

  const places = await checkPlaces(
    {
      skillDir: out,
      recordBase: path.resolve(ctx.cwd, values.record ?? path.join(".skillforge", "optimize")),
      sandboxRoot: path.resolve(ctx.cwd, values["sandbox-root"] ?? defaultSandboxRoot()),
    },
    ctx.home,
  );
  // The record and the sandboxes are written while the run goes on; inside the source they would
  // change the folder this command promises to leave alone, and the skill every trial is offered.
  if (isInside(source.dir, places.recordBase)) {
    throw usage(
      `The record folder ${places.recordBase} is inside the skill ${source.dir}, which is never changed. Choose another place with --record <dir>.`,
    );
  }
  if (isInside(source.dir, places.sandboxRoot)) {
    throw usage(
      `The sandbox folder ${places.sandboxRoot} is inside the skill ${source.dir}, which is never changed. Choose another place with --sandbox-root <dir>.`,
    );
  }
  return {
    source,
    description: skill.description,
    suite,
    places,
    plan,
    seedGiven: values.seed !== undefined,
    settings: {
      model: values.model ?? DEFAULT_MODEL,
      repeats,
      iterations,
      seed,
      concurrency,
      trialTimeoutMs,
      sessionTimeoutMs,
      maxRuns,
      sandboxRoot: places.sandboxRoot,
      timeLimitMs,
    },
  };
}

function parseValues(args: readonly string[]) {
  return usageErrors(() =>
    parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true }),
  );
}

function scoreText(score: PartScore | undefined): string {
  if (!score) return "-";
  const text = ratioText(score.correct, score.graded);
  return score.unscored.length > 0 ? `${text}, ${score.unscored.length} unscored` : text;
}

function fpText(score: PartScore | undefined): string {
  return score && score.negativeGraded > 0
    ? ratioText(score.falsePositives, score.negativeGraded)
    : "-";
}

function columns(rows: readonly (readonly string[])[]): string[] {
  const widths =
    rows[0]?.map((_, i) => Math.max(...rows.map((row) => (row[i] ?? "").length))) ?? [];
  return rows.map((row) =>
    `  ${row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join("  ")}`.trimEnd(),
  );
}

function scoreLines(record: OptimizationRecord): string[] {
  const rows: string[][] = [["", "train", "dev", "dev false positives"]];
  if (record.original.scores) {
    rows.push([
      "original",
      scoreText(record.original.scores.train),
      scoreText(record.original.scores.dev),
      fpText(record.original.scores.dev),
    ]);
  }
  for (const iteration of record.iterations) {
    if (!iteration.scores) continue;
    rows.push([
      `iteration ${iteration.n}${record.winner?.iteration === iteration.n ? " (best)" : ""}`,
      scoreText(iteration.scores.train),
      scoreText(iteration.scores.dev),
      fpText(iteration.scores.dev),
    ]);
  }
  return rows.length > 1 ? columns(rows) : [];
}

function iterationLines(record: OptimizationRecord): string[] {
  // The decision's reason already begins with "Promoted:" or "Not promoted:".
  return record.iterations.map(
    (iteration) =>
      `  ${iteration.n}. ${iteration.outcome}: ${oneLine(iteration.reason.replace(/^(?:not )?promoted: /i, ""), 300)}`,
  );
}

function holdoutLines(record: OptimizationRecord): string[] {
  const { holdout } = record;
  if (!holdout) return [];
  const verdict =
    holdout.confirms === null
      ? "could not be scored for both, so it neither confirms nor contradicts the search"
      : holdout.confirms
        ? "the winner did at least as well as the original"
        : "the winner did WORSE than the original";
  return [
    "",
    `Holdout, never shown to the proposer: original ${scoreText(holdout.original.score)}, winner ${scoreText(holdout.winner.score)}; ${verdict}.`,
  ];
}

function usageText(record: OptimizationRecord): string {
  const { usage: spent } = record;
  const unreported =
    spent.unreportedSessions > 0
      ? ` (${plural(spent.unreportedSessions, "session")} reported none)`
      : "";
  return `${plural(spent.sessions, "session")}, ${spent.premiumRequests.toFixed(2)} premium requests${unreported}`;
}

function exitCodeOf(result: OptimizeResult): number {
  if (result.error) return result.error.exitCode;
  return result.record.stop.reason === "unscored" ? ExitCode.Incomplete : ExitCode.Ok;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseValues(args);
  if (values.help) {
    ctx.io.stdout(OPTIMIZE_HELP);
    return ExitCode.Ok;
  }
  const [sourceArg, ...extra] = positionals;
  if (sourceArg === undefined || extra.length > 0) {
    throw usage(
      'Give exactly one skill folder: skillforge optimize description <skill-folder> --out <folder>. Run "skillforge optimize description --help" for the options.',
    );
  }
  const prepared = await prepare(values, sourceArg, ctx);
  if (values["dry-run"]) {
    printDryRun(prepared, values.json === true, ctx);
    return ExitCode.Ok;
  }
  const { source, suite, places, settings } = prepared;

  const created = await ctx.loadRuntime();
  const token = resolveGitHubToken(ctx.env, ctx.platform);
  let finished = 0;
  const result = await optimizeDescription(
    {
      sourceDir: source.dir,
      name: source.name,
      suite,
      recordBase: places.recordBase,
      settings,
    },
    {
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
      onProgress: (message) => ctx.io.stderr(`${message}\n`),
      onTrialProgress: (event) => {
        if (event.type === "plan") finished = 0;
        if (event.type === "trial-done") finished += 1;
        const line = formatProgress(event, finished);
        if (line !== null) ctx.io.stderr(`${line}\n`);
      },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    },
  );
  // The real folders are shown here and nowhere else: on this screen, not in the record.
  for (const warning of result.warnings) ctx.io.stderr(warningLine(warning));

  const { record } = result;
  const notes: string[] = [];
  let placed: Awaited<ReturnType<typeof placeTree>> | null = null;
  if (result.winner) {
    try {
      placed = await placeTree(result.winner.dir, places.skillDir);
    } catch (error) {
      if (!(error instanceof SkillforgeError)) throw error;
      throw new SkillforgeError(
        error.code,
        `${error.message}\nThe winner is still in the record: ${result.winner.dir}`,
        { cause: error },
      );
    }
    if (record.holdout?.confirms !== true) {
      const warning =
        record.holdout?.confirms === false
          ? "The winner did worse than the original on the holdout, which the proposer never saw, so its gain on dev may not carry over. It was placed for you to review; do not apply it without a look."
          : "The holdout could not be scored for both descriptions, so it does not confirm the winner. Review it before you apply it.";
      notes.push(warning);
      ctx.io.stderr(warningLine(warning));
    }
  } else if (record.winner) {
    notes.push(
      `The best candidate (iteration ${record.winner.iteration}) was not run on the holdout, so it was not placed. It is in ${path.join(result.dir, ...record.winner.dir.split("/"))}.`,
    );
  }
  const code = exitCodeOf(result);

  if (values.json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "optimize description",
          exitCode: code,
          name: source.name,
          source: source.dir,
          out: placed?.dir ?? null,
          record: result.dir,
          files: result.files,
          notes,
          warnings: result.warnings,
          optimization: record,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    const lines = [
      "skillforge optimize description",
      "",
      `Stopped: ${record.stop.reason}. ${oneLine(record.stop.message, 600)}`,
    ];
    const scores = scoreLines(record);
    if (scores.length > 0) lines.push("", ...scores);
    if (record.iterations.length > 0) lines.push("", "Iterations", ...iterationLines(record));
    lines.push(...holdoutLines(record));
    if (placed && result.winner) {
      lines.push(
        "",
        `Winner (iteration ${result.winner.iteration}) placed in ${placed.dir}:`,
        `  ${oneLine(result.winner.description, 1100)}`,
      );
    } else if (
      !record.winner &&
      record.stop.reason !== "failed" &&
      record.stop.reason !== "cancelled"
    ) {
      lines.push(
        "",
        `No description beat the original; nothing was written to ${places.skillDir}.`,
      );
    }
    if (notes.length > 0) lines.push("", "Notes", ...notes.map((note) => `  - ${note}`));
    lines.push(
      "",
      `Used ${usageText(record)}. Record: ${result.dir}`,
      `Report: ${result.files.markdown}`,
    );
    if (placed) {
      lines.push(
        "",
        "Next steps",
        `  skillforge diff ${shellPath(source.dir)} ${shellPath(placed.dir)}`,
        `  skillforge apply ${shellPath(placed.dir)} --to ${shellPath(source.dir)}   (preview; add --apply to write back)`,
      );
    }
    ctx.io.stdout(`${lines.join("\n")}\n`);
  }
  if (result.error) ctx.io.stderr(`skillforge: ${redactText(result.error.message)}\n`);
  return code;
}

export const optimizeDescriptionCommand: Command = {
  summary:
    "Search for a better description on a train/dev split, check it on a holdout, into a new folder.",
  run,
};
