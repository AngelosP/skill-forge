import { fence } from "../evals/transcript.ts";
import { esc } from "../reporting/markdown.ts";
import { plural } from "../utils/text.ts";
import type {
  EvaluationRecord,
  IterationRecord,
  OptimizationRecord,
  Scores,
  StopReason,
} from "./optimizer.ts";
import { type PartScore, ratioText } from "./score.ts";

const STOPS: Record<StopReason, string> = {
  perfect: "The best description was right in every train and dev trial.",
  "dev-perfect":
    "The best description was right in every dev trial, so no candidate could do better on dev, where promotion is decided.",
  patience: "Two iterations in a row brought no improvement on dev.",
  iterations: "Every iteration allowed was used.",
  time: "The time limit was reached before another iteration could start.",
  unscored: "The original description could not be scored on every dev case.",
  cancelled: "The run was cancelled.",
  failed: "The run failed.",
};

function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

function accuracy(score: PartScore | undefined): string {
  if (!score) return "–";
  const text = ratioText(score.correct, score.graded);
  return score.unscored.length > 0 ? `${text} (${score.unscored.length} unscored)` : text;
}

function falsePositives(score: PartScore | undefined): string {
  if (!score) return "–";
  return score.negativeGraded === 0 ? "–" : ratioText(score.falsePositives, score.negativeGraded);
}

function premium(evaluation: EvaluationRecord | null): string {
  if (!evaluation) return "–";
  if (evaluation.premiumRequests === null) return "not reported";
  const value = evaluation.premiumRequests.toFixed(2);
  return evaluation.unreportedTrials > 0
    ? `${value} (${evaluation.unreportedTrials} not reported)`
    : value;
}

function scoreRow(label: string, scores: Scores | null, evaluation: EvaluationRecord | null) {
  return [
    label,
    accuracy(scores?.train),
    accuracy(scores?.dev),
    falsePositives(scores?.dev),
    evaluation ? `\`${evaluation.benchmark}\`` : "–",
  ];
}

function iterationSection(iteration: IterationRecord): string {
  const lines = [
    `### Iteration ${iteration.n}: ${iteration.outcome}`,
    "",
    esc(iteration.reason, 600),
    "",
  ];
  if (iteration.candidate) {
    lines.push("Proposed description:", "", fence(iteration.candidate.description), "");
  }
  if (iteration.rationale) lines.push(`Rationale: ${esc(iteration.rationale, 600)}`, "");
  lines.push(
    `Proposer: ${plural(iteration.sessions, "session")}, ${iteration.premiumRequests.toFixed(2)} premium requests${
      iteration.unreportedSessions > 0 ? ` (${iteration.unreportedSessions} not reported)` : ""
    }; record in \`${iteration.proposals}\`.`,
    "",
  );
  return lines.join("\n");
}

function holdoutSection(record: OptimizationRecord): string {
  const { holdout, winner } = record;
  if (!holdout || !winner) {
    const why =
      winner === null
        ? "No description beat the original during the search, so the holdout was not run."
        : "The run did not reach a normal stop, so the holdout was not run and the winner is not offered.";
    return ["## The holdout", "", why, ""].join("\n");
  }
  const verdict =
    holdout.confirms === null
      ? "The holdout could not be scored for both descriptions, so it neither confirms nor contradicts the search."
      : holdout.confirms
        ? "The winner did at least as well as the original on the holdout, which the proposer never saw."
        : "The winner did worse than the original on the holdout, which the proposer never saw: the improvement on dev may not carry over. Review it before you use it.";
  return [
    "## The holdout",
    "",
    verdict,
    "",
    table(
      ["Description", "Holdout accuracy", "False positives", "Benchmark"],
      [
        [
          "original",
          accuracy(holdout.original.score),
          falsePositives(holdout.original.score),
          `\`${holdout.original.evaluation.benchmark}\``,
        ],
        [
          `iteration ${winner.iteration}`,
          accuracy(holdout.winner.score),
          falsePositives(holdout.winner.score),
          `\`${holdout.winner.evaluation.benchmark}\``,
        ],
      ],
    ),
    "",
  ].join("\n");
}

/** The record as Markdown, for a person to read; `optimization.json` is the source of truth. */
export function renderOptimizationReport(record: OptimizationRecord): string {
  const { split, settings } = record;
  const lines: string[] = [
    `# Description optimization: ${esc(record.skill)}`,
    "",
    `Stopped: **${record.stop.reason}**. ${STOPS[record.stop.reason]}`,
    "",
    esc(record.stop.message, 1000),
    "",
  ];
  if (record.stop.error) {
    lines.push(`Error \`${record.stop.error.code}\`: ${esc(record.stop.error.message, 1000)}`, "");
  }
  lines.push(
    "## Setup",
    "",
    `- Model: \`${record.model}\`; ${plural(settings.repeats, "trial")} of each case per evaluation.`,
    `- Split (seed ${split.seed}): ${plural(split.train.length, "train case")} shown to the proposer, ${plural(split.dev.length, "dev case")} that decide promotion, ${plural(split.holdout.length, "holdout case")} kept for the final check.`,
    `- Up to ${plural(settings.iterations, "iteration")}; the search stops after ${settings.patience} in a row without improvement. At most ${plural(record.maxSessions, "session")} were planned.`,
    `- Used: ${plural(record.usage.sessions, "session")}, ${record.usage.premiumRequests.toFixed(2)} premium requests${
      record.usage.unreportedSessions > 0
        ? ` (${plural(record.usage.unreportedSessions, "session")} reported none)`
        : ""
    }.`,
    "",
    "A candidate is promoted only when its dev accuracy is higher than the best so far and its false positive rate on dev is no higher than the original's.",
    "",
    "## Descriptions",
    "",
    table(
      ["Description", "Train accuracy", "Dev accuracy", "Dev false positives", "Benchmark"],
      [
        scoreRow("original", record.original.scores, record.original.evaluation),
        ...record.iterations
          .filter((iteration) => iteration.candidate !== null)
          .map((iteration) =>
            scoreRow(
              `iteration ${iteration.n}${record.winner?.iteration === iteration.n ? " (winner)" : ""}`,
              iteration.scores,
              iteration.evaluation,
            ),
          ),
      ],
    ),
    "",
    "Original description:",
    "",
    fence(record.original.description),
    "",
  );
  if (record.original.evaluation) {
    lines.push(`Premium requests for the original: ${premium(record.original.evaluation)}.`, "");
  }
  if (record.iterations.length > 0) {
    lines.push("## Iterations", "");
    for (const iteration of record.iterations) lines.push(iterationSection(iteration));
  }
  if (record.winner) {
    lines.push(
      "## Winner",
      "",
      `Iteration ${record.winner.iteration}, in \`${record.winner.dir}\`:`,
      "",
      fence(record.winner.description),
      "",
    );
  }
  lines.push(holdoutSection(record));
  return `${lines.join("\n").trimEnd()}\n`;
}
