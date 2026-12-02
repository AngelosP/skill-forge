import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateGate } from './gate.mjs';

const baseline = [2, 2, 1, 1, 0, 0, 0, 0];
function cases({ old = baseline, candidate = [] } = {}) {
  return baseline.map((_, i) => ({ task: `task-${i}`, drafts: ['old', 'candidate'].flatMap(arm => [1, 2].map(draft => ({
    arm, draft, outcome: 'frozen', correct: true,
    matching: Array.from({ length: 4 }, (_, j) => ({ id: `match-${j}`, loaded: true })),
    nearMisses: Array.from({ length: 8 }, (_, j) => ({ id: `miss-${j}`, prompt: `Look-alike request ${j}`, loaded: (draft - 1) * 8 + j < ((arm === 'old' ? old : candidate)[i] ?? 0) })),
  }))) }));
}
const candidate = (tasks, i, draft = 1) => tasks[i].drafts.find(d => d.arm === 'candidate' && d.draft === draft);
const decision = tasks => evaluateGate(tasks).decision;

test('all 32 frozen drafts and all 416 scored trials are required', () => {
  assert.equal(decision(cases()), 'ADVANCE');
  assert.equal(evaluateGate(cases().slice(1)).reason, 'incomplete');
  for (const change of [d => d.outcome = 'lost', d => d.correct = null, d => d.matching.pop(),
    d => d.matching[0].loaded = null, d => d.nearMisses[7].id = d.nearMisses[0].id, d => d.nearMisses[7].id = 'unplanned-request']) {
    const tasks = cases();
    change(tasks.at(-1).drafts[0]);
    assert.deepEqual(evaluateGate(tasks), { decision: 'INCONCLUSIVE', reason: 'incomplete', stats: null, revisionEvidence: [], revisionAllowed: false });
  }
  const tasks = cases();
  tasks[0].drafts.pop();
  assert.equal(evaluateGate(tasks).reason, 'incomplete');
});

test('the low-count floor applies only if both arms are at or below two', () => {
  for (const n of [1, 2]) assert.equal(evaluateGate(cases({ old: [n], candidate: [n] })).reason, 'floor');
  for (const [old, candidate] of [[3, 2], [2, 3]]) assert.equal(decision(cases({ old: [old], candidate: [candidate] })), 'NOT ADVANCED');
});

for (const n of [5, 6, 7]) test(`false-load reduction of ${n} with four improved tasks`, () => {
  const g = evaluateGate(cases({ old: [n - 4, 2, 1, 1] }));
  assert.equal(g.stats.fewerFalseLoads, n);
  assert.equal(g.decision, n < 6 ? 'NOT ADVANCED' : 'ADVANCE');
});
for (const n of [3, 4, 5]) test(`false-load reduction of six across ${n} improved tasks`, () => {
  const g = evaluateGate(cases({ old: [7 - n, ...Array(n - 1).fill(1)] }));
  assert.equal(g.stats.improvedTasks, n);
  assert.equal(g.decision, n < 4 ? 'NOT ADVANCED' : 'ADVANCE');
});
for (const n of [0, 1, 2]) test(`matching loses ${n} on separate tasks; gains cannot cancel losses`, () => {
  const tasks = cases();
  for (let i = 0; i < n; i++) candidate(tasks, i).matching[0].loaded = false;
  tasks[6].drafts[0].matching.forEach(row => row.loaded = false);
  const g = evaluateGate(tasks);
  assert.equal(g.stats.matchingLosses, n);
  assert.equal(g.decision, n > 1 ? 'NOT ADVANCED' : 'ADVANCE');
});
for (const n of [0, 1, 2]) test(`correctness loses ${n} on separate tasks; gains cannot cancel losses`, () => {
  const tasks = cases();
  for (let i = 0; i < n; i++) candidate(tasks, i).correct = false;
  tasks[6].drafts[0].correct = tasks[6].drafts[1].correct = false;
  const g = evaluateGate(tasks);
  assert.equal(g.stats.correctLosses, n);
  assert.equal(g.decision, n > 1 ? 'NOT ADVANCED' : 'ADVANCE');
});

test('revision evidence must repeat the same request across both drafts on two different tasks', () => {
  const tasks = cases({ old: [5] });
  for (const d of [1, 2]) for (const j of [2, 3]) candidate(tasks, 0, d).nearMisses[j].loaded = true;
  candidate(tasks, 1).nearMisses[0].loaded = true;
  candidate(tasks, 1, 2).nearMisses[1].loaded = true;
  const one = evaluateGate(tasks);
  assert.equal(one.decision, 'NOT ADVANCED');
  assert.deepEqual(one.revisionEvidence, [{ task: 'task-0', request: 'Look-alike request 2' }, { task: 'task-0', request: 'Look-alike request 3' }]);
  assert.equal(one.revisionAllowed, false);
  candidate(tasks, 1, 2).nearMisses[0].loaded = true;
  assert.equal(evaluateGate(tasks).revisionAllowed, true);
  candidate(tasks, 2).nearMisses[0].loaded = candidate(tasks, 2, 2).nearMisses[0].loaded = true;
  assert.equal(evaluateGate(tasks).revisionAllowed, true);
  assert.equal(evaluateGate(tasks).revisionEvidence.length, 4);
  candidate(tasks, 0).correct = null;
  assert.deepEqual(evaluateGate(tasks).revisionEvidence, []);
});

test('a passing gate does not allow revision even with repeated candidate loads', () => {
  const tasks = cases({ old: [11, 11, 1, 1], candidate: [9, 9] });
  assert.equal(evaluateGate(tasks).decision, 'ADVANCE');
  assert.equal(evaluateGate(tasks).revisionAllowed, false);
});

test('two matching losses on one task exceed the guard', () => {
  const tasks = cases();
  candidate(tasks, 2).matching[0].loaded = false;
  candidate(tasks, 2, 2).matching[0].loaded = false;
  const g = evaluateGate(tasks);
  assert.equal(g.stats.matchingLosses, 2);
  assert.equal(g.decision, 'NOT ADVANCED');
});

test('two correctness losses on one task exceed the guard', () => {
  const tasks = cases();
  candidate(tasks, 2).correct = false;
  candidate(tasks, 2, 2).correct = false;
  const g = evaluateGate(tasks);
  assert.equal(g.stats.correctLosses, 2);
  assert.equal(g.decision, 'NOT ADVANCED');
});

test('a worse task counts against the six-load net reduction even with four improved tasks', () => {
  const candidate = [0, 0, 0, 0, 1];
  const below = evaluateGate(cases({ candidate }));
  assert.equal(below.stats.improvedTasks, 4);
  assert.equal(below.stats.fewerFalseLoads, 5);
  assert.equal(below.decision, 'NOT ADVANCED');
  const at = evaluateGate(cases({ old: [3, 2, 1, 1, 0], candidate }));
  assert.equal(at.stats.candidateFalseLoads, 1);
  assert.equal(at.stats.improvedTasks, 4);
  assert.equal(at.stats.fewerFalseLoads, 6);
  assert.equal(at.decision, 'ADVANCE');
});
