// Requires the local-only operators; excluded from checkout test discovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { plan, report, offline } from './operator.mjs';
import { allocation, checkNativeTrial, collectClaude } from '../execute-study.mjs';
import { plan as v1Plan } from '../study.mjs';

const sha = v => createHash('sha256').update(v).digest('hex'), json = v => JSON.stringify(v, null, 2) + '\n';
const ids = ['signal-debounce', 'seat-rotation', 'folder-rollup'], here = path.dirname(fileURLToPath(import.meta.url));
const toy = { schema: 1, binding: 'BOUND', planDigest: sha('synthetic test'), rows: offline.schedule() };
toy.design = { copilotPreviews: offline.branches(toy.rows) };
const drafts = toy.rows.slice(0, 6).map(s => ({ slotId: s.slotId, status: 'frozen', candidateDigest: sha(s.slotId), elapsedMs: 1, cost: null }));
const envelope = rows => ({ schema: 1, planDigest: toy.planDigest, rows });

test('only the pinned unattributable stock trigger may skip its native grade and reach independent grading', () => {
  const reason = 'The runtime reported the skill as invoked but not who initiated it (no recognised trigger on the skill.invoked event), so this cannot be scored as an automatic activation.';
  const slot = toy.rows[6], name = slot.briefId, md = `candidate.snapshot/${name}/SKILL.md`, model = 'test-model';
  const c = { followup: true, model, fixtureTree: 'fixture', pins: { promptSha256: 'prompt' }, candidateDigest: 'tree', skillMdSha256: 'md', outputName: 'signals.json' };
  const entry = { name, path: md }, events = [{ type: 'assistant.usage', data: { model } },
    { type: 'skill.invoked', id: 'one', data: { name, path: '<benchmark>/' + md } }];
  const r = { sdkVersion: '1.0.34', runtimeVersion: '1.0.112', protocolVersion: 3, model, tokenUsage: { apiCalls: 1, models: [model] },
    promptSha256: 'prompt', fixtureSha256: 'fixture', isolation: { sourceFixtureUnchanged: true, snapshotUnchanged: true },
    skillName: name, skillSha256: 'tree', skillMdSha256: 'md', catalog: { ok: true, problems: [], expected: [entry], actual: [{ ...entry, enabled: true }] },
    surface: { ok: true, problems: [], tools: ['view', 'glob', 'grep', 'create', 'edit', 'skill'], mcpServers: [] },
    permissionsProfile: { policy: 'sandboxed-write', toolsProfile: 'read-write' }, toolCalls: { byTool: {} },
    mediation: { unmediated: { outside: 0, sessionFolder: 0 } }, activatedSkills: [{ ...entry, eventId: 'one', trigger: 'unknown', matchesExpected: true }],
    activationMode: 'auto', activation: { verdict: 'unknown', reason }, activationCrossCheck: { agrees: null }, status: 'completed', wallTimeMs: 1, errors: [],
    validForScoring: false, invalidReasons: [`activation could not be determined: ${reason}`] };
  const g = { kind: 'execution', graded: false, passed: null, passedCount: 0, totalCount: 1, assertions: [], skippedReason: r.invalidReasons[0] };
  assert.deepEqual(checkNativeTrial(c, slot, r, events, g), { status: 'completed', selection: 'unknown' });
  assert.throws(() => checkNativeTrial({ ...c, followup: false }, slot, r, events, g));
  for (const changes of [{ invalidReasons: [...r.invalidReasons, 'other'] }, { errors: [{ message: 'other' }] },
    { activation: { verdict: 'forced', reason } }, { surface: null }, { isolation: { sourceFixtureUnchanged: false } },
    { activationCrossCheck: { agrees: false } }]) assert.throws(() => checkNativeTrial(c, slot, { ...r, ...changes }, events, g));
  assert.throws(() => checkNativeTrial(c, slot, r, events, { ...g, skippedReason: 'other' }));
  assert.equal(checkNativeTrial(c, slot, { ...r, status: 'timed_out' }, events, g).status, 'timeout');
});

test('interrupted Claude collection keeps only attested positive selection, never an absence', async () => {
  const s = toy.rows.find(s => s.host === 'claude' && s.draftSlot), cmd = { commandDigest: sha('toy-command') };
  const c = { followup: true, slot: s, binding: { planDigest: toy.planDigest }, lockDigest: sha('locked'), drafts: envelope(drafts),
    model: 'toy-claude', pins: { promptSha256: sha('p'), fixtureSha256: sha('f') }, candidateDigest: sha(s.draftSlot) };
  const r = { started: true, status: 'timeout', cost: null, slotId: s.slotId, planDigest: toy.planDigest, amendmentSha256: toy.planDigest,
    elapsedMs: 12, observedModel: c.model, command: cmd, ...c.pins, candidateDigest: c.candidateDigest, preflightOK: true, selection: 'selected',
    cleanup: { processStarted: true, rootExitedCleanly: false, descendantsAbsent: true, privateStageRemoved: true } };
  const selected = async patch => (await collectClaude(c, { ...r, ...patch }, { command: cmd })).rows[0].selection;
  assert.equal(await selected({}), 'selected'); assert.equal(await selected({ status: 'infra-invalid', reason: 'session-error' }), 'selected');
  for (const patch of [{ selection: 'absent' }, { preflightOK: false }, { candidateDigest: sha('wrong') },
    { status: 'infra-invalid', reason: 'contamination' }]) assert.equal(await selected(patch), 'unknown');
});

test('a different study cannot be reported as this follow-up', () => { assert.throws(() => report(v1Plan())); });

test('all balanced original and fallback blocks use the actual repeat-one parity, with no second control', () => {
  const { rows, design } = toy;
  assert.equal(new Set(rows.map(s => s.slotId)).size, 42);
  assert.deepEqual(rows.slice(0, 6).map(s => s.briefId), ids.flatMap(id => [id, id]));
  for (const host of ['copilot', 'claude']) {
    const orders = design.copilotPreviews.map(({ caseId }) => rows.filter(s => s.host === host && s.caseId === caseId).map(s => s.offering));
    assert.equal(new Set(orders.map(a => a.join('/'))).size, 6);
  }
  for (const [i, p] of design.copilotPreviews.entries()) {
    assert.equal(rows.find(s => s.caseId === p.caseId).host, i % 2 ? 'claude' : 'copilot');
    for (const [branch, allowed] of [['both', ['skillforge', 'anthropic']], ['skillforgeOnly', ['skillforge']], ['anthropicOnly', ['anthropic']]]) {
      const live = rows.filter(s => s.caseId === p.caseId && s.host === 'copilot' && (allowed.includes(s.offering) || !s.draftSlot));
      assert.deepEqual(p[branch].flatMap(b => b.slotIds), live.map(s => s.slotId));
      const pair = p[branch].find(b => b.slotIds.length === 2);
      assert.equal(Number.parseInt(sha(`${pair.seed}\0${p.caseId}`).slice(0, 8), 16) % 2 === 0, !pair.slotIds[0].endsWith(':none'));
    }
    assert.deepEqual(p.neither, []);
  }
  const blocks = allocation(toy, drafts, {});
  assert.deepEqual(blocks.flatMap(b => b.slotIds), rows.slice(6).map(s => s.slotId));
  assert.equal(blocks.filter(b => b.slotIds.length === 2).length, 6);
});

test('report pairs eligible cases within host, weights briefs equally, keeps partial costs and missing grades unknown', () => {
  const lockDigest = report(toy, [envelope(drafts)]).lockDigest;
  const finals = toy.rows.slice(6).map(s => {
    const r = { slotId: s.slotId, lockDigest, candidateDigest: s.draftSlot ? sha(s.draftSlot) : null, elapsedMs: null, cost: null,
      delivered: null, correct: null, selection: null };
    if (s.host === 'claude') return { ...r, status: 'not-started', reason: 'host-unavailable' };
    r.elapsedMs = 1; r.cost = 0; r.selection = s.draftSlot ? 'unknown' : null;
    if (s.slotId === 'final:signal-debounce-b:copilot:skillforge') return { ...r, status: 'timeout', cost: null };
    return { ...r, status: 'graded', delivered: true, correct: s.offering === 'skillforge' ? s.briefId !== ids[2] :
      s.offering === 'anthropic' ? s.briefId !== ids[0] || s.caseId.endsWith('-b') : false };
  });
  const data = [...drafts, ...finals]; data[1] = { ...drafts[1], estimatedUsd: 0.02 };
  const r = report(toy, [envelope(data)]), x = r.validOnly.hosts.copilot.skillforgeMinusAnthropic;
  assert.deepEqual(x.briefs.map(b => b.observedGroups), [1, 2, 2]);
  assert.deepEqual(x.briefs.map(b => b.deltaPp), [100, 0, -100]);
  assert.deepEqual(x.acrossBriefs, { independentBriefs: 3, meanPp: 0, rangePp: [-100, 100], interval95Pp: [-100, 100] });
  assert.equal(r.validOnly.hosts.copilot.skillforgeMinusNone.acrossBriefs.meanPp, 200 / 3);
  assert.equal(r.validOnly.hosts.copilot.anthropicMinusNone.acrossBriefs.meanPp, 250 / 3);
  assert.equal(r.validOnly.nativeLiftDifference.acrossBriefs.meanPp, null);
  const scenario = r.startedMissingAsFail.hosts.copilot.skillforgeMinusAnthropic;
  assert.equal(scenario.briefs[0].imputedGroups, 1); assert.equal(scenario.briefs[0].deltaPp, 0);
  assert.equal(scenario.acrossBriefs.interval95Pp, null);
  assert.equal(r.spending.copilot.sumKnown, 0); assert.equal(r.spending.copilot.total, null);
  assert.equal(r.spending.claude.sumKnown, null); assert.equal(r.claudeApiEstimates.sumKnown, 0.02);
  assert.equal(r.slots.find(s => s.status === 'timeout').delivered, null);
  assert.throws(() => report(toy, [envelope(data), envelope([data[0]])]), /Duplicate/);
  assert.throws(() => report(toy, [envelope([{ ...drafts[0], estimatedUsd: 0 }])]), /estimate/);
});

// Virtual private FS and a process double at Node's import boundary. There is deliberately
// no injectable live transport/guard/fs in the operator. Nothing touches a real run or provider.
test('reopen the staged operator: exact native preview, exclusive claim, crash refusal and six-draft lock', async t => {
  const source = new URL('./operator.mjs?dry-test', import.meta.url).href, pub = s => path.join(here, s);
  const outer = path.dirname(path.resolve(here, '../../../..')), pack = path.join(outer, 'VIRTUAL-only-custody');
  const data = new Map(), dirs = new Set([pack]), exist = p => data.has(p) || dirs.has(p);
  const write = (p, b) => { assert.ok(!exist(p), 'exclusive write already claimed'); data.set(p, Buffer.from(b)); };
  const list = p => [...data.keys(), ...dirs].filter(f => f !== p && path.dirname(f) === p).map(f => path.basename(f));
  const listBriefs = ids.map((id, i) => ({ id, description: `Toy: write ${['signals', 'seats', 'folders'][i]}.json.` }));
  const grader = Buffer.from('synthetic checker source');
  const manifest = { version: 1, briefsSha256: sha(json(listBriefs)), graderSha256: sha(grader),
    cases: ids.flatMap(id => ['dev', 'a', 'b'].map(suffix => {
      const tag = `${id}-${suffix}`; return { id: tag, promptSha256: sha('p' + tag), fixtureSha256: sha('f' + tag), answerSha256: sha('a' + tag) };
    })) };
  for (const f of Object.keys(plan().inputs).filter(f => f !== 'commitmentDigest')) data.set(pub(f), Buffer.from('test source ' + f));
  data.set(pub('briefs.json'), Buffer.from(json(listBriefs))); data.set(pub('pack.mjs'), grader);
  for (const d of [here, pack]) write(path.join(d, 'commitment.json'), json(manifest));
  const commitmentDigest = sha(json(manifest)), canaries = { skillforge: { passed: true, evidenceSha256: sha('one') },
    anthropic: { passed: true, evidenceSha256: sha('two') } };
  const info = (p, b) => ({ path: p, bytes: Buffer.byteLength(b), sha256: sha(b) });
  let live = 0;
  const io = { local: p => p, disjoint: (a, b) => !a.startsWith(b) && !b.startsWith(a),
    privateRoot: d => assert.ok(dirs.has(d)), exists: exist, mkdir: p => { assert.ok(!exist(p)); dirs.add(p); },
    read: p => JSON.parse(io.bytes(p)), names: list, bytes: p => {
      if (p.endsWith('skillforge.ps1')) return Buffer.from('identical synthetic launcher');
      assert.ok(data.has(p), 'no private case or unintended source may be read'); return data.get(p);
    }, save: (p, v) => write(p, json(v)), put: write, stockPins: () => {},
    inventory: (d, ds = []) => {
      assert.ok(dirs.has(d));
      const rel = p => path.relative(d, p).split(path.sep).join('/');
      ds.push(...[...dirs].filter(p => p.startsWith(d + path.sep)).map(rel).sort());
      return [...data].filter(([p]) => p.startsWith(d + path.sep)).map(([p, b]) => info(rel(p), b)).sort((a, b) => a.path < b.path ? -1 : 1);
    }, copyListed: (src, dest, files) => files.forEach(f => write(path.join(dest, f.path), io.bytes(path.join(src, f.path)))),
    spawnSync: (_exe, a, options) => {
      assert.ok(options.cwd.startsWith(outer) && !options.cwd.startsWith(path.resolve(here, '../../../..')));
      assert.ok(a.includes('--no-interview')); assert.equal(a[a.indexOf('--max-repairs') + 1], '0');
      if (!a.includes('--dry-run')) {
        live++; assert.ok(exist(path.join(options.cwd, 'claim.json'))); throw Error('simulated crash');
      }
      const val = k => a[a.indexOf(k) + 1], skillDir = val('--out');
      return { status: 0, stdout: JSON.stringify({ schemaVersion: 1, command: 'create', dryRun: true, name: path.basename(skillDir),
        model: val('--model'), interview: false, maxRepairs: 0, maxSessions: 1, contextFiles: [], skillDir, record: val('--record'), sandboxRoot: val('--sandbox-root') }) };
    } };
  const mockClaude = o => {
    const model = 'claude-haiku-4-5-20251001', id = o.slotId.split(':')[1];
    const r = { ...Object.fromEntries(['slotId', 'planDigest', 'amendmentSha256', 'candidateDigest', 'fixtureSha256'].map(k => [k, o[k]])),
      promptSha256: sha(o.prompt), status: 'dry-run', started: false, cost: null, preflightOK: true, catalogOK: true, toolsOK: true, uncontaminated: true,
      command: { commandDigest: sha('synthetic native preview'), seconds: 300, model, restricted: true, permissionMode: 'dontAsk', localCommand: '/context',
        maxTurns: 8, maxUsd: .15, tools: ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Skill'] },
      cleanup: { processStarted: true, rootExitedCleanly: true, descendantsAbsent: true, privateStageRemoved: true } };
    if (o.dryRun) return r;
    const claim = io.read(path.join(path.dirname(o.workspace), 'claim.json'));
    assert.equal(claim.reserveUsd, .15); assert.equal(claim.planDigest, o.planDigest);
    if (id === ids[0]) {
      write(path.join(o.workspace, id, 'SKILL.md'), `---\nname: ${id}\ndescription: Classify synthetic values.\n---\nCount toy shapes.\n`);
      Object.assign(r, { started: true, status: 'completed', elapsedMs: 1, observedModel: model, estimatedUsd: .03,
        inventory: io.inventory(o.workspace), saveWarnings: [] });
    } else Object.assign(r, { started: true, status: 'infra-invalid', reason: 'session-error', elapsedMs: 1, estimatedUsd: .001 });
    io.save(path.join(o.recordDir, 'claude-result.json'), r); return r;
  };
  globalThis.__cc16OperatorTest = { ...io, mockClaude }; t.after(() => { delete globalThis.__cc16OperatorTest; });
  const shared = new URL('../execute-study.mjs', import.meta.url).href, mock = code => 'data:text/javascript,' + encodeURIComponent(code);
  const resolver = registerHooks({ resolve(s, context, next) {
    if (context.parentURL === source) {
      const code = s === '../execute-study.mjs' ? `export * from '${shared}'; export const { ${Object.keys(io).filter(k => k !== 'spawnSync').join(',')} } = globalThis.__cc16OperatorTest;` :
        s === 'node:child_process' ? 'export const {spawnSync} = globalThis.__cc16OperatorTest;' :
        s === '../claude-slot.mjs' ? `export {offline} from '${new URL('../claude-slot.mjs', import.meta.url).href}'; export const runFollowupClaudeSlot = globalThis.__cc16OperatorTest.mockClaude;` : null;
      if (code) return { url: mock(code), shortCircuit: true };
    }
    return next(s, context);
  } });
  t.after(() => resolver.deregister());
  const api = await import(source); api.prepare(commitmentDigest);
  function run(n) {
    const runRoot = path.join(outer, 'VIRTUAL-only-run-' + n); dirs.add(runRoot);
    const o = { runRoot, pack, commitmentDigest, canaries };
    assert.throws(() => api.stage({ ...o, canaries: { ...canaries, anthropic: { ...canaries.anthropic, passed: false } } }), /both creator/);
    api.stage(o); return () => api.openStudy({ runRoot });
  }
  const reopen = run(1), op = reopen();
  assert.throws(() => op.lockDrafts(), /all six/);
  const a = await op.previewNext();
  assert.deepEqual(await reopen().previewNext(), a);
  await assert.rejects(op.executeNext(sha('wrong'), { isolated: true, doctorOK: true }), /exact preview/);
  await assert.rejects(op.executeNext(a.previewDigest, { isolated: true, doctorOK: true }), /simulated crash/);
  assert.equal(reopen().status().disposition, 'CLAIMED; COLLECT ONLY');
  await assert.rejects(reopen().executeNext(a.previewDigest, { isolated: true, doctorOK: true }), /already claimed/);
  assert.throws(() => reopen().skipNext(), /already claimed/); assert.equal(live, 1);
  const dark = run(2)();
  for (let i = 0; i < 6; i++) await dark.skipNext('stopped');
  assert.equal(dark.status().disposition, 'AWAITING DRAFT LOCK'); dark.lockDrafts();
  assert.equal(dark.planned().flatMap(b => b.slotIds).length, 36);
  for (let i = 0; i < 36; i++) await dark.skipNext('stopped');
  assert.equal(dark.status().disposition, 'COMPLETE'); assert.equal(dark.report().outcome, 'NO RESULT');
  assert.equal(dark.report().spending.copilot.total, null); assert.equal(dark.receipts().rows.length, 42);
  const priced = run(3)(); await priced.skipNext('stopped');
  const first = await priced.previewNext();
  await assert.rejects(priced.executeNext(first.previewDigest, { isolated: true, claudeRemainingUsd: .1 }), /reserve/);
  const guard = { isolated: true, claudeRemainingUsd: 12 };
  const author = (await priced.executeNext(first.previewDigest, guard)).rows[0];
  assert.equal(author.status, 'frozen'); assert.equal(author.estimatedUsd, .03); assert.equal(author.cost, null);
  assert.equal(priced.status().claudeRemainingUsd, 11.97);
  const second = await priced.previewNext();
  const failed = (await priced.executeNext(second.previewDigest, guard)).rows[0];
  assert.equal(failed.status, 'infra-invalid'); assert.equal(failed.estimatedUsd, undefined); assert.equal(failed.cost, null);
  assert.equal(priced.status().claudeHeldUsd, .15); assert.ok(Math.abs(priced.status().claudeRemainingUsd - 11.82) < 1e-10);
});
