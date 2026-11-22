import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { attest, auditDistinct, bibliography, calendar, gradeFile, makeCases, protocol, recipe, run } from './pack.mjs';
import { plan, report } from './study.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const filenames = { 'recipe-scale': 'recipe.json', 'calendar-conflicts': 'conflicts.json', 'bibliography-index': 'bibliography.json' };
const pass = { delivery: true, correctness: true, status: 'pass' };
const wrong = { delivery: true, correctness: false, status: 'incorrect' };
const missing = { delivery: false, correctness: false, status: 'missing' };
const unsafe = { delivery: false, correctness: false, status: 'unsafe' };
const error = { delivery: null, correctness: null, status: 'grader-error' };
const unbound = { commitmentDigest: null, fixtureSha256: null, artifactSha256: null };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const readPublic = manifest => name => name === 'commitment.json' ? manifest : fs.readFileSync(path.join(here, name));
function cli(args, exit = 0) {
  const child = spawnSync(process.execPath, [path.join(here, 'pack.mjs'), ...args],
    { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024, windowsHide: true,
      env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {} });
  assert.ok(child.status === exit && !child.error && !child.stderr, 'unexpected CLI exit');
  return JSON.parse(child.stdout);
}

// Small hand-calculated unit vectors, not development/final cases or snapshots of one.
test('recipe oracle combines before rounding and apportions even a sub-pan gram total', () => {
  const ingredients = [{ name: 'rye', quantity: 1, unit: 'kg' }, { name: 'salt', quantity: 1, unit: 'g' },
    { name: 'rye', quantity: 1, unit: 'g' }];
  const { answer } = recipe({ card: 'selected', cards: [{ id: 'selected', yield: 3, ingredients }], servings: 1, pans: 3 });
  assert.deepEqual(answer, [{ ingredient: 'rye', gramsByPan: [112, 111, 111] }, { ingredient: 'salt', gramsByPan: [1, 0, 0] }]);
});

test('calendar oracle intersects repeated half-open intervals with the room and window', () => {
  const event = (id, start, end, room = 'main') => ({ id, start, end, room, every: 0, count: 1 });
  const events = [{ ...event('z', 1, 5), count: 3, every: 5 }, event('a', 5, 14), event('x', 10, 11),
    event('other', 6, 12, 'side')];
  assert.deepEqual(calendar({ room: 'main', from: 7, to: 12, events }).answer, [
    { from: 7, to: 10, ids: ['a', 'z'] }, { from: 10, to: 11, ids: ['a', 'x'] }, { from: 11, to: 12, ids: ['a', 'z'] }
  ]);
});

test('calendar intersections tied on both clipped endpoints compare both IDs', () => {
  const events = ['z', 'm', 'a'].map((id, i) => ({ id, room: 'lab', start: i, end: 9 - i, count: 1, every: 0 }));
  assert.deepEqual(calendar({ room: 'lab', from: 3, to: 5, events }).answer, [
    { from: 3, to: 5, ids: ['a', 'm'] }, { from: 3, to: 5, ids: ['a', 'z'] }, { from: 3, to: 5, ids: ['m', 'z'] }
  ]);
});

test('bibliography resolves chains, orders years before titles and breaks cited-only label ties', () => {
  const record = (key, title, year = 2001) => ({ key, author: 'lee', year, title });
  const input = { section: 'body', sections: [{ id: 'body', cites: ['old', 'c', 'a', 'c', 'orphan', 'b', 'later'] }],
    aliases: [{ from: 'old', to: 'mid' }, { from: 'mid', to: 'a' }],
    records: [record('later', 'aaa', 2002), record('c', 'same'), record('b', 'same'), record('unused', 'aaa'), record('a', 'zzz')] };
  assert.deepEqual(bibliography(input).answer, [
    { key: 'b', label: 'lee 2001a', count: 1 }, { key: 'c', label: 'lee 2001b', count: 2 },
    { key: 'a', label: 'lee 2001c', count: 2 }, { key: 'later', label: 'lee 2002', count: 1 }
  ]);
  input.aliases[1].to = 'old';
  assert.throws(() => bibliography(input));
});

function publicOnly(commitment) {
  assert.deepEqual(Object.keys(commitment).sort(), ['briefsSha256', 'cases', 'graderSha256', 'version']);
  const digest = /^[a-f0-9]{64}$/;
  assert.ok(digest.test(commitment.briefsSha256) && digest.test(commitment.graderSha256));
  assert.deepEqual(commitment.cases.map(c => c.id), Object.keys(filenames).flatMap(b => ['dev', 'a', 'b'].map(r => `${b}-${r}`)));
  for (const c of commitment.cases) {
    assert.deepEqual(Object.keys(c).sort(), ['answerSha256', 'fixtureSha256', 'id', 'promptSha256']);
    assert.ok([c.promptSha256, c.fixtureSha256, c.answerSha256].every(x => digest.test(x)));
  }
}

test('independent cases have short workspace-root requests; relabeling or changing a key fails the audit', () => {
  const rules = protocol(), records = makeCases();
  const first = attest(records, rules), second = attest(makeCases(), rules);
  publicOnly(first);
  for (const { id, prompt } of records) {
    const b = rules.briefs.find(b => id.startsWith(b.id));
    assert.ok(b.description.includes(`${filenames[b.id]} beside input.json at the workspace root`));
    assert.ok(prompt.includes(filenames[b.id]) && prompt.includes('input.json at the workspace root') && prompt.includes('JSON array'));
    assert.ok(!prompt.includes(b.description) && !prompt.includes('subdirectory'));
  }
  for (const field of ['fixtureSha256', 'promptSha256', 'answerSha256']) {
    assert.equal(new Set([...first.cases, ...second.cases].map(c => c[field])).size, 18);
  }
  const replaced = [...records];
  replaced[1] = { ...records[0], id: records[1].id };
  assert.throws(() => attest(replaced, rules));
  replaced[1] = { ...records[1], key: '[]' };
  assert.throws(() => attest(replaced, rules));
  replaced[1] = { ...records[1], prompt: records[2].prompt };
  assert.throws(() => attest(replaced, rules));
});

test('verified bytes are canonical; public checker and brief pins agree with BOM and CRLF study inputs', () => {
  const records = makeCases(), rules = protocol(), commitment = attest(records, rules);
  const canonical = Buffer.from(json(commitment));
  assert.deepEqual(attest(records, rules, canonical), commitment);
  for (const altered of [JSON.stringify(commitment), '\uFEFF' + json(commitment), json(commitment).replace(/\n/g, '\r\n'),
    json(commitment).replace('"version": 1,', '"version": 1,\n  "version": 1,')]) {
    assert.throws(() => attest(records, rules, Buffer.from(altered)));
  }
  const read = name => name === 'commitment.json' ? canonical :
    Buffer.from('\uFEFF' + readPublic(null)(name).toString().replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n'));
  const p = plan(sha(canonical), read);
  assert.deepEqual(protocol(read), rules);
  assert.equal(p.inputs['briefs.json'], rules.briefsSha256);
  assert.equal(p.inputs['pack.mjs'], rules.graderSha256);
  assert.equal(p.inputs.commitmentDigest, sha(canonical));
});

test('cosmetic changes to prompts or answer keys do not establish independence', () => {
  const a = 'x-' + '0'.repeat(24), b = 'x-' + 'f'.repeat(24);
  assert.throws(() => auditDistinct([`Take 2 of ${a}.`, `TAKE 5 of ${b}!`], [[1], [2]]));
  assert.throws(() => auditDistinct(['take both', 'take neither'],
    [[{ id: a, count: 2 }], [{ count: 2, id: b }]]));
});

test('a recomputed key cannot hide the loss of an ordering trap', () => {
  const rules = protocol(), records = makeCases();
  for (const [id, solve, simplify] of [
    ['bibliography-index-b', bibliography, f => { for (const r of f.records) r.year = 2000; }],
    ['calendar-conflicts-b', calendar, f => { f.events = ['a', 'b'].map(id =>
      ({ id, room: f.room, start: f.from - 1, end: f.to + 1, count: 1, every: 0 })); }]
  ]) {
    const r = records.find(r => r.id === id), input = JSON.parse(r.fixture);
    simplify(input);
    const changed = { ...r, fixture: json(input), key: json(solve(input).answer) };
    assert.throws(() => attest(records.map(row => row === r ? changed : row), rules));
  }
});

test('delivery reads an exact ordinary file; object order is immaterial, array order is not', () => {
  const { briefs } = protocol();
  const digest = name => sha(readPublic(null)(name));
  assert.deepEqual(gradeFile(here, 'briefs.json', briefs.map(b => ({ description: b.description, id: b.id }))),
    { ...pass, artifactSha256: digest('briefs.json') });
  assert.deepEqual(gradeFile(here, 'briefs.json', [...briefs].reverse()), { ...wrong, artifactSha256: digest('briefs.json') });
  assert.deepEqual(gradeFile(here, 'BRIEFS.JSON', briefs), { ...missing, artifactSha256: null });
  assert.deepEqual(gradeFile(here, 'pack.mjs', briefs), { ...wrong, artifactSha256: digest('pack.mjs') });
  assert.throws(() => gradeFile(path.join(here, 'absent-collection'), 'briefs.json', briefs));
});

test('prepare refuses checkout writes; grade refuses missing pins, legacy or unrecognized slot IDs', t => {
  const mkdir = t.mock.method(fs, 'mkdirSync', () => { throw new Error('unexpected write'); });
  assert.throws(() => run(['prepare', path.join(here, 'must-not-create')]));
  assert.equal(mkdir.mock.callCount(), 0);
  assert.deepEqual(cli(['grade', here, '../unknown', here], 1), { ...error, ...unbound, slotId: null });
  for (const id of ['recipe-scale-a', 'final:recipe-scale-dev:claude:none', 'dev:recipe-scale-b',
    'final:recipe-scale-a:other:none', 'final:recipe-scale-a:copilot:other', 'final:../unknown:claude:none']) {
    assert.deepEqual(run(['grade', here, '0'.repeat(64), id, here]), { ...error, ...unbound, slotId: null });
  }
});

// Opt in with an existing empty, user-private *test-only* parent. Never discover a
// production custody location, modify ACLs, or weaken prepare's gate for the test.
const testParent = process.env.CREATOR_PACK_TEST_PARENT;
test('disposable pack → bound plan → six locks → sealed slot grades → normalized report',
  { skip: !testParent && 'requires a separately provisioned CREATOR_PACK_TEST_PARENT' }, t => {
  const pack = path.join(testParent, 'artificial-pack');
  const commitment = cli(['prepare', pack]);
  const remove = dir => fs.rmSync(dir, { recursive: true, force: true });
  t.after(() => remove(pack));
  const mkdir = dir => { fs.mkdirSync(dir, { mode: 0o700 }); return dir; };
  const stage = mkdir(path.join(testParent, 'test-collections'));
  t.after(() => remove(stage));
  const manifest = path.join(pack, 'commitment.json'), bytes = fs.readFileSync(manifest), archived = sha(bytes);
  publicOnly(commitment);
  assert.ok(bytes.equals(Buffer.from(json(commitment))));
  assert.deepEqual(cli(['prepare', pack], 1), { status: 'invalid' });
  assert.deepEqual(cli(['verify', pack]), commitment);

  const study = plan(archived, readPublic(bytes));
  assert.equal(study.binding, 'BOUND');
  assert.equal(study.inputs.commitmentDigest, archived);
  const envelope = rows => ({ schema: 1, planDigest: study.planDigest, rows });
  const drafts = study.rows.filter(s => s.phase === 'draft').map(s => ({
    slotId: s.slotId, status: 'frozen', candidateDigest: sha(`synthetic ${s.slotId}`), elapsedMs: null, cost: null
  }));
  assert.equal(drafts.length, 6);
  const { lockDigest } = report(study, [envelope(drafts)]);
  assert.match(lockDigest, /^[a-f0-9]{64}$/);

  const other = path.join(mkdir(path.join(stage, 'other-custody')), 'artificial-pack');
  cli(['prepare', other]);
  const otherDigest = sha(fs.readFileSync(path.join(other, 'commitment.json')));
  assert.notEqual(otherDigest, archived);
  const scenarios = [
    ['recipe-scale-a:copilot:skillforge', 'pass', pass], ['recipe-scale-a:copilot:anthropic', 'wrong order', wrong],
    ['bibliography-index-b:claude:anthropic', 'wrong destination', missing], ['calendar-conflicts-a:claude:none', 'empty', missing],
    ['calendar-conflicts-b:copilot:none', 'unsafe', unsafe], ['bibliography-index-a:copilot:skillforge', 'absent collection', error],
    ['recipe-scale-b:claude:skillforge', 'wrong pack', error]
  ];
  const finals = scenarios.map(([id]) => study.rows.find(s => s.slotId === `final:${id}`));
  const collection = s => path.join(stage, s.slotId.replaceAll(':', '_'));
  const rows = finals.map((s, i) => {
    const [, scenario, expected] = scenarios[i], root = collection(s), file = filenames[s.briefId];
    const source = scenario === 'wrong pack' ? other : pack;
    const args = ['grade', source, study.inputs.commitmentDigest, s.slotId, root];
    let artifactSha256 = null;
    if (scenario !== 'absent collection') mkdir(root);
    if (['pass', 'wrong order', 'wrong destination', 'wrong pack'].includes(scenario)) {
      const key = JSON.parse(fs.readFileSync(path.join(source, 'keys', `${s.caseId}.json`), 'utf8'));
      const data = json((scenario === 'wrong order' ? key.reverse() : key)
        .map(row => Object.fromEntries(Object.entries(row).reverse()))) + '\n';
      fs.writeFileSync(path.join(scenario === 'wrong destination' ? mkdir(path.join(root, 'outputs')) : root, file), data);
      if (['pass', 'wrong order'].includes(scenario)) artifactSha256 = sha(data);
    } else if (scenario === 'unsafe') fs.writeFileSync(path.join(root, file), Buffer.alloc(65537));
    if (source === other) assert.equal(run(['grade', other, otherDigest, s.slotId, root]).status, 'pass');
    const grade = cli(args, expected === error ? 1 : 0);
    const fixtureSha256 = sha(fs.readFileSync(path.join(pack, 'final', s.caseId, 'input.json')));
    assert.deepEqual(grade, { ...expected, slotId: s.slotId, ...(source === other ? unbound :
      { commitmentDigest: archived, fixtureSha256, artifactSha256 }) });
    const status = { pass: 'graded', incorrect: 'graded', missing: 'missing-output', unsafe: 'unsafe-output',
      'grader-error': 'infra-invalid' }[grade.status];
    return { slotId: grade.slotId, lockDigest, status, delivered: grade.delivery, correct: grade.correctness,
      reason: status === 'infra-invalid' ? (source === other ? 'checker' : 'collection') : null,
      selection: s.offering === 'none' ? null : 'unknown', elapsedMs: null, cost: null,
      candidateDigest: drafts.find(d => d.slotId === s.draftSlot)?.candidateDigest ?? null };
  });
  const result = report(study, [envelope(drafts), envelope(rows)]);
  assert.equal(result.lockDigest, lockDigest);
  assert.equal(result.counts.receipts, 13);
  assert.equal(result.validOnly.hosts.copilot.skillforgeMinusAnthropic.briefs[0].deltaPp, 100);
  const arms = result.arms.filter(a => a.phase === 'final'), sum = f => arms.reduce((n, a) => n + f(a), 0);
  assert.deepEqual([sum(a => a.eligible), sum(a => a.correctness.passed), sum(a => a.delivery.missing),
    sum(a => a.delivery.unsafe), sum(a => a.delivery.unknown)], [5, 1, 2, 1, 2]);

  const [{ slotId, caseId: id, briefId }] = finals, root = collection(finals[0]);
  const args = ['grade', pack, archived, slotId, root], file = path.join(root, filenames[briefId]);
  assert.equal(run([...args.slice(0, -1), collection(finals[1])]).status, 'grader-error');
  const open = fs.opendirSync;
  const denyRead = t.mock.method(fs, 'opendirSync', (dir, ...args) => {
    if (dir === path.resolve(root)) throw Object.assign(new Error(), { code: 'EACCES' });
    return open(dir, ...args);
  });
  try { assert.equal(run(args).status, 'grader-error'); } finally { denyRead.mock.restore(); }
  fs.writeFileSync(file, '{');
  assert.equal(run(args).status, 'incorrect');
  fs.unlinkSync(file);
  const key = path.join(pack, 'keys', id + '.json'), copy = path.join(stage, 'test-copy.json');
  fs.copyFileSync(key, copy); fs.linkSync(copy, file);
  assert.equal(run(args).status, 'unsafe');
  fs.unlinkSync(file);
  const alias = path.join(mkdir(path.join(stage, 'aliases')), path.basename(root));
  fs.symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(run([...args.slice(0, -1), alias]).status, 'grader-error');
  assert.deepEqual(cli(['prepare', path.join(alias, 'child')], 1), { status: 'invalid' });
  const foreignCheckout = mkdir(path.join(stage, 'foreign-checkout'));
  fs.writeFileSync(path.join(foreignCheckout, '.git'), 'gitdir: elsewhere');
  const empty = mkdir(path.join(foreignCheckout, 'empty'));
  assert.deepEqual(cli(['prepare', path.join(empty, 'child')], 1), { status: 'invalid' });
  assert.deepEqual(fs.readdirSync(empty), []);

  const duplicate = bytes.toString().replace('"version": 1,', '"version": 1,\n  "version": 1,');
  fs.writeFileSync(manifest, duplicate);
  assert.deepEqual(cli(['verify', pack], 1), { status: 'invalid' });
  assert.equal(run(['grade', pack, sha(duplicate), slotId, root]).status, 'grader-error');
  fs.writeFileSync(manifest, bytes);
  const caseDir = path.join(pack, 'final', id), extra = path.join(caseDir, 'unexpected.txt');
  fs.writeFileSync(extra, 'unlisted');
  assert.deepEqual(cli(['verify', pack], 1), { status: 'invalid' });
  fs.unlinkSync(extra);
  const fixture = path.join(caseDir, 'input.json'), original = fs.readFileSync(fixture);
  fs.appendFileSync(fixture, ' ');
  assert.deepEqual(cli(['verify', pack], 1), { status: 'invalid' });
  fs.writeFileSync(fixture, original);
  // Even a matching digest for a substituted key is not proof that the key is right.
  fs.writeFileSync(key, '[]');
  commitment.cases.find(c => c.id === id).answerSha256 = sha('[]');
  fs.writeFileSync(manifest, json(commitment));
  assert.deepEqual(cli(['verify', pack], 1), { status: 'invalid' });
  assert.deepEqual(cli(args, 1), { ...error, slotId, ...unbound });
});
