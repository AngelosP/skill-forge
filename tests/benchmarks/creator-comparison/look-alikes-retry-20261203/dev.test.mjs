import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import * as custody from '../execute-study.mjs';
import * as operator from '../head-to-head/operator.mjs';
import { brief, runSkillforgeDraft as pinnedDraft, skillforgeOutcome } from '../head-to-head/authoring.mjs';
import { loadRequests } from '../head-to-head/run-trigger.mjs';
import { unscoredStop } from '../head-to-head/operator-study.mjs';
import { planDev, runCorrectness, runDev, runSkillChoice, unitDir } from './dev.mjs';
import { calibrationSummary, countScoredTrial } from './final.mjs';
import { gateFromRun } from './gate.mjs';
import { readLedger } from './ledger.mjs';
import { NOT_STARTED, NOT_STARTED_REASON } from './preflight-retry.mjs';
import { devBindingFile } from './seal.mjs';
import { main } from './run.mjs';
import { DEV, MODEL, RESERVE, assertRunning, fileBytes, readJson, sha } from './run-config.mjs';

const seed = 'look-alikes-dev-20261129';
const tasks = Array.from({ length: 8 }, (_, i) => ({ id: `fake-task-${i}`, description: `Write "r\u00e9sum\u00e9-${i}" next to input.json.\n\nUse the path rules verbatim: folder\\name.` }));
const requests = new Map(tasks.map(t => [t.id, loadRequests({
  positives: Array.from({ length: 4 }, (_, n) => `matching ${n}`), nearMisses: Array.from({ length: 8 }, (_, n) => `look-alike ${n}`),
}, t.id, DEV)]));
const makeCase = (t, suppliedSeed) => {
  assert.equal(suppliedSeed, seed);
  return { prompt: `Original correctness request for ${t.id}.`, fixture: '{"x":4}\n', outputs: [{ name: 'out.json', format: 'json', text: '4\n' }] };
};
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
}
// The stderr.txt of the unit that stopped look-alikes-restart-20261203: the pinned tool's model check could not read the list.
const OBSERVED_STDERR = 'skillforge: Model: The model list could not be read: Request models.list failed with message: GenericFailure, ' +
  '{"kind":"network","message":"Model catalog request timed out after 30000ms"}\n' +
  'Check the network connection and your sign-in, then run the command again.\n';
/** What the pinned tool leaves when a pre-flight check fails: an empty sandbox root, then `leave` for a near miss. */
function stoppedAtPreflight({ code = 1, stdout = '', stderr = OBSERVED_STDERR, leave } = {}, paths) {
  fs.mkdirSync(paths.sandbox, { recursive: true });
  if (leave) write(path.join(paths[leave], 'left.txt'), 'left behind');
  return { status: code, stdout, stderr };
}

function fixture(t, { wrongObserved = false, loseDrafts = false, taskCount = tasks.length, preflight = () => null } = {}) {
  const root = path.join(os.tmpdir(), `.look-alikes-dev-${randomUUID()}`), study = path.join(root, 'study'), run = path.join(root, 'run');
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  fs.mkdirSync(study, { recursive: true });
  const pins = { arms: Object.fromEntries(['old', 'candidate'].map(arm => [arm, { dir: path.join(root, arm), commit: arm }])) };
  let startedTrials = 0;
  const calls = [], sent = [], tools = {}, events = [], launches = new Map(), io = { ...custody,
    schemas: { manifestSchema: { parse: x => x }, runRecordSchema: { parse: x => x } }, accounting: () => ({ cost: 0.1 }) };
  const failure = unit => {
    launches.set(unit, (launches.get(unit) ?? 0) + 1);
    events.push(`launch:${unit}`);
    return preflight(unit, launches.get(unit));
  };
  function launch(arm, args, dir) {
    assert.equal(arm, 'candidate');
    const opt = name => args[args.indexOf(name) + 1], dryRun = args.includes('--dry-run'), isTrigger = args[0] === 'trigger';
    const skill = args[2], suiteFile = opt('--suite'), bytes = fileBytes(suiteFile), suite = JSON.parse(bytes), q = suite.cases[0];
    const out = opt('--out'), model = opt('--model'), id = 'benchmark-001', root = path.join(out, id);
    const benchmarkCase = path.join(root, 'cases', q.id, 'with_skill', 'trial-001');
    assert.equal(model, MODEL.executor);
    assert.equal(opt('--max-runs'), '1');
    assert.equal(opt('--concurrency'), '1');
    assert.ok(!args.includes('--baseline'));
    const answer = { model, dryRun, arms: ['with_skill'], repeats: 1, cases: [q.id], sessions: 1, trials: 1, concurrency: 1,
      graderSessions: 0, comparisonSessions: 0, skill: { dir: skill }, outDir: out,
      ...(isTrigger ? { triggerRule: opt('--trigger-rule') } : { activationMode: opt('--activation') }) };
    if (dryRun) return { status: 0, stdout: JSON.stringify(answer), stderr: '' };
    const unit = path.relative(path.join(run, 'units'), dir).split(path.sep).join(':');
    calls.push(unit);
    const stopped = failure(unit);
    if (stopped) return stoppedAtPreflight(stopped, { sandbox: opt('--sandbox-root'), out });
    const fixture = fileBytes(path.join(path.dirname(suiteFile), ...q.fixture.split('/'), 'input.json'));
    assert.equal(fixture.toString(), '{"x":4}\n');
    write(path.join(benchmarkCase, 'events.jsonl'), JSON.stringify({ type: 'user.message', data: { content: q.prompt } }) + '\n');
    const files = io.inventory(skill), digest = io.treeDigest(files);
    startedTrials++;
    const wrong = isTrigger && (typeof wrongObserved === 'function' ? wrongObserved(startedTrials) : wrongObserved);
    const record = { model, tokenUsage: { models: [wrong ? MODEL.author : model] }, skillSha256: digest,
      promptSha256: sha(q.prompt), status: 'completed',
      cleanup: { stopped: true, disconnected: true, sessionDeleted: true, sandboxRemoved: true, errors: [] },
      mediation: { unmediated: { outside: 0, }, sessionFolderWrites: 0 } };
    const isOld = fileBytes(path.join(skill, 'SKILL.md')).includes('Draft from old');
    if (isTrigger) {
      assert.equal(opt('--trigger-rule'), 'first-tool');
      const loaded = q.shouldInvoke || isOld && q.id === 'near-miss-n01';
      const verdict = loaded ? 'invoked' : 'not_invoked';
      const snap = path.join(root, 'candidate.snapshot', path.basename(skill));
      for (const f of files) write(path.join(snap, f.path), fileBytes(path.join(skill, f.path)));
      write(path.join(root, 'benchmark.json'), { model, status: 'complete', trials: [{ arm: 'with_skill', evalId: q.id, trial: 1,
        valid: true, firstToolVerdict: verdict, anyTimeVerdict: verdict }] });
      write(path.join(benchmarkCase, 'run.json'), { ...record, activation: { firstToolVerdict: { verdict } } });
    } else {
      const kase = makeCase({ id: q.id }, seed);
      assert.equal(q.prompt, kase.prompt, 'correctness must use the original prompt');
      assert.equal(opt('--timeout'), '180');
      const output = kase.outputs[0];
      write(path.join(benchmarkCase, 'outputs', output.name), output.text);
      write(path.join(root, 'manifest.json'), { model, repeats: 1, seed: Number(opt('--seed')), skill: { name: q.id, snapshotSha256: digest }, suite: { sha256: sha(bytes) } });
      write(path.join(benchmarkCase, 'run.json'), { ...record, runId: `${id}/${q.id}/with_skill/trial-001`, arm: 'with_skill', trial: 1, evalId: q.id,
        isolation: { snapshotUnchanged: true }, activation: { verdict: 'invoked' }, wallTimeMs: 200,
        outputs: [{ path: 'input.json', sha256: sha(fixture), bytes: fixture.length, status: 'unchanged', saved: false },
          { path: output.name, sha256: sha(output.text), bytes: Buffer.byteLength(output.text), status: 'created', saved: true }] });
    }
    return { status: 0, stdout: JSON.stringify({ command: isTrigger ? 'trigger test' : 'eval run', benchmarkId: id,
      planned: 1, recorded: 1, aborted: false, leftovers: [] }), stderr: '' };
  }
  for (const arm of ['old', 'candidate']) {
    tools[arm] = { ...operator, skillforgeOutcome, launch: (args, dir) => launch(arm, args, dir), runSkillforgeDraft({ io, launch, c, model }) {
      assert.equal(model, MODEL.author);
      assert.equal(launch, tools[arm].launch);
      assert.equal(readLedger(run).at(-1).unit, c.block, 'reservation must precede this launch');
      assert.deepEqual(Buffer.from(c.prompt), Buffer.from(brief(tasks.find(t => t.id === c.task))));
      assert.deepEqual(Buffer.from(c.prompt), fileBytes(path.join(run, 'briefs', `${c.task}.txt`)));
      calls.push(c.block);
      const stopped = failure(c.block);
      // A stopped launch goes through the pinned draft runner and delivery collector, exactly as in a paid run.
      if (stopped) return pinnedDraft({ io, c, model, launch: args => {
        const opt = name => args[args.indexOf(name) + 1];
        if (!args.includes('--dry-run')) return stoppedAtPreflight(stopped, { sandbox: c.sandbox, out: c.authored,
          record: path.join(c.recordDir, `20261203-060000-create-${c.task}-abcd`) });
        return { status: 0, stderr: '', stdout: JSON.stringify({ schemaVersion: 1, command: 'create', dryRun: true, maxSessions: 1,
          interview: false, maxRepairs: 0, model: opt('--model'), name: c.task, contextFiles: [], skillDir: opt('--out'),
          sandboxRoot: opt('--sandbox-root'), record: opt('--record') }) };
      } });
      sent.push({ task: c.task, arm, bytes: Buffer.from(c.prompt) });
      if (loseDrafts) return { row: { status: 'author-failed', reason: 'invalid-draft', costCredits: 1 }, observedModel: model, exitCode: 3 };
      write(path.join(c.frozen, 'SKILL.md'), `---\nname: ${c.task}\ndescription: Draft from ${arm}.\n---\nOne draft.\n`);
      const directories = [], files = io.inventory(c.frozen, directories);
      return { row: { status: 'frozen', costCredits: 1, elapsedMs: 1, candidateDigest: io.treeDigest(files), files, directories }, observedModel: model, exitCode: 0 };
    } };
  }
  const options = { study, run, maxUsd: 10, authorizeAiUse: true }, deps = { io,
    openSealedStudy: () => ({ tasks: tasks.slice(0, taskCount), devRequests: requests, devSeed: seed, makeCase, manifest: { pins },
      manifestSha256: 'a'.repeat(64), guard: () => { events.push('guard'); return assertRunning(study, run); } }),
    prepareRoot: run => { fs.mkdirSync(run, { recursive: true }); return run; },
    loadArm: f => tools[f.commit],
    sleep: ms => { events.push(`sleep:${ms}`); },
  };
  return { options, deps, calls, sent, events };
}

test('dry-run is a pure cost preview, and a paid run requires opt-in', async () => {
  const no = () => assert.fail('dry-run must launch and initialize nothing');
  const results = [], deps = { openSealedStudy: no, loadArm: no, prepareRoot: no, out: s => results.push(JSON.parse(s)) };
  const args = ['dev', '--study', 'missing-study', '--run', 'missing-run', '--max-usd', '10'];
  assert.equal(await main([...args, '--dry-run'], deps), 0);
  assert.deepEqual(results[0].sessions, { draft: 32, correct: 32, trigger: 384 });
  assert.equal(results[0].nominalReservationUsd, 15.04);
  await assert.rejects(main(args, deps), /authorize-ai-use/);
});

test('dry-run refuses a task id that the tool would shorten in its record-folder name', async () => {
  const no = () => assert.fail('a refused dry-run must launch and initialize nothing');
  const studyInputs = () => ({ tasks: [{ id: 'inscription-rubbing-match' }], finalIds: ['disk-alerts'] });
  const run = path.join(os.tmpdir(), `.look-alikes-dry-run-${randomUUID()}`);
  await assert.rejects(main(['dev', '--study', 'missing-study', '--run', run, '--max-usd', '10', '--dry-run'],
    { studyInputs, openSealedStudy: no, loadArm: no, prepareRoot: no, out: no }), /record-folder name.*: inscription-rubbing-match$/);
  assert.equal(fs.existsSync(run), false);
});

test('paired final control forwards both arms, retains both graded rows, and reserves two sessions', async t => {
  const root = path.join(os.tmpdir(), `.look-alikes-control-${randomUUID()}`);
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const frozen = path.join(root, 'ideal');
  write(path.join(frozen, 'SKILL.md'), '---\nname: ideal\ndescription: Ideal control.\n---\n\nIdeal.\n');
  const files = custody.inventory(frozen), candidateDigest = custody.treeDigest(files);
  const task = 'control-task';
  let previewCount = 0, liveCount = 0, liveArgs, collectedControl;
  const executor = {
    launch(args) {
      if (args.includes('--dry-run')) {
        previewCount++;
        const opt = name => args[args.indexOf(name) + 1];
        assert.equal(opt('--baseline'), 'none');
        return { status: 0, stdout: JSON.stringify({ model: MODEL.executor, dryRun: true, activationMode: 'auto',
          repeats: 1, concurrency: 1, sessions: 2, trials: 2, graderSessions: 0, comparisonSessions: 0,
          cases: [task], arms: ['with_skill', 'without_skill'], skill: { dir: args[2] }, outDir: opt('--out') }), stderr: '' };
      }
      liveCount++;
      liveArgs = args;
      return { status: 0, stdout: JSON.stringify({ command: 'eval run', planned: 2, recorded: 2 }), stderr: '' };
    },
    evalArgs: operator.evalArgs,
    evalPreviewProblems: operator.evalPreviewProblems,
    suiteFor: operator.suiteFor,
    async collectExecution(_io, context) {
      collectedControl = { withControl: context.withControl, sessions: context.sessions };
      return { rows: [
        { arm: 'with_skill', status: 'graded', correct: true, strictPass: true, costUsd: 0.03 },
        { arm: 'without_skill', status: 'graded', correct: false, strictPass: false, costUsd: 0.03 },
      ], manifest: { snapshotMatchesFrozen: true } };
    },
  };
  const result = await runCorrectness({ io: custody, run: root, executor, guard: async () => {}, arms: {} }, {
    unit: 'control:control-task:ideal:1', task, kase: { fixture: '{"x":4}\n', prompt: 'Use the ideal skill.',
      outputs: [{ name: 'out.json', format: 'json', text: '4\n' }] },
    draft: { frozen, candidateDigest }, seed: 'control-seed', label: 'ideal-1', withControl: true,
  });
  assert.equal(previewCount, 1);
  assert.equal(liveCount, 1);
  const liveOpt = name => liveArgs[liveArgs.indexOf(name) + 1];
  assert.deepEqual(collectedControl, { withControl: true, sessions: 2 });
  assert.equal(liveOpt('--baseline'), 'none');
  assert.equal(liveArgs[liveArgs.indexOf('--max-runs') + 1], '2');
  assert.equal(result.rows.length, 2);
  assert.deepEqual(result.rows.map(row => [row.arm, row.status, row.correct]), [
    ['with_skill', 'graded', true], ['without_skill', 'graded', false],
  ]);
  assert.equal(result.scored, true);
  assert.equal(result.costUsd, 0.06);
});

/** A live launch that stops at pre-flight, after a valid dry-run preview from `preview(args, opt)`. */
function preflightExecutor(preview, live) {
  return { evalArgs: operator.evalArgs, evalPreviewProblems: operator.evalPreviewProblems, suiteFor: operator.suiteFor,
    collectExecution: () => assert.fail('a launch that never started has nothing to collect'),
    launch(args) {
      const opt = name => args[args.indexOf(name) + 1];
      if (args.includes('--dry-run')) return { status: 0, stdout: JSON.stringify(preview(args, opt)), stderr: '' };
      live.push(args[0]);
      return stoppedAtPreflight({}, { sandbox: opt('--sandbox-root') });
    } };
}

test('a paired final control whose every launch stops at pre-flight leaves two unknown rows and two unscored flags, not a breach', async t => {
  const root = path.join(os.tmpdir(), `.look-alikes-control-${randomUUID()}`), frozen = path.join(root, 'ideal');
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  write(path.join(frozen, 'SKILL.md'), '---\nname: ideal\ndescription: Ideal control.\n---\n\nIdeal.\n');
  const task = 'control-task', live = [], sleeps = [];
  const executor = preflightExecutor((args, opt) => ({ model: MODEL.executor, dryRun: true, activationMode: 'auto', repeats: 1, concurrency: 1,
    sessions: 2, trials: 2, graderSessions: 0, comparisonSessions: 0, cases: [task], arms: ['with_skill', 'without_skill'],
    skill: { dir: args[2] }, outDir: opt('--out') }), live);
  const result = await runCorrectness({ io: custody, run: root, executor, guard: async () => {}, sleep: ms => sleeps.push(ms), arms: {} }, {
    unit: 'control:control-task:ideal:1', task, kase: { fixture: '{"x":4}\n', prompt: 'Use the ideal skill.',
      outputs: [{ name: 'out.json', format: 'json', text: '4\n' }] },
    draft: { frozen, candidateDigest: custody.treeDigest(custody.inventory(frozen)) }, seed: 'control-seed', label: 'ideal-1', withControl: true,
  });
  assert.deepEqual(live, ['eval', 'eval', 'eval']);
  assert.deepEqual(sleeps, [30000, 120000]);
  assert.equal(result.scored, false);
  assert.equal(result.breach, null);
  assert.equal(result.reason, NOT_STARTED_REASON);
  assert.deepEqual(result.attempts.map(attempt => attempt.notStarted), [true, true, true]);
  assert.deepEqual(result.rows.map(row => [row.arm, row.status, row.reason]),
    [['with_skill', 'unknown', NOT_STARTED], ['without_skill', 'unknown', NOT_STARTED]]);
  const flags = [];
  countScoredTrial(result, flags);
  assert.deepEqual(flags, [false, false]);
});

test('a calibration trial whose every launch stops at pre-flight counts towards the unscored stops but is not reported as started', async t => {
  const root = path.join(os.tmpdir(), `.look-alikes-calibration-${randomUUID()}`), frozen = path.join(root, 'archived');
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const task = tasks[0].id, request = requests.get(task)[0], live = [], sleeps = [];
  write(path.join(frozen, 'SKILL.md'), `---\nname: ${task}\ndescription: Archived draft.\n---\n\nArchived.\n`);
  const executor = preflightExecutor((args, opt) => ({ model: opt('--model'), dryRun: true, arms: ['with_skill'], repeats: 1,
    cases: [JSON.parse(fileBytes(opt('--suite'))).cases[0].id], sessions: 1, trials: 1, concurrency: 1, graderSessions: 0,
    comparisonSessions: 0, skill: { dir: args[2] }, outDir: opt('--out'), triggerRule: opt('--trigger-rule') }), live);
  const receipt = await runSkillChoice({ io: custody, run: root, executor, guard: async () => {}, sleep: ms => sleeps.push(ms), arms: {} }, {
    unit: `calibration:${task}:skillforge:1:${request.id}`, task, fixture: Buffer.from('{"x":4}\n'), request,
    draft: { frozen, candidateDigest: custody.treeDigest(custody.inventory(frozen)) },
  });
  assert.deepEqual(live, ['trigger', 'trigger', 'trigger']);
  assert.deepEqual(sleeps, [30000, 120000]);
  assert.deepEqual([receipt.started, receipt.scored, receipt.breach, receipt.reason], [true, false, null, NOT_STARTED_REASON]);
  const flags = [false, false];
  assert.equal(unscoredStop(flags), null);
  countScoredTrial(receipt, flags);
  assert.match(unscoredStop(flags), /3 unscored trials in a row/);
  const summary = calibrationSummary({ calibration: ['scored', 'never', 'unscored'] }, new Map([
    ['scored', { started: true, scored: true, loaded: true, loadedAnyTime: true }], ['never', receipt], ['unscored', { started: true, scored: false }]]));
  assert.deepEqual([summary.recordedUnits, summary.startedTrials, summary.notStartedTrials, summary.scoredTrials], [3, 2, 1, 1]);
});

test('seeded order is deterministic, independent of input order, and interleaves both arms', () => {
  const plan = planDev(tasks, requests, seed);
  assert.deepEqual(plan, planDev([...tasks].reverse(), requests, seed));
  assert.notDeepEqual(plan, planDev(tasks, requests, `${seed}-other`));
  for (const t of plan) {
    const kinds = t.order.map(unit => unit.split(':'));
    assert.equal(t.order.length, 56);
    assert.ok(kinds.every((r, i) => i === 0 || r[2] !== kinds[i - 1][2]));
    assert.ok(kinds.slice(8).every(([, , , , id], i) => id === t.requests[Math.floor(i / 4)].id));
  }
});

test('whole dev comparison uses byte-identical briefs, one candidate executor, and replay-free receipts', async t => {
  const { options, deps, calls, sent } = fixture(t);
  const report = await runDev(options, deps);
  assert.deepEqual(report, { done: true, spentUsd: 0.736, startedTrials: 416, scoredTrials: 416 });
  assert.deepEqual(calls, planDev(tasks, requests, seed).flatMap(t => t.order));
  for (const t of tasks) {
    const from = sent.filter(s => s.task === t.id);
    assert.equal(from.length, 4);
    assert.equal(from.filter(s => s.arm === 'old').length, 2);
    assert.ok(from.every(s => s.bytes.equals(from[0].bytes)));
  }
  const gate = gateFromRun(options.run);
  assert.equal(gate.decision, 'ADVANCE');
  assert.equal(gate.stats.oldFalseLoads, 16);
  assert.equal(gate.stats.candidateFalseLoads, 0);
  assert.equal(gate.stats.correctLosses, 0);
  assert.equal(readLedger(options.run).length, 896);
  const out = [];
  assert.equal(await main(['gate', '--run', options.run], { out: s => out.push(JSON.parse(s)) }), 0);
  assert.deepEqual(out[0], readJson(path.join(options.run, 'gate.json')));
  await runDev(options, deps);
  assert.equal(calls.length, 448);
  assert.equal(readLedger(options.run).length, 896);
  await t.test('gate accepts a run alias but rejects any frozen skill byte changes', () => {
    const alias = path.join(path.dirname(options.run), 'run-alias');
    fs.symlinkSync(options.run, alias, process.platform === 'win32' ? 'junction' : 'dir');
    assert.deepEqual(gateFromRun(alias), gate);
    const entry = readLedger(options.run).find(e => e.type === 'settle' && e.unit.startsWith('draft:'));
    fs.appendFileSync(path.join(entry.receipt.frozen, 'SKILL.md'), 'Modified after the gate.\n');
    assert.throws(() => gateFromRun(alias), /custody/);
  });
});

test('requested model alone cannot score a trigger trial; three unscored stop the run', async t => {
  const { options, deps, calls } = fixture(t, { wrongObserved: true });
  const report = await runDev(options, deps);
  assert.match(report.stopped, /3 unscored trials in a row/);
  assert.equal(calls.filter(s => s.startsWith('trigger:')).length, 3);
  assert.equal(gateFromRun(options.run).reason, 'incomplete');
  await assert.rejects(runDev(options, deps), /stopped/);
});

test('the unscored percentage can stop an interleaved run only upon starting trial 100', async t => {
  const { options, deps, calls } = fixture(t, { wrongObserved: n => [5, 15, 25, 35, 45, 59].includes(n) });
  const report = await runDev(options, deps);
  assert.match(report.stopped, /6 of 100 started trials unscored/);
  assert.equal(calls.filter(s => !s.startsWith('draft:')).length, 100);
});

test('a cap rejects the next draft before any launch and preserves the partial gate', async t => {
  const { options, deps, calls } = fixture(t);
  const report = await runDev({ ...options, maxUsd: 0.205 }, deps);
  assert.equal(report.kind, 'budget');
  assert.equal(report.spentUsd, 0.01);
  assert.equal(calls.length, 1);
  assert.equal(gateFromRun(options.run).reason, 'incomplete');
  assert.equal(readLedger(options.run).length, 2);
});

test('a bound dev run refuses a new folder or cap; a revision must use a fresh, compatible folder', async t => {
  const { options, deps, calls } = fixture(t, { loseDrafts: true });
  const original = await runDev(options, deps);
  assert.equal(original.done, true);
  const count = calls.length;
  const fresh = path.join(path.dirname(options.run), 'new-run');
  await assert.rejects(runDev({ ...options, run: fresh }, deps), /dev-run\.json differs/);
  await assert.rejects(runDev({ ...options, maxUsd: options.maxUsd - 1 }, deps), /run\.json differs/);
  const revisionBinding = devBindingFile(options.study, true);
  await assert.rejects(runDev({ ...options, revision: true }, deps), /different run folder/);
  assert.equal(fs.existsSync(revisionBinding), false);
  const incompatible = path.join(path.dirname(options.run), 'unrelated-run');
  write(path.join(incompatible, 'run.json'), { study: 'different-study' });
  await assert.rejects(runDev({ ...options, run: incompatible, revision: true }, deps), /run\.json differs/);
  assert.equal(fs.existsSync(revisionBinding), false);
  assert.equal(calls.length, count);
});

const firstTaskOrder = () => planDev(tasks.slice(0, 1), requests, seed)[0].order;
const stoppedAttempt = attempt => ({ attempt, notStarted: true, reason: 'pre-flight failed: Model' });
const around = (events, unit) => events.slice(events.indexOf(`launch:${unit}`) - 1, events.lastIndexOf(`launch:${unit}`) + 1);

for (const [kind, first, trials] of [['draft', 0, 40], ['correct', 4, 52], ['trigger', 8, 52]]) {
  test(`${kind}: a launch stopped at pre-flight is retried in its unit; three such launches leave it unscored, not breached`, async t => {
    const order = firstTaskOrder(), retried = order[first], lost = order[first + 1];
    assert.ok(retried.startsWith(`${kind}:`) && lost.startsWith(`${kind}:`));
    const { options, deps, events } = fixture(t, { taskCount: 1, preflight: (unit, n) => unit === lost || (unit === retried && n === 1) ? {} : null });
    const { spentUsd, ...report } = await runDev(options, deps);
    assert.deepEqual(report, { done: true, startedTrials: trials, scoredTrials: trials - 1 });
    assert.equal(fs.existsSync(path.join(options.run, 'stop.json')), false);
    const ledger = readLedger(options.run), settled = new Map(ledger.filter(e => e.type === 'settle').map(e => [e.unit, e]));
    for (const unit of [retried, lost]) assert.equal(ledger.filter(e => e.unit === unit).length, 2, 'one reservation, one settlement');
    const scored = settled.get(retried).receipt, never = settled.get(lost);
    assert.deepEqual(scored.attempts, [stoppedAttempt(1), { attempt: 2, notStarted: false, reason: null }]);
    assert.equal(kind === 'draft' ? scored.outcome : scored.scored, kind === 'draft' ? 'frozen' : true);
    assert.deepEqual(never.receipt.attempts, [1, 2, 3].map(stoppedAttempt));
    assert.equal(kind === 'draft' ? never.receipt.outcome : never.receipt.scored, kind === 'draft' ? 'not-started' : false);
    assert.equal(never.receipt.reason, NOT_STARTED_REASON);
    assert.ok(!never.receipt.breach);
    assert.equal(never.usd, RESERVE[kind]);
    assert.deepEqual(around(events, retried), ['guard', `launch:${retried}`, 'sleep:30000', 'guard', `launch:${retried}`]);
    assert.deepEqual(around(events, lost),
      ['guard', `launch:${lost}`, 'sleep:30000', 'guard', `launch:${lost}`, 'sleep:120000', 'guard', `launch:${lost}`]);
    for (const name of ['stderr.attempt-1.txt', 'stderr.attempt-2.txt', 'stderr.txt']) {
      assert.equal(fs.readFileSync(path.join(unitDir(options.run, lost), name), 'utf8'), OBSERVED_STDERR);
    }
  });
}

test('a stop between pre-flight launches ends the run as the guard before a unit does; the unit settles as interrupted and is never relaunched', async t => {
  const unit = firstTaskOrder()[0], { options, deps, events } = fixture(t, { taskCount: 1, preflight: u => u === unit ? {} : null });
  deps.sleep = ms => {
    events.push(`sleep:${ms}`);
    write(path.join(options.run, 'stop.json'), { reason: 'operator stop', kind: 'halt' });
  };
  await assert.rejects(runDev(options, deps), { name: 'Error', message: 'stopped: operator stop' });
  assert.deepEqual(events.slice(events.indexOf(`launch:${unit}`)), [`launch:${unit}`, 'sleep:30000', 'guard']);
  assert.equal(fs.readFileSync(path.join(unitDir(options.run, unit), 'stderr.attempt-1.txt'), 'utf8'), OBSERVED_STDERR);
  const ledger = readLedger(options.run);
  assert.deepEqual(ledger.map(e => [e.type, e.unit, e.usd, e.source ?? null, e.receipt?.outcome ?? null]),
    [['reserve', unit, RESERVE.draft, null, null], ['settle', unit, RESERVE.draft, 'interrupted', 'interrupted']]);
  await assert.rejects(runDev(options, deps), /stopped: operator stop/);
  assert.equal(events.filter(e => e.startsWith('launch:')).length, 1);
  assert.equal(readLedger(options.run).length, 2);
});

test('near misses of the pre-flight signature are not retried and keep the custody breach they get today', async t => {
  const order = firstTaskOrder(), today = { draft: 'no-record (unproved-cleanup)', correct: 'unproved-cleanup', trigger: 'trigger cleanup not proved' };
  const nearMisses = { 'JSON on stdout': { stdout: '{"command":"create"}' }, 'an existing output folder': { leave: 'out' },
    'a non-empty sandbox': { leave: 'sandbox' }, 'a leftover line after the hint': { stderr: `${OBSERVED_STDERR}Leftover from the model check.\n` },
    'a new draft record': { leave: 'record' } };
  for (const [kind, first] of [['draft', 0], ['correct', 4], ['trigger', 8]]) {
    for (const [what, nearMiss] of Object.entries(nearMisses)) {
      if (nearMiss.leave === 'record' && kind !== 'draft') continue;
      await t.test(`${kind}: ${what}`, async t => {
        const unit = order[first], { options, deps, events } = fixture(t, { taskCount: 1, preflight: u => u === unit ? nearMiss : null });
        const report = await runDev(options, deps);
        assert.equal(report.kind, 'custody');
        assert.ok(report.stopped.includes(`breach in ${unit}: ${today[kind]}`), report.stopped);
        assert.deepEqual(readLedger(options.run).at(-1).receipt.attempts, [{ attempt: 1, notStarted: false, reason: null }]);
        assert.ok(!events.some(e => e.startsWith('sleep:')));
      });
    }
  }
});
