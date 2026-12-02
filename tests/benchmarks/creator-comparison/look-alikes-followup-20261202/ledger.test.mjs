import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ledgerFile, openLedger, readLedger, withRunLock } from './ledger.mjs';

function root(t) {
  const dir = `.look-alikes-ledger-${randomUUID()}`;
  fs.mkdirSync(dir);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('reserve is durable before dispatch; settlements release spend and resume never replays', async t => {
  const run = root(t), a = { unit: 'draft:a', reserveUsd: 0.20 }, b = { unit: 'correct:a', reserveUsd: 0.03 };
  const ledger = openLedger(run, 0.20);
  assert.equal(await ledger.run(a, () => {
    assert.equal(readLedger(run)[0].type, 'reserve');
    assert.equal(ledger.spent(), 0.20);
    return { costUsd: 0.17, outcome: 'frozen' };
  }).then(r => r.chargedUsd), 0.17);
  assert.equal(await ledger.run(b, () => ({ costUsd: null, scored: true })).then(r => r.chargedUsd), 0.03);
  assert.equal(ledger.spent(), 0.20);
  assert.equal(await ledger.run({ unit: 'trigger:a', reserveUsd: 0.02 }, () => assert.fail('over cap')), null);
  const resume = openLedger(run, 0.20);
  assert.equal((await resume.run(a, () => assert.fail('settled unit replayed'))).outcome, 'frozen');
  assert.equal(readLedger(run).length, 4);
});

test('unsettled claims stay charged and become interrupted without replay', async t => {
  const run = root(t), a = { unit: 'trigger:x', reserveUsd: 0.02 }, ledger = openLedger(run, 0.03);
  await assert.rejects(ledger.run(a, () => { throw Error('simulated harness crash'); }), /harness crash/);
  const resume = openLedger(run, 0.03);
  assert.equal(resume.spent(), 0.02);
  const r = await resume.run(a, () => assert.fail('interrupted unit replayed'));
  assert.equal(r.outcome, 'interrupted');
  assert.equal(r.started, true);
  assert.equal(r.scored, false);
  assert.equal(readLedger(run)[1].source, 'interrupted');
  assert.equal(await resume.run({ unit: 'trigger:y', reserveUsd: 0.02 }, () => assert.fail('over cap')), null);
});

test('above-reservation charges are kept and prevent further dispatch above the cap', async t => {
  const run = root(t), ledger = openLedger(run, 0.02);
  await ledger.run({ unit: 'trigger:x', reserveUsd: 0.02 }, () => ({ costUsd: 0.04, scored: true }));
  assert.equal(readLedger(run)[1].overrunUsd, 0.02);
  assert.equal(ledger.spent(), 0.04);
  assert.equal(await ledger.run({ unit: 'trigger:y', reserveUsd: 0.02 }, () => assert.fail('over cap')), null);
});

test('torn ledger and concurrent dispatch fail closed', async t => {
  const run = root(t);
  await withRunLock(run, async () => {
    await assert.rejects(withRunLock(run, () => assert.fail('already locked')), /locked/);
  });
  await withRunLock(run, () => {});
  fs.writeFileSync(ledgerFile(run), '{"type":"reserve"');
  assert.throws(() => openLedger(run, 10), /partial line/);
});
