import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { FINAL_TASK_IDS } from './study.mjs';
import { FINAL, RESERVE, STUDY_ID, json, sha } from './run-config.mjs';
import { createLedger, ledgerFile } from './ledger.mjs';
import { verifyFrozen } from './import.mjs';
import { analysisInput, approveDevelopment, finalAnalysis, finalPreview, planFinal, recheckDevelopmentSelection, reserveFor, runFinal,
  settlementStopReason } from './final.mjs';
import { main } from './run.mjs';
import { GuardFailure, NOT_STARTED, NOT_STARTED_REASON } from './preflight-retry.mjs';
import * as io from '../execute-study.mjs';

function scratch(t) {
  const dir = path.join(process.cwd(), `.look-alikes-final-${randomUUID()}`);
  fs.mkdirSync(dir);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function requestSet() {
  return Array.from({ length: FINAL.positives }, (_, i) => ({ id: `positive-p${String(i + 1).padStart(2, '0')}`,
    kind: 'positive', prompt: `Synthetic matching request ${i + 1}` })).concat(
    Array.from({ length: FINAL.nearMisses }, (_, i) => ({ id: `near-miss-n${String(i + 1).padStart(2, '0')}`,
      kind: 'near-miss', prompt: `Synthetic look-alike request ${i + 1}` })));
}

function makePlan() {
  const tasks = FINAL_TASK_IDS.map(id => ({ id }));
  const requests = new Map(FINAL_TASK_IDS.map(id => [id, requestSet()]));
  return planFinal(tasks, requests, 'offline-test-seed', FINAL_TASK_IDS);
}
const HERE = path.dirname(fileURLToPath(import.meta.url));

function fixture(t, { revision = false, decision = 'ADVANCE' } = {}) {
  const root = scratch(t), study = path.join(root, 'study'), devRun = path.join(root, 'dev-run');
  fs.mkdirSync(study);
  fs.mkdirSync(devRun);
  const commit = 'a'.repeat(40), runnerCommit = 'e'.repeat(40);
  const sealFile = path.join(study, revision ? 'dev-revision-seal.json' : 'dev-seal.json');
  const bindingFile = path.join(study, revision ? 'dev-revision-run.json' : 'dev-run.json');
  const seal = { study: STUDY_ID, stage: 'dev', revision, runnerCommit, pins: { arms: { candidate: { commit } } } };
  fs.writeFileSync(sealFile, json(seal));
  const manifestSha256 = sha(fs.readFileSync(sealFile));
  fs.writeFileSync(bindingFile, json({ run: devRun, manifestSha256 }));
  const gate = { manifestSha256, candidateCommit: commit, revision, decision };
  fs.writeFileSync(path.join(devRun, 'gate.json'), json(gate));
  fs.writeFileSync(path.join(devRun, 'run.json'), json({ study: STUDY_ID, stage: 'dev', runnerCommit, candidateCommit: commit, revision, manifestSha256 }));
  let currentGate = gate;
  const deps = { devSealFile: () => sealFile, devBindingFile: () => bindingFile, gateFromRun: () => currentGate };
  return { study, devRun, deps, get gate() { return currentGate; }, set gate(value) {
    currentGate = value;
    fs.writeFileSync(path.join(devRun, 'gate.json'), json(value));
  } };
}

function completeReceipts(plan) {
  const receipts = new Map();
  for (const task of plan.tasks) {
    for (const draft of task.candidateDrafts) {
      receipts.set(`draft:${task.task}:${draft.creator}:${draft.draft}`, { outcome: 'frozen', candidateDigest: 'b'.repeat(64) });
    }
    for (const draft of task.primaryDrafts) {
      receipts.set(`correct:${task.task}:${draft.creator}:${draft.draft}`, { scored: true, correct: true, strict: true });
      for (const request of task.requests) {
        receipts.set(`trigger:${task.task}:${draft.creator}:${draft.draft}:${request.id}`, {
          scored: true, loaded: draft.creator === 'skillforge' && request.kind === 'near-miss',
          loadedAnyTime: false,
        });
      }
    }
    receipts.set(`control:${task.task}:ideal:1`, { rows: [
      { arm: 'with_skill', status: 'graded', correct: true, strictPass: true },
      { arm: 'without_skill', status: 'graded', correct: false, strictPass: false },
    ] });
  }
  return receipts;
}

function finalRunFixture(t, { maxUsd = 0.21, guard = async () => {}, onDispatch, revision = false,
  openCandidateCommit = 'a'.repeat(40) } = {}) {
  const state = fixture(t, { revision, decision: 'ADVANCE' }), root = path.dirname(state.study), run = path.join(root, 'final-run');
  const finalRequests = path.join(root, 'private-final-requests');
  fs.mkdirSync(finalRequests);
  for (const id of FINAL_TASK_IDS) {
    fs.writeFileSync(path.join(finalRequests, `${id}.json`), json({
      positives: Array.from({ length: 8 }, (_, i) => `matching ${i + 1}`),
      nearMisses: Array.from({ length: 12 }, (_, i) => `different job ${i + 1}`),
    }));
  }
  const dispatches = [], paidLaunches = [], openCalls = [];
  const dependencies = {
    ...state.deps,
    openSealedStudy: async request => {
      openCalls.push(request);
      return {
        manifest: { runnerCommit: 'e'.repeat(40), pins: { arms: { candidate: { commit: openCandidateCommit } } } },
        guard: async () => guard(finalRequests),
      };
    },
    withSealedRun: async (options, deps, fn) => {
      if (fs.existsSync(path.join(options.run, 'stop.json'))) throw new Error('stopped: existing durable stop');
      const sealed = await deps.openSealedStudy(options, deps);
      fs.mkdirSync(options.run, { recursive: true });
      const ledger = createLedger(options.maxUsd, [], entry => fs.appendFileSync(ledgerFile(options.run), `${JSON.stringify(entry)}\n`));
      const runLedger = { ...ledger, run: async (spec, launch) => {
        dispatches.push(spec.unit);
        return onDispatch ? onDispatch(ledger, spec, launch, paidLaunches)
          : ledger.run(spec, async () => { paidLaunches.push(spec.unit); return assert.fail('unexpected unit launch'); });
      } };
      return fn({ ...sealed, studyDir: options.study, run: options.run, finalRequests, manifestSha256: 'd'.repeat(64),
        requestFile: (_split, id) => path.join(finalRequests, `${id}.json`), io, ledger: runLedger, bind: () => {},
        guard: sealed.guard, stop: (reason, kind) => {
          fs.writeFileSync(path.join(options.run, 'stop.json'), json({ reason, kind }));
          return { stopped: reason, kind };
        } });
    },
  };
  const options = { study: state.study, run, devRun: state.devRun, maxUsd, authorizeAiUse: true, ...(revision ? { revision: true } : {}) };
  return { options, dependencies, dispatches, paidLaunches, openCalls };
}

test('final plan fixes 3 drafts, 8+12 requests, controls and separate calibration counts', () => {
  const plan = makePlan(), preview = finalPreview();
  assert.equal(plan.tasks.length, 32);
  assert.equal(plan.order.filter(unit => unit.startsWith('draft:')).length, 96);
  assert.equal(plan.order.filter(unit => unit.startsWith('correct:')).length, 192);
  assert.equal(plan.order.filter(unit => unit.startsWith('control:')).length, 32);
  assert.equal(plan.order.filter(unit => unit.startsWith('trigger:')).length, 3840);
  assert.equal(plan.calibration.length, 1920);
  assert.equal(plan.order.length, 6080);
  for (const task of plan.tasks) {
    for (let i = 0; i < task.primaryDrafts.length; i += 2) {
      assert.notEqual(task.primaryDrafts[i].creator, task.primaryDrafts[i + 1].creator);
    }
  }
  assert.ok(plan.order.slice(-plan.calibration.length).every(unit => unit.startsWith('calibration:')));
  assert.deepEqual(preview.sessions, { candidateDrafts: 96, correctness: 256, skillChoice: 3840, calibration: 1920 });
  assert.deepEqual(preview.reservationUsd, { candidateDrafts: 19.2, correctness: 7.68, skillChoice: 76.8, calibration: 38.4 });
  assert.equal(preview.nominalReservationUsd, 142.08);
  assert.match(preview.capSemantics, /cannot be prevented or bounded/);
  assert.equal(reserveFor('control:task:ideal:1'), 2 * RESERVE.correct);
});

test('development selection accepts only gate-approved seals and binds commit, run and revision', t => {
  const advanced = fixture(t, { decision: 'ADVANCE' });
  assert.equal(approveDevelopment({ ...advanced, revision: false }, advanced.deps).decision, 'ADVANCE');
  const initial = fixture(t, { decision: 'INCONCLUSIVE' });
  const selected = approveDevelopment({ ...initial, revision: false }, initial.deps);
  assert.equal(selected.decision, 'INCONCLUSIVE');
  assert.equal(selected.runnerCommit, 'e'.repeat(40));
  assert.equal(selected.candidateCommit, 'a'.repeat(40));
  assert.equal(selected.revision, false);
  assert.deepEqual(recheckDevelopmentSelection({ ...initial, revision: false }, selected, initial.deps), selected);
  const revision = fixture(t, { revision: true, decision: 'ADVANCE' });
  assert.equal(approveDevelopment({ ...revision, revision: true }, revision.deps).revision, true);
  for (const decision of ['INCONCLUSIVE', 'NOT ADVANCED']) {
    const rejected = fixture(t, { revision: true, decision });
    assert.throws(() => approveDevelopment({ ...rejected, revision: true }, rejected.deps), /does not approve/);
  }
});

test('development gate and candidate pin drift refuse selection and resume', t => {
  const state = fixture(t), options = { ...state, revision: false }, selected = approveDevelopment(options, state.deps);
  state.gate = { ...state.gate, decision: 'NOT ADVANCED' };
  assert.throws(() => recheckDevelopmentSelection(options, selected, state.deps), /does not approve/);

  const pin = fixture(t), pinOptions = { ...pin, revision: false };
  fs.writeFileSync(path.join(pin.devRun, 'run.json'), json({
    study: STUDY_ID, stage: 'dev', runnerCommit: 'e'.repeat(40), candidateCommit: 'c'.repeat(40), revision: false,
    manifestSha256: sha(fs.readFileSync(pin.deps.devSealFile())),
  }));
  assert.throws(() => approveDevelopment(pinOptions, pin.deps), /run binding differs/);

  const pinDrift = fixture(t), selectedOptions = { ...pinDrift, revision: false };
  const approved = approveDevelopment(selectedOptions, pinDrift.deps);
  const runFile = path.join(pinDrift.devRun, 'run.json'), binding = JSON.parse(fs.readFileSync(runFile, 'utf8'));
  binding.candidateCommit = 'c'.repeat(40);
  fs.writeFileSync(runFile, json(binding));
  assert.throws(() => recheckDevelopmentSelection(selectedOptions, approved, pinDrift.deps), /run binding differs/);
});

test('runFinal refuses a final-seal candidate-pin mismatch before dispatch', async t => {
  const { options, dependencies, dispatches, openCalls } = finalRunFixture(t, { openCandidateCommit: 'b'.repeat(40) });
  await assert.rejects(runFinal(options, dependencies), /selected development revision is not the final candidate pin/);
  assert.equal(openCalls.length, 1);
  assert.equal(dispatches.length, 0);
});

test('runFinal forwards the selected revision to openSealedStudy', async t => {
  const { options, dependencies, dispatches, openCalls } = finalRunFixture(t, {
    revision: true, guard: async () => { throw new Error('stop after opening revision seal'); },
  });
  const result = await runFinal(options, dependencies);
  assert.equal(result.status, 'stopped');
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0].revision, true);
  assert.equal(dispatches.length, 0);
});

test('CLI final dry-run prints the selected gate and budget without reading requests or launching sessions', async t => {
  const state = fixture(t), run = path.join(path.dirname(state.study), 'preview-run');
  const output = [];
  const code = await main(['final', '--study', state.study, '--run', run, '--dev-run', state.devRun,
    '--max-usd', '30', '--dry-run'], { ...state.deps, out: text => output.push(text) });
  assert.equal(code, 0);
  const preview = JSON.parse(output.join(''));
  assert.equal(preview.dryRun, true);
  assert.equal(preview.development.decision, 'ADVANCE');
  assert.equal(preview.nominalReservationUsd, 142.08);
  assert.deepEqual(preview.sessions, { candidateDrafts: 96, correctness: 256, skillChoice: 3840, calibration: 1920 });
});

test('fresh archive verifies published provenance and remains byte-identical to source archive', () => {
  const source = path.resolve(HERE, '..', 'look-alikes', 'frozen');
  const copied = path.join(HERE, 'frozen');
  const checked = verifyFrozen(HERE);
  assert.equal(checked.ok, true, checked.problems.join('; '));
  const inventory = JSON.parse(fs.readFileSync(path.join(copied, 'inventory.json'), 'utf8'));
  for (const creator of ['anthropic', 'skillforge']) {
    const drafts = inventory.drafts.filter(draft => draft.creator === creator);
    assert.equal(drafts.length, 96);
    assert.ok(drafts.every(draft => draft.outcome === 'frozen'));
  }
  const hashes = root => {
    const visit = dir => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return visit(file);
      return [[path.relative(root, file), createHash('sha256').update(fs.readFileSync(file)).digest('hex')]];
    });
    return visit(root);
  };
  assert.deepEqual(hashes(copied), hashes(source));
});

test('calibration is kept separate from unchanged verdict analysis', () => {
  const plan = makePlan(), receipts = completeReceipts(plan), context = { studyDir: HERE, io };
  const before = finalAnalysis(context, plan, receipts);
  assert.equal(before.complete, 32);
  const input = analysisInput(context, plan, receipts);
  assert.equal(input[0].ideal.scored, 1);
  assert.equal(input[0].control.correct, 0);
  for (const unit of plan.calibration) receipts.set(unit, { started: true, scored: true, loaded: true, loadedAnyTime: true });
  const after = finalAnalysis(context, plan, receipts);
  assert.deepEqual(after, before);
});

test('analysis preserves incomplete trials and failed-draft sensitivity', () => {
  const plan = makePlan(), ctx = { studyDir: HERE, io };
  const partial = completeReceipts(plan), task = plan.tasks[0], candidatePositive = task.requests.filter(request => request.kind === 'positive');
  for (const request of candidatePositive.slice(0, 2)) {
    partial.delete(`trigger:${task.task}:skillforge:1:${request.id}`);
  }
  const incomplete = finalAnalysis(ctx, plan, partial);
  assert.equal(incomplete.complete, 31);

  const failed = completeReceipts(plan);
  failed.set(`draft:${task.task}:skillforge:1`, { outcome: 'invalid', reason: 'archived as failed' });
  const failedAnalysis = finalAnalysis(ctx, plan, failed);
  const row = failedAnalysis.rows.find(result => result.task === task.task);
  assert.equal(row.complete, true);
  assert.equal(row.creators.skillforge.failed.length, 1);
  assert.equal(row.creators.skillforge.correct, 2);
});

test('a draft whose every launch stopped at pre-flight leaves its task incomplete instead of counting as a failed draft', () => {
  const plan = makePlan(), task = plan.tasks[0], receipts = completeReceipts(plan);
  receipts.set(`draft:${task.task}:skillforge:1`, { outcome: NOT_STARTED, reason: NOT_STARTED_REASON });
  const analysis = finalAnalysis({ studyDir: HERE, io }, plan, receipts);
  assert.equal(analysis.complete, 31);
  assert.equal(analysis.rows.find(result => result.task === task.task).complete, false);
});

test('final drafts that never get past pre-flight count as unscored, so three in a row stop the run without a breach', async t => {
  const { options, dependencies, dispatches } = finalRunFixture(t, { maxUsd: 1,
    onDispatch: (ledger, spec) => ledger.run(spec, async () => ({ outcome: NOT_STARTED, reason: NOT_STARTED_REASON, costUsd: null,
      attempts: [1, 2, 3].map(attempt => ({ attempt, notStarted: true, reason: 'pre-flight failed: Model' })) })) });
  const result = await runFinal(options, dependencies);
  const ledger = fs.readFileSync(ledgerFile(options.run), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(dispatches.length, 3);
  assert.ok(dispatches.every(unit => /^draft:/.test(unit)));
  assert.equal(result.status, 'stopped');
  assert.match(result.reason, /3 unscored trials in a row/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'stop.json'), 'utf8')).kind, 'unscored');
  assert.deepEqual(ledger.filter(entry => entry.type === 'settle').map(entry => entry.usd), [RESERVE.draft, RESERVE.draft, RESERVE.draft]);
});

test('over-cap settlement is charged, stops the final runner, and prevents another dispatch', async () => {
  const ledger = createLedger(0.03), cap = 0.03;
  await ledger.run({ unit: 'trigger:task:skillforge:1:q1', reserveUsd: 0.02 },
    () => ({ started: true, scored: true, costUsd: 0.05 }));
  assert.equal(ledger.spent(), 0.05);
  assert.match(settlementStopReason(ledger, cap, 'trigger:task:skillforge:1:q1'), /exceeded after settlement/);
  assert.equal(await ledger.run({ unit: 'trigger:task:skillforge:1:q2', reserveUsd: 0.02 },
    () => assert.fail('over-cap settlement must stop further launches')), null);
});

test('final stage writes a stopped result when its first reservation cannot fit', async t => {
  const { options, dependencies, dispatches } = finalRunFixture(t, { maxUsd: 0.19,
    onDispatch: async () => null });
  const result = await runFinal(options, dependencies);
  assert.equal(dispatches.length, 1);
  assert.equal(result.status, 'stopped');
  assert.match(result.reason, /spend ceiling/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'final-result.json'), 'utf8')).status, 'stopped');
});

test('runFinal records an over-cap settlement and stops before dispatching the next unit', async t => {
  const cap = 0.21, charge = 0.25;
  const { options, dependencies, dispatches } = finalRunFixture(t, { maxUsd: cap,
    onDispatch: (ledger, spec, _launch, paidLaunches) => ledger.run(spec, async () => {
      paidLaunches.push(spec.unit);
      return { started: true, costUsd: charge, outcome: 'synthetic-paid-unit' };
    }) });
  const result = await runFinal(options, dependencies);
  const ledger = fs.readFileSync(ledgerFile(options.run), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const settlement = ledger.find(entry => entry.type === 'settle');
  assert.equal(dispatches.length, 1);
  assert.match(dispatches[0], /^draft:.+:skillforge:1$/);
  assert.equal(settlement.usd, charge);
  assert.equal(settlement.receipt.chargedUsd, charge);
  assert.equal(result.status, 'stopped');
  assert.equal(result.spentUsd, charge);
  assert.match(result.reason, /exceeded after settlement/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'final-result.json'), 'utf8')).status, 'stopped');
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'stop.json'), 'utf8')).kind, 'budget');
});

test('runFinal settles an interrupted unit as non-replayable and its durable stop blocks re-entry', async t => {
  const { options, dependencies, dispatches, paidLaunches } = finalRunFixture(t, {
    onDispatch: (ledger, spec, _launch, started) => ledger.run(spec, async () => {
      started.push(spec.unit);
      throw new Error('simulated executor interruption');
    }),
  });
  const result = await runFinal(options, dependencies);
  const ledger = fs.readFileSync(ledgerFile(options.run), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const reservation = ledger.find(entry => entry.type === 'reserve'), settlement = ledger.find(entry => entry.type === 'settle');
  assert.equal(result.status, 'stopped');
  assert.match(result.reason, /failed before a durable result/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'final-result.json'), 'utf8')).status, 'stopped');
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'stop.json'), 'utf8')).kind, 'failure');
  assert.ok(reservation);
  assert.equal(settlement.source, 'interrupted');
  assert.equal(settlement.receipt.outcome, 'interrupted');
  assert.equal(settlement.receipt.started, true);
  assert.deepEqual(paidLaunches, [reservation.unit]);
  const attemptsBeforeReentry = dispatches.length;
  await assert.rejects(runFinal(options, dependencies), /stopped: existing durable stop/);
  assert.equal(dispatches.length, attemptsBeforeReentry);
  assert.deepEqual(paidLaunches, [reservation.unit]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'final-result.json'), 'utf8')).status, 'stopped');
});

test('a stop found before a relaunch is a custody stop, as before a unit; the unit settles as interrupted and is never relaunched', async t => {
  const { options, dependencies, dispatches, paidLaunches } = finalRunFixture(t, {
    onDispatch: (ledger, spec, _launch, started) => ledger.run(spec, async () => {
      started.push(spec.unit);
      throw new GuardFailure(new Error('stopped: operator stop'));
    }),
  });
  const result = await runFinal(options, dependencies);
  const ledger = fs.readFileSync(ledgerFile(options.run), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(result.status, 'stopped');
  assert.match(result.reason, /^custody verification failed before draft:.+: stopped: operator stop$/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'stop.json'), 'utf8')).kind, 'custody');
  assert.deepEqual(ledger.map(entry => [entry.type, entry.unit, entry.source ?? null]),
    [['reserve', paidLaunches[0], null], ['settle', paidLaunches[0], 'interrupted']]);
  const attemptsBeforeReentry = dispatches.length;
  await assert.rejects(runFinal(options, dependencies), /stopped: existing durable stop/);
  assert.equal(dispatches.length, attemptsBeforeReentry);
  assert.equal(paidLaunches.length, 1);
});

test('a custody stop is durable and blocks any resumed unit dispatch', async t => {
  const { options, dependencies, dispatches } = finalRunFixture(t, { guard: async finalRequests => { throw new Error(`simulated holdout drift at ${finalRequests}`); },
    onDispatch: async () => assert.fail('custody stop must precede every paid unit') });
  const result = await runFinal(options, dependencies);
  const stop = fs.readFileSync(path.join(options.run, 'stop.json'), 'utf8');
  const finalResult = fs.readFileSync(path.join(options.run, 'final-result.json'), 'utf8');
  assert.equal(result.status, 'stopped');
  assert.match(result.reason, /custody verification failed before/);
  assert.ok(!result.reason.includes(path.join(path.dirname(options.run), 'private-final-requests')));
  assert.equal(dispatches.length, 0);
  assert.equal(JSON.parse(finalResult).status, 'stopped');
  assert.equal(JSON.parse(stop).kind, 'custody');
  assert.ok(!stop.includes(path.join(path.dirname(options.run), 'private-final-requests')));
  assert.ok(!finalResult.includes(path.join(path.dirname(options.run), 'private-final-requests')));
  await assert.rejects(runFinal(options, dependencies), /stopped: existing durable stop/);
  assert.equal(dispatches.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.run, 'final-result.json'), 'utf8')).status, 'stopped');
});

test('archive verification rejects a changed inventory before final planning', t => {
  const root = scratch(t);
  const copied = path.join(root, 'study');
  fs.mkdirSync(copied);
  fs.cpSync(path.join(HERE, 'frozen'), path.join(copied, 'frozen'), { recursive: true });
  const task = FINAL_TASK_IDS[0];
  const archivedSkill = path.join(copied, 'frozen', task, 'anthropic-1', task, 'SKILL.md');
  fs.appendFileSync(archivedSkill, ' ');
  assert.equal(verifyFrozen(copied).ok, false);
});
