import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { runClaudeSlot, runCreatorValidationSlot, offline, OUTPUT_LIMIT_RECOVERY } from './claude-slot.mjs';
import { nativeGuards as g } from './claude-native.mjs';
import { FRAME_FLAGS, observeWithFlagDetail } from './frame-diagnostics.mjs';
import { UNATTRIBUTABLE, OUTSIDE_ACCESS } from './study-stops.mjs';

const model = 'claude-haiku-4-5-20251001', name = 'recipe-scale', target = `cc16-catalog:${name}`;
const tools = ['Read', 'Glob', 'Grep', 'Write', 'Edit'];
const baseline = ['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring']
  .map(name => ({ name, source: `${name}@builtin`, path: 'builtin' }));
const planDigest = '9b25f7e932ed4d947579d7b0ebf6b4faf9ab44299cb92a9f9a20372fc7fa16dc';
const amendmentSha256 = '4fa596004d8618da07e267f67c5578b15ee97c6f370a15a1b971c0952c381b76';
const base = { planDigest, amendmentSha256, prompt: 'SYNTHETIC-NOT-A-CASE', authoring: false, dryRun: false,
  slotId: 'final:recipe-scale-a:claude:none', skillName: null, skillDir: null };
test('creator validation binder rejects caller transport overrides before any launch or private read', async () => {
  for (const input of [{}, { command: '/context' }, { maxUsd: 2 }, { tools: [] },
    { dryRun: false, runRoot: 'not-opened', registrationDigest: 'a'.repeat(64), slotId: '../foreign' },
    { runRoot: 'not-opened', registrationDigest: 'a'.repeat(64), slotId: 'author-1-anthropic', exe: 'foreign' },
    { get runRoot() { assert.fail('getter executed'); }, registrationDigest: 'a'.repeat(64), slotId: 'author-1-anthropic' }]) {
    const result = await runCreatorValidationSlot(input);
    assert.equal(result.status, 'not-started');
    assert.equal(result.started, false);
    assert.equal(result.cleanup.processStarted, false);
    assert.equal(result.inventory, null);
  }
});
test('only the exact matched public author packets are admissible, with a separate binding for each official draft', () => {
  for (const { id, description } of JSON.parse(fs.readFileSync(new URL('./briefs.json', import.meta.url)))) {
    const packet = `${description}\n\nDeliver one passive file-only Agent Skill named ${id}. Use SKILL.md and optional passive text references only. Do not include scripts, hooks, tool grants, external resources or evals. One draft only, with no follow-up questions or revisions.`;
    const prompt = `Use the offered skill-creator skill to author the requested skill. Save its files under the precreated ${id}/ folder in your working directory.\n\n${packet}`;
    const input = { ...base, slotId: `draft:${id}:anthropic`, authoring: true, prompt, skillName: 'skill-creator', skillDir: 'not-opened' };
    assert.equal(offline.options(input).row.briefId, id);
    assert.throws(() => offline.options({ ...input, prompt: prompt + '\n' }), /author request/);
  }
});
test('public dispatch rejects unbound prompts, controllers, reroutes and oversized budget without spawning or exposing inputs', async () => {
  for (const opts of [{}, { maxUsd: 12 }, { dryRun: null }, { planDigest: 'a'.repeat(64) }, { amendmentSha256: 'a'.repeat(64) },
    { slotId: 'final:recipe-scale-a:copilot:none' }, { prompt: '/context' }, { prompt: '/login' },
    { authoring: true, skillName: 'skill-creator', skillDir: 'other', slotId: 'draft:recipe-scale:anthropic' },
    { settings: {} }, { exe: 'other' }, { observedModel: model }, { toolEvents: [] }]) {
    const r = await runClaudeSlot({ ...base, ...opts });
    assert.equal(r.status, 'not-started'); assert.equal(r.cleanup.processStarted, false);
    assert.equal(r.started, false); assert.equal(r.cost, null); assert.equal(r.selection, null); assert.equal(r.observedModel, null);
    assert.ok(!JSON.stringify(r).includes('SYNTHETIC-NOT-A-CASE'));
  }
  const withGetter = { ...base, get workspace() { assert.fail(); } };
  assert.match((await runClaudeSlot(withGetter)).missingFact, /data fields/);
});

test('passive final uses byte-exact full-tree hash, not a normalized text hash or name', () => {
  const content = `---\r\nname: ${name}\r\ndescription: Scale quantities.\r\n---\r\nRead input.json.\r\n`;
  const files = text => new Map([['SKILL.md', Buffer.from(text)], ['references/notes.md', Buffer.from('Keep grams.') ]]);
  const expected = offline.treeDigest(files(content));
  assert.doesNotThrow(() => offline.passive(files(content), name, expected));
  for (const text of [content.replaceAll('\r', ''), content + ' ', content.replace('Scale', 'scale')])
    assert.throws(() => offline.passive(files(text), name, expected), /hash/);
  for (const text of [content.replace('description:', 'allowed-tools: Bash\r\ndescription:'), content + '!`shell`', content + '${CLAUDE_SKILL_DIR}',
    content.replace(name, 'foreign'), content + '\u0000']) {
    assert.throws(() => offline.passive(files(text), name, offline.treeDigest(files(text))));
  }
});

test('passive check refuses shell injection and images on one line, not a "!" that ends a line before a code fence', () => {
  const md = body => new Map([['SKILL.md', Buffer.from(`---\nname: ${name}\ndescription: Scale quantities.\n---\n${body}`)]]);
  const check = body => offline.passive(md(body), name, offline.treeDigest(md(body)));
  assert.doesNotThrow(() => check('```\n2\n00:00:01,000 --> 00:00:02,000\nGoodbye!\n\n```\n'));
  assert.doesNotThrow(() => check('Goodbye!\r\n\r\n[link text]\n'));
  for (const body of ['Run !`cmd` first.\n', 'Run ! `cmd` first.\n', 'See ![img](x).\n', 'Tab !\t`cmd`\n'])
    assert.throws(() => check(body), /non-passive text/, body);
});

function surface(offered = true) {
  const w = path.resolve('synthetic-work'), r = path.resolve('synthetic-record'), sid = randomUUID();
  const plugin = path.join(r, 'private-host', 'cc16-catalog'), entry = path.join(plugin, 'skills', name, 'SKILL.md');
  const o = { w, r, name: offered ? name : null, sid, plugin, entry, tools: [...tools, ...(offered ? ['Skill'] : [])] };
  o.settings = g.settingsFor(o);
  const ctx = { model, memoryFiles: [], agents: [], mcpTools: [], isAutoCompactEnabled: false,
    ...(offered ? { skills: { totalSkills: 1, includedSkills: 1, skillFrontmatter: [{ name: target, source: 'plugin', path: entry }] } } : {}) };
  const init = { type: 'system', subtype: 'init', session_id: sid, cwd: w, claude_code_version: '2.1.326', permissionMode: 'dontAsk', model,
    tools: [...o.tools, 'EndConversation'], skills: offered ? [target] : [], mcp_servers: [],
    plugins: [...baseline, ...(offered ? [{ name: 'cc16-catalog', source: 'cc16-catalog@inline', path: plugin }] : [])] };
  // Captured 2.1.326 /context display shape, not the get_context_usage RPC shape.
  const display = { model, agents: [], skills: offered ? [{ name: target, source: 'plugin', plugin_name: 'cc16-catalog', tokens: 12 }] : [] };
  const local = { type: 'assistant', session_id: sid, parent_tool_use_id: null, local_command_source: 'builtin',
    local_command_run: { command: 'context', args: '' }, context_usage: display, message: { role: 'assistant', content: [{ type: 'text', text: 'synthetic local report' }] } };
  const zero = { type: 'result', session_id: sid, subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, modelUsage: {} };
  return { o, ctx, init, local, zero, observed: g.catalog(ctx, o) };
}
test('free same-process /context requires the attested local report, exact host triplets and clean terminal counter before release', async () => {
  async function local(offered, mutate = () => {}) {
    const s = surface(offered), queue = [s.init, s.local, s.zero], sent = [];
    mutate(s, queue);
    await offline.localContext({ send: m => sent.push(m), next: () => queue.shift() }, s.o, s.observed);
    assert.deepEqual(sent.map(m => m.message.content), ['/context']);
  }
  await local(false); await local(true);
  for (const mutate of [s => s.init.plugins.pop(), s => { s.init.plugins = s.init.plugins.map(p => ({ ...p, source: 'foreign' })); },
    s => { s.local.local_command_run.plugin = 'example'; }, s => { s.local.context_usage = {}; },
    s => { s.local.context_usage.skills = []; }, s => { s.local.context_usage.skills[0].plugin_name = 'foreign'; },
    s => { s.local.context_usage.skills[0].name = 'other'; }, s => { s.local.context_usage.skills[0].source = 'user'; },
    s => { s.local.context_usage.skills.push(s.local.context_usage.skills[0]); }, s => { s.local.context_usage.agents = ['unexpected']; },
    s => { s.zero.modelUsage = { [model]: {} }; }, s => { s.zero.total_cost_usd = .001; },
    s => { s.zero.num_turns = 1; }, s => { s.zero.session_id = randomUUID(); }]) await assert.rejects(local(true, mutate));
});

function turn(offered = true) {
  const s = surface(offered), pre = { observed: s.observed, host: g.systemInit(s.init, s.o, s.observed) };
  const t = offline.trace(s.o, pre), envelope = () => ({ uuid: randomUUID(), session_id: s.o.sid, parent_tool_use_id: null });
  const progress = { type: 'system', subtype: 'thinking_tokens', uuid: randomUUID(), session_id: s.o.sid,
    estimated_tokens: 8, estimated_tokens_delta: 8 };
  const tool = { type: 'tool_use', id: 'toolu_test', name: 'Skill', input: { skill: target } };
  const assistant = { ...envelope(), type: 'assistant', message: { role: 'assistant', type: 'message', id: 'msg_test', model, content: [tool] } };
  const result = { ...envelope(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool.id }] },
    tool_use_result: { success: true, commandName: target } };
  const supplement = { ...envelope(), type: 'user', isSynthetic: true, timestamp: '2026-01-01T00:00:00.000Z',
    message: { role: 'user', content: [{ type: 'text', text: '[mock]' }] } };
  const paid = { ...envelope(), type: 'result', subtype: 'success', is_error: false, total_cost_usd: .002, num_turns: 2,
    modelUsage: { [model]: { costUSD: .002, outputTokens: 111, webSearchRequests: 0 } } };
  return { ...s, t, progress, assistant, tool, result, supplement, paid };
}
function observeSkillSuccess(s) {
  s.t.observe(s.assistant); assert.equal(s.t.selected, false);
  s.t.observe(s.result); assert.equal(s.t.selected, true);
}
test('native creator stream: activation needs the actual assistant model, exact Skill request and its successful correlated native result', () => {
  const s = turn(); observeSkillSuccess(s); assert.equal(s.t.observe(s.paid), s.paid);
  const failure = turn(); failure.t.observe(failure.assistant); failure.result.message.content[0].is_error = true;
  failure.t.observe(failure.result); assert.equal(failure.t.selected, false);
  const text = turn(); text.assistant.message.content = [{ type: 'text', text: 'I used the skill.' }];
  text.t.observe(text.assistant); assert.equal(text.t.selected, false);
  for (const mutation of [s => { s.assistant.isReplay = true; }, s => { s.assistant.isSynthetic = true; },
    s => { s.assistant.session_id = randomUUID(); }, s => { s.assistant.message.model = 'other'; },
    s => { s.tool.input.skill = name; }, s => { s.tool.name = 'Bash'; }, s => { s.tool.name = 'Write'; s.tool.input = { file_path: '../output.json' }; },
    s => { s.tool.name = 'Grep'; s.tool.input = { path: '\\\\server\\share' }; }]) {
    const s = turn(); mutation(s); assert.throws(() => s.t.observe(s.assistant));
    assert.equal(s.t.selected, false);
  }
  for (const mutation of [s => { s.result.isSynthetic = true; }, s => { s.result.message.isReplay = true; },
    s => { s.result.session_id = randomUUID(); }, s => { s.result.message.content[0].tool_use_id += 'other'; },
    s => { s.result.tool_use_result.success = false; }, s => { s.result.tool_use_result.commandName = name; }]) {
    const s = turn(); s.t.observe(s.assistant); mutation(s); assert.throws(() => s.t.observe(s.result));
    assert.equal(s.t.selected, false);
  }
  const control = turn(false); assert.throws(() => control.t.observe(control.assistant));
  assert.throws(() => s.t.observe(s.result));
});
test('fixed budget diagnostic label retains the same legacy session-error rejection as an unlisted subtype', () => {
  const failures = [];
  for (const [subtype, expected] of [['error_max_budget_usd', 'error_max_budget_usd'], ['error_during_execution', 'other']]) {
    const s = turn(), report = {};
    observeSkillSuccess(s);
    assert.throws(() => offline.observeStudyFrame(s.t, { ...s.paid, subtype }, report), error => {
      failures.push({ constructor: error.constructor, reason: error.reason, message: error.message });
      return error.reason === 'session-error';
    });
    assert.equal(report.rejectedFrame.type, 'result');
    assert.equal(report.rejectedFrame.subtype, expected);
  }
  assert.deepEqual(failures[0], failures[1]);
});
test('usage diagnostics preserve rejection errors and disposition fields without retaining raw frame data', () => {
  for (const [expectedClean, mutate] of [
    [true, () => {}],
    [false, f => { f.modelUsage = { PRIVATE_MODEL: {} }; }],
    [false, f => { f.modelUsage[model].webSearchRequests = 1; }],
    [false, f => { f.modelUsage[model].costUSD = 100; }],
    [false, f => { f.permission_denials = ['PRIVATE_DENIAL']; }],
    [false, f => { f.modelUsage = { [model]: null }; }],
    [null, f => { f.type = 'PRIVATE_FRAME_TYPE'; }],
  ]) {
    const before = turn(), after = turn();
    observeSkillSuccess(before); observeSkillSuccess(after);
    const frameFor = s => {
      const frame = { ...s.paid, modelUsage: structuredClone(s.paid.modelUsage), subtype: 'error_max_budget_usd' };
      mutate(frame); return frame;
    };
    let original;
    assert.throws(() => before.t.observe(frameFor(before)), error => { original = error; return true; });
    const disposition = { status: 'infra-invalid', reason: original.reason };
    const report = { ...disposition };
    assert.throws(() => offline.observeStudyFrame(after.t, frameFor(after), report), error => {
      assert.equal(error.constructor, original.constructor);
      assert.equal(error.message, original.message);
      assert.equal(error.reason, original.reason);
      return true;
    });
    assert.deepEqual({ status: report.status, reason: report.reason }, disposition);
    assert.equal(report.rejectedFrame.usageClean, expectedClean);
    assert.deepEqual(Object.keys(report.rejectedFrame).sort(),
      ['type', 'subtype', 'hasMessage', 'hasParent', 'hasFlags', 'usageClean'].sort());
    const labels = ['result', 'other', 'error_max_budget_usd'];
    assert.ok(Object.values(report.rejectedFrame).every(value =>
      value === null || typeof value === 'boolean' || labels.includes(value)));
    assert.ok(!JSON.stringify(report).includes('PRIVATE'));
  }
});
test('malformed result usage cannot replace the original native rejection', () => {
  const s = turn(), report = {}, original = new Error('synthetic original failure');
  observeSkillSuccess(s);
  const frame = { ...s.paid, subtype: 'error_max_budget_usd',
    get modelUsage() { throw original; } };
  assert.throws(() => offline.observeStudyFrame(s.t, frame, report), error => error === original);
  assert.equal(report.rejectedFrame.usageClean, false);
});
test('rejection detail names the flag fields and failed check without changing the guard outcome or keeping values', () => {
  const pinned = fs.readFileSync(new URL('./claude-slot.mjs', import.meta.url), 'utf8')
    .match(/const FRAME_FLAGS = \[([^\]]*)\]/)[1].match(/'[^']+'/g).map(k => k.slice(1, -1));
  assert.deepEqual([...FRAME_FLAGS], pinned);
  const userFrame = (s, fields = {}, message = {}) => ({ uuid: randomUUID(), session_id: s.o.sid, parent_tool_use_id: null,
    type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'PRIVATE text' }], ...message }, ...fields });
  function rejection(fields, message) {
    const plain = turn(false), detailed = turn(false), report = {};
    let original;
    assert.throws(() => plain.t.observe(userFrame(plain, fields, message)), e => { original = e; return true; });
    assert.throws(() => observeWithFlagDetail(detailed.t, userFrame(detailed, fields, message), report, detailed.o.sid), e =>
      e.constructor === original.constructor && e.message === original.message && e.reason === original.reason);
    assert.deepEqual(Object.keys(report.rejectedFrame).sort(), ['type', 'subtype', 'hasMessage', 'hasParent', 'hasFlags', 'usageClean',
      'guard', 'failedChecks', 'flagFields', 'setFlagFields', 'messageFlagFields', 'messageSetFlagFields'].sort());
    assert.ok(!JSON.stringify(report).includes('PRIVATE'));
    return { ...report.rejectedFrame, message: original.message };
  }
  const first = 'foreign, replayed or synthetic study event';
  for (const flag of FRAME_FLAGS) {
    const r = rejection({ [flag]: 'PRIVATE value' });
    assert.deepEqual([r.message, r.guard, r.failedChecks, r.flagFields, r.setFlagFields, r.hasFlags],
      [first, 'frame', ['flags'], [flag], [flag], true]);
  }
  let r = rejection({ session_id: randomUUID() });
  assert.deepEqual([r.message, r.failedChecks, r.flagFields], [first, ['session-id'], []]);
  r = rejection({ error: 'PRIVATE failure' });
  assert.deepEqual([r.message, r.failedChecks, r.flagFields], [first, ['error'], []]);
  r = rejection({ session_id: randomUUID(), isMeta: true, isSidechain: false, error: 'PRIVATE failure' });
  assert.deepEqual([r.failedChecks, r.flagFields, r.setFlagFields], [['session-id', 'flags', 'error'], ['isSidechain', 'isMeta'], ['isMeta']]);
  // Inert top-level flags pass the first check; a set flag on the message fails the later one.
  r = rejection({ isSidechain: false, isMeta: null }, { isMeta: 'PRIVATE value', synthetic: false });
  assert.deepEqual([r.message, r.guard, r.failedChecks, r.flagFields, r.setFlagFields, r.messageFlagFields, r.messageSetFlagFields],
    ['linked or synthetic message', 'message', [], ['isSidechain', 'isMeta'], [], ['synthetic', 'isMeta'], ['isMeta']]);
  const accepted = turn(false), report = {};
  assert.equal(observeWithFlagDetail(accepted.t, accepted.init, report, accepted.o.sid), undefined);
  assert.deepEqual(report, {});
});

test('native creator stream: thinking progress and post-Skill text preserve activation and terminal result', () => {
  const s = turn();
  assert.ok(!s.t.observe(s.progress), 'progress is not terminal');
  assert.equal(s.t.selected, false);
  observeSkillSuccess(s);
  assert.ok(!s.t.observe(s.supplement), 'supplement is not terminal');
  assert.equal(s.t.selected, true);
  assert.equal(s.t.observe(s.paid), s.paid);
});

test('native creator stream: a matching Skill result permits only one text supplement', () => {
  for (const freshUuid of [false, true]) {
    const s = turn(); observeSkillSuccess(s);
    s.t.observe(s.supplement);
    const copy = { ...s.supplement, uuid: freshUuid ? randomUUID() : s.supplement.uuid };
    assert.throws(() => s.t.observe(copy), 'a second frame cannot reuse the Skill result');
  }
});

test('native creator stream rejects malformed thinking progress', () => {
  for (const fields of [{ estimated_tokens: -1 }, { estimated_tokens_delta: -1 }, { unknown: 0 },
    { subtype: 'unknown_progress' }, { session_id: randomUUID() }]) {
    const s = turn();
    assert.throws(() => s.t.observe({ ...s.progress, ...fields }), Object.keys(fields)[0]);
    assert.equal(s.t.selected, false);
  }
});

test('native creator stream rejects a repeated progress frame', () => {
  const s = turn(); s.t.observe(s.progress);
  assert.throws(() => s.t.observe({ ...s.progress }));
});

test('native creator stream rejects an uncorrelated supplement or one carrying tool evidence', () => {
  for (const failedResult of [false, true]) {
    const s = turn(); s.t.observe(s.assistant);
    if (failedResult) {
      s.result.message.content[0].is_error = true;
      s.t.observe(s.result);
    }
    assert.throws(() => s.t.observe(s.supplement));
    assert.equal(s.t.selected, false);
  }
  const late = turn(); observeSkillSuccess(late);
  late.t.observe({ ...late.assistant, uuid: randomUUID(), message: { ...late.assistant.message, id: 'msg_next',
    content: [{ type: 'text', text: '[mock]' }] } });
  assert.throws(() => late.t.observe(late.supplement), 'an earlier Skill success does not authorize a later supplement');
  for (const mutate of [s => { s.supplement.message.content.push(...s.result.message.content); },
    s => { s.supplement.tool_use_result = s.result.tool_use_result; }, s => { s.supplement.session_id = randomUUID(); },
    s => { s.supplement.parent_tool_use_id = s.tool.id; }, s => { s.supplement.uuid = s.result.uuid; }]) {
    const s = turn(); observeSkillSuccess(s); mutate(s);
    assert.throws(() => s.t.observe(s.supplement));
  }
});

test('native turn count accepts attested success without a fixed ceiling', async t => {
  for (const count of [1, 8, 9, 100, 1_024]) await t.test(`num_turns=${count}`, () => {
    const s = turn(false);
    for (let i = 1; i < count; i++) {
      const id = `toolu_read_${i}`;
      s.t.observe({ ...s.assistant, uuid: randomUUID(), message: { ...s.assistant.message, id: `msg_${i}`,
        content: [{ type: 'tool_use', name: 'Read', id, input: { file_path: 'input.json' } }] } });
      s.t.observe({ type: 'user', uuid: randomUUID(), session_id: s.o.sid, parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '{}' }] } });
    }
    s.assistant.message.content = [{ type: 'text', text: 'Done.' }];
    s.t.observe(s.assistant);
    s.paid.num_turns = count;
    s.paid.modelUsage[model].outputTokens = 16 * count;
    assert.equal(s.t.observe(s.paid), s.paid);
  });
});

test('paid turn count must be a positive safe integer backed by a native assistant turn', () => {
  for (const count of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, undefined]) {
    const s = turn(); observeSkillSuccess(s);
    if (count === undefined) delete s.paid.num_turns;
    else s.paid.num_turns = count;
    assert.throws(() => s.t.observe(s.paid), `num_turns=${count}`);
  }
  const noAssistant = turn();
  noAssistant.t.observe(noAssistant.progress);
  assert.throws(() => noAssistant.t.observe(noAssistant.paid), 'progress and a paid result are not an attested model turn');
  const synthetic = turn();
  assert.throws(() => synthetic.t.observe({ ...synthetic.assistant, isSynthetic: true }));
});

test('output text, preliminary usage or a changed model cannot establish successful completion', () => {
  for (const mutate of [s => { s.paid.modelUsage.other = {}; },
    s => { s.paid.total_cost_usd += .07; }, s => { s.paid.is_error = true; }, s => { s.paid.modelUsage[model].webSearchRequests = 1; },
    s => { s.paid.permission_denials = [{}]; }, s => { s.paid.modelUsage = {}; }, s => { s.paid.subtype = 'error_max_budget_usd'; }]) {
    const s = turn(); s.t.observe(s.assistant); s.t.observe(s.result); mutate(s); assert.throws(() => s.t.observe(s.paid));
  }
  const open = turn(); open.t.observe(open.assistant); assert.throws(() => open.t.observe(open.paid));
});

// Claude Code 2.1.326 frame captured when a response hits CLAUDE_CODE_MAX_OUTPUT_TOKENS (values replaced).
function outputLimitTurn() {
  const s = turn(false);
  s.cut = { ...s.assistant, message: { ...s.assistant.message, id: 'msg_cut', stop_reason: null,
    content: [{ type: 'thinking', thinking: 'synthetic', signature: 'synthetic' }] } };
  s.recovery = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: OUTPUT_LIMIT_RECOVERY }] },
    parent_tool_use_id: null, session_id: s.o.sid, uuid: randomUUID(), timestamp: '2026-01-01T00:00:00.000Z', isSynthetic: true };
  s.done = { ...s.assistant, uuid: randomUUID(), message: { ...s.assistant.message, id: 'msg_done', content: [{ type: 'text', text: 'Done.' }] } };
  return s;
}
test('the exact native output-limit recovery frame directly after an assistant frame is accepted and counted', () => {
  const s = outputLimitTurn();
  s.t.observe(s.cut);
  assert.equal(s.t.observe(s.recovery), undefined);
  s.t.observe(s.done);
  assert.equal(s.t.observe(s.paid), s.paid);
  assert.equal(s.t.outputLimitHits, 1);
  for (const [label, mutate, before = s => [s.cut]] of [
    ['different text', s => { s.recovery.message.content[0].text = OUTPUT_LIMIT_RECOVERY.replace('—', '-'); }],
    ['trailing space', s => { s.recovery.message.content[0].text += ' '; }],
    ['extra flag', s => { s.recovery.isMeta = true; }],
    ['extra field', s => { s.recovery.tool_use_result = {}; }],
    ['second block', s => { s.recovery.message.content.push({ type: 'text', text: 'more' }); }],
    ['foreign session', s => { s.recovery.session_id = randomUUID(); }],
    ['linked', s => { s.recovery.parent_tool_use_id = 'toolu_x'; }],
    ['isSynthetic not true', s => { s.recovery.isSynthetic = 'true'; }],
    ['not after an assistant frame', () => {}, () => []],
    ['after progress', () => {}, s => [s.cut, s.progress]],
    ['repeated', () => {}, s => [s.cut, { ...s.recovery, uuid: randomUUID() }]],
  ]) {
    const v = outputLimitTurn(); mutate(v);
    for (const m of before(v)) v.t.observe(m);
    assert.throws(() => v.t.observe(v.recovery), e => e.reason === 'contamination', label);
    assert.equal(v.t.outputLimitHits, label === 'repeated' ? 1 : 0, label);
  }
});

test('any other guard rejection marks only the session unattributable with names, not values', () => {
  const s = turn(false), report = {};
  const frame = { ...s.assistant, isMeta: 'PRIVATE value' };
  assert.throws(() => offline.observeOrUnattributable(s.t, frame, report, s.o.sid),
    e => e.reason === UNATTRIBUTABLE && e.message === 'foreign, replayed or synthetic study event');
  assert.deepEqual(report.unattributable, { check: 'foreign, replayed or synthetic study event', failedChecks: ['flags'],
    flagFields: ['isMeta'], setFlagFields: ['isMeta'], messageFlagFields: [], messageSetFlagFields: [] });
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));
  // Integrity and session failures keep their own reason.
  const o = turn(false), r2 = {};
  o.assistant.message.content = [{ type: 'tool_use', id: 'toolu_out', name: 'Write', input: { file_path: '../output.json' } }];
  assert.throws(() => offline.observeOrUnattributable(o.t, o.assistant, r2, o.o.sid), e => e.reason === OUTSIDE_ACCESS);
  assert.equal(r2.unattributable, undefined);
});

test('customization names and out-of-scope patterns inside the workspace make the session unattributable, not outside access', () => {
  for (const refusedOutside of [false, true]) {
    for (const [name, input] of [['Read', { file_path: 'CLAUDE.md' }], ['Glob', { pattern: '../*' }],
      ['Glob', { pattern: 'C:\\other\\*.json' }]]) {
      const s = turn(false), report = {};
      s.o.refusedOutside = refusedOutside;
      s.assistant.message.content = [{ type: 'tool_use', id: 'toolu_scope', name, input }];
      assert.throws(() => offline.observeOrUnattributable(s.t, s.assistant, report, s.o.sid), e => e.reason === UNATTRIBUTABLE, name);
      assert.equal(s.t.outsideUnresolved, false);
    }
  }
});

test('an absolute search pattern is accepted only when its literal directory is the workspace or inside it', () => {
  // Live 2.1.326 shape: {"pattern":"<workspace>\\*.json"}.
  const glob = pattern => { const s = turn(false); s.assistant.message.content = [{ type: 'tool_use', id: 'toolu_glob', name: 'Glob', input: { pattern } }]; return s; };
  for (const tail of ['\\*.json', '\\sub\\**\\*.json', '/*.json', '\\input.json']) {
    const s = glob(turn(false).o.w + tail); assert.doesNotThrow(() => s.t.observe(s.assistant), tail);
  }
  const w = turn(false).o.w;
  for (const pattern of [w + '*', w + 'x\\*.json', path.join(path.dirname(w), 'other', '*.json'), w + '\\..\\x\\*', w + '\\*:x',
    'C:*.json', '\\\\server\\share\\*', '/etc/*', w + '\\{..\\..,x}\\secret\\*', w + '\\{a,..}\\*', '{..,x}/**',
    w + '\\x.\\*', w + '\\a \\*', w + '\\NUL\\*', w + '\\CLAUDE.md']) {
    const s = glob(pattern);
    assert.throws(() => s.t.observe(s.assistant), e => e.reason === 'contamination', pattern);
  }
});

function outsideTurn(input) {
  const s = turn(false);
  s.o.refusedOutside = true;
  s.assistant.message.content = [{ type: 'tool_use', id: 'toolu_out', name: input.file_path ? 'Write' : 'Grep', input }];
  s.denied = { type: 'user', uuid: randomUUID(), session_id: s.o.sid, parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_out', is_error: true, content: 'denied' }] } };
  s.done = { ...s.assistant, uuid: randomUUID(), message: { ...s.assistant.message, id: 'msg_done', content: [{ type: 'text', text: 'Done.' }] } };
  s.paid.permission_denials = [{ tool_name: s.assistant.message.content[0].name, tool_use_id: 'toolu_out', tool_input: input }];
  return s;
}
test('a provably refused outside file request is recorded; an unrefused one is outside access', () => {
  for (const input of [{ file_path: '../output.json' }, { path: '\\\\server\\share' }]) {
    const s = outsideTurn(input);
    for (const m of [s.assistant, s.denied, s.done]) s.t.observe(m);
    assert.equal(s.t.outsideUnresolved, true);
    assert.equal(s.t.observe(s.paid), s.paid);
    assert.deepEqual([s.t.outsideRequestRefused, s.t.outsideUnresolved], [1, false]);
  }
  const allowed = outsideTurn({ file_path: '../output.json' });
  allowed.t.observe(allowed.assistant);
  delete allowed.denied.message.content[0].is_error;
  assert.throws(() => allowed.t.observe(allowed.denied), e => e.reason === OUTSIDE_ACCESS);
  assert.equal(allowed.t.outsideUnresolved, true);
  for (const mutate of [s => { delete s.paid.permission_denials; }, s => { s.paid.permission_denials[0].tool_use_id = 'toolu_other'; },
    s => { s.paid.permission_denials[0].tool_name = 'Read'; }, s => { s.paid.permission_denials.push(s.paid.permission_denials[0]); }]) {
    const s = outsideTurn({ file_path: '../output.json' }); mutate(s);
    for (const m of [s.assistant, s.denied, s.done]) s.t.observe(m);
    assert.throws(() => s.t.observe(s.paid), e => e.reason === OUTSIDE_ACCESS);
    assert.equal(s.t.outsideUnresolved, true);
  }
});

// Exercises the actual Windows broker, stdio and job handle against a fixed
// offline Node child. No Claude binary, login, study prompt, fixture or grader.
test('owned Windows job exchanges stdio, denies child execution, seals the wrapper and proves clean/forced teardown',
  { skip: process.platform !== 'win32', timeout: 45000 }, async () => {
  const root = path.resolve(`claude-slot-job-test-${randomUUID()}`);
  const win = 'C:\\Windows', sys = path.join(win, 'System32'), ps = path.join(sys, 'WindowsPowerShell', 'v1.0');
  const h = createHash('sha256'); for await (const chunk of fs.createReadStream(process.execPath)) h.update(chunk);
  const pin = h.digest('hex');
  fs.mkdirSync(root); let safe = true;
  try {
    g.requirePrivate(root);
    for (const interrupt of [false, true]) {
      const cwd = path.join(root, String(interrupt)), wrapper = path.join(cwd, 'wrapper'), file = path.join(wrapper, 'fixed.txt');
      fs.mkdirSync(cwd); fs.mkdirSync(wrapper); fs.writeFileSync(file, 'original');
      const stop = path.join(cwd, 'stop'), done = path.join(cwd, 'done');
      const code = `process.stdin.once('data', b => {
        const fs=require('node:fs'), cp=require('node:child_process');
        let locked=false; try{fs.writeFileSync('wrapper/extra.txt','unexpected')}catch{locked=true}
        const p=cp.spawnSync(process.execPath,['--version'],{encoding:'utf8'});
        console.log(JSON.stringify({input:b.toString(),locked,blocked:!p.stdout?.includes(process.version),
          fresh:process.env.USERPROFILE===process.env.HOME,planAbsent:!process.env.CC16_JOB}));
        ${interrupt ? 'setInterval(()=>{},1000)' : 'process.exit(0)'}
      });`;
      const env = { SystemRoot: win, WINDIR: win, PATH: sys, PSModulePath: path.join(ps, 'Modules'),
        PSModuleAnalysisCachePath: path.join(cwd, 'cache'), USERPROFILE: process.env.USERPROFILE,
        APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
        HOME: cwd, TEMP: cwd, TMP: cwd, CC16_JOB: JSON.stringify({ parent: process.pid, exe: process.execPath, pin,
          args: [ '-e', code ].map(offline.quoteArg).join(' '), cwd, horizon: 10000, stop, done, locks: [file], dirs: [wrapper] }) };
      const p = spawn(path.join(ps, 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', offline.brokerSource],
        { env, cwd: sys, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      safe = false;
      const closed = new Promise((ok, no) => { p.once('close', ok); p.once('error', no); });
      const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
      try {
        const ready = JSON.parse((await lines.next()).value); assert.equal(ready.job, 'ready', ready.step); assert.notEqual(ready.pid, p.pid);
        p.stdin.write('probe\n');
        assert.deepEqual(JSON.parse((await lines.next()).value), { input: 'probe\n', locked: true, blocked: true, fresh: true, planAbsent: true });
        if (interrupt) fs.writeFileSync(stop, '', { flag: 'wx' });
        p.stdin.end(); assert.equal(await closed, 0);
        assert.deepEqual(JSON.parse(fs.readFileSync(done)), { empty: true, clean: !interrupt });
        assert.equal(fs.readFileSync(file, 'utf8'), 'original'); safe = true;
      } finally {
        if (p.exitCode === null && p.signalCode === null) p.kill();
        await closed; // Closing the supervisor's private job handle also kills its sole child.
        safe = true;
      }
    }
  } finally { if (safe) fs.rmSync(root, { recursive: true }); }
});
