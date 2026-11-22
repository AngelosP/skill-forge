// Rebuild every published panel from the public records; no host, login or private case files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const count = (xs, f) => xs.filter(f).length;
const sum = xs => xs.reduce((a, b) => a + (b ?? 0), 0);

function panel(prefix, before, after, reference = 'anthropic-frozen') {
  const read = file => readFileSync(new URL(prefix + file, import.meta.url));
  const protocol = JSON.parse(read('protocol.json')), lock = JSON.parse(read('draft-lock.json'));
  const { study, protocolSha256, draftLockSha256, authoring, rows } = JSON.parse(read('receipts.json'));
  assert.equal(study, protocol.study);
  assert.equal(protocolSha256, sha(read('protocol.json')));
  assert.equal(lock.protocolSha256, protocolSha256);
  assert.equal(draftLockSha256, sha(JSON.stringify(lock)));
  const arms = [before, after, reference];
  assert.deepEqual(Object.keys(lock.digests).sort(), [...arms].sort());
  for (const [arm, digest] of Object.entries(protocol.originalDrafts)) assert.equal(lock.digests[arm], digest);
  // A transplant panel offers only part of the new draft, so the offered tree differs from the drafted one.
  assert.equal(authoring.offeredDigest ?? authoring.candidateDigest, lock.digests[after]);
  assert.ok(hex(authoring.candidateDigest));
  assert.ok(authoring.validationPassed && authoring.attempts === 1 && hex(authoring.nativeEvidenceSha256));

  const cases = protocol.inputCommitments.cases;
  const id = r => `${r.case}:${r.arm}`;
  const expected = cases.flatMap(c => (c.kind === 'dev-positive' ? arms : c.order).map(a => `${c.id}:${a}`));
  assert.deepEqual(rows.map(id).sort(), expected.sort());
  assert.equal(new Set(rows.map(r => r.nativeEvidenceSha256)).size, rows.length);
  for (const r of rows) {
    assert.equal(r.kind, cases.find(c => c.id === r.case).kind);
    assert.ok(hex(r.nativeEvidenceSha256) && ['selected', 'absent', 'unknown'].includes(r.selection));
    // A session ended as unattributable may stop before Claude Code reports its estimate.
    assert.ok((Number.isFinite(r.estimatedUsd) && r.estimatedUsd >= 0) || (r.estimatedUsd === null && r.status !== 'graded'));
    if (r.status === 'graded') {
      assert.equal(typeof r.delivered, 'boolean');
      if (r.kind === 'negative') assert.equal(r.correct, null);
      else assert.equal(typeof r.correct, 'boolean');
      assert.ok(!r.correct || r.delivered);
      if (r.delivered) assert.ok(hex(r.artifactSha256));
    } else {
      assert.equal(r.status, 'infra-invalid');
      assert.equal(r.correct, null);
      assert.equal(r.delivered, null);
    }
  }
  const dev = rows.filter(r => r.kind === 'dev-positive');
  return { study, ...summarizePanel(cases, arms, rows),
    usage: { newAuthorCopilotAiCredits: authoring.aiCredits,
      claudeDevelopmentEstimatedUsd: sum(dev.map(r => r.estimatedUsd)),
      claudeHeldoutEstimatedUsd: sum(rows.filter(r => r.kind !== 'dev-positive').map(r => r.estimatedUsd)), actualClaudeUsd: null } };
}

export function summarizePanel(cases, arms, rows) {
  const [before, after, reference] = arms;
  const positive = rows.filter(r => r.kind === 'positive'), negative = rows.filter(r => r.kind === 'negative');
  const dev = rows.filter(r => r.kind === 'dev-positive');
  const scores = Object.fromEntries(arms.map(arm => {
    const offered = positive.filter(r => r.arm === arm), neg = negative.filter(r => r.arm === arm);
    return [arm, { offered: offered.length, graded: count(offered, r => r.status === 'graded'),
      correct: count(offered, r => r.correct === true), delivered: count(offered, r => r.delivered === true),
      selected: count(offered, r => r.selection === 'selected'), unknown: count(offered, r => r.selection === 'unknown'),
      negatives: neg.length, falseActivations: count(neg, r => r.selection === 'selected') }];
  }));
  function pairs(left, right) {
    const result = { left, right, leftOnly: 0, rightOnly: 0, both: 0, neither: 0, incomplete: 0 };
    for (const c of cases.filter(c => c.kind === 'positive')) {
      const pass = arm => positive.find(r => r.case === c.id && r.arm === arm)?.correct ?? null;
      const a = pass(left), b = pass(right);
      if (a === null || b === null) result.incomplete++;
      else if (a && b) result.both++;
      else if (a) result.leftOnly++;
      else if (b) result.rightOnly++;
      else result.neither++;
    }
    return result;
  }
  return { developmentTrials: dev.length, heldoutTrials: positive.length + negative.length, scores,
    comparisons: [pairs(after, before), pairs(after, reference), pairs(before, reference)] };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify([
    panel('./', 'skillforge-old', 'skillforge-new'),
    panel('./confirmation/', 'routing-only', 'state-checked'),
    panel('./exact-rule/', 'intent-first', 'exact-rule'),
    panel('./cues/', 'skillforge-description', 'cue-description', 'anthropic-description'),
  ], null, 2));
}
