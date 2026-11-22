import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { canonical } from './protocol.mjs';
import { anthropicOffering, disjointPaths, readVerifiedJson, verifyAnthropicOffering, writeNew } from './storage.mjs';

test('durable start records are exclusive and cannot be reused or overwritten after an ambiguous start', t => {
  const root = path.join(tmpdir(), `cv-synthetic-${randomUUID()}`);
  fs.mkdirSync(root);
  // Only the OS ACL query is mocked. These are synthetic local files, not a
  // custody root, native stage, registration or permission to launch a model.
  t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  syncBuiltinESMExports();
  const actualSync = fs.fsyncSync;
  let syncs = 0;
  t.mock.method(fs, 'fsyncSync', fd => { syncs++; return actualSync(fd); });
  try {
    const file = path.join(root, 'reservation.json'), value = { slotId: 'synthetic', sequence: 1 };
    writeNew(file, value);
    assert.equal(syncs, 1);
    assert.deepEqual(fs.readFileSync(file), canonical(value));
    assert.throws(() => writeNew(file, { slotId: 'replacement' }), { code: 'EEXIST' });
    assert.deepEqual(fs.readFileSync(file), canonical(value));
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true });
  }
});
test('fsync failure leaves a consumed record rather than authorizing a retry', t => {
  const root = path.join(tmpdir(), `cv-synthetic-${randomUUID()}`);
  fs.mkdirSync(root);
  t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  syncBuiltinESMExports();
  t.mock.method(fs, 'fsyncSync', () => { throw new Error('synthetic crash'); });
  try {
    const file = path.join(root, 'reservation.json');
    assert.throws(() => writeNew(file, { reserved: true }), /synthetic crash/);
    assert.ok(fs.existsSync(file));
    assert.throws(() => writeNew(file, { reserved: true }), { code: 'EEXIST' });
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true });
  }
});
test('run and custody paths must be disjoint, including ancestor and case aliases', () => {
  assert.equal(disjointPaths('C:\\private\\run', 'C:\\private\\cases'), true);
  assert.equal(disjointPaths('C:\\private\\run', 'C:\\PRIVATE\\RUN'), false);
  assert.equal(disjointPaths('C:\\private\\run', 'C:\\private\\run\\cases'), false);
  assert.equal(disjointPaths('C:\\private\\run\\workspace', 'C:\\private\\run'), false);
});
test('verified run records reuse one ACL check but refuse changed bytes or a replaced file', t => {
  const root = path.join(tmpdir(), `cv-cache-${randomUUID()}`), file = path.join(root, 'operator.json');
  fs.mkdirSync(root);
  const original = canonical({ schema: 1, nested: { value: 'synthetic' } });
  fs.writeFileSync(file, original);
  let calls = 0;
  t.mock.method(childProcess, 'spawnSync', () => { calls++; return { status: 0 }; });
  syncBuiltinESMExports();
  try {
    const cached = readVerifiedJson(file);
    assert.equal(readVerifiedJson(file), cached);
    assert.equal(calls, 1);
    assert.throws(() => { cached.nested.value = 'mutated'; }, TypeError);
    fs.writeFileSync(file, canonical({ schema: 1, nested: { value: 'changed' } }));
    assert.throws(() => readVerifiedJson(file), /Verified run record changed/);
    fs.renameSync(file, path.join(root, 'old.json'));
    fs.writeFileSync(file, original);
    assert.throws(() => readVerifiedJson(file), /Verified run record changed/);
    assert.equal(calls, 1);
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true });
  }
});
test('first-read identity refuses a file swapped during its ACL check', t => {
  const root = path.join(tmpdir(), `cv-swap-${randomUUID()}`), file = path.join(root, 'operator.json');
  fs.mkdirSync(root);
  fs.writeFileSync(file, canonical({ synthetic: 'original' }));
  t.mock.method(childProcess, 'spawnSync', () => {
    fs.renameSync(file, path.join(root, 'original.json'));
    fs.writeFileSync(file, canonical({ synthetic: 'replacement' }));
    return { status: 0 };
  });
  syncBuiltinESMExports();
  try { assert.throws(() => readVerifiedJson(file), /Verified run record changed/); }
  finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true });
  }
});
test('Anthropic registration covers only the 19 normalized offered files, not ignored checkout caches', t => {
  const real = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..',
    'skill-creator-comparison', 'anthropic-skills', 'skills', 'skill-creator');
  if (!fs.existsSync(real)) { t.skip('pinned sibling checkout unavailable'); return; }
  const expected = anthropicOffering(real), root = path.join(tmpdir(), `cv-offering-${randomUUID()}`);
  assert.equal(Object.keys(expected).length, 19);
  fs.mkdirSync(root);
  try {
    for (const name of Object.keys(expected)) {
      const destination = path.join(root, name);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(real, name), destination);
    }
    const cache = path.join(root, 'scripts', '__pycache__');
    fs.mkdirSync(cache);
    fs.writeFileSync(path.join(cache, 'x.pyc'), 'SYNTHETIC IGNORED CACHE');
    assert.deepEqual(anthropicOffering(root), expected);
    assert.deepEqual(verifyAnthropicOffering(root, expected), { files: 19, matchesRegistration: true });
    assert.throws(() => verifyAnthropicOffering(root, { ...expected, extra: 'a'.repeat(64) }));
    const tracked = path.join(root, 'SKILL.md');
    fs.chmodSync(tracked, 0o600);
    fs.appendFileSync(tracked, '\nSynthetic mutation\n');
    assert.throws(() => verifyAnthropicOffering(root, expected));
    fs.copyFileSync(path.join(real, 'SKILL.md'), tracked);
    fs.unlinkSync(tracked);
    assert.throws(() => verifyAnthropicOffering(root, expected));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
