import { TASTE_JUDGE_MODES } from "../../evals/taste-judge.ts";
import type { Command } from "../context.ts";
import { benchmarkHelp, runBenchmarkCommand } from "./benchmark.ts";

export const EVAL_RUN_HELP = benchmarkHelp(
  "eval run",
  `Measures what the skill changes. Each execution case runs once with the skill and once with the
baseline (no skill, or an earlier version), in fresh workspaces that hold a copy of the case's
fixture, and the files the agent leaves behind are checked against the case's assertions. A
case's rubric criteria are graded by a model in one more session per trial, which is shown the
task, the answer and the files, and not which arm made them. With --blind-compare, a model also
picks the better of the two outputs of each pair, shown as A and B. Each session uses your
Copilot quota.`,
  [
    [
      "--baseline <folder|none>",
      "Compare with an earlier version of the same skill. Pass a skill folder or a snapshot path such as ./.skillforge/snapshots/<name>/<id> (or its <name> subfolder). Default: none (no skill).",
    ],
    ["--skip-baseline", "Run only the with-skill arm, so there is nothing to compare it with."],
    [
      "--grader-model <id>",
      "The model that judges taste, grades rubric criteria and compares outputs blind. Default: the model of the trials.",
    ],
    [
      "--blind-compare",
      "After the trials, compare the two arms' outputs of every scored pair in one more session of the grader model each, without telling it which arm made which. Its preference is an estimate and does not change pass or fail.",
    ],
    [
      "--activation auto|forced",
      "auto (the default) leaves it to the model to pick the skill. forced injects the skill before the case prompt of each with-skill (and earlier-version) trial, as /<name> would, to measure the skill once it is in use rather than whether it is picked.",
    ],
    ["--seed <n>", "Decides which arm of a pair runs first. Default: random, and recorded."],
    [
      `--taste-judge <${TASTE_JUDGE_MODES.join("|")}>`,
      "Required for taste checks: AI judging or pending human review. Human mode refuses rubric criteria and blind comparison; no judge sessions start.",
    ],
    [
      "--anchor-count <n>",
      "First n examples are taste anchors in store order. Default 2; use the same count in eval certainty.",
    ],
    [
      "--certainty <file>",
      "Explicit certainty.json for AI taste. Only a current result permits taste pass/fail; otherwise judge unverified.",
    ],
    [
      "--min-held-aside <n>",
      "Required certainty evidence count. Default 20 (independent examples, not repeats).",
    ],
    [
      "--min-lower-bound <n>",
      "Required Wilson95 lower bound. Default 0.8; an adjustable bar, not a guarantee.",
    ],
  ],
);

export const evalRunCommand: Command = {
  summary: "Compare the skill with no skill or an earlier version, on the suite's execution cases.",
  run: (args, ctx) =>
    runBenchmarkCommand({ kind: "eval", name: "eval run", help: EVAL_RUN_HELP }, args, ctx),
};
