import test from 'node:test';
import assert from 'node:assert/strict';
import { schedule, validateLock } from './protocol.mjs';
import { previewRequest, rehearse, rehearsalLock } from './runner.mjs';

test('rehearsal rejects unsupported inputs before filesystem or native launch', async () => {
  await assert.rejects(rehearse({}), /data fields/);
  await assert.rejects(rehearse({ command: 'live' }), /data fields/);
  await assert.rejects(rehearse({ get root() { assert.fail('getter executed'); } }), /data fields/);
});
test('the rehearsal native requests are structurally fixed to dry-run author and development slots', () => {
  const root = 'C:\\synthetic-rehearsal', registration = { registrationDigest: 'a'.repeat(64), slots: schedule() };
  for (const id of ['author-1-anthropic', 'development-dev1-none', 'development-dev1-baseline', 'development-dev1-candidate']) {
    const slot = registration.slots.find(s => s.slotId === id);
    const request = previewRequest(root, registration, slot);
    assert.deepEqual(request, { runRoot: root, registrationDigest: registration.registrationDigest, slotId: id, dryRun: true });
    assert.throws(() => { request.dryRun = false; }, TypeError);
  }
});
test('rehearsal lock freezes only the two first-round synthetic offerings, never other authors', () => {
  const registration = { registrationDigest: 'a'.repeat(64), slots: schedule() }, stub = 'b'.repeat(64);
  const lock = rehearsalLock(registration, stub);
  assert.equal(validateLock(lock, registration), lock);
  assert.deepEqual(lock.drafts.filter(d => d.status === 'frozen').map(d => d.slotId),
    ['author-1-baseline', 'author-1-candidate']);
  assert.ok(lock.drafts.filter(d => d.status !== 'frozen').every(d => d.status === 'not-started' && d.candidateDigest === null));
  assert.ok(lock.drafts.filter(d => d.status === 'frozen').every(d => d.candidateDigest === stub));
});
