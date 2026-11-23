import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadRequests, writeSuite, plan, triggerArgs, collectBatch, TRIGGER } from './run-trigger.mjs';
import { inventory, treeDigest } from '../execute-study.mjs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const doc = { positives: Array.from({ length: 8 }, (_, i) => `count the votes ${i}`), nearMisses: Array.from({ length: 4 }, (_, i) => `list writers ${i}`) };

test('blind requests must be 8 positives and 4 distinct near misses', () => {
  assert.equal(loadRequests(doc, 't').length, 12);
  assert.throws(() => loadRequests({ ...doc, nearMisses: doc.nearMisses.slice(1) }, 't'), /expected 8 positives and 4/);
  assert.throws(() => loadRequests({ ...doc, nearMisses: [...doc.nearMisses.slice(1), doc.positives[0]] }, 't'), /duplicate/);
});

test('suite gives every request the sample input as its fixture, and a batch pins model, rule and session cap', () => {
  const dir = fs.mkdtempSync(path.join(here, '.tmp-trig-'));
  try {
    const s = writeSuite('naming-poll', loadRequests(doc, 'naming-poll'), Buffer.from('{"a":1}'), dir), suite = JSON.parse(fs.readFileSync(s.file, 'utf8'));
    assert.equal(suite.cases.filter(c => c.shouldInvoke).length, 8);
    for (const c of suite.cases) assert.equal(fs.readFileSync(path.join(dir, c.fixture, 'input.json'), 'utf8'), '{"a":1}');
    const p = plan({ tasks: ['a', 'b'], drafts: [1, 2], repeats: 1, seed: 7, source: dir });
    assert.deepEqual(p.units.map(u => u.unit), ['trig:a:d1', 'trig:b:d1', 'trig:a:d2', 'trig:b:d2']);
    const args = triggerArgs(p.units[0], p, { skillforge: 'S', anthropic: 'A', suite: 'f', out: 'o', sandbox: 'x' }, false);
    for (const [k, v] of [['--model', 'claude-haiku-5.5'], ['--trigger-rule', 'first-tool'], ['--max-runs', '24'], ['--baseline', 'A']]) assert.equal(args[args.indexOf(k) + 1], v);
    assert.equal(args.includes('--dry-run'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a batch maps arms to creators, reads first-tool loads, checks snapshot custody and charges unreported trials at the reservation', () => {
  const dir = fs.mkdtempSync(path.join(here, '.tmp-trig-'));
  try {
    const requests = loadRequests(doc, 'np'), u = { unit: 'trig:np:d1', task: 'np', sessions: 24 }, p = { model: TRIGGER.model };
    const root = path.join(dir, 'out', 'bench');
    for (const [snap, text] of [['candidate.snapshot', 'sf'], ['baseline.snapshot', 'an']]) {
      fs.mkdirSync(path.join(root, snap, 'np'), { recursive: true }); fs.writeFileSync(path.join(root, snap, 'np', 'SKILL.md'), text);
    }
    const digests = { skillforge: treeDigest(inventory(path.join(root, 'candidate.snapshot', 'np'))), anthropic: treeDigest(inventory(path.join(root, 'baseline.snapshot', 'np'))) };
    const shutdown = JSON.stringify({ type: 'session.shutdown', data: { totalNanoAiu: 2e8, shutdownType: 'routine' } }), usage = JSON.stringify({ type: 'assistant.usage', data: { aiCreditsStatus: 'complete' } });
    const trials = requests.flatMap(q => ['with_skill', 'previous_skill'].map(arm => ({ evalId: q.id, arm, trial: 1, valid: true,
      firstToolVerdict: arm === 'with_skill' && q.kind === 'positive' ? 'invoked' : 'not_invoked', anyTimeVerdict: 'invoked' })));
    trials.forEach((t, i) => { const d = path.join(root, 'cases', t.evalId, t.arm, 'trial-001'); fs.mkdirSync(d, { recursive: true }); if (i) fs.writeFileSync(path.join(d, 'events.jsonl'), `${usage}\n${shutdown}\n`); });
    fs.writeFileSync(path.join(root, 'benchmark.json'), JSON.stringify({ model: TRIGGER.model, status: 'complete', trials }));
    const r = collectBatch(u, p, path.join(dir, 'out'), digests, requests);
    assert.deepEqual(r.problems, []);
    assert.equal(r.trials.filter(t => t.creator === 'skillforge' && t.kind === 'positive' && t.loaded).length, 8);
    assert.equal(r.trials.filter(t => t.creator === 'anthropic' && t.loaded).length, 0);
    assert.equal(r.unreported, 1);
    assert.equal(r.costUsd, Math.round((23 * 0.002 + TRIGGER.reservePerSessionUsd) * 1e6) / 1e6);
    const changed = collectBatch(u, p, path.join(dir, 'out'), { ...digests, anthropic: 'other' }, requests);
    assert.match(changed.problems.join(), /anthropic snapshot differs/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
