import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { importClosure } from '../head-to-head/operator-study.mjs';
import { AUTHOR_PROMPT, CANDIDATE_COMMIT, HERE, OLD_COMMIT, PRODUCT, PUBLISHED_COMMIT, REPO, fileBytes, readJson, sha } from './run-config.mjs';
import { assertPrivateFinalRequests, committedRunnerCommit, devBindingFile, devSealFile, openSealedStudy, requestFile, sealStudy } from './seal.mjs';
import { git } from './worktrees.mjs';
import { assertPrivateTree, ensurePrivateDirectory } from './private-storage.mjs';
import { FINAL_TASK_IDS } from './study.mjs';
import { nativeGuards } from '../claude-native.mjs';

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}
function fixture(t) {
  const root = path.join(path.dirname(REPO), `.look-alikes-seal-${randomUUID()}`), repo = path.join(root, 'checkout');
  const study = path.join(repo, 'study'), run = path.join(root, 'run');
  const finalRequests = path.join(path.dirname(REPO), `.look-alikes-seal-private-${randomUUID()}`);
  const holdout = path.join(study, 'holdout.json'), protocol = path.join(study, 'protocol.md');
  const inventory = path.join(study, 'frozen', 'inventory.json');
  ensurePrivateDirectory(finalRequests, { create: true });
  t.after(() => {
    fs.rmSync(root, { force: true, recursive: true });
    fs.rmSync(finalRequests, { force: true, recursive: true });
  });
  write(protocol, '# registered protocol\n');
  write(inventory, '{}\n');
  fs.mkdirSync(run);
  const tasks = Array.from({ length: 8 }, (_, i) => ({ id: `fake-dev-${i}` }));
  const finalIds = Array.from({ length: 32 }, (_, i) => `fake-final-${i}`);
  const devDoc = { positives: Array.from({ length: 4 }, (_, n) => `match ${n}`), nearMisses: Array.from({ length: 8 }, (_, n) => `near ${n}`) };
  for (const { id } of tasks) write(requestFile(study, 'dev', id), JSON.stringify(devDoc));
  for (const id of finalIds) fs.writeFileSync(requestFile(study, 'final', id, finalRequests), JSON.stringify({
    positives: Array.from({ length: 8 }, (_, n) => `private request bytes ${id} match ${n}`),
    nearMisses: Array.from({ length: 12 }, (_, n) => `private request bytes ${id} near ${n}`),
  }), { flag: 'wx', mode: 0o600 });
  assertPrivateTree(finalRequests);
  const halted = path.join(study, '..', 'look-alikes-followup-20261202', 'holdout.json');
  write(halted, JSON.stringify({ schema: 1, study: 'look-alikes-followup-20261202', stage: 'holdout', inputs: { requests: {
    final: Object.fromEntries(finalIds.map(id => [id, sha(fileBytes(requestFile(study, 'final', id, finalRequests)))])) } } }));
  const facts = { version: '1.2.3', lock: 'lock', modules: 'runner', clean: true, runnerCommit: 'd'.repeat(40),
    archive: { ok: true }, candidate: CANDIDATE_COMMIT };
  const trees = { tool: 'tool-tree', skill: 'skill-tree' };
  let committed;
  const deps = {
    repo, studyDir: study, checkoutDirs: () => [repo], runnerStatus: () => Buffer.alloc(0), runnerCommit: () => facts.runnerCommit,
    resolveCommit: (_repo, ref) => !ref || ref === 'HEAD' ? facts.candidate : ref,
    get nodeVersion() { return facts.nodeVersion; },
    gateFromRun: boundRun => {
      assert.equal(boundRun, run);
      facts.afterInitialGate?.();
      return facts.gate;
    },
    studyInputs: async () => ({ studySeed: 'look-alikes-20261129', devSeed: 'look-alikes-dev-20261129', tasks, finalIds, finalRequestsDir: finalRequests,
      verifyFrozen: () => facts.archive }),
    idealDigests: () => ({ a: sha('fake ideal') }),
    runnerHashes: () => ({ 'dev.mjs': sha(facts.modules) }),
    baselineFacts: () => ({ commit: PUBLISHED_COMMIT, trees }),
    armFacts: (_repo, dir, commit) => {
      assert.ok(facts.clean, 'worktree is not clean');
      const pin = { dir, commit, trees: commit === OLD_COMMIT ? trees : { ...trees, tool: 'different' },
        lockfileSha256: sha(facts.lock), installedLockSha256: sha('installed lock'), sdkVersion: '1.0.34', copilotCliVersion: facts.version };
      return commit === OLD_COMMIT ? { ...pin, commit: facts.oldCommit ?? commit } : { ...pin, ...facts.candidatePins };
    },
    committedHoldout: (_repo, _study, bytes) => assert.ok(committed?.equals(bytes), 'holdout.json must be committed with exact bytes'),
  };
  const commitHoldout = () => { committed = fileBytes(holdout); };
  const sealHoldout = options => sealStudy({ study, stage: 'holdout', worktrees: path.join(root, 'worktrees'), ...options }, deps);
  const sealDev = options => sealStudy({ study, stage: 'dev', ...options }, deps);
  const open = options => openSealedStudy({ study, run, ...options }, deps);
  const recordGate = (decision, revisionAllowed = false) => {
    const manifestSha256 = sha(fileBytes(devSealFile(study)));
    const candidateCommit = readJson(holdout).pins.arms.candidate.commit;
    facts.gate = { decision, revision: false, manifestSha256, candidateCommit, revisionAllowed };
    write(devBindingFile(study), JSON.stringify({ run, manifestSha256 }));
  };
  return { root, repo, study, run, holdout, protocol, inventory, facts, finalRequests, recordGate, devFile: requestFile(study, 'dev', tasks[0].id),
    finalFile: requestFile(study, 'final', finalIds[0], finalRequests), commitHoldout, sealHoldout, sealDev, open, tasks, finalIds, halted };
}

test('holdout only records request hashes and development requires its committed bytes', async t => {
  const f = fixture(t);
  await assert.rejects(f.open(), /not sealed/);
  const original = await f.sealHoldout();
  assert.equal((await f.sealHoldout()).sha256, original.sha256);
  const holdout = readJson(f.holdout);
  assert.equal(holdout.runnerCommit, 'd'.repeat(40));
  assert.equal(holdout.pins.arms.candidate.commit, CANDIDATE_COMMIT);
  assert.notEqual(holdout.runnerCommit, holdout.pins.arms.candidate.commit);
  assert.equal(holdout.inputs.requests.final['fake-final-0'], sha(fileBytes(f.finalFile)));
  assert.ok(!fileBytes(f.holdout).includes('private request bytes'));
  assert.ok(!fileBytes(f.holdout).includes('private-final'));
  assert.equal(fs.existsSync(path.join(f.study, 'requests', 'final')), false);
  assert.equal(holdout.pins.arms.old.commit, OLD_COMMIT);
  assert.equal(holdout.pins.nodeVersion, process.version);
  await assert.rejects(f.sealDev(), /must be committed/);
  f.commitHoldout();
  await f.sealDev();
  const ctx = await f.open();
  assert.equal(ctx.manifest.holdoutSha256, original.sha256);
  assert.equal(ctx.devRequests.size, 8);
  assert.equal(ctx.devRequests.has('fake-final-0'), false);
  assert.equal(ctx.requestFile('final', 'fake-final-0'), f.finalFile);
  assert.equal(ctx.requestFile('dev', 'fake-dev-0'), f.devFile);
});

test('a fresh holdout cannot seal uncommitted runner changes', () => {
  assert.throws(() => committedRunnerCommit('fixture', { runnerStatus: () => Buffer.from(' M final.mjs'), runnerCommit: () => 'a'.repeat(40) }),
    /commit all final-stage runner code/);
});

test('both seals refuse a task id that the tool would shorten in its record-folder name', async t => {
  const f = fixture(t), unfit = /record-folder name.*: inscription-rubbing-match$/;
  f.tasks[0].id = 'inscription-rubbing-match';
  await assert.rejects(f.sealHoldout(), unfit);
  assert.equal(fs.existsSync(f.holdout), false);
  f.tasks[0].id = 'fake-dev-0';
  await f.sealHoldout();
  f.commitHoldout();
  f.finalIds[0] = 'inscription-rubbing-match';
  await assert.rejects(f.sealDev(), unfit);
  assert.equal(fs.existsSync(devSealFile(f.study)), false);
  assert.equal(fs.existsSync(path.join(f.study, 'stop.json')), false);
});

test('a sealed open refuses a task id that the tool would shorten in its record-folder name', async t => {
  const f = fixture(t);
  await f.sealHoldout();
  f.commitHoldout();
  await f.sealDev();
  f.tasks[0].id = 'inscription-rubbing-match';
  await assert.rejects(f.open(), /record-folder name.*: inscription-rubbing-match$/);
  assert.equal(fs.existsSync(path.join(f.study, 'stop.json')), false);
});

test('the holdout seal refuses final requests that differ from the halted study, before writing anything', async t => {
  const halted = readJson(path.join(HERE, '..', 'look-alikes-followup-20261202', 'holdout.json')).inputs.requests.final;
  assert.deepEqual(Object.keys(halted).sort(), [...FINAL_TASK_IDS].sort());
  const f = fixture(t);
  fs.appendFileSync(f.finalFile, '\n');
  await assert.rejects(f.sealHoldout(), error => {
    assert.match(error.message, /halted look-alikes-followup-20261202 holdout: 1 of 32 differ: fake-final-0\.json$/);
    assert.ok(!error.message.includes(f.finalRequests) && !error.message.includes('private request bytes'));
    return true;
  });
  assert.equal(fs.existsSync(f.holdout), false);
  assert.equal(fs.existsSync(path.join(f.study, 'stop.json')), false);
  const matching = readJson(f.halted);
  matching.inputs.requests.final['fake-final-0'] = sha(fileBytes(f.finalFile));
  write(f.halted, JSON.stringify(matching));
  await f.sealHoldout();
  assert.equal(readJson(f.holdout).inputs.requests.final['fake-final-0'], sha(fileBytes(f.finalFile)));
});

for (const [label, change, reason] of [
  ['protocol bytes', f => fs.appendFileSync(f.protocol, 'changed'), /protocolSha256/],
  ['development request bytes', f => fs.appendFileSync(f.devFile, '\n'), /requests/],
  ['final request bytes', f => fs.appendFileSync(f.finalFile, '\n'), /requests/],
  ['frozen inventory', f => fs.appendFileSync(f.inventory, '\n'), /inventorySha256/],
  ['runner dependency', f => { f.facts.modules = 'drift'; }, /modules/],
  ['worktree cleanliness', f => { f.facts.clean = false; }, /not clean/],
  ['dependency lock', f => { f.facts.lock = 'changed'; }, /worktree or host changed/],
  ['Copilot CLI version', f => { f.facts.version = '1.2.4'; }, /worktree or host changed/],
  ['dev seal bytes', f => fs.appendFileSync(devSealFile(f.study), '\n'), /dev seal changed/],
]) test(`seal guard permanently stops on ${label} drift`, async t => {
  const f = fixture(t);
  await f.sealHoldout();
  f.commitHoldout();
  await f.sealDev();
  const ctx = await f.open();
  change(f);
  await assert.rejects(ctx.guard(), reason);
  assert.equal(readJson(path.join(f.study, 'stop.json')).kind, 'custody');
  await assert.rejects(f.open(), /stopped/);
  await assert.rejects(f.sealDev(), /stopped/);
});

for (const where of ['study', 'run']) test(`a ${where} stop.json blocks an open run before another session`, async t => {
  const f = fixture(t);
  await f.sealHoldout();
  f.commitHoldout();
  await f.sealDev();
  const ctx = await f.open();
  write(path.join(f[where], 'stop.json'), '{"reason":"operator stop"}');
  await assert.rejects(ctx.guard(), /stopped: operator stop/);
  await assert.rejects(f.open(), /stopped: operator stop/);
});

test('holdout refuses malformed final requests before writing a registration', async t => {
  const f = fixture(t);
  write(f.finalFile, '{"positives":[],"nearMisses":[]}');
  await assert.rejects(f.sealHoldout(), /expected 8 positives and 12 near misses/);
  assert.equal(fs.existsSync(f.holdout), false);
});

test('a dev seal cannot substitute a different worktree before its first open', async t => {
  const f = fixture(t);
  await f.sealHoldout();
  f.commitHoldout();
  await f.sealDev();
  const file = devSealFile(f.study), manifest = readJson(file);
  manifest.pins.arms.candidate.dir = path.join(f.study, 'different-worktree');
  write(file, JSON.stringify(manifest));
  await assert.rejects(f.open(), /pins differ from the committed holdout/);
  await assert.rejects(f.open(), /stopped/);
});

test('an explicit private request directory overrides the default without becoming seal content', async t => {
  const f = fixture(t), alternate = path.join(path.dirname(REPO), `.look-alikes-seal-alternate-${randomUUID()}`);
  t.after(() => fs.rmSync(alternate, { force: true, recursive: true }));
  fs.renameSync(f.finalRequests, alternate);
  await f.sealHoldout({ finalRequests: alternate });
  f.commitHoldout();
  await f.sealDev({ finalRequests: alternate });
  const ctx = await f.open({ finalRequests: alternate });
  assert.equal(ctx.finalRequests, alternate);
  assert.equal(ctx.requestFile('final', 'fake-final-0'), path.join(alternate, 'fake-final-0.json'));
  assertPrivateTree(alternate);
  if (process.platform === 'win32') nativeGuards.requirePrivate(alternate, ctx.requestFile('final', 'fake-final-0'));
  else {
    assert.equal(fs.statSync(alternate).mode & 0o077, 0);
    assert.equal(fs.statSync(ctx.requestFile('final', 'fake-final-0')).mode & 0o077, 0);
  }
  assert.ok(!fileBytes(f.holdout).includes('alternate'));
});

test('final request paths inside the checkout are rejected, including a directory link', async t => {
  const f = fixture(t), file = path.join(f.repo, 'not-private'), alias = path.join(f.root, 'private-alias');
  await assert.rejects(f.sealHoldout({ finalRequests: file }), /outside every checkout/);
  fs.mkdirSync(file);
  fs.symlinkSync(file, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertPrivateFinalRequests(alias, [f.repo]), /outside every checkout/);
  assert.equal(fs.existsSync(f.holdout), false);
});

test('seal verification redacts private request paths from durable custody stops', async t => {
  const f = fixture(t);
  await f.sealHoldout();
  f.commitHoldout();
  await f.sealDev();
  const ctx = await f.open({ finalRequests: f.finalRequests });
  fs.unlinkSync(f.finalFile);
  await assert.rejects(ctx.guard(), error => {
    assert.ok(!error.message.includes(f.finalRequests));
    return /seal verification failed/.test(error.message);
  });
  const stop = JSON.stringify(readJson(path.join(f.study, 'stop.json')));
  assert.ok(!stop.includes(f.finalRequests));
  assert.match(stop, /private request location/);
});

test('a linked runner uses its own committed holdout and sources, not the changing primary checkout', async t => {
  const root = path.join(path.dirname(REPO), `.look-alikes-runner-${randomUUID()}`);
  const repo = path.join(root, 'primary'), runner = path.join(root, 'runner'), finalRequests = path.join(root, 'held-private');
  const relStudy = path.relative(REPO, HERE), study = path.join(repo, relStudy), runnerStudy = path.join(runner, relStudy);
  const run = path.join(root, 'run');
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  ensurePrivateDirectory(finalRequests, { create: true });
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '--quiet']);
  write(path.join(repo, '.gitattributes'), '* -text\n');
  const owned = new Set(['run.mjs', 'run-config.mjs', 'seal.mjs', 'worktrees.mjs', 'ledger.mjs', 'dev.mjs', 'gate.mjs',
    'final.mjs', 'private-storage.mjs', 'preflight-retry.mjs']);
  for (const file of importClosure([path.join(HERE, 'run.mjs')])) {
    if (path.dirname(file) === HERE && !owned.has(path.basename(file))) continue;
    if (path.relative(HERE, file).startsWith(`tasks-dev-`)) continue;
    write(path.join(repo, path.relative(REPO, file)), fileBytes(file));
  }
  const dev = Array.from({ length: 8 }, (_, i) => `sandbox-dev-${i}`), final = Array.from({ length: 32 }, (_, i) => `sandbox-final-${i}`);
  const request = (matches, misses) => JSON.stringify({ positives: Array.from({ length: matches }, (_, i) => `matching ${i}`),
    nearMisses: Array.from({ length: misses }, (_, i) => `near ${i}`) });
  for (const id of dev) write(path.join(study, 'requests', 'dev', `${id}.json`), request(4, 8));
  for (const id of final) fs.writeFileSync(path.join(finalRequests, `${id}.json`), request(8, 12), { flag: 'wx', mode: 0o600 });
  assertPrivateTree(finalRequests);
  write(path.join(study, '..', 'look-alikes-followup-20261202', 'holdout.json'), JSON.stringify({ study: 'look-alikes-followup-20261202',
    stage: 'holdout', inputs: { requests: { final: Object.fromEntries(final.map(id => [id, sha(request(8, 12))])) } } }));
  write(path.join(study, 'protocol.md'), '# fixed protocol\n');
  write(path.join(study, 'frozen', 'inventory.json'), '{}\n');
  write(path.join(study, 'study.mjs'), `export const STUDY_SEED = 'look-alikes-20261129', DEV_SEED = 'look-alikes-dev-20261129';
    export const FINAL_TASK_IDS = ${JSON.stringify(final)}, FINAL_REQUESTS_DIR = ${JSON.stringify(finalRequests)};
    export const COUNTS = { dev: { positives: 4, nearMisses: 8 }, final: { positives: 8, nearMisses: 12 } };`);
  write(path.join(study, 'tasks-dev.mjs'), `export const TASKS = ${JSON.stringify(dev.map(id => ({ id, description: 'Draft a fake skill.' })))};
    export const makeCase = () => ({ prompt: 'Fake task.', fixture: '{}', outputs: [] });`);
  write(path.join(study, 'import.mjs'), `import path from 'node:path';
    export const verifyFrozen = () => ({ ok: true });
    export const frozenDraftDir = (dir, task, creator, n) => path.join(dir, 'frozen', task, creator + '-' + n, task);\n`);
  const gitText = args => git(repo, args).toString('utf8').trim();
  function commit(message, parent) {
    gitText(['add', '.']);
    const tree = gitText(['write-tree']);
    const sha = gitText(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit-tree', tree,
      ...(parent ? ['-p', parent] : []), '-m', message]);
    gitText(['update-ref', 'HEAD', sha]);
    return sha;
  }
  const base = commit('initial runner fixture');
  const resolveCommit = (_repo, ref) => ref === 'HEAD' ? base : ref === CANDIDATE_COMMIT ? CANDIDATE_COMMIT : ref;
  const { main: sealInPrimary } = await import(pathToFileURL(path.join(study, 'run.mjs')).href);
  const trees = { tool: 'tool', skill: 'skill' }, checked = [], summaries = [], launches = [];
  const deps = {
    out: s => summaries.push(JSON.parse(s)),
    runnerStatus: () => Buffer.alloc(0),
    runnerCommit: () => base,
    resolveCommit,
    baselineFacts: () => ({ commit: PUBLISHED_COMMIT, trees }),
    armFacts: (repo, dir, commit) => {
      checked.push(repo);
      return { dir, commit, trees: commit === OLD_COMMIT ? trees : { ...trees, tool: 'candidate' }, copilotCliVersion: '1.0.0' };
    },
    idealDigests: () => ({}),
    prepareRoot: run => { fs.mkdirSync(run, { recursive: true }); return run; },
    loadArm: f => ({
      launch: () => assert.fail('no real process is allowed'),
      skillforgeOutcome: () => ({ outcome: 'lost', reason: 'fake' }),
      runSkillforgeDraft: () => {
        launches.push(f.commit);
        fs.appendFileSync(path.join(study, 'protocol.md'), 'Primary edited during the fake run.\n');
        return { row: { costCredits: 1 }, observedModel: null };
      },
    }),
  };
  assert.equal(await sealInPrimary(['seal', '--stage', 'holdout', '--study', study, '--worktrees', path.join(root, 'arms')], deps), 0);
  const registered = commit('commit holdout fixture', base);
  gitText(['worktree', 'add', '--quiet', '--detach', runner, registered]);
  assert.equal(git(runner, ['status', '--porcelain']).length, 0);
  assert.equal(git(runner, ['rev-parse', 'HEAD']).toString('utf8').trim(), registered);

  write(path.join(study, 'holdout.json'), '{}\n');
  write(path.join(study, 'protocol.md'), '# edited primary protocol\n');
  commit('advance the unrelated primary checkout', registered);
  const { main: inRunner } = await import(pathToFileURL(path.join(runnerStudy, 'run.mjs')).href);
  checked.length = 0;
  await assert.rejects(inRunner(['seal', '--stage', 'dev', '--study', study], deps), /checkout running this command/);
  await assert.rejects(inRunner(['seal', '--stage', 'dev', '--study', runnerStudy, '--final-requests', path.join(repo, 'private')], deps), /outside every checkout/);
  assert.equal(await inRunner(['seal', '--stage', 'dev', '--study', runnerStudy, '--final-requests', finalRequests], deps), 0);
  assert.equal(await inRunner(['dev', '--study', runnerStudy, '--run', run, '--max-usd', '0.205', '--final-requests', finalRequests, '--authorize-ai-use'], deps), 1);
  assert.equal(summaries.at(-1).kind, 'budget');
  assert.equal(launches.length, 1);
  assert.ok(checked.length > 0 && checked.every(dir => dir === runner));
  assert.equal(readJson(path.join(runnerStudy, 'holdout.json')).runnerCommit, base);
  assert.equal(readJson(path.join(runnerStudy, 'holdout.json')).pins.arms.candidate.commit, CANDIDATE_COMMIT);
  assert.equal(fs.existsSync(path.join(runnerStudy, 'requests', 'final')), false);
});

for (const [label, report] of [['no report', undefined], ['false', false], ['a failed report', { ok: false }], ['a bare true', true]]) {
  test(`holdout refuses an archive verifier returning ${label}`, async t => {
    const f = fixture(t);
    f.facts.archive = report;
    await assert.rejects(f.sealHoldout(), /frozen archive did not verify/);
    assert.equal(fs.existsSync(f.holdout), false);
  });
}

test('a failed archive recheck stops a sealed run permanently', async t => {
  const f = fixture(t);
  await f.sealHoldout();
  f.commitHoldout();
  await f.sealDev();
  const ctx = await f.open();
  f.facts.archive = undefined;
  await assert.rejects(ctx.guard(), /frozen archive did not verify/);
  assert.equal(readJson(path.join(f.study, 'stop.json')).kind, 'custody');
});

for (const decision of ['ADVANCE', 'INCONCLUSIVE']) test(`revision seal refuses an initial ${decision} gate`, async t => {
  const f = fixture(t);
  await f.sealHoldout();
  f.commitHoldout();
  await f.sealDev();
  f.recordGate(decision);
  await assert.rejects(f.sealDev({ revision: true }), /eligible initial dev gate/);
  f.recordGate(decision, true);
  await assert.rejects(f.sealDev({ revision: true }), /eligible initial dev gate/);
  assert.equal(fs.existsSync(devSealFile(f.study, true)), false);
});

test('revision seal refuses NOT ADVANCED without revision evidence', async t => {
  const f = fixture(t);
  await f.sealHoldout();
  f.commitHoldout();
  await f.sealDev();
  f.recordGate('NOT ADVANCED');
  await assert.rejects(f.sealDev({ revision: true }), /eligible initial dev gate/);
  assert.equal(fs.existsSync(devSealFile(f.study, true)), false);
});

const promptTest = `${PRODUCT.tool}/tests/unit/prompts.test.ts`;
const otherPrompt = `${PRODUCT.tool}/prompts/repair-skill.md`;
function revisionFixture(t) {
  const f = fixture(t);
  git(f.repo, ['init', '--quiet']);
  const objectDir = git(REPO, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).toString('utf8').trim();
  write(path.join(f.repo, '.git', 'objects', 'info', 'alternates'), `${objectDir}\n`);
  git(f.repo, ['checkout', '--quiet', '--detach', CANDIDATE_COMMIT]);
  let parent = CANDIDATE_COMMIT;
  function candidate(changes) {
    for (const [file, value] of Object.entries(changes)) {
      const target = path.join(f.repo, file);
      if (value === null) fs.unlinkSync(target);
      else write(target, value);
    }
    git(f.repo, ['add', '-A', '--', ...Object.keys(changes)]);
    const tree = git(f.repo, ['write-tree']).toString('utf8').trim();
    parent = git(f.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit-tree', tree,
      '-p', parent, '-m', 'revision fixture']).toString('utf8').trim();
    return parent;
  }
  f.facts.candidate = CANDIDATE_COMMIT;
  return { ...f, candidate, async ready() {
    await f.sealHoldout();
    f.commitHoldout();
    await f.sealDev();
    f.recordGate('NOT ADVANCED', true);
  } };
}

test('an eligible revision allows author.md and its tests but a second revision cannot replace it', async t => {
  const f = revisionFixture(t);
  await f.ready();
  const first = f.candidate({ [AUTHOR_PROMPT]: 'Revised prompt.\n', [promptTest]: 'Revised test.\n' });
  const seal = await f.sealDev({ revision: true, candidate: first });
  assert.equal(seal.candidateCommit, first);
  assert.equal((await f.open({ revision: true })).manifestSha256, seal.sha256);
  const second = f.candidate({ [AUTHOR_PROMPT]: 'Another revision.\n' });
  await assert.rejects(f.sealDev({ revision: true, candidate: second }), /second revision is not permitted/);
  assert.equal((await f.open({ revision: true })).manifestSha256, seal.sha256);
});

test('revision seal refuses changes to a different product prompt even if moved under tests', async t => {
  const f = revisionFixture(t);
  await f.ready();
  const candidate = f.candidate({ [AUTHOR_PROMPT]: 'Revised prompt.\n', [otherPrompt]: null,
    [`${PRODUCT.tool}/tests/other.md`]: 'Other draft prompt.\n' });
  await assert.rejects(f.sealDev({ revision: true, candidate }), /may change only .*author\.md and files under .*tests/);
  assert.equal(fs.existsSync(devSealFile(f.study, true)), false);
});

test('changing only test files is not a description revision', async t => {
  const f = revisionFixture(t);
  await f.ready();
  await assert.rejects(f.sealDev({ revision: true, candidate: f.candidate({ [promptTest]: 'Revised test.\n' }) }), /must change .*author\.md/);
  assert.equal(fs.existsSync(devSealFile(f.study, true)), false);
});

for (const [label, observed, reason] of [
  ['old-arm SHA', { oldCommit: '2'.repeat(40) }, /revision changed old arm: commit/],
  ['Node version', { nodeVersion: 'v99.0.0' }, /revision changed Node version/],
  ['lockfile hash', { candidatePins: { lockfileSha256: sha('changed lock') } }, /revision changed candidate lockfileSha256/],
  ['installed lockfile hash', { candidatePins: { installedLockSha256: sha('changed installed lock') } }, /revision changed candidate installedLockSha256/],
  ['SDK version', { candidatePins: { sdkVersion: '99.0.0' } }, /revision changed candidate sdkVersion/],
  ['CLI version', { candidatePins: { copilotCliVersion: '99.0.0' } }, /revision changed candidate copilotCliVersion/],
]) test(`revision seal refuses a different ${label}`, async t => {
  const f = revisionFixture(t);
  await f.ready();
  const candidate = f.candidate({ [AUTHOR_PROMPT]: 'Revised prompt.\n' });
  // Observe the changed pin only when preparing the revision, after rechecking the original pins.
  f.facts.afterInitialGate = () => Object.assign(f.facts, observed);
  await assert.rejects(f.sealDev({ revision: true, candidate }), reason);
  assert.equal(fs.existsSync(devSealFile(f.study, true)), false);
});

test('opening a sealed revision refuses changed evidence from an otherwise eligible initial gate', async t => {
  const f = revisionFixture(t);
  await f.ready();
  f.facts.gate.revisionEvidence = [{ task: 'fake-dev-0', request: 'Original request' }, { task: 'fake-dev-1', request: 'Other request' }];
  const candidate = f.candidate({ [AUTHOR_PROMPT]: 'Revised prompt.\n' });
  const seal = await f.sealDev({ revision: true, candidate });
  assert.equal((await f.open({ revision: true })).manifestSha256, seal.sha256);
  f.facts.gate.revisionEvidence[0].request = 'Changed request';
  await assert.rejects(f.open({ revision: true }), /prior development gate changed/);
  assert.equal(readJson(path.join(f.study, 'stop.json')).kind, 'custody');
});

test('revision seal refuses changes to the head-to-head harness along with valid prompt changes', async t => {
  const f = revisionFixture(t);
  const operator = 'tests/benchmarks/creator-comparison/head-to-head/operator.mjs';
  f.facts.candidate = f.candidate({ [operator]: 'export const original = true;\n' });
  await f.ready();
  const candidate = f.candidate({ [AUTHOR_PROMPT]: 'Revised prompt.\n', [operator]: 'export const original = false;\n' });
  await assert.rejects(f.sealDev({ revision: true, candidate }), /revision may not change the head-to-head harness/);
  assert.equal(fs.existsSync(devSealFile(f.study, true)), false);
});
