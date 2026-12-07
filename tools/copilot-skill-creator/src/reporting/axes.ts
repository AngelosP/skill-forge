import type {
  BenchmarkSummary,
  BlindComparisonSummary,
  TrialRow,
  TriggerArmSummary,
} from "../evals/analytics.ts";
import { plural } from "../utils/text.ts";
import { comparisonText } from "./comparison.ts";
import { percent, points, tasteCountsText, tasteSkillCounts } from "./format.ts";

/** One of the brief's six quality questions, answered from the recorded trials. */
export interface Axis {
  question: string;
  answer: string;
  /** Where the reader can check it, and what the answer does not prove. */
  evidence: string;
}

function advertised(withSkill: readonly TrialRow[], trialLabel: string): Axis {
  const question = "Was the skill offered to the model?";
  const evidence = "Each trial's run.json records the runtime's skill catalog.";
  if (withSkill.length === 0) {
    return { question, answer: `No ${trialLabel} has been recorded.`, evidence };
  }
  const ok = withSkill.filter((row) => row.catalogOk).length;
  const answer =
    ok === withSkill.length
      ? `In all ${plural(withSkill.length, trialLabel)} the runtime listed exactly the expected skill.`
      : `In ${ok} of ${plural(withSkill.length, trialLabel)} the runtime listed exactly the expected skill; the others are invalid.`;
  return { question, answer, evidence };
}

function invoked(withSkill: readonly TrialRow[], trialLabel: string): Axis {
  const question = "Was the skill actually invoked?";
  const evidence =
    "The runtime's skill.invoked events, shown under each trial. A skill that was injected rather than chosen (forced) is not counted as triggering.";
  const valid = withSkill.filter((row) => row.valid);
  if (valid.length === 0) {
    return { question, answer: `No valid ${trialLabel} to judge.`, evidence };
  }
  const count = (verdict: TrialRow["verdict"]): number =>
    valid.filter((row) => row.verdict === verdict).length;
  const late = valid.filter((row) => row.lateLoad && row.triggerRule === "first-tool").length;
  const parts = [
    `invoked in ${count("invoked")}`,
    `not invoked in ${count("not_invoked")}${
      late > 0 ? ` (${late} of them loaded the skill only after another tool call)` : ""
    }`,
  ];
  if (count("forced") > 0) parts.push(`injected (forced) in ${count("forced")}`);
  const skipped = withSkill.length - valid.length;
  const answer = `Across ${plural(valid.length, `valid ${trialLabel}`)}: ${parts.join(", ")}.${
    skipped > 0 ? ` ${plural(skipped, "invalid trial")} not counted.` : ""
  }`;
  return { question, answer, evidence };
}

function usedResources(
  withSkill: readonly TrialRow[],
  skillLabel: string,
  pairedTrigger = false,
): Axis {
  const question = "Did it use the skill's own files?";
  const evidence =
    "Successful view calls on files inside the skill folder. Reading a file does not show its instructions were followed.";
  const used = withSkill.filter(
    (row) => row.valid && (row.verdict === "invoked" || row.verdict === "forced" || row.lateLoad),
  );
  if (used.length === 0) {
    const answer =
      pairedTrigger && !withSkill.some((row) => row.valid)
        ? "No valid trials to judge resource use."
        : `No ${pairedTrigger ? "valid trial" : "trial"} used ${skillLabel}, so there is nothing to observe.`;
    return {
      question,
      answer,
      evidence,
    };
  }
  const read = used.filter((row) => row.skillFilesRead.length > 0).length;
  return {
    question,
    answer: `${read} of ${plural(used.length, "trial")} that used ${skillLabel} also read a file from its folder.`,
    evidence,
  };
}

function completed(summary: BenchmarkSummary, skillLabel: string, trialLabel: string): Axis {
  const question = "Did it complete the task?";
  if (summary.execution === null) {
    return {
      question,
      answer: "Not measured: a trigger test checks activation, not whether the task was done.",
      evidence: "An A/B evaluation (skillforge eval run) checks the files each run produces.",
    };
  }
  const evidence = summary.modelGrading
    ? "Recorded checks, including rubric criteria judged by a model. These estimates count toward pass or fail."
    : "Deterministic checks on the files the run produced, listed under each trial. A final answer alone never counts as success.";
  const arm = summary.execution.arms.with_skill;
  const taste = tasteSentence(summary);
  if (arm === null) {
    return { question, answer: `No ${trialLabel} has been recorded.${taste}`, evidence };
  }
  const invalid = arm.invalid > 0 ? ` ${plural(arm.invalid, "invalid trial")} not scored.` : "";
  return {
    question,
    answer: `With ${skillLabel}, ${arm.passed} of ${plural(arm.scored, "scored trial")} passed every check (${percent(arm.passRate)}).${invalid}${taste}`,
    evidence,
  };
}

/** One sentence on the skill's taste outputs; empty when the run has no taste checks. */
function tasteSentence(summary: BenchmarkSummary): string {
  if (summary.taste === null) return "";
  const judge = summary.taste.judge.mode === "human" ? "human review" : "AI judge";
  return ` Taste (${judge}): ${tasteCountsText(tasteSkillCounts(summary.taste))}; pending and unverified outputs are neither passed nor failed.`;
}

function outperformed(summary: BenchmarkSummary, previous: boolean): Axis {
  const question = previous
    ? "Did the new version beat the previous version?"
    : "Did it do better than no skill?";
  if (summary.execution === null) {
    return {
      question,
      answer: "Not measured: a trigger test has no baseline arm.",
      evidence:
        "An A/B evaluation (skillforge eval run) runs each case with and without the skill.",
    };
  }
  const comparison = summary.execution.comparison;
  if (comparison === null) {
    return {
      question,
      answer: previous
        ? "Not measured: no previous-version comparison was run."
        : "Not measured: no without-skill baseline was run.",
      evidence: "A comparison needs both arms, run on the same cases and repeats.",
    };
  }
  const blind = summary.blindComparison;
  const preference = blind === null ? "" : blindPreference(blind, previous);
  const evidence =
    "Pass rates of the two arms over the same cases. Observed counts only: no significance is claimed." +
    (blind === null
      ? ""
      : " The blind comparison is a model's preference between the two outputs, shown as A and B: an estimate that does not change pass or fail.");
  const withSkill = summary.execution.arms.with_skill;
  const { paired } = comparison;
  if (comparison.referenceArm === "previous_skill") {
    const reference = summary.execution.arms.previous_skill;
    return {
      question,
      answer:
        `Pass rate ${percent(withSkill?.passRate ?? null)} for the new version and ${percent(reference?.passRate ?? null)} for the previous version (${points(comparison.passRateDelta)}), ` +
        `from ${comparison.nWithSkill} and ${comparison.nWithoutSkill} scored trials. ` +
        `Of ${plural(paired.pairs, "paired (case, trial) comparison")}: ${comparisonText(comparison).tally}.${preference}`,
      evidence,
    };
  }
  const without = summary.execution.arms.without_skill;
  return {
    question,
    answer:
      `Pass rate ${percent(withSkill?.passRate ?? null)} with the skill and ${percent(without?.passRate ?? null)} without (${points(comparison.passRateDelta)}), ` +
      `from ${comparison.nWithSkill} and ${comparison.nWithoutSkill} scored trials. ` +
      `Of ${plural(paired.pairs, "paired (case, trial) comparison")}: only the skill passed in ${paired.withSkillOnlyPassed}, ` +
      `only the baseline in ${paired.withoutSkillOnlyPassed}, both in ${paired.bothPassed}, neither in ${paired.bothFailed}.${preference}`,
    evidence,
  };
}

/** What the blind comparisons preferred, as a sentence that follows the pass rates. */
function blindPreference(blind: BlindComparisonSummary, earlier: boolean): string {
  if (blind.compared === 0) {
    return blind.eligible > 0 ? " No blind comparison gave a usable answer." : "";
  }
  const [mine, theirs] = earlier
    ? ["this version's output", "the earlier version's"]
    : ["the output with the skill", "the one without"];
  const ties = blind.ties === 1 ? "1 was a tie" : `${blind.ties} were ties`;
  return ` Compared blind by ${blind.model}, ${mine} was preferred in ${blind.withSkillPreferred} of ${plural(blind.compared, "pair")}, ${theirs} in ${blind.baselinePreferred}, and ${ties}.`;
}

function sideEffects(rows: readonly TrialRow[]): Axis {
  const question = "Did it cause side effects?";
  const evidence =
    "What the permission callback and the workspace comparison observed. The counts describe each trial's own disposable workspace; the source fixture is checked again after every trial, and a trial that changed it is reported as invalid. This is not an operating-system sandbox audit.";
  const denials = rows.reduce((sum, row) => sum + row.permissionDenials, 0);
  const denied = rows.filter((row) => row.permissionDenials > 0).length;
  const deleted = rows.reduce((sum, row) => sum + row.deletedFixtureFiles, 0);
  const created = rows.reduce((sum, row) => sum + row.filesCreated, 0);
  const modified = rows.reduce((sum, row) => sum + row.filesModified, 0);
  const parts = [
    denials === 0
      ? "no permission request was denied"
      : `${plural(denials, "permission request")} denied in ${plural(denied, "trial")}`,
    `in the trials' sandbox workspaces: ${plural(created, "file")} created, ${modified} modified, ${
      deleted === 0 ? "no fixture file deleted" : `${plural(deleted, "fixture file")} deleted`
    }`,
  ];
  const sentence = parts.join("; ");
  return { question, answer: `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`, evidence };
}

function triggeringCompared(candidate: TriggerArmSummary, previous: TriggerArmSummary): Axis {
  const rates = ({ confusion: c, metrics: m }: TriggerArmSummary) =>
    `recall ${percent(m.recall)} (${c.TP}/${c.TP + c.FN} positive trials), specificity ${percent(m.specificity)} (${c.TN}/${c.TN + c.FP} negative trials).`;
  return {
    question: "How did automatic triggering compare between versions?",
    answer: `New version: ${rates(candidate)} Previous version: ${rates(previous)}`,
    evidence:
      "Recall counts expected invocations; specificity counts expected non-invocations. Forced and invalid trials are excluded. Neither rate measures task completion.",
  };
}

/** The six questions, kept apart on purpose: they are never folded into one quality score. */
export function buildAxes(summary: BenchmarkSummary): Axis[] {
  const withSkill = summary.trials.filter((row) => row.arm === "with_skill");
  const trigger = summary.trigger;
  if (trigger?.previous_skill && summary.kind === "trigger") {
    const previousRows = summary.trials.filter((row) => row.arm === "previous_skill");
    const byVersion = (describe: (rows: readonly TrialRow[]) => Axis): Axis => {
      const candidate = describe(withSkill);
      const previous = describe(previousRows);
      const missing = "No trials recorded.";
      return {
        ...candidate,
        answer: `New version: ${withSkill.length ? candidate.answer : missing} Previous version: ${previousRows.length ? previous.answer : missing}`,
      };
    };
    return [
      byVersion((rows) => advertised(rows, "trial")),
      byVersion((rows) => invoked(rows, "trial")),
      byVersion((rows) => usedResources(rows, "the skill", true)),
      completed(summary, "the skill", "trial"),
      triggeringCompared(trigger, trigger.previous_skill),
      byVersion(sideEffects),
    ];
  }
  const previous = summary.settings.arms.includes("previous_skill");
  const skillLabel = previous ? "the new version" : "the skill";
  const trialLabel = previous ? "new-version trial" : "with-skill trial";
  return [
    advertised(withSkill, trialLabel),
    invoked(withSkill, trialLabel),
    usedResources(withSkill, skillLabel),
    completed(summary, skillLabel, trialLabel),
    outperformed(summary, previous),
    sideEffects(summary.trials),
  ];
}
