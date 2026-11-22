import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { attest, checkKey, makeCases, markerProtocol, protocol, run } from './pack.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const files = { 'signal-debounce': 'signals.json', 'seat-rotation': 'seats.json', 'folder-rollup': 'folders.json' };
const json = v => JSON.stringify(v, null, 2) + '\n';
const sha = v => createHash('sha256').update(v).digest('hex');
const pub = name => fs.readFileSync(path.join(here, name));

// Hand-worked toy inputs, not generated cases or snapshots of a pack.
test('lamps cancel a burst independently and switch at the confirming global step', () => {
  const samples = [['pip', true], ['wisp', true], ['pip', false], ['wisp', true], ['pip', true],
    ['wisp', true], ['pip', true], ['wisp', false], ['wisp', false]].map(([lamp, lit]) => ({ lamp, lit }));
  const check = answer => checkKey('signal-debounce', { threshold: 2, samples }, json(answer));
  const good = [{ step: 4, lamp: 'wisp', lit: true }, { step: 7, lamp: 'pip', lit: true },
    { step: 9, lamp: 'wisp', lit: false }];
  check(good);
  assert.throws(() => check([good[0], { ...good[1], step: 5 }, good[2]])); // Counted a cancelled sample.
});

test('backward laps move the current occupants; swapping the circles is not equivalent', () => {
  const guests = ['mip', 'tav', 'zel', 'wex'];
  const input = { guests, moves: [{ seats: [3, 1, 4], steps: -4 }, { seats: [2, 3], steps: 1 }] };
  const check = places => checkKey('seat-rotation', input, json(guests.map((guest, i) => ({ guest, seat: places[i] }))));
  check([2, 3, 4, 1]);
  assert.throws(() => check([3, 4, 2, 1])); // Applying the moves in reverse order.
});

test('a separate folder retains its own subtree but contributes nothing to its parent', () => {
  const folder = (id, parent, slips, separate = false) => ({ id, parent, slips, separate });
  const input = { folders: [folder('pip', 'moss', 1), folder('veil', 'arch', 4), folder('cove', null, 2),
    folder('moss', 'cove', 2), folder('arch', 'cove', 3, true)] };
  const check = rootTotal => checkKey('folder-rollup', input, json([['arch', 7], ['cove', rootTotal],
    ['moss', 3], ['pip', 1], ['veil', 4]].map(([folder, total]) => ({ folder, total }))));
  check(5);
  assert.throws(() => check(12)); // Counted the separate branch twice.
  input.folders.push(folder('loop', 'loop', 0));
  assert.throws(() => check(5)); // Even a disconnected cycle with no slips is invalid.
});

test('nine fresh, ordered, root-file cases commit only their hashes; public text and private bytes differ', () => {
  const rules = protocol(), briefs = JSON.parse(pub('briefs.json'));
  const crlf = name => Buffer.from('\uFEFF' + pub(name).toString().replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n'));
  assert.deepEqual(protocol(crlf), rules);
  assert.equal(rules.briefsSha256, sha(json(briefs)));
  assert.equal(rules.graderSha256, sha(pub('pack.mjs').toString().replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')));
  assert.throws(() => protocol(name => name === '../pack.mjs' ? Buffer.from('changed') : pub(name)));
  const records = makeCases(), marker = attest(records, rules), other = attest(makeCases(), rules);
  assert.deepEqual(Object.keys(marker), ['version', 'briefsSha256', 'graderSha256', 'cases']);
  assert.equal(marker.version, 1);
  assert.deepEqual(records.map(r => r.id), Object.keys(files).flatMap(id => ['dev', 'a', 'b'].map(r => `${id}-${r}`)));
  assert.deepEqual(marker.cases, records.map(({ id, prompt, fixture, key }) =>
    ({ id, promptSha256: sha(prompt), fixtureSha256: sha(fixture), answerSha256: sha(key) })));
  for (const { id, description } of briefs) {
    assert.ok(description.includes(`${files[id]} beside input.json at the workspace root`));
    for (const r of records.filter(r => r.id.startsWith(id))) {
      assert.ok(r.prompt.includes('input.json at the workspace root') && r.prompt.includes(files[id]));
    }
  }
  for (const k of ['promptSha256', 'fixtureSha256', 'answerSha256']) {
    assert.equal(new Set([...marker.cases, ...other.cases].map(row => row[k])).size, 18);
  }
  const raw = json(marker);
  assert.deepEqual(attest(records, rules, Buffer.from(raw)), marker);
  for (const changed of [raw.replaceAll('\n', '\r\n'), '\uFEFF' + raw, JSON.stringify(marker),
    raw.replace('"version": 1,', '"version": 0,\n  "version": 1,'), json(other)]) {
    assert.throws(() => attest(records, rules, Buffer.from(changed)));
  }
  for (const key of ['prompt', 'key', 'fixture']) {
    const changed = records.map((r, i) => i ? r : { ...r, [key]: r[key] + ' ' });
    assert.throws(() => attest(changed, rules, Buffer.from(raw)));
  }
});

test('relabeling clean data with the right key and final wording cannot substitute for a reasoning scenario', () => {
  const records = makeCases(), rules = protocol();
  for (const [id, simplify] of [
    ['signal-debounce-a', i => {
      const { lamp } = i.samples[0];
      return [{ threshold: 1, samples: [{ lamp, lit: true }] }, [{ step: 1, lamp, lit: true }]];
    }],
    ['seat-rotation-b', ({ guests }) => [{ guests, moves: [{ seats: [1, 2], steps: 0 }] },
      guests.map((guest, i) => ({ guest, seat: i + 1 }))]],
    ['folder-rollup-b', i => {
      const { id } = i.folders.find(f => f.parent === null);
      return [{ folders: [{ id, parent: null, slips: 7, separate: false }] }, [{ folder: id, total: 7 }]];
    }]
  ]) {
    const changed = records.map(r => {
      if (r.id !== id) return r;
      const [input, answer] = simplify(JSON.parse(r.fixture));
      checkKey(id.slice(0, -2), input, json(answer));
      return { ...r, fixture: json(input), key: json(answer) };
    });
    assert.throws(() => attest(changed, rules));
  }
});

test('distinct witnessed traces with the same normalized answer still fail the joint audit', () => {
  const rules = protocol(), records = makeCases();
  const change = (r, id) => {
    if (r.id !== `signal-debounce-${id}`) return r;
    const input = JSON.parse(r.fixture), { lamp } = input.samples[0];
    const peer = input.samples.find(s => s.lamp !== lamp)?.lamp;
    const on = { lamp, lit: true }, off = { lamp, lit: false };
    input.threshold = 2;
    input.samples = [...Array(6).fill(off), ...(id === 'a' ? [on, off, on, on] : [off, on, { lamp: peer, lit: false }, on])];
    return { ...r, fixture: json(input), key: json([{ step: 10, lamp, lit: true }]) };
  };
  for (const id of ['a', 'b']) attest(records.map(r => change(r, id)), rules);
  assert.throws(() => attest(records.map(r => change(change(r, 'a'), 'b')), rules));
});

test('only the frozen marker selects the original grader; fresh packs commit the measured live grader', () => {
  const { published, uncapped } = JSON.parse(pub('pack-versions.json'));
  const records = makeCases(), live = protocol(), current = attest(records, live), bytes = Buffer.from(json(current));
  assert.equal(current.graderSha256, uncapped.graderSha256);
  assert.notEqual(current.graderSha256, published.graderSha256);
  assert.deepEqual(attest(records, markerProtocol(sha(bytes)), bytes), current);

  // Exercise the trusted selector and canonical attestation separately, without the private published cases.
  const historical = markerProtocol(published.markerSha256), old = { ...current, graderSha256: published.graderSha256 };
  const oldBytes = Buffer.from(json(old));
  assert.deepEqual(attest(records, historical, oldBytes), old);
  assert.throws(() => attest(records, markerProtocol(sha(oldBytes)), oldBytes)); // Not THE published marker.
  assert.throws(() => attest(records, historical, bytes));
  const changed = records.map((r, i) => i ? r : { ...r, key: json([]) });
  old.cases[0].answerSha256 = sha(changed[0].key);
  assert.throws(() => attest(changed, historical, Buffer.from(json(old)))); // A matching hash is not a valid key.
});

test('release drift fails closed, even a re-pinned change to original grading logic', () => {
  const versions = 'pack-versions.json', release = JSON.parse(pub(versions)), frozen = release.published.markerSha256;
  const reader = changes => name => Object.hasOwn(changes, name) ? Buffer.from(changes[name]) : pub(name);
  for (const digest of [null, frozen]) {
    for (const name of ['pack.mjs', '../claude-native.mjs', '../pack.mjs']) {
      assert.throws(() => markerProtocol(digest, reader({ [name]: pub(name) + '\n' })));
    }
    const changed = { ...release, published: { ...release.published, markerSha256: '0'.repeat(64) } };
    assert.throws(() => markerProtocol(digest, reader({ [versions]: json(changed) })));
  }
  const source = pub('pack.mjs').toString().replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const drift = source.replace('answerSha256: sha(key)', 'answerSha256: sha(prompt)');
  const repinned = { ...release, uncapped: { ...release.uncapped, graderSha256: sha(drift) } };
  const changedSource = reader({ 'pack.mjs': drift, [versions]: json(repinned) });
  assert.throws(() => protocol(changedSource));
  assert.throws(() => markerProtocol(frozen, changedSource));
});

function cli(args, status = 0) {
  const child = spawnSync(process.execPath, [path.join(here, 'pack.mjs'), ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 64 * 1024
  });
  assert.ok(child.status === status && !child.error && !child.stderr, 'unexpected CLI exit');
  return JSON.parse(child.stdout);
}
test('refuse checkout writes, unbound grades, development and non-plan slot IDs', t => {
  const mkdir = t.mock.method(fs, 'mkdirSync', () => { throw Error('unexpected write'); });
  assert.throws(() => run(['prepare', path.join(here, 'not-custody')]));
  assert.equal(mkdir.mock.callCount(), 0);
  assert.deepEqual(cli(['verify', here], 1), { status: 'invalid' });
  const empty = { status: 'grader-error', delivery: null, correctness: null, slotId: null,
    commitmentDigest: null, fixtureSha256: null, artifactSha256: null };
  for (const id of ['signal-debounce-a', 'dev:signal-debounce-dev', 'final:signal-debounce-dev:copilot:none',
    'final:seat-rotation-b:unknown:none', 'final:folder-rollup-a:claude:other']) {
    assert.deepEqual(run(['grade', here, '0'.repeat(64), id, here]), empty);
  }
  const slotId = 'final:folder-rollup-b:claude:anthropic';
  assert.deepEqual(cli(['grade', here, 'not-a-pin', slotId, here], 1), { ...empty, slotId });
});

// Opt in only with a newly provisioned, empty, operator-private TEST parent.
// Never discover/reuse a study pack or relax its guards to run the test.
const testParent = process.env.CREATOR_FOLLOWUP_PACK_TEST_PARENT;
test('disposable CLI pack: seal → verify → grade exact root artifact → reject changed case, key or marker',
  { skip: !testParent && 'requires CREATOR_FOLLOWUP_PACK_TEST_PARENT (empty, private, test-only)' }, t => {
  const pack = path.join(testParent, 'disposable-followup-pack'), marker = cli(['prepare', pack]);
  const clean = p => t.after(() => fs.rmSync(p, { recursive: true, force: true }));
  clean(pack);
  const file = path.join(pack, 'commitment.json'), bytes = fs.readFileSync(file), pin = sha(bytes);
  assert.ok(bytes.equals(Buffer.from(json(marker))));
  assert.deepEqual(cli(['verify', pack]), marker);
  assert.deepEqual(cli(['prepare', pack], 1), { status: 'invalid' });
  for (const [brief, name] of Object.entries(files)) {
    const id = brief + '-a', slotId = `final:${id}:copilot:none`, root = path.join(testParent, slotId.replaceAll(':', '_'));
    fs.mkdirSync(root, { mode: 0o700 }); clean(root);
    const args = ['grade', pack, pin, slotId, root], artifact = path.join(root, name);
    const key = JSON.parse(fs.readFileSync(path.join(pack, 'keys', id + '.json')));
    const fixture = fs.readFileSync(path.join(pack, 'final', id, 'input.json'));
    const data = json(key.map(row => Object.fromEntries(Object.entries(row).reverse())));
    const put = (p, value) => fs.writeFileSync(p, value, { mode: 0o600 });
    const sub = path.join(root, 'outputs'); fs.mkdirSync(sub, { mode: 0o700 }); put(path.join(sub, name), data);
    assert.equal(run(args).status, 'missing'); // A nested answer is not a root answer.
    put(path.join(root, 'input.json'), fixture);
    put(artifact, data);
    assert.deepEqual(cli(args), { delivery: true, correctness: true, status: 'pass', slotId,
      commitmentDigest: pin, fixtureSha256: sha(fixture), artifactSha256: sha(data) });
    put(artifact, json([...key].reverse())); assert.equal(run(args).status, 'incorrect');
    put(artifact, Buffer.alloc(65537)); assert.equal(run(args).status, 'unsafe');
    put(path.join(root, 'input.json'), '{}'); assert.equal(run(args).status, 'grader-error');
    assert.equal(run([...args.slice(0, -1), sub]).status, 'grader-error');
    assert.equal(run(['grade', pack, '0'.repeat(64), slotId, root]).commitmentDigest, null);
  }
  const unrelated = path.join(pack, 'development', 'seat-rotation-dev', 'prompt.txt');
  const saved = fs.readFileSync(unrelated); fs.appendFileSync(unrelated, ' ');
  assert.deepEqual(cli(['verify', pack], 1), { status: 'invalid' }); fs.writeFileSync(unrelated, saved);
  const extra = path.join(pack, 'final', 'folder-rollup-b', 'unexpected.json'); fs.writeFileSync(extra, '{}');
  assert.throws(() => run(['verify', pack])); fs.unlinkSync(extra);
  fs.writeFileSync(file, json(marker).replaceAll('\n', '\r\n'));
  assert.throws(() => run(['verify', pack])); fs.writeFileSync(file, bytes);
  const wrong = json([]), row = marker.cases[0];
  fs.writeFileSync(path.join(pack, 'keys', row.id + '.json'), wrong);
  row.answerSha256 = sha(wrong); fs.writeFileSync(file, json(marker));
  assert.deepEqual(cli(['verify', pack], 1), { status: 'invalid' }); // Even with a recomputed marker.
});
