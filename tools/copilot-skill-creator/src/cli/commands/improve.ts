import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  type ContextFile,
  MAX_CONTEXT_FILE_BYTES,
  MAX_CONTEXT_FILES,
  MAX_CONTEXT_TOTAL_BYTES,
  readContextFiles,
  renderContext,
} from "../../authoring/context.ts";
import { placeTree } from "../../authoring/place.ts";
import {
  MAX_SEED_BYTES,
  MAX_SEED_FILES,
  measureSource,
  type SourceSize,
} from "../../authoring/seed.ts";
import { DEFAULT_CERTAINTY_BAR } from "../../evals/certainty.ts";
import { loadExamples, validateExamplesFile } from "../../evals/examples.ts";
import { DEFAULT_CONCURRENCY, DEFAULT_TIMEOUT_MS, MAX_CONCURRENCY } from "../../evals/executor.ts";
import { DEFAULT_MAX_RUNS, MAX_REPEATS } from "../../evals/plan.ts";
import { type LoadedSuite, loadSuite } from "../../evals/suite.ts";
import { parseTasteJudge, TASTE_JUDGE_MODES } from "../../evals/taste-judge.ts";
import {
  type ImproveReview,
  readFeedbackFile,
  reviewForImprove,
  untriedReviewNote,
} from "../../improve/feedback.ts";
import {
  IMPROVE_JSON,
  type ImproveRecord,
  type ImproveResult,
  type ImproveSettings,
  improveSkillLoop,
} from "../../improve/improver.ts";
import {
  DEFAULT_ITERATIONS,
  DEFAULT_MAX_REPAIRS,
  type ImprovementPlan,
  MAX_ITERATIONS,
  MAX_REPAIRS,
  PATIENCE,
  planImprovement,
} from "../../improve/plan.ts";
import type { ExecScore } from "../../improve/score.ts";
import {
  hasTasteChecks,
  holdoutMentions,
  type ImproveTaste,
  improveHoldout,
  readLatestPause,
} from "../../improve/taste.ts";
import { ratioText } from "../../optimize/score.ts";
import { DEFAULT_MODEL } from "../../runtime/compat.ts";
import { resolveGitHubToken } from "../../runtime/isolation/env.ts";
import { defaultSandboxRoot, MAX_OUTPUT_FILE_BYTES } from "../../runtime/isolation/workspace.ts";
import { FEEDBACK_FILE } from "../../schemas/feedback.ts";
import type { ImprovePause } from "../../schemas/improve-pause.ts";
import { loadSkill } from "../../skills/repository.ts";
import { ExitCode, SkillforgeError } from "../../utils/errors.ts";
import { isInside } from "../../utils/paths.ts";
import { redactText } from "../../utils/redact.ts";
import { oneLine, plural } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";
import { parseTimeoutMs, parseWhole, shellPath } from "../options.ts";
import { formatProgress, labelled, warningLine } from "../output.ts";
import { copyDestination, type SkillSource, skillSource } from "../skill-folders.ts";
import { CERTAINTY_OPTIONS, certaintyBar } from "./certainty.ts";
import { checkPlaces, DEFAULT_SESSION_TIMEOUT_MS, type Places } from "./create.ts";

const MIB = 1024 * 1024;
const DEFAULT_REPEATS = 3;

export const IMPROVE_HELP = `Usage: skillforge improve <skill-folder> --out <folder> [options]

Improves a skill's instructions from the failures of its own evaluation suite. The skill folder
is never changed: the winner goes to --out, where you compare it with "skillforge diff" and write
it back with "skillforge apply". The last part of --out must be the skill's name.

How it works. The skill is run on every execution case of the suite. In each iteration, a model
session is shown the failing trials a change to the skill could fix (each prompt, the checks that
failed and the final answer; never the files the trials wrote, nor the checks that passed) and
revises a copy of the skill with file tools only. With --feedback it is also shown your review
from review.html; the review never decides a promotion. The description is kept as it is, and
evals/ is hidden from the session and copied back unchanged. The revision is run on the same
cases and promoted when every case was scored, a higher share of its trials passed, and no case
the best version passed every time now fails every time. The loop stops when the best version
passes every check, when no failure left is one a change could fix, after ${PATIENCE} iterations in
a row without a promotion, or after --iterations. If a revision was promoted and the suite has
trigger cases, the original and the winner are both run on them, and the winner is placed only if
it is still used when it should be, and no more often when it should not be.

The gain is measured on the very cases the session was shown: there is no holdout. Read the diff
before you apply it, and add cases the session never saw if you want to know how far it carries.

Taste checks. If the suite has taste checks, pass --taste-judge. Some execution cases are then
held aside (a fixed split per suite; a suite too small to hold any aside is refused): every
version is also run on them, but no session ever sees their tasks, answers, verdicts or notes,
nor your saved examples. A revision is promoted only if, besides the rule above, it has no
pending or unverified taste outputs, turns no output the best version's taste check passed into a
taste failure, and does no worse on the held-aside cases. Each revision is scanned for passages
copied from your saved examples; a hit is a warning and never blocks. With --taste-judge human
the run pauses, with exit code 0, whenever an evaluation needs your verdicts: load them with
"skillforge review load <run> --from <verdicts.json>", then run the same command again with
--resume <record>, which checks nothing changed and never runs a finished session again. With
--taste-judge ai the judge must meet the certainty bar (see "skillforge eval certainty") before
every evaluation and every promotion; if it does not, the run stops, judge-not-verified.

Options:
${labelled([
  [
    "--out <folder>",
    "Where the winner goes. It must not exist yet, or be empty, and not be inside the skill. Required.",
  ],
  ["--suite <file>", "The evaluation suite. Default: <skill-folder>/evals/evals.json."],
  [
    "--iterations <n>",
    `The most revisions to try, 1 to ${MAX_ITERATIONS}. Default ${DEFAULT_ITERATIONS}.`,
  ],
  [
    "--repeats <n>",
    `Trials of each case per evaluation, 1 to ${MAX_REPEATS}. Default ${DEFAULT_REPEATS}: one trial is noisy.`,
  ],
  [
    "--max-repairs <n>",
    `Repair sessions that may follow each revision that fails validation, 0 to ${MAX_REPAIRS}. Default ${DEFAULT_MAX_REPAIRS}.`,
  ],
  [
    "--context <file>",
    `Notes for every improvement session: what the skill is for, a style guide. UTF-8 text, at most ${MAX_CONTEXT_FILE_BYTES / 1024} KiB each and ${MAX_CONTEXT_TOTAL_BYTES / 1024} KiB in all. Repeat it for several, at most ${MAX_CONTEXT_FILES}.`,
  ],
  [
    "--feedback <file>",
    `A ${FEEDBACK_FILE} saved from a benchmark's review.html. Every improvement session is shown each execution case it judges or comments on: the task, the decision and the comment. A case without a decision is never taken as approval, and the review never decides a promotion.`,
  ],
  [
    "--max-runs <n>",
    `Refuse a plan that may start more than n model sessions in all. Default ${DEFAULT_MAX_RUNS}.`,
  ],
  [
    "--model <id>",
    `The model, for the trials and the improvement sessions. Default: ${DEFAULT_MODEL}.`,
  ],
  ["--timeout <seconds>", `The longest one trial may take. Default ${DEFAULT_TIMEOUT_MS / 1000}.`],
  [
    "--session-timeout <seconds>",
    `The longest one improvement session may take. Default ${DEFAULT_SESSION_TIMEOUT_MS / 1000}.`,
  ],
  [
    "--concurrency <n>",
    `Trials to run at once. Default ${DEFAULT_CONCURRENCY}, at most ${MAX_CONCURRENCY}. A high number may trigger rate limits.`,
  ],
  [
    "--record <dir>",
    "Where the run's record is kept: every benchmark, session and revision. Default: ./.skillforge/improve.",
  ],
  [
    "--sandbox-root <dir>",
    "Where each session's temporary workspace is made. Default: <temp>/skillforge.",
  ],
  [
    `--taste-judge <${TASTE_JUDGE_MODES.join("|")}>`,
    "Who judges the suite's taste checks. Required when it has any, refused when it has none.",
  ],
  [
    "--certainty <file>",
    'With --taste-judge ai, required: the certainty.json saved by "skillforge eval certainty", to check the judge against.',
  ],
  ["--anchor-count <n>", "With --taste-judge ai: as for eval certainty. Default 2."],
  [
    "--min-held-aside <n>, --min-lower-bound <x>",
    `With --taste-judge ai: raise the certainty bar. It never goes below ${DEFAULT_CERTAINTY_BAR.minHeldAside} and ${DEFAULT_CERTAINTY_BAR.minLowerBound}.`,
  ],
  [
    "--resume <record>",
    "With --taste-judge human: continue the improvement paused in this record folder, once your verdicts are loaded. Give the same skill, suite and options.",
  ],
  ["--dry-run", "Check everything, show the plan and exit. No session starts."],
  ["--json", "Print the result as JSON on stdout. Progress still goes to stderr."],
  ["-h, --help", "Show this help."],
])}

Without evals/, the skill may have at most ${MAX_SEED_FILES} files and ${MAX_SEED_BYTES / MIB} MiB, each file at most ${MAX_OUTPUT_FILE_BYTES / MIB} MiB.
Every trial, grading session and improvement session counts against your Copilot premium
requests, at the model's rate; --dry-run shows the most sessions the run may start. The failing
trials, the --context and --feedback files and the model's output are all untrusted text: nothing
the model wrote is ever run by skillforge.

Exit codes: 0 finished (with or without a better version) or paused for your verdicts, 2 usage
error, 3 the skill or the suite is invalid, 4 this machine cannot run sessions (see "skillforge
doctor"), 5 cancelled, the original could not be scored on every execution case, or the AI taste
judge is not verified, 6 refused by a safety policy (for example --out already has files). The
record is written whatever the outcome; a paused run writes a pause file instead of improve.json.
`;

const OPTIONS = {
  out: { type: "string" },
  suite: { type: "string" },
  iterations: { type: "string" },
  repeats: { type: "string" },
  "max-repairs": { type: "string" },
  context: { type: "string", multiple: true },
  feedback: { type: "string" },
  "max-runs": { type: "string" },
  model: { type: "string" },
  timeout: { type: "string" },
  "session-timeout": { type: "string" },
  concurrency: { type: "string" },
  record: { type: "string" },
  "sandbox-root": { type: "string" },
  "taste-judge": { type: "string" },
  certainty: { type: "string" },
  ...CERTAINTY_OPTIONS,
  resume: { type: "string" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function usage(message: string): SkillforgeError {
  return new SkillforgeError("USAGE", message);
}

async function isFile(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null))?.isFile() === true;
}

function reviewLine(review: ImproveReview | null): string {
  if (review === null) return "none";
  const { record } = review;
  const { cases } = record;
  const version = record.sameVersion ? "this version" : "a different version";
  return `${record.file} from benchmark ${oneLine(record.benchmarkId, 80)}, of ${version}: ${cases.needsWork.length} needing work, ${cases.good.length} good, ${cases.unreviewed.length} not reviewed`;
}

interface Prepared {
  source: SkillSource;
  description: string;
  suite: LoadedSuite;
  places: Places;
  size: SourceSize;
  contextFiles: readonly ContextFile[];
  review: ImproveReview | null;
  settings: ImproveSettings;
  plan: ImprovementPlan;
  /** Only when the suite has taste checks. */
  taste?: ImproveTaste;
  resume?: { dir: string; file: string; pause: ImprovePause; n: number };
  /** Warnings found while preparing, shown before anything runs. */
  warnings: string[];
}

function tasteRows(prepared: Prepared): [string, string][] {
  const { taste, plan, resume, settings } = prepared;
  if (taste === undefined || plan.holdout === undefined) return [];
  const judgeSessions = (plan.tasteSessions ?? 0) + plan.holdout.tasteSessions;
  const rows: [string, string][] = [
    [
      "Taste judge",
      taste.judge === "human"
        ? "you: the run pauses for your verdicts on every evaluation, and no AI judge is used"
        : `AI, checked against the certainty bar before every evaluation and every promotion; up to ${plural(judgeSessions, "judge session")} per version`,
    ],
    [
      "Held aside",
      `${plan.holdout.cases.length}: ${oneLine(plan.holdout.cases.join(", "), 300)} (seed ${plan.holdout.seed}); every version is also run on them, in ${plural(plan.holdout.sessions, "session")}, and no session ever sees them`,
    ],
    [
      "Saved examples",
      taste.examples === null
        ? "none"
        : `${plural(taste.examples.store.examples.length, "example")}; never shown to a session; each revision is scanned for copied passages`,
    ],
  ];
  if (resume !== undefined) {
    const used = resume.pause.usage.sessions;
    rows.push([
      "Resuming",
      `${resume.file}: ${plural(used, "session")} already used, at most ${Math.max(0, settings.maxRuns - used)} left of --max-runs ${settings.maxRuns}; finished sessions are not run again`,
    ]);
  }
  return rows;
}

function printDryRun(prepared: Prepared, json: boolean, ctx: CliContext): void {
  const { source, suite, places, size, contextFiles, review, settings, plan } = prepared;
  if (json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "improve",
          dryRun: true,
          name: source.name,
          source: source.dir,
          out: places.skillDir,
          description: prepared.description,
          suite: { id: suite.id, file: suite.file },
          cases: { execution: plan.executionCases, trigger: plan.triggerCases },
          model: settings.model,
          repeats: settings.repeats,
          iterations: settings.iterations,
          maxRepairs: settings.maxRepairs,
          patience: PATIENCE,
          evaluationTrials: plan.evaluationTrials,
          graderSessions: plan.graderSessions,
          evaluationSessions: plan.evaluationSessions,
          triggerTrials: plan.triggerTrials,
          maxSessions: plan.maxSessions,
          maxRuns: settings.maxRuns,
          concurrency: settings.concurrency,
          timeoutMs: settings.trialTimeoutMs,
          sessionTimeoutMs: settings.sessionTimeoutMs,
          contextFiles: contextFiles.map(({ label, bytes }) => ({ label, bytes })),
          review: review?.record ?? null,
          seed: { files: size.files, bytes: size.bytes },
          carried: size.carried,
          record: places.recordBase,
          sandboxRoot: places.sandboxRoot,
          ...(prepared.taste === undefined || plan.holdout === undefined
            ? {}
            : {
                tasteJudge: prepared.taste.judge,
                tasteSessions: plan.tasteSessions ?? 0,
                holdout: plan.holdout,
                reviewDropped: prepared.taste.reviewDropped,
              }),
          ...(prepared.resume === undefined
            ? {}
            : {
                resume: {
                  dir: prepared.resume.dir,
                  pause: prepared.resume.file,
                  sessionsUsed: prepared.resume.pause.usage.sessions,
                  remainingRuns: Math.max(
                    0,
                    settings.maxRuns - prepared.resume.pause.usage.sessions,
                  ),
                },
              }),
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  const ids = (list: readonly string[]) => oneLine(list.join(", "), 300);
  const grading =
    plan.graderSessions > 0 ? ` and up to ${plural(plan.graderSessions, "grading session")}` : "";
  const triggerPart =
    plan.triggerTrials > 0
      ? `; ${plan.triggerTrials} trigger trials each for the original and the winner`
      : "";
  const context =
    contextFiles.length === 0
      ? "none"
      : contextFiles.map((file) => `${file.label} (${file.bytes} bytes)`).join(", ");
  const kept =
    size.carried > 0
      ? `; evals/ (${plural(size.carried, "file")}) is kept from it and copied over unchanged`
      : "";
  ctx.io.stdout(
    `${[
      "skillforge improve (dry run)",
      "",
      labelled([
        ["Skill", `"${source.name}"  (${source.dir}, never changed)`],
        ["Description", `${oneLine(prepared.description, 300)}  (kept as it is)`],
        ["Winner goes to", `${places.skillDir} (only if a better version is found)`],
        ["Suite", `${oneLine(suite.id, 80)}  (${suite.file})`],
        ["Execution cases", `${plan.executionCases.length}: ${ids(plan.executionCases)}`],
        [
          "Trigger cases",
          plan.triggerCases.length === 0
            ? "none: when the winner is used will not be checked"
            : `${plan.triggerCases.length}: ${ids(plan.triggerCases)}`,
        ],
        ["The session sees", `${plural(size.files, "file")}, ${size.bytes} bytes${kept}`],
        ["Model", settings.model],
        [
          "Model sessions",
          `at most ${plan.maxSessions} (--max-runs ${settings.maxRuns}): each evaluation runs ${plan.evaluationTrials} trials${grading}; the original is evaluated once, then per iteration up to ${1 + settings.maxRepairs} improvement sessions and an evaluation, for up to ${plural(settings.iterations, "iteration")}${triggerPart}`,
        ],
        [
          "Stops",
          `when the best passes every check, when no failure left is one a change could fix, or after ${PATIENCE} iterations in a row without a promotion`,
        ],
        ["Context", context],
        ["Review", reviewLine(review)],
        ...tasteRows(prepared),
        ["Concurrency", String(settings.concurrency)],
        ["Record", places.recordBase],
        ["Sandboxes", places.sandboxRoot],
      ]),
      "",
      "Each model session uses your Copilot quota; skillforge does not estimate what that costs.",
      "Nothing was started. Run again without --dry-run to improve.",
    ].join("\n")}\n`,
  );
}

function parseValues(args: readonly string[]) {
  return usageErrors(() =>
    parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true }),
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
  const repeats = parseWhole("--repeats", values.repeats, DEFAULT_REPEATS);
  const maxRepairs = parseWhole("--max-repairs", values["max-repairs"], DEFAULT_MAX_REPAIRS);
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
  // Only the with_skill arm runs, so the seed, which orders arms, changes nothing.
  const seed = 0;

  const source = await skillSource(sourceArg, ctx.cwd, "Improve takes a skill folder.");
  const out = await copyDestination(values.out, ctx.cwd, source);
  const skill = await loadSkill(source.dir);
  const defaultSuite = path.join(source.dir, "evals", "evals.json");
  if (values.suite === undefined && !(await isFile(defaultSuite))) {
    throw usage(`No suite was given, and there is none at ${defaultSuite}. Pass --suite <file>.`);
  }
  const suite = await loadSuite(
    values.suite === undefined ? defaultSuite : path.resolve(ctx.cwd, values.suite),
    { skillName: skill.name, skillDir: skill.dir, allowTaste: true },
  );
  const tasteJudge = parseTasteJudge(values["taste-judge"]);
  const tasteSuite = hasTasteChecks(suite);
  if (!tasteSuite) {
    const given = (
      [
        ["--taste-judge", values["taste-judge"]],
        ["--certainty", values.certainty],
        ["--anchor-count", values["anchor-count"]],
        ["--min-held-aside", values["min-held-aside"]],
        ["--min-lower-bound", values["min-lower-bound"]],
        ["--resume", values.resume],
      ] as const
    ).find(([, value]) => value !== undefined);
    if (given !== undefined) {
      throw usage(`${given[0]} is only for a suite with taste checks, and this suite has none.`);
    }
  } else if (tasteJudge === undefined) {
    throw usage(
      `The suite has taste checks, so say who judges them: --taste-judge ${TASTE_JUDGE_MODES.join("|")}. With human, the run pauses for your verdicts; with ai, the judge must be verified by "skillforge eval certainty" first.`,
    );
  } else if (
    tasteJudge !== "ai" &&
    [
      values.certainty,
      values["anchor-count"],
      values["min-held-aside"],
      values["min-lower-bound"],
    ].some((value) => value !== undefined)
  ) {
    throw usage("--certainty, --anchor-count and certainty bar options require --taste-judge ai.");
  } else if (tasteJudge === "ai" && values.certainty === undefined) {
    throw usage(
      '--taste-judge ai needs --certainty <file>: the certainty.json saved by "skillforge eval certainty", which the judge is checked against before every evaluation and promotion.',
    );
  } else if (tasteJudge !== "human" && values.resume !== undefined) {
    throw usage(
      "--resume continues an improvement that paused for human taste verdicts; pass --taste-judge human.",
    );
  }
  const warnings: string[] = [];
  let taste: ImproveTaste | undefined;
  let feedback =
    values.feedback === undefined ? null : await readFeedbackFile(values.feedback, ctx.cwd);
  if (tasteSuite && tasteJudge !== undefined) {
    const bar = certaintyBar(values);
    if (
      bar.minHeldAside < DEFAULT_CERTAINTY_BAR.minHeldAside ||
      bar.minLowerBound < DEFAULT_CERTAINTY_BAR.minLowerBound
    ) {
      throw usage(
        `An unattended improvement never lowers the certainty bar below --min-held-aside ${DEFAULT_CERTAINTY_BAR.minHeldAside} and --min-lower-bound ${DEFAULT_CERTAINTY_BAR.minLowerBound}; you may only raise it.`,
      );
    }
    const split = improveHoldout(suite);
    const held = new Set(split.holdout);
    let reviewDropped = 0;
    if (feedback !== null) {
      const kept = feedback.feedback.reviews.filter((entry) => !held.has(entry.caseId));
      reviewDropped = feedback.feedback.reviews.length - kept.length;
      feedback = { ...feedback, feedback: { ...feedback.feedback, reviews: kept } };
      const mentioned = holdoutMentions(
        [feedback.feedback.overall.comment, ...kept.map((entry) => entry.comment)].join("\n"),
        split.holdout,
      );
      if (mentioned.length > 0) {
        warnings.push(
          `--feedback ${feedback.label}: its comments name held-aside ${plural(mentioned.length, "case")} (${mentioned.join(", ")}). Improvement sessions are shown those comments, so those cases are less of a fair test.`,
        );
      }
      if (reviewDropped > 0) {
        warnings.push(
          `--feedback ${feedback.label}: ${plural(reviewDropped, "review entry", "review entries")} on held-aside cases ${reviewDropped === 1 ? "was" : "were"} left out, so no improvement session sees ${reviewDropped === 1 ? "it" : "them"}.`,
        );
      }
    }
    const examples =
      (await validateExamplesFile(source.dir)) === null ? null : await loadExamples(source.dir);
    taste = {
      judge: tasteJudge,
      split,
      examples,
      reviewDropped,
      ...(values.certainty === undefined
        ? {}
        : { certaintyFile: path.resolve(ctx.cwd, values.certainty) }),
      ...(values["anchor-count"] === undefined
        ? {}
        : { anchorCount: parseWhole("--anchor-count", values["anchor-count"], 2) }),
      ...(values["min-held-aside"] === undefined && values["min-lower-bound"] === undefined
        ? {}
        : { certaintyBar: bar }),
    };
  }
  const plan = planImprovement(
    suite,
    taste === undefined
      ? { repeats, iterations, maxRepairs, seed, maxRuns }
      : {
          repeats,
          iterations,
          maxRepairs,
          seed,
          maxRuns,
          taste: { judge: taste.judge, split: taste.split },
        },
  );
  const contextFiles = await readContextFiles(values.context ?? [], ctx.cwd);
  if (taste !== undefined) {
    const mentioned = holdoutMentions(renderContext(contextFiles), taste.split.holdout);
    if (mentioned.length > 0) {
      warnings.push(
        `--context names held-aside ${plural(mentioned.length, "case")} (${mentioned.join(", ")}). Every improvement session is shown your notes, so those cases are less of a fair test; leave their ids out of the notes.`,
      );
    }
  }
  const review =
    feedback === null
      ? null
      : reviewForImprove(
          feedback,
          skill,
          taste === undefined
            ? suite.executionCases
            : suite.executionCases.filter((testCase) => plan.executionCases.includes(testCase.id)),
        );
  const size = await measureSource(source);
  const resume =
    values.resume === undefined
      ? undefined
      : {
          dir: path.resolve(ctx.cwd, values.resume),
          ...(await readLatestPause(path.resolve(ctx.cwd, values.resume), IMPROVE_JSON)),
        };

  const places = await checkPlaces(
    {
      skillDir: out,
      recordBase: path.resolve(ctx.cwd, values.record ?? path.join(".skillforge", "improve")),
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
    size,
    contextFiles,
    review,
    plan,
    warnings,
    ...(taste === undefined ? {} : { taste }),
    ...(resume === undefined ? {} : { resume }),
    settings: {
      model: values.model ?? DEFAULT_MODEL,
      repeats,
      iterations,
      maxRepairs,
      seed,
      concurrency,
      trialTimeoutMs,
      sessionTimeoutMs,
      maxRuns,
      sandboxRoot: places.sandboxRoot,
    },
  };
}

function scoreText(score: ExecScore): string {
  const text = ratioText(score.passed, score.scored);
  return score.unscored.length > 0 ? `${text}, ${score.unscored.length} unscored` : text;
}

function columns(rows: readonly (readonly string[])[]): string[] {
  const widths =
    rows[0]?.map((_, i) => Math.max(...rows.map((row) => (row[i] ?? "").length))) ?? [];
  return rows.map((row) =>
    `  ${row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join("  ")}`.trimEnd(),
  );
}

/** Checks passed, of the trials scored, for each version that was evaluated. */
function scoreLines(record: ImproveRecord): string[] {
  const rows: string[][] = [["", "trials passed"]];
  if (record.original.evaluation) {
    rows.push(["original", scoreText(record.original.evaluation.score)]);
  }
  for (const iteration of record.iterations) {
    if (!iteration.evaluation) continue;
    rows.push([
      `iteration ${iteration.n}${record.winner?.iteration === iteration.n ? " (best)" : ""}`,
      scoreText(iteration.evaluation.score),
    ]);
  }
  return rows.length > 1 ? columns(rows) : [];
}

function iterationLines(record: ImproveRecord): string[] {
  // The decision's reason already begins with "Promoted:" or "Not promoted:".
  return record.iterations.map(
    (iteration) =>
      `  ${iteration.n}. ${iteration.outcome}: ${oneLine(iteration.reason.replace(/^(?:not )?promoted: /i, ""), 300)}`,
  );
}

function usageText(record: ImproveRecord): string {
  const { usage: spent } = record;
  const unreported =
    spent.unreportedSessions > 0
      ? ` (${plural(spent.unreportedSessions, "session")} reported none)`
      : "";
  return `${plural(spent.sessions, "session")}, ${spent.premiumRequests.toFixed(2)} premium requests${unreported}`;
}

function exitCodeOf(result: ImproveResult): number {
  if (result.error) return result.error.exitCode;
  const reason = result.record.stop.reason;
  return reason === "unscored" || reason === "judge-not-verified"
    ? ExitCode.Incomplete
    : ExitCode.Ok;
}

/** What to do with each benchmark a paused run is waiting on. */
function pauseSteps(
  result: ImproveResult,
): { runDir: string; review: string; pending: number; commands: string[] }[] {
  return (result.pause?.awaiting ?? []).map((entry) => ({
    ...entry,
    commands: [
      `skillforge review load ${shellPath(entry.runDir)} --from <verdicts.json>`,
      `skillforge report ${shellPath(entry.runDir)}`,
    ],
  }));
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseValues(args);
  if (values.help) {
    ctx.io.stdout(IMPROVE_HELP);
    return ExitCode.Ok;
  }
  const [sourceArg, ...extra] = positionals;
  if (sourceArg === undefined || extra.length > 0) {
    throw usage(
      'Give exactly one skill folder: skillforge improve <skill-folder> --out <folder>. Run "skillforge improve --help" for the options.',
    );
  }
  const prepared = await prepare(values, sourceArg, ctx);
  const reviewWarnings = [...(prepared.review?.warnings ?? []), ...prepared.warnings];
  for (const warning of reviewWarnings) ctx.io.stderr(warningLine(warning));
  if (values["dry-run"]) {
    printDryRun(prepared, values.json === true, ctx);
    return ExitCode.Ok;
  }
  const { source, suite, places, settings, contextFiles, review, taste, resume } = prepared;

  const created = await ctx.loadRuntime();
  const token = resolveGitHubToken(ctx.env, ctx.platform);
  let finished = 0;
  const result = await improveSkillLoop(
    {
      sourceDir: source.dir,
      name: source.name,
      suite,
      recordBase: places.recordBase,
      notes: renderContext(contextFiles),
      review: review === null ? null : { text: review.text, record: review.record },
      settings,
      ...(taste === undefined ? {} : { taste }),
      ...(resume === undefined
        ? {}
        : { resume: { dir: resume.dir, pause: resume.pause, n: resume.n } }),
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
  const notes: string[] = [...reviewWarnings];
  const untried = untriedReviewNote(record.review, record.stop.reason, record.iterations.length);
  if (untried !== null) {
    notes.push(untried);
    ctx.io.stderr(warningLine(untried));
  }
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
    if (record.triggers === null) {
      const warning =
        "The suite has no trigger cases, so whether the winner is still used when it should be was not checked. Review it before you apply it.";
      notes.push(warning);
      ctx.io.stderr(warningLine(warning));
    }
  } else if (record.winner) {
    notes.push(
      `The best revision (iteration ${record.winner.iteration}) was not placed: ${oneLine(record.winner.reason.replace(/^not offered: /i, ""), 600)} It is in ${path.join(result.dir, ...record.winner.dir.split("/"))}.`,
    );
  }
  const code = exitCodeOf(result);

  if (values.json) {
    ctx.io.stdout(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          command: "improve",
          exitCode: code,
          name: source.name,
          source: source.dir,
          out: placed?.dir ?? null,
          record: result.dir,
          files: result.files,
          notes,
          warnings: result.warnings,
          ...(taste === undefined ? {} : { tasteJudge: taste.judge, holdout: taste.split }),
          ...(result.pause === undefined
            ? {}
            : {
                pause: {
                  file: result.pause.file,
                  resume: `--resume ${shellPath(result.dir)}`,
                  awaiting: pauseSteps(result),
                },
              }),
          improvement: record,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    const lines = [
      "skillforge improve",
      "",
      `Stopped: ${record.stop.reason}. ${oneLine(record.stop.message, 600)}`,
    ];
    const scores = scoreLines(record);
    if (scores.length > 0) lines.push("", ...scores);
    if (record.iterations.length > 0) lines.push("", "Iterations", ...iterationLines(record));
    if (record.triggers) {
      lines.push("", `When the skill is used: ${oneLine(record.triggers.reason, 600)}`);
    }
    if (placed && result.winner) {
      lines.push(
        "",
        taste === undefined
          ? `Winner (iteration ${result.winner.iteration}) placed in ${placed.dir}. It was measured on the cases its sessions were shown; there is no holdout.`
          : `Winner (iteration ${result.winner.iteration}) placed in ${placed.dir}. It was measured on the cases its sessions were shown, and did no worse on ${plural(taste.split.holdout.length, "held-aside case")}.`,
      );
    } else if (
      !record.winner &&
      record.stop.reason !== "failed" &&
      record.stop.reason !== "cancelled" &&
      record.stop.reason !== "awaiting-review" &&
      record.stop.reason !== "judge-not-verified"
    ) {
      lines.push(
        "",
        record.iterations.length === 0
          ? `No revision was tried; nothing was written to ${places.skillDir}.`
          : `No revision beat the original; nothing was written to ${places.skillDir}.`,
      );
    }
    if (notes.length > 0) lines.push("", "Notes", ...notes.map((note) => `  - ${note}`));
    const steps = pauseSteps(result);
    if (steps.length > 0) {
      lines.push("", "Waiting for your verdicts");
      for (const step of steps) {
        lines.push(
          `  ${plural(step.pending, "output")} to judge: ${step.review}`,
          ...step.commands.map((command) => `    ${command}`),
        );
      }
      lines.push(
        "  Save your verdicts from each review page, load them, then run the same improve command with:",
        `    --resume ${shellPath(result.dir)}`,
        "  (skillforge report rebuilds a review page if you need it again.)",
      );
    }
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

export const improveCommand: Command = {
  summary: "Revise a skill's instructions from its failing evals, into a new folder.",
  run,
};
