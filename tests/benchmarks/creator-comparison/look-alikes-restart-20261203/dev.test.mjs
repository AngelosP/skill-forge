import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import * as custody from '../execute-study.mjs';
import * as operator from '../head-to-head/operator.mjs';
import { brief, skillforgeOutcome } from '../head-to-head/authoring.mjs';
import { loadRequests } from '../head-to-head/run-trigger.mjs';
import { planDev, runCorrectness, runDev } from './dev.mjs';
import { gateFromRun } from './gate.mjs';
import { readLedger } from './ledger.mjs';
import { devBindingFile } from './seal.mjs';
import { main } from './run.mjs';
import { DEV, MODEL, assertRunning, fileBytes, readJson, sha } from './run-config.mjs';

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

function fixture(t, { wrongObserved = false, loseDrafts = false } = {}) {
  const root = path.join(os.tmpdir(), `.look-alikes-dev-${randomUUID()}`), study = path.join(root, 'study'), run = path.join(root, 'run');
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  fs.mkdirSync(study, { recursive: true });
  const pins = { arms: Object.fromEntries(['old', 'candidate'].map(arm => [arm, { dir: path.join(root, arm), commit: arm }])) };
  let startedTrials = 0;
  const calls = [], sent = [], tools = {}, io = { ...custody,
    schemas: { manifestSchema: { parse: x => x }, runRecordSchema: { parse: x => x } }, accounting: () => ({ cost: 0.1 }) };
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
      sent.push({ task: c.task, arm, bytes: Buffer.from(c.prompt) });
      if (loseDrafts) return { row: { status: 'author-failed', reason: 'invalid-draft', costCredits: 1 }, observedModel: model, exitCode: 3 };
      write(path.join(c.frozen, 'SKILL.md'), `---\nname: ${c.task}\ndescription: Draft from ${arm}.\n---\nOne draft.\n`);
      const directories = [], files = io.inventory(c.frozen, directories);
      return { row: { status: 'frozen', costCredits: 1, elapsedMs: 1, candidateDigest: io.treeDigest(files), files, directories }, observedModel: model, exitCode: 0 };
    } };
  }
  const options = { study, run, maxUsd: 10, authorizeAiUse: true }, deps = { io,
    openSealedStudy: () => ({ tasks, devRequests: requests, devSeed: seed, makeCase, manifest: { pins }, manifestSha256: 'a'.repeat(64),
      guard: () => assertRunning(study, run) }),
    prepareRoot: run => { fs.mkdirSync(run, { recursive: true }); return run; },
    loadArm: f => tools[f.commit],
  };
  return { options, deps, calls, sent };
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
