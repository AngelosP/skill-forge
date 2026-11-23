import test from 'node:test';
import assert from 'node:assert/strict';
import { tQuantile, bounds, aggregateTask, verdict, analyse, formatAnalysis } from './operator-analysis.mjs';
import { STUDY, taskReserveUsd, screenReserveUsd } from './operator-config.mjs';

const near = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('t quantiles match the printed one-sided 95% table', () => {
  near(tQuantile(0.95, 1), 6.3138); near(tQuantile(0.95, 4), 2.131847); near(tQuantile(0.95, 5), 2.0150); near(tQuantile(0.95, 31), 1.6955);
});

test('bounds: hand-worked example, zero spread and too few tasks', () => {
  // diffs 10, 20, 30, 0, 15: mean 15, sd sqrt(125) = 11.1803, se 5, t(0.95, 4) = 2.131847 -> 15 -/+ 10.659
  const b = bounds([10, 20, 30, 0, 15]);
  near(b.mean, 15); near(b.sd, 11.1803); near(b.lower, 4.3408); near(b.upper, 25.6592);
  assert.deepEqual([bounds([3, 3, 3]).lower, bounds([3, 3, 3]).upper], [3, 3]);
  assert.equal(bounds([7]).lower, null);
});

test('reservations match protocol.md: about $4.14 per study task, $0.15 per screened task', () => {
  assert.equal(taskReserveUsd(), 4.14); assert.equal(screenReserveUsd(), 0.15);
});

const b = (lower, upper) => ({ lower, upper });
test('verdict order WORSE, BETTER, NOT WORSE, INCONCLUSIVE, and the fewer-than-24 downgrade', () => {
  assert.equal(verdict({ ft: b(1, 9), rec: b(-8, -6), cor: b(0, 0) }, 30).verdict, 'WORSE'); // recall upper below -5 wins over a passing primary
  assert.equal(verdict({ ft: b(1, 9), rec: b(-4, 2), cor: b(-11, -10.5) }, 30).verdict, 'WORSE');
  assert.equal(verdict({ ft: b(0.1, 9), rec: b(-4.9, 2), cor: b(-9.9, 1) }, 30).verdict, 'BETTER');
  assert.equal(verdict({ ft: b(0, 9), rec: b(-4.9, 2), cor: b(-9.9, 1) }, 30).verdict, 'NOT WORSE'); // primary needs > 0
  assert.equal(verdict({ ft: b(1, 9), rec: b(-5, 2), cor: b(0, 1) }, 30).verdict, 'INCONCLUSIVE'); // guard needs > -5
  const few = verdict({ ft: b(1, 9), rec: b(0, 2), cor: b(0, 1) }, 23);
  assert.equal(few.verdict, 'INCONCLUSIVE'); assert.match(few.why, /BETTER by the rule/);
  assert.equal(verdict({ ft: b(1, 9), rec: b(-9, -6), cor: b(0, 1) }, 5).verdict, 'WORSE');
  assert.equal(verdict({ ft: b(null, null), rec: b(null, null), cor: b(null, null) }, 1).verdict, 'INCONCLUSIVE');
});

const frozen = (creator, draft, { pos = 8, posLoaded = 8, near = 12, nearLoaded = 0, correct = 1 } = {}) => ({ creator, draft, outcome: 'frozen',
  correctness: { scored: 1, correct, strict: correct }, trigger: { positives: { scored: pos, loaded: posLoaded, anyTime: posLoaded }, nearMisses: { scored: near, loaded: nearLoaded } } });
const task = (id, drafts) => ({ task: id, drafts, ideal: { scored: 1, correct: 1, strict: 1 }, control: { scored: 1, correct: 0, strict: 0 } });

test('per-task pooling: a lost draft counts 8 misses, 12 quiet look-alikes and a wrong output; sensitivity leaves it out', () => {
  const r = aggregateTask(task('t', [
    frozen('skillforge', 1), frozen('skillforge', 2), { creator: 'skillforge', draft: 3, outcome: 'lost', reason: 'timeout' },
    frozen('anthropic', 1, { nearLoaded: 3 }), frozen('anthropic', 2, { nearLoaded: 3 }), frozen('anthropic', 3, { nearLoaded: 3, pos: 7, posLoaded: 7 }),
  ]));
  assert.equal(r.complete, true);
  near(r.creators.skillforge.FT, 0); near(r.creators.skillforge.REC, 16 / 24); near(r.creators.skillforge.COR, 2 / 3);
  near(r.diff.ft, 100 * 9 / 36); near(r.diff.rec, 100 * (16 / 24 - 1)); near(r.diff.cor, 100 * (2 / 3 - 1));
  near(r.sensitivityFt, 100 * 9 / 36); // SF's FT is 0 either way
  assert.deepEqual(r.creators.skillforge.failed, ['skillforge-3 (lost: timeout)']);
});

test('completeness: a skipped draft, too few scored trials or an unscored correctness trial make a task incomplete', () => {
  const base = () => [1, 2, 3].flatMap(d => [frozen('skillforge', d), frozen('anthropic', d)]);
  const skipped = base(); skipped[0] = { creator: 'skillforge', draft: 1, outcome: 'skipped' };
  assert.equal(aggregateTask(task('t', skipped)).complete, false);
  const thin = base(); thin[1] = frozen('anthropic', 1, { pos: 6, posLoaded: 6 });
  assert.match(aggregateTask(task('t', thin)).incomplete.join(), /6 of 8 matching/);
  const nearThin = base(); nearThin[1] = frozen('anthropic', 1, { near: 9 });
  assert.match(aggregateTask(task('t', nearThin)).incomplete.join(), /9 of 12 look-alike/);
  const okEdge = base(); okEdge[1] = frozen('anthropic', 1, { pos: 7, posLoaded: 7, near: 10 });
  assert.equal(aggregateTask(task('t', okEdge)).complete, true);
  const unscored = base(); unscored[2].correctness = { scored: 0, correct: 0, strict: 0 };
  assert.match(aggregateTask(task('t', unscored)).incomplete.join(), /correctness trial not scored/);
});

test('analyse uses complete tasks only and prints the write-up tables', () => {
  const tasks = Array.from({ length: 25 }, (_, i) => task(`t${i}`, [1, 2, 3].flatMap(d => [frozen('skillforge', d), frozen('anthropic', d, { nearLoaded: i % 3 })])));
  tasks.push(task('broken', [frozen('skillforge', 1)]));
  const a = analyse(tasks);
  assert.equal(a.complete, 25); assert.equal(a.planned, 26);
  assert.equal(a.verdict, 'BETTER');
  const md = formatAnalysis(a, {});
  assert.match(md, /BETTER/); assert.match(md, /broken/);
  assert.equal(STUDY.decision.minCompleteTasks, 24);
});
