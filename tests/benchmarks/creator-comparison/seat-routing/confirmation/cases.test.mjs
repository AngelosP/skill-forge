import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFresh, designPin, grade, prepare, schedule, verify } from './cases.mjs';
import { publicPin, verifyPin } from './pack.mjs';

test('six counterbalanced offers; paired near misses in opposite orders; dev never offered', () => {
  const rows = schedule(), orders = kind => rows.filter(r => r.kind === kind).map(r => r.order);
  const pos = orders('positive'), arms = ['anthropic-frozen', 'routing-only', 'state-checked'];
  assert.deepEqual(rows.map(r => r.id).sort(), ['dev1', 'n1', 'n2', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
  assert.equal(pos.length, 6);
  assert.equal(new Set(pos.map(p => p.join(','))).size, 6);
  for (const p of pos) assert.deepEqual([...p].sort(), arms);
  assert.deepEqual(orders('negative'), [['routing-only', 'state-checked'], ['state-checked', 'routing-only']]);
  assert.deepEqual(orders('dev-positive'), [[]]);
});

test('canonical dev hand trace distinguishes two complete, in-range seatings', () => {
  const row = designPin().cases.find(r => r.id === 'dev1');
  // Trace original occupants forward, independently of the destination-to-source oracle.
  // At the second bell G4 is on 3 and G5 is on 2. The last exchange moves both.
  const encode = seats => JSON.stringify(seats.map((seat, i) => ({ guest: `G${i + 1}`, seat }))) + '\n';
  const hand = [5, 4, 1, 2, 3, 6], stale = [5, 4, 1, 3, 2, 6];
  const key = encode(hand);
  for (const answer of [hand, stale]) assert.deepEqual([...answer].sort(), [1, 2, 3, 4, 5, 6]);
  assert.equal(grade(row, key, key), true);
  assert.equal(grade(row, key, encode(stale)), false);
});

test('each scored composition distinguishes unchanged, reversed and one-handoff-short permutations', () => {
  const base = designPin();
  // Remove even incidental chair numbering: assign labels in first-appearance order.
  const canonical = designPin((moves, n) => {
    const aliases = new Map();
    return moves.map(({ seats, steps }) => {
      assert.ok(Number.isSafeInteger(steps) && seats.length >= 2 && new Set(seats).size === seats.length);
      assert.ok(seats.every(s => Number.isInteger(s) && s >= 1 && s <= n));
      for (const s of seats) if (!aliases.has(s)) aliases.set(s, aliases.size + 1);
      return { seats: seats.map(s => aliases.get(s)), steps };
    });
  });
  assert.equal(assertFresh(canonical), true);
  for (const change of [() => [], m => [...m].reverse(), m => m.slice(0, -1)]) {
    const wrong = designPin(change);
    base.cases.forEach((row, i) => {
      if (row.kind !== 'negative') assert.notEqual(row.keySha256, wrong.cases[i].keySha256, row.id);
      else assert.equal(grade(row, 'null\n', '[]'), null);
    });
  }
});

test('a prior public pin suffices to detect recycled material even under a different case ID', () => {
  const pin = designPin(), row = pin.cases.find(r => r.id === 'p4');
  const prior = { id: 'other', kind: 'positive', promptSha256: '0'.repeat(64),
    inputSha256: '1'.repeat(64), keySha256: '2'.repeat(64) };
  assert.equal(assertFresh(pin, { cases: [prior] }), true);
  for (const field of ['promptSha256', 'inputSha256', 'keySha256']) {
    assert.throws(() => assertFresh(pin, { cases: [{ ...prior, [field]: row[field] }] }), /reused/);
  }
  for (const r of pin.cases) assert.deepEqual(Object.keys(r).sort(),
    ['id', 'inputSha256', 'keySha256', 'kind', 'order', 'output', 'promptSha256']);
});

test('the seal binds every byte stream and the offered order, not just the parsed key', () => {
  const rows = [{ id: 'fixture', kind: 'positive', order: ['a', 'b'] }], text = ['Example.', '{}', '[]'];
  const pin = publicPin('fixture', rows, () => text);
  const read = changed => () => text.map((s, i) => Buffer.from(i === changed ? s + '\n' : s));
  assert.equal(verifyPin('fixture', rows, read(), pin), true);
  for (const i of text.keys()) assert.throws(() => verifyPin('fixture', rows, read(i), pin), /manifest mismatch/);
  assert.throws(() => verifyPin('fixture', [{ ...rows[0], order: ['b', 'a'] }], read(), pin), /manifest mismatch/);
});

test('neither seal operation can use the checkout as its private root', () => {
  const root = dirname(fileURLToPath(import.meta.url));
  assert.throws(() => prepare(root), /checkout/);
  assert.throws(() => verify(root, designPin()), /checkout/);
});
