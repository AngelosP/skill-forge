import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as realIo from '../execute-study.mjs';
import { loadTasks } from './operator.mjs';
import { seal, screen, mainPhase, analyseStudy, studyMain, seedOrder, seededShuffle, unscoredStop, startedTasks, screenDecision, manifestDiff, estimate } from './operator-study.mjs';
import { STUDY } from './operator-config.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SEED = 'study-test-seed';
const PILOT = path.join(HERE, 'tasks-pilot.mjs'), IDEAL = path.join(HERE, 'ideal-skills-pilot');
const sha = b => createHash('sha256').update(b).digest('hex');
const write = (f, b) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); };
const lines = f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s));
const { tasks: TASKS, makeCase } = await loadTasks(PILOT);
const ORDER = seedOrder(SEED, TASKS.map(t => t.id));

test('seed order is SHA-256 of (seed, NUL, id); shuffles are seeded; unscored stop rules', () => {
  const ids = ['b', 'a', 'c'], key = id => sha(`s\0${id}`);
  assert.deepEqual(seedOrder('s', ids), [...ids].sort((x, y) => key(x) < key(y) ? -1 : 1));
  assert.deepEqual(seededShuffle([1, 2, 3, 4, 5], 'k'), seededShuffle([1, 2, 3, 4, 5], 'k'));
  assert.deepEqual([...seededShuffle([1, 2, 3, 4, 5], 'k')].sort(), [1, 2, 3, 4, 5]);
  assert.equal(unscoredStop([true, false, false, true, false]), null);
  assert.match(unscoredStop([true, false, false, false]), /3 unscored trials in a row/);
  const ok99 = Array(99).fill(true); ok99[10] = ok99[30] = ok99[50] = ok99[70] = ok99[90] = ok99[95] = false;
  assert.equal(unscoredStop(ok99), null); // 6 of 99: under the 100-trial minimum
  assert.match(unscoredStop([...ok99, true]), /6 of 100 started trials unscored/);
  const five = Array(100).fill(true); [3, 20, 40, 60, 80].forEach(i => { five[i] = false; });
  assert.equal(unscoredStop(five), null); // exactly 5% is not more than 5%
});

test('screening decision: control at most 1 of 2, ideal at least 2 of 3; an unscored trial is not correct', () => {
  const row = (arm, correct, status = 'graded') => ({ arm, correct, status });
  const keep = [row('with_skill', true), row('with_skill', true), row('with_skill', false), row('without_skill', true), row('without_skill', false)];
  assert.equal(screenDecision(keep).keep, true);
  assert.equal(screenDecision([...keep.slice(0, 3), row('without_skill', true), row('without_skill', true)]).keep, false);
  assert.equal(screenDecision([row('with_skill', true), row('with_skill', null, 'unknown'), row('with_skill', false), ...keep.slice(3)]).keep, false);
});

test('time estimate for the full run at concurrency 2', () => {
  const e = estimate();
  assert.ok(e.hours > 5 && e.hours < 12, `${e.hours} h`);
});

// ------------------------------------------------------------------ fake hosts for a whole rehearsal
const caseOf = id => makeCase(TASKS.find(t => t.id === id), SEED);
function fakes({ controlCorrect = [], anthropicThrowsAt = null, failEvals = () => false, caseFor = caseOf, costs = {} } = {}) {
  const usd = { anthropic: 0.25, skillforgeCredits: 4.5, execCredits: 1.5, triggerCredits: 1.5, ...costs };
  const calls = { anthropic: 0, skillforge: 0, validate: 0, evalLive: 0, triggerLive: 0, units: [] };
  const io = { ...realIo, schemas: { manifestSchema: { parse: x => x }, runRecordSchema: { parse: x => x } }, accounting: events => ({ cost: events.some(e => e.type === 'user.message') ? usd.execCredits : usd.triggerCredits }) };
  const anthropic = async ({ workspace, name }) => {
    calls.anthropic++;
    if (calls.anthropic === anthropicThrowsAt) throw new Error('simulated crash inside a draft session');
    write(path.join(workspace, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Anthropic draft.\n---\nAnthropic.\n`);
    return { outcome: 'drafted', costUsd: usd.anthropic, activation: { attested: true, via: 'slash' }, observedModels: { init: 'claude-sonnet-5-5', assistant: ['claude-sonnet-5-5'] }, elapsedMs: 20000 };
  };
  const skillforge = ({ io: i, c }) => {
    calls.skillforge++;
    write(path.join(c.frozen, 'SKILL.md'), `---\nname: ${c.task}\ndescription: Skillforge draft.\n---\nSkillforge.\n`);
    const files = i.inventory(c.frozen);
    return { row: { status: 'frozen', costCredits: usd.skillforgeCredits, candidateDigest: i.treeDigest(files), files, directories: [], elapsedMs: 19000 }, exitCode: 0, wallMs: 1, observedModel: 'claude-sonnet-5.5' };
  };
  const evalRun = args => {
    const opt = k => args[args.indexOf(k) + 1], skill = args[2], out = opt('--out'), task = opt('--case'), repeats = Number(opt('--repeats'));
    const arms = args.includes('--baseline') ? ['with_skill', 'without_skill'] : ['with_skill'], n = arms.length * repeats;
    if (args.includes('--dry-run')) return { status: 0, stderr: '', stdout: JSON.stringify({ dryRun: true, model: opt('--model'), activationMode: 'auto', repeats,
      concurrency: Number(opt('--concurrency')), sessions: n, trials: n, graderSessions: 0, comparisonSessions: 0, cases: [task], arms, skill: { dir: skill }, outDir: out }) };
    calls.evalLive++;
    if (failEvals(calls.evalLive)) return { status: 1, stderr: 'boom', stdout: JSON.stringify({ command: 'eval run', planned: n, recorded: 0, aborted: true, leftovers: [] }) };
    const suiteBytes = fs.readFileSync(opt('--suite')), prompt = JSON.parse(suiteBytes).cases[0].prompt;
    const fixture = fs.readFileSync(path.join(path.dirname(opt('--suite')), 'fixture', 'input.json'));
    const kase = caseFor(task), id = `bench-${calls.evalLive}`, root = path.join(out, id), snap = 'd'.repeat(64);
    write(path.join(root, 'manifest.json'), JSON.stringify({ model: opt('--model'), repeats, seed: Number(opt('--seed')), skill: { name: task, snapshotSha256: snap }, suite: { sha256: sha(suiteBytes) } }));
    for (const arm of arms) for (let trial = 1; trial <= repeats; trial++) {
      const rel = `${task}/${arm}/trial-00${trial}`, dir = path.join(root, 'cases', ...rel.split('/'));
      const written = arm === 'with_skill' || controlCorrect.includes(task) ? kase.outputs : [];
      for (const o of written) write(path.join(dir, 'outputs', o.name), o.text);
      write(path.join(dir, 'run.json'), JSON.stringify({ runId: `${id}/${rel}`, arm, trial, evalId: task, status: 'completed', model: opt('--model'),
        tokenUsage: { models: [opt('--model')] }, promptSha256: sha(prompt), skillSha256: arm === 'with_skill' ? snap : null, isolation: { snapshotUnchanged: true },
        wallTimeMs: 1000, activation: { verdict: arm === 'with_skill' ? 'invoked' : 'not_invoked' },
        cleanup: { stopped: true, disconnected: true, sessionDeleted: true, sandboxRemoved: true, errors: [] }, mediation: { unmediated: { outside: 0 }, sessionFolderWrites: 0 },
        outputs: [{ path: 'input.json', sha256: sha(fixture), bytes: fixture.length, status: 'unchanged', saved: false },
          ...written.map(o => ({ path: o.name, sha256: sha(o.text), bytes: Buffer.byteLength(o.text), status: 'created', saved: true }))] }));
      write(path.join(dir, 'events.jsonl'), JSON.stringify({ type: 'user.message', data: { content: prompt } }) + '\n');
    }
    return { status: 0, stderr: '', stdout: JSON.stringify({ command: 'eval run', benchmarkId: id, planned: n, recorded: n, aborted: false, leftovers: [] }) };
  };
  const triggerRun = args => {
    const opt = k => args[args.indexOf(k) + 1], skill = args[2], out = opt('--out'), suite = JSON.parse(fs.readFileSync(opt('--suite'), 'utf8')), ids = suite.cases.map(c => c.id);
    if (args.includes('--dry-run')) return { status: 0, stderr: '', stdout: JSON.stringify({ dryRun: true, model: opt('--model'), triggerRule: opt('--trigger-rule'), repeats: 1,
      arms: ['with_skill'], cases: ids, sessions: ids.length, trials: ids.length, graderSessions: 0, comparisonSessions: 0, concurrency: Number(opt('--concurrency')), skill: { dir: skill }, outDir: out }) };
    calls.triggerLive++;
    const root = path.join(out, `trig-${calls.triggerLive}`), snap = path.join(root, 'candidate.snapshot', suite.skillName);
    for (const f of realIo.inventory(skill)) write(path.join(snap, f.path), fs.readFileSync(path.join(skill, f.path)));
    const isA = fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8').includes('Anthropic.');
    const trials = ids.map(evalId => {
      write(path.join(root, 'cases', evalId, 'with_skill', 'trial-001', 'events.jsonl'), '{}\n');
      const loaded = evalId.startsWith('positive') || (isA && evalId === 'near-miss-n01');
      return { arm: 'with_skill', evalId, trial: 1, valid: true, firstToolVerdict: loaded ? 'invoked' : 'not_invoked', anyTimeVerdict: loaded ? 'invoked' : 'not_invoked' };
    });
    write(path.join(root, 'benchmark.json'), JSON.stringify({ model: opt('--model'), status: 'complete', trials }));
    return { status: 0, stderr: '', stdout: JSON.stringify({ ok: true }) };
  };
  const launch = args => {
    if (args[0] === 'validate') { calls.validate++; return { status: 0, stdout: JSON.stringify({ ok: true, skill: { name: path.basename(args[1]), diagnostics: [] } }), stderr: '' }; }
    if (args[0] === 'trigger') return triggerRun(args);
    return evalRun(args);
  };
  const hostFacts = async () => ({ skillforge: { head: 'h', toolTree: 't', skillTree: 's', launcherSha256: 'l', clean: true },
    anthropic: { revision: STUDY.anthropic.revision, tree: STUDY.anthropic.tree, skillMdSha256: 'm', folderSha256: 'f', clean: true }, claudeCode: { version: '2.1.326', binarySha256: 'b' } });
  return { calls, deps: { io, launch, anthropic, skillforge, hostFacts, log: () => {}, allowSamePid: true } };
}
const requestDoc = id => ({ positives: Array.from({ length: 8 }, (_, i) => `${id}: please do the job ${i}`), nearMisses: Array.from({ length: 12 }, (_, i) => `${id}: a different job ${i}`) });
/** A rehearsal study on the pilot tasks; only `filled` tasks get a final request selection. */
async function setup(base, filled) {
  const requests = path.join(base, 'requests'), protocol = path.join(base, 'protocol.md');
  for (const id of filled) {
    write(path.join(requests, `${id}.json`), JSON.stringify(requestDoc(id)));
    write(path.join(requests, `${id}.candidates.json`), '{}'); write(path.join(requests, `${id}.judge.json`), '{}');
  }
  write(protocol, '# rules\n');
  const study = path.join(base, 'study');
  return { study, requests, protocol, o: { study, authorizeAiUse: true, maxUsd: 30 } };
}
const withBase = async fn => {
  const base = path.join(process.env.LOCALAPPDATA, `h2h-study-test-${randomUUID()}`);
  try { await fn(base); } finally { fs.rmSync(base, { recursive: true, force: true }); }
};
const sealIt = (s, deps) => seal({ study: s.study, rehearsal: true, seed: SEED, tasksModule: PILOT, idealSkills: IDEAL, requests: s.requests, protocol: s.protocol }, deps);
const ledgerOf = s => lines(path.join(s.study, 'ledger.jsonl'));

test('whole rehearsal: seal, screen (unfilled and easy tasks dropped), run-all, analyse; one ledger, every unit paid once', async () => withBase(async base => {
  const [a, b, easy] = ORDER, s = await setup(base, [a, b, easy]), { calls, deps } = fakes({ controlCorrect: [easy] });
  const sealed = await sealIt(s, deps);
  assert.equal(sealed.sealed, true); assert.ok(sealed.problems.some(p => /seed/.test(p)));
  const out = []; deps.out = x => out.push(x);
  assert.equal(await studyMain(['run-all', '--study', s.study, '--max-usd', '30', '--authorize-ai-use', '--rehearsal'], deps), 0);
  const sel = JSON.parse(fs.readFileSync(path.join(s.study, 'screen', 'selection.json'), 'utf8'));
  assert.deepEqual(sel.selected, [a, b]); assert.equal(sel.shortfall, STUDY.tasks - 2);
  assert.match(sel.screened.find(x => x.task === easy).reason, /control correct 2 of 2/);
  assert.equal(sel.screened.filter(x => /requests not filled/.test(x.reason)).length, TASKS.length - 3);
  assert.deepEqual([calls.anthropic, calls.skillforge, calls.triggerLive], [6, 6, 12]);
  const led = ledgerOf(s), reserves = led.filter(e => e.type === 'reserve').map(e => e.unit);
  assert.equal(new Set(reserves).size, reserves.length);
  assert.equal(reserves.length, 3 + 2 * (6 + 7 + 6)); // 3 screenings; per task 6 drafts, 7 correctness units, 6 skill-choice batches
  assert.ok(led.filter(e => e.type === 'settle').every(e => e.source === 'reported'));
  // Draft order alternates creators, Anthropic first.
  assert.deepEqual(reserves.filter(u => u.startsWith(`draft:${a}:`)).map(u => u.split(':')[2]), ['anthropic-1', 'skillforge-1', 'anthropic-2', 'skillforge-2', 'anthropic-3', 'skillforge-3']);
  const r = analyseStudy({ study: s.study });
  assert.equal(r.analysis.complete, 2); assert.equal(r.analysis.verdict, 'INCONCLUSIVE'); // primary passes, but fewer than 24 tasks
  near(r.analysis.bounds.ft.mean, 100 / 12);
  assert.match(out.join(''), /INCONCLUSIVE/);
  // Re-running costs nothing and starts no session.
  const before = { ...calls };
  assert.equal(await studyMain(['run-all', '--study', s.study, '--max-usd', '30', '--authorize-ai-use', '--rehearsal'], deps), 0);
  assert.deepEqual({ ...calls }, before); assert.equal(ledgerOf(s).length, led.length);
}));
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, `${x} vs ${y}`);

test('seal check: paid phases refuse when unsealed, when a request or judge file or the protocol changed, and without authorization', async () => withBase(async base => {
  const s = await setup(base, [ORDER[0]]), { calls, deps } = fakes();
  write(path.join(s.study, 'study.json'), JSON.stringify({ study: 'x', seed: SEED, tasksModule: PILOT, idealSkills: IDEAL, requests: s.requests, protocol: s.protocol }));
  await assert.rejects(screen({ ...s.o, rehearsal: true }, deps), /not sealed/);
  fs.rmSync(s.study, { recursive: true });
  await sealIt(s, deps);
  await assert.rejects(screen({ ...s.o, authorizeAiUse: false }, deps), /--authorize-ai-use/);
  await assert.rejects(screen({ ...s.o, maxUsd: 31 }, deps), /--max-usd/);
  write(path.join(s.requests, `${ORDER[0]}.judge.json`), '{"changed":true}');
  await assert.rejects(screen({ ...s.o, rehearsal: true }, deps), /sealed inputs changed: requests\./);
  write(path.join(s.requests, `${ORDER[0]}.judge.json`), '{}');
  write(s.protocol, '# rules, edited\n');
  await assert.rejects(screen({ ...s.o, rehearsal: true }, deps), /sealed inputs changed: protocol\.sha256/);
  assert.equal(calls.evalLive, 0);
  assert.deepEqual(manifestDiff({ a: 1, skillforge: { head: 'x' } }, { a: 1, skillforge: { head: 'y' } }), []);
}));

test('a real seal refuses a non-study seed and too few request selections unless the shortfall is accepted', async () => withBase(async base => {
  const s = await setup(base, [ORDER[0]]), { deps } = fakes(), args = { study: s.study, tasksModule: PILOT, idealSkills: IDEAL, requests: s.requests, protocol: s.protocol };
  await assert.rejects(seal({ ...args, seed: SEED }, deps), /study seed/);
  const refused = await seal({ ...args, seed: STUDY.seed }, deps);
  assert.equal(refused.sealed, false); assert.match(refused.problems.join(), /only 1 task\(s\) have a final request selection/);
  assert.equal(fs.existsSync(path.join(s.study, 'manifest.json')), false);
  const ok = await seal({ ...args, seed: STUDY.seed, allowShortfall: true }, deps);
  assert.equal(ok.sealed, true); assert.equal(ok.rehearsal, false);
  assert.equal((await seal({ study: s.study }, deps)).matches, true); // re-sealing only re-checks; it never overwrites
}));

test('ledger stop: screening stops cleanly before a task whose reservation no longer fits; the hold-back stops before a study task', async () => withBase(async base => {
  const s = await setup(base, [ORDER[0], ORDER[1]]), { calls, deps } = fakes();
  await sealIt(s, deps);
  const r = await screen({ ...s.o, maxUsd: 0.2, rehearsal: true }, deps);
  assert.equal(r.kind, 'budget'); assert.match(r.stopped, /hold-back/); assert.equal(calls.evalLive, 2); // one task: paired run + skill-only run
  assert.equal(fs.existsSync(path.join(s.study, 'screen', 'selection.json')), false);
  assert.ok(fs.existsSync(path.join(s.study, 'stop.json')));
  await assert.rejects(screen({ ...s.o, rehearsal: true }, deps), /study stopped/);
}));

test('hold-back: a study task starts only if its full reservation fits; nothing is skipped half-way', async () => withBase(async base => {
  const s = await setup(base, [ORDER[0]]), { calls, deps } = fakes();
  await sealIt(s, deps);
  assert.equal((await screen({ ...s.o, maxUsd: 4, rehearsal: true }, deps)).done, true);
  const r = await mainPhase('run-all', { ...s.o, maxUsd: 4, rehearsal: true }, deps);
  assert.equal(r.kind, 'budget'); assert.equal(calls.anthropic + calls.skillforge, 0);
}));

test('resume: an open reservation without a claim is reused, not paid again', async () => withBase(async base => {
  const s = await setup(base, [ORDER[0]]), { deps } = fakes();
  await sealIt(s, deps);
  write(path.join(s.study, 'ledger.jsonl'), JSON.stringify({ type: 'reserve', unit: `screen:${ORDER[0]}`, usd: 0.15, at: 'x' }) + '\n');
  assert.equal((await screen({ ...s.o, rehearsal: true }, deps)).done, true);
  const led = ledgerOf(s);
  assert.deepEqual(led.map(e => e.type), ['reserve', 'settle']); near(led[1].usd, 5 * 0.015);
}));

test('one restart: a crash leaves its unit charged at the reservation and never rerun; a second crash ends the run', async () => withBase(async base => {
  const s = await setup(base, [ORDER[0]]), { calls, deps } = fakes({ anthropicThrowsAt: 2 });
  await sealIt(s, deps);
  await screen({ ...s.o, rehearsal: true }, deps);
  await assert.rejects(mainPhase('run-all', { ...s.o, rehearsal: true }, deps), /simulated crash/);
  const unit = `draft:${ORDER[0]}:anthropic-2`;
  assert.ok(fs.existsSync(path.join(s.study, 'main', ORDER[0], 'drafts', 'anthropic-2', 'claim.json')));
  const r = await mainPhase('run-all', { ...s.o, rehearsal: true }, deps);
  assert.equal(r.done, true); assert.equal(calls.anthropic, 3); // the crashed unit is not rerun
  const led = ledgerOf(s).filter(e => e.unit === unit);
  assert.deepEqual(led.map(e => [e.type, e.usd, e.source ?? null]), [['reserve', 0.3, null], ['settle', 0.3, 'reservation (interrupted)']]);
  const a = analyseStudy({ study: s.study }).analysis;
  assert.equal(a.complete, 0); assert.match(a.rows[0].incomplete.join(), /anthropic-2 interrupted/);
  assert.match(analyseStudy({ study: s.study }).markdown, /harness fault/);
  // A second fault: the next start refuses and the run ends as an early stop.
  const runs = path.join(s.study, 'runs.jsonl');
  fs.appendFileSync(runs, JSON.stringify({ event: 'start', id: 'crashed-again', phase: 'trigger', at: 'x' }) + '\n');
  await assert.rejects(mainPhase('trigger', { ...s.o, rehearsal: true }, deps), /2 harness faults/);
  assert.match(JSON.parse(fs.readFileSync(path.join(s.study, 'stop.json'), 'utf8')).reason, /early stop/);
}));

test('unscored stop: three unscored trials in a row stop the study', async () => withBase(async base => {
  const s = await setup(base, [ORDER[0], ORDER[1]]), { deps } = fakes({ failEvals: () => true });
  await sealIt(s, deps);
  const r = await screen({ ...s.o, rehearsal: true }, deps);
  assert.match(r.stopped, /3 unscored trials in a row/);
  assert.match(JSON.parse(fs.readFileSync(path.join(s.study, 'concurrency.json'), 'utf8')).reason, /unscored/);
}));

// Prototype ledgers: Sonnet drafts ~$0.043 (Skillforge) and ~$0.064 (Anthropic); Haiku trials ~$0.003 (correctness) and ~$0.0016 (skill choice).
const REAL = { anthropic: 0.064, skillforgeCredits: 4.3, execCredits: 0.3, triggerCredits: 0.16 };

test('hold-back: screened tasks whose study units have not begun do not count as started', async () => withBase(async base => {
  const [a, b] = ORDER, s = await setup(base, [a, b]), { calls, deps } = fakes({ costs: REAL });
  await sealIt(s, deps);
  assert.equal((await screen({ ...s.o, rehearsal: true }, deps)).done, true);
  assert.deepEqual(startedTasks(ledgerOf(s), [a, b], a), []);
  // $5 holds one task's $4.14 at a time, never both: counting b's screening as a start would stop before any draft.
  const r = await mainPhase('run-all', { ...s.o, maxUsd: 5, rehearsal: true }, deps);
  assert.equal(r.done, true, r.stopped); assert.deepEqual([calls.anthropic, calls.skillforge], [6, 6]);
  assert.deepEqual(startedTasks(ledgerOf(s), [a, b], null), [a, b]);
}));

test('whole study simulated: 41 screened, 32 selected, $30 ceiling, ~$18 at prototype costs, every task complete, no stop', async () => withBase(async base => {
  const STUDY_MODULE = path.join(HERE, 'tasks-study.mjs'), STUDY_IDEAL = path.join(HERE, 'ideal-skills-study');
  const { tasks, makeCase: mk } = await loadTasks(STUDY_MODULE), ids = tasks.map(t => t.id), order = seedOrder(SEED, ids);
  assert.ok(order.length >= 42, `${order.length} study tasks`);
  const easy = order.slice(0, 41).filter((_, i) => i % 4 === 1).slice(0, 9); // 9 drops among the first 41, so the 32nd keep is the 41st screened
  const s = await setup(base, ids), cases = new Map(tasks.map(t => [t.id, mk(t, SEED)]));
  const { calls, deps } = fakes({ controlCorrect: easy, caseFor: id => cases.get(id), costs: REAL });
  assert.equal((await seal({ study: s.study, rehearsal: true, seed: SEED, tasksModule: STUDY_MODULE, idealSkills: STUDY_IDEAL, requests: s.requests, protocol: s.protocol }, deps)).sealed, true);
  const r = await mainPhase('run-all', { ...s.o, rehearsal: true }, deps).catch(e => e), stopFile = path.join(s.study, 'stop.json');
  assert.ok(r instanceof Error && /screening has not finished/.test(r.message)); // run-all via the CLI screens first; here, screen explicitly
  assert.equal(fs.existsSync(stopFile), false);
  assert.equal((await screen({ ...s.o, rehearsal: true }, deps)).done, true);
  const sel = JSON.parse(fs.readFileSync(path.join(s.study, 'screen', 'selection.json'), 'utf8'));
  assert.equal(sel.screened.length, 41); assert.equal(sel.selected.length, 32); assert.equal(sel.shortfall, 0);
  const done = await mainPhase('run-all', { ...s.o, rehearsal: true }, deps);
  assert.equal(done.done, true, done.stopped); assert.equal(fs.existsSync(stopFile), false);
  assert.deepEqual([calls.anthropic, calls.skillforge, calls.triggerLive], [96, 96, 192]);
  const a = analyseStudy({ study: s.study }).analysis;
  assert.equal(a.complete, 32);
  const spent = done.spentUsd;
  assert.ok(spent > 15 && spent < 21, `spent $${spent}`);
}));