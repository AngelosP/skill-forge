import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedSeats, gradeSeatOutput } from './grader.mjs';

// Synthetic public development examples, not study cases or answer keys.
const guests = ['Ava', 'Bo', 'Cy', 'Dee', 'Eli'];
const roster = (seats) => guests.map((guest, index) => ({ guest, seat: seats[index] }));
const filesFor = (rows, path = 'seats.json') => new Map([
  [path, Buffer.from(JSON.stringify(rows))],
]);
const input = {
  guests,
  moves: [
    { seats: [1, 3, 5], steps: 1 },
    { seats: [3, 2, 4], steps: -1 },
  ],
};
const expected = roster([4, 3, 5, 2, 1]);

test('handwritten signed rotations preserve unchanged guests and circle order', () => {
  for (const [steps, seats] of [
    [4, [3, 2, 5, 4, 1]],
    [-4, [5, 2, 1, 4, 3]],
    [0, [1, 2, 3, 4, 5]],
    [-6, [1, 2, 3, 4, 5]],
    [Number.MAX_SAFE_INTEGER, [3, 2, 5, 4, 1]],
    [-Number.MAX_SAFE_INTEGER, [5, 2, 1, 4, 3]],
  ]) {
    assert.deepEqual(expectedSeats({
      guests, moves: [{ seats: [1, 3, 5], steps }],
    }), roster(seats));
  }
  assert.deepEqual(expectedSeats({
    guests, moves: [{ seats: [5, 3, 1], steps: 1 }],
  }), roster([5, 2, 1, 4, 3]));
});

test('overlapping circles act on current occupants simultaneously', () => {
  const before = structuredClone(input);
  assert.deepEqual(expectedSeats(input), expected);
  assert.deepEqual(input, before);
});

test('empty moves, one-seat circles and zero moves leave guests unchanged', () => {
  assert.deepEqual(expectedSeats({ guests, moves: [] }), roster([1, 2, 3, 4, 5]));
  assert.deepEqual(expectedSeats({
    guests,
    moves: [{ seats: [2], steps: -99 }, { seats: [5, 2, 1], steps: 0 }],
  }), roster([1, 2, 3, 4, 5]));
  assert.deepEqual(expectedSeats({ guests: ['Solo'], moves: [] }), [
    { guest: 'Solo', seat: 1 },
  ]);
});

test('exact JSON passes with either key order and unrelated files', () => {
  const files = filesFor(expected.map(({ guest, seat }) => ({ seat, guest })));
  files.set('notes.txt', Buffer.from('development'));
  assert.deepEqual(gradeSeatOutput({ input, files }), {
    correct: true,
    delivered: true,
    checks: { destination: true, shape: true, roster: true, order: true, values: true },
  });
});

test('swapped destinations fail despite a valid full seat permutation', () => {
  const rows = roster([3, 4, 5, 2, 1]);
  assert.deepEqual(gradeSeatOutput({ input, files: filesFor(rows) }), {
    correct: false,
    delivered: true,
    checks: { destination: true, shape: true, roster: true, order: true, values: false },
  });
});

test('wrong, missing, duplicate and extra guests fail roster checks', () => {
  for (const rows of [
    [{ guest: 'Other', seat: 4 }, ...expected.slice(1)],
    expected.slice(1),
    [expected[0], expected[0], ...expected.slice(2)],
    [...expected, { guest: 'Other', seat: 6 }],
  ]) {
    const result = gradeSeatOutput({ input, files: filesFor(rows) });
    assert.equal(result.correct, false);
    assert.equal(result.delivered, true);
    assert.equal(result.checks.roster, false);
  }
});

test('reordered correct rows fail order independently of roster and values', () => {
  const result = gradeSeatOutput({ input, files: filesFor([...expected].reverse()) });
  assert.equal(result.correct, false);
  assert.equal(result.checks.roster, true);
  assert.equal(result.checks.order, false);
  assert.equal(result.checks.values, true);
});

test('extra keys, wrong row shapes and noninteger seats fail shape', () => {
  for (const rows of [
    [{ ...expected[0], note: 'extra' }, ...expected.slice(1)],
    [{ guest: 'Ava' }, ...expected.slice(1)],
    [{ guest: 'Ava', seat: 1.5 }, ...expected.slice(1)],
    [{ guest: 'Ava', seat: '4' }, ...expected.slice(1)],
    [{ guest: 'Ava', seat: Number.MAX_SAFE_INTEGER + 1 }, ...expected.slice(1)],
    [{ guest: 1, seat: 4 }, ...expected.slice(1)],
    [null, ...expected.slice(1)],
    [[], ...expected.slice(1)],
    { rows: expected },
    null,
  ]) {
    const result = gradeSeatOutput({ input, files: filesFor(rows) });
    assert.equal(result.correct, false);
    assert.equal(result.checks.shape, false);
  }
});

test('out-of-bounds or duplicate destinations fail values', () => {
  for (const seat of [0, -1, 6, 3]) {
    const rows = [{ guest: 'Ava', seat }, ...expected.slice(1)];
    const result = gradeSeatOutput({ input, files: filesFor(rows) });
    assert.equal(result.correct, false);
    assert.equal(result.checks.values, false);
  }
});

test('missing, wrong-path and ambiguous targets are not delivered', () => {
  const absent = new Map();
  const ambiguous = filesFor(expected);
  ambiguous.set('nested\\seats.json', Buffer.from(JSON.stringify(expected)));
  const caseAmbiguous = filesFor(expected);
  caseAmbiguous.set('SEATS.json', Buffer.from(JSON.stringify(expected)));
  for (const files of [
    absent, ambiguous, caseAmbiguous,
    filesFor(expected, 'nested/seats.json'),
    filesFor(expected, 'nested\\seats.json'),
    filesFor(expected, './seats.json'),
    filesFor(expected, 'SEATS.json'),
    filesFor(expected, 'answer.json'),
  ]) {
    assert.deepEqual(gradeSeatOutput({ input, files }), {
      correct: false,
      delivered: false,
      checks: { destination: false, shape: false, roster: false, order: false, values: false },
    });
  }
});

test('malformed JSON is delivered but incorrect, without payload disclosure', () => {
  for (const text of ['', '{', '[{"guest":"Ava","seat":4},]', '[] trailing']) {
    assert.deepEqual(gradeSeatOutput({
      input, files: new Map([['seats.json', Buffer.from(text)]]),
    }), {
      correct: false,
      delivered: true,
      checks: { destination: true, shape: false, roster: false, order: false, values: false },
    });
  }
});

test('invalid input throws explicitly rather than becoming a failed grade', () => {
  const badInputs = [
    null, undefined, [], {},
    { guests: [], moves: [] },
    { guests: ['Ava', 'Ava'], moves: [] },
    { guests: [''], moves: [] },
    { guests: ['Zoë'], moves: [] },
    { guests: [1], moves: [] },
    { guests: Array(1), moves: [] },
    { guests, moves: null },
    { guests, moves: [null] },
    { guests, moves: [{}] },
    { guests, moves: [{ seats: [], steps: 1 }] },
    ...[[0], [6], [-1], [1.5], ['1'], [1, 1]].map((seats) => ({
      guests, moves: [{ seats, steps: 1 }],
    })),
    ...[undefined, 0.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1,
      -Number.MAX_SAFE_INTEGER - 1].map((steps) => ({
      guests, moves: [{ seats: [1, 2], steps }],
    })),
  ];
  for (const badInput of badInputs) {
    assert.throws(() => expectedSeats(badInput), {
      name: /^(TypeError|RangeError)$/,
    });
    assert.throws(() => gradeSeatOutput({ input: badInput, files: new Map() }), {
      name: /^(TypeError|RangeError)$/,
    });
  }
});

test('invalid file collections and unexpected runtime errors propagate', () => {
  for (const files of [
    {}, null, [['seats.json', Buffer.from('[]')]],
    new Map([['seats.json', '[]']]),
    new Map([[1, Buffer.from('[]')]]),
  ]) {
    assert.throws(() => gradeSeatOutput({ input, files }), TypeError);
  }
  const failure = new Error('synthetic runtime failure');
  const bytes = Buffer.from('[]');
  bytes.toString = () => { throw failure; };
  assert.throws(() => gradeSeatOutput({
    input, files: new Map([['seats.json', bytes]]),
  }), (error) => error === failure);
});
