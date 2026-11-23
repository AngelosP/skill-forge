import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASKS, TASK_IDS, RULE_TASKS, HARD_TASKS, EXAMPLE_TASKS, makeCase, wrongReadings, nearMisses } from './tasks.mjs';
import { gradeWorkspace } from '../delivery/checker.mjs';
import { buildRecords, attest } from './tasks-pack.mjs';
import { freshnessReport } from './tasks-freshness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SEEDS = Array.from({ length: 50 }, (_, i) => `mutation-${i}`);
const fixtureFiles = c => ({ 'input.json': Buffer.from(c.fixture) });
const filesFor = (c, texts) => [{ path: 'input.json', bytes: Buffer.from(c.fixture) }, ...Object.entries(texts).map(([p, t]) => ({ path: p, bytes: Buffer.from(t) }))];
const good = c => filesFor(c, Object.fromEntries(c.outputs.map(o => [o.name, o.text])));
const grade = (c, files) => gradeWorkspace({ inputs: fixtureFiles(c), outputs: c.outputs, files, outsideWrites: false });
function nearMiss(t) {
  const i = t.search(/\d(?!.*\d)/s);
  return i < 0 ? t + 'x\n' : t.slice(0, i) + ((Number(t[i]) + 1) % 10) + t.slice(i + 1);
}

// Allowed number of conventions per task style.
const CONVENTIONS = { rules: [3, 6], hard: [10, 14], examples: [3, 8] };
const cases = new Map();
const caseFor = (t, seed) => { const k = `${t.id}\0${seed}`; if (!cases.has(k)) cases.set(k, makeCase(t, seed)); return cases.get(k); };

test('seven tasks from seven different families: three rules, two hard, two example-driven', () => {
  assert.equal(TASKS.length, 7);
  assert.equal(new Set(TASK_IDS).size, 7);
  assert.equal(new Set(TASKS.map(t => t.family)).size, 7);
  assert.deepEqual(TASKS.map(t => t.style), ['rules', 'rules', 'rules', 'hard', 'hard', 'examples', 'examples']);
  assert.deepEqual([RULE_TASKS, HARD_TASKS, EXAMPLE_TASKS].map(l => l.length), [3, 2, 2]);
  for (const t of TASKS) {
    const [lo, hi] = CONVENTIONS[t.style];
    assert.ok(t.conventions.length >= lo && t.conventions.length <= hi, t.id);
  }
});

for (const t of EXAMPLE_TASKS) {
  const intro = t.description.slice(0, t.description.indexOf('Example 1'));

  test(`${t.id}: the brief shows every worked example's exact output files and states no rules`, () => {
    for (const input of t.examples) {
      assert.ok(t.description.includes(JSON.stringify(input, null, 2)));
      for (const text of Object.values(t.solve(input))) assert.ok(t.description.includes(text.trimEnd()));
    }
    assert.doesNotMatch(intro, /sort|order|ascending|descending|alphabetic|ascii|highest|maximum|\bsum\b|add up|ignor|lower.?case|depth|breadth|level|tie/i);
  });

  for (const w of wrongReadings(t)) {
    test(`${t.id}: wrong reading of ${w.convention} (${w.name}) contradicts a worked example`, () => {
      const contradicted = t.examples.filter(input => {
        const right = t.solve(input), wrong = t.solve(input, w.wrong);
        return Object.keys(right).some(k => right[k] !== wrong[k]);
      });
      assert.ok(contradicted.length > 0);
    });
  }
}

for (const t of TASKS) {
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
    for (const o of c.outputs) assert.ok(c.prompt.includes(o.name) && t.description.includes(o.name), o.name);
    assert.doesNotMatch(c.prompt.replace(/[\w-]+\.(json|csv)/g, ''), /\d|round|sort|order by|half|percent|window|rank|waste|box/i);
  });

  test(`${t.id}: a one-digit change, a missing file or an extra file fails`, () => {
    const c = makeCase(t, 'delta');
    for (const o of c.outputs) {
      const g = grade(c, good(c).map(f => f.path === o.name ? { ...f, bytes: Buffer.from(nearMiss(o.text)) } : f));
      assert.equal(g.correct, false); assert.deepEqual(g.wrong, [o.name]);
      const missing = grade(c, good(c).filter(f => f.path !== o.name));
      assert.equal(missing.delivered, false); assert.deepEqual(missing.missing, [o.name]);
    }
    const extra = grade(c, [...good(c), { path: 'notes.txt', bytes: Buffer.from('scratch') }]);
    assert.equal(extra.correct, true); assert.equal(extra.strictPass, false); assert.deepEqual(extra.extra, ['notes.txt']);
  });

  // Every wrong reading of every convention must fail the checker on EVERY generated case, not just some.
  for (const w of wrongReadings(t)) {
    test(`${t.id}: wrong reading of ${w.convention} (${w.name}) fails all ${SEEDS.length} cases`, () => {
      const passed = SEEDS.filter(seed => {
        const c = caseFor(t, seed), texts = t.solve(JSON.parse(c.fixture), w.wrong);
        return grade(c, filesFor(c, texts)).correct;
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
    const text = fs.readFileSync(path.join(here, 'ideal-skills', t.id, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    const m = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(m, 'frontmatter');
    assert.deepEqual(m[1].split('\n').map(l => l.split(':')[0]), ['name', 'description']);
    assert.match(m[1], new RegExp(`^name: ${t.id}$`, 'm'));
    for (const o of t.outputs) assert.ok(text.includes(o.name), o.name);
    assert.doesNotMatch(text, /write (a |an )?(short |small )?(script|program)|python|javascript|\bnode\b|floor\(|ceil\(/i);
  });
}

test('near misses are exported as one flat list', () => {
  assert.equal(nearMisses().length, 14);
});

test('pack wrapper: one seed yields seven attested distinct cases; tampering is refused', () => {
  const records = buildRecords('seed-for-test'), m = attest(records);
  assert.deepEqual(m.cases.map(x => x.id), TASK_IDS);
  assert.deepEqual(attest(buildRecords('seed-for-test')), m);
  const tampered = records.map((r, i) => i === 1 ? { ...r, key: r.key.replace(/\d/, d => String((+d + 1) % 10)) } : r);
  assert.throws(() => attest(tampered), /oracle/);
  assert.throws(() => attest(records.map((r, i) => i === 0 ? { ...r, prompt: r.prompt + ' hint' } : r)), /canonical/);
});

test('freshness: no duplicate prompt, input or answer, little shared wording, no excluded topic words', () => {
  const r = freshnessReport({ seeds: 20 });
  assert.equal(r.duplicateCheck, 'passed');
  assert.equal(r.fingerprintClashes, 0);
  assert.deepEqual(r.topicHits, []);
  for (const w of r.wording) assert.ok(w.sharedPhrases < 0.15, `${w.source} shares ${w.sharedPhrases} with ${w.closest}`);
});
