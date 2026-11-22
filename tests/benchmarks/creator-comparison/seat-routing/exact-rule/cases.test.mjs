import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { assertFresh, designPin, movesOf, schedule } from './cases.mjs';

const arms = ['anthropic-frozen', 'exact-rule', 'intent-first'];

test('eight counterbalanced scored offers covering all six arm orders; dev offered to every arm', () => {
  const rows = schedule(), pos = rows.filter(r => r.kind === 'positive');
  assert.equal(pos.length, 8);
  assert.equal(new Set(pos.map(r => r.order.join(','))).size, 6);
  for (const r of pos) assert.deepEqual([...r.order].sort(), arms);
  assert.deepEqual(rows.filter(r => r.kind === 'dev-positive').map(r => r.order), [[]]);
});

test('treating any one negative step as positive changes that case\'s key', () => {
  const base = designPin();
  let flips = 0;
  for (const [i, row] of schedule().entries()) {
    const negatives = movesOf(row.id).flatMap((m, j) => m.steps < 0 ? [j] : []);
    assert.ok(negatives.length > 0, row.id);
    for (const j of negatives) {
      const { seats, steps } = movesOf(row.id)[j], n = seats.length;
      if (((steps % n) + n) % n === ((-steps % n) + n) % n) continue; // direction-neutral, e.g. half turns
      const flipped = designPin(moves => moves.map((m, k) => k === j ? { ...m, steps: -m.steps } : m));
      assert.notEqual(flipped.cases[i].keySha256, base.cases[i].keySha256, `${row.id} move ${j + 1}`);
      flips++;
    }
  }
  assert.ok(flips >= schedule().length);
});

test('the registered commitments reuse no prompt, input or key from earlier seat panels', { skip: !existsSync(new URL('./protocol.json', import.meta.url)) }, () => {
  const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url))).inputCommitments;
  const prior = { cases: [...load('../protocol.json').cases, ...load('../confirmation/protocol.json').cases] };
  assert.equal(assertFresh(load('./protocol.json'), prior), true);
});
