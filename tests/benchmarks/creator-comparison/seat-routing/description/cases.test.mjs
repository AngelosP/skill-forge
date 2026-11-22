import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { assertFresh, designPrompts, schedule } from './cases.mjs';

test('eight counterbalanced positives, two paired near misses, dev offered to every arm', () => {
  const rows = schedule(), orders = kind => rows.filter(r => r.kind === kind).map(r => r.order);
  const arms = ['anthropic-description', 'anthropic-frozen', 'skillforge-description'];
  assert.equal(orders('positive').length, 8);
  assert.equal(new Set(orders('positive').map(o => o.join(','))).size, 6);
  for (const o of orders('positive')) assert.deepEqual([...o].sort(), arms);
  assert.deepEqual(orders('negative'), [['skillforge-description', 'anthropic-description'], ['anthropic-description', 'skillforge-description']]);
  assert.deepEqual(orders('dev-positive'), [[]]);
});

test('no prompt names a skill, so the host must choose one', () => {
  const prompts = designPrompts();
  assert.equal(prompts.length, schedule().length);
  for (const p of prompts) assert.doesNotMatch(p, /skill|seat-rotation/i);
});

test('the registered commitments reuse no prompt, input or key from earlier seat panels', { skip: !existsSync(new URL('./protocol.json', import.meta.url)) }, () => {
  const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url))).inputCommitments;
  const prior = { cases: ['../protocol.json', '../confirmation/protocol.json', '../exact-rule/protocol.json'].flatMap(p => load(p).cases) };
  assert.equal(assertFresh(load('./protocol.json'), prior), true);
});