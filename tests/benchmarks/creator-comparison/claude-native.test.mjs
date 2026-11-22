import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';
import { runClaude, offline } from './claude-native.mjs';

const model = 'claude-haiku-4-5-20251001', name = 'cup-filing', qualified = `cc16-catalog:${name}`;
const tools = ['Read', 'Glob', 'Grep', 'Write', 'Edit'], make = p => fs.mkdirSync(p, { mode: 0o700 });
const text = `---\r\nname: ${name}\r\ndescription: File synthetic cups.\r\n---\r\nGroup cups by size.\r\n`;
const controls = ['initialize', 'get_context_usage', 'mcp_status', 'get_settings', 'list_permission_rules', 'get_hooks_listing'];
const sentinel = 'SYNTHETIC-PRIVATE-DO-NOT-RECORD';

// Only local-command envelopes, no simulated successful study turn or host executable.
async function exchange(offered, mutate = () => {}) {
  const w = path.resolve('synthetic-work'), r = path.resolve('synthetic-record'), sid = randomUUID();
  const plugin = path.join(r, 'cc16-catalog'), entry = path.join(plugin, 'skills', name, 'SKILL.md');
  const o = { w, r, name: offered ? name : null, sid, plugin, entry, tools: [...tools, ...(offered ? ['Skill'] : [])] };
  o.settings = offline.settingsFor(o);
  const grants = o.settings.permissions;
  const responses = {
    initialize: { pid: 19, claude_code_version: '2.1.326', current_permission_mode: 'dontAsk', session_state: 'idle', account: { synthetic: sentinel } },
    get_context_usage: { model, memoryFiles: [], agents: [], mcpTools: [], isAutoCompactEnabled: false,
      ...(offered ? { skills: { totalSkills: 1, includedSkills: 1, skillFrontmatter: [{ name: qualified, source: 'plugin', path: entry }] } } : {}) },
    mcp_status: { mcpServers: [] },
    get_settings: { effective: structuredClone(o.settings), sources: [{ source: 'flagSettings', settings: o.settings }],
      ignored: sentinel, applied: { model, outsideFileToolReadsBlocked: true, outsideFileToolWritesBlocked: true, outsideBlocksCountLaunchFoldersOnly: true } },
    list_permission_rules: { state: { originalCwd: w, workspaceDirectories: [], managedOnly: false, rules: [
      ...['allow', 'deny'].flatMap(behavior => grants[behavior].map(rule => ({ behavior, rule, source: 'flagSettings' }))),
      ...['Agent', 'Bash', 'WebFetch', 'WebSearch', 'NotebookEdit', ...(!offered ? ['Skill'] : [])].map(rule => ({ behavior: 'deny', rule, source: 'toolsNarrowing' }))] } },
    get_hooks_listing: { hooks: [], events: [], policy: { allDisabled: true, policyHookCount: 0 } },
  };
  const init = { type: 'system', subtype: 'init', session_id: sid, cwd: w, model, tools: [...o.tools, 'EndConversation'],
    mcp_servers: [], permissionMode: 'dontAsk', claude_code_version: '2.1.326', skills: offered ? [qualified] : [],
    plugins: offered ? [{ name: 'cc16-catalog', path: plugin, source: 'cc16-catalog@inline' }] : [], sensitive: sentinel };
  const output = { type: 'assistant', session_id: sid, parent_tool_use_id: null, local_command_source: sentinel,
    local_command_run: { command: 'context', args: '' }, context_usage: { model }, message: { role: 'assistant', content: [{ type: 'text', text: sentinel }] } };
  const result = { type: 'result', session_id: sid, subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, modelUsage: {}, result: sentinel };
  const events = [init, output, result];
  mutate({ responses, init, output, result, events });
  const stdout = new PassThrough(), writes = [], report = {};
  const emit = obj => stdout.write(JSON.stringify(obj) + '\n');
  const stdin = new Writable({ write(chunk, _, cb) {
    const m = JSON.parse(chunk); writes.push(m);
    if (m.type === 'control_request') emit({ type: 'control_response', response: {
      request_id: m.request_id, subtype: 'success', response: responses[m.request.subtype] } });
    else { for (const e of events) emit(e); stdout.end(); }
    cb();
  } });
  try { await offline.preview({ pid: 19, stdin, stdout }, o, report, performance.now() + 2000); }
  finally { stdin.destroy(); stdout.destroy(); }
  return { writes, report };
}

test('live mode is rejected before prompt, budget, directory, executable or ACL access', async () => {
  const r = await runClaude({ dryRun: false, get prompt() { assert.fail('read caller input'); },
    get maxUsd() { assert.fail('trusted caller budget'); }, get recordDir() { assert.fail('touched files'); } });
  assert.equal(r.status, 'not-started'); assert.equal(r.reason, 'preview-only');
  assert.deepEqual(r.blocked, ['whole-command-spending-bound', 'collection-provenance']);
  assert.equal(r.cleanup.processStarted, false); assert.equal(r.cost, null); assert.equal(r.sent, false);
  for (const extra of [{ prompt: '/context' }, { prompt: 'arbitrary text' }, { dryRun: 'false' }, { command: '/context' }]) {
    const failed = await runClaude({ dryRun: true, ...extra, get workspace() { assert.fail('touched files'); } });
    assert.equal(failed.status, 'not-started'); assert.equal(failed.cleanup.processStarted, false);
    assert.match(failed.missingFact, /option|prompt or command/);
  }
});

test('only fixed /context follows the matched summary, MCP and permission controls; no raw messages recorded', async () => {
  for (const offered of [false, true]) {
    const { writes, report } = await exchange(offered);
    assert.deepEqual(writes.map(m => m.request?.subtype ?? m.message.content), [...controls, '/context']);
    assert.equal(writes[1].request.detail, 'summary');
    assert.equal(report.catalogOK, true); assert.deepEqual(report.catalog.map(i => i.name), offered ? [qualified] : []);
    assert.deepEqual(report.preTools, { fileAndSkill: [...tools, ...(offered ? ['Skill'] : [])], lifecycle: ['EndConversation'] });
    assert.equal(report.localCommand.numTurns, 0); assert.deepEqual(report.localCommand.modelUsage, {});
    assert.equal(report.localCommand.tokenCountNetworkPossible, true);
    assert.ok(!JSON.stringify(report).includes(sentinel));
  }
});

test('missing or contradictory effective grants and catalogs stop the preview', async () => {
  for (const [part, mutate] of [
    ['get_settings', s => { s.applied.outsideFileToolWritesBlocked = false; }],
    ['get_settings', s => { s.effective.disableAllHooks = false; }],
    ['get_settings', s => { s.sources.push({ source: 'policySettings', settings: {} }); }],
    ['list_permission_rules', s => { s.state.workspaceDirectories.push('extra'); }],
    ['list_permission_rules', s => { s.state.rules.push({ behavior: 'allow', source: 'session', rule: 'Edit' }); }],
    ['list_permission_rules', s => { s.state.rules.push({ behavior: 'deny', source: 'toolsNarrowing', rule: 'Edit(./**)' }); }],
    ['get_hooks_listing', s => { s.hooks.push({}); }],
    ['get_context_usage', s => { s.skills.skillFrontmatter[0].path = path.resolve('foreign', 'SKILL.md'); }],
    ['get_context_usage', s => { s.skills.skillFrontmatter[0].source = 'user'; }],
    ['get_context_usage', s => { s.memoryFiles.push({}); }],
    ['mcp_status', s => { delete s.mcpServers; }],
  ]) await assert.rejects(exchange(true, ({ responses }) => mutate(responses[part])), /not attested|missing|mismatch|unexpected/);
});

test('only explicit system:init inventories and the zero-turn local result are affirmative evidence', async () => {
  for (const mutate of [
    ({ init }) => { delete init.tools; }, ({ init }) => { init.tools.pop(); init.tools.push('Bash'); },
    ({ init }) => { init.tools = init.tools.filter(t => t !== 'Write'); }, ({ init }) => { init.tools.push('Read'); },
    ({ init }) => { delete init.skills; }, ({ init }) => { init.skills = []; }, ({ init }) => { init.plugins[0].path += '.elsewhere'; },
    ({ init }) => { init.additional_directories = ['unexpected']; },
    ({ init }) => { init.plugins[0].source = 'cc16-catalog@synced'; }, ({ init }) => { delete init.mcp_servers; },
    ({ init }) => { init.mcp_servers.push({ status: 'failed' }); }, ({ init }) => { init.model = 'other'; },
    ({ output }) => { delete output.local_command_source; }, ({ output }) => { delete output.local_command_run; },
    ({ output }) => { output.local_command_run.plugin = 'foreign'; },
    ({ output }) => { delete output.context_usage; }, ({ output }) => { output.message.content.push({ type: 'tool_use' }); },
    ({ result }) => { result.num_turns = 1; }, ({ result }) => { result.total_cost_usd = 0.001; },
    ({ result }) => { result.modelUsage = { [model]: {} }; }, ({ result }) => { delete result.modelUsage; },
    ({ result }) => { result.subtype = 'error'; }, ({ result }) => { result.session_id = 'foreign'; },
    ({ events }) => { events.pop(); }, ({ events, result }) => { events.push(result); },
  ]) await assert.rejects(exchange(true, mutate));
  await assert.rejects(exchange(false, ({ init }) => { delete init.plugins; }), /plugin inventory/);
});

test('unclaimed occupied stage and replaced claimed stage are never removed', () => {
  const parent = path.resolve(`claude-stage-test-${randomUUID()}`); make(parent);
  try {
    const claimed = offline.claimStage(parent), old = path.join(parent, 'original');
    fs.writeFileSync(path.join(claimed.root, 'keep'), 'synthetic');
    assert.throws(() => offline.claimStage(parent), /EEXIST/);
    fs.renameSync(claimed.root, old); make(claimed.root);
    fs.writeFileSync(path.join(claimed.root, 'untouched'), 'replacement');
    assert.throws(() => claimed.remove(), /replaced/);
    assert.deepEqual(fs.readdirSync(old), ['keep']); assert.deepEqual(fs.readdirSync(claimed.root), ['untouched']);
  } finally { fs.rmSync(parent, { recursive: true }); }
});

test('only public pinned creator blobs or the unchanged passive calibration can enter a wrapper', () => {
  const dir = path.resolve(`claude-bytes-test-${randomUUID()}`); make(dir);
  const file = path.join(dir, 'SKILL.md');
  try {
    fs.writeFileSync(file, text, { mode: 0o600 });
    assert.equal(offline.offering(dir, name).get('SKILL.md').toString(), text);
    assert.throws(() => offline.offering(dir, 'skill-creator')); assert.throws(() => offline.offering(dir, 'other'));
    fs.writeFileSync(file, text + '!`shell`'); assert.throws(() => offline.offering(dir, name), /calibration/);
    fs.writeFileSync(file, text); fs.linkSync(file, path.join(dir, 'extra'));
    assert.throws(() => offline.offering(dir, name), /single-file/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('Windows privacy must be established, not inferred from mode bits', { skip: process.platform !== 'win32' }, () => {
  assert.throws(() => offline.requirePrivate(process.env.SystemRoot), /operator owner/);
});

// Opt in only with an empty disposable private parent outside all checkouts.
// The two native /context calls are local instrumentation, potentially networked
// for token counts. Never treat these results or synthetic assertions as trials.
test('native /context preview: matched empty and synthetic singleton, zero model turns and clean root exit', {
  skip: !process.env.CLAUDE_NATIVE_SMOKE_PARENT,
}, async t => {
  const parent = process.env.CLAUDE_NATIVE_SMOKE_PARENT;
  assert.ok(path.isAbsolute(parent) && fs.lstatSync(parent).isDirectory());
  offline.requirePrivate(parent);
  assert.equal(fs.readdirSync(parent).length, 0, 'disposable smoke parent must already be empty');
  const root = path.join(parent, randomUUID()), d = path.join(root, 'cup-filing');
  make(root); make(d);
  fs.writeFileSync(path.join(d, 'SKILL.md'), text, { mode: 0o600 });
  let safeToRemove = true, lifecycle;
  try {
    for (const offered of [false, true]) {
      const label = offered ? 'on' : 'off', w = path.join(root, label + '-work'), r = path.join(root, label + '-record');
      make(w); make(r); safeToRemove = false;
      const obs = await runClaude({ workspace: w, skillDir: offered ? d : null, skillName: offered ? name : null,
        model, timeoutSeconds: 60, maxUsd: 0.01, recordDir: r, dryRun: true });
      safeToRemove = obs.cleanup.rootExitedCleanly && obs.cleanup.privateStageRemoved;
      t.diagnostic(`${label}: ${obs.status}; advertised=${JSON.stringify(obs.advertised ?? null)}; blocked=${obs.blocked.join(',')}`);
      assert.equal(obs.status, 'dry-run', obs.missingFact);
      assert.equal(obs.preflightOK, true); assert.equal(obs.sent, false); assert.equal(obs.catalogOK, true);
      assert.deepEqual(obs.catalog.map(i => i.name), offered ? [qualified] : []);
      assert.deepEqual(obs.plugins, offered ? ['cc16-catalog'] : []); assert.deepEqual(obs.mcpServers, []);
      assert.deepEqual(obs.preTools.fileAndSkill.toSorted(), [...tools, ...(offered ? ['Skill'] : [])].sort());
      assert.equal(obs.prePermissions.outsideWritesBlocked, true); assert.equal(obs.prePermissions.extraDirectories, 0);
      assert.deepEqual(obs.observedModels, { context: model, init: model });
      assert.deepEqual(obs.localCommand, { command: '/context', numTurns: 0, totalCostUsd: 0, modelUsage: {}, tokenCountNetworkPossible: true });
      assert.equal(obs.cost, null);
      assert.deepEqual(obs.cleanup, { processStarted: true, rootExitedCleanly: true, descendantsAbsent: null, privateStageRemoved: true });
      assert.deepEqual(fs.readdirSync(r), ['native.ndjson']);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r, 'native.ndjson'), 'utf8')), obs);
      if (offered) assert.deepEqual(obs.preTools.lifecycle, lifecycle); else lifecycle = obs.preTools.lifecycle;
    }
  } finally { if (safeToRemove) fs.rmSync(root, { recursive: true }); }
});
