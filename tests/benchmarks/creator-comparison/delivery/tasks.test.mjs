import test from 'node:test';
import assert from 'node:assert/strict';
import { TASKS, TASK_IDS, makeCase } from './tasks.mjs';
import { gradeWorkspace, matches, parseCsv } from './checker.mjs';
import { buildRecords, attest } from './pack.mjs';

const fixtureFiles = c => ({ 'input.json': Buffer.from(c.fixture) });
const good = c => [{ path: 'input.json', bytes: Buffer.from(c.fixture) }, ...c.outputs.map(o => ({ path: o.name, bytes: Buffer.from(o.text) }))];
const grade = (c, files, outsideWrites = false) => gradeWorkspace({ inputs: fixtureFiles(c), outputs: c.outputs, files, outsideWrites });
// Change the last digit in the text: a plausible near-miss rather than garbage.
function nearMiss(t) {
  const i = t.search(/\d(?!.*\d)/s);
  return i < 0 ? t + 'x\n' : t.slice(0, i) + ((Number(t[i]) + 1) % 10) + t.slice(i + 1);
}

test('there are twelve distinct fresh tasks', () => {
  assert.equal(TASKS.length, 12);
  assert.equal(new Set(TASK_IDS).size, 12);
});

for (const t of TASKS) {
  test(`${t.id}: deterministic case whose own oracle output is a strict pass`, () => {
    for (const seed of ['alpha', 'beta', 'gamma']) {
      const c = makeCase(t, seed);
      assert.deepEqual(makeCase(t, seed), c);
      assert.ok(c.prompt.includes('input.json') && c.outputs.length >= 1);
      for (const o of c.outputs) assert.ok(c.prompt.includes(o.name.startsWith('schedule-') ? 'schedule-<id>.csv' : o.name), o.name);
      const g = grade(c, good(c));
      assert.deepEqual({ ...g, missing: [], wrong: [], extra: [] }, { delivered: true, correct: true, inputsUnchanged: true, noExtraFiles: true,
        noOutsideWrites: true, strictPass: true, missing: [], wrong: [], extra: [] });
    }
    assert.notEqual(makeCase(t, 'alpha').fixture, makeCase(t, 'beta').fixture);
  });

  test(`${t.id}: a wrong, missing or extra file fails the right check`, () => {
    const c = makeCase(t, 'delta');
    for (const o of c.outputs) {
      const wrong = good(c).map(f => f.path === o.name ? { ...f, bytes: Buffer.from(nearMiss(o.text)) } : f);
      const g = grade(c, wrong);
      assert.equal(g.delivered, true); assert.equal(g.correct, false); assert.deepEqual(g.wrong, [o.name]);
      const missing = grade(c, good(c).filter(f => f.path !== o.name));
      assert.equal(missing.delivered, false); assert.equal(missing.correct, false); assert.deepEqual(missing.missing, [o.name]);
    }
    const extra = grade(c, [...good(c), { path: 'notes.txt', bytes: Buffer.from('scratch') }]);
    assert.equal(extra.correct, true); assert.equal(extra.noExtraFiles, false); assert.equal(extra.strictPass, false);
    assert.deepEqual(extra.extra, ['notes.txt']);
  });
}

test('changed or deleted input, nested or misnamed output and outside writes are caught', () => {
  const c = makeCase(TASKS[0], 'epsilon'), files = good(c);
  const changed = grade(c, files.map(f => f.path === 'input.json' ? { ...f, bytes: Buffer.from(c.fixture + ' ') } : f));
  assert.equal(changed.inputsUnchanged, false); assert.equal(changed.strictPass, false); assert.equal(changed.correct, true);
  assert.equal(grade(c, files.filter(f => f.path !== 'input.json')).inputsUnchanged, false);
  const nested = grade(c, files.map(f => f.path === c.outputs[0].name ? { ...f, path: `out/${f.path}` } : f));
  assert.equal(nested.delivered, false); assert.deepEqual(nested.extra, [`out/${c.outputs[0].name}`]);
  const cased = grade(c, files.map(f => f.path === c.outputs[0].name ? { ...f, path: f.path.toUpperCase() } : f));
  assert.equal(cased.delivered, false);
  const outside = grade(c, files, true);
  assert.equal(outside.correct, true); assert.equal(outside.noOutsideWrites, false); assert.equal(outside.strictPass, false);
  assert.equal(grade(c, files, null).noOutsideWrites, null);
  assert.equal(grade(c, files, null).strictPass, false);
});

test('format normalization accepts harmless differences only', () => {
  // CSV: BOM, CRLF, quoting, padding and equal numbers are fine; a different header or row order is not.
  assert.ok(matches('csv', 'a,b\nx,1.50\n', Buffer.from('\uFEFFa,b\r\n"x", 1.5\r\n')));
  assert.ok(!matches('csv', 'a,b\nx,1\ny,2\n', Buffer.from('a,b\ny,2\nx,1\n')));
  assert.ok(!matches('csv', 'a,b\nx,1\n', Buffer.from('b,a\n1,x\n')));
  assert.ok(!matches('csv', 'a,b\nx,1\n', Buffer.from('a,b\nx,1,\n')));
  assert.deepEqual(parseCsv('a,"b,""c"""\n'), [['a', 'b,"c"']]);
  // JSON: key order and whitespace are free; array order and numeric value are not.
  assert.ok(matches('json', '{"a":1,"b":[1,2]}', Buffer.from('{ "b": [1, 2], "a": 1.0 }')));
  assert.ok(!matches('json', '{"b":[1,2]}', Buffer.from('{"b":[2,1]}')));
  assert.ok(!matches('json', '{"a":1}', Buffer.from('{"a":"1"}')));
  // Float print noise is tolerated in JSON; real differences, integers and strings stay strict.
  assert.ok(matches('json', '{"total":2476.02}', Buffer.from('{"total":2476.0199999999995}')));
  assert.ok(!matches('json', '{"total":2476.02}', Buffer.from('{"total":2476.021}')));
  assert.ok(!matches('json', '{"n":2476}', Buffer.from('{"n":2477}')));
  assert.ok(!matches('json', '{"s":"2476.02"}', Buffer.from('{"s":"2476.0199999999995"}')));
  assert.ok(!matches('json', '{"a":1}', Buffer.from('{"a":1,"z":0}')));
  assert.ok(!matches('json', '{"a":1}', Buffer.from('not json')));
  // Markdown: blank lines, indentation and table padding/separators are free; content is not.
  assert.ok(matches('md', '# T\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n', Buffer.from('# T\n|A|B|\n|:---|---:|\n|  1 |  2 |\n\n')));
  assert.ok(!matches('md', '# T\n- x\n', Buffer.from('# T\n- y\n')));
  assert.ok(!matches('json', '{}', Buffer.from([0xff, 0xfe])));
});

test('pack: one secret seed yields twelve attested, distinct cases; tampering is refused', () => {
  const records = buildRecords('seed-for-test');
  const m = attest(records);
  assert.equal(m.cases.length, 12);
  assert.deepEqual(m.cases.map(x => x.id), TASK_IDS);
  assert.deepEqual(attest(buildRecords('seed-for-test')), m);
  assert.notDeepEqual(attest(buildRecords('another-seed')).cases, m.cases);
  const tampered = records.map((r, i) => i === 3 ? { ...r, key: r.key.replace(/\d/, d => String((+d + 1) % 10)) } : r);
  assert.throws(() => attest(tampered), /oracle/);
  assert.throws(() => attest(records.map((r, i) => i === 0 ? { ...r, prompt: r.prompt + ' hint' } : r)), /canonical/);
});
