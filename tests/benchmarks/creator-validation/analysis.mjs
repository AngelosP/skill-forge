const ARMS = ['baseline', 'candidate', 'anthropic'];
const STATUSES = ['graded', 'author-failed', 'timeout', 'infra-invalid', 'not-started'];
const KEYS = ['slotId', 'phase', 'arm', 'draft', 'set', 'caseId', 'repeat', 'status', 'correct', 'selection'];
const cellKey = (row) => JSON.stringify([row.phase, row.arm, row.draft, row.set, row.caseId, row.repeat]);
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const valueOf = (row) => row?.status === 'graded' ? Number(row.correct) : row?.status === 'author-failed' ? 0 : null;
const costUnit = (row) => row.phase === 'author' && ['baseline', 'candidate'].includes(row.arm) ? 'premiumRequests' : 'nativeApiEstimate';
const resolved = (cell) => cell.status === 'author-failed' ||
  (cell.status === 'graded' && (cell.kind === 'near-miss' ? cell.selection !== null : cell.value !== null));

export function screenVerdict({ eligible, difference, lower, upper }) {
  if (!eligible) return 'inconclusive';
  if (difference >= 0.1 && lower > 0) return 'improved in this screen';
  if (upper < 0.1) return 'no demonstrated improvement';
  return 'inconclusive';
}

export function randomGenerator(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed must be a uint32');
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let value = Math.imul(seed ^ seed >>> 15, seed | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function bootstrapOptions(options) {
  const bootstrapReplicates = options.bootstrapReplicates ?? 10000;
  const seed = options.seed ?? 170017;
  if (!Number.isInteger(bootstrapReplicates) || bootstrapReplicates < 100 || bootstrapReplicates > 100000) {
    throw new Error('bootstrapReplicates must be an integer between 100 and 100000');
  }
  randomGenerator(seed);
  return { bootstrapReplicates, seed };
}

// Flattened order: draft (6), set (3), positive case (2), repeat (2).
// A single signed difference retains both arms' complete row identity.
export function bootstrapDifference(differences, options = {}) {
  if (differences.length !== 72 || Array.from(differences).some((v) => !Number.isFinite(v) || v < -1 || v > 1)) {
    throw new Error('Expected 72 finite paired differences in [-1, 1]');
  }
  const { bootstrapReplicates, seed } = bootstrapOptions(options);
  const random = randomGenerator(seed);
  const samples = new Float64Array(bootstrapReplicates);
  const drafts = new Uint8Array(6);
  for (let b = 0; b < bootstrapReplicates; b++) {
    for (let d = 0; d < 6; d++) drafts[d] = Math.floor(random() * 6);
    let total = 0;
    for (let s = 0; s < 3; s++) {
      const set = Math.floor(random() * 3);
      for (let c = 0; c < 2; c++) {
        for (let d = 0; d < 6; d++) {
          const offset = drafts[d] * 12 + set * 4 + c * 2;
          total += differences[offset + Math.floor(random() * 2)];
          total += differences[offset + Math.floor(random() * 2)];
        }
      }
    }
    samples[b] = total / 72;
  }
  samples.sort();
  const quantile = (p) => {
    const index = (samples.length - 1) * p;
    const low = Math.floor(index);
    return samples[low] + (samples[Math.ceil(index)] - samples[low]) * (index - low);
  };
  return {
    lower: quantile(0.025), upper: quantile(0.975),
    percentileLevel: 0.95, bootstrapReplicates, seed,
    interpretation: 'Exploratory percentile uncertainty; few clusters, no assured 95% coverage.',
  };
}

function validateCases(cases) {
  if (!Array.isArray(cases) || cases.length !== 9) throw new Error('cases must define exactly nine cases');
  const ids = new Set();
  const sets = new Map();
  for (const item of cases) {
    if (!item || Object.keys(item).sort().join() !== 'caseId,kind,set' ||
        typeof item.set !== 'string' || !item.set || typeof item.caseId !== 'string' || !item.caseId ||
        !['positive', 'near-miss'].includes(item.kind) || ids.has(item.caseId)) {
      throw new Error('Invalid or duplicate case definition');
    }
    ids.add(item.caseId);
    if (!sets.has(item.set)) sets.set(item.set, []);
    sets.get(item.set).push(item);
  }
  if (sets.size !== 3 || [...sets.values()].some((items) =>
    items.length !== 3 || items.filter((item) => item.kind === 'positive').length !== 2)) {
    throw new Error('Expected three sets, each with two positives and one near-miss');
  }
  return [...sets.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .flatMap(([, items]) => items.sort((a, b) => a.caseId < b.caseId ? -1 : 1));
}

function summarize(cells) {
  const known = cells.filter((cell) => cell.value !== null);
  const successes = known.reduce((sum, cell) => sum + cell.value, 0);
  const missing = cells.length - known.length;
  const dispositions = Object.fromEntries([...STATUSES, 'absent'].map((status) => [status, 0]));
  const selectionCounts = Object.fromEntries(['loaded', 'not-loaded', 'unknown'].map((selection) =>
    [selection, { correct: 0, incorrect: 0 }]));
  for (const cell of cells) {
    dispositions[cell.status]++;
    if (cell.status === 'graded') selectionCounts[cell.selection ?? 'unknown'][cell.value ? 'correct' : 'incorrect']++;
  }
  return {
    assigned: cells.length, known: known.length, missing, successes,
    rate: missing ? null : successes / cells.length,
    observedKnownRate: known.length ? successes / known.length : null,
    bounds: { lower: successes / cells.length, upper: (successes + missing) / cells.length },
    dispositions, selectionCounts,
  };
}

function summarizeSelection(cells) {
  const dispositions = Object.fromEntries([...STATUSES, 'absent'].map((status) => [status, 0]));
  const selectionCounts = { loaded: 0, 'not-loaded': 0, unknown: 0 };
  for (const cell of cells) {
    dispositions[cell.status]++;
    selectionCounts[cell.status === 'graded' ? cell.selection ?? 'unknown' : 'unknown']++;
  }
  return {
    assigned: cells.length, missing: cells.filter((cell) => !resolved(cell)).length, dispositions, selectionCounts,
    selectionRates: Object.fromEntries(Object.entries(selectionCounts).map(([key, count]) => [key, count / cells.length])),
    interpretation: 'Selection-only counts over assigned cells; author-failed is resolved but not a native selection observation.',
  };
}

export function analyze(rows, options = {}) {
  if (!Array.isArray(rows)) throw new Error('rows must be an array');
  const cases = validateCases(options.cases);
  const bootstrap = bootstrapOptions(options);
  if (options.stopped !== undefined && typeof options.stopped !== 'boolean') throw new Error('stopped must be boolean');
  if (options.contamination !== undefined && typeof options.contamination !== 'boolean') throw new Error('contamination must be boolean');
  const caseById = new Map(cases.map((item) => [item.caseId, item]));
  const developmentCase = options.developmentCase ?? { set: 'development', caseId: 'dev1', kind: 'positive' };
  if (!developmentCase || Object.keys(developmentCase).sort().join() !== 'caseId,kind,set' ||
      typeof developmentCase.set !== 'string' || !developmentCase.set ||
      typeof developmentCase.caseId !== 'string' || !developmentCase.caseId ||
      developmentCase.kind !== 'positive' || caseById.has(developmentCase.caseId)) {
    throw new Error('developmentCase must declare a disjoint positive case');
  }
  const byCell = new Map();
  const slots = new Set();
  let developmentCount = 0;
  for (const row of rows) {
    if (!row || KEYS.some((key) => !Object.hasOwn(row, key)) ||
        Object.keys(row).some((key) => !KEYS.includes(key) && key !== 'cost')) throw new Error('Invalid row keys');
    if (typeof row.slotId !== 'string' || !row.slotId || slots.has(row.slotId)) throw new Error('Duplicate or invalid slotId');
    if (!['final', 'development', 'author'].includes(row.phase) ||
        ![...ARMS, 'none'].includes(row.arm) || !STATUSES.includes(row.status)) throw new Error('Unknown phase, arm, or status');
    const selectionOnly = row.phase === 'final' && caseById.get(row.caseId)?.kind === 'near-miss';
    if (row.status === 'graded' && !selectionOnly ? typeof row.correct !== 'boolean' : row.correct !== null) {
      throw new Error('Graded positive/author correctness must be boolean; near-miss and ungraded correctness must be null');
    }
    if (![null, 'loaded', 'not-loaded'].includes(row.selection) ||
        (row.status !== 'graded' && row.selection !== null)) throw new Error('Invalid selection');
    if (row.cost !== undefined && row.cost !== null &&
        (typeof row.cost !== 'object' ||
         Object.keys(row.cost).sort().join() !== 'nativeApiEstimate,premiumRequests' ||
         Object.values(row.cost).some((cost) => cost !== null && (!Number.isFinite(cost) || cost < 0)))) {
      throw new Error('cost requires separate nullable nativeApiEstimate and premiumRequests');
    }
    const nonapplicableUnit = costUnit(row) === 'premiumRequests' ? 'nativeApiEstimate' : 'premiumRequests';
    if (row.cost?.[nonapplicableUnit] !== null && row.cost?.[nonapplicableUnit] !== undefined) {
      throw new Error('Cost reported in a nonapplicable unit');
    }
    if (row.arm === 'none' ? row.draft !== null : !Number.isInteger(row.draft) || row.draft < 1 || row.draft > 6) {
      throw new Error('Unknown draft; shared controls require draft null');
    }
    if (row.phase === 'author') {
      if (row.arm === 'none' || row.set !== null || row.caseId !== null || row.repeat !== null || row.selection !== null) {
        throw new Error('Invalid author dimensions');
      }
    } else if (row.phase === 'development') {
      if (row.caseId !== developmentCase.caseId || row.set !== developmentCase.set ||
          row.repeat !== 1 || (row.arm !== 'none' && row.draft !== 1)) throw new Error('Unknown planned development cell');
    } else if (!caseById.has(row.caseId) || caseById.get(row.caseId).set !== row.set || ![1, 2].includes(row.repeat)) {
      throw new Error('Unknown case, set, or repeat');
    }
    if (row.arm === 'none' && (row.status === 'author-failed' || row.selection === 'loaded')) throw new Error('Invalid control disposition');
    if (row.phase === 'development' && ++developmentCount > 4) throw new Error('At most four excluded development slots');
    const key = cellKey(row);
    if (byCell.has(key)) throw new Error('Duplicate dimensional cell');
    byCell.set(key, row);
    slots.add(row.slotId);
  }
  const authors = new Map();
  const authorDispositions = Object.fromEntries([...STATUSES, 'absent'].map((status) => [status, 0]));
  for (const arm of ARMS) for (let draft = 1; draft <= 6; draft++) {
    const author = byCell.get(cellKey({ phase: 'author', arm, draft, set: null, caseId: null, repeat: null }));
    authors.set(`${arm}:${draft}`, author);
    authorDispositions[author?.status ?? 'absent']++;
  }
  const resolveCell = (dimensions, kind) => {
    const author = authors.get(`${dimensions.arm}:${dimensions.draft}`);
    const row = byCell.get(cellKey(dimensions));
    if (author?.status === 'author-failed' && row && !['author-failed', 'not-started'].includes(row.status)) {
      throw new Error('Failed author cannot have executed dependent rows');
    }
    if (row?.status === 'author-failed' && author?.status !== 'author-failed') {
      throw new Error('Dependent author-failed requires a matching failed author');
    }
    if (dimensions.arm !== 'none' && ['graded', 'timeout'].includes(row?.status) && author?.status !== 'graded') {
      throw new Error('Unresolved author cannot have executed dependent rows');
    }
    const status = author?.status === 'author-failed' ? 'author-failed' : row?.status ?? 'absent';
    return {
      ...dimensions, kind, status,
      value: kind === 'near-miss' ? null : status === 'author-failed' ? 0 : valueOf(row),
      selection: status === 'graded' ? row.selection : null,
    };
  };
  const cells = [];
  for (const arm of [...ARMS, 'none']) for (const draft of arm === 'none' ? [null] : [1, 2, 3, 4, 5, 6]) {
    for (const item of cases) for (const repeat of [1, 2]) {
      const dimensions = { phase: 'final', arm, draft, set: item.set, caseId: item.caseId, repeat };
      cells.push(resolveCell(dimensions, item.kind));
    }
  }
  const development = [...ARMS, 'none'].map((arm) => resolveCell({
    phase: 'development', arm, draft: arm === 'none' ? null : 1,
    set: developmentCase.set, caseId: developmentCase.caseId, repeat: 1,
  }, 'positive'));
  const rates = {};
  for (const arm of [...ARMS, 'none']) {
    rates[arm] = {};
    for (const kind of ['positive', 'near-miss']) {
      const subset = cells.filter((cell) => cell.arm === arm && cell.kind === kind);
      if (kind === 'near-miss') {
        rates[arm][kind] = summarizeSelection(subset);
        continue;
      }
      const summary = summarize(subset);
      const drafts = arm === 'none' ? [] : [1, 2, 3, 4, 5, 6].map((draft) => ({
        draft, ...summarize(subset.filter((cell) => cell.draft === draft)),
      }));
      const draftMeans = drafts.map((draft) => draft.rate);
      const completeDrafts = draftMeans.length === 6 && draftMeans.every((rate) => rate !== null);
      const repeatDiscordance = { comparable: 0, discordant: 0, missing: 0, authorFailed: 0, rate: null };
      for (let i = 0; i < subset.length; i += 2) {
        const [a, b] = [subset[i].value, subset[i + 1].value];
        if (subset[i].status === 'author-failed' || subset[i + 1].status === 'author-failed') repeatDiscordance.authorFailed++;
        else if (a === null || b === null) repeatDiscordance.missing++;
        else {
          repeatDiscordance.comparable++;
          if (a !== b) repeatDiscordance.discordant++;
        }
      }
      if (repeatDiscordance.comparable) repeatDiscordance.rate = repeatDiscordance.discordant / repeatDiscordance.comparable;
      rates[arm][kind] = {
        ...summary, drafts, draftMeans,
        draftRange: completeDrafts ? [Math.min(...draftMeans), Math.max(...draftMeans)] : null,
        draftSD: completeDrafts ? Math.sqrt(draftMeans.reduce((sum, rate) => sum + (rate - mean(draftMeans)) ** 2, 0) / 5) : null,
        repeatDiscordance,
      };
    }
  }
  const baseline = cells.filter((cell) => cell.arm === 'baseline' && cell.kind === 'positive');
  const candidate = cells.filter((cell) => cell.arm === 'candidate' && cell.kind === 'positive');
  const pairs = { wins: 0, losses: 0, ties: 0, unknown: 0 };
  const differences = [];
  let lower = 0;
  let upper = 0;
  for (let i = 0; i < baseline.length; i++) {
    const a = baseline[i].value;
    const b = candidate[i].value;
    lower += (b ?? 0) - (a ?? 1);
    upper += (b ?? 1) - (a ?? 0);
    if (a === null || b === null) pairs.unknown++;
    else {
      differences.push(b - a);
      pairs[b > a ? 'wins' : b < a ? 'losses' : 'ties']++;
    }
  }
  const primary = {
    estimand: 'candidate minus baseline strict correctness, positive cases, equal draft/case/repeat weight',
    assignedPairs: 72, pairs,
    difference: pairs.unknown ? null : mean(differences),
    observedPairedDifference: differences.length ? mean(differences) : null,
    missingBounds: { lower: lower / 72, upper: upper / 72 },
    uncertainty: pairs.unknown ? null : bootstrapDifference(differences, bootstrap),
  };
  const contrast = (field, value, omit = false) => {
    const kept = baseline.map((cell, index) => ({ cell, other: candidate[index] }))
      .filter(({ cell }) => omit ? cell[field] !== value : cell[field] === value);
    return {
      ...(omit ? { omitted: value } : { [field === 'draft' ? 'round' : 'set']: value }),
      assignedPairs: kept.length,
      difference: kept.some(({ cell, other }) => cell.value === null || other.value === null) ? null :
        mean(kept.map(({ cell, other }) => other.value - cell.value)),
      missingBounds: {
        lower: mean(kept.map(({ cell, other }) => (other.value ?? 0) - (cell.value ?? 1))),
        upper: mean(kept.map(({ cell, other }) => (other.value ?? 1) - (cell.value ?? 0))),
      },
    };
  };
  primary.byRound = [1, 2, 3, 4, 5, 6].map((draft) => contrast('draft', draft));
  primary.byCaseSet = [...new Set(cases.map((item) => item.set))].map((set) => contrast('set', set));
  primary.leaveOneOut = {
    interpretation: 'Descriptive sensitivity only; not independent estimates or a decision gate.',
    rounds: [1, 2, 3, 4, 5, 6].map((draft) => contrast('draft', draft, true)),
    caseSets: [...new Set(cases.map((item) => item.set))].map((set) => contrast('set', set, true)),
  };
  const missingFinals = cells.filter((cell) => !resolved(cell));
  const finalMissing = missingFinals.length;
  const developmentMissing = development.filter((cell) => !resolved(cell)).length;
  const authorsMissing = 18 - authorDispositions.graded - authorDispositions['author-failed'];
  const eligible = !options.stopped && !options.contamination && finalMissing === 0 && authorsMissing === 0 && developmentMissing === 0;
  const verdict = screenVerdict({
    eligible, difference: primary.difference,
    lower: primary.uncertainty?.lower, upper: primary.uncertainty?.upper,
  });
  const ineligibleCauses = [];
  if (options.stopped) ineligibleCauses.push('stopped');
  if (options.contamination || rows.some((row) => ['infra-invalid', 'timeout'].includes(row.status))) {
    ineligibleCauses.push('contamination or infrastructure-unknown');
  }
  if (finalMissing) {
    const positives = missingFinals.filter((cell) => cell.kind === 'positive').length;
    ineligibleCauses.push(`missing finals ${finalMissing} (positive ${positives}, near-miss ${finalMissing - positives})`);
  }
  if (authorsMissing) ineligibleCauses.push(`missing authors ${authorsMissing}`);
  if (developmentMissing) ineligibleCauses.push(`missing development ${developmentMissing}`);
  const costs = Object.fromEntries(['nativeApiEstimate', 'premiumRequests'].map((unit) => {
    const applicable = rows.filter((row) => costUnit(row) === unit);
    const known = applicable.map((row) => row.cost?.[unit]).filter((value) => value !== null && value !== undefined);
    return [unit, {
      observedTotal: known.length ? known.reduce((sum, value) => sum + value, 0) : null,
      reportedRows: known.length, missingRows: applicable.length - known.length,
      applicableRows: applicable.length, nonApplicableRows: rows.length - applicable.length,
    }];
  }));
  return {
    schemaVersion: 1, rates, primary, eligible, verdict,
    verdictReason: eligible ? 'Complete-information exploratory screening rule only.' : `Not eligible: ${ineligibleCauses.join('; ')}.`,
    authorDispositions, developmentDispositions: summarize(development).dispositions, costs,
    costScope: 'Supplied rows only; author baseline/candidate use premium requests, all other rows native API estimates.',
    credits: 'not independently counted',
    counts: {
      authorSlots: 18, finalCreatorSlots: 324, sharedControlSlots: 18,
      developmentExcluded: developmentCount, developmentResolved: 4 - developmentMissing, developmentMissing, maximumSessions: 364,
      finalMissing, authorsMissing, suppliedRows: rows.length,
    },
    interpretation: 'Offline exploratory screen; no population claim or model attribution.',
  };
}
