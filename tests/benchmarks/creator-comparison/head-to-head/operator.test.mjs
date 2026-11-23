import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { TASKS, makeCase } from '../delivery/tasks.mjs';
import * as realIo from '../execute-study.mjs';
import { plan, formatPlan, createLedger, evalArgs, evalPreviewProblems, parseArgs, liveGate, run, H2H } from './operator.mjs';
import { load, summarize, formatSummary } from './run-summary.mjs';
import { main } from './run.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
const pick = ids => ids.map(id => TASKS.find(t => t.id === id));

test('plan: 3 tasks x 2 drafts x 2 repeats is 12 drafts and 30 executions; Anthropic authors first', () => {
  const p = plan({ tasks: pick(['league-table', 'reorder-plan', 'config-drift']), drafts: 2, repeats: 2, seed: '20261201' });
  assert.deepEqual(p.sessions, { authoring: 12, executions: 30 });
  assert.equal(p.authoring[0].unit, 'draft:league-table:anthropic-1');
  assert.equal(p.execution.length, 12);
  assert.equal(new Set(p.authoring.map(u => u.unit)).size, 12);
  assert.throws(() => plan({ tasks: pick(['league-table']), drafts: 0, repeats: 2, seed: 's' }), /--drafts/);
  assert.throws(() => plan({ tasks: pick(['league-table', 'league-table']), drafts: 1, repeats: 1, seed: 's' }), /unique/);
});

test('ledger: reserve before start, settle at the reported cost, refuse past the ceiling, persist and resume', () => {
  const kept = [], l = createLedger(1, [], e => kept.push(e));
  assert.ok(l.reserve('a', 0.6)); assert.equal(l.reserve('b', 0.5), false);
  l.settle('a', 0.2, 'reported'); assert.equal(l.spent(), 0.2);
  assert.ok(l.reserve('b', 0.5)); assert.equal(l.spent(), 0.7); assert.ok(l.open('b'));
  assert.throws(() => l.reserve('a', 0.1), /already/);
  const again = createLedger(1, kept);
  assert.equal(again.spent(), 0.7); assert.ok(again.open('b')); assert.equal(again.fits(0.31), false);
});

test('eval commands: control rides as --baseline none, otherwise --skip-baseline; previews are checked field by field', () => {
  const c = { frozen: 'C:\\x\\f\\t', suiteFile: 'C:\\x\\s.json', task: 't', repeats: 2, concurrency: 2, sandbox: 'C:\\x\\sb', out: 'C:\\x\\o', evalSeed: 7, sessions: 4, withControl: true };
  const a = evalArgs(c, true);
  assert.equal(a[a.indexOf('--model') + 1], 'claude-haiku-5.5'); assert.equal(a[a.indexOf('--baseline') + 1], 'none');
  assert.equal(a[a.indexOf('--concurrency') + 1], '2'); assert.ok(a.includes('--dry-run'));
  assert.ok(evalArgs({ ...c, withControl: false, sessions: 2 }, false).includes('--skip-baseline'));
  const data = { dryRun: true, model: 'claude-haiku-5.5', activationMode: 'auto', repeats: 2, concurrency: 2, sessions: 4, trials: 4, graderSessions: 0,
    comparisonSessions: 0, cases: ['t'], arms: ['without_skill', 'with_skill'], skill: { dir: c.frozen }, outDir: c.out };
  assert.deepEqual(evalPreviewProblems(c, { code: 0, data }), []);
  assert.deepEqual(evalPreviewProblems(c, { code: 0, data: { ...data, concurrency: 1, model: 'x' } }), ['model', 'concurrency']);
});

test('live gate refuses before anything is read or spawned', async () => {
  let calls = 0;
  const deps = { launch: () => { calls++; }, anthropic: () => { calls++; }, skillforge: () => { calls++; }, log: () => {} };
  const o = parseArgs(['run', '--base', 'C:\\nowhere\\h2h', '--seed', 's', '--tasks', 'league-table']);
  await assert.rejects(run({ ...o, maxUsd: 5 }, deps), /--authorize-ai-use/);
  await assert.rejects(run({ ...o, authorizeAiUse: true }, deps), /--max-usd/);
  await assert.rejects(run({ ...o, authorizeAiUse: true, maxUsd: 0.2 }, deps), /cannot cover/);
  assert.equal(calls, 0);
  assert.throws(() => parseArgs(['run', '--yes']), /unknown option/);
  assert.doesNotThrow(() => liveGate({ ...o, authorizeAiUse: true, maxUsd: 5 }));
});

// ------------------------------------------------------------------ a whole run against fake hosts
function fakes({ anthropicCosts, failLiveEvals = 0 }) {
  const calls = { anthropic: 0, skillforge: 0, evalLive: [], validate: 0, authorModels: [] };
  const io = { ...realIo, schemas: { manifestSchema: { parse: x => x }, runRecordSchema: { parse: x => x } }, accounting: () => ({ cost: 1.5 }) };
  const write = (f, b) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); };
  const anthropic = async ({ workspace, name, prompt, model }) => {
    calls.authorModels.push(model);
    const n = calls.anthropic++, cost = anthropicCosts[n];
    assert.ok(prompt.startsWith('/skill-creator '));
    if (cost === 'timeout') return { outcome: 'failed', failure: 'timeout', costUsd: null, observedModels: { init: 'claude-sonnet-5-5', assistant: [] } };
    write(path.join(workspace, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Anthropic draft.\nlicense: MIT\n---\nDo it.\n`);
    write(path.join(workspace, name, 'scripts', 'run.py'), 'print(1)\n');
    return { outcome: 'drafted', costUsd: cost, activation: { attested: true, via: 'slash' }, observedModels: { init: 'claude-sonnet-5-5', assistant: ['claude-sonnet-5-5'] } };
  };
  const skillforge = ({ io: i, c, model }) => {
    calls.authorModels.push(model);
    calls.skillforge++;
    fs.mkdirSync(c.frozen, { recursive: true });
    fs.writeFileSync(path.join(c.frozen, 'SKILL.md'), `---\nname: ${c.task}\ndescription: Skillforge draft.\n---\nDo it.\n`);
    const files = i.inventory(c.frozen);
    return { row: { status: 'frozen', costCredits: 4.5, candidateDigest: i.treeDigest(files), files, directories: [] }, exitCode: 0, wallMs: 1, observedModel: 'claude-sonnet-5.5' };
  };
  const launch = args => {
    if (args[0] === 'validate') { calls.validate++; return { status: 0, stdout: JSON.stringify({ ok: true, skill: { name: 'x', diagnostics: [{ severity: 'info', code: 'SCRIPTS_BUNDLED' }] }, suite: { diagnostics: [] } }), stderr: '' }; }
    const opt = k => args[args.indexOf(k) + 1], skill = args[2], out = opt('--out'), task = opt('--case'), repeats = Number(opt('--repeats'));
    const arms = args.includes('--baseline') ? ['with_skill', 'without_skill'] : ['with_skill'], n = arms.length * repeats;
    if (args.includes('--dry-run')) return { status: 0, stderr: '', stdout: JSON.stringify({ dryRun: true, model: opt('--model'), activationMode: 'auto', repeats,
      concurrency: Number(opt('--concurrency')), sessions: n, trials: n, graderSessions: 0, comparisonSessions: 0, cases: [task], arms, skill: { dir: skill }, outDir: out }) };
    calls.evalLive.push({ concurrency: Number(opt('--concurrency')), arms, model: opt('--model') });
    if (calls.evalLive.length <= failLiveEvals) return { status: 1, stderr: 'boom', stdout: JSON.stringify({ command: 'eval run', planned: n, recorded: 0, aborted: true, leftovers: [] }) };
    const suiteBytes = fs.readFileSync(opt('--suite')), suite = JSON.parse(suiteBytes), prompt = suite.cases[0].prompt;
    const fixture = fs.readFileSync(path.join(path.dirname(opt('--suite')), 'fixture', 'input.json'));
    const kase = makeCase(TASKS.find(t => t.id === task), '20261201'), id = `bench-${calls.evalLive.length}`, root = path.join(out, id), snap = 'd'.repeat(64);
    write(path.join(root, 'manifest.json'), JSON.stringify({ model: opt('--model'), repeats, seed: Number(opt('--seed')), skill: { name: task, snapshotSha256: snap }, suite: { sha256: sha(suiteBytes) } }));
    for (const arm of arms) for (let trial = 1; trial <= repeats; trial++) {
      const rel = `${task}/${arm}/trial-00${trial}`, dir = path.join(root, 'cases', ...rel.split('/')), written = arm === 'with_skill' ? kase.outputs : [];
      for (const o of written) write(path.join(dir, 'outputs', o.name), o.text);
      write(path.join(dir, 'run.json'), JSON.stringify({ runId: `${id}/${rel}`, arm, trial, evalId: task, status: 'completed', model: opt('--model'),
        tokenUsage: { models: [opt('--model')] }, promptSha256: sha(prompt), skillSha256: arm === 'with_skill' ? snap : null, isolation: { snapshotUnchanged: true },
        wallTimeMs: 1000, activation: { verdict: arm === 'with_skill' ? 'invoked' : 'not_invoked' },
        cleanup: { stopped: true, disconnected: true, sessionDeleted: true, sandboxRemoved: true, errors: [] },
        mediation: { unmediated: { outside: 0 }, sessionFolderWrites: 0 },
        outputs: [{ path: 'input.json', sha256: sha(fixture), bytes: fixture.length, status: 'unchanged', saved: false },
          ...written.map(o => ({ path: o.name, sha256: sha(o.text), bytes: Buffer.byteLength(o.text), status: 'created', saved: true }))] }));
      write(path.join(dir, 'events.jsonl'), JSON.stringify({ type: 'user.message', data: { content: prompt } }) + '\n');
    }
    return { status: 0, stderr: '', stdout: JSON.stringify({ command: 'eval run', benchmarkId: id, planned: n, recorded: n, aborted: false, leftovers: [] }) };
  };
  return { calls, deps: { io, launch, anthropic, skillforge, log: () => {} } };
}
const withBase = async fn => {
  const base = path.join(process.env.LOCALAPPDATA, `h2h-test-${randomUUID()}`);
  try { await fn(base); } finally { fs.rmSync(base, { recursive: true, force: true }); }
};
const opts = base => ({ ...parseArgs(['run', '--base', base, '--seed', '20261201', '--tasks', 'league-table', '--drafts', '2', '--repeats', '2', '--max-usd', '5', '--authorize-ai-use']) });

test('a whole run: drafts frozen and validated before execution, losses not executed, control once, ledger settled, summary', async () => withBase(async base => {
  const { calls, deps } = fakes({ anthropicCosts: [0.25, 'timeout'] });
  const r = await run(opts(base), deps);
  assert.equal(r.done, true);
  assert.deepEqual([calls.anthropic, calls.skillforge, calls.validate], [2, 2, 3]);
  assert.deepEqual(calls.evalLive.map(x => x.arms.length), [2, 1, 1]); // control rides once, with the first frozen draft
  // 0.25 + 0.045 x 2 + timed-out Anthropic draft at its reservation + 8 executions x $0.015
  assert.equal(r.spentUsd, Math.round((0.25 + 0.09 + H2H.reserve.anthropic + 8 * 0.015) * 1e6) / 1e6);
  const s = summarize(load(base));
  assert.equal(s.creators.anthropic.frozen, 1); assert.deepEqual(s.creators.anthropic.failures, ['draft:league-table:anthropic-2: failed (timeout)']);
  assert.deepEqual(s.creators.anthropic.extraFrontmatter, ['license']); assert.equal(s.creators.anthropic.withScripts, 1);
  assert.equal(s.creators.skillforge.correct, 4); assert.equal(s.creators.anthropic.correct, 2);
  assert.deepEqual(s.control, { graded: 2, correct: 0, strictPass: 0 });
  assert.equal(s.agreement.withinDraft.pairs, 3); assert.equal(s.agreement.betweenDrafts.pairs, 4);
  assert.equal(s.costs.spentUsd, r.spentUsd);
  assert.ok(formatSummary(s).includes('failed (timeout)'));
  // Rerunning a finished base replays nothing.
  const again = fakes({ anthropicCosts: [] });
  assert.equal((await run(opts(base), again.deps)).done, true);
  assert.deepEqual([again.calls.anthropic, again.calls.skillforge, again.calls.evalLive.length], [0, 0, 0]);
  let printed = ''; await main(['summary', '--base', base], { out: s2 => { printed += s2; } });
  assert.ok(printed.includes('## league-table') && printed.includes('control'));
}));

test('an expensive first Anthropic draft pauses the run until --continue-after-pause; unscored trials drop concurrency to 1', async () => withBase(async base => {
  const { calls, deps } = fakes({ anthropicCosts: [0.9, 0.3], failLiveEvals: 1 });
  const first = await run(opts(base), deps);
  assert.equal(first.paused, 'draft:league-table:anthropic-1'); assert.equal(calls.anthropic, 1); assert.equal(calls.skillforge, 0);
  assert.equal((await run(opts(base), deps)).paused, 'draft:league-table:anthropic-1');
  assert.equal(calls.anthropic, 1);
  const done = await run({ ...opts(base), continueAfterPause: true }, deps);
  assert.equal(done.done, true);
  assert.deepEqual(calls.evalLive.map(x => x.concurrency), [2, 1, 1, 1]);
  const s = summarize(load(base));
  assert.equal(s.control.graded, 0); // the control rode with the failed eval and is not run again
  assert.ok(s.tasks[0].rows.find(x => x.creator === 'skillforge' && x.draft === 1).repeats.every(x => x.status === 'unknown'));
}));

test('several tasks with an ideal arm: shared folders set up once, ideal frozen without a session and run first with the control', async () => withBase(async base => {
  const idealRoot = `${base}-ideal`, tasks = ['league-table', 'reorder-plan'];
  try {
    for (const id of tasks) { fs.mkdirSync(path.join(idealRoot, id), { recursive: true }); fs.writeFileSync(path.join(idealRoot, id, 'SKILL.md'), `---\nname: ${id}\ndescription: Ideal.\n---\nIdeal.\n`); }
    const o = { ...parseArgs(['run', '--base', base, '--seed', '20261201', '--tasks', tasks.join(','), '--drafts', '1', '--repeats', '2', '--max-usd', '5',
      '--ideal-skills', idealRoot, '--authorize-ai-use']) };
    const { calls, deps } = fakes({ anthropicCosts: [0.06, 0.07] });
    const r = await run(o, deps);
    assert.equal(r.done, true);
    assert.deepEqual([calls.anthropic, calls.skillforge, calls.validate], [2, 2, 6]);
    assert.deepEqual(calls.evalLive.map(x => x.arms.length), [2, 1, 1, 2, 1, 1]); // per task: ideal + control, then the drafts
    const s = summarize(load(base));
    assert.deepEqual(Object.keys(s.creators), ['ideal', 'skillforge', 'anthropic']);
    assert.deepEqual([s.creators.ideal.frozen, s.creators.ideal.correct, s.creators.ideal.meanAuthorCostUsd], [2, 4, 0]);
    assert.deepEqual(s.control, { graded: 4, correct: 0, strictPass: 0 });
    assert.equal(r.spentUsd, Math.round((0.13 + 0.09 + 16 * 0.015) * 1e6) / 1e6); // the ideal arm authors nothing
    // A changed ideal skill no longer matches the bound plan.
    fs.appendFileSync(path.join(idealRoot, 'league-table', 'SKILL.md'), 'edit\n');
    await assert.rejects(run(o, fakes({ anthropicCosts: [] }).deps), /different plan/);
  } finally { fs.rmSync(idealRoot, { recursive: true, force: true }); }
}));

test('levers: --author-model haiku reaches both creators; --reuse-drafts re-executes frozen skills on another executor with no authoring', async () => withBase(async base => {
  const idealRoot = `${base}-ideal`, other = `${base}-reuse`, tasks = ['league-table', 'reorder-plan'];
  try {
    for (const id of tasks) { fs.mkdirSync(path.join(idealRoot, id), { recursive: true }); fs.writeFileSync(path.join(idealRoot, id, 'SKILL.md'), `---\nname: ${id}\ndescription: Ideal.\n---\nIdeal.\n`); }
    const common = ['--tasks', tasks.join(','), '--repeats', '2', '--max-usd', '5', '--authorize-ai-use'];
    const first = fakes({ anthropicCosts: [0.01, 0.01] });
    const a = await run(parseArgs(['run', '--base', base, '--seed', '20261201', '--drafts', '1', '--ideal-skills', idealRoot, '--author-model', 'haiku', ...common]), first.deps);
    assert.equal(a.done, true);
    assert.deepEqual(first.calls.authorModels, ['claude-haiku-5-5', 'claude-haiku-5.5', 'claude-haiku-5-5', 'claude-haiku-5.5']);
    assert.ok(first.calls.evalLive.every(x => x.model === 'claude-haiku-5.5'));
    const o = parseArgs(['run', '--base', other, '--seed', '20261201', '--reuse-drafts', base, '--executor-model', 'gpt-6-luna', ...common]);
    const again = fakes({ anthropicCosts: [] });
    const r = await run(o, again.deps);
    assert.equal(r.done, true);
    assert.deepEqual([again.calls.anthropic, again.calls.skillforge], [0, 0]);
    assert.deepEqual(again.calls.evalLive.map(x => x.arms.length), [2, 1, 1, 2, 1, 1]);
    assert.ok(again.calls.evalLive.every(x => x.model === 'gpt-6-luna'));
    assert.equal(r.spentUsd, Math.round(16 * 0.015 * 1e6) / 1e6); // executions only
    const s = summarize(load(other));
    assert.deepEqual([s.creators.ideal.correct, s.creators.skillforge.correct, s.creators.anthropic.correct], [4, 4, 4]);
    assert.ok(formatPlan(load(other).plan).includes('re-used'));
    // A re-used skill changed after it was frozen is refused before anything runs.
    const third = `${base}-third`, rec = JSON.parse(fs.readFileSync(path.join(base, 'drafts', 'league-table', 'skillforge-1', 'receipt.json'), 'utf8'));
    fs.appendFileSync(path.join(rec.frozen, 'SKILL.md'), 'edit\n');
    const later = fakes({ anthropicCosts: [] });
    await assert.rejects(run({ ...o, base: third }, later.deps), /custody/);
    assert.equal(later.calls.evalLive.length, 0);
    fs.rmSync(third, { recursive: true, force: true });
  } finally { for (const d of [idealRoot, other]) fs.rmSync(d, { recursive: true, force: true }); }
}));

test('a ceiling stop before an execution leaves that unit untouched, so the run resumes under a raised ceiling', async () => withBase(async base => {
  const args = max => parseArgs(['run', '--base', base, '--seed', '20261201', '--tasks', 'league-table', '--drafts', '1', '--repeats', '5', '--max-usd', max, '--authorize-ai-use']);
  const first = fakes({ anthropicCosts: [0.06] });
  const r = await run(args('0.31'), first.deps);
  assert.match(r.stopped, /spend ceiling/); assert.equal(first.calls.evalLive.length, 0);
  assert.equal(fs.existsSync(path.join(base, 'exec', 'league-table', 'skillforge-1', 'preview.json')), false);
  fs.renameSync(path.join(base, 'stop.json'), path.join(base, 'stop-reviewed-1.json'));
  const again = fakes({ anthropicCosts: [] });
  assert.equal((await run(args('1'), again.deps)).done, true);
  assert.equal(again.calls.evalLive.length, 2);
}));
test('--control-repeats runs a smaller control as paired then skill-only trials; --hold-back-usd skips new drafts, not executions', async () => withBase(async base => {
  const o = parseArgs(['run', '--base', base, '--seed', '20261201', '--tasks', 'league-table', '--drafts', '2', '--repeats', '2', '--control-repeats', '1',
    '--max-usd', '0.9', '--hold-back-usd', '0.5', '--authorize-ai-use']);
  const { calls, deps } = fakes({ anthropicCosts: [0.06, 0.06] });
  const r = await run(o, deps);
  assert.equal(r.done, true);
  assert.deepEqual([calls.anthropic, calls.skillforge], [1, 1]); // the second pair would eat the held-back execution money
  assert.deepEqual(calls.evalLive.map(x => x.arms.length), [2, 1, 1]); // control x1 with skill x1, then skill x1, then the other draft
  assert.equal(r.spentUsd, Math.round((0.06 + 0.045 + 5 * 0.015) * 1e6) / 1e6);
  const s = summarize(load(base));
  assert.deepEqual(s.control, { graded: 1, correct: 0, strictPass: 0 });
  assert.deepEqual([s.creators.skillforge.skipped, s.creators.anthropic.skipped, s.creators.anthropic.failures.length], [1, 1, 0]);
  const sf1 = s.tasks[0].rows.find(x => x.creator === 'skillforge' && x.draft === 1);
  assert.deepEqual(sf1.repeats.map(x => [x.repeat, x.correct]), [[1, true], [2, true]]);
  assert.ok(s.tasks[0].rows.find(x => x.creator === 'skillforge' && x.draft === 2).repeats.every(x => x.status === 'skipped'));
  assert.equal(load(base).plan.sessions.executions, 9);
  assert.ok(formatSummary(s).includes('skipped at the spend ceiling'));
}));
