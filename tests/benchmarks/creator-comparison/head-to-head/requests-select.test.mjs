import test from 'node:test';
import assert from 'node:assert/strict';
import { selectRequests } from './requests-select.mjs';

const matching = Array.from({ length: 10 }, (_, i) => `match ${i + 1}`);
const lookAlikes = Array.from({ length: 15 }, (_, i) => `other job ${i + 1}`);
const judgeWith = (badMatch = [], sameLook = []) => ({
  matching: matching.map((text, i) => ({ text, verdict: badMatch.includes(i) ? 'not-in-scope' : 'in-scope' })),
  lookAlikes: lookAlikes.map((text, i) => ({ text, verdict: sameLook.includes(i) ? 'same' : 'different' })),
});

test('drops flagged candidates and keeps the first 8 + 12 in the writer order', () => {
  const r = selectRequests({ candidates: { matching, lookAlikes }, judge: judgeWith([1], [0, 5]) });
  assert.equal(r.filled, true);
  assert.deepEqual(r.positives, ['match 1', 'match 3', 'match 4', 'match 5', 'match 6', 'match 7', 'match 8', 'match 9']);
  assert.equal(r.nearMisses.length, 12);
  assert.equal(r.nearMisses[0], 'other job 2');
  assert.ok(!r.nearMisses.includes('other job 6'));
  assert.deepEqual(r.dropped, { matching: ['match 2'], lookAlikes: ['other job 1', 'other job 6'] });
});

test('a task that cannot fill both lists is not filled', () => {
  const r = selectRequests({ candidates: { matching, lookAlikes }, judge: judgeWith([0, 1, 2], [0, 1, 2, 3]) });
  assert.equal(r.filled, false);
  assert.match(r.reason, /only 7 matching/);
  assert.match(r.reason, /only 11 look-alikes/);
});

test('refuses verdicts that do not line up with the candidates', () => {
  const judge = judgeWith();
  judge.lookAlikes[3] = { text: 'reworded', verdict: 'different' };
  assert.throws(() => selectRequests({ candidates: { matching, lookAlikes }, judge }), /look-alike 4: judged text/);
});

test('refuses a look-alike that names an output file', () => {
  const named = [...lookAlikes.slice(0, 14), 'Write a summary into Results.CSV please'];
  assert.throws(() => selectRequests({ candidates: { matching, lookAlikes: named }, judge: judgeWith(), outputNames: ['results.csv'] }), /names the output file/);
});
