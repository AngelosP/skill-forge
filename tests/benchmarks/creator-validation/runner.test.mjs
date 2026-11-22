import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { analyze } from './analysis.mjs';
import { analysisRow, caseRows, createLock, NATIVE, schedule, SETTINGS, validationCollectionFailure, validationCollectionResult } from './protocol.mjs';
import {
  authorArguments, authorEnvironment, cliCompletion, concurrencyProof, copilotAuthorOutcome, dependentOutcome, FinalDispatchQueue,
  nativeAuthorOutcome, NativeStallMonitor, nativeOutcome, reservationPlan, runStudy, stopReasonFor, treeKillCommand,
  uncertaintySummary, validateDoctor,
} from './runner.mjs';
import { pathsFor } from './storage.mjs';

test('doctor accepts the observed unprefixed Node version and checks the requested model', () => {
  const registration = { tooling: { nodeVersion: 'v26.13.1', sdkVersion: '1.0.34', runtimeVersion: '1.0.112' } };
  const report = { ok: true, facts: { node: '26.13.1', sdk: '1.0.34', runtime: '1.0.112', model: 'claude-haiku-4.5' },
    checks: [{ id: 'node', status: 'pass' }, { id: 'path', status: 'info' }] };
  assert.doesNotThrow(() => validateDoctor(report, registration));
  for (const facts of [{ ...report.facts, node: '26.13.2' }, { ...report.facts, model: 'foreign' }]) {
    assert.throws(() => validateDoctor({ ...report, facts }, registration));
  }
});

test('default runner invocation is a pure unpaid plan; unknown options never launch', async () => {
  const plan = await runStudy();
  assert.equal(plan.dryRun, true);
  assert.equal(plan.slots.length, 364);
  assert.equal(plan.concurrency, 3);
  await assert.rejects(runStudy({ command: 'unexpected' }), /data fields/);
  await assert.rejects(runStudy({ get dryRun() { assert.fail('getter executed'); } }), /data fields/);
});
test('reservation planning consumes a fixed slot once, including an ambiguous start', () => {
  const registration = { slots: schedule(), registrationDigest: 'a'.repeat(64) };
  const consumed = [];
  for (const slot of registration.slots) {
    const record = reservationPlan(registration, consumed, slot.slotId);
    assert.equal(record.sequence, slot.sequence);
    consumed.push(slot.slotId);
    assert.throws(() => reservationPlan(registration, consumed, slot.slotId), /consumed/);
  }
  assert.throws(() => reservationPlan(registration, [...consumed, consumed[0]], 'anything'), /Duplicate/);
  assert.throws(() => reservationPlan(registration, [], 'unregistered'), /Unknown/);
  const extra = { ...registration.slots.at(-1), slotId: 'synthetic-over-allocation', sequence: 365 };
  assert.throws(() => reservationPlan({ ...registration, slots: [...registration.slots, extra] }, consumed, extra.slotId),
    /Session allocation exceeded/);
});
test('author command uses real pinned source create once with no interview, repairs or turn caps', () => {
  const args = authorArguments({ creatorRoot: 'C:\\fixed-source', brief: 'Synthetic author brief',
    paths: { output: 'C:\\private\\seat-rotation', record: 'C:\\private\\record', sandbox: 'C:\\private\\sandbox' }, dryRun: true });
  assert.equal(args[0], 'C:\\fixed-source\\dist\\cli\\index.js');
  assert.equal(args[1], 'create');
  assert.equal(args[args.indexOf('--max-repairs') + 1], '0');
  assert.equal(args[args.indexOf('--timeout') + 1], String(SETTINGS.authorSeconds));
  assert.ok(args.includes('--no-interview') && args.includes('--dry-run'));
  assert.equal(args[args.indexOf('--model') + 1], 'claude-haiku-4.5');
  assert.ok(!args.some(s => /max-turn|max-budget|credits/.test(s)));
});
test('verified post-limit artifacts are scored, while contamination and unavailable collection remain unknown', () => {
  const slot = schedule().find(s => s.phase === 'final' && s.arm === 'candidate');
  const native = { status: 'timeout', started: true, preflightOK: true, observedModel: NATIVE.model,
    estimatedUsd: 0.9, selection: 'selected', postLimitCollection: { verified: true, terminalReason: 'hang-timeout', infrastructureUnknown: false },
    command: { maxUsd: 2, seconds: 600 }, cleanup: { descendantsAbsent: true, privateStageRemoved: true, rootExitedCleanly: false } };
  const scored = nativeOutcome(native, slot, 'positive', { correct: false });
  assert.equal(scored.status, 'graded'); assert.equal(scored.correct, false);
  assert.equal(scored.selection, 'loaded'); assert.equal(scored.terminalReason, 'hang-timeout');
  assert.deepEqual(scored.command, { maxUsd: 2, seconds: 600 });
  assert.equal(scored.infrastructureUnknown, false);
  assert.equal(stopReasonFor(scored), null);
  assert.equal(nativeOutcome(native, slot, 'negative', null).correct, null);
  const unavailable = nativeOutcome({ ...native, status: 'infra-invalid', reason: 'catalog', postLimitCollection: null }, slot, 'positive', null);
  assert.equal(unavailable.status, 'infra-invalid'); assert.equal(unavailable.correct, null); assert.equal(unavailable.selection, null);
  assert.equal(nativeOutcome({ started: false, status: 'not-started' }, slot, 'positive', null).nativeApiEstimate, null);
});
test('safe missing results continue; preflight, contamination and unproved shutdown stop', () => {
  const slot = schedule().find(s => s.phase === 'final' && s.arm === 'candidate');
  const safe = { status: 'infra-invalid', reason: 'collection', started: true,
    cleanup: { descendantsAbsent: true, privateStageRemoved: true, rootExitedCleanly: false } };
  for (const patch of [{}, { reason: 'session-error', rejectedFrame: { type: 'assistant' } }, { status: 'timeout', reason: null }]) {
    const outcome = nativeOutcome({ ...safe, ...patch }, slot, 'positive', null);
    assert.equal(stopReasonFor(outcome), null);
    assert.equal(outcome.infrastructureUnknown, true);
    assert.equal(outcome.correct, null);
  }
  for (const reason of ['catalog', 'tools', 'snapshot', 'fixture', 'contamination', 'forced']) {
    assert.equal(stopReasonFor(nativeOutcome({ ...safe, reason }, slot, 'positive', null)), 'contamination');
  }
  for (const cleanup of [{}, { ...safe.cleanup, descendantsAbsent: false },
    { ...safe.cleanup, privateStageRemoved: null }, { ...safe.cleanup, rootExitedCleanly: null }]) {
    assert.equal(stopReasonFor(nativeOutcome({ ...safe, cleanup }, slot, 'positive', null)), 'unproved-shutdown');
  }
  assert.equal(stopReasonFor({ status: 'not-started', started: false }), 'preflight');
  for (const stopReason of ['custody', 'runner-exception', 'allocation-exhausted', 'operator-interruption']) {
    assert.equal(stopReasonFor({ status: 'infra-invalid', started: true, shutdownProven: true, stopReason }), stopReason);
  }
});
test('author limit artifacts are retained; native author provenance uncertainty is distinct from Copilot recovery', () => {
  const artifact = { valid: true, candidateDigest: 'a'.repeat(64) };
  const native = validationCollectionResult({
    slotId: 'author-1-anthropic', status: 'timeout', reason: null, started: true, preflightOK: true, observedModel: NATIVE.model,
    command: { maxUsd: 2, seconds: 900 },
    cleanup: { descendantsAbsent: true, privateStageRemoved: true, rootExitedCleanly: false } }, [], 2, false);
  const nativeAuthor = nativeAuthorOutcome(native, artifact);
  const copilotAuthor = copilotAuthorOutcome({ status: 'timed_out', recoveryVerified: true, cleanupOK: true, premiumRequests: 0.33 }, 5, artifact);
  for (const row of [nativeAuthor, copilotAuthor]) {
    assert.equal(row.status, 'graded');
    assert.equal(row.terminalReason, 'hang-timeout'); assert.equal(stopReasonFor(row), null);
  }
  assert.equal(nativeAuthor.infrastructureUnknown, true);
  assert.equal(copilotAuthor.infrastructureUnknown, false);
  const unknown = nativeAuthorOutcome({ ...native, status: 'infra-invalid', reason: 'session-error',
    rejectedFrame: { type: 'result' }, postLimitCollection: { verified: true, infrastructureUnknown: true,
      terminalReason: 'unsuccessful-native-result' } }, artifact);
  assert.equal(unknown.infrastructureUnknown, true); assert.equal(unknown.contamination, false);
  assert.deepEqual(uncertaintySummary([copilotAuthor, unknown, { contamination: true }, { contamination: true }]), {
    contamination: true, contaminationCount: 2, infrastructureUnknown: true, infrastructureUnknownCount: 1,
  });
});
test('author TEMP is distinct from --sandbox-root without losing GitHub CLI authentication environment', () => {
  const paths = pathsFor('C:\\private\\run', schedule()[0]);
  const env = authorEnvironment(paths, { nodePath: 'C:\\Program Files\\nodejs\\node.exe' });
  assert.equal(env.TEMP, paths.temp); assert.equal(env.TMP, paths.temp);
  assert.notEqual(env.TEMP, paths.sandbox);
  assert.equal(env.APPDATA, process.env.APPDATA);
  assert.ok(env.PATH.includes('GitHub CLI'));
  assert.throws(() => authorEnvironment({ ...paths, temp: paths.sandbox }, { nodePath: 'C:\\node.exe' }));
});
test('Copilot tree termination targets only the still-owned PID with child-tree and force flags', () => {
  assert.deepEqual(treeKillCommand(1234), {
    file: `${process.env.SystemRoot}\\System32\\taskkill.exe`,
    args: ['/PID', '1234', '/T', '/F'], options: { windowsHide: true, timeout: 10000 },
  });
  for (const pid of [0, -1, 1.5, null, '1234', '1234 /IM anything.exe']) assert.throws(() => treeKillCommand(pid));
});
test('Copilot shutdown resolves unproved within ten seconds even when its child never closes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = new EventEmitter();
  Object.assign(child, { exitCode: null, signalCode: null });
  let destroyed = 0, settled = false;
  for (const name of ['stdin', 'stdout', 'stderr']) child[name] = { destroy() { destroyed++; } };
  const completion = cliCompletion(child);
  completion.promise.then(() => { settled = true; });
  completion.afterKill();
  t.mock.timers.tick(9999);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  const result = await completion.promise;
  assert.equal(result.shutdownUnproved, true);
  assert.equal(destroyed, 3);
  assert.equal(child.listenerCount('exit') + child.listenerCount('close') + child.listenerCount('error'), 0);
});
test('per-slot event-loop delay is an integer diagnostic, not outcome or analysis input', async () => {
  const monitor = new NativeStallMonitor();
  await new Promise(resolve => setTimeout(resolve, 25));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 35);
  const milliseconds = await monitor.stop();
  assert.ok(Number.isSafeInteger(milliseconds) && milliseconds >= 20);
  const slot = schedule().find(s => s.phase === 'final'), outcome = {
    status: 'graded', correct: true, selection: 'not-loaded', infrastructureUnknown: false,
  };
  assert.deepEqual(analysisRow(slot, { ...outcome, runnerMaxStallMs: milliseconds }), analysisRow(slot, outcome));
  assert.equal(stopReasonFor({ ...outcome, runnerMaxStallMs: milliseconds }), null);
});
test('existing timeout, infrastructure-invalid and not-started authors leave missing dependents without a stop', () => {
  const registration = { slots: schedule(), registrationDigest: 'a'.repeat(64) };
  const slot = registration.slots.find(s => s.phase === 'final' && s.arm === 'candidate' && s.draft === 1);
  for (const status of ['timeout', 'infra-invalid', 'not-started']) {
    const lock = createLock(registration, registration.slots.filter(s => s.phase === 'author').map(s => ({
      slotId: s.slotId, status, candidateDigest: null,
    })));
    const outcome = dependentOutcome(slot, lock);
    assert.deepEqual(outcome, { status: 'not-started', terminalReason: 'no-frozen-author' });
    assert.equal(stopReasonFor(outcome), null);
    assert.equal(analysisRow(slot, outcome).status, 'not-started');
  }
});
test('final queue preserves launch order with three slots and drains in-flight outcomes after a stop', async () => {
  const finals = schedule().filter(s => s.phase === 'final').slice(0, 6);
  const queue = new FinalDispatchQueue(finals), first = [queue.take(), queue.take(), queue.take()];
  assert.deepEqual(first.map(s => s.sequence), finals.slice(0, 3).map(s => s.sequence));
  assert.equal(queue.take(), null);
  queue.settle(first[1].slotId);
  const fourth = queue.take(); assert.equal(fourth.slotId, finals[3].slotId);
  queue.stop('operator-interruption');
  assert.equal(queue.take(), null);
  await Promise.all([first[0], first[2], fourth].map(async slot => {
    await Promise.resolve(); queue.settle(slot.slotId);
  }));
  assert.equal(queue.pending.size, 0);
  assert.equal(queue.take(), null);
  assert.equal(queue.index, 4);
});
test('concurrency proof requires all three actual dry-run attestations and disjoint runtime scopes', () => {
  const registration = { slots: schedule(), registrationDigest: 'a'.repeat(64) };
  const prepared = registration.slots.filter(s => s.phase === 'final').slice(0, 3).map(slot => {
    const candidateDigest = slot.arm === 'none' ? null : 'b'.repeat(64);
    return { slot, paths: pathsFor('C:\\private\\run', slot), candidateDigest,
      preview: { status: 'dry-run', started: false, slotId: slot.slotId, planDigest: registration.registrationDigest,
        candidateDigest, preflightOK: true, catalogOK: true, toolsOK: true, uncontaminated: true,
        localCommand: { numTurns: 0, totalCostUsd: 0 },
        command: { maxUsd: 2, seconds: 600, tools: [...NATIVE.tools, ...(slot.arm === 'none' ? [] : ['Skill'])] },
        cleanup: { rootExitedCleanly: true, descendantsAbsent: true, privateStageRemoved: true } } };
  });
  assert.equal(concurrencyProof(registration, prepared).concurrency, 3);
  const eligible = registration.slots.filter(s => s.phase === 'final' && s.arm !== 'baseline');
  const afterFailedAuthor = eligible.slice(0, 3).map(slot => {
    const candidateDigest = slot.arm === 'none' ? null : 'b'.repeat(64);
    return { ...structuredClone(prepared[0]), slot, paths: pathsFor('C:\\private\\run', slot), candidateDigest,
      preview: { ...structuredClone(prepared[0].preview), slotId: slot.slotId, candidateDigest,
        command: { maxUsd: 2, seconds: 600, tools: [...NATIVE.tools, ...(slot.arm === 'none' ? [] : ['Skill'])] } } };
  });
  assert.equal(concurrencyProof(registration, afterFailedAuthor, eligible).proved, true);
  for (const mutate of [
    p => { p[1].paths.native = p[0].paths.native; },
    p => { p[1].paths.base = p[0].paths.base; },
  ]) {
    const altered = structuredClone(prepared); mutate(altered);
    const proof = concurrencyProof(registration, altered);
    assert.equal(proof.proved, false);
    assert.equal(proof.reason, 'scopes-not-disjoint');
    assert.equal(proof.effectiveLimit, 1);
    assert.ok(altered.every(p => p.preview.status === 'dry-run'), 'successful previews remain reusable');
  }
  const insufficient = concurrencyProof(registration, prepared.slice(0, 2), prepared.slice(0, 2).map(p => p.slot));
  assert.equal(insufficient.proved, false);
  assert.equal(insufficient.reason, 'insufficient-eligible-slots');
  assert.equal(insufficient.effectiveLimit, 1);
  const serial = new FinalDispatchQueue(registration.slots.filter(s => s.phase === 'final'), insufficient.effectiveLimit);
  const one = serial.take();
  assert.equal(serial.take(), null);
  serial.settle(one.slotId);
  assert.equal(serial.take().sequence, one.sequence + 1);
  assert.throws(() => new FinalDispatchQueue([], 4));
  for (const mutate of [
    p => { p[1].preview.localCommand.numTurns = 1; },
    p => { p[1].preview.localCommand.totalCostUsd = 0.001; },
    p => { p[1].preview.catalogOK = false; },
    p => { p[1].preview.command.maxUsd = 0.15; },
    p => { p[1].preview.cleanup.rootExitedCleanly = false; },
  ]) {
    const altered = structuredClone(prepared); mutate(altered);
    assert.throws(() => concurrencyProof(registration, altered));
  }
});
test('failed and missing authors do not halt finals or enter the concurrency proof; small eligible sets run serially', () => {
  const registration = { slots: schedule(), registrationDigest: 'a'.repeat(64) };
  const lock = createLock(registration, registration.slots.filter(s => s.phase === 'author').map(slot => {
    const status = slot.slotId === 'author-1-baseline' ? 'author-failed' :
      slot.slotId === 'author-1-candidate' ? 'infra-invalid' : 'frozen';
    return { slotId: slot.slotId, status, candidateDigest: status === 'frozen' ? 'b'.repeat(64) : null };
  }));
  const finals = registration.slots.filter(s => s.phase === 'final');
  const eligible = finals.filter(slot => dependentOutcome(slot, lock) === null);
  const previewFor = slot => {
    const candidateDigest = slot.arm === 'none' ? null : 'b'.repeat(64);
    return { slot, candidateDigest, paths: pathsFor('C:\\private\\run', slot),
      preview: { status: 'dry-run', started: false, slotId: slot.slotId, planDigest: registration.registrationDigest,
        candidateDigest, preflightOK: true, catalogOK: true, toolsOK: true, uncontaminated: true,
        localCommand: { numTurns: 0, totalCostUsd: 0 },
        command: { maxUsd: 2, seconds: 600, tools: [...NATIVE.tools, ...(slot.arm === 'none' ? [] : ['Skill'])] },
        cleanup: { rootExitedCleanly: true, descendantsAbsent: true, privateStageRemoved: true } } };
  };
  const chosen = eligible.slice(0, 3), prepared = chosen.map(previewFor);
  assert.deepEqual(concurrencyProof(registration, prepared, eligible).slotIds, chosen.map(s => s.slotId));
  assert.throws(() => concurrencyProof(registration, finals.slice(0, 3).map(previewFor), eligible),
    /Wrong concurrent preview slots/);
  const missingRows = [], queue = new FinalDispatchQueue(finals);
  for (let slot; (slot = queue.take()); queue.settle(slot.slotId)) {
    const outcome = dependentOutcome(slot, lock);
    if (outcome) {
      assert.equal(stopReasonFor(outcome), null);
      missingRows.push(analysisRow(slot, outcome));
    }
  }
  assert.equal(queue.index, finals.length);
  assert.equal(queue.stopReason, null);
  assert.ok(missingRows.some(row => row.arm === 'baseline' && row.draft === 1 && row.status === 'author-failed'));
  assert.ok(missingRows.some(row => row.arm === 'candidate' && row.draft === 1 && row.status === 'not-started'));
  const few = eligible.slice(0, 2), proof = concurrencyProof(registration, few.map(previewFor), few);
  assert.equal(proof.proved, false);
  assert.equal(proof.reason, 'insufficient-eligible-slots');
  assert.equal(proof.effectiveLimit, 1);
  const serial = new FinalDispatchQueue(finals, proof.effectiveLimit), first = serial.take();
  assert.equal(serial.take(), null);
  serial.settle(first.slotId);
  assert.equal(serial.take().sequence, first.sequence + 1);
});
test('binder recovery preserves safety reasons and the runner stops on those reasons', () => {
  const original = { status: 'timeout', started: true,
    cleanup: { rootExitedCleanly: false, descendantsAbsent: true, privateStageRemoved: true } };
  const slot = schedule().find(s => s.phase === 'final' && s.arm === 'candidate');
  for (const reason of ['snapshot', 'fixture', 'contamination']) {
    const failed = validationCollectionFailure(original, reason, true);
    assert.equal(failed.reason, reason);
    const outcome = nativeOutcome(failed, slot, 'positive', null);
    assert.equal(outcome.contamination, true);
    assert.equal(stopReasonFor(outcome), 'contamination');
    assert.equal(failed.inventory, null);
  }
});
test('completed collection keeps the original result and refuses changed paths, hashes, bytes or duplicates', () => {
  const original = { status: 'completed', started: true, inventory: [
    { path: 'input.json', sha256: 'a'.repeat(64), bytes: 10 },
    { path: 'seats.json', sha256: 'b'.repeat(64), bytes: 20 },
  ], cleanup: { rootExitedCleanly: true, descendantsAbsent: true, privateStageRemoved: true } };
  assert.equal(validationCollectionResult(original, [...original.inventory].reverse(), 2, true), original);
  for (const mutate of [
    rows => { rows[1].path = 'changed.json'; },
    rows => { rows[1].sha256 = 'c'.repeat(64); },
    rows => { rows[1].bytes++; },
    rows => { rows.pop(); },
    rows => { rows.push({ ...rows[1] }); },
  ]) {
    const fresh = structuredClone(original.inventory); mutate(fresh);
    const result = validationCollectionResult(original, fresh, 2, true);
    assert.equal(result.reason, 'contamination'); assert.equal(result.status, 'infra-invalid');
    const slot = schedule().find(s => s.phase === 'final' && s.arm === 'candidate');
    assert.equal(stopReasonFor(nativeOutcome(result, slot, 'positive', null)), 'contamination');
  }
});
test('budget recovery requires both the exact subtype and reported cost at or above the stop', () => {
  const base = { status: 'infra-invalid', reason: 'session-error', started: true, preflightOK: true, observedModel: NATIVE.model,
    cleanup: { rootExitedCleanly: false, descendantsAbsent: true, privateStageRemoved: true } };
  const slot = schedule().find(s => s.phase === 'final' && s.arm === 'candidate');
  base.slotId = slot.slotId;
  for (const [subtype, estimatedUsd, budget] of [
    ['error_max_budget_usd', 2, true],
    ['error_max_budget_usd', 0.5, false],
    ['other', 2.1, false],
  ]) {
    const result = validationCollectionResult({ ...base, estimatedUsd,
      rejectedFrame: { type: 'result', subtype, usageClean: true } }, [], 2, true);
    assert.equal(result.postLimitCollection.terminalReason, budget ? 'budget-backstop' : 'unsuccessful-native-result');
    assert.equal(result.postLimitCollection.infrastructureUnknown, !budget);
    assert.equal(result.postLimitCollection.rejectedSubtype, subtype);
    assert.equal(result.postLimitCollection.estimatedUsd, estimatedUsd);
    const execution = nativeOutcome(result, slot, 'positive', { correct: true });
    assert.equal(execution.status, 'graded');
    assert.equal(execution.infrastructureUnknown, !budget);
    assert.equal(execution.terminalReason, budget ? 'budget-backstop' : 'unsuccessful-native-result');
    const authorResult = validationCollectionResult({ ...base, slotId: 'author-1-anthropic', estimatedUsd,
      rejectedFrame: { type: 'result', subtype, usageClean: true } }, [], 2, false);
    const author = nativeAuthorOutcome(authorResult, { valid: true, candidateDigest: 'a'.repeat(64) });
    assert.equal(author.status, 'graded');
    assert.equal(author.disposition, 'frozen');
    assert.equal(author.infrastructureUnknown, true, 'authoring budget recovery cannot attest creator activation');
  }
  const overshoot = validationCollectionResult({ ...base, estimatedUsd: 2.2,
    rejectedFrame: { type: 'result', subtype: 'error_max_budget_usd', usageClean: true } }, [], 2, true);
  assert.equal(overshoot.postLimitCollection.terminalReason, 'budget-backstop');
});
test('analysis projection keeps all dimensions, failed authors and distinct cost units', () => {
  const slots = schedule();
  const rows = slots.map(slot => analysisRow(slot, slot.phase === 'author' ?
    { status: 'author-failed', ...(slot.arm === 'anthropic' ? { nativeApiEstimate: 0.12 } : { premiumRequests: 0.33 }) } :
    { status: 'not-started' }));
  const cases = Array.from({ length: 3 }, (_, i) => i + 1).flatMap(set =>
    ['p1', 'p2', 'n1'].map(suffix => ({ set: String(set), caseId: `s${set}-${suffix}`, kind: suffix === 'n1' ? 'near-miss' : 'positive' })));
  const report = analyze(rows, { cases, developmentCase: { set: '0', caseId: 'dev1', kind: 'positive' },
    bootstrapReplicates: 100, seed: 170017, stopped: true, contamination: false });
  assert.ok(report);
  assert.equal(rows.find(r => r.phase === 'author' && r.arm === 'baseline').cost.premiumRequests, 0.33);
  assert.equal(rows.find(r => r.phase === 'author' && r.arm === 'anthropic').cost.nativeApiEstimate, 0.12);
});
test('all 364 usable runner outcomes resolve control near-misses and remain eligible for analysis', () => {
  const native = { status: 'completed', started: true, preflightOK: true, observedModel: NATIVE.model,
    catalogOK: true, toolsOK: true, uncontaminated: true, estimatedUsd: 0.01, selection: null,
    command: { maxUsd: 2, seconds: 600 },
    cleanup: { rootExitedCleanly: true, descendantsAbsent: true, privateStageRemoved: true } };
  const artifact = { valid: true, candidateDigest: 'b'.repeat(64) };
  const rows = schedule().map(slot => {
    if (slot.phase === 'author') {
      const result = slot.arm === 'anthropic' ? nativeAuthorOutcome(native, artifact) :
        copilotAuthorOutcome({ status: 'completed', cleanupOK: true, isolationOK: true, premiumRequests: 0.33 }, 0, artifact);
      return analysisRow(slot, result);
    }
    const kind = caseRows().find(c => c.id === slot.caseId).kind;
    return analysisRow(slot, nativeOutcome({ ...native, selection: slot.arm === 'none' ? null : 'absent' },
      slot, kind, { correct: true }));
  });
  const report = analyze(rows, {
    cases: caseRows().filter(c => c.set !== 0).map(c => ({
      caseId: c.id, set: String(c.set), kind: c.kind === 'negative' ? 'near-miss' : 'positive',
    })), developmentCase: { caseId: 'dev1', set: '0', kind: 'positive' },
    bootstrapReplicates: SETTINGS.bootstrapReplicates, seed: SETTINGS.analysisSeed, stopped: false, contamination: false,
  });
  assert.equal(rows.length, 364);
  assert.equal(report.eligible, true);
  assert.ok(rows.filter(row => row.arm === 'none' && row.caseId?.includes('-n1'))
    .every(row => row.status === 'graded' && row.selection === 'not-loaded' && row.correct === null));
});
