import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { assertFresh, designPrompts, schedule } from './cases.mjs';

test('near misses run first and the current Skillforge description runs last in every case', () => {
  const rows = schedule(), held = rows.filter(r => r.kind !== 'dev-positive');
  const arms = ['anthropic-description', 'cue-description', 'skillforge-description'];
  assert.deepEqual(rows.map(r => r.kind).slice(0, 3), ['dev-positive', 'negative', 'negative']);
  assert.equal(rows.filter(r => r.kind === 'positive').length, 8);
  for (const { order } of held) {
    assert.deepEqual([...order].sort(), arms);
    assert.equal(order.at(-1), 'skillforge-description');
  }
  const first = held.map(r => r.order[0]);
  assert.equal(first.filter(a => a === 'cue-description').length, first.length / 2);
});

test('no prompt names a skill, so the host must choose one', () => {
  const prompts = designPrompts();
  assert.equal(prompts.length, schedule().length);
  for (const p of prompts) assert.doesNotMatch(p, /skill|seat-rotation/i);
});

test('the registered commitments reuse no prompt, input or key from earlier seat panels', { skip: !existsSync(new URL('./protocol.json', import.meta.url)) }, () => {
  const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url))).inputCommitments;
  const earlier = ['../protocol.json', '../confirmation/protocol.json', '../exact-rule/protocol.json', '../description/protocol.json'];
  assert.equal(assertFresh(load('./protocol.json'), { cases: earlier.flatMap(p => load(p).cases) }), true);
});
