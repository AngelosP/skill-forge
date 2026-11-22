import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertFresh, expectedSeating, fingerprintCase, generateCases, normalizePrompt, structuralSignature,
} from './cases.mjs';

const fixture = () => ({
  guests: ['Ada', 'Bea', 'Cal', 'Dee', 'Eve'],
  moves: [
    { seats: [4, 1, 3], steps: -1 },
    { seats: [2, 4], steps: 0 },
    { seats: [3, 2, 5, 1], steps: 6 },
  ],
});
const caseOf = (input, prompt = 'Prepare the seating sheet.') => ({
  id: 'synthetic', set: 1, kind: 'positive', prompt, input,
  expected: expectedSeating(input), output: 'seats.json',
});
const renamed = input => ({ ...structuredClone(input), guests: input.guests.map((_, index) => `Person ${index}`) });

// A slow test-only reference: track each person's chair through single-chair
// steps, rather than using the generator's simultaneous destination arrays.
function walkOneStepAtATime(input) {
  const places = input.guests.map((_, index) => index + 1);
  for (const move of input.moves) {
    for (let turn = 0; turn < Math.abs(move.steps); turn++) {
      for (let guest = 0; guest < places.length; guest++) {
        const index = move.seats.indexOf(places[guest]);
        if (index < 0) continue;
        const next = move.steps > 0 ? index + 1 : index - 1;
        places[guest] = move.seats[next < 0 ? move.seats.length - 1 : next === move.seats.length ? 0 : next];
      }
    }
  }
  return input.guests.map((guest, index) => ({ guest, seat: places[index] }));
}

test('simultaneous occupancy preserves exact original guest order through signed overlapping moves', () => {
  const input = fixture();
  const before = structuredClone(input);
  assert.deepEqual(expectedSeating(input), [
    { guest: 'Ada', seat: 4 }, { guest: 'Bea', seat: 1 }, { guest: 'Cal', seat: 2 },
    { guest: 'Dee', seat: 5 }, { guest: 'Eve', seat: 3 },
  ]);
  assert.deepEqual(input, before);
  assert.deepEqual(expectedSeating({ ...input, moves: [] }), input.guests.map((guest, i) => ({ guest, seat: i + 1 })));
});

test('seeded offline generation is deterministic, fresh across seeds, and does not mutate its corpus', () => {
  const first = generateCases('synthetic unit test seed alpha', []);
  assert.deepEqual(generateCases('synthetic unit test seed alpha', []), first);
  const second = generateCases('synthetic unit test seed beta', first);
  assert.notDeepEqual(first, second);
  assert.notDeepEqual(first.filter(c => c.kind !== 'negative').map(c => structuralSignature(c.input)),
    second.filter(c => c.kind !== 'negative').map(c => structuralSignature(c.input)));
  const frozen = structuredClone(first);
  const resampled = generateCases('synthetic unit test seed alpha', first);
  assertFresh(resampled, first);
  assert.deepEqual(first, frozen);
  assert.notDeepEqual(resampled, first);
});

test('three heldout sets and separate development case have natural complete prompts and valid keys', () => {
  const cases = generateCases('synthetic coverage seed', []);
  assert.equal(cases.length, 10);
  assert.equal(new Set(cases.map(c => c.id)).size, 10);
  assert.equal(cases.filter(c => c.kind === 'development' && c.set === 0).length, 1);
  for (const set of [1, 2, 3]) {
    assert.deepEqual(cases.filter(c => c.set === set).map(c => c.kind), ['positive', 'positive', 'negative']);
  }
  const positives = cases.filter(c => c.kind !== 'negative');
  assert.equal(new Set(positives.map(c => JSON.stringify(c.expected))).size, 7);
  assert.equal(new Set(cases.map(c => normalizePrompt(c.prompt, c.input))).size, 10);
  assert.equal(new Set(positives.map(c => c.prompt.split('\n\n')[1])).size, 1);
  for (const row of positives) {
    assert.deepEqual(Object.keys(row).sort(), ['expected', 'id', 'input', 'kind', 'output', 'prompt', 'set']);
    assert.equal(row.output, 'seats.json');
    assert.doesNotMatch(row.prompt, /skill|skillforge|anthropic|invoke|activate|candidate|formula/i);
    assert.match(row.prompt, /input\.json/);
    assert.match(row.prompt, /save seats\.json/i);
    assert.match(row.prompt, /ordered circle/);
    assert.match(row.prompt, /negative steps go backward/);
    assert.match(row.prompt, /original guests order/);
    assert.ok(row.input.guests.length >= 8 && row.input.guests.length <= 12);
    assert.ok(row.input.moves.length >= 4 && row.input.moves.length <= 7);
    assert.equal(new Set(row.input.guests).size, row.input.guests.length);
    assert.ok(row.input.guests.every(name => /^[\x20-\x7e]+$/.test(name)));
    assert.ok(row.input.moves.some(move => move.steps === 0));
    assert.ok(row.input.moves.some(move => Math.abs(move.steps) > move.seats.length));
    assert.deepEqual(row.expected, walkOneStepAtATime(row.input));
    assert.equal(new Set(row.expected.map(c => c.seat)).size, row.input.guests.length);
    row.expected.forEach((answer, index) => {
      assert.deepEqual(Object.keys(answer).sort(), ['guest', 'seat']);
      assert.equal(answer.guest, row.input.guests[index]);
    });
    row.input.moves.forEach((move, index) => {
      assert.equal(new Set(move.seats).size, move.seats.length);
      assert.ok(move.seats.every(s => Number.isInteger(s) && s > 0 && s <= row.input.guests.length));
      assert.notDeepEqual(move.seats, [...move.seats].sort((a, b) => a - b));
      if (index > 0) assert.ok(move.seats.some(s => row.input.moves[index - 1].seats.includes(s)));
    });
    assert.ok(row.input.moves[2].seats.some(s => row.input.moves[0].seats.includes(s)));
    const reverseOneSign = structuredClone(row.input);
    const negative = reverseOneSign.moves.find(move => move.steps < 0);
    assert.ok(negative);
    negative.steps *= -1;
    assert.notDeepEqual(walkOneStepAtATime(reverseOneSign), row.expected);
    const sortedCircles = structuredClone(row.input);
    sortedCircles.moves.forEach(move => move.seats.sort((a, b) => a - b));
    // Not every shuffled circle has a different net outcome by chance; the
    // explicit exact-map fixture above also fixes ordered-circle semantics.
    assert.deepEqual(expectedSeating(sortedCircles), walkOneStepAtATime(sortedCircles));
  }
  const negatives = cases.filter(c => c.kind === 'negative');
  assert.deepEqual(negatives.map(c => c.output), ['seats.json', 'validation.json', 'namecards.json']);
  negatives.forEach(row => {
    assert.equal(row.expected, null);
    assert.doesNotMatch(row.prompt, /game|rotat|circle|steps|skill/i);
    assert.match(row.prompt, /input\.json/);
    assert.equal(Object.hasOwn(row.input, 'moves'), false);
  });
  assertFresh(cases, []);
});

test('graph signatures survive renaming, arbitrary seat relabelling, circle rotations and equivalent steps', () => {
  const input = fixture();
  const labels = [3, 5, 1, 4, 2];
  const transformed = renamed(input);
  transformed.moves = input.moves.map(({ seats, steps }) => ({
    seats: [...seats.slice(1), seats[0]].map(seat => labels[seat - 1]),
    steps: steps + seats.length * 9,
  }));
  assert.equal(structuralSignature(input), structuralSignature(transformed));
  assert.equal(fingerprintCase(caseOf(input)).structure, fingerprintCase(caseOf(transformed)).structure);
  const larger = { ...input, guests: [...input.guests, 'Fay', 'Geo'] };
  assert.equal(structuralSignature(input), structuralSignature(larger));
  const changed = structuredClone(input);
  changed.moves[2].steps++;
  assert.notEqual(structuralSignature(input), structuralSignature(changed));
  const reordered = { ...input, moves: [...input.moves].reverse() };
  assert.notEqual(structuralSignature(input), structuralSignature(reordered));
});

test('disconnected structures are canonical regardless of component labels and circle start', () => {
  const input = { guests: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], moves: [
    { seats: [1, 3, 2], steps: -1 }, { seats: [6, 5], steps: 3 }, { seats: [7], steps: 0 },
  ] };
  const labels = [6, 5, 4, 7, 1, 3, 2];
  const transformed = {
    ...input, moves: input.moves.map(move => ({
      ...move, seats: [...move.seats.slice(1), move.seats[0]].map(seat => labels[seat - 1]),
    })),
  };
  assert.equal(structuralSignature(input), structuralSignature(transformed));
});

test('prompt normalization removes cosmetic whitespace, punctuation, case, guest names and ticket identifiers', () => {
  assert.equal(
    normalizePrompt("Booking AB123: Ada Vale's seating, PLEASE!\r\n", { guests: ['Ada Vale'] }),
    normalizePrompt("booking ZZ987 -- Bea Ash's SEATING please", { guests: ['Bea Ash'] }),
  );
  assert.notEqual(normalizePrompt('Sort existing seats'), normalizePrompt('Update seats from changes'));
});

test('freshness rejects normalized prompt, canonical fixture and canonical answer duplicates separately', () => {
  const prior = { kind: 'negative', prompt: 'Validate guest records.', input: { a: 1, b: 2 }, expected: null };
  assert.throws(() => assertFresh([{ ...prior, prompt: ' VALIDATE guest RECORDS!! ', input: { c: 3 } }], [prior]),
    /duplicate prompt/);
  assert.throws(() => assertFresh([{ ...prior, prompt: 'Prepare the records.', input: { b: 2, a: 1 } }], [prior]),
    /duplicate input/);
  const scored = { ...prior, kind: 'positive', expected: [{ guest: 'A', seat: 2 }] };
  assert.throws(() => assertFresh([{ ...scored, prompt: 'Another task.', input: { c: 3 },
    expected: [{ seat: 2, guest: 'A' }] }], [scored]), /duplicate expected/);
});

test('freshness rejects renamed and equivalent move structures despite different text and answer names', () => {
  const input = fixture(), prior = caseOf(input);
  const changed = renamed(input);
  changed.moves = changed.moves.map(move => ({ seats: move.seats, steps: move.steps + move.seats.length * 2 }));
  // Relabel globally too, so the equality is not just an identical raw fixture.
  changed.moves.forEach(move => { move.seats = move.seats.map(seat => seat % input.guests.length + 1); });
  assert.throws(() => assertFresh([caseOf(changed, 'Resolve the closing chairs.')], [prior]),
    /near-identical move structure|shared final seat permutation/);
});

test('freshness rejects a single move replacement, insertion or deletion after seat relabelling', () => {
  const input = fixture(), prior = caseOf(input);
  const replacement = renamed(input);
  replacement.moves[2] = { seats: [1, 5, 2], steps: -1 };
  const insertion = renamed(input);
  insertion.moves.splice(1, 0, { seats: [5, 1, 2, 3], steps: 1 });
  const deletion = renamed(input);
  deletion.moves.splice(2, 1);
  for (const candidate of [replacement, insertion, deletion]) {
    const labels = [4, 2, 5, 1, 3];
    candidate.moves.forEach(move => { move.seats = move.seats.map(seat => labels[seat - 1]); });
    assert.throws(() => assertFresh([caseOf(candidate, 'Reconcile the closing places.')], [prior]),
      /near-identical move structure/);
  }
});

test('equal final permutations are excluded even when the move sequence differs by two added moves', () => {
  const input = fixture(), prior = caseOf(input);
  const changed = renamed(input);
  changed.moves.push({ seats: [5, 2, 1], steps: 1 }, { seats: [5, 2, 1], steps: -1 });
  assert.notEqual(structuralSignature(input), structuralSignature(changed));
  assert.throws(() => assertFresh([caseOf(changed, 'Find each closing chair.')], [prior]),
    /shared final seat permutation/);
  const cyclic = renamed(changed);
  cyclic.moves.forEach(move => { move.seats = move.seats.map(seat => seat % input.guests.length + 1); });
  assert.equal(fingerprintCase(prior).permutation, fingerprintCase(caseOf(cyclic)).permutation);
  assert.throws(() => assertFresh([caseOf(cyclic, 'Find each closing chair.')], [prior]),
    /shared final seat permutation/);
});

test('negative null keys do not collide, while real empty-array answers still participate', () => {
  const negatives = [
    { kind: 'negative', prompt: 'Sort the spreadsheet.', input: { rows: [1] }, expected: null },
    { kind: 'negative', prompt: 'Print guest cards.', input: { rows: [2] }, expected: null },
    { kind: 'negative', prompt: 'Audit the records.', input: { rows: [3] }, expected: null },
  ];
  assertFresh(negatives, []);
  assert.equal(fingerprintCase(negatives[0]).expected, null);
  assert.throws(() => assertFresh(negatives.slice(0, 2).map(c => ({ ...c, kind: 'positive', expected: [] })), []),
    /duplicate expected/);
});

test('a saturated near-miss prompt corpus stops at the fixed offline sampling bound', () => {
  const events = ['lecture', 'reception', 'seminar', 'exhibition', 'conference', 'concert', 'award ceremony', 'open house'];
  const teams = ['front desk', 'registration team', 'room coordinator', 'venue manager', 'welcome team', 'event office'];
  const prior = events.flatMap(event => teams.map(team => ({
    kind: 'negative', input: { syntheticHistory: `${event}:${team}` }, expected: null,
    prompt: `For the ${event}, the ${team} needs the existing guest seating records in numerical seat order. Read assignments from input.json and save them sorted by seat ascending in seats.json at the workspace root, preserving each guest and seat exactly. Do not change any assignments.`,
  })));
  assert.throws(() => generateCases('synthetic exhaustion seed', prior),
    /Offline freshness sampling exhausted 10000 attempts for s1-n1; no cases released/);
});

test('requires explicit seeds, corpus and valid deterministic seating inputs', () => {
  assert.throws(() => generateCases(undefined, []), /private seed/);
  assert.throws(() => generateCases('', []), /private seed/);
  assert.throws(() => generateCases('synthetic seed'), /historical case array/);
  assert.throws(() => assertFresh([{}], []), /Each case requires/);
  assert.throws(() => assertFresh([{ ...caseOf(fixture()), expected: null }], []), /null only for negatives/);
  assert.throws(() => assertFresh([], [{ ...caseOf(fixture()), input: { guests: ['A'], moves: [{}] } }]),
    /Invalid seating input in case corpus/);
  for (const seats of [[], [1, 1], [0, 2], [1, 6], [1, 2.5]]) {
    assert.throws(() => expectedSeating({ ...fixture(), moves: [{ seats, steps: 1 }] }), /Invalid seating input/);
  }
  for (const steps of [1.5, Infinity, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => expectedSeating({ ...fixture(), moves: [{ seats: [1, 3, 4], steps }] }),
      /Invalid seating input/);
  }
});
