// The full head-to-head study's fixed numbers, in one place so they can be checked against protocol.md line by line.
// Nothing else in the runner restates these values; operator-study.mjs and operator-analysis.mjs read them from here.
export const STUDY = Object.freeze({
  id: 'head-to-head-study',
  seed: 'h2h-study-20261123',
  maxUsd: 30,
  concurrency: 2,
  tasks: 32,
  drafts: 3,
  // Correctness: every draft, the ideal skill and the no-skill control once per study task.
  correct: Object.freeze({ repeats: 1, controlRepeats: 1 }),
  // Screening: control x2 and ideal x3; keep when control <= 1 of 2 correct and ideal >= 2 of 3 correct. An unscored
  // screening trial counts as not correct.
  screen: Object.freeze({ controlRepeats: 2, idealRepeats: 3, controlMaxCorrect: 1, idealMinCorrect: 2 }),
  requests: Object.freeze({ positives: 8, nearMisses: 12 }),
  trigger: Object.freeze({ model: 'claude-haiku-5.5', rule: 'first-tool', repeats: 1, reservePerSessionUsd: 0.02, usdPerCredit: 0.01 }),
  // Session reservations (USD); operator-study.mjs refuses to start if operator.mjs reserves anything else.
  reserve: Object.freeze({ skillforge: 0.20, anthropic: 0.30, execution: 0.03 }),
  // A task is complete only if every frozen draft has at least this many scored skill-choice trials.
  minScored: Object.freeze({ positives: 7, nearMisses: 10 }),
  decision: Object.freeze({
    confidence: 0.95, // one-sided t bounds over complete tasks
    primaryMarginPts: 0, // lower bound of FT(A) - FT(SF) must be > 0
    recallMarginPts: -5, // lower bound of REC(SF) - REC(A) must be > -5 points
    correctMarginPts: -10, // lower bound of COR(SF) - COR(A) must be > -10 points
    minCompleteTasks: 24, // below this, only WORSE or INCONCLUSIVE can be reported
  }),
  // The study stops if more than maxRate of started trials are unscored (checked once minStarted trials have started),
  // or if maxRun trials in a row are unscored.
  unscoredStop: Object.freeze({ maxRate: 0.05, minStarted: 100, maxRun: 3 }),
  restarts: 1, // at most one disclosed restart after a harness fault
  // The pinned Anthropic creator; seal refuses any other checkout.
  anthropic: Object.freeze({ revision: '2dd6bcc0a4733ede749ff44362114a650b66c33a', tree: '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8' }),
});

/** Full reservation of one study task: 6 drafts, 8 correctness trials and 6 x 20 skill-choice trials. */
export function taskReserveUsd(c = STUDY) {
  const drafts = c.drafts * (c.reserve.skillforge + c.reserve.anthropic);
  const correct = (2 * c.drafts + 1) * c.correct.repeats * c.reserve.execution + c.correct.controlRepeats * c.reserve.execution;
  const trigger = 2 * c.drafts * (c.requests.positives + c.requests.nearMisses) * c.trigger.repeats * c.trigger.reservePerSessionUsd;
  return Math.round((drafts + correct + trigger) * 1e6) / 1e6;
}
export const screenReserveUsd = (c = STUDY) => Math.round((c.screen.idealRepeats + c.screen.controlRepeats) * c.reserve.execution * 1e6) / 1e6;
