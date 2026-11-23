// Self-tests for the PILOT example-driven tasks (tasks-pilot.mjs). Same checks as tasks.test.mjs, plus: the
// pilot set can be run by id through the runner's --tasks-module, and can never leak into the main TASKS.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PILOT_TASKS, TASKS, TASK_IDS, makeCase, wrongReadings, nearMisses } from './tasks-pilot.mjs';
import * as main from './tasks.mjs';
import { loadTasks } from './operator.mjs';
import { gradeWorkspace } from '../delivery/checker.mjs';
import { freshnessReport } from './tasks-freshness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SEEDS = Array.from({ length: 50 }, (_, i) => `mutation-${i}`);
const filesFor = (c, texts) => [{ path: 'input.json', bytes: Buffer.from(c.fixture) }, ...Object.entries(texts).map(([p, t]) => ({ path: p, bytes: Buffer.from(t) }))];
const good = c => filesFor(c, Object.fromEntries(c.outputs.map(o => [o.name, o.text])));
const grade = (c, files) => gradeWorkspace({ inputs: { 'input.json': Buffer.from(c.fixture) }, outputs: c.outputs, files, outsideWrites: false });
const differs = (a, b) => Object.keys(a).some(k => a[k] !== b[k]);
const cases = new Map();
const caseFor = (t, seed) => { const k = `${t.id}\0${seed}`; if (!cases.has(k)) cases.set(k, makeCase(t, seed)); return cases.get(k); };
function oneDigitOff(t) {
  const i = t.search(/\d(?!.*\d)/s);
  return i < 0 ? t + 'x\n' : t.slice(0, i) + ((Number(t[i]) + 1) % 10) + t.slice(i + 1);
}

test('six pilot tasks, all example-driven, split pilot, and none of them in the main task list', () => {
  assert.equal(PILOT_TASKS.length, 6);
  assert.equal(TASKS, PILOT_TASKS);
  assert.equal(new Set(TASK_IDS).size, 6);
  assert.equal(new Set(PILOT_TASKS.map(t => t.family)).size, 6);
  for (const t of PILOT_TASKS) {
    assert.equal(t.style, 'examples'); assert.equal(t.split, 'pilot');
    assert.ok(t.conventions.length >= 3 && t.conventions.length <= 5, t.id);
  }
  assert.equal(main.TASKS.length, 7);
  for (const t of main.TASKS) {
    assert.notEqual(t.split, 'pilot');
    assert.ok(!TASK_IDS.includes(t.id));
    for (const id of TASK_IDS) assert.ok(!t.description.includes(id), `${t.id} mentions ${id}`);
  }
});

test('the runner selects pilot tasks by id from the pilot module, and not from the main module', async () => {
  const { tasks } = await loadTasks(path.join(here, 'tasks-pilot.mjs'), ['room-requests', 'naming-poll']);
  assert.deepEqual(tasks.map(t => t.id), ['room-requests', 'naming-poll']);
  await assert.rejects(loadTasks(path.join(here, 'tasks.mjs'), ['naming-poll']), /unknown task/);
});

for (const t of PILOT_TASKS) {
  const intro = t.description.slice(0, t.description.indexOf('Example 1'));

  test(`${t.id}: the brief shows every worked example's exact files and states no rules`, () => {
    assert.ok(t.examples.length >= 3);
    for (const input of t.examples) {
      assert.ok(t.description.includes(JSON.stringify(input, null, 2)));
      for (const text of Object.values(t.solve(input))) assert.ok(t.description.includes(text.trimEnd()));
    }
    // Field names such as lastWatered are input keys, not rule hints.
    assert.doesNotMatch(intro.replace(/\b[a-z]+[A-Z]\w*/g, ''), /sort|order|ascending|descending|alphabetic|ascii|highest|lowest|maximum|minimum|\bsum\b|add up|ignor|lower.?case|tie|latest|first|last|replace|inclusive|round|cap\b|free|at least|most\b/i);
    for (const o of t.outputs) assert.ok(intro.includes(o.name), o.name);
  });

  test(`${t.id}: deterministic cases whose own answers are a strict pass`, () => {
    for (const seed of ['alpha', 'beta', 'gamma']) {
      const c = makeCase(t, seed);
      assert.deepEqual(makeCase(t, seed), c);
      assert.equal(grade(c, good(c)).strictPass, true);
    }
    assert.notEqual(makeCase(t, 'alpha').fixture, makeCase(t, 'beta').fixture);
  });

  test(`${t.id}: the request names the input and output files but none of the rules`, () => {
    const c = makeCase(t, 'alpha');
    assert.ok(c.prompt.includes('input.json'));
    for (const o of c.outputs) assert.ok(c.prompt.includes(o.name), o.name);
    assert.doesNotMatch(c.prompt.replace(/[\w-]+\.(json|csv)/g, ''), /\d|round|sort|order by|half|percent|window|rank|waste|box|first|last|free|minimum/i);
  });

  test(`${t.id}: a one-digit change, a missing file or an extra file fails`, () => {
    const c = makeCase(t, 'delta');
    for (const o of c.outputs) {
      const g = grade(c, good(c).map(f => f.path === o.name ? { ...f, bytes: Buffer.from(oneDigitOff(o.text)) } : f));
      assert.equal(g.correct, false); assert.deepEqual(g.wrong, [o.name]);
      const missing = grade(c, good(c).filter(f => f.path !== o.name));
      assert.equal(missing.delivered, false); assert.deepEqual(missing.missing, [o.name]);
    }
    const extra = grade(c, [...good(c), { path: 'notes.txt', bytes: Buffer.from('scratch') }]);
    assert.equal(extra.correct, true); assert.equal(extra.strictPass, false);
  });

  for (const w of wrongReadings(t)) {
    test(`${t.id}: wrong reading of ${w.convention} (${w.name}) contradicts a worked example and fails all ${SEEDS.length} cases`, () => {
      assert.ok(t.examples.some(input => differs(t.solve(input), t.solve(input, w.wrong))), 'no worked example rules it out');
      const passed = SEEDS.filter(seed => {
        const c = caseFor(t, seed);
        return grade(c, filesFor(c, t.solve(JSON.parse(c.fixture), w.wrong))).correct;
      });
      assert.deepEqual(passed, []);
    });
  }

  test(`${t.id}: two near-miss prompts stored as data`, () => {
    assert.deepEqual(t.nearMisses.map(n => n.kind), ['same-inputs-different-operation', 'topic-question']);
    assert.match(t.nearMisses[0].prompt, /input\.json/);
    for (const n of t.nearMisses) for (const o of t.outputs) assert.ok(!n.prompt.includes(o.name));
  });

  test(`${t.id}: ideal skill has name and description frontmatter only and works by instructions alone`, () => {
    const text = fs.readFileSync(path.join(here, 'ideal-skills-pilot', t.id, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    const m = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(m, 'frontmatter');
    assert.deepEqual(m[1].split('\n').map(l => l.split(':')[0]), ['name', 'description']);
    assert.match(m[1], new RegExp(`^name: ${t.id}$`, 'm'));
    for (const o of t.outputs) assert.ok(text.includes(o.name), o.name);
    assert.doesNotMatch(text, /write (a |an )?(short |small )?(script|program)|python|javascript|\bnode\b|floor\(|ceil\(/i);
  });
}

test('pilot near misses are exported as one flat list', () => {
  assert.equal(nearMisses().length, 12);
});

test('pilot freshness: no duplicates against every earlier study or the main tasks, little shared wording, no reused topics', () => {
  const r = freshnessReport({ seeds: 20, tasks: PILOT_TASKS, caseOf: makeCase, pilot: true });
  assert.equal(r.duplicateCheck, 'passed');
  assert.equal(r.fingerprintClashes, 0);
  assert.deepEqual(r.topicHits, []);
  for (const w of r.wording) assert.ok(w.sharedPhrases < 0.15, `${w.source} shares ${w.sharedPhrases} with ${w.closest}`);
});
