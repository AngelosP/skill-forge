import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, plan, report } from './study.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const receiptArgs = (...names) => ['report', '--receipts-root', here, ...names];
const ids = ['recipe-scale', 'calendar-conflicts', 'bibliography-index'];
const briefs = ids.map(id => ({ id, description: 'Public test description' }));
const sha = text => createHash('sha256').update(text).digest('hex');
const canonical = value => JSON.stringify(value, null, 2) + '\n';
const commitment = {
  version: 1, briefsSha256: sha(JSON.stringify(briefs, null, 2) + '\n'), graderSha256: sha('checker'),
  cases: ids.flatMap(id => ['dev', 'a', 'b'].map(suffix => ({ id: `${id}-${suffix}`,
    promptSha256: sha('p' + id + suffix), fixtureSha256: sha('f' + id + suffix), answerSha256: sha('a' + id + suffix) }))),
};
const inputs = { 'study.mjs': 'analyzer', 'README.md': 'protocol', 'native.md': 'operator rules', 'pack.mjs': 'checker',
  'briefs.json': JSON.stringify(briefs), 'commitment.json': canonical(commitment) };
const read = (overrides = {}) => name => {
  assert.ok(Object.hasOwn(inputs, name), 'only public design inputs may be opened');
  return ({ ...inputs, ...overrides })[name];
};
const study = plan(null, read());
const file = rows => ({ schema: 1, planDigest: study.planDigest, rows });
const zero = '0'.repeat(64);

test('only the custodian serialization binds a local public manifest', () => {
  const { version, briefsSha256, graderSha256, cases } = commitment;
  for (const bytes of [
    JSON.stringify(commitment), canonical({ cases, version, briefsSha256, graderSha256 }),
    canonical({ ...commitment, cases: cases.map(({ id, ...hashes }) => ({ ...hashes, id })) }),
    canonical({ ...commitment, cases: [...cases].reverse() }),
    canonical(commitment).replace('"version": 1,', '"version": 0,\n  "version": 1,'),
    '\uFEFF' + canonical(commitment), canonical(commitment).replaceAll('\n', '\r\n'),
  ]) assert.throws(() => plan(null, read({ 'commitment.json': bytes })));
});

function fixture(editDrafts = () => {}) {
  const drafts = study.rows.filter(s => s.phase === 'draft').map((s, i) => ({
    slotId: s.slotId, status: 'frozen', candidateDigest: String(i + 1).repeat(64), elapsedMs: null, cost: null,
  }));
  editDrafts(drafts);
  const { lockDigest } = report(study, [file(drafts)]);
  function final(id, host, offering, overrides = {}) {
    const slot = study.rows.find(s => s.caseId === id && s.host === host && s.offering === offering);
    const candidateDigest = drafts.find(row => row.slotId === slot.draftSlot)?.candidateDigest ?? null;
    return { slotId: slot.slotId, candidateDigest, lockDigest, status: 'graded', delivered: true, correct: true,
      selection: offering === 'none' ? null : 'unknown', elapsedMs: null, cost: null, ...overrides };
  }
  // Evidence order is immaterial, but every final must reference the pre-final lock.
  const analyze = (...finals) => report(study, [file(finals), file(drafts)]);
  return { drafts, final, analyze, lockDigest };
}

test('real dry-run enumerates 6 first drafts then 36 balanced final sessions; no-evidence report has no result', () => {
  const p = main(['plan']);
  const drafts = p.rows.slice(0, 6), finals = p.rows.slice(6);
  assert.equal(p.rows.length, 42);
  assert.equal(new Set(p.rows.map(row => row.slotId)).size, 42);
  for (const id of ids) {
    assert.deepEqual(drafts.filter(s => s.briefId === id && s.phase === 'draft').map(s => s.offering).sort(),
      ['anthropic', 'skillforge']);
  }
  const caseIds = ids.flatMap(id => [`${id}-a`, `${id}-b`]);
  assert.deepEqual([...new Set(finals.map(s => s.caseId))], caseIds);
  for (const [i, id] of caseIds.entries()) {
    assert.equal(finals.find(s => s.caseId === id).host, i % 2 ? 'claude' : 'copilot');
  }
  for (const host of ['copilot', 'claude']) {
    const orders = caseIds.map(id => finals.filter(s => s.caseId === id && s.host === host).map(s => s.offering));
    for (const order of orders) assert.deepEqual([...order].sort(), ['anthropic', 'none', 'skillforge']);
    assert.equal(new Set(orders.map(order => order.join(','))).size, 6);
  }
  const r = main(['report']);
  assert.equal(r.planDigest, p.planDigest);
  assert.deepEqual(r.counts, { scheduled: 42, receipts: 0, 'NOT RUN': 42, started: 0 });
  assert.equal(r.status, 'NOT RUN');
  assert.equal(r.outcome, 'NO RESULT');
  assert.equal(r.validOnly, null);
  assert.equal(r.startedMissingAsFail, null);
  assert.equal(r.arms.length, 8);
  assert.deepEqual(r.slots, p.rows.map(({ sequence, slotId }) =>
    ({ sequence, slotId, status: 'NOT RUN', reason: 'no-receipt' })));
  for (const arm of r.arms) {
    assert.equal(arm['NOT RUN'], arm.scheduled);
    assert.equal(arm.cost.sumKnown, null);
    assert.equal(arm.cost.total, null);
    if (arm.phase === 'final') assert.equal(arm.correctness.pct, null);
  }
});

test('operator card expands to all 42 positions; each pre-dispatch fallback preserves the surviving native order', async t => {
  const tool = new URL('../../../tools/copilot-skill-creator/', import.meta.url);
  // The slot check is dependency-free. Also use the real, purely local ordering function when available.
  const nativeOrder = fs.existsSync(new URL('node_modules/zod/package.json', tool))
    ? (await import(new URL('src/evals/plan.ts', tool))).armOrder : null;
  if (!nativeOrder) t.diagnostic('Native planner dependencies absent; checking the pinned SHA-256 parity rule only.');
  const cards = fs.readFileSync(path.join(here, 'native.md'), 'utf8').matchAll(
    /^\| `([\w-]+)` \| (Copilot|Claude) \| `([SAN ()]+)` then `([SAN ()]+)` \| (\d+) \| `([SAN ]+)` \|/gm);
  const names = { S: 'skillforge', A: 'anthropic', N: 'none' };
  const offerings = letters => [...letters.matchAll(/[SAN]/g)].map(([letter]) => names[letter]);
  const expected = ids.flatMap((id, i) => offerings(i % 2 ? 'A S' : 'S A').map(o => `draft:${id}:${o}`));
  for (const [, id, firstHost, left, right, seed, claude] of cards) {
    const slot = (host, o) => `final:${id}:${host}:${o}`;
    const copilotOrder = offerings(left + right);
    const c = copilotOrder.map(o => slot('copilot', o)), a = offerings(claude).map(o => slot('claude', o));
    expected.push(...(firstHost === 'Copilot' ? [...c, ...a] : [...a, ...c]));

    const preview = study.design.copilotPreviews.find(p => p.caseId === id);
    assert.deepEqual(preview.both.map(b => b.slotIds), [left, right].map(block => offerings(block).map(o => slot('copilot', o))));
    assert.equal(preview.both.find(b => b.slotIds.length === 2).seed, Number(seed));
    for (const [branch, allowed] of [[preview.both, copilotOrder], [preview.skillforgeOnly, ['skillforge', 'none']],
      [preview.anthropicOnly, ['anthropic', 'none']], [preview.neither, []]]) {
      const positions = [];
      for (const block of branch) {
        const arms = [block.offering];
        if (block.slotIds.length === 2) {
          // Pinned native armOrder([with_skill, without_skill], seed, id, trial=1).
          const offset = createHash('sha256').update(`${block.seed}\x00${id}`).digest().readUInt32BE();
          arms.push('none');
          if (offset % 2) arms.reverse();
        }
        const actual = arms.map(o => slot('copilot', o));
        if (nativeOrder) {
          const nativeArms = arms.length === 2 ? ['with_skill', 'without_skill'] : ['with_skill'];
          assert.deepEqual(nativeOrder(nativeArms, block.seed, id, 1)
            .map(arm => slot('copilot', arm === 'with_skill' ? block.offering : 'none')), actual);
        }
        assert.deepEqual(actual, block.slotIds);
        positions.push(...actual);
      }
      assert.deepEqual(positions, copilotOrder.filter(o => allowed.includes(o)).map(o => slot('copilot', o)));
      if (allowed.length === 2) assert.equal(branch.length, 1, 'one native pair, not a solo plus a new control');
    }
  }
  assert.deepEqual(study.rows.map(({ sequence, slotId }) => [sequence, slotId]), expected.map((id, i) => [i + 1, id]));
});

test('binding changes with analysis, checker, public briefs, protocol or pack commitment; preliminary plans reject evidence', () => {
  assert.equal(study.binding, 'BOUND');
  for (const name of Object.keys(inputs)) {
    if (name === 'briefs.json' || name === 'pack.mjs') {
      const value = name === 'pack.mjs' ? 'another checker' : JSON.stringify(briefs.map(row => ({ ...row, description: 'Revised' })));
      assert.throws(() => plan(null, read({ [name]: value })), /pins/);
      assert.notEqual(plan(zero, read({ [name]: value, 'commitment.json': null })).planDigest,
        plan(zero, read({ 'commitment.json': null })).planDigest);
    } else {
      const value = name === 'commitment.json' ? canonical({ ...commitment, cases: commitment.cases.map((row, i) =>
        i ? row : { ...row, promptSha256: zero }) })
        : `${inputs[name]} revised`;
      assert.notEqual(plan(null, read({ [name]: value })).planDigest, study.planDigest);
    }
    const preliminary = plan(null, read({ [name]: null }));
    assert.equal(preliminary.binding, 'PRELIMINARY');
    assert.throws(() => report(preliminary, [file([])]), /Preliminary/);
  }
  assert.throws(() => plan(null, read({ 'briefs.json': JSON.stringify([briefs[0], briefs[1], briefs[1]]) })), /IDs/);
  assert.throws(() => plan(null, read({ 'briefs.json': JSON.stringify(briefs.map(b => ({ ...b, private: true }))) })), /fields/);
  assert.equal(plan(study.inputs.commitmentDigest, read({ 'commitment.json': null })).planDigest, study.planDigest);
  assert.throws(() => plan(zero, read()), /mismatch/);
  const reused = { ...commitment, cases: commitment.cases.map(row => ({ ...row, answerSha256: zero })) };
  assert.throws(() => plan(null, read({ 'commitment.json': canonical(reused) })), /shared answer/);
  assert.ok(!JSON.stringify(study).includes(briefs[0].description));
});

test('all envelopes bind to one plan and unique scheduled slots; errors do not echo private input', () => {
  const { drafts } = fixture();
  const secret = 'private-example-not-for-publication';
  const safeRejection = fn => assert.throws(fn, error => !error.message.includes(secret));
  assert.throws(() => report(study, [{ ...file(drafts), planDigest: zero }]), /plan digest/);
  assert.throws(() => report(study, [file(drafts), file([drafts[5]])]), /Duplicate/);
  safeRejection(() => report(study, [file([{ ...drafts[0], slotId: secret }])]));
  safeRejection(() => report(study, [{ ...file(drafts), [secret]: true }]));
  safeRejection(() => report(study, [file([{ ...drafts[0], log: secret }])]));
  safeRejection(() => report(study, [file([{ ...drafts[0], status: secret }])]));
  safeRejection(() => report(study, [file([{ ...drafts[0], reason: secret }])]));
  safeRejection(() => main(receiptArgs(`${secret}.json`), read(), () => { throw new Error(secret); }));
  safeRejection(() => main(receiptArgs(`${secret}.json`), read(), () => secret));
  assert.throws(() => report(study, [file([{ ...drafts[0], candidateDigest: null }])]), /frozen/);
  assert.throws(() => report(study, [file([{ ...drafts[0], elapsedMs: 300001 }])]), /time limit/);
  const skip = { ...drafts[1], status: 'not-started', reason: 'no-authorization', candidateDigest: null };
  const partial = main(receiptArgs('one.json'), read(), (root, name) => {
    assert.equal(root, here);
    assert.equal(name, 'one.json');
    return JSON.stringify(file([skip, drafts[0]]));
  });
  assert.equal(partial.status, 'PARTIAL RECEIPTS');
  assert.equal(partial.lockDigest, null);
  assert.equal(partial.outcome, 'NO RESULT');
  assert.deepEqual(partial.slots.slice(0, 3).map(s => [s.slotId, s.status, s.reason]), [
    [drafts[0].slotId, 'frozen', null], [skip.slotId, 'not-started', 'no-authorization'],
    [drafts[2].slotId, 'NOT RUN', 'no-receipt'],
  ]);
  const noManifest = read({ 'commitment.json': null });
  for (const [reader, binding] of [[noManifest, 'PRELIMINARY'], [read(), 'BOUND']]) {
    const empty = main(['report'], reader);
    assert.deepEqual([empty.binding, empty.status, empty.counts['NOT RUN']], [binding, 'NOT RUN', 42]);
  }
  assert.throws(() => main(receiptArgs('one.json'), noManifest), /Preliminary/);
});

test('receipt intake requires explicit local root and individual safe basenames; bytes and file count are bounded', () => {
  const { drafts } = fixture();
  const receipt = JSON.stringify(file([drafts[0]]));
  let opened = 0;
  for (const args of [
    ['report', 'one.json'], ['report', path.join(here, 'one.json')], receiptArgs(),
    ['report', '--receipts-root', '.', 'one.json'], ['report', '--receipts-root', '\\\\server\\share', 'one.json'],
    ...['../escape.json', 'nested\\one.json', 'one.json:stream', 'CON.json', '*.json'].map(n => receiptArgs(n)),
    receiptArgs('ONE.json', 'one.json'), receiptArgs(...Array.from({ length: 43 }, (_, i) => `${i}.json`)),
  ]) assert.throws(() => main(args, read(), () => { opened++; return receipt; }));
  assert.equal(opened, 0);
  assert.throws(() => main(receiptArgs('large.json'), read(), () => receipt.padEnd(65537)), /byte limit/);
  assert.throws(() => plan(null, read({ 'commitment.json': inputs['commitment.json'].padEnd(65537) })), /byte limit/);
  const budgets = [];
  assert.throws(() => main(receiptArgs(...drafts.map((_, i) => `${i}.json`)), read(), (_root, name, max) => {
    budgets.push(max);
    return JSON.stringify(file([drafts[parseInt(name, 10)]])).padEnd(65536);
  }), /byte limit/);
  assert.ok(budgets.at(-1) < budgets[0], 'check the remaining total before opening the next file');
  // The actual reader opens an ordinary local JSON file, but raw public briefs are not a receipt envelope.
  assert.throws(() => main(receiptArgs('briefs.json'), read()), /fields/);
});

test('receipt and optional manifest readers reject links, non-files and oversized inputs before opening', t => {
  // Inject only metadata; no filesystem links, private packs or disposable directories are needed.
  const lstat = fs.lstatSync, open = fs.openSync, opened = [];
  const base = lstat(path.join(here, 'briefs.json'), { bigint: true });
  let target, info;
  t.mock.method(fs, 'lstatSync', (p, ...args) => p === target ? info : lstat(p, ...args));
  t.mock.method(fs, 'openSync', (p, ...args) => { opened.push(p); return open(p, ...args); });
  for (const name of ['synthetic.json', 'commitment.json']) {
    target = path.join(here, name);
    const run = name === 'commitment.json' ? () => main(['plan']) : () => main(receiptArgs(name), read());
    for (info of [{ isFile: () => false }, { ...base, isFile: () => true, nlink: 2n },
      { ...base, isFile: () => true, nlink: 1n, size: 65537n }]) {
      assert.throws(run, /non-linked|byte limit/);
      assert.ok(!opened.includes(target));
    }
  }
  target = path.join(here, 'alias');
  info = { isDirectory: () => false }; // lstat on a junction or symlink, not stat on its target
  assert.throws(() => main(['report', '--receipts-root', target, 'one.json'], read()), /ancestor/);
});

test('controls also need the six-draft lock; candidate identity follows the brief and creator across hosts', () => {
  const { drafts, final, analyze, lockDigest } = fixture();
  const a = final('recipe-scale-a', 'claude', 'skillforge');
  const control = final('recipe-scale-a', 'claude', 'none');
  assert.throws(() => report(study, [file([...drafts.slice(1), control])]), /complete six-draft lock/);
  assert.throws(() => analyze({ ...control, lockDigest: zero }), /six-draft lock/);
  assert.throws(() => analyze({ ...a, candidateDigest: drafts[1].candidateDigest }), /differs/);
  assert.throws(() => analyze({ ...control, candidateDigest: a.candidateDigest }), /control/);
  const changed = drafts.map((row, i) => i === 1 ? { ...row, candidateDigest: zero } : row);
  assert.throws(() => report(study, [file([...changed, a])]), /six-draft lock/);
  const updatedBilling = [...drafts].reverse().map(d => ({ ...d, cost: 0 }));
  assert.equal(report(study, [file([control, a]), file(updatedBilling)]).lockDigest, lockDigest);
});

test('failed authors remain visible, block their offered slots, but do not invalidate the other native pair', () => {
  const { final, analyze } = fixture(drafts => Object.assign(drafts[0],
    { status: 'author-failed', reason: 'no-draft', candidateDigest: null, cost: 3 }));
  const unavailable = final('recipe-scale-a', 'copilot', 'skillforge');
  assert.throws(() => analyze(unavailable), /No frozen candidate/);
  const unstarted = { ...unavailable, status: 'not-started', reason: 'no-candidate',
    delivered: null, correct: null, selection: null };
  const r = analyze(unstarted, final('recipe-scale-a', 'claude', 'anthropic'),
    final('recipe-scale-a', 'claude', 'none', { correct: false }));
  const author = r.arms.find(a => a.phase === 'draft' && a.offering === 'skillforge');
  assert.equal(author.failures['author-failed:no-draft'], 1);
  assert.equal(author.cost.sumKnown, 3);
  assert.equal(r.spending.copilot.sumKnown, 3);
  assert.equal(r.validOnly.hosts.claude.anthropicMinusNone.briefs[0].deltaPp, 100);
  assert.equal(r.startedMissingAsFail.nativeLiftDifference.briefs[0].pairs, 0);
});

test('impossible grades, interrupted negatives, invalid prices and incompatible controls are rejected', () => {
  const { final, analyze } = fixture();
  const a = final('recipe-scale-a', 'copilot', 'skillforge');
  for (const invalid of [
    { delivered: false }, { correct: null }, { status: 'missing-output' }, { status: 'timeout' },
    { status: 'timeout', delivered: false, correct: null },
    { status: 'infra-invalid', reason: 'checker', delivered: false, correct: null },
    { status: 'timeout', correct: null, selection: 'absent' }, { status: 'infra-invalid', reason: 'checker' },
    { elapsedMs: 180001 }, { cost: -1 }, { cost: '1' }, { premiumRequests: 1 },
    { status: 'not-started', reason: 'budget', correct: null, delivered: null, selection: null, cost: 0 },
    { status: 'infra-invalid', reason: 'catalog', correct: null, delivered: null, selection: 'selected' },
    { status: 'infra-invalid', reason: 'collection', correct: null }, { selection: 'forced' },
  ]) assert.throws(() => analyze({ ...a, ...invalid }));
  assert.throws(() => analyze(final('recipe-scale-a', 'claude', 'none', { selection: 'absent' })), /not applicable/);
  assert.throws(() => analyze(final('recipe-scale-a', 'claude', 'none', {
    status: 'incompatible', reason: 'tool-surface', correct: null, delivered: null,
  })), /control/);
});

test('arm denominators separate missing files, infra errors, unstarted slots, selection evidence and unknown cost', () => {
  const { final, analyze } = fixture();
  const f = (id, patch) => final(id, 'copilot', 'skillforge', patch);
  const unstarted = { delivered: null, correct: null, selection: null };
  const r = analyze(
    f('recipe-scale-a', { elapsedMs: 1750, cost: 0 }),
    f('recipe-scale-b', { status: 'missing-output', delivered: false, correct: false, selection: 'absent' }),
    f('calendar-conflicts-a', { status: 'infra-invalid', reason: 'checker', correct: null, cost: 1.25 }),
    f('calendar-conflicts-b', { status: 'timeout', elapsedMs: 180001, delivered: null, correct: null, selection: 'selected' }),
    f('bibliography-index-a', { status: 'incompatible', reason: 'skill-format', ...unstarted }),
    f('bibliography-index-b', { status: 'not-started', reason: 'budget', ...unstarted }),
  );
  const arm = r.arms.find(a => a.phase === 'final' && a.host === 'copilot' && a.offering === 'skillforge');
  assert.deepEqual([arm.eligible, arm.excluded, arm.started, arm.documentedUnstarted, arm['NOT RUN']], [2, 4, 4, 2, 0]);
  assert.deepEqual(arm.failures, { 'missing-output': 1, 'infra-invalid:checker': 1, timeout: 1 });
  assert.deepEqual(arm.exclusionReasons, { 'infra-invalid:checker': 1, timeout: 1, 'incompatible:skill-format': 1, 'not-started:budget': 1 });
  assert.deepEqual(arm.correctness, { passed: 1, failed: 1, pct: 50, startedMissingAsFailPct: 25 });
  assert.deepEqual(arm.selection, { selected: 1, absent: 1, unknown: 2, knownPct: 50 });
  assert.deepEqual(arm.delivery, { delivered: 2, missing: 1, unsafe: 0, unknown: 1, knownPct: 200 / 3 });
  assert.deepEqual(arm.cost, { reported: 2, unknownStarted: 2, sumKnown: 1.25, total: null });
  assert.equal(arm.elapsedMs.sumKnown, 181751);
  assert.equal(r.spending.claude.sumKnown, null);
  assert.equal(r.outcome, 'NO RESULT'); // Six dispositions in one arm are not a paired comparison.
});

test('paired native difference uses both controls on the identical cases, not raw rates or unmatched lifts', () => {
  const { final, analyze } = fixture();
  const a = 'recipe-scale-a', b = 'recipe-scale-b';
  const r = analyze(
    final(a, 'copilot', 'skillforge'), final(a, 'copilot', 'none'),
    final(a, 'copilot', 'anthropic', { correct: false }),
    final(a, 'claude', 'anthropic', { correct: false }), final(a, 'claude', 'none', { correct: false }),
    final(b, 'copilot', 'skillforge', { correct: false }),
    final(b, 'copilot', 'anthropic', { status: 'timeout', delivered: null, correct: null }),
    final(b, 'copilot', 'none', { status: 'timeout', delivered: null, correct: null }),
    final(b, 'claude', 'anthropic'), final(b, 'claude', 'none', { correct: false }),
  );
  const direct = r.validOnly.hosts.copilot.skillforgeMinusAnthropic;
  assert.deepEqual(direct.briefs[0].matchedCases, [a]);
  assert.equal(direct.briefs[0].leftOnly, 1);
  assert.equal(direct.briefs[0].deltaPp, 100);
  assert.equal(direct.acrossBriefs.interval95Pp, null);
  assert.equal(r.validOnly.hosts.claude.anthropicMinusNone.briefs[0].deltaPp, 50);
  const valid = r.validOnly.nativeLiftDifference.briefs[0];
  assert.deepEqual(valid.matchedCases, [a]);
  assert.deepEqual([valid.pairs, valid.observedGroups, valid.imputedGroups, valid.deltaPp], [1, 1, 0, 0]);
  const pair = r.startedMissingAsFail.hosts.copilot.skillforgeMinusAnthropic.briefs[0];
  assert.deepEqual([pair.observedPairs, pair.imputedPairs, pair.observedDeltaPp, pair.imputedDeltaPp, pair.deltaPp],
    [1, 1, 100, 0, 50]);
  assert.equal(pair.changeFromValidOnlyPp, -50);
  const native = r.startedMissingAsFail.nativeLiftDifference.briefs[0];
  assert.deepEqual(native.matchedCases, [a, b]);
  assert.deepEqual([native.observedGroups, native.imputedGroups, native.observedDeltaPp, native.imputedDeltaPp, native.deltaPp],
    [1, 1, 0, -100, -50]);
  assert.equal(r.startedMissingAsFail.nativeLiftDifference.acrossBriefs.changeFromValidOnlyPp, -50);
});

test('all 42 accounted for: an unsafe artifact is an eligible failure, paid failures and measured zero survive billing aggregation', () => {
  const { final, analyze } = fixture(drafts => drafts.forEach(row => { row.cost = 0; }));
  const finals = study.rows.filter(row => row.phase === 'final').map(slot => final(slot.caseId, slot.host, slot.offering, { cost: 0 }));
  const invalid = finals.find(row => row.slotId === 'final:recipe-scale-a:claude:anthropic');
  Object.assign(invalid, { status: 'infra-invalid', reason: 'collection', correct: null, delivered: null, cost: 13 });
  const unsafe = finals.find(row => row.slotId === 'final:recipe-scale-a:copilot:skillforge');
  Object.assign(unsafe, { status: 'unsafe-output', correct: false, delivered: false });
  const r = analyze(...finals);
  assert.equal(r.status, 'ALL SLOTS ACCOUNTED FOR');
  const arm = r.arms.find(a => a.phase === 'final' && a.host === 'copilot' && a.offering === 'skillforge');
  assert.equal(arm.eligible, 6);
  assert.equal(arm.failures['unsafe-output'], 1);
  assert.equal(arm.delivery.unsafe, 1);
  assert.equal(arm.delivery.missing, 0);
  assert.equal(r.spending.copilot.total, 0);
  assert.equal(r.spending.claude.total, 13);
  assert.equal(r.spending.claude.spendStatus, 'REPORTED OVER CEILING');
});

test('bounded uncertainty uses equal-weight brief means and does not collapse on identical effects', () => {
  const { final, analyze } = fixture();
  const data = ids.flatMap((id, i) => (i === 0 ? ['a', 'b'] : ['a']).flatMap(suffix => [
    final(`${id}-${suffix}`, 'copilot', 'skillforge', { correct: i !== 2 }),
    final(`${id}-${suffix}`, 'copilot', 'anthropic', { correct: i !== 0 }),
  ]));
  const direct = analyze(...data).validOnly.hosts.copilot.skillforgeMinusAnthropic;
  assert.deepEqual(direct.briefs.map(b => b.deltaPp), [100, 0, -100]);
  assert.equal(direct.acrossBriefs.independentBriefs, 3);
  assert.equal(direct.acrossBriefs.meanPp, 0); // Case-weighted would be +25 pp.
  assert.deepEqual(direct.acrossBriefs.rangePp, [-100, 100]);
  assert.deepEqual(direct.acrossBriefs.interval95Pp, [-100, 100]);
  const full = ids.flatMap(id => ['a', 'b'].flatMap(suffix => [
    final(`${id}-${suffix}`, 'copilot', 'skillforge'), final(`${id}-${suffix}`, 'copilot', 'anthropic', { correct: false }),
  ]));
  const estimate = analyze(...full).validOnly.hosts.copilot.skillforgeMinusAnthropic.acrossBriefs;
  const radius = 200 * Math.sqrt(Math.log(40) / 6);
  assert.ok(Math.abs(estimate.interval95Pp[0] - (100 - radius)) < 1e-10);
  assert.equal(estimate.interval95Pp[1], 100);
  assert.deepEqual(estimate.rangePp, [100, 100]);
});

test('native difference of lifts can reach 200 pp; imputing every missing leg cannot establish an effect', () => {
  const { final, analyze } = fixture();
  const outcomes = ids.flatMap(id => ['a', 'b'].flatMap(suffix => {
    const c = `${id}-${suffix}`;
    return [final(c, 'copilot', 'skillforge'), final(c, 'copilot', 'none', { correct: false }),
      final(c, 'claude', 'anthropic', { correct: false }), final(c, 'claude', 'none')];
  }));
  const valid = analyze(...outcomes).validOnly.nativeLiftDifference.acrossBriefs;
  assert.equal(valid.meanPp, 200);
  assert.equal(valid.interval95Pp[1], 200);
  assert.ok(Math.abs(valid.interval95Pp[0] - (200 - 400 * Math.sqrt(Math.log(40) / 6))) < 1e-10);
  const r = analyze(...outcomes.map(row => row.correct ? row : { ...row, status: 'timeout', delivered: null, correct: null }));
  assert.equal(r.outcome, 'NO RESULT');
  assert.equal(r.validOnly.nativeLiftDifference.acrossBriefs.meanPp, null);
  const scenario = r.startedMissingAsFail.nativeLiftDifference.acrossBriefs;
  assert.deepEqual([scenario.meanPp, scenario.observedGroups, scenario.imputedGroups, scenario.interval95Pp], [200, 0, 6, null]);
  assert.equal(scenario.changeFromValidOnlyPp, null);
  assert.equal(scenario.interpretation, 'SENSITIVITY ONLY; NO INFERENCE');
});
