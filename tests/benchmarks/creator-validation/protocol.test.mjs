import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARMS, NATIVE, SETTINGS, SOURCE_FILES, analysisOptions, analysisRow, authorDisposition, canonical, caseRows, createLock,
  createRegistration, digest, fields, manifestDigest, recoveryReason, schedule, sha256, validateLock, validateRegistration,
  validationNativeOptions,
} from './protocol.mjs';

export function syntheticRegistration() {
  const hash = sha256('synthetic-only');
  const pins = {
    sources: Object.fromEntries(SOURCE_FILES.map(name => [name, hash])),
    creators: {
      baseline: { revision: 'd7be635e127c44d7399ff74b1a08f0c1884b27d2', tree: '5e520992d6d4410a9b8c998842a6edc65865805f', files: { 'dist/cli/index.js': hash } },
      candidate: { revision: '83885b36a09b91333296129064a0cc1a8fae8c03', tree: '0ec51be513be94b8e0494e376649b54607ff38ac', files: { 'dist/cli/index.js': hash } },
      anthropic: { revision: '2dd6bcc0a4733ede749ff44362114a650b66c33a', tree: '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8', files: { 'SKILL.md': hash } },
    },
    tooling: { nodeVersion: 'v26.0.0', nodeSha256: hash, sdkVersion: '1.0.34', runtimeVersion: '1.0.112',
      runtimeSha256: hash, dependencies: { baseline: { 'package.json': hash }, candidate: { 'package.json': hash } } },
    briefSha256: hash, exclusionDigest: hash, calibrationDigest: hash,
    cases: caseRows().map(row => ({ ...row, promptSha256: hash, inputSha256: hash, keySha256: hash, output: 'seats.json' })),
  };
  for (const creator of Object.values(pins.creators)) creator.snapshotSha256 = manifestDigest(creator.files);
  return createRegistration(pins);
}
test('fixed allocation crosses all eighteen drafts with nine cases and two repeats, sharing controls only once', () => {
  const slots = schedule();
  assert.equal(slots.length, 364);
  assert.equal(new Set(slots.map(s => s.slotId)).size, slots.length);
  assert.equal(slots.filter(s => s.phase === 'author').length, 18);
  assert.equal(slots.filter(s => s.phase === 'author' && s.arm !== 'anthropic').length, 12);
  assert.equal(slots.filter(s => s.phase === 'development').length, 4);
  for (const item of caseRows().slice(1)) for (const repeat of [1, 2]) {
    const block = slots.filter(s => s.phase === 'final' && s.caseId === item.id && s.repeat === repeat);
    assert.equal(block.length, 19);
    assert.equal(block.filter(s => s.arm === 'none').length, 1);
    for (const arm of ARMS) assert.deepEqual(block.filter(s => s.arm === arm).map(s => s.draft).sort(), [1, 2, 3, 4, 5, 6]);
  }
  assert.equal(new Set(Array.from({ length: 6 }, (_, i) =>
    slots.filter(s => s.phase === 'author' && s.draft === i + 1).map(s => s.arm).join())).size, 6);
});
test('analysis options include infrastructure-only uncertainty without changing case or bootstrap definitions', () => {
  const registration = { cases: caseRows() };
  const options = analysisOptions(registration, { stopped: false, contamination: false, infrastructureUnknown: true });
  assert.equal(options.contamination, true);
  assert.equal(options.stopped, false);
  assert.equal(options.cases.length, 9);
  assert.equal(options.cases.filter(c => c.kind === 'near-miss').length, 3);
  assert.deepEqual(options.developmentCase, { caseId: 'dev1', set: '0', kind: 'positive' });
  assert.equal(options.bootstrapReplicates, SETTINGS.bootstrapReplicates);
  assert.equal(options.seed, SETTINGS.analysisSeed);
});
test('registration rejects altered schedule, settings, source pin, unknown fields and getter input', () => {
  const valid = syntheticRegistration();
  assert.equal(validateRegistration(valid), valid);
  for (const mutate of [
    p => p.slots.reverse(), p => { p.native.maxUsd = 0.15; }, p => { p.settings.authorSeconds = 300; },
    p => { p.settings.executionConcurrency = 1; },
    p => { delete p.sources['runner.mjs']; }, p => { p.command = '/context'; },
    p => { p.creators.baseline.revision = '0'.repeat(40); },
  ]) {
    const changed = structuredClone(valid); mutate(changed);
    const { registrationDigest: _, ...body } = changed; changed.registrationDigest = digest(body);
    assert.throws(() => validateRegistration(changed));
  }
  assert.throws(() => fields({ get payload() { assert.fail('getter ran'); } }, ['payload']));
});
test('the native binder option builder applies the registered 2 USD stop and 900/600 second deadlines', () => {
  const registration = syntheticRegistration();
  for (const slot of [registration.slots.find(s => s.phase === 'author' && s.arm === 'anthropic'),
    registration.slots.find(s => s.phase === 'final' && s.arm === 'candidate'),
    registration.slots.find(s => s.phase === 'final' && s.arm === 'none')]) {
    const authoring = slot.phase === 'author';
    const request = { slot, hostBaseline: { binarySha256: registration.native.binarySha256 },
      options: { maxUsd: registration.native.maxUsd, authoring, prompt: 'SYNTHETIC ONLY', dryRun: true,
        skillName: authoring ? 'skill-creator' : slot.arm === 'none' ? null : 'seat-rotation' } };
    const actual = validationNativeOptions(request);
    assert.equal(actual.maxUsd, 2);
    assert.equal(actual.seconds, authoring ? 900 : 600);
    assert.equal(actual.tools.includes('Skill'), slot.arm !== 'none');
    assert.equal(actual.dryRun, true);
    assert.throws(() => validationNativeOptions({ ...request, options: { ...request.options, maxUsd: 0.15 } }));
  }
});
test('author lock binds all eighteen ordered dispositions, failed drafts cannot carry candidates', () => {
  const p = syntheticRegistration();
  const drafts = p.slots.slice(0, 18).map(s => ({ slotId: s.slotId, status: 'frozen', candidateDigest: sha256(s.slotId) }));
  const lock = createLock(p, drafts);
  assert.equal(validateLock(lock, p), lock);
  assert.throws(() => createLock(p, drafts.slice(1)));
  assert.throws(() => createLock(p, [...drafts].reverse()));
  assert.throws(() => createLock(p, [{ ...drafts[0], status: 'author-failed' }, ...drafts.slice(1)]));
  assert.throws(() => validateLock({ ...lock, lockDigest: '0'.repeat(64) }, p));
});
test('post-stop collection eligibility excludes missing shutdown, wrong model and nonterminal failures', () => {
  const base = { status: 'infra-invalid', reason: 'session-error', started: true, preflightOK: true,
    observedModel: NATIVE.model, rejectedFrame: { type: 'result', subtype: 'other' },
    cleanup: { descendantsAbsent: true, privateStageRemoved: true, rootExitedCleanly: false } };
  assert.equal(recoveryReason(base), 'unsuccessful-native-result');
  assert.equal(recoveryReason({ ...base, status: 'timeout', reason: null }), 'hang-timeout');
  for (const patch of [{ started: false }, { preflightOK: false }, { observedModel: 'foreign' },
    { cleanup: { descendantsAbsent: true } }, { rejectedFrame: { type: 'assistant' } },
    ...['catalog', 'tools', 'contamination', 'fixture', 'snapshot', 'collection'].map(reason => ({ reason }))]) {
    assert.equal(recoveryReason({ ...base, ...patch }), null);
  }
});
test('author artifacts and infrastructure failures are not conflated; missing usage remains unknown', () => {
  const session = { status: 'completed', cleanupOK: true, isolationOK: true };
  assert.equal(authorDisposition({ exitCode: 0, session, artifactValid: true }), 'frozen');
  assert.equal(authorDisposition({ exitCode: 3, session, artifactValid: false }), 'author-failed');
  for (const exitCode of [1, 2, 4, 5, 6, null]) assert.equal(authorDisposition({ exitCode, session }), 'infra-invalid');
  assert.equal(authorDisposition({ exitCode: 0, session: { ...session, cleanupOK: false }, artifactValid: true }), 'infra-invalid');
  assert.equal(authorDisposition({ exitCode: 5, session: { ...session, status: 'timed_out' } }), 'timeout');
  assert.equal(authorDisposition({ exitCode: 5, session: { status: 'timed_out', cleanupOK: true, recoveryVerified: true },
    artifactValid: true }), 'frozen');
  assert.equal(authorDisposition({ exitCode: 5, session: { status: 'timed_out', cleanupOK: false, recoveryVerified: true },
    artifactValid: true }), 'timeout');
  const row = analysisRow(schedule()[0]);
  assert.deepEqual(row.cost, { nativeApiEstimate: null, premiumRequests: null });
  assert.equal(SETTINGS.credits, 'not independently counted');
  assert.equal(canonical({ x: 1 }).toString(), '{\n  "x": 1\n}\n');
});
