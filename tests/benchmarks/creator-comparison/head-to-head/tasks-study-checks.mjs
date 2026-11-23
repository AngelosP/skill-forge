// The standard self-tests every study batch must pass. A batch's test file (tasks-study-b<N>.test.mjs) is:
//   import * as batch from './tasks-study-b<N>.mjs';
//   import { registerBatchTests } from './tasks-study-checks.mjs';
//   registerBatchTests(batch);
// plus any task-specific tests. Builders never edit this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gradeWorkspace } from '../delivery/checker.mjs';
import { CONVENTION_RANGE } from './tasks-study-kit.mjs';
import { TASK_IDS as MAIN_IDS } from './tasks.mjs';
import { TASK_IDS as PILOT_IDS } from './tasks-pilot.mjs';
import { studyFreshnessReport } from './tasks-freshness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SEEDS = Object.freeze(Array.from({ length: 50 }, (_, i) => `mutation-${i}`));
export const IDEAL_SKILLS_DIR = path.join(here, 'ideal-skills-study');
/** Words an example-driven brief's intro must not use: they would state a rule the examples are meant to carry. */
export const INTRO_RULE_WORDS = /sort|order|ascending|descending|alphabetic|ascii|highest|lowest|maximum|minimum|\bsum\b|add up|ignor|lower.?case|tie|latest|first|last|replace|inclusive|exclusive|round|cap\b|free|at least|at most|most\b|nearest|whole dollar/i;
/** Words a request must not use: the request names files, never rules. */
export const REQUEST_RULE_WORDS = /\d|round|sort|order by|half|percent|window|rank|waste|box|first|last|free|minimum|maximum/i;

const filesFor = (c, texts) => [{ path: 'input.json', bytes: Buffer.from(c.fixture) }, ...Object.entries(texts).map(([p, t]) => ({ path: p, bytes: Buffer.from(t) }))];
const good = c => filesFor(c, Object.fromEntries(c.outputs.map(o => [o.name, o.text])));
const grade = (c, files) => gradeWorkspace({ inputs: { 'input.json': Buffer.from(c.fixture) }, outputs: c.outputs, files, outsideWrites: false });
const differs = (a, b) => Object.keys(a).some(k => a[k] !== b[k]);
export function oneDigitOff(text) {
  const i = text.search(/\d(?!.*\d)/s);
  return i < 0 ? text + 'x\n' : text.slice(0, i) + ((Number(text[i]) + 1) % 10) + text.slice(i + 1);
}

export function registerBatchTests(batch) {
  const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, makeCase, wrongReadings, nearMisses } = batch;
  const cases = new Map();
  const caseFor = (t, seed) => { const k = `${t.id}\0${seed}`; if (!cases.has(k)) cases.set(k, makeCase(t, seed)); return cases.get(k); };

  test(`batch ${BATCH}: study tasks with unique ids and families, none reused from the main or pilot tasks`, () => {
    assert.ok(TASKS.length > 0);
    assert.equal(new Set(TASK_IDS).size, TASKS.length);
    assert.equal(new Set(TASKS.map(t => t.family)).size, TASKS.length, 'one family per task');
    assert.ok(TOPIC_WORDS.length > 0);
    for (const t of TASKS) {
      assert.equal(t.split, 'study', t.id);
      assert.ok(!MAIN_IDS.includes(t.id) && !PILOT_IDS.includes(t.id), t.id);
      const [lo, hi] = CONVENTION_RANGE[t.style];
      assert.ok(t.conventions.length >= lo && t.conventions.length <= hi, `${t.id}: ${t.conventions.length} conventions for style ${t.style}`);
      for (const c of t.conventions) assert.ok(c.id && c.rule && c.wrongReadings.length > 0, `${t.id}: ${c.id}`);
    }
    assert.equal(nearMisses().length, 2 * TASKS.length);
  });

  for (const t of TASKS) {
    if (t.style === 'examples') {
      const intro = t.description.slice(0, t.description.indexOf('Example 1'));
      test(`${t.id}: three worked examples, shown with their exact files, and an intro that states no rules`, () => {
        assert.equal(t.examples.length, 3);
        for (const input of t.examples) {
          assert.ok(t.description.includes(JSON.stringify(input, null, 2)), 'example input missing from the brief');
          for (const text of Object.values(t.solve(input))) assert.ok(t.description.includes(text.trimEnd()), 'example output missing from the brief');
        }
        // camelCase input keys (lastWatered) are names, not rule hints.
        assert.doesNotMatch(intro.replace(/\b[a-z]+[A-Z]\w*/g, ''), INTRO_RULE_WORDS);
        for (const o of t.outputs) assert.ok(intro.includes(o.name), o.name);
      });
      for (const w of wrongReadings(t)) {
        test(`${t.id}: wrong reading of ${w.convention} (${w.name}) contradicts a worked example`, () => {
          assert.ok(t.examples.some(input => differs(t.solve(input), t.solve(input, w.wrong))), 'no worked example rules it out');
        });
      }
    }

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
      assert.doesNotMatch(c.prompt.replace(/[\w-]+\.(json|csv|md)/g, ''), REQUEST_RULE_WORDS);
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
      test(`${t.id}: wrong reading of ${w.convention} (${w.name}) fails all ${SEEDS.length} cases`, () => {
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
      for (const n of t.nearMisses) for (const o of t.outputs) assert.ok(!n.prompt.includes(o.name), `near miss names ${o.name}`);
    });

    test(`${t.id}: ideal skill has name and description frontmatter only and works by instructions alone`, () => {
      const text = fs.readFileSync(path.join(IDEAL_SKILLS_DIR, t.id, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
      const m = text.match(/^---\n([\s\S]*?)\n---\n/);
      assert.ok(m, 'frontmatter');
      assert.deepEqual(m[1].split('\n').map(l => l.split(':')[0]), ['name', 'description']);
      assert.match(m[1], new RegExp(`^name: ${t.id}$`, 'm'));
      for (const o of t.outputs) assert.ok(text.includes(o.name), o.name);
      assert.doesNotMatch(text, /write (a |an )?(short |small )?(script|program)|python|javascript|\bnode\b|floor\(|ceil\(/i);
    });
  }

  test(`batch ${BATCH} freshness: no duplicates of anything earlier or of other batches, little shared wording, no reused topics`, async () => {
    const r = await studyFreshnessReport({ batch: BATCH, seeds: 20 });
    assert.equal(r.duplicateCheck, 'passed');
    assert.equal(r.fingerprintClashes, 0);
    assert.deepEqual(r.topicHits, []);
    assert.deepEqual(r.ownTopicElsewhere, []);
    for (const w of r.wording) assert.ok(w.sharedPhrases < 0.15, `${w.source} shares ${w.sharedPhrases} with ${w.closest}`);
  });
}
