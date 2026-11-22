import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, bootstrapDifference, screenVerdict } from './analysis.mjs';

const cases = ['a', 'b', 'c'].flatMap((set) => [
  { set, caseId: `${set}-p1`, kind: 'positive' },
  { set, caseId: `${set}-p2`, kind: 'positive' },
  { set, caseId: `${set}-n`, kind: 'near-miss' },
]);
const developmentCase = { set: 'development', caseId: 'dev1', kind: 'positive' };
const options = { cases, developmentCase, bootstrapReplicates: 1000, seed: 17 };
function fixture(outcome = () => true, authorStatus = () => 'graded') {
  const rows = [];
  function add(dimensions) {
    const negative = dimensions.caseId?.endsWith('-n');
    const author = rows.find((row) => row.phase === 'author' && row.arm === dimensions.arm && row.draft === dimensions.draft);
    const status = dimensions.phase === 'author' ? authorStatus(dimensions) :
      dimensions.arm === 'none' || author?.status === 'graded' ? 'graded' :
        author?.status === 'author-failed' ? 'author-failed' : 'not-started';
    rows.push({
      slotId: `slot-${rows.length}`, ...dimensions, status,
      correct: status !== 'graded' || negative ? null : outcome(dimensions),
      selection: status === 'graded' && (negative || dimensions.arm === 'none') ? 'not-loaded' : null,
    });
  }
  for (const arm of ['baseline', 'candidate', 'anthropic']) for (let draft = 1; draft <= 6; draft++) {
    add({ phase: 'author', arm, draft, set: null, caseId: null, repeat: null });
  }
  for (const arm of ['baseline', 'candidate', 'anthropic', 'none']) {
    for (const draft of arm === 'none' ? [null] : [1, 2, 3, 4, 5, 6]) {
      for (const item of cases) for (const repeat of [1, 2]) {
        add({ phase: 'final', arm, draft, set: item.set, caseId: item.caseId, repeat });
      }
    }
  }
  for (const arm of ['baseline', 'candidate', 'anthropic', 'none']) {
    add({ phase: 'development', arm, draft: arm === 'none' ? null : 1, set: developmentCase.set, caseId: developmentCase.caseId, repeat: 1 });
  }
  return rows;
}

test('positive-kind estimand, shared controls, and development exclusions', () => {
  const rows = fixture((row) => row.arm === 'candidate' ? !row.caseId?.endsWith('-n') : row.arm !== 'baseline');
  for (const row of rows) if (row.phase === 'development') row.correct = false;
  const result = analyze(rows, options);
  assert.equal(result.counts.suppliedRows, 364);
  assert.equal(result.counts.developmentExcluded, 4);
  assert.equal(result.rates.none.positive.assigned, 12);
  assert.equal(result.rates.none['near-miss'].assigned, 6);
  assert.equal(result.primary.difference, 1);
  assert.deepEqual(result.primary.pairs, { wins: 72, losses: 0, ties: 0, unknown: 0 });
  assert.equal(result.primary.uncertainty.lower, 1);
  assert.equal(result.primary.uncertainty.upper, 1);
  assert.equal(result.eligible, true);
  assert.equal(result.verdict, 'improved in this screen');
  assert.equal(result.rates.candidate['near-miss'].selectionRates['not-loaded'], 1);
  assert.equal(result.counts.developmentResolved, 4);
  assert.ok(rows.filter((row) => row.arm === 'none').every((row) => row.selection === 'not-loaded'));
});

test('joint resampling retains matched arms, row-order invariance, and seeded repeatability', () => {
  const rows = fixture((row) => ((row.draft ?? 0) + (row.repeat ?? 0) + (row.set?.charCodeAt(0) ?? 0)) % 2 === 0);
  const result = analyze(rows, options);
  assert.deepEqual(analyze([...rows].reverse(), options), result);
  assert.equal(result.primary.difference, 0);
  assert.equal(result.primary.uncertainty.lower, 0);
  assert.equal(result.primary.uncertainty.upper, 0);
  assert.deepEqual(result.primary.pairs, { wins: 0, losses: 0, ties: 72, unknown: 0 });
});

test('draft variation and repeat discordance remain distinct; repeats are not independent drafts', () => {
  const rows = fixture((row) => row.arm === 'candidate' && row.draft <= 3);
  const result = analyze(rows, options);
  assert.deepEqual(result.rates.candidate.positive.draftMeans, [1, 1, 1, 0, 0, 0]);
  assert.deepEqual(result.rates.candidate.positive.draftRange, [0, 1]);
  assert.ok(Math.abs(result.rates.candidate.positive.draftSD - Math.sqrt(0.3)) < 1e-12);
  assert.deepEqual(result.rates.candidate.positive.repeatDiscordance, { comparable: 36, discordant: 0, missing: 0, authorFailed: 0, rate: 0 });
  assert.ok(result.primary.uncertainty.upper - result.primary.uncertainty.lower >= 2 / 3 - 1e-12);
  const repeated = analyze(fixture((row) => row.arm === 'candidate' && row.repeat === 1), options);
  assert.equal(repeated.rates.candidate.positive.draftSD, 0);
  assert.equal(repeated.rates.candidate.positive.repeatDiscordance.rate, 1);
});

test('missing infrastructure remains unknown with one-sided worst/best bounds', () => {
  const rows = fixture();
  const row = rows.find((row) => row.arm === 'candidate' && row.phase === 'final' && row.caseId.endsWith('p1'));
  Object.assign(row, { status: 'infra-invalid', correct: null });
  const result = analyze(rows, options);
  assert.equal(result.primary.difference, null);
  assert.equal(result.primary.uncertainty, null);
  assert.deepEqual(result.primary.missingBounds, { lower: -1 / 72, upper: 0 });
  assert.equal(result.primary.pairs.unknown, 1);
  assert.equal(result.rates.candidate.positive.dispositions['infra-invalid'], 1);
  assert.equal(result.rates.candidate.positive.rate, null);
  assert.equal(result.rates.candidate.positive.observedKnownRate, 1);
  assert.equal(result.eligible, false);
  assert.equal(result.verdict, 'inconclusive');
  const absent = analyze([], options);
  assert.deepEqual(absent.primary.missingBounds, { lower: -1, upper: 1 });
  assert.equal(absent.counts.finalMissing, 342);
});

test('missing nonprimary work or stopped run cannot receive a screen verdict', () => {
  const rows = fixture();
  rows.pop();
  const result = analyze(rows, options);
  assert.equal(result.primary.difference, 0);
  assert.equal(result.eligible, false);
  assert.equal(result.verdict, 'inconclusive');
  assert.equal(analyze(fixture(), { ...options, stopped: true }).eligible, false);
  assert.equal(analyze(fixture(), { ...options, contamination: true }).verdict, 'inconclusive');
  assert.throws(() => analyze(fixture().slice(1), options), /author/);
});

test('failed author contributes assigned-draft zeros without fabricated native outcomes', () => {
  const rows = fixture(() => true, (row) => row.arm === 'candidate' && row.draft === 1 ? 'author-failed' : 'graded');
  assert.ok(rows.filter((row) => row.phase !== 'author' && row.arm === 'candidate' && row.draft === 1)
    .every((row) => row.status === 'author-failed' && row.correct === null && row.selection === null));
  const result = analyze(rows, options);
  assert.equal(result.primary.difference, -1 / 6);
  assert.equal(result.rates.candidate.positive.dispositions['author-failed'], 12);
  assert.equal(result.rates.candidate.positive.selectionCounts.unknown.incorrect, 0);
  assert.equal(result.rates.candidate.positive.selectionCounts.unknown.correct, 60);
  assert.equal(result.authorDispositions['author-failed'], 1);
  assert.equal(result.counts.finalMissing, 0);
  assert.equal(result.eligible, true);
  assert.equal(result.rates.candidate.positive.repeatDiscordance.authorFailed, 6);
  assert.equal(result.counts.developmentResolved, 4);
  assert.equal(result.rates.candidate['near-miss'].dispositions['author-failed'], 6);
  assert.equal(result.rates.candidate['near-miss'].selectionCounts.unknown, 6);
  const dependentOmitted = rows.filter((row) => !(row.phase !== 'author' && row.arm === 'candidate' && row.draft === 1));
  assert.deepEqual(analyze(dependentOmitted, options).primary, result.primary);
});

test('loaded/not-loaded cross correctness is descriptive and excludes unknowns', () => {
  const rows = fixture((row) => row.repeat !== 2);
  for (const row of rows) if (row.phase === 'final' && row.arm === 'candidate') {
    row.selection = row.draft <= 3 ? 'loaded' : 'not-loaded';
  }
  const result = analyze(rows, options);
  assert.deepEqual(result.rates.candidate.positive.selectionCounts, {
    loaded: { correct: 18, incorrect: 18 },
    'not-loaded': { correct: 18, incorrect: 18 },
    unknown: { correct: 0, incorrect: 0 },
  });
});

test('rejects duplicate identities, unknown cells, invalid dispositions and malformed options', () => {
  const rows = fixture();
  assert.throws(() => analyze([...rows, { ...rows[18] }], options), /slotId/);
  assert.throws(() => analyze([...rows, { ...rows[18], slotId: 'other' }], options), /dimensional cell/);
  for (const patch of [
    { set: 'unknown' }, { caseId: 'unknown' }, { repeat: 3 }, { draft: 7 },
    { arm: 'none', draft: 1 }, { correct: 1 }, { status: 'timeout', correct: false },
    { cost: -1 }, { selection: 'maybe' }, { unexpected: true },
  ]) {
    assert.throws(() => analyze([{ ...rows[18], ...patch }], options));
  }
  assert.throws(() => analyze([{ ...rows[18], status: 'author-failed', correct: null }], options), /matching failed author/);
  assert.throws(() => analyze(rows, { ...options, cases: cases.slice(1) }), /nine cases/);
  assert.throws(() => analyze(rows, { ...options, seed: -1 }), /uint32/);
  assert.throws(() => analyze(rows, { ...options, bootstrapReplicates: 0 }), /bootstrapReplicates/);
});

test('bootstrap fixed signed effects and default 10000 replicates', () => {
  assert.equal(bootstrapDifference(new Float64Array(72).fill(-1)).bootstrapReplicates, 10000);
  const fixed = bootstrapDifference(new Float64Array(72).fill(-1), options);
  assert.equal(fixed.lower, -1);
  assert.equal(fixed.upper, -1);
  assert.throws(() => bootstrapDifference([0], options), /72/);
});

test('retains both cases within each selected set, with descriptive leave-one-out effects', () => {
  const rows = fixture((row) => row.arm === 'candidate' && Boolean(row.caseId?.endsWith('p1')));
  const result = analyze(rows, options);
  assert.equal(result.primary.difference, 0.5);
  assert.equal(result.primary.uncertainty.lower, 0.5);
  assert.equal(result.primary.uncertainty.upper, 0.5);
  assert.ok(result.primary.leaveOneOut.rounds.every((row) => row.difference === 0.5));
  assert.ok(result.primary.leaveOneOut.caseSets.every((row) => row.difference === 0.5));
  assert.equal(analyze(fixture(), options).verdict, 'no demonstrated improvement');
});

test('costs retain distinct units, missing null, and reported zero', () => {
  const rows = fixture();
  assert.equal(analyze(rows, options).costs.nativeApiEstimate.observedTotal, null);
  rows[12].cost = { nativeApiEstimate: 0.12, premiumRequests: null };
  rows[1].cost = { nativeApiEstimate: null, premiumRequests: 0 };
  const costs = analyze(rows, options).costs;
  assert.equal(costs.nativeApiEstimate.observedTotal, 0.12);
  assert.equal(costs.premiumRequests.observedTotal, 0);
  assert.equal(costs.premiumRequests.missingRows, 11);
  assert.equal(costs.premiumRequests.nonApplicableRows, rows.length - 12);
  assert.equal(costs.nativeApiEstimate.missingRows, rows.length - 13);
  assert.equal(costs.nativeApiEstimate.nonApplicableRows, 12);
  assert.equal(analyze(rows, options).credits, 'not independently counted');
  rows[0].cost = { nativeApiEstimate: 0.12, premiumRequests: null };
  assert.throws(() => analyze(rows, options), /nonapplicable/);
});

test('near-miss outcomes are selection-only and unknown selection blocks completeness', () => {
  const rows = fixture();
  const negative = rows.find((row) => row.arm === 'candidate' && row.caseId?.endsWith('-n'));
  negative.selection = 'loaded';
  const result = analyze(rows, options);
  const summary = result.rates.candidate['near-miss'];
  assert.equal(result.eligible, true);
  assert.deepEqual(summary.selectionCounts, { loaded: 1, 'not-loaded': 35, unknown: 0 });
  assert.equal(summary.selectionRates.loaded, 1 / 36);
  assert.equal(Object.hasOwn(summary, 'rate'), false);
  assert.equal(Object.hasOwn(summary, 'repeatDiscordance'), false);
  negative.selection = null;
  const missing = analyze(rows, options);
  assert.equal(missing.eligible, false);
  assert.equal(missing.counts.finalMissing, 1);
  assert.equal(missing.primary.difference, 0);
  assert.equal(missing.rates.candidate['near-miss'].selectionCounts.unknown, 1);
});

test('ineligible reason identifies a missing near-miss without unrelated causes', () => {
  const rows = fixture();
  rows.find((row) => row.arm === 'candidate' && row.caseId?.endsWith('-n')).selection = null;
  assert.equal(analyze(rows, options).verdictReason, 'Not eligible: missing finals 1 (positive 0, near-miss 1).');
});

test('ineligible reason identifies a stopped run only', () => {
  assert.equal(analyze(fixture(), { ...options, stopped: true }).verdictReason, 'Not eligible: stopped.');
});

test('ineligible reason identifies a contamination-only run', () => {
  assert.equal(analyze(fixture(), { ...options, contamination: true }).verdictReason,
    'Not eligible: contamination or infrastructure-unknown.');
});

test('ineligible reason lists every applicable cause in fixed order', () => {
  const rows = fixture(() => true, (row) => row.arm === 'baseline' && row.draft === 1 ? 'infra-invalid' : 'graded');
  assert.equal(analyze(rows, { ...options, stopped: true }).verdictReason,
    'Not eligible: stopped; contamination or infrastructure-unknown; missing finals 18 (positive 12, near-miss 6); missing authors 1; missing development 1.');
});

test('development case is disjoint, planned, excluded, and required for eligibility', () => {
  const rows = fixture();
  const complete = analyze(rows, options);
  const omitted = analyze(rows.filter((row) => row.phase !== 'development'), options);
  assert.deepEqual(omitted.primary, complete.primary);
  assert.equal(omitted.counts.developmentMissing, 4);
  assert.equal(omitted.eligible, false);
  const dev = rows.find((row) => row.phase === 'development');
  Object.assign(dev, { status: 'infra-invalid', correct: null });
  assert.equal(analyze(rows, options).counts.developmentMissing, 1);
  dev.repeat = 2;
  assert.throws(() => analyze(rows, options), /development/);
  assert.throws(() => analyze([], { ...options, developmentCase: cases[0] }), /disjoint/);
});

test('unresolved author prohibits executed dependent work and remains inconclusive when omitted', () => {
  for (const status of ['infra-invalid', 'not-started', 'timeout']) {
    const rows = fixture();
    Object.assign(rows[0], { status, correct: null });
    assert.throws(() => analyze(rows, options), /author/);
    const dependentRemoved = rows.filter((row) => row.phase === 'author' || row.arm !== 'baseline' || row.draft !== 1);
    const report = analyze(dependentRemoved, options);
    assert.equal(report.counts.authorsMissing, 1);
    assert.equal(report.eligible, false);
    assert.equal(report.verdict, 'inconclusive');
    const projected = fixture(() => true, (row) => row.arm === 'baseline' && row.draft === 1 ? status : 'graded');
    const dependents = projected.filter((row) => row.phase !== 'author' && row.arm === 'baseline' && row.draft === 1);
    assert.equal(dependents.length, 19);
    assert.ok(dependents.every((row) => row.status === 'not-started' && row.correct === null && row.selection === null));
    const projectedReport = analyze(projected, { ...options, stopped: false });
    assert.equal(projectedReport.counts.finalMissing, 18);
    assert.equal(projectedReport.counts.developmentMissing, 1);
    assert.equal(projectedReport.rates.baseline.positive.dispositions['not-started'], 12);
    assert.equal(projectedReport.eligible, false);
    assert.equal(projectedReport.verdict, 'inconclusive');
  }
});

test('primary round and case-set contrasts are explicit, paired, and missing-aware', () => {
  const rows = fixture((row) => row.arm === 'candidate' && (row.draft === 1 || row.set === 'a'));
  const report = analyze(rows, options);
  assert.deepEqual(report.primary.byRound.map((row) => row.difference), [1, 1 / 3, 1 / 3, 1 / 3, 1 / 3, 1 / 3]);
  assert.deepEqual(report.primary.byCaseSet.map((row) => row.difference), [1, 1 / 6, 1 / 6]);
  const target = rows.find((row) => row.arm === 'candidate' && row.phase === 'final' && row.caseId === 'a-p1');
  Object.assign(target, { status: 'infra-invalid', correct: null });
  const missing = analyze(rows, options);
  assert.equal(missing.primary.byRound[0].difference, null);
  assert.equal(missing.primary.byCaseSet[0].difference, null);
  assert.equal(missing.primary.byRound[1].difference, 1 / 3);
  assert.equal(missing.primary.byRound[0].missingBounds.upper, 1);
});

const registeredOptions = { ...options, seed: 170017, bootstrapReplicates: 10000 };
const verdictBoundaries = [
  { name: 'difference .0999 with lower > 0', difference: 0.0999, lower: 0.01, upper: 0.2, expected: 'inconclusive' },
  { name: 'difference .10 with lower > 0', difference: 0.1, lower: 0.01, upper: 0.2, expected: 'improved in this screen' },
  { name: 'difference .10 with lower 0', difference: 0.1, lower: 0, upper: 0.2, expected: 'inconclusive' },
  { name: 'upper .0999', difference: 0, lower: -0.1, upper: 0.0999, expected: 'no demonstrated improvement' },
  { name: 'upper .10', difference: 0, lower: -0.1, upper: 0.1, expected: 'inconclusive' },
];
for (const { name, difference, lower, upper, expected } of verdictBoundaries) {
  test(`screenVerdict boundary: ${name}`, () => {
    assert.equal(screenVerdict({ eligible: true, difference, lower, upper }), expected);
  });
}
test('screenVerdict eligibility overrides every threshold outcome', () => {
  for (const { difference, lower, upper } of verdictBoundaries) {
    assert.equal(screenVerdict({ eligible: false, difference, lower, upper }), 'inconclusive');
  }
  assert.equal(screenVerdict({ eligible: false, difference: null, lower: null, upper: null }), 'inconclusive');
});

const thresholdCases = [
  {
    name: 'dispersed wins: estimate 1/12, bounds [1/72, 1/6], below .10 despite positive lower',
    outcome: (row) => {
      const draft = row.draft - 1;
      return row.arm === 'candidate' && row.set === ['a', 'b', 'c'][draft % 3] &&
        row.caseId === `${row.set}-p${Math.floor(draft / 3) + 1}` && row.repeat === draft % 2 + 1;
    },
    difference: 1 / 12,
    checkInterval: ({ lower, upper }) => {
      assert.equal(lower, 1 / 72);
      assert.equal(upper, 1 / 6);
    },
    verdict: 'inconclusive',
  },
  {
    name: 'set-a-only wins have a positive estimate but lower zero: inconclusive',
    outcome: (row) => row.arm === 'candidate' && row.set === 'a',
    difference: 1 / 3,
    checkInterval: ({ lower }) => assert.equal(lower, 0),
    verdict: 'inconclusive',
  },
  {
    name: 'set-a wins and set-b losses have estimate zero but upper at least .10: inconclusive',
    outcome: (row) => (row.arm === 'candidate' && row.set === 'a') || (row.arm === 'baseline' && row.set === 'b'),
    difference: 0,
    checkInterval: ({ upper }) => assert.ok(upper >= 0.1),
    verdict: 'inconclusive',
  },
  {
    name: 'estimate at least .10 and strictly positive lower: improved in this screen',
    outcome: (row) => row.arm === 'candidate' && Boolean(row.caseId?.endsWith('p1')),
    difference: 0.5,
    checkInterval: ({ lower }) => assert.ok(lower > 0),
    verdict: 'improved in this screen',
  },
  {
    name: 'upper strictly below .10: no demonstrated improvement',
    outcome: () => true,
    difference: 0,
    checkInterval: ({ upper }) => assert.ok(upper < 0.1),
    verdict: 'no demonstrated improvement',
  },
];
for (const { name, outcome, difference, checkInterval, verdict } of thresholdCases) {
  test(`registered verdict threshold: ${name}`, () => {
    const rows = fixture(outcome);
    assert.equal(rows.length, 364);
    assert.ok(rows.every((row) => row.status === 'graded'));
    const report = analyze(rows, registeredOptions);
    assert.equal(report.eligible, true);
    assert.equal(report.counts.finalMissing, 0);
    assert.equal(report.counts.authorsMissing, 0);
    assert.equal(report.counts.developmentMissing, 0);
    assert.equal(report.primary.difference, difference);
    assert.equal(report.primary.uncertainty.seed, 170017);
    assert.equal(report.primary.uncertainty.bootstrapReplicates, 10000);
    checkInterval(report.primary.uncertainty);
    assert.equal(report.verdict, verdict);
  });
}
