import type { Command } from "../context.ts";
import { benchmarkHelp, runBenchmarkCommand } from "./benchmark.ts";

export const TRIGGER_TEST_HELP = benchmarkHelp(
  "trigger test",
  `Measures whether Copilot picks the skill on its own. Each trigger case sends its prompt to a fresh
Copilot session that can see the skill, and records whether the agent invoked it. The agent is not
told about the skill. Each trial is a model session and uses your Copilot quota.`,
  [
    [
      "--baseline <folder>",
      "Also test the previous version of the same skill, using the candidate's suite. Pass a skill folder or a stored snapshot. By default only the candidate runs.",
    ],
    ["--seed <n>", "With --baseline, decides which version runs first. Default: random."],
    [
      "--trigger-rule any-time|first-tool",
      "Score activation anywhere in the run (any-time, the default), or only when the first tool call loads the skill (first-tool). Both observations are saved.",
    ],
  ],
);

export const triggerTestCommand: Command = {
  summary: "Measure whether Copilot picks the skill on its own. Uses model sessions.",
  run: (args, ctx) =>
    runBenchmarkCommand(
      { kind: "trigger", name: "trigger test", help: TRIGGER_TEST_HELP },
      args,
      ctx,
    ),
};
