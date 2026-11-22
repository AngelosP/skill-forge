import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SOURCE_FILES, canonical, createRegistration, digest, manifestDigest, sha256 } from './protocol.mjs';
import { PUBLIC } from './storage.mjs';
import { authorBrief, checkRegistration, collectPins, resolveGit, writeRegistration } from './register.mjs';

const REVISION = '2dd6bcc0a4733ede749ff44362114a650b66c33a', TREE = '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8';
const PUBLIC_PATH = path.join('repo', 'tests', 'benchmarks', 'creator-validation');
const TRACKED = { 'SKILL.md': 'synthetic skill\n', 'references/notes.md': 'synthetic notes\n' };

// Synthetic repository, Anthropic checkout and dependency tree. Only the public commitment
// and snapshot records are copied. Git answers and the offering are faked: like the real
// offering, the fake reads only the names it is told to offer.
function fixture(t) {
  const root = path.join(fs.realpathSync.native(os.tmpdir()), `cv-register-${randomUUID()}`);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (relative, data) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    return file;
  };
  for (const name of SOURCE_FILES) put(path.join(PUBLIC_PATH, name), `synthetic ${name}\n`);
  for (const name of ['source-snapshots.json', 'commitment.json']) {
    fs.copyFileSync(path.join(PUBLIC, name), path.join(root, PUBLIC_PATH, name));
  }
  put(path.join(PUBLIC_PATH, 'calibration-results.json'), '{}\n');
  put(path.join('repo', 'tests', 'benchmarks', 'creator-comparison', 'followup', 'briefs.json'),
    JSON.stringify([{ id: 'seat-rotation', description: 'Synthetic seat rotation brief.' }]));
  const repo = path.join(root, 'anthropic-skills'), source = path.join('anthropic-skills', 'skills', 'skill-creator');
  for (const [name, text] of Object.entries(TRACKED)) put(path.join(source, name), text);
  put(path.join(source, '__pycache__', 'cache.pyc'), 'ignored');
  put(path.join('modules', '@github', 'copilot-sdk', 'package.json'), '{"version":"0.0.0-synthetic"}');
  const git = { head: REVISION, status: '' }, offered = { names: Object.keys(TRACKED) };
  const runGit = args => {
    assert.equal(args[1], repo);
    if (args[2] === 'status') return git.status;
    if (args[2] === 'ls-tree') return Object.keys(TRACKED).join('\0') + '\0';
    return args[3] === 'HEAD' ? `${git.head}\n` : `${TREE}\n`;
  };
  const offer = dir => {
    assert.equal(dir, path.join(repo, 'skills', 'skill-creator'));
    return Object.fromEntries(offered.names.map(name => [name, sha256(fs.readFileSync(path.join(dir, ...name.split('/'))))]));
  };
  const options = {
    repositoryRoot: path.join(root, 'repo'), anthropicRepo: repo, nodePath: process.execPath,
    runtimePath: put('copilot-runtime.exe', 'synthetic runtime'), nodeModulesRoot: path.join(root, 'modules'),
    runtimeVersion: '1.0.112', git: runGit, offer,
  };
  return { put, git, offered, source, options, publicDir: path.join(root, PUBLIC_PATH) };
}

test('author brief is the exact matched public seat-rotation packet and a safe single argument', () => {
  const briefs = JSON.parse(fs.readFileSync(new URL('../creator-comparison/followup/briefs.json', import.meta.url)));
  const { id, description } = briefs.find(brief => brief.id === 'seat-rotation');
  const brief = authorBrief();
  assert.equal(brief, `${description}\n\nDeliver one passive file-only Agent Skill named ${id}. Use SKILL.md and optional passive text references only. Do not include scripts, hooks, tool grants, external resources or evals. One draft only, with no follow-up questions or revisions.`);
  assert.equal(brief.includes('"'), false);
  assert.ok(brief.length <= 16000);
});

test('git resolves only from absolute PATH directories, skipping empty, current and relative entries', t => {
  const root = path.join(fs.realpathSync.native(os.tmpdir()), `cv-register-${randomUUID()}`);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const dir of ['relative', 'absolute']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, name), 'fake git');
  }
  const relative = path.relative(process.cwd(), path.join(root, 'relative'));
  assert.ok(!path.isAbsolute(relative) && fs.existsSync(path.join(relative, name)));
  assert.equal(resolveGit(['', '.', relative, path.join(root, 'absolute')].join(path.delimiter)),
    path.join(root, 'absolute', name));
  assert.throws(() => resolveGit(['', '.', relative]), /not found in any absolute PATH directory/);
});

test('Anthropic pin is the offered tracked set: ignored files do not count, key drift fails, byte changes move the digest', t => {
  const { put, offered, source, options } = fixture(t);
  const expected = manifestDigest(Object.fromEntries(
    Object.entries(TRACKED).map(([name, text]) => [name, sha256(Buffer.from(text))])));
  const pin = collectPins(options).creators.anthropic;
  assert.deepEqual(Object.keys(pin.files), Object.keys(TRACKED).sort());
  assert.equal(pin.snapshotSha256, expected);
  put(path.join(source, '__pycache__', 'other.pyc'), 'another ignored file');
  assert.equal(collectPins(options).creators.anthropic.snapshotSha256, expected);

  offered.names = ['SKILL.md'];
  assert.throws(() => collectPins(options), /differs from the pinned tree \(0 extra, 1 missing\)/);
  offered.names = [...Object.keys(TRACKED), '__pycache__/cache.pyc'];
  assert.throws(() => collectPins(options), /differs from the pinned tree \(1 extra, 0 missing\)/);
  offered.names = Object.keys(TRACKED);

  put(path.join(source, 'SKILL.md'), 'changed skill\n');
  assert.notEqual(collectPins(options).creators.anthropic.snapshotSha256, expected);
});

test('registration keeps the committed cases unchanged and is written once, then checked byte-for-byte', t => {
  const { options, publicDir, put } = fixture(t);
  const commitment = JSON.parse(fs.readFileSync(path.join(publicDir, 'commitment.json')));
  const registration = createRegistration(collectPins(options));
  assert.equal(digest(registration.cases), digest(commitment.cases));
  assert.equal(registration.exclusionDigest, commitment.corpusDigest);

  const written = writeRegistration(options), file = path.join(publicDir, 'registration.json');
  assert.equal(written.registrationDigest, registration.registrationDigest);
  assert.equal(written.slots, 364);
  assert.deepEqual(fs.readFileSync(file), canonical(registration));
  assert.throws(() => writeRegistration(options), /already exists/);
  assert.equal(checkRegistration(options).registrationDigest, registration.registrationDigest);

  put(path.join(PUBLIC_PATH, 'calibration-results.json'), '{"changed":true}\n');
  assert.throws(() => checkRegistration(options), /differs from recomputed pins/);
  assert.deepEqual(fs.readFileSync(file), canonical(registration));
});

test('snapshot digest mismatches and foreign or modified Anthropic checkouts are refused', t => {
  const { options, publicDir, git } = fixture(t);
  const snapshotsFile = path.join(publicDir, 'source-snapshots.json');
  const original = fs.readFileSync(snapshotsFile), snapshots = JSON.parse(original);
  snapshots.creators.candidate.files[0].sha256 = '0'.repeat(64);
  fs.writeFileSync(snapshotsFile, canonical(snapshots));
  assert.throws(() => collectPins(options), /candidate snapshot digest mismatch/);
  fs.writeFileSync(snapshotsFile, original);

  git.head = '0'.repeat(40);
  assert.throws(() => collectPins(options), /not at the pinned revision/);
  git.head = REVISION;
  git.status = ' M skills/skill-creator/SKILL.md\n';
  assert.throws(() => collectPins(options), /local changes/);
});
