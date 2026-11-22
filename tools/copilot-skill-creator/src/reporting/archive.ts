import type { TriggerArmSummary, TriggerSummary } from "../evals/analytics.ts";
import type { ReportSummary } from "./benchmark.ts";

/** Project the shared calculations onto the v1 wire contract, including its property order. */
export function archiveSummary(summary: ReportSummary) {
  const { modelGrading: _grader, blindComparison: _blind, ...document } = summary;
  const { activationMode: _mode, ...settings } = summary.settings;
  const execution = summary.execution;
  const arm = ({
    rule: _rule,
    lateLoads: _late,
    progress: _progress,
    observedActivation: _observed,
    cases,
    ...rest
  }: TriggerArmSummary) => ({
    ...rest,
    cases: cases.map(({ lateLoads: _late, ...testCase }) => testCase),
  });
  const trigger = (summary: TriggerSummary) => {
    const { previous_skill, ...candidate } = summary;
    return { ...arm(candidate), ...(previous_skill && { previous_skill: arm(previous_skill) }) };
  };
  return {
    ...document,
    settings,
    trigger: summary.trigger === null ? null : trigger(summary.trigger),
    execution: execution && {
      arms: execution.arms,
      cases: execution.cases,
      comparison: execution.comparison,
    },
    trials: summary.trials.map(
      ({
        lateLoad: _late,
        triggerRule: _rule,
        firstToolVerdict: _first,
        anyTimeVerdict: _any,
        ...row
      }) => row,
    ),
  };
}
