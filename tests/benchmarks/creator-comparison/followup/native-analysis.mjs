import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Offline replay of the direct native CLI study. This file never opens the private pack.
const readSibling = name => readFileSync(new URL(name, import.meta.url));
const hash = data => createHash('sha256').update(data).digest('hex');
const originalReceiptsSha256 = '12daa6bcd425e1a0dccd91316c2f8810aac37cdfd676ff559792157702376501';
const study = 'cc16-native-followup', slot = 'final:signal-debounce-a:claude:skillforge';
const hosts = ['copilot', 'claude'], offerings = ['skillforge', 'anthropic', 'none'];
const count = (rows, predicate) => rows.filter(predicate).length;
const sum = numbers => numbers.length ? numbers.reduce((a, b) => a + b, 0) : null;
const avg = numbers => numbers.length ? sum(numbers) / numbers.length : null;
const graded = r => r.status === 'graded';
const rate = (n, denominator) => n !== null && denominator ? n / denominator : null;

function armResults(finals, briefs, amended) {
  const arms = {};
  for (const host of hosts) {
    arms[host] = {};
    for (const offering of offerings) {
      const rr = finals.filter(r => r.host === host && r.offering === offering);
      const scored = rr.filter(graded);
      const arm = {
        scheduled: rr.length, graded: scored.length, correct: count(scored, r => r.correct),
        delivered: count(rr, r => r.delivered === true), deliveryUnknown: count(rr, r => r.delivered === null),
        selectedOnGraded: offering === 'none' ? null : count(scored, r => r.selection === 'selected'),
        selectedIncludingVerifiedInterrupted: offering === 'none' ? null : count(rr, r => r.selection === 'selected' || r.verifiedActivationBeforeExclusion === true),
        byBrief: Object.fromEntries(briefs.map(b => {
          const bb = scored.filter(r => r.brief === b);
          return [b, {correct: count(bb, r => r.correct), graded: bb.length}];
        })),
      };
      if (amended) arm.rates = {
        correctOnGraded: rate(arm.correct, arm.graded),
        deliveredOnKnown: rate(arm.delivered, arm.scheduled - arm.deliveryUnknown),
        selectedOnGraded: rate(arm.selectedOnGraded, arm.graded),
        verifiedSelectionsOnOfferedStarts: rate(arm.selectedIncludingVerifiedInterrupted, count(rr, r => r.started)),
      };
      arms[host][offering] = arm;
    }
  }
  return arms;
}
function paired(finals, briefs, legs, missingAsFailure) {
  const pairedBriefs = briefs.map(brief => {
    const ids = [...new Set(finals.filter(r => r.brief === brief).map(r => r.case))];
    const pairs = [];
    for (const id of ids) {
      const group = legs.map(([host, arm]) => finals.find(r => r.case === id && r.host === host && r.offering === arm));
      const complete = group.every(graded);
      if (!complete && !(missingAsFailure && group.every(r => r.started))) continue;
      const v = group.map(r => Number(r.correct === true));
      const difference = v[0] - v[1] - (v[2] ?? 0) + (v[3] ?? 0);
      pairs.push({id, complete, legPasses: v, differencePp: 100 * difference});
    }
    return {brief, pairs, effectPp: avg(pairs.map(p => p.differencePp))};
  });
  const effects = pairedBriefs.map(b => b.effectPp).filter(n => n !== null);
  const pairs = pairedBriefs.flatMap(b => b.pairs), meanPp = avg(effects);
  const bound = legs.length * 50;
  const radius = 2 * bound * Math.sqrt(Math.log(40) / (2 * briefs.length));
  return {pairedBriefs, observedGroups: count(pairs, p => p.complete), imputedGroups: count(pairs, p => !p.complete),
    passesByLeg: legs.map((_, i) => sum(pairs.map(p => p.legPasses[i]))), meanPp,
    interval95Pp: !missingAsFailure && effects.length === briefs.length
      ? [Math.max(-bound, meanPp - radius), Math.min(bound, meanPp + radius)] : null};
}
function contrasts(finals, briefs, sensitivity) {
  const compare = legs => paired(finals, briefs, legs, sensitivity);
  const h = Object.fromEntries(hosts.map(host => [host, Object.fromEntries([
    ['skillforgeMinusAnthropic', 'skillforge', 'anthropic'], ['skillforgeMinusNone', 'skillforge', 'none'],
    ['anthropicMinusNone', 'anthropic', 'none'],
  ].map(([label, a, b]) => [label, compare([[host, a], [host, b]])]))]));
  return {...h, nativeLiftDifference: compare([['copilot', 'skillforge'], ['copilot', 'none'], ['claude', 'anthropic'], ['claude', 'none']])};
}
function executionCosts(rows, amended) {
  const summarize = rr => {
    const billed = rr.map(r => r.cost).filter(Number.isFinite), estimates = rr.map(r => r.estimatedUsd).filter(Number.isFinite);
    return {slots: new Set(rr.map(r => r.slot)).size, ...(amended ? {executions: rr.length, reportedEstimates: estimates.length} : {}),
      reportedCharges: billed.length, billedTotal: billed.length === rr.length ? sum(billed) : null,
      estimatedUsd: sum(estimates), elapsedMs: sum(rr.map(r => r.elapsedMs).filter(Number.isFinite))};
  };
  return Object.fromEntries(hosts.map(host => {
    const rr = rows.filter(r => r.host === host);
    return [host, {unit: host === 'copilot' ? 'Copilot AI credits' : 'USD', all: summarize(rr),
      drafts: summarize(rr.filter(r => r.phase === 'draft')),
      finals: Object.fromEntries(offerings.map(arm => [arm, summarize(rr.filter(r => r.phase === 'final' && r.offering === arm))]))}];
  }));
}

function report(rows, evidence, executions) {
  const briefs = [...new Set(rows.map(r => r.brief))];
  const drafts = rows.filter(r => r.phase === 'draft'), finals = rows.filter(r => r.phase === 'final');
  for (const r of finals) {
    const draft = drafts.find(d => d.brief === r.brief && d.offering === r.offering);
    assert.equal(r.candidateDigest, r.offering === 'none' ? null : draft.candidateDigest);
    assert.equal(r.lockDigest, evidence.draftLockSha256);
    assert.equal(typeof r.correct === 'boolean', graded(r));
    assert.ok(!r.correct || r.delivered === true);
  }
  const status = [...new Set(rows.map(r => r.status))].map(s => [s, count(rows, r => r.status === s)]);
  const amended = executions !== undefined;
  return {schema: 1, registrationSha256: evidence.registrationSha256, scheduled: rows.length, started: count(rows, r => r.started),
    ...(amended ? {logicalSlots: rows.length, actualExecutions: count(executions, r => r.started)} : {}),
    statuses: Object.fromEntries(status), arms: armResults(finals, briefs, amended),
    validOnly: contrasts(finals, briefs, false), startedMissingAsFailure: contrasts(finals, briefs, true),
    costs: executionCosts(executions ?? rows, amended)};
}

function replacement(archive, protocol, evidence) {
  const original = evidence.slots.find(r => r.slot === slot);
  const {receipt: r, ...header} = archive;
  assert.deepEqual(header, {
    schema: 1, study, reason: 'user-requested-uncapped-rerun', slot, attempt: 2,
    registrationSha256: evidence.registrationSha256, originalReceiptsSha256,
    commitmentSha256: evidence.commitmentSha256, draftLockSha256: evidence.draftLockSha256,
    originalEvidenceSha256: original.nativeEvidenceDigest, turnLimit: null,
  }, 'Rerun does not match the authorized amendment');
  assert.deepEqual(Object.keys(r).sort(), [
    'slot', 'started', 'status', 'reason', 'candidateDigest', 'cost', 'estimatedUsd', 'elapsedMs',
    'nativeEvidenceDigest', 'lockDigest', 'delivered', 'correct', 'selection', 'artifactSha256', 'nativeReportedTurns',
  ].sort(), 'Unexpected rerun receipt fields');
  assert.equal(r.slot, slot);
  assert.equal(r.started, true);
  assert.equal(r.candidateDigest, original.candidateDigest);
  assert.equal(r.lockDigest, evidence.draftLockSha256);
  const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  // The archive producer verifies the private run; public replay can bind it and reject reused evidence.
  assert.ok(digest(r.nativeEvidenceDigest) && !evidence.slots.some(s => s.nativeEvidenceDigest === r.nativeEvidenceDigest),
    'A replacement needs distinct native execution evidence');
  assert.ok(Number.isSafeInteger(r.nativeReportedTurns) && r.nativeReportedTurns > 0, 'Expected a positive safe integer for nativeReportedTurns');
  for (const k of ['cost', 'estimatedUsd']) assert.ok(r[k] === null || (Number.isFinite(r[k]) && r[k] >= 0), `Invalid ${k}`);
  assert.ok(Number.isFinite(r.elapsedMs) && r.elapsedMs >= 0, 'Invalid elapsedMs');
  if (graded(r)) {
    assert.equal(r.reason, null);
    assert.equal(typeof r.correct, 'boolean');
    assert.equal(typeof r.delivered, 'boolean');
    assert.ok(!r.correct || r.delivered);
    assert.ok(r.delivered ? digest(r.artifactSha256) : r.artifactSha256 === null);
    assert.ok(['selected', 'absent'].includes(r.selection));
  } else {
    assert.equal(r.status, 'infra-invalid');
    assert.ok(typeof r.reason === 'string' && r.reason.trim() && r.reason.trim() !== original.reason,
      'An uncapped exclusion needs a reason other than the original turn limit');
    assert.equal(r.correct, null);
    assert.equal(r.delivered, null);
    assert.equal(r.selection, 'unknown');
    assert.equal(r.artifactSha256, null);
  }
  // Keep the registered assignment, not the first attempt's exclusion/activation fields.
  return {...protocol.rows.find(row => row.slot === slot), ...r};
}

export function replay(args = [], read = readSibling) {
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === '--original'), 'Usage: node native-analysis.mjs [--original]');
  const receipts = read('./native-receipts.json'), registration = read('./native-registration.json');
  assert.equal(hash(receipts), originalReceiptsSha256, 'Original native receipts changed');
  const evidence = JSON.parse(receipts), protocol = JSON.parse(registration);
  assert.equal(evidence.study, study);
  assert.equal(protocol.study, study);
  assert.equal(evidence.registrationSha256, hash(registration));
  assert.equal(evidence.commitmentSha256, protocol.commitmentSha256);
  assert.equal(evidence.commitmentSha256, hash(read('./commitment.json')));
  assert.deepEqual(evidence.slots.map(r => r.slot), protocol.rows.map(r => r.slot));
  assert.equal(new Set(evidence.slots.map(r => r.slot)).size, protocol.limits.maximumSessions);
  const rows = protocol.rows.map((r, i) => ({...r, ...evidence.slots[i]}));
  const original = report(rows, evidence);
  if (args[0] === '--original') return original;

  let bytes;
  try { bytes = read('./native-rerun.json'); }
  catch (error) { if (error.code === 'ENOENT') return original; throw error; }
  const amendment = JSON.parse(bytes), rerun = replacement(amendment, protocol, evidence);
  const effective = rows.map(r => r.slot === slot ? rerun : r);
  return {schema: 2, amendment, original, current: report(effective, evidence, [...rows, rerun])};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(replay(process.argv.slice(2)), null, 2) + '\n');
}
