import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {replay} from './native-analysis.mjs';

const read = name => readFileSync(new URL(name, import.meta.url));
const hash = data => createHash('sha256').update(data).digest('hex');
const receipts = read('./native-receipts.json'), base = JSON.parse(receipts);
const slot = 'final:signal-debounce-a:claude:skillforge', first = base.slots.find(r => r.slot === slot);
const rerunFile = './native-rerun.json';
const withBytes = bytes => name => name === rerunFile ? bytes : read(name);
const adjusted = archive => replay([], withBytes(JSON.stringify(archive)));

// Only the public anchors come from disk. The artificial second attempt never leaves memory.
function fixture(changes = {}) {
  return {
    schema: 1, study: base.study, reason: 'user-requested-uncapped-rerun', slot, attempt: 2,
    registrationSha256: base.registrationSha256, originalReceiptsSha256: hash(receipts),
    commitmentSha256: base.commitmentSha256, draftLockSha256: base.draftLockSha256,
    originalEvidenceSha256: first.nativeEvidenceDigest, turnLimit: null,
    receipt: {
      slot, started: true, status: 'graded', reason: null, candidateDigest: first.candidateDigest,
      cost: null, estimatedUsd: 0.125, elapsedMs: 1200, nativeEvidenceDigest: hash('in-memory execution'),
      lockDigest: first.lockDigest, delivered: true, correct: true, selection: 'absent',
      artifactSha256: hash('in-memory artifact'), nativeReportedTurns: 50, ...changes,
    },
  };
}

test('original CLI preserves the pre-amendment bytes; only a missing archive defaults to original', () => {
  const cli = fileURLToPath(new URL('./native-analysis.mjs', import.meta.url));
  assert.equal(hash(execFileSync(process.execPath, [cli, '--original'])),
    '44e04754376364663d0e60738b62c6b67768edec0e6c032731f1bd105b8d56b9');
  const original = replay(['--original'], name => {
    assert.notEqual(name, rerunFile);
    return read(name);
  });
  assert.deepEqual(replay([], name => {
    if (name === rerunFile) throw Object.assign(new Error('missing archive'), {code: 'ENOENT'});
    return read(name);
  }), original);
  assert.throws(() => replay([], withBytes('{')), SyntaxError);
  assert.throws(() => adjusted(null));
  assert.throws(() => replay(['--original'], name => name === './native-receipts.json'
    ? Buffer.concat([receipts, Buffer.from('\n')]) : read(name)), /Original native receipts changed/);
});

test('the checked-in receipts rebuild the corrected report offline', () => {
  assert.deepEqual(replay(), JSON.parse(read('./native-results.json')));
});

test('one new grade repairs its pairs without reusing the first selection or dropping its cost', () => {
  const archive = fixture(), {original, current} = adjusted(archive);
  assert.deepEqual(original, replay(['--original']));
  assert.deepEqual([current.logicalSlots, current.scheduled, current.started, current.actualExecutions], [42, 42, 42, 43]);
  assert.equal(current.statuses.graded, original.statuses.graded + 1);
  const before = original.arms.claude.skillforge, after = current.arms.claude.skillforge;
  assert.equal(after.graded, before.graded + 1);
  assert.equal(after.correct, before.correct + 1);
  assert.equal(after.delivered, before.delivered + 1);
  assert.equal(after.deliveryUnknown, before.deliveryUnknown - 1);
  assert.equal(after.selectedIncludingVerifiedInterrupted, before.selectedIncludingVerifiedInterrupted - 1);
  assert.equal(after.rates.selectedOnGraded, before.selectedOnGraded / after.graded);
  assert.equal(after.rates.correctOnGraded, (before.correct + 1) / (before.graded + 1));
  assert.deepEqual(after.byBrief['signal-debounce'], {
    correct: before.byBrief['signal-debounce'].correct + 1, graded: before.byBrief['signal-debounce'].graded + 1,
  });
  for (const contrast of ['skillforgeMinusAnthropic', 'skillforgeMinusNone']) {
    const was = original.validOnly.claude[contrast], now = current.validOnly.claude[contrast];
    assert.equal(now.observedGroups, was.observedGroups + 1);
    assert.equal(now.passesByLeg[0], was.passesByLeg[0] + 1);
    assert.deepEqual(current.startedMissingAsFailure.claude[contrast].pairedBriefs, now.pairedBriefs);
    assert.equal(current.startedMissingAsFailure.claude[contrast].imputedGroups, 0);
  }
  assert.deepEqual(current.validOnly.copilot, original.validOnly.copilot);
  assert.deepEqual(current.validOnly.nativeLiftDifference, original.validOnly.nativeLiftDifference);
  for (const [was, now] of [
    [original.costs.claude.all, current.costs.claude.all],
    [original.costs.claude.finals.skillforge, current.costs.claude.finals.skillforge],
  ]) {
    assert.equal(now.slots, was.slots);
    assert.equal(now.executions, was.slots + 1);
    assert.equal(now.estimatedUsd, was.estimatedUsd + archive.receipt.estimatedUsd);
    assert.equal(now.elapsedMs, was.elapsedMs + archive.receipt.elapsedMs);
    assert.equal(now.billedTotal, null);
  }
  assert.equal(current.costs.copilot.all.billedTotal, original.costs.copilot.all.billedTotal);
});

test('verified non-delivery is one graded failure, independent of selection', () => {
  const {original, current} = adjusted(fixture({delivered: false, correct: false, artifactSha256: null, selection: 'selected'}));
  const was = original.arms.claude.skillforge, now = current.arms.claude.skillforge;
  assert.equal(now.graded - now.correct, was.graded - was.correct + 1);
  assert.equal(now.rates.deliveredOnKnown, was.delivered / was.scheduled);
  assert.equal(now.rates.selectedOnGraded, (was.selectedOnGraded + 1) / (was.graded + 1));
  assert.equal(now.selectedIncludingVerifiedInterrupted, was.selectedIncludingVerifiedInterrupted);
});

test('a verified but infrastructure-invalid replacement stays unknown, not a wrong or delivered grade', () => {
  const {original, current} = adjusted(fixture({status: 'infra-invalid', reason: 'incomplete-collection',
    delivered: null, correct: null, selection: 'unknown', artifactSha256: null}));
  const was = original.arms.claude.skillforge, now = current.arms.claude.skillforge;
  assert.deepEqual([now.graded, now.correct, now.deliveryUnknown], [was.graded, was.correct, was.deliveryUnknown]);
  assert.equal(now.selectedIncludingVerifiedInterrupted, was.selectedOnGraded);
  assert.deepEqual(current.validOnly, original.validOnly);
  assert.deepEqual(current.startedMissingAsFailure, original.startedMissingAsFailure);
  assert.equal(current.actualExecutions, current.logicalSlots + 1);
});

test('a foreign, stale, extra or internally inconsistent attempt fails closed', () => {
  const archive = fixture(), other = hash('wrong anchor');
  for (const patch of [
    {study: 'other'}, {slot: base.slots[0].slot}, {attempt: 3}, {turnLimit: 8}, {receipts: [archive.receipt]},
    ...Object.keys(archive).filter(k => k.endsWith('Sha256')).map(k => ({[k]: other})),
  ]) assert.throws(() => adjusted({...archive, ...patch}), /authorized amendment/);
  for (const patch of [
    {slot: base.slots[0].slot}, {started: false}, {candidateDigest: other}, {lockDigest: other},
    {nativeEvidenceDigest: first.nativeEvidenceDigest}, {nativeEvidenceDigest: base.slots[0].nativeEvidenceDigest},
    {nativeEvidenceDigest: null}, {nativeReportedTurns: 0}, {nativeReportedTurns: 1.5}, {nativeReportedTurns: undefined},
    {nativeReportedTurns: Number.MAX_SAFE_INTEGER + 1},
    {registeredMaximumTurns: 8}, {cost: -1}, {elapsedMs: null}, {artifactSha256: null}, {delivered: false},
    {status: 'infra-invalid', reason: 'incomplete-collection'},
    {status: 'infra-invalid', reason: first.reason, delivered: null, correct: null, selection: 'unknown', artifactSha256: null},
  ]) assert.throws(() => adjusted(fixture(patch)), `accepted invalid ${Object.keys(patch).join(', ')}`);
});
