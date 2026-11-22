import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { canonical, caseRows, createLock, createRegistration, digest, manifestDigest, NATIVE, schedule, sha256, SOURCE_FILES } from './protocol.mjs';
import { prepareExecutionFiles, reserve, runStudyWith } from './runner.mjs';
import { anthropicOffering, nativeRequest, pathsFor, PUBLIC, readAuthorLock, treeFiles } from './storage.mjs';
import { expectedSeats } from './grader.mjs';
import { exportRun, replay } from './publish.mjs';

function fixture(t) {
  const parent = path.join(tmpdir(), `cv-io-${randomUUID()}`), root = path.join(parent, 'run');
  const custodyRoot = path.join(parent, 'cases'), slots = schedule(), slot = slots.at(-1);
  for (const dir of [root, custodyRoot, ...['slots', 'reservations'].map(p => path.join(root, p))]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const material = { 'prompt.txt': Buffer.from('Synthetic task only.\n'),
    'input.json': canonical({ guests: ['A', 'B', 'C'], moves: [{ seats: [3, 1, 2], steps: -4 }] }),
    'expected.json': canonical(null) };
  const pin = { id: slot.caseId, set: 3, kind: 'negative', output: 'namecards.json',
    promptSha256: sha256(material['prompt.txt']), inputSha256: sha256(material['input.json']),
    keySha256: sha256(material['expected.json']) };
  fs.mkdirSync(path.join(custodyRoot, slot.caseId));
  for (const [name, bytes] of Object.entries(material)) fs.writeFileSync(path.join(custodyRoot, slot.caseId, name), bytes);
  const registration = { registrationDigest: 'a'.repeat(64), slots, cases: [pin] };
  const lock = createLock(registration, slots.filter(s => s.phase === 'author').map(s => ({
    slotId: s.slotId, status: 'frozen', candidateDigest: 'b'.repeat(64),
  })));
  fs.writeFileSync(path.join(root, 'author-lock.json'), canonical(lock));
  let calls = 0;
  t.mock.method(childProcess, 'spawnSync', (file, args, options) => {
    assert.ok(file.endsWith('powershell.exe') && typeof options.env.PREVIEW_PATHS === 'string');
    calls++;
    return { status: 0 };
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll(); syncBuiltinESMExports();
    fs.rmSync(parent, { recursive: true, force: true });
  });
  return { root, registration, slot, lock, operator: { custodyRoot }, reserved: [],
    calls: () => calls, reset: () => { calls = 0; } };
}

test('a name-valid foreign reservation stops rather than becoming trusted process history', t => {
  const f = fixture(t), foreign = f.registration.slots[0];
  fs.writeFileSync(path.join(f.root, 'reservations', `${foreign.slotId}.json`),
    canonical({ registrationDigest: f.registration.registrationDigest, slotId: foreign.slotId }));
  assert.throws(() => reserve(f.root, f.registration, f.slot, f.reserved), error => error.reason === 'custody');
});
test('reservation history is names-only, and a missing known name stops', t => {
  const f = fixture(t), prior = f.registration.slots[0];
  f.reserved.push(prior.slotId);
  const file = path.join(f.root, 'reservations', `${prior.slotId}.json`);
  fs.writeFileSync(file, 'not JSON: this consumed record must never be parsed');
  assert.doesNotThrow(() => reserve(f.root, f.registration, f.slot, f.reserved));
  assert.deepEqual(f.reserved, [prior.slotId, f.slot.slotId]);
  fs.unlinkSync(file);
  assert.throws(() => reserve(f.root, f.registration, f.registration.slots[1], f.reserved),
    error => error.reason === 'custody');
});
test('steady-state final file preparation plus reservation has constant ACL invocation count', t => {
  const f = fixture(t);
  for (const slot of f.registration.slots.slice(0, -1)) {
    f.reserved.push(slot.slotId);
    fs.writeFileSync(path.join(f.root, 'reservations', `${slot.slotId}.json`),
      canonical({ registrationDigest: f.registration.registrationDigest, slotId: slot.slotId }));
  }
  readAuthorLock(f.root, f.registration);
  f.reset();
  prepareExecutionFiles(f.root, f.registration, f.operator, f.slot, f.lock);
  const preparationCalls = f.calls();
  reserve(f.root, f.registration, f.slot, f.reserved);
  t.diagnostic(`Owned final prepare+reserve ACL invocations with 363 earlier reservations: ${f.calls()}`);
  assert.equal(preparationCalls, 4);
  assert.equal(f.calls(), 5);
  assert.equal(f.reserved.length, 364);
  assert.throws(() => reserve(f.root, f.registration, f.slot, f.reserved), error => error.reason === 'allocation-exhausted');
});
test('the actual execution-file preparation path creates only a dry-run request and no reservation', t => {
  const f = fixture(t);
  const prepared = prepareExecutionFiles(f.root, f.registration, f.operator, f.slot, f.lock);
  assert.deepEqual(prepared.request, {
    runRoot: f.root, registrationDigest: f.registration.registrationDigest, slotId: f.slot.slotId, dryRun: true,
  });
  assert.deepEqual(f.reserved, []);
  assert.deepEqual(fs.readdirSync(path.join(f.root, 'reservations')), []);
});

function studyFixture(t) {
  const home = path.join(tmpdir(), `cv-study-${randomUUID()}`);
  fs.mkdirSync(home);
  const put = (name, value) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
    return file;
  };
  const brief = 'Synthetic offline authoring brief.', stub = Buffer.from(
    '---\nname: seat-rotation\ndescription: Synthetic offline fixture.\n---\nThis is a passive test artifact.\n');
  const roots = {
    baseline: path.join(home, 'baseline'), candidate: path.join(home, 'candidate'),
    anthropic: path.resolve(PUBLIC, '..', '..', '..', '..', 'skill-creator-comparison',
      'anthropic-skills', 'skills', 'skill-creator'),
  };
  const creators = {
    baseline: { revision: 'd7be635e127c44d7399ff74b1a08f0c1884b27d2', tree: '5e520992d6d4410a9b8c998842a6edc65865805f' },
    candidate: { revision: '83885b36a09b91333296129064a0cc1a8fae8c03', tree: '0ec51be513be94b8e0494e376649b54607ff38ac' },
    anthropic: { revision: '2dd6bcc0a4733ede749ff44362114a650b66c33a', tree: '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8',
      files: anthropicOffering(roots.anthropic) },
  };
  for (const arm of ['baseline', 'candidate']) {
    put(path.join(arm, 'dist', 'cli', 'index.js'), 'SYNTHETIC CLI: never executed');
    put(path.join(arm, 'node_modules', 'dependency.txt'), 'SYNTHETIC DEPENDENCY');
    creators[arm].files = { 'dist/cli/index.js': sha256('SYNTHETIC CLI: never executed') };
  }
  for (const creator of Object.values(creators)) creator.snapshotSha256 = manifestDigest(creator.files);
  const cases = caseRows().map(row => {
    const input = { guests: [`${row.id}-A`, `${row.id}-B`, `${row.id}-C`], moves: [{ seats: [3, 1, 2], steps: -4 }] };
    const material = { 'prompt.txt': Buffer.from(`Synthetic task ${row.id}.\n`), 'input.json': canonical(input),
      'expected.json': canonical(row.kind === 'negative' ? null : expectedSeats(input)) };
    for (const [file, bytes] of Object.entries(material)) put(path.join('cases', row.id, file), bytes);
    return { ...row, output: row.kind !== 'negative' || row.set === 1 ? 'seats.json' : row.set === 2 ? 'validation.json' : 'namecards.json',
      promptSha256: sha256(material['prompt.txt']), inputSha256: sha256(material['input.json']),
      keySha256: sha256(material['expected.json']) };
  });
  const snapshots = { creators: Object.fromEntries(['baseline', 'candidate'].map(arm => [arm, {
    snapshotSha256: creators[arm].snapshotSha256, commit: creators[arm].revision, gitTree: creators[arm].tree,
    files: Object.entries(creators[arm].files).map(([file, sha256]) => ({ path: file, sha256 })),
  }])) };
  const exclusionDigest = sha256('synthetic exclusion');
  const aliases = new Map(), sources = {};
  for (const [index, name] of SOURCE_FILES.entries()) {
    const bytes = name === 'source-snapshots.json' ? canonical(snapshots) : name === 'commitment.json' ?
      canonical({ schema: 1, study: 'creator-validation-17', cases, corpusDigest: exclusionDigest }) :
      Buffer.from(`Synthetic source ${name}\n`);
    aliases.set(path.resolve(PUBLIC, name), put(path.join('public', `${index}.txt`), bytes));
    sources[name] = sha256(bytes);
  }
  const nodePath = put('node.exe', 'SYNTHETIC NODE'), runtimePath = put('runtime.exe', 'SYNTHETIC RUNTIME');
  const registration = createRegistration({ sources, creators, cases, briefSha256: sha256(brief), exclusionDigest,
    calibrationDigest: sha256('synthetic calibration'), tooling: {
      nodeVersion: 'v26.0.0', nodeSha256: sha256('SYNTHETIC NODE'), sdkVersion: '1.0.34', runtimeVersion: '1.0.112',
      runtimeSha256: sha256('SYNTHETIC RUNTIME'), dependencies: Object.fromEntries(['baseline', 'candidate'].map(arm =>
        [arm, { 'dependency.txt': sha256('SYNTHETIC DEPENDENCY') }])),
    } });
  aliases.set(path.join(PUBLIC, 'registration.json'), put(path.join('public', 'registration.json'), canonical(registration)));
  // Virtualize only public record/source reads. Production files, custody and creator snapshots are never edited.
  for (const name of ['openSync', 'lstatSync']) {
    const real = fs[name];
    t.mock.method(fs, name, (file, ...args) => real(aliases.get(file) ?? file, ...args));
  }
  t.mock.method(childProcess, 'spawnSync', (file, args, options) => {
    assert.ok(file.endsWith('powershell.exe') && options.env?.PREVIEW_PATHS);
    return { status: 0 };
  });
  t.mock.method(childProcess, 'spawn', () => { throw new Error('An offline study attempted to spawn a process'); });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll(); syncBuiltinESMExports();
    fs.rmSync(home, { recursive: true, force: true });
  });
  return { home, registration, roots, brief, stub, aliases, nodePath, runtimePath };
}

async function boundedWait(promise, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), 60000);
    })]);
  } finally { clearTimeout(timer); }
}

async function waitForReceipt(file, message) {
  let poll;
  try {
    await boundedWait(new Promise(resolve => {
      poll = setInterval(() => { if (fs.existsSync(file)) resolve(); }, 1);
    }), message);
  } finally { clearInterval(poll); }
}

test('offline concurrency waits reject instead of hanging when dispatch or receipt persistence fails', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const dispatch = assert.rejects(boundedWait(new Promise(() => {}), 'Three concurrent finals never started'),
    /Three concurrent finals never started/);
  t.mock.timers.tick(60000);
  await dispatch;
  t.mock.method(fs, 'existsSync', () => false);
  const receipt = assert.rejects(waitForReceipt('synthetic-receipt', 'Stopped peer receipt was never persisted'),
    /Stopped peer receipt was never persisted/);
  t.mock.timers.tick(60000);
  await receipt;
});

function fakeStudyDeps(f, mode) {
  const live = [], previews = [], done = [];
  const finals = f.registration.slots.filter(s => s.phase === 'final');
  const stopSlot = finals[0], nearMiss = finals.find(s => s.arm === 'candidate' && s.caseId === 's1-n1');
  let active = 0, maximum = 0, release;
  const three = new Promise(resolve => { release = resolve; });
  const answer = value => ({ code: 0, signal: null, spawnFailed: false, timedOut: false, overflow: false,
    stdout: JSON.stringify(value), stderr: '' });
  return { live, previews, done, maximum: () => maximum, nearMiss, stopSlot, deps: {
    async cli(operator, args, p) {
      if (args[1] === 'doctor') return answer({ ok: true, facts: {
        node: '26.0.0', sdk: '1.0.34', runtime: '1.0.112', model: 'claude-haiku-4.5',
      }, checks: [{ status: 'pass' }] });
      if (args.includes('--dry-run')) return answer({ dryRun: true, maxSessions: 1, interview: false, maxRepairs: 0,
        model: 'claude-haiku-4.5' });
      const id = path.basename(p.base), absent = mode === 'failed-authors' && id === 'author-1-baseline';
      const invalid = mode === 'failed-authors' && id === 'author-1-candidate';
      for (const folder of [p.output, path.join(p.workspace, 'seat-rotation')]) {
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder, 'SKILL.md'), f.stub);
      }
      const folder = path.join(p.record, 'synthetic', 'sessions', '01-draft');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'session.json'), canonical({
        model: 'claude-haiku-4.5', runtime: { sdkVersion: '1.0.34', runtimeVersion: '1.0.112' },
        cleanup: { stopped: true, errors: [] }, status: invalid ? 'failed' : 'completed',
        usable: !invalid, rejectedPermissions: 0, mediation: { unmediated: { outside: 0 } },
        writtenElsewhere: [], premiumRequests: 0.33,
      }));
      const result = answer({ exitCode: 0, validation: { ok: true }, attempts: [{}], usage: { sessions: 1 }, warnings: [] });
      if (absent) result.code = 3;
      if (invalid) result.code = 5;
      return result;
    },
    async runCreatorValidationSlot(request) {
      const bound = nativeRequest(request), { slot } = bound, p = pathsFor(request.runRoot, slot);
      const result = { slotId: slot.slotId, planDigest: f.registration.registrationDigest,
        candidateDigest: bound.options.candidateDigest, status: request.dryRun ? 'dry-run' : 'completed',
        started: !request.dryRun, preflightOK: true, observedModel: request.dryRun ? null : NATIVE.model,
        catalogOK: true, toolsOK: true, uncontaminated: true, estimatedUsd: request.dryRun ? null : 0.01,
        command: { maxUsd: 2, seconds: slot.phase === 'author' ? 900 : 600,
          tools: [...NATIVE.tools, ...(slot.arm === 'none' ? [] : ['Skill'])] },
        localCommand: { numTurns: 0, totalCostUsd: 0 },
        selection: request.dryRun || slot.phase === 'author' || slot.arm === 'none' ? null : 'absent',
        cleanup: { rootExitedCleanly: true, descendantsAbsent: true, privateStageRemoved: true },
        saveWarnings: [] };
      if (request.dryRun) { previews.push(slot.slotId); return result; }
      live.push(slot.slotId);
      if (slot.phase === 'author') fs.writeFileSync(path.join(p.workspace, 'seat-rotation', 'SKILL.md'), f.stub);
      else {
        const input = JSON.parse(fs.readFileSync(path.join(p.workspace, 'input.json')));
        assert.ok(input.guests.every(guest => guest.startsWith(slot.caseId + '-')));
        const pin = f.registration.cases.find(c => c.id === slot.caseId);
        assert.equal(bound.options.fixtureSha256, pin.inputSha256);
        if (pin.kind !== 'negative') fs.writeFileSync(path.join(p.workspace, 'seats.json'), canonical(expectedSeats(input)));
      }
      if (mode === 'author-binding-stop' && slot.phase === 'author') {
        fs.appendFileSync(path.join(request.runRoot, 'operator.json'), ' ');
        result.status = 'infra-invalid'; result.reason = 'collection';
      }
      if (slot.phase === 'final') {
        active++; maximum = Math.max(maximum, active);
        if (active === 3) release();
        if (['fixture-stop', 'unsafe-fixture', 'binding-stop'].includes(mode)) {
          if (slot.slotId === stopSlot.slotId) {
            await boundedWait(three, `${mode}: three concurrent finals never started`);
            if (mode === 'fixture-stop') fs.writeFileSync(path.join(p.workspace, 'input.json'), '{}\n');
            else if (mode === 'unsafe-fixture') {
              fs.unlinkSync(path.join(p.workspace, 'input.json'));
              fs.mkdirSync(path.join(p.workspace, 'input.json'));
            } else fs.appendFileSync(path.join(request.runRoot, 'operator.json'), ' ');
            result.status = 'infra-invalid'; result.reason = 'collection'; result.selection = slot.arm === 'none' ? null : 'unknown';
          } else await waitForReceipt(pathsFor(request.runRoot, stopSlot).receipt,
            `${mode}: stopped peer receipt was never persisted`);
        } else await new Promise(resolve => setTimeout(resolve, 1));
        if (mode === 'near-miss-timeout' && slot.slotId === nearMiss.slotId) {
          result.status = 'timeout'; result.reason = null; result.selection = 'unknown';
          result.postLimitCollection = { verified: true, terminalReason: 'hang-timeout', infrastructureUnknown: false };
        }
        if (mode === 'last-source-change' && slot.slotId === finals.at(-1).slotId) {
          fs.appendFileSync(f.aliases.get(path.join(PUBLIC, 'runner.mjs')), 'synthetic mutation');
          result.status = 'infra-invalid'; result.reason = 'collection'; result.selection = slot.arm === 'none' ? null : 'unknown';
        }
        if (mode === 'unknown-cap') {
          result.status = 'infra-invalid'; result.reason = 'unattributable'; result.selection = slot.arm === 'none' ? null : 'unknown';
          result.uncontaminated = false; result.observations = { outputLimitHits: 1, outsideRequestRefused: 0 };
        }
        active--;
      }
      result.inventory = [...treeFiles(p.workspace)].map(([file, bytes]) => ({ path: file, sha256: sha256(bytes), bytes: bytes.length }));
      done.push(slot.slotId);
      return result;
    },
  } };
}

test('the actual study dispatcher runs complete and stopped studies with offline, binder-realistic results', { timeout: 300000 }, async t => {
  const f = studyFixture(t);
  for (const mode of ['complete', 'near-miss-timeout', 'failed-authors', 'fixture-stop', 'unsafe-fixture', 'binding-stop',
    'author-binding-stop', 'unknown-cap', 'last-source-change']) {
    await t.test(mode, { timeout: 300000 }, async () => {
      const fake = fakeStudyDeps(f, mode), root = path.join(f.home, mode);
      const report = await runStudyWith(fake.deps, { root, registrationDigest: f.registration.registrationDigest,
        creatorRoots: f.roots, nodePath: f.nodePath, runtimePath: f.runtimePath,
        custodyRoot: path.join(f.home, 'cases'), brief: f.brief, dryRun: false });
      assert.equal(report.receipts.length, 364);
      assert.deepEqual(report.receipts.map(r => r.sequence), f.registration.slots.map(s => s.sequence));
      for (const receipt of report.receipts) {
        const slot = f.registration.slots[receipt.sequence - 1];
        assert.equal(receipt.row.caseId, slot.caseId);
        if (slot.arm === 'none' && receipt.row.status === 'graded') assert.equal(receipt.row.selection, 'not-loaded');
      }
      assert.equal(fake.done.length, fake.live.length, 'all in-flight fake native work must be drained');
      const finalCalls = fake.live.filter(id => id.startsWith('final-'));
      if (mode === 'near-miss-timeout') {
        assert.equal(report.stopped, false);
        assert.equal(finalCalls.length, 342);
        const receipt = report.receipts.find(r => r.slotId === fake.nearMiss.slotId);
        assert.equal(receipt.terminalReason, 'hang-timeout');
        assert.equal(receipt.infrastructureUnknown, false);
        assert.equal(receipt.row.selection, null);
        assert.equal(report.report.rates.candidate['near-miss'].missing, 1);
        assert.equal(report.report.eligible, false);
        assert.equal(report.report.verdict, 'inconclusive');
        assert.equal(report.report.verdictReason, 'Not eligible: missing finals 1 (positive 0, near-miss 1).');
      } else if (mode === 'complete') {
        assert.equal(report.stopped, false);
        assert.equal(finalCalls.length, 342);
        assert.equal(report.report.eligible, true);
      } else if (mode === 'failed-authors') {
        assert.equal(report.stopped, false);
        const lock = readAuthorLock(root, f.registration);
        const eligible = f.registration.slots.filter(s => s.phase === 'final' &&
          (s.arm === 'none' || lock.drafts.find(d => d.slotId === `author-${s.draft}-${s.arm}`).status === 'frozen'));
        const proof = JSON.parse(fs.readFileSync(path.join(root, 'concurrency-proof.json')));
        assert.deepEqual(proof.slotIds, eligible.slice(0, 3).map(s => s.slotId));
        for (const slot of f.registration.slots.filter(s => s.phase !== 'author' && s.draft === 1 &&
          ['baseline', 'candidate'].includes(s.arm))) {
          assert.ok(!fake.previews.includes(slot.slotId) && !fake.live.includes(slot.slotId));
          const receipt = report.receipts.find(r => r.slotId === slot.slotId);
          assert.equal(receipt.row.status, slot.arm === 'baseline' ? 'author-failed' : 'not-started');
          assert.equal(receipt.stopReason, null);
        }
      } else if (mode === 'unknown-cap') {
        // Each unknown session only drops out of scoring until the cap (more than 36.4 of 364) is exceeded.
        const unknown = report.receipts.filter(r => r.unattributable);
        assert.equal(unknown.filter(r => r.stopReason === null).length, 36);
        assert.ok(unknown.length >= 37 && unknown.every(r => [null, 'unknown-session-cap'].includes(r.stopReason)));
        assert.ok(unknown.every(r => r.contamination === false && r.infrastructureUnknown === true && r.row.status === 'infra-invalid'));
        assert.ok(unknown.every(r => r.observations.outputLimitHits === 1));
        assert.equal(report.stopped, true);
        assert.equal(report.stopReason, 'unknown-session-cap');
        assert.ok(finalCalls.length < 40);
      } else {
        const terminalReason = mode === 'fixture-stop' ? 'fixture' : mode === 'unsafe-fixture' ? 'post-slot-unverified' :
          mode.includes('binding') ? 'binding-changed' : 'source-change';
        const stopReason = mode === 'fixture-stop' ? 'contamination' :
          mode.includes('binding') || mode === 'unsafe-fixture' ? 'custody' : 'source-change';
        assert.equal(report.stopped, true);
        assert.equal(report.stopReason, stopReason);
        const id = mode === 'last-source-change' ? f.registration.slots.at(-1).slotId :
          mode === 'author-binding-stop' ? 'author-1-anthropic' : fake.stopSlot.slotId;
        const receipt = report.receipts.find(r => r.slotId === id);
        assert.equal(receipt.terminalReason, terminalReason);
        assert.equal(receipt.nativeTerminalReason, 'collection');
        assert.equal(receipt.contamination, true);
        if (!['last-source-change', 'author-binding-stop'].includes(mode)) {
          assert.equal(finalCalls.length, 3, 'no dispatch after the first stopped slot');
          assert.equal(fake.maximum(), 3);
        }
      }
      const out = path.join(f.home, `${mode}-published`);
      const exported = exportRun({ runRoot: root, out, registration: f.registration });
      const replayed = replay({ dir: out, registration: f.registration });
      // Even an intentionally stopped study persists a full report; only persistence failures use stopped-incomplete.
      assert.equal(exported.form, 'report');
      assert.equal(replayed.form, 'report');
      assert.equal(replayed.ok, true);
      assert.equal(replayed.analysisReplayed, true);
      assert.equal(exported.verdict, report.report.verdict);
      assert.equal(replayed.verdict, report.report.verdict);
    });
  }
});
