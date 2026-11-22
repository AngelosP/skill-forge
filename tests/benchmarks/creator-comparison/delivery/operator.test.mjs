import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { TASKS, makeCase } from './tasks.mjs';
import { plan, formatPlan, parseArgs, run, liveGate, ceilingAllows, spent, summarize, evalArgs, createArgs, offline, DESIGN, sourcePins, sharedFingerprint, SHARED_USED, declaration, checkCreatePreview, authorPrompt } from './operator.mjs';
import { sessionDisposition, studyStop, unknownSessionLimit } from './stop-rules.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');

test('plan: full study is 12 authoring + 48 executions on Copilot only, with the agreed cost estimate', () => {
  const p = plan();
  assert.equal(p.tasks.length, 12);
  assert.deepEqual(p.sessions, { authoring: 12, withSkill: 24, control: 24, execution: 48, total: 60 });
  assert.deepEqual(p.sessionsByHost, { copilot: 60, claudeCode: 0 });
  assert.equal(p.blocks.length, 24);
  assert.ok(p.blocks.slice(0, 12).every(b => b.phase === 'author') && p.blocks.slice(12).every(b => b.phase === 'execute'));
  assert.deepEqual(p.cost.total, { meanUsd: 0.864, maxUsd: 2.832 });
  assert.deepEqual(p.success, { threshold: 22, of: 24 });
  assert.equal(p.unknownSessionLimit, 6);
  assert.deepEqual(plan(), p);
  const text = formatPlan(p);
  for (const s of ['DRY RUN', 'Copilot     60', 'Claude Code 0', '$0.86 (max $2.83)', 'measured: one-task live prototype', 'one block can still overrun', 'cost unknown', '22/24', 'execute:contact-merge', 'af219bb'])
    assert.ok(text.includes(s), s);
});

test('plan --tasks 1 is a one-task prototype on both arms', () => {
  const p = plan(1);
  assert.deepEqual(p.sessions, { authoring: 1, withSkill: 2, control: 2, execution: 4, total: 5 });
  assert.deepEqual(p.cost.total, { meanUsd: 0.072, maxUsd: 0.236 });
  assert.ok(formatPlan(p).includes('PROTOTYPE'));
  assert.throws(() => plan(0)); assert.throws(() => plan(13)); assert.throws(() => plan(NaN));
});

test('native commands mirror the pilot models and the planned shape', () => {
  const c = { prompt: 'p', authored: 'C:\\r\\w\\t', recordDir: 'C:\\r\\rec', sandbox: 'C:\\r\\sb', frozen: 'C:\\r\\f\\t', suiteFile: 'C:\\r\\s.json',
    task: 't', out: 'C:\\r\\o', seed: 3 };
  const a = createArgs(c, false), e = evalArgs(c, true);
  assert.equal(a[a.indexOf('--model') + 1], 'claude-sonnet-5.5');
  assert.ok(a.includes('--no-interview') && a[a.indexOf('--max-repairs') + 1] === '0' && !a.includes('--dry-run'));
  assert.equal(e[e.indexOf('--model') + 1], 'claude-haiku-5.5');
  assert.equal(e[e.indexOf('--repeats') + 1], '2'); assert.equal(e[e.indexOf('--max-runs') + 1], '4');
  assert.equal(e[e.indexOf('--baseline') + 1], 'none'); assert.ok(e.includes('--dry-run'));
});

test('run refuses before any git, pack or launcher call without authorization, a ceiling, or enough ceiling', async () => {
  let calls = 0;
  const deps = { launch: () => { calls++; throw new Error('spawned'); }, git: () => { calls++; throw new Error('git'); }, log: () => {} };
  const base = { cmd: 'run', tasks: 1, json: false, runRoot: 'C:\\nowhere\\run', pack: 'C:\\nowhere\\pack', commitment: 'a'.repeat(64) };
  await assert.rejects(run({ ...base, authorizeAiUse: false, maxUsd: 100 }, deps), /--authorize-ai-use/);
  await assert.rejects(run({ ...base, authorizeAiUse: true, maxUsd: null }, deps), /--max-usd/);
  await assert.rejects(run({ ...base, authorizeAiUse: true, maxUsd: NaN }, deps), /--max-usd/);
  await assert.rejects(run({ ...base, authorizeAiUse: true, maxUsd: 0.1 }, deps), /cannot cover/);
  await assert.rejects(run({ ...base, authorizeAiUse: true, maxUsd: 5, commitment: 'nope' }, deps), /--commitment/);
  assert.equal(calls, 0);
  assert.deepEqual(parseArgs(['run', '--tasks', '1']).authorizeAiUse, false);
  assert.equal(parseArgs(['run', '--authorize-ai-use', '--max-usd', '1.5']).maxUsd, 1.5);
  assert.throws(() => parseArgs(['run', '--yes']), /unknown option/);
  assert.equal(liveGate({ ...base, authorizeAiUse: true, maxUsd: 1 }).sessions.total, 5);
});

test('spend ceiling: a block runs only if its worst case still fits; unknown-cost sessions count at their maximum', () => {
  assert.ok(ceilingAllows({ spentUsd: 0, blockMaxUsd: 0.2, maxUsd: 0.2 }));
  assert.ok(!ceilingAllows({ spentUsd: 0.9, blockMaxUsd: 0.2, maxUsd: 1 }));
  const rows = [{ phase: 'author', costCredits: 40, dispatched: true }, { phase: 'author', costCredits: null, dispatched: true },
    { phase: 'execute', costCredits: null, dispatched: true }, { phase: 'execute', costCredits: null, dispatched: false }];
  assert.ok(Math.abs(spent(rows) - (0.40 + 0.20 + 0.009)) < 1e-9);
});

const exec = (block, arm, trial, status, extra = {}) => ({ block, phase: 'execute', arm, trial, status, ...extra });
/** A complete ledger for the full plan; with-skill slot i (0..23) belongs to task floor(i / 2). */
function rowsFor(delivered, { authorFailedTasks = 0, unknown = 0 } = {}) {
  const rows = [], ids = plan().tasks;
  ids.forEach((id, t) => rows.push({ block: `author:${id}`, phase: 'author', task: id, status: t < authorFailedTasks ? 'author-failed' : 'frozen' }));
  for (let i = 0; i < 24; i++) {
    const block = `execute:${ids[Math.floor(i / 2)]}`, trial = i % 2 + 1;
    if (i < authorFailedTasks * 2) rows.push(exec(block, 'with_skill', trial, 'author-failed'));
    else if (i < authorFailedTasks * 2 + unknown) rows.push(exec(block, 'with_skill', trial, 'unknown'));
    else rows.push(exec(block, 'with_skill', trial, 'graded', { delivered: i < delivered + authorFailedTasks * 2 + unknown, correct: false, strictPass: false }));
    rows.push(exec(block, 'without_skill', trial, 'graded', { delivered: i % 2 === 0, correct: false, strictPass: false }));
  }
  return rows;
}

test('verdict follows the fixed rule: at least 90% of with-skill trials deliver every required file', () => {
  const p = plan();
  assert.equal(summarize(p, rowsFor(22)).verdict, 'GAP CLOSED');
  assert.equal(summarize(p, rowsFor(22)).skillforge.threshold, 22);
  assert.equal(summarize(p, rowsFor(21)).verdict, 'GAP NOT CLOSED');
  assert.equal(summarize(p, rowsFor(24)).control.deliveryRate, 0.5);
  // An author failure is a Skillforge non-delivery, not an unknown.
  const failed = summarize(p, rowsFor(20, { authorFailedTasks: 1 }));
  assert.equal(failed.skillforge.authorFailed, 2); assert.equal(failed.skillforge.delivered, 20); assert.equal(failed.verdict, 'GAP NOT CLOSED');
  const few = summarize(p, rowsFor(15, { unknown: 6 }));
  assert.equal(few.verdict, 'INCONCLUSIVE (too few valid trials)');
  // Any stop, or any scheduled block left unrun, gives no gap verdict either way.
  assert.equal(summarize(p, rowsFor(24), 'outside-write').verdict, 'INCONCLUSIVE (stopped: outside-write)');
  const partial = rowsFor(24).filter(r => r.block !== 'execute:contact-merge');
  const halted = summarize(p, partial, 'spend-ceiling');
  assert.equal(halted.verdict, 'INCONCLUSIVE (stopped: spend-ceiling; 1 blocks unrun)');
  assert.deepEqual(halted.unrunBlocks, ['execute:contact-merge']);
  // 22/22 known trials would pass the 90% and 80% rules, yet the sample is incomplete.
  assert.equal(summarize(p, partial).verdict, 'INCONCLUSIVE (1 blocks unrun)');
});

test('stop rules: per-session problems are unknown; integrity breaches or too many unknowns stop the study', () => {
  assert.deepEqual(sessionDisposition({ status: 'unknown' }), { session: 'unknown', studyStop: null });
  assert.deepEqual(sessionDisposition({ status: 'graded' }), { session: 'known', studyStop: null });
  assert.equal(sessionDisposition({ status: 'unknown', breach: 'outside-write' }).studyStop, 'outside-write');
  assert.throws(() => sessionDisposition({ status: 'unknown', breach: 'made-up' }));
  assert.equal(unknownSessionLimit(60), 6); assert.equal(unknownSessionLimit(5), 2);
  assert.equal(studyStop({ breaches: [], unknownSessions: 6, plannedSessions: 60 }), null);
  assert.equal(studyStop({ breaches: [], unknownSessions: 7, plannedSessions: 60 }), 'too-many-unknowns');
  assert.equal(studyStop({ breaches: ['source-pin-change'], unknownSessions: 0, plannedSessions: 60 }), 'source-pin-change');
});

// ------------------------------------------------------------- synthetic Copilot trial collection
function fakeExecution(t, mutate = {}) {
  const k = makeCase(t, 'collect'), root = 'C:\\fake\\block', out = path.join(root, 'runs'), id = '20270101-000000-eval-x-abcd';
  const fs = new Map(), dirs = new Map();
  const add = (f, b) => { fs.set(f, Buffer.isBuffer(b) ? b : Buffer.from(b)); for (let d = path.dirname(f), n = path.basename(f); d !== path.dirname(d); n = path.basename(d), d = path.dirname(d)) { if (!dirs.has(d)) dirs.set(d, new Set()); dirs.get(d).add(n); } };
  const suite = Buffer.from('{"suite":1}\n'), fixture = Buffer.from(k.fixture);
  const c = { block: `execute:${t.id}`, task: t.id, seed: 1, out, sandbox: path.join(root, 'sandbox'), suiteFile: path.join(root, 'suite.json'),
    candidateDigest: 'c'.repeat(64), fixture, outputs: k.outputs, pins: { promptSha256: sha(k.prompt), fixtureSha256: sha(fixture) } };
  add(c.suiteFile, suite);
  const bench = path.join(out, id);
  add(path.join(bench, 'manifest.json'), JSON.stringify({ model: DESIGN.models.executor, repeats: 2, seed: 1, skill: { name: t.id, snapshotSha256: c.candidateDigest },
    runtime: { sdkVersion: '1.0.34' }, suite: { sha256: sha(suite) } }));
  for (const arm of ['with_skill', 'without_skill']) for (const trial of [1, 2]) {
    const rel = `${t.id}/${arm}/trial-00${trial}`, dir = path.join(bench, 'cases', ...rel.split('/'));
    const m = mutate[`${arm}:${trial}`] ?? {}, written = k.outputs.filter(o => !(m.omit ?? []).includes(o.name));
    for (const o of written) add(path.join(dir, 'outputs', o.name), o.text);
    const r = { runId: `${id}/${rel}`, arm, trial, evalId: t.id, status: 'completed', model: DESIGN.models.executor, sdkVersion: '1.0.34',
      tokenUsage: { models: [DESIGN.models.executor] }, promptSha256: sha(k.prompt), skillSha256: arm === 'with_skill' ? c.candidateDigest : null,
      isolation: { snapshotUnchanged: arm === 'with_skill' ? true : null, sourceFixtureUnchanged: true }, wallTimeMs: 1000,
      activation: { verdict: arm === 'with_skill' ? 'invoked' : 'not_invoked' },
      cleanup: { stopped: true, disconnected: true, sessionDeleted: true, sandboxRemoved: true, forced: false, errors: [] },
      mediation: { fileCalls: 3, mediated: 3, unmediated: { sessionFolder: 0, inScope: 0, outside: 0 }, sessionFolderWrites: 0, calls: [] },
      outputs: [{ path: 'input.json', sha256: sha(fixture), bytes: fixture.length, status: 'unchanged', saved: false },
        ...written.map(o => ({ path: o.name, sha256: sha(o.text), bytes: Buffer.byteLength(o.text), status: 'created', saved: true }))],
      ...m.record };
    if (m.record?.mediation === undefined && m.sessionFolderWrites) r.mediation = { ...r.mediation, sessionFolderWrites: m.sessionFolderWrites };
    add(path.join(dir, 'run.json'), JSON.stringify(r));
    add(path.join(dir, 'events.jsonl'), JSON.stringify({ type: 'user.message', data: { content: k.prompt } }) + '\n');
  }
  const io = { exists: f => fs.has(f) || dirs.has(f), names: d => [...(dirs.get(d) ?? [])], bytes: f => fs.get(f), read: f => JSON.parse(fs.get(f).toString()),
    accounting: () => ({ cost: 0.4 }), schemas: { manifestSchema: { parse: x => x }, runRecordSchema: { parse: x => x } } };
  const result = { code: 0, data: { command: 'eval run', benchmarkId: id, planned: 4, recorded: 4, aborted: false, leftovers: [], ...mutate.data } };
  return { io, c, result };
}

test('collection grades each attested trial with the independent checker', async () => {
  const t = TASKS.find(x => x.id === 'loan-schedules');
  const { io, c, result } = fakeExecution(t, {
    'with_skill:2': { omit: ['loans-summary.json'] },
    'without_skill:1': { omit: ['loans-summary.json'], sessionFolderWrites: 1 },
    'without_skill:2': { record: { status: 'timed_out' } },
  });
  const rows = await offline.collectExecution(io, c, result);
  const by = k => rows.find(r => `${r.arm}:${r.trial}` === k);
  assert.equal(by('with_skill:1').status, 'graded'); assert.equal(by('with_skill:1').strictPass, true); assert.equal(by('with_skill:1').activation, 'invoked');
  assert.equal(by('with_skill:2').delivered, false); assert.deepEqual(by('with_skill:2').missing, ['loans-summary.json']);
  assert.equal(by('without_skill:1').delivered, false); assert.equal(by('without_skill:1').noOutsideWrites, false); assert.equal(by('without_skill:1').breach, undefined);
  assert.equal(by('without_skill:2').status, 'unknown'); assert.equal(by('without_skill:2').reason, 'timeout');
  assert.ok(rows.every(r => r.costCredits === 0.4 || r.status === 'unknown'));
});

test('collection turns unproved cleanup or an outside escape into a study-stopping breach', async () => {
  const t = TASKS[0];
  let f = fakeExecution(t, { 'with_skill:1': { record: { cleanup: { stopped: true, disconnected: true, sessionDeleted: true, sandboxRemoved: false, forced: false, errors: [] } } },
    'without_skill:1': { record: { mediation: { fileCalls: 1, mediated: 0, unmediated: { sessionFolder: 0, inScope: 0, outside: 1 }, sessionFolderWrites: 0, calls: [] } } } });
  let rows = await offline.collectExecution(f.io, f.c, f.result);
  assert.equal(rows.find(r => r.arm === 'with_skill' && r.trial === 1).breach, 'unproved-cleanup');
  assert.equal(rows.find(r => r.arm === 'without_skill' && r.trial === 1).breach, 'outside-write');
  f = fakeExecution(t, { data: { leftovers: ['C:\\x'] } });
  rows = await offline.collectExecution(f.io, f.c, f.result);
  assert.ok(rows.every(r => r.status === 'unknown' && r.breach === 'unproved-cleanup'));
  f = fakeExecution(t, { 'with_skill:1': { record: { promptSha256: 'f'.repeat(64) } } });
  rows = await offline.collectExecution(f.io, f.c, f.result);
  assert.equal(rows[0].status, 'unknown'); assert.equal(rows[0].reason, 'harness'); assert.equal(rows[0].breach, undefined);
});

// ------------------------------------------------------------------ synthetic first-draft collection
function fakeDraft(mutate = {}) {
  const root = 'C:\\fake\\author', task = 'shift-payroll', record = path.join(root, 'record'), rec = '20270101-000000-create-shift-payroll-abcd';
  const c = { block: `author:${task}`, task, prompt: 'brief', recordDir: record, sandbox: path.join(root, 'sandbox'), authored: path.join(root, 'workspace', task),
    frozenParent: path.join(root, 'frozen'), frozen: path.join(root, 'frozen', task) };
  const template = readFileSync(new URL('../../../../tools/copilot-skill-creator/prompts/author.md', import.meta.url));
  const prompt = template.toString().replace(/\{\{(name|request|context)\}\}/g, (_, k) => ({ name: task, request: c.prompt, context: 'none' })[k]);
  const session = { status: 'completed', usable: true, wallTimeMs: 1000, model: DESIGN.models.author, promptSha256: sha(prompt),
    tool: { version: '0.2.0', sdkVersion: '1.0.34' }, runtime: { sdkVersion: '1.0.34' }, writtenElsewhere: [],
    cleanup: { stopped: true, disconnected: true, sessionDeleted: true, forced: false, errors: [] },
    mediation: { unmediated: { sessionFolder: 0, inScope: 0, outside: 0 }, sessionFolderWrites: 0 }, ...mutate.session };
  const events = [{ type: 'user.message', data: { content: prompt } }, { type: 'assistant.usage', data: { model: DESIGN.models.author } }];
  const files = mutate.files ?? [{ path: 'SKILL.md', sha256: 'a'.repeat(64), bytes: 10 }], copies = [];
  const tree = f => sha(f.map(x => `${x.path}\0${x.sha256}\n`).join(''));
  const store = new Map([[path.join(record, rec, 'sessions', '01-draft', 'session.json'), Buffer.from(JSON.stringify(session))],
    [path.join(record, rec, 'sessions', '01-draft', 'events.jsonl'), Buffer.from(events.map(e => JSON.stringify(e)).join('\n'))],
    [path.join(record, rec, 'sessions', '01-draft', 'prompt.md'), Buffer.from(mutate.promptMd ?? prompt)]]);
  const io = { exists: f => f === record || f === c.authored || copies.includes(f), names: d => d === record ? [rec] : [],
    bytes: f => store.get(f) ?? readFileSync(f), accounting: () => ({ cost: 55 }), treeDigest: tree,
    inventory: (d, dirs = []) => (d === c.authored || copies.includes(d)) ? files.map(x => ({ ...x })) : [],
    mkdir: d => copies.push(d), copyListed: () => {} };
  const result = { code: 0, data: { command: 'create', exitCode: 0, name: task, chosenAttempt: 1, attempts: [{ n: 1 }], skillDir: c.authored,
    treeSha256: tree(files), validation: { ok: true }, ...mutate.data } };
  return { io, c, result };
}

test('first-draft collection freezes the draft as produced, or records an author failure', () => {
  let f = fakeDraft();
  let row = offline.collectDraft(f.io, f.c, f.result);
  assert.equal(row.status, 'frozen'); assert.equal(row.costCredits, 55); assert.equal(row.candidateDigest, f.result.data.treeSha256);
  f = fakeDraft({ data: { validation: { ok: false }, exitCode: 3 } });
  f.result.code = 3;
  assert.equal(offline.collectDraft(f.io, f.c, f.result).status, 'author-failed');
  // A session that ended in an SDK error or was cancelled is unknown, not a Skillforge author failure.
  for (const status of ['failed', 'cancelled']) {
    f = fakeDraft({ session: { status, usable: false }, data: { exitCode: 1 } }); f.result.code = 1;
    assert.deepEqual([offline.collectDraft(f.io, f.c, f.result).status, offline.collectDraft(f.io, f.c, f.result).reason], ['unknown', 'session-error']);
  }
  // Completed session but Skillforge marked it unusable: author failure.
  f = fakeDraft({ session: { usable: false } });
  assert.equal(offline.collectDraft(f.io, f.c, f.result).status, 'author-failed');
  // Completed and not rejected, but no authored folder (a non-validation crash): unknown.
  f = fakeDraft({ data: { exitCode: 1 } }); f.result.code = 1; f.io.exists = p => p === f.c.recordDir;
  assert.deepEqual([offline.collectDraft(f.io, f.c, f.result).status, offline.collectDraft(f.io, f.c, f.result).reason], ['unknown', 'session-error']);
  f = fakeDraft({ session: { status: 'timed_out' } });
  assert.deepEqual([offline.collectDraft(f.io, f.c, f.result).status, offline.collectDraft(f.io, f.c, f.result).reason], ['unknown', 'timeout']);
  f = fakeDraft({ session: { cleanup: { stopped: false, disconnected: true, sessionDeleted: true, forced: true, errors: [] } } });
  assert.equal(offline.collectDraft(f.io, f.c, f.result).breach, 'unproved-cleanup');
  f = fakeDraft({ files: [{ path: 'README.md', sha256: 'b'.repeat(64), bytes: 3 }] });
  assert.equal(offline.collectDraft(f.io, f.c, f.result).reason, 'no-skill-md');
});

test('authoring is unknown, never frozen, when Skillforge received a different description than planned', () => {
  const template = readFileSync(new URL('../../../../tools/copilot-skill-creator/prompts/author.md', import.meta.url), 'utf8');
  const render = request => template.replace(/\{\{(name|request|context)\}\}/g, (_, k) => ({ name: 'shift-payroll', request, context: 'none' })[k]);
  // A quote-mangled description (the Windows PowerShell 5.1 native-argument bug), a truncated one, and a missing record.
  for (const promptMd of [render('Writes "payroll.csv"').replace('"payroll.csv"', 'payroll.csv'), render('bri'), '']) {
    const f = fakeDraft({ promptMd }); f.c.prompt = 'Writes "payroll.csv"';
    const row = offline.collectDraft(f.io, f.c, f.result);
    assert.deepEqual([row.status, row.reason, row.candidateDigest], ['unknown', 'description-mangled', null]);
  }
  // Every real description, including the five containing double quotes, round-trips through the check.
  for (const id of plan().tasks) {
    const f = fakeDraft({ promptMd: render(authorPrompt(id)).replaceAll('shift-payroll', id) });
    Object.assign(f.c, { task: id, prompt: authorPrompt(id) });
    assert.notEqual(offline.collectDraft(f.io, f.c, f.result).reason, 'description-mangled', id);
  }
  assert.deepEqual(plan().tasks.filter(id => authorPrompt(id).includes('"')), ['reorder-plan', 'course-grades', 'config-drift', 'action-items', 'contact-merge']);
});

test('create preview mismatch names the differing fields, not their values', () => {
  const c = { task: 'reorder-plan', authored: 'C:\\r\\w\\reorder-plan', sandbox: 'C:\\r\\sb', recordDir: 'C:\\r\\rec' };
  const data = { schemaVersion: 1, command: 'create', dryRun: true, maxSessions: 1, interview: false, maxRepairs: 0, model: DESIGN.models.author,
    name: c.task, contextFiles: [], skillDir: c.authored, sandboxRoot: c.sandbox, record: c.recordDir };
  checkCreatePreview(c, { code: 0, data });
  assert.throws(() => checkCreatePreview(c, { code: 0, data: { ...data, name: 'mangled "quote" name', maxRepairs: 1 } }),
    e => e.message === 'create preview differs from the plan (maxRepairs, name)');
  assert.throws(() => checkCreatePreview(c, { code: 2, data: null }), /\(exitCode, schemaVersion, command,/);
});

test('source pins are content pins: uncommitted tool and launcher edits can run, any change between blocks is a pin change, HEAD is ignored', () => {
  const launcherPath = path.join('skills', 'copilot-skill-creator', 'scripts', 'skillforge.ps1');
  // A fake working tree: git lists tool files (tracked or new, not ignored); readFile returns their current bytes.
  const fake = (files, launcher = 'fixed launcher') => {
    const asked = [];
    const git = (...a) => { asked.push(a); return a[0] === 'ls-files' ? Object.keys(files).join('\0') + '\0' : 'f'.repeat(40); };
    const readFile = p => {
      if (p.endsWith(launcherPath)) return Buffer.from(launcher);
      const rel = path.relative(fileURLToPath(new URL('../../../..', import.meta.url)), p).split(path.sep).join('/');
      if (files[rel] === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      return Buffer.from(files[rel]);
    };
    return { git, readFile, asked };
  };
  const tree = { 'tools/copilot-skill-creator/src/cli/index.ts': 'cli', 'tools/copilot-skill-creator/docs/windows.md': 'uncommitted docs edit' };
  const f = fake(tree), before = sourcePins(f.git, f.readFile);
  // HEAD is never consulted, and git lists every non-ignored file under the tool folder, new ones included.
  assert.ok(f.asked.every(a => a[0] === 'ls-files'));
  assert.deepEqual(f.asked[0], ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'tools/copilot-skill-creator']);
  assert.ok(!('head' in before) && !('tree' in before) && !('dirty' in before));
  assert.equal(before.toolContent.files, 2); assert.equal(before.launcherSha256, sha('fixed launcher'));
  assert.deepEqual(sourcePins(fake({ ...tree }).git, fake({ ...tree }).readFile), before);
  // Any content change between blocks (edit, new file, deleted file, launcher) changes the pins, which halts the run.
  for (const changed of [fake({ ...tree, 'tools/copilot-skill-creator/docs/windows.md': 'edited again' }),
    fake({ ...tree, 'tools/copilot-skill-creator/src/new.ts': 'x' }),
    (() => { const g = fake(tree); return { git: g.git, readFile: p => p.endsWith('windows.md') ? (() => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); })() : g.readFile(p) }; })(),
    fake(tree, 'launcher edited')])
    assert.notDeepEqual(sourcePins(changed.git, changed.readFile), before);
  assert.throws(() => sourcePins(fake({}).git, fake({}).readFile), /source pin/);
});
test('shared code is bound by the declarations used, so unrelated edits to those files do not block a resume', async () => {
  const here = new URL('./operator.mjs', import.meta.url);
  const sources = Object.fromEntries(Object.keys(SHARED_USED).map(f => [f, readFileSync(new URL(f, here), 'utf8')]));
  const stops = await import(new URL('../study-stops.mjs', here).href);
  const base = sharedFingerprint(sources, stops, 60);
  // Stable, and every listed function, helper and constant exists in the real files.
  assert.deepEqual(sharedFingerprint(sources, stops, 60), base);
  assert.deepEqual(Object.entries(base.functions).filter(([, v]) => !v).map(([k]) => k), []);
  assert.equal(Object.keys(base.functions).length, Object.values(SHARED_USED).flat().length);
  assert.equal(base.unknownLimit, 6); assert.deepEqual(base.capAtLimit, [false, true]);
  assert.match(declaration(sources['../execute-study.mjs'], 'directory'), /^const \{ directory \} = nativeGuards;$/);
  assert.match(declaration(sources['../claude-native.mjs'], 'ACL'), /\} catch \{ exit 1 \}`;$/);
  const edit = (file, from, to) => ({ ...sources, [file]: sources[file].replace(from, to) });
  // An unrelated declaration changing (or appearing) leaves the fingerprint alone.
  assert.deepEqual(sharedFingerprint(edit('../execute-study.mjs', 'export function openStudy(', 'const extra = 1;\nexport function openStudy('), stops, 60), base);
  // A used function, or a helper one of them calls, changing does not.
  assert.notDeepEqual(sharedFingerprint(edit('../execute-study.mjs', "flag: 'wx'", "flag: 'w'"), stops, 60), base);
  assert.notDeepEqual(sharedFingerprint(edit('../execute-study.mjs', 'const json = v => JSON.stringify(v, null, 2)', 'const json = v => JSON.stringify(v)'), stops, 60), base);
  assert.notDeepEqual(sharedFingerprint(edit('../claude-native.mjs', 'const sameID = (a, b) =>', 'const sameID = (b, a) =>'), stops, 60), base);
  assert.notDeepEqual(sharedFingerprint(sources, { unknownSessionLimit: () => 9, unknownCapExceeded: n => n > 9 }, 60), base);
  // The plan digest no longer depends on the shared files.
  assert.deepEqual(Object.keys(plan().inputs).filter(f => f.startsWith('..')), []);
});
