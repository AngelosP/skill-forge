import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { oracle, grade, prepare, schedule } from './cases.mjs';

const guests = ['Zed', 'm', 'Mae', 'V', 'Aya', 'B'];
const rows = seats => seats.map((seat, i) => ({ guest: guests[i], seat }));
const expected = rows([2, 1, 3, 6, 4, 5]);
const pin = (kind, key) => ({ kind, keySha256: createHash('sha256').update(key).digest('hex') });

test('backward multi-lap move then an overlapping handoff; chair 3 stays put', () => {
  assert.deepEqual(oracle({ guests, moves: [
    { seats: [5, 2, 4], steps: -4 }, { seats: [6, 5, 1, 2], steps: 1 },
  ] }), expected);
});

test('inverse moves cancel across an independent swap; signed full laps do nothing', () => {
  assert.deepEqual(oracle({ guests, moves: [
    { seats: [2, 6, 1], steps: 4 }, { seats: [3, 5], steps: -1 },
    { seats: [2, 6, 1], steps: -4 }, { seats: [5, 1, 6], steps: -9 },
  ] }), rows([1, 2, 5, 4, 3, 6]));
});

test('positive grading enforces the exact JSON types, source order, seats and membership', () => {
  const key = Buffer.from(JSON.stringify(expected)), row = pin('positive', key);
  const reorderedKeys = expected.map(({ guest, seat }) => ({ seat, guest }));
  const first = obj => JSON.stringify([obj, ...expected.slice(1)]);
  const { guest, seat } = expected[0];
  assert.equal(grade(row, key, JSON.stringify(expected)), true);
  assert.equal(grade(row, key, Buffer.from('\uFEFF' + JSON.stringify(reorderedKeys, null, 2))), true);
  for (const bad of [null, expected, 'not JSON', Buffer.from('[{'), '{}', JSON.stringify([...expected].reverse()),
    Buffer.from(JSON.stringify(rows([2, 1, 3, 5, 6, 4]))), JSON.stringify(expected.slice(1)),
    first({ guest }), first({ seat }), first({ guest: guest.toLowerCase(), seat }),
    first({ guest: 'absent', seat }), first({ guest: guests[1], seat }),
    JSON.stringify(expected.map(r => ({ ...r, seat: String(r.seat) }))),
    JSON.stringify(expected.map(r => ({ ...r, extra: true })))]) assert.equal(grade(row, key, bad), false);
  assert.throws(() => grade(row, '[]', null), /sealed key mismatch/);
});

test('near misses have no correctness score, even when a file was produced', () => {
  const key = 'null\n', row = pin('negative', key);
  for (const output of [null, '[1,3]', 'broken']) assert.equal(grade(row, key, output), null);
});

test('all six positive permutations, balanced selection controls, no dev in final trials', () => {
  const orders = kind => schedule().filter(row => row.kind === kind).map(row => row.order);
  const pos = orders('positive'), offers = ['anthropic-frozen', 'skillforge-new', 'skillforge-old'];
  assert.equal(pos.length, 6);
  assert.equal(new Set(pos.map(order => order.join(','))).size, 6);
  for (const order of pos) assert.deepEqual([...order].sort(), offers);
  assert.deepEqual(orders('negative'), [['skillforge-old', 'skillforge-new'], ['skillforge-new', 'skillforge-old']]);
  assert.deepEqual(orders('dev-positive'), [[]]);
});

test('prepare refuses the checkout before writing any private material', () => {
  assert.throws(() => prepare(dirname(fileURLToPath(import.meta.url))), /checkout/);
});
