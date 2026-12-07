import { fence } from "../evals/transcript.ts";
import { ratioText } from "../optimize/score.ts";
import { esc } from "../reporting/markdown.ts";
import { plural } from "../utils/text.ts";
import { type ReviewRecord, untriedReviewNote } from "./feedback.ts";
import type {
  ExecEvaluation,
  ImproveRecord,
  ImproveStopReason,
  IterationRecord,
  TriggerEvaluation,
} from "./improver.ts";
import type { ExecScore, TriggerScore } from "./score.ts";
import { copyGuardWarning } from "./taste.ts";

const STOPS: Record<ImproveStopReason, string> = {
  perfect: "The best version passed every check in every trial.",
  "nothing-to-fix": "No failure left was one a change to the skill's instructions could fix.",
  unscored: "The original skill could not be scored on every case.",
  patience: "Two iterations in a row brought no improvement.",
  iterations: "Every iteration allowed was used.",
  cancelled: "The run was cancelled.",
  failed: "The run failed.",
  "awaiting-review": "The run is paused until you give your verdicts on the taste outputs.",
  "judge-not-verified":
    "The AI taste judge did not meet the certainty bar against the current examples, so nothing was promoted.",
};

/** The most diagnosis entries and changes an iteration lists. */
const MAX_LISTED = 20;

function reviewText(review: ReviewRecord | null): string {
  if (review === null) return "none";
  const { cases } = review;
  const counts = [
    `${cases.needsWork.length} needing work`,
    `${cases.good.length} good`,
    `${cases.unreviewed.length} not reviewed`,
  ].join(", ");
  const version = review.sameVersion ? "" : ", on a different version of the skill";
  return `${esc(review.file, 80)} from benchmark ${esc(review.benchmarkId, 200)} (${counts}${version}), shown to every improvement session; it never decides a promotion`;
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

function passRate(score: ExecScore): string {
  const text = ratioText(score.passed, score.scored);
  return score.unscored.length > 0 ? `${text} (${score.unscored.length} unscored)` : text;
}

function premium(evaluation: ExecEvaluation | TriggerEvaluation): string {
  if (evaluation.premiumRequests === null) return "not reported";
  const value = evaluation.premiumRequests.toFixed(2);
  return evaluation.unreportedSessions > 0
    ? `${value} (${evaluation.unreportedSessions} not reported)`
    : value;
}

function accuracy(score: TriggerScore): string {
  const text = ratioText(score.correct, score.graded);
  return score.unscored.length > 0 ? `${text} (${score.unscored.length} unscored)` : text;
}

function falsePositives(score: TriggerScore): string {
  return score.negativeGraded === 0 ? "–" : ratioText(score.falsePositives, score.negativeGraded);
}

interface Column {
  label: string;
  evaluation: ExecEvaluation;
}

function columnsOf(record: ImproveRecord): Column[] {
  const columns: Column[] = [];
  if (record.original.evaluation) {
    columns.push({ label: "original", evaluation: record.original.evaluation });
  }
  for (const iteration of record.iterations) {
    if (iteration.evaluation === null) continue;
    const winner = record.winner?.iteration === iteration.n ? " (winner)" : "";
    columns.push({ label: `iteration ${iteration.n}${winner}`, evaluation: iteration.evaluation });
  }
  return columns;
}

/** Passed of scored trials for every case and every version that was evaluated. */
function casesTable(record: ImproveRecord, columns: readonly Column[]): string {
  const rows = record.cases.execution.map((id) => [
    `\`${esc(id, 100)}\``,
    ...columns.map(({ evaluation }) => {
      const result = evaluation.cases.find((entry) => entry.id === id);
      return result ? `${result.passed}/${result.scored}` : "–";
    }),
  ]);
  rows.push(["**all**", ...columns.map(({ evaluation }) => `**${passRate(evaluation.score)}**`)]);
  rows.push(["benchmark", ...columns.map(({ evaluation }) => `\`${evaluation.benchmark}\``)]);
  rows.push(["premium requests", ...columns.map(({ evaluation }) => premium(evaluation))]);
  return table(["Case", ...columns.map((column) => column.label)], rows);
}

function iterationSection(iteration: IterationRecord): string {
  const lines = [
    `### Iteration ${iteration.n}: ${iteration.outcome}`,
    "",
    esc(iteration.reason, 600),
    "",
    `Shown the failures of ${plural(iteration.shown.length, "case")}: ${iteration.shown.map((id) => `\`${esc(id, 100)}\``).join(", ") || "none"}.${
      iteration.omitted.length > 0
        ? ` ${plural(iteration.omitted.length, "more failing case")} left out to keep the prompt short.`
        : ""
    }`,
    "",
  ];
  if (iteration.changed) {
    const { added, modified, removed } = iteration.changed;
    lines.push(
      `Files changed: ${modified} modified, ${added} added, ${removed} removed, after ${plural(iteration.attempts, "attempt")}.`,
      "",
    );
  }
  if (iteration.problems.length > 0) {
    lines.push(
      "Left unfixed in the chosen attempt:",
      "",
      ...iteration.problems.slice(0, MAX_LISTED).map((problem) => `- ${esc(problem, 400)}`),
      "",
    );
  }
  const improvement = iteration.improvement;
  if (improvement && (improvement.diagnosis.length > 0 || improvement.changes.length > 0)) {
    lines.push("The session's own account, which was not used to decide anything:", "");
    for (const entry of improvement.diagnosis.slice(0, MAX_LISTED)) {
      lines.push(
        `- \`${esc(entry.caseId, 100)}\` (${entry.cause}): ${esc(entry.explanation, 400)}`,
      );
    }
    for (const change of improvement.changes.slice(0, MAX_LISTED)) {
      lines.push(`- Changed \`${esc(change.file, 200)}\`: ${esc(change.change, 400)}`);
    }
    lines.push("");
  }
  if (iteration.holdout) {
    lines.push(`Held-aside cases: passed ${passRate(iteration.holdout.score)} scored trials.`, "");
  }
  if (iteration.guards && iteration.guards.length > 0) {
    lines.push(
      "Held back by the taste guards:",
      "",
      ...iteration.guards.map((guard) => `- ${esc(guard, 400)}`),
      "",
    );
  }
  if (iteration.copyGuard) {
    const warning = copyGuardWarning(iteration.n, iteration.copyGuard);
    lines.push(
      warning === null
        ? `Copy guard: no passages of the saved examples found in ${plural(iteration.copyGuard.scannedFiles, "file")}.`
        : `**Warning.** ${esc(warning, 1000)}`,
      "",
    );
  }
  lines.push(
    `Improvement session: ${plural(iteration.sessions, "session")}, ${iteration.premiumRequests.toFixed(2)} premium requests${
      iteration.unreportedSessions > 0 ? ` (${iteration.unreportedSessions} not reported)` : ""
    }; record in \`${iteration.session}\`.`,
    "",
  );
  return lines.join("\n");
}

function triggerSection(record: ImproveRecord): string {
  const { triggers, winner } = record;
  if (winner === null) return "";
  const lines = ["## When the skill is used", ""];
  if (triggers === null) {
    lines.push(
      record.cases.trigger.length === 0
        ? "The suite has no trigger cases, so whether the winner is still used when it should be was not measured."
        : "The run did not reach a normal stop, so the trigger cases were not run.",
      "",
    );
    return lines.join("\n");
  }
  lines.push(
    esc(triggers.reason, 600),
    "",
    table(
      ["Version", "Trigger accuracy", "False positives", "Premium requests", "Benchmark"],
      [
        [
          "original",
          accuracy(triggers.original.score),
          falsePositives(triggers.original.score),
          premium(triggers.original),
          `\`${triggers.original.benchmark}\``,
        ],
        [
          `iteration ${winner.iteration}`,
          accuracy(triggers.winner.score),
          falsePositives(triggers.winner.score),
          premium(triggers.winner),
          `\`${triggers.winner.benchmark}\``,
        ],
      ],
    ),
    "",
  );
  return lines.join("\n");
}

/** The record as Markdown, for a person to read; `improve.json` is the source of truth. */
export function renderImprovementReport(record: ImproveRecord): string {
  const { settings } = record;
  const lines: string[] = [
    `# Skill improvement: ${esc(record.skill)}`,
    "",
    `Stopped: **${record.stop.reason}**. ${STOPS[record.stop.reason]}`,
    "",
    esc(record.stop.message, 1000),
    "",
  ];
  const untried = untriedReviewNote(record.review, record.stop.reason, record.iterations.length);
  if (untried !== null) lines.push(esc(untried, 1000), "");
  if (record.stop.error) {
    lines.push(`Error \`${record.stop.error.code}\`: ${esc(record.stop.error.message, 1000)}`, "");
  }
  lines.push(
    "## Setup",
    "",
    `- Model: \`${record.model}\`; ${plural(settings.repeats, "trial")} of each case per evaluation.`,
    `- ${plural(record.cases.execution.length, "execution case")} evaluated for every version; ${plural(record.cases.trigger.length, "trigger case")} run for the original and the winner only.`,
    `- Up to ${plural(settings.iterations, "iteration")} of up to ${plural(1 + settings.maxRepairs, "improvement session")} each; the loop stops after ${settings.patience} in a row without improvement. At most ${plural(record.maxSessions, "session")} were planned.`,
    `- Author's notes: ${record.notes ? "given to every improvement session" : "none"}.`,
    `- A person's review: ${reviewText(record.review)}.`,
    ...(record.taste
      ? [
          `- Taste checks, judged by ${record.taste.judge === "human" ? "you" : "the AI judge, verified against your examples before each evaluation and each promotion"}. ${plural(record.taste.holdout.holdout.length, "case")} held aside (seed \`${esc(record.taste.holdout.seed, 200)}\`): every version is evaluated on them too, but no session ever sees them.${
            record.taste.reviewDropped > 0
              ? ` ${plural(record.taste.reviewDropped, "review entry", "review entries")} on held-aside cases left out.`
              : ""
          }`,
        ]
      : []),
    `- Used: ${plural(record.usage.sessions, "session")}, ${record.usage.premiumRequests.toFixed(2)} premium requests${
      record.usage.unreportedSessions > 0
        ? ` (${plural(record.usage.unreportedSessions, "session")} reported none)`
        : ""
    }.`,
    "",
    "A revision is promoted only when every case was scored, it passed a higher share of scored trials than the best version so far, and no case that the best version passed in every trial now fails in every trial.",
    "",
    ...(record.taste
      ? [
          "With taste checks it must also have no pending or unverified taste outputs, turn no output the best version's taste check passed into a taste failure, pass at least as high a share of the held-aside cases' scored trials, and turn no passed held-aside taste output into a failure.",
          "",
        ]
      : []),
    `Each improvement session was shown only the failing execution cases of the best version so far: their prompts, the checks that failed, and the agent's final answers. It never saw the suite, the passing cases or the trigger cases${record.review ? ", except that the review showed it the prompt of each case the person judged or commented on" : ""}.`,
    "",
    "The description was kept exactly as it was:",
    "",
    fence(record.description),
    "",
  );
  const columns = columnsOf(record);
  if (columns.length > 0) {
    lines.push(
      "## Results",
      "",
      "Passed of scored trials, per case:",
      "",
      casesTable(record, columns),
      "",
    );
  }
  if (record.iterations.length > 0) {
    lines.push("## Iterations", "");
    for (const iteration of record.iterations) lines.push(iterationSection(iteration));
  }
  if (record.winner) {
    lines.push(
      "## Winner",
      "",
      `Iteration ${record.winner.iteration}, in \`${record.winner.dir}\`: passed ${passRate(record.winner.score)} scored trials.`,
      "",
      esc(record.winner.reason, 600),
      "",
    );
  }
  lines.push(triggerSection(record));
  if (record.winner) {
    lines.push(
      "## Caveats",
      "",
      record.taste
        ? "- The gain was measured on the cases whose failures the sessions were shown; the held-aside cases only guard against a regression, and they are few, so try the winner on tasks of your own before you rely on it."
        : "- The gain was measured on the same cases whose failures the sessions were shown. There is no holdout, so try the winner on tasks of your own before you rely on it.",
      "- A changed body can change when the model picks the skill even though its description is the same, so the trigger cases are run again. Their trial-to-trial noise can hold back a winner that is no worse.",
      "",
    );
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
