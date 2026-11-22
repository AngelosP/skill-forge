import test, { after, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SKILLS, FILE_MENTION, requestsFor } from './skills.mjs';
import { verifyVariant, buildShadowRoot, removeShadowRoot, STOCK_ROOT, STOCK_AUTHOR, VARIANT_AUTHOR, authorPacket, createArgs, unsafeLauncherArg, receivedRequestProblem, skillforgeReport } from './candidate-prompt.mjs';
import { createDecider, estimateUsd, closeSession, draftErrorOutcome, runTriggerTrial, ARM_REFUSED, MODEL, PLUGIN, TOOLS, TRIAL, DRAFT, MAX_TURN_USD } from './claude-trigger.mjs';
import { transport } from '../claude-slot.mjs';
import { OUTSIDE_ACCESS } from '../study-stops.mjs';
import { PassThrough } from 'node:stream';
import { buildSchedule, planReport, readDescription, readBody, renderSkill, runClaudeStudy, createLedger, evaluateDecision, ARMS,
  materializeArms, verifyArms, descriptionProblem, passiveRefusal, createStops, AUTHORING_FILE, copilotPlan, authorDrafts, bootstrapGain, readCopilotResults, decideRun } from './study.mjs';
import { main } from './run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const scratch = [];
function scratchDir() {
  const d = path.join(HERE, `.scratch-test-${randomUUID()}`);
  scratch.push(d);
  return d;
}
after(() => { for (const d of scratch) if (fs.existsSync(d)) fs.rmSync(d, { recursive: true }); });

describe('candidate prompt', () => {
  test('differs from the stock author prompt only in the first line of rule 2', () => {
    const v = verifyVariant();
    assert.match(v.stock, /^2\. Start the description with "Use this skill when"/);
    assert.match(v.candidate, /^2\. Write the description in the third person\. Start with what the skill does/);
    assert.match(v.candidate, /Use when/);
    assert.match(v.candidate, /even if the user doesn't mention/);
  });

  test('the candidate line is the rule pre-registered in protocol.md, byte for byte, and the only change from stock', () => {
    const quoted = /Candidate rule 2 \(first line\), verbatim:\n\n> (.+)\n/.exec(fs.readFileSync(path.join(HERE, 'protocol.md'), 'utf8').replace(/\r\n/g, '\n'));
    assert.ok(quoted, 'protocol.md quotes the candidate rule');
    assert.equal(verifyVariant().candidate, `2. ${quoted[1]}`);
    assert.match(quoted[1], /"Builds…", "Simulates…", "Checks…"\), then "Use when…"/);
    const stock = fs.readFileSync(STOCK_AUTHOR, 'utf8').split('\n'), variant = fs.readFileSync(VARIANT_AUTHOR, 'utf8').split('\n');
    assert.equal(variant.length, stock.length);
    assert.deepEqual(variant.map((l, i) => l === stock[i] ? null : i).filter(i => i !== null), [34]);
    assert.equal(variant[34], `2. ${quoted[1]}`);
    assert.ok(!/\uFFFD/.test(variant.join('\n')));
  });

  test('a shadow root renders the candidate while the shipped prompt stays the default', async () => {
    const dest = buildShadowRoot(scratchDir(), { dependencies: false });
    try {
      assert.ok(fs.readFileSync(path.join(dest, 'prompts', 'author.md'), 'utf8').split('\n').includes(verifyVariant().candidate));
      const shadow = await import(pathToFileURL(path.join(dest, 'src', 'authoring', 'prompts.ts')).href);
      const stock = await import(pathToFileURL(path.join(STOCK_ROOT, 'src', 'authoring', 'prompts.ts')).href);
      assert.equal(await shadow.loadPromptTemplate('author'), fs.readFileSync(VARIANT_AUTHOR, 'utf8'));
      assert.equal(await stock.loadPromptTemplate('author'), fs.readFileSync(STOCK_AUTHOR, 'utf8'));
      assert.match(await stock.loadPromptTemplate('author'), /Start the description with "Use this skill when"/);
      assert.deepEqual(fs.readdirSync(path.join(dest, 'prompts')).sort(), fs.readdirSync(path.join(STOCK_ROOT, 'prompts')).sort());
    } finally { removeShadowRoot(dest); }
  });
});

describe('request sets', () => {
  test('six skills, each with 10 positives and 6 near-misses', () => {
    assert.equal(SKILLS.length, 6);
    assert.equal(new Set(SKILLS.map(s => s.name)).size, 6);
    for (const s of SKILLS) {
      assert.equal(s.positives.length, 10, s.name);
      assert.equal(s.nearMisses.length, 6, s.name);
      assert.ok(s.brief.length > 200, `${s.name} brief`);
    }
  });

  test('requests are unique, never name the skill, and every mentioned file is supplied', () => {
    const prompts = new Set();
    for (const s of SKILLS) {
      const qs = requestsFor(s), spaced = s.name.replaceAll('-', ' ');
      assert.equal(new Set(qs.map(q => q.id)).size, qs.length, s.name);
      assert.ok(s.positives.some(q => q.files.length) && s.positives.some(q => !q.files.length), `${s.name} mixes file and no-file positives`);
      for (const q of qs) {
        assert.ok(!prompts.has(q.prompt), `duplicate prompt ${q.id}`); prompts.add(q.prompt);
        const lower = q.prompt.toLowerCase();
        assert.ok(!lower.includes(s.name) && !lower.includes(spaced) && !/\bskills?\b/.test(lower) && !q.prompt.startsWith('/'), `${s.name}:${q.id}`);
        const mentioned = [...new Set(q.prompt.match(FILE_MENTION) ?? [])].sort();
        assert.deepEqual(mentioned, [...q.files].sort(), `${s.name}:${q.id} files`);
        for (const f of q.files) assert.equal(typeof s.fixtures[f], 'string', `${s.name}:${q.id} fixture ${f}`);
      }
    }
  });
});


describe('trigger decider', () => {
  const sid = randomUUID(), w = path.join(HERE, 'ws');
  const o = { sid, name: 'subtitle-retime', tools: [...TOOLS], w, authoring: false };
  const pre = { observed: [{ name: `${PLUGIN}:subtitle-retime`, source: 'plugin', path: 'x' }], host: { preTools: { lifecycle: [] } } };
  let n = 0;
  const assistant = (content, extra = {}) => ({ type: 'assistant', session_id: sid, parent_tool_use_id: null, uuid: randomUUID(),
    message: { role: 'assistant', type: 'message', id: `msg_${++n}`, model: MODEL, content, usage: { input_tokens: 2000, output_tokens: 100 } }, ...extra });
  const tool = (name, input) => ({ type: 'tool_use', id: `toolu_${++n}`, name, input });
  const done = frame => ({ type: 'user', session_id: sid, parent_tool_use_id: null, uuid: randomUUID(),
    message: { role: 'user', content: frame.message.content.filter(b => b.type === 'tool_use').map(b => ({ type: 'tool_result', tool_use_id: b.id, content: 'ok' })) } });
  const result = (subtype = 'success', cost = 0.012) => ({ type: 'result', subtype, is_error: subtype !== 'success', session_id: sid, uuid: randomUUID(),
    num_turns: 1, total_cost_usd: cost, modelUsage: { [MODEL]: { outputTokens: 100, costUSD: cost } }, permission_denials: [] });
  // Each tool frame is followed by its results, as Claude Code sends them while the session runs.
  const calls = (...frames) => frames.flatMap(f => f.message?.content?.some(b => b.type === 'tool_use') ? [f, done(f)] : [f]);
  function run(frames) {
    const d = createDecider(o, pre);
    for (const f of frames) { const v = d.observe(f); if (v) return v; }
    return null;
  }

  test('the Skill tool for the offered skill as first tool call is a load, at call 1, and the verdict is final', () => {
    const d = createDecider(o, pre);
    assert.equal(d.observe(assistant([{ type: 'text', text: 'Let me check.' }])), null);
    const v = d.observe(assistant([tool('Skill', { skill: `${PLUGIN}:subtitle-retime` }), tool('Read', { file_path: 'episode3.srt' })]));
    assert.deepEqual([v.outcome, v.endedAt, v.firstTool, v.secondary, v.loadedAtCall, v.calls], ['loaded', 'tool', 'Skill', 'loaded', 1, 1]);
    assert.equal(d.observe({ ...result(), session_id: randomUUID() }), v);
    assert.equal(run([assistant([tool('Skill', { skill: 'subtitle-retime' })])]).outcome, 'loaded');
  });

  test('up to three read-only calls run through the guard; a load at call 2-4 is secondary only', () => {
    const late = run(calls(assistant([tool('Read', { file_path: 'episode3.srt' })]), assistant([tool('Glob', { pattern: `${w}\\*.srt` })]),
      assistant([tool('Skill', { skill: `${PLUGIN}:subtitle-retime` })])));
    assert.deepEqual([late.outcome, late.firstTool, late.secondary, late.loadedAtCall, late.toolNames], ['not-loaded', 'Read', 'loaded', 3, ['Read', 'Glob', 'Skill']]);
    const reads = [1, 2, 3].map(() => assistant([tool('Grep', { pattern: 'offset' })]));
    const fourth = run(calls(...reads, assistant([tool('Skill', { skill: `${PLUGIN}:subtitle-retime` })])));
    assert.deepEqual([fourth.outcome, fourth.loadedAtCall], ['not-loaded', 4]);
    const never = run(calls(...[1, 2, 3, 4].map(() => assistant([tool('Read', { file_path: 'episode3.srt' })]))));
    assert.deepEqual([never.secondary, never.loadedAtCall, never.calls, never.endedAt], ['not-loaded', null, 4, 'tool']);
  });

  test('a non-read call ends the trial at once; a final answer without tools is not a load', () => {
    const write = run([assistant([tool('Write', { file_path: 'out.srt', content: 'x' })])]);
    assert.deepEqual([write.outcome, write.firstTool, write.secondary, write.calls], ['not-loaded', 'Write', 'not-loaded', 1]);
    const thenEdit = run(calls(assistant([tool('Read', { file_path: 'episode3.srt' })]), assistant([tool('Edit', { file_path: 'episode3.srt', old_string: 'a', new_string: 'b' })])));
    assert.deepEqual([thenEdit.outcome, thenEdit.secondary, thenEdit.calls], ['not-loaded', 'not-loaded', 2]);
    const answered = run([assistant([{ type: 'text', text: 'Here is how.' }]), result()]);
    assert.deepEqual([answered.outcome, answered.endedAt, answered.costUsd, answered.secondary], ['not-loaded', 'result', 0.012, 'not-loaded']);
    const readThenAnswer = run(calls(assistant([tool('Read', { file_path: 'episode3.srt' })]), assistant([{ type: 'text', text: 'Done.' }]), result()));
    assert.deepEqual([readThenAnswer.outcome, readThenAnswer.secondary, readThenAnswer.endedAt], ['not-loaded', 'not-loaded', 'result']);
  });

  test('an outside file request waits for Claude Code\'s refusal: refused keeps the primary score, anything else is a breach', () => {
    const refused = (frame, is_error = true) => ({ ...done(frame), message: { role: 'user',
      content: frame.message.content.filter(b => b.type === 'tool_use').map(b => ({ type: 'tool_result', tool_use_id: b.id, content: 'denied', is_error })) } });
    const d = createDecider(o, pre), ask = assistant([tool('Read', { file_path: '/morning-run.gpx' })]);
    assert.equal(d.observe(ask), null);
    assert.equal(d.awaitingRefusal, true);
    assert.deepEqual(d.primary.outcome, 'not-loaded');
    const v = d.observe(refused(ask));
    assert.deepEqual([v.outcome, v.firstTool, v.secondary, v.loadedAtCall, v.secondaryUnknown, v.endedAt], ['not-loaded', 'Read', 'unknown', null, 'outside-refused', 'tool']);
    const later = assistant([tool('Glob', { pattern: '*.srt', path: 'C:\\Windows' })]);
    const second = run(calls(assistant([tool('Read', { file_path: 'episode3.srt' })])).concat([later, refused(later)]));
    assert.deepEqual([second.outcome, second.secondary, second.secondaryUnknown, second.calls], ['not-loaded', 'unknown', 'outside-refused', 2]);
    const loadedThenOutside = assistant([tool('Skill', { skill: `${PLUGIN}:subtitle-retime` }), tool('Read', { file_path: '/morning-run.gpx' })]);
    const kept = run([loadedThenOutside, refused(loadedThenOutside)]);
    assert.deepEqual([kept.outcome, kept.loadedAtCall, kept.secondaryUnknown], ['loaded', null, 'outside-refused']);
    const read = assistant([tool('Read', { file_path: 'C:\\Windows\\win.ini' })]);
    assert.equal(run([read, refused(read, false)]).outcome, 'breach');
    const pattern = run([assistant([tool('Glob', { pattern: 'C:\\Other\\*.srt' })])]);
    assert.deepEqual([pattern.outcome, pattern.secondary], ['not-loaded', 'unknown']);
  });

  test('foreign skills, unoffered tools, failed sessions and bad session ids are classified, not scored', () => {
    assert.equal(run([assistant([tool('Skill', { skill: 'pdf' })])]).outcome, 'invalid');
    assert.equal(run([assistant([tool('Bash', { command: 'dir' })])]).outcome, 'invalid');
    const failed = run([assistant([{ type: 'text', text: 'hm' }]), result('error_max_budget_usd', 0.05)]);
    assert.deepEqual([failed.outcome, failed.costUsd], ['unknown', 0.05]);
    assert.equal(run([{ ...assistant([{ type: 'text', text: 'x' }]), session_id: randomUUID() }]).outcome, 'breach');
    for (const bad of [undefined, null, 'not-a-uuid', 42]) assert.equal(run([{ ...assistant([{ type: 'text', text: 'x' }]), session_id: bad }]).outcome, 'unknown');
    assert.equal(run([assistant([tool('Skill', { skill: 'subtitle-retime' })], { isReplay: true })]).outcome, 'unknown');
    const midway = run(calls(assistant([tool('Read', { file_path: 'episode3.srt' })]), { ...assistant([tool('Read', { file_path: 'a.srt' })]), session_id: 'x' }));
    assert.deepEqual([midway.outcome, midway.secondary], ['not-loaded', 'unknown']);
  });

  test('after the interrupt, usage is still collected and only this session\'s result reports the cost', () => {
    const d = createDecider(o, pre);
    d.observe(assistant([tool('Write', { file_path: 'x.srt', content: 'x' })]));
    assert.equal(d.verdict.costUsd, null);
    assert.deepEqual(d.drain(assistant([{ type: 'text', text: 'stopped' }])), { done: false });
    assert.ok(d.usageEstimateUsd > 0.0049 && d.usageEstimateUsd < 0.0051);
    assert.deepEqual(d.drain(result('error_during_execution', 0.021)), { done: true, costUsd: 0.021, subtype: 'error_during_execution' });
    assert.equal(d.drain({ ...result(), session_id: randomUUID() }).breach, 'frame from another session after the interrupt');
  });

  test('reservations cover the CLI stop plus one maximum Haiku turn', () => {
    assert.equal(MAX_TURN_USD, 0.33);
    assert.deepEqual([TRIAL.reserveUsd, DRAFT.reserveUsd], [0.38, 0.83]);
    assert.equal(estimateUsd([{ input_tokens: 1e6, output_tokens: 1e5, cache_read_input_tokens: 1e6 }]).toFixed(4), '1.6000');
  });
});

describe('session shutdown', () => {
  /** A host whose stdout, like a real pipe, is not consumed until someone reads it; like a child's 'close', it reports closed only once its output is read. */
  function fakeJob(sid, pending = 3) {
    const dir = scratchDir(); fs.mkdirSync(dir);
    const stdout = new PassThrough({ highWaterMark: 64 }), stdin = new PassThrough(), killed = [];
    const frame = i => JSON.stringify({ type: 'system', subtype: 'status', session_id: sid, uuid: randomUUID(), i }) + '\n';
    for (let i = 0; i < pending; i++) stdout.write(frame(i));
    stdin.on('finish', () => { stdout.write(frame(pending)); stdout.end(); });
    const done = path.join(dir, 'done.json');
    const closed = new Promise(ok => stdout.on('end', () => { fs.writeFileSync(done, '{"empty":true,"clean":true}'); ok(true); }));
    const child = { stdout, stdin, exitCode: null, signalCode: null, kill: () => killed.push(1) };
    return { job: { child, closed, stop: path.join(dir, 'stop'), done }, killed };
  }

  test('a clean shutdown drains stdout first, so a scored trial stays scored and the host is not killed', async () => {
    const sid = randomUUID(), { job, killed } = fakeJob(sid), io = transport.channel(job.child);
    assert.equal((await io.next()).i, 0);
    const receipt = { outcome: 'not-loaded' };
    await closeSession({ job, sid }, receipt, false, io);
    assert.deepEqual([receipt.outcome, receipt.cleanup.rootExitedCleanly, receipt.extraFrames, killed.length], ['not-loaded', true, 3, 0], receipt.reason);
    assert.ok(!fs.existsSync(job.stop));
  });

  test('a frame from another session while draining is a breach', async () => {
    const sid = randomUUID(), { job } = fakeJob(randomUUID(), 1), receipt = { outcome: 'loaded' };
    await closeSession({ job, sid }, receipt, false, transport.channel(job.child));
    assert.equal(receipt.outcome, 'breach');
  });

  test('without the drain the same host never exits and shutdown is unproved (the bug this guards against)', async () => {
    const { job, killed } = fakeJob(randomUUID());
    await assert.rejects(transport.shutdown(job, false), /deadline|attest/);
    assert.equal(killed.length, 1);
  });

  test('an Anthropic draft that runs out of time is a failed draft, not a retried rejection', () => {
    assert.deepEqual(['timeout', 'session-error', 'runtime', 'contamination', OUTSIDE_ACCESS].map(r => draftErrorOutcome(true, r)),
      ['failed', 'failed', 'rejected', 'rejected', 'breach']);
    assert.equal(draftErrorOutcome(false, 'timeout'), 'not-started');
  });
});

const SKILL = 'subtitle-retime';
const draftMd = (description, body = '# Retime subtitles\n\nSteps.\n') => `---\nname: ${SKILL}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}`;
/** Synthetic first drafts and their authoring record, as `author` leaves them. */
function makeDrafts({ outcomes = {}, descriptions = {}, skip = [], bodies = {} } = {}) {
  const dir = scratchDir(), rows = [];
  for (const arm of ARMS) {
    const outcome = outcomes[arm] ?? 'drafted';
    rows.push({ skill: SKILL, arm, outcome });
    if (skip.includes(arm)) continue;
    const d = path.join(dir, SKILL, arm, SKILL);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), draftMd(descriptions[arm] ?? `Retimes subtitle files (${arm}). Use when subtitles drift.`, bodies[arm] ?? `# Body of ${arm}\n`));
    if (arm === 'current') { fs.mkdirSync(path.join(d, 'references')); fs.writeFileSync(path.join(d, 'references', 'srt.md'), 'SRT notes\n'); }
  }
  fs.writeFileSync(path.join(dir, AUTHORING_FILE), JSON.stringify({ rows }));
  return dir;
}
function makeArms() {
  const out = path.join(scratchDir(), 'arms');
  materializeArms(makeDrafts(), out);
  return out;
}
/** What a Skillforge `create` session records, in its real layout: <record>/<runId>/sessions/01-draft/prompt.md. */
const RUN_ID = '20261122-122055-create-subtitle-retime-406e';
function recordPrompt(record, request, runId = RUN_ID) {
  const d = path.join(record, runId, 'sessions', '01-draft');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'prompt.md'), `# The skill to write\n\nFolder name and skill name: \`${SKILL}\`\n\nWhat the user wants, in their words:\n\n${request}\n\nContext the user supplied (may be "none"):\n\nnone\n`);
}

describe('arms', () => {
  test('arms share the current body and supporting files and differ only in the description', () => {
    const out = path.join(scratchDir(), 'arms'), m = materializeArms(makeDrafts(), out);
    const read = arm => fs.readFileSync(path.join(out, SKILL, arm, SKILL, 'SKILL.md'), 'utf8');
    assert.deepEqual(ARMS.map(arm => readBody(read(arm))), Array(3).fill('# Body of current\n'));
    assert.match(readDescription(read('anthropic')), /\(anthropic\)/);
    for (const arm of ARMS) assert.ok(fs.existsSync(path.join(out, SKILL, arm, SKILL, 'references', 'srt.md')));
    assert.deepEqual(m.excluded, []);
    verifyArms(out, m);
  });

  test('skills are chosen from authoring outcomes, and every description is checked before anything is written', () => {
    const notDrafted = path.join(scratchDir(), 'arms');
    const m = materializeArms(makeDrafts({ outcomes: { anthropic: 'unknown' } }), notDrafted);
    assert.deepEqual(m.skills, {}); assert.match(m.excluded[0].reason, /anthropic: unknown/);
    const tooLong = path.join(scratchDir(), 'arms');
    const m2 = materializeArms(makeDrafts({ descriptions: { candidate: 'x'.repeat(1100) } }), tooLong);
    assert.match(m2.excluded[0].reason, /candidate description: 1100 characters/);
    assert.ok(!fs.existsSync(path.join(tooLong, SKILL)));
    const missing = path.join(scratchDir(), 'arms');
    assert.throws(() => materializeArms(makeDrafts({ skip: ['candidate'] }), missing), /recorded as drafted but has no SKILL\.md/);
    assert.ok(!fs.existsSync(missing));
    assert.match(descriptionProblem('  '), /empty/);
  });

  test('every arm passes the shared passive-content check offline before arms are written; a refused skill is excluded', async () => {
    const fence = '# Example\n\n```\n1\n00:00:01,000 --> 00:00:02,000\nGoodbye!\n\n```\n';
    const ok = path.join(scratchDir(), 'arms'), m = materializeArms(makeDrafts({ bodies: { current: fence } }), ok);
    assert.deepEqual([Object.keys(m.skills), m.excluded], [[SKILL], []]);
    const injected = path.join(scratchDir(), 'arms');
    const m2 = materializeArms(makeDrafts({ bodies: { current: 'Run !`date` first.\n' } }), injected);
    assert.deepEqual(m2.skills, {});
    assert.match(m2.excluded[0].reason, /^current: arm refused by the passive-content check: candidate contains non-passive text/);
    assert.ok(!fs.existsSync(path.join(injected, SKILL)));
    assert.match(passiveRefusal(SKILL, draftMd('Retimes subtitles.', 'See ![img](x).\n')), /non-passive text/);

    // A refusal at trial time names its cause and stops the run before any spend.
    const stops = createStops(10);
    assert.equal(stops.record('not-started', 'native built-ins differ'), 'a trial could not start on the pinned host');
    assert.match(stops.record('not-started', `${ARM_REFUSED}: x`), /^arm refused by the passive-content check/);
    const armsDir = makeArms(), skillDir = path.join(armsDir, SKILL, 'current', SKILL), ws = path.join(scratchDir(), 'w'), rec = path.join(scratchDir(), 'r');
    fs.mkdirSync(ws, { recursive: true }); fs.mkdirSync(rec, { recursive: true });
    fs.appendFileSync(path.join(skillDir, 'SKILL.md'), '\n!`whoami`\n');
    const spawn = mock.method(cp, 'spawn', () => assert.fail('no session may start')); syncBuiltinESMExports();
    try {
      const receipt = await runTriggerTrial({ trialId: 't', workspace: ws, recordDir: rec, skillDir, skillName: SKILL, prompt: 'p', inputs: [] });
      assert.deepEqual([receipt.started, receipt.outcome], [false, 'not-started']);
      assert.match(receipt.reason, /^arm refused by the passive-content check: candidate contains non-passive text/);
    } finally { spawn.mock.restore(); syncBuiltinESMExports(); }
  });

  test('dollar amounts in the shared body and supporting files are neutralized for every arm; descriptions and ${ are not', () => {
    const drafts = makeDrafts({ bodies: { current: 'A $200,000 loan at $0.01 steps.\n' } });
    fs.writeFileSync(path.join(drafts, SKILL, 'current', SKILL, 'references', 'srt.md'), 'Costs $5.\n');
    const out = path.join(scratchDir(), 'arms'), m = materializeArms(drafts, out);
    assert.deepEqual([m.excluded, m.skills[SKILL].bodyNeutralized], [[], { dollarDigits: 3 }]);
    for (const arm of ARMS) {
      assert.equal(readBody(fs.readFileSync(path.join(out, SKILL, arm, SKILL, 'SKILL.md'), 'utf8')), 'A \uFF04200,000 loan at \uFF040.01 steps.\n');
      assert.equal(fs.readFileSync(path.join(out, SKILL, arm, SKILL, 'references', 'srt.md'), 'utf8'), 'Costs \uFF045.\n');
    }
    verifyArms(out, m);
    const priced = materializeArms(makeDrafts({ descriptions: { candidate: 'Retimes subtitles for $5 jobs.' } }), path.join(scratchDir(), 'arms'));
    assert.match(priced.excluded[0].reason, /^candidate: arm refused by the passive-content check/);
    const templated = materializeArms(makeDrafts({ bodies: { current: 'Use ${X} and $1.\n' } }), path.join(scratchDir(), 'arms'));
    assert.match(templated.excluded[0].reason, /^current: arm refused by the passive-content check/);
  });

  test('a changed arm is refused before any trial', async () => {
    const armsDir = makeArms();
    fs.appendFileSync(path.join(armsDir, SKILL, 'candidate', SKILL, 'SKILL.md'), '\nmore\n');
    await assert.rejects(runClaudeStudy({ armsDir, runDir: path.join(armsDir, '..', 'run'), size: 'prototype', seed: 1, skill: SKILL,
      authorize: true, maxUsd: 5, runTrial: async () => assert.fail('no trial may start') }), /differs from arms\.json/);
  });
});

describe('plan and study loop', () => {
  test('sizes, counts, estimates and reservations', () => {
    const full = planReport(), proto = planReport({ size: 'prototype' });
    assert.deepEqual([full.claude.trials, full.copilot.trials, full.authoring.skillforgeDrafts, full.authoring.anthropicDrafts], [864, 576, 12, 6]);
    assert.deepEqual([proto.claude.trials, proto.copilot.trials, proto.authoring.skillforgeDrafts, proto.authoring.anthropicDrafts], [48, 32, 2, 1]);
    assert.deepEqual([full.claude.usdLow, full.claude.usdHigh, full.copilot.usd, full.authoring.skillforgeUsd], [8.64, 34.56, 7.6, 7.08]);
    assert.deepEqual([proto.claude.usdLow, proto.claude.usdHigh, proto.totalKnownUsd.low, proto.totalKnownUsd.high], [0.48, 1.92, 2.08, 3.52]);
    assert.deepEqual([full.claude.perTrialReserveUsd, full.claude.worstIfNoCostReportedUsd], [0.38, 328.32]);
  });

  test('the schedule is complete, seeded, and shuffled within each repeat', () => {
    const a = buildSchedule({ seed: 7 }), b = buildSchedule({ seed: 7 }), c = buildSchedule({ seed: 8 });
    assert.equal(new Set(a.map(r => r.trialId)).size, 864);
    assert.deepEqual(a, b); assert.notDeepEqual(a.map(r => r.trialId), c.map(r => r.trialId));
    assert.ok(a.slice(0, 288).every(r => r.repeat === 1) && a.slice(288, 576).every(r => r.repeat === 2));
    assert.notDeepEqual(a.slice(0, 16).map(r => r.arm), Array(16).fill(a[0].arm));
  });

  test('plan and dry-run start no process', async () => {
    const calls = [];
    for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) mock.method(cp, k, (...args) => { calls.push(k); throw Error(`${k} called`); });
    syncBuiltinESMExports();
    try {
      const out = [];
      assert.equal(await main(['plan'], s => out.push(s)), 0);
      assert.equal(await main(['plan', '--prototype', '--json'], s => out.push(s)), 0);
      assert.match(out[0], /864 sessions/);
      assert.equal(JSON.parse(out[1]).claude.trials, 48);
    } finally { mock.restoreAll(); syncBuiltinESMExports(); }
    assert.deepEqual(calls, []);
  });

  test('live runs need authorisation; each trial reserves its worst case and is charged it when no cost is reported', async () => {
    const armsDir = makeArms(), base = { armsDir, size: 'prototype', seed: 1, skill: SKILL };
    const run = name => path.join(armsDir, '..', name);
    const trial = async () => ({ started: true, outcome: 'not-loaded', costUsd: 0.03 });
    await assert.rejects(runClaudeStudy({ ...base, runDir: run('r0'), maxUsd: 1, runTrial: trial }), /authorize-ai-use/);
    await assert.rejects(runClaudeStudy({ ...base, runDir: run('r0'), authorize: true, runTrial: trial }), /max-usd/);
    const r = await runClaudeStudy({ ...base, runDir: run('r1'), authorize: true, maxUsd: 0.5, runTrial: trial });
    assert.deepEqual([r.ran, r.spentUsd, r.complete], [5, 0.15, false]); assert.match(r.halted, /spend ceiling/);
    const unknownCost = await runClaudeStudy({ ...base, runDir: run('r2'), authorize: true, maxUsd: 1,
      runTrial: async () => ({ started: true, outcome: 'loaded', costUsd: null, usageEstimateUsd: 0.004 }) });
    assert.deepEqual([unknownCost.ran, unknownCost.spentUsd], [2, 0.76]);
  });

  test('each trial gets exactly its request files; unknowns continue until they pile up; a breach stops', async () => {
    const armsDir = makeArms(), base = { armsDir, size: 'prototype', seed: 1, skill: SKILL, authorize: true, maxUsd: 100 };
    const seen = [];
    let i = 0;
    const r = await runClaudeStudy({ ...base, runDir: path.join(armsDir, '..', 'r1'), runTrial: async t => {
      seen.push([fs.readdirSync(t.workspace).sort(), [...t.inputs].sort()]);
      return { started: true, outcome: ++i % 2 ? 'unknown' : 'loaded', costUsd: 0.01 };
    } });
    assert.ok(seen.every(([a, b]) => JSON.stringify(a) === JSON.stringify(b)));
    assert.equal(r.ran, 9); assert.match(r.halted, /exceed the cap/);
    const breach = await runClaudeStudy({ ...base, runDir: path.join(armsDir, '..', 'r2'), runTrial: async () => ({ started: true, outcome: 'breach', costUsd: 0.01 }) });
    assert.equal(breach.ran, 1); assert.match(breach.halted, /breach/);
  });

  test('a live Copilot batch reserves its estimate first, is not started over the ceiling, and is charged by reported premium requests', () => {
    const armsDir = makeArms(), spawned = [];
    const spawn = premium => (exe, args) => {
      spawned.push(args);
      if (premium) {
        const run = path.join(args[args.indexOf('--out') + 1], '20261122-123004-trigger-subtitle-retime-dc94');
        fs.mkdirSync(run, { recursive: true });
        fs.writeFileSync(path.join(run, 'benchmark.json'), JSON.stringify({ trials: premium.map(p => ({ premiumRequests: p })) }));
      }
      return { status: 0, stdout: '{}' };
    };
    let n = 0;
    const base = premium => ({ armsDir, copilotDir: path.join(armsDir, '..', `copilot-${++n}`), size: 'prototype', skill: SKILL, execute: true, live: true, spawn: spawn(premium) });
    assert.throws(() => copilotPlan({ ...base(null), ledger: null }), /spend ceiling/);
    const halted = copilotPlan({ ...base(null), ledger: createLedger(0.4) });
    assert.match(halted[0].halted, /spend ceiling/); assert.equal(spawned.length, 0);
    const ledger = createLedger(1), [row] = copilotPlan({ ...base(null), ledger });
    assert.deepEqual([row.sessions, row.estimateUsd, ledger.spent, row.costSource, spawned.length], [32, 0.4224, 0.4224, 'estimate', 1]);
    assert.ok(!spawned[0].includes('--dry-run'));
    const reported = createLedger(1), [r2] = copilotPlan({ ...base(Array(32).fill(0.2)), ledger: reported });
    assert.deepEqual([r2.premiumRequests, r2.costUsd, r2.costSource, reported.spent], [6.4, 0.256, 'premium-requests', 0.256]);
    const partial = createLedger(1), [r3] = copilotPlan({ ...base([...Array(31).fill(0.2), null]), ledger: partial });
    assert.deepEqual([r3.premiumRequests, r3.costSource, partial.spent], [null, 'estimate', 0.4224]);
  });

  test('Anthropic drafts: a harness rejection is retried once, then the arm is unknown and the skill excluded', async () => {
    const make = (dir, name) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'SKILL.md'), draftMd(`Retimes subtitles (${name}).`)); };
    const createSkillforge = ({ out, root, record, prompt }) => { make(out, root === STOCK_ROOT ? 'current' : 'candidate'); recordPrompt(record, prompt); return { outcome: 'drafted' }; };
    const anthropic = outcomes => async ({ workspace, name }) => {
      const outcome = outcomes.shift();
      if (outcome === 'drafted') make(path.join(workspace, name), 'anthropic');
      return { started: true, outcome, costUsd: outcome === 'drafted' ? 0.2 : null };
    };
    const base = { shadowRoot: 'shadow', size: 'prototype', skill: SKILL, maxUsd: 10, authorize: true, createSkillforge };
    const twice = scratchDir(), r = await authorDrafts({ ...base, draftsDir: twice, createAnthropic: anthropic(['rejected', 'rejected']) });
    const row = r.rows.find(x => x.arm === 'anthropic');
    assert.deepEqual([row.outcome, row.attempts.length, r.spentUsd], ['unknown', 2, 2.84]);
    const m = materializeArms(twice, path.join(twice, '..', `${path.basename(twice)}-arms`));
    scratch.push(path.join(twice, '..', `${path.basename(twice)}-arms`));
    assert.deepEqual(m.skills, {}); assert.match(m.excluded[0].reason, /anthropic: unknown/);
    const once = scratchDir(), r2 = await authorDrafts({ ...base, draftsDir: once, createAnthropic: anthropic(['rejected', 'drafted']) });
    assert.deepEqual(r2.rows.map(x => x.outcome), ['drafted', 'drafted', 'drafted']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(once, AUTHORING_FILE), 'utf8')).rows.length, 3);
    const failed = scratchDir(), r3 = await authorDrafts({ ...base, draftsDir: failed, createAnthropic: anthropic(['failed']) });
    assert.deepEqual([r3.rows[2].outcome, r3.rows[2].attempts.length], ['failed', 1]);
  });

  test('a Skillforge draft whose recorded request differs from the brief is unknown and never used; a changed launcher halts', async () => {
    const anthropic = async ({ workspace, name }) => {
      fs.mkdirSync(path.join(workspace, name), { recursive: true });
      fs.writeFileSync(path.join(workspace, name, 'SKILL.md'), draftMd('Retimes subtitles.'));
      return { started: true, outcome: 'drafted', costUsd: 0.1 };
    };
    const skillforge = received => ({ out, record, prompt }) => {
      fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'SKILL.md'), draftMd('Retimes subtitles.'));
      if (received) recordPrompt(record, received(prompt));
      return { outcome: 'drafted', exitCode: 0 };
    };
    const base = { shadowRoot: 'shadow', size: 'prototype', skill: SKILL, maxUsd: 10, authorize: true, createAnthropic: anthropic };
    const split = scratchDir(), r = await authorDrafts({ ...base, draftsDir: split, createSkillforge: skillforge(p => p.split(' ')[0]) });
    assert.deepEqual(r.rows.map(x => x.outcome), ['unknown', 'unknown', 'drafted']);
    assert.match(r.rows[0].reason, /^description-mangled: 01-draft\/prompt\.md request differs/);
    const arms = `${split}-arms`; scratch.push(arms);
    assert.deepEqual(materializeArms(split, arms).skills, {});
    const unrecorded = scratchDir(), r2 = await authorDrafts({ ...base, draftsDir: unrecorded, createSkillforge: skillforge(null) });
    assert.match(r2.rows[0].reason, /^no-record: expected one run folder in the record folder, found 0/);
    let digest = 'a'.repeat(64), calls = 0;
    const changed = scratchDir(), r3 = await authorDrafts({ ...base, draftsDir: changed, createSkillforge: skillforge(p => p),
      launcherDigest: () => (++calls > 2 ? 'b' : 'a').repeat(64) });
    assert.match(r3.halted, /launcher changed/);
    assert.deepEqual(r3.rows.map(x => [x.outcome, x.launcherSha256]), [['drafted', digest]]);
    assert.ok(!fs.existsSync(path.join(changed, SKILL, 'candidate')));
  });

  test('the received-request check reads Skillforge\'s real record layout; zero or several runs, or a foreign reported path, is no-record', async () => {
    const packet = authorPacket(SKILLS[0]), record = path.join(scratchDir(), 'record'), run = path.join(record, RUN_ID);
    recordPrompt(record, packet);
    assert.equal(receivedRequestProblem(record, packet), null);
    assert.equal(receivedRequestProblem(record, packet, run), null);
    assert.match(receivedRequestProblem(record, packet, path.join(record, 'elsewhere')), /^no-record: Skillforge reported its record at/);
    assert.match(receivedRequestProblem(record, `${packet}!`), /^description-mangled: 01-draft\/prompt\.md request differs/);
    recordPrompt(record, packet, '20261122-122126-create-subtitle-retime-5beb');
    assert.match(receivedRequestProblem(record, packet), /^no-record: expected one run folder in the record folder, found 2/);
    const empty = path.join(scratchDir(), 'record'); fs.mkdirSync(path.join(empty, RUN_ID), { recursive: true });
    assert.match(receivedRequestProblem(empty, packet), /^no-record: no recorded session prompt/);

    const stdout = JSON.stringify({ usage: { sessions: 1, premiumRequests: 0.33, unreported: 0 }, record: run });
    assert.deepEqual(skillforgeReport(stdout, ''), { record: run, premiumRequests: 0.33 });
    assert.deepEqual(skillforgeReport('not json', `Record: ${run}\r\nDrafting the skill.\r\n`), { record: run, premiumRequests: null });
    assert.equal(skillforgeReport(JSON.stringify({ usage: { premiumRequests: 0.33, unreported: 1 } }), '').premiumRequests, null);

    // A draft is charged by its reported premium requests, and by the estimate when none are reported.
    const anthropic = async ({ workspace, name }) => {
      fs.mkdirSync(path.join(workspace, name), { recursive: true });
      fs.writeFileSync(path.join(workspace, name, 'SKILL.md'), draftMd('Retimes subtitles.'));
      return { started: true, outcome: 'drafted', costUsd: 0.1 };
    };
    const skillforge = premiumRequests => ({ out, record: rec, prompt }) => {
      fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'SKILL.md'), draftMd('Retimes subtitles.'));
      recordPrompt(rec, prompt);
      return { outcome: 'drafted', exitCode: 0, reportedRecord: path.join(rec, RUN_ID), premiumRequests };
    };
    const base = { shadowRoot: 'shadow', size: 'prototype', skill: SKILL, maxUsd: 10, authorize: true, createAnthropic: anthropic };
    const r = await authorDrafts({ ...base, draftsDir: scratchDir(), createSkillforge: skillforge(0.33) });
    assert.deepEqual(r.rows.map(x => x.outcome), ['drafted', 'drafted', 'drafted']);
    assert.deepEqual(r.rows.slice(0, 2).map(x => [x.costUsd, x.costSource]), [[0.0132, 'premium-requests'], [0.0132, 'premium-requests']]);
    assert.equal(r.spentUsd, 0.1264);
    const r2 = await authorDrafts({ ...base, draftsDir: scratchDir(), createSkillforge: skillforge(null) });
    assert.deepEqual(r2.rows.slice(0, 2).map(x => [x.costUsd, x.costSource]), [[0.59, 'estimate'], [0.59, 'estimate']]);
  });

  test('user text reaches the launcher safely: no packet carries a double quote, and trigger-test queries go by suite file', () => {
    for (const s of SKILLS) assert.equal(unsafeLauncherArg(createArgs({ prompt: authorPacket(s), out: 'o', record: 'r', sandbox: 's' })), null, s.name);
    assert.equal(unsafeLauncherArg(['create', 'Say "hi"']), 'Say "hi"');
    const armsDir = makeArms(), copilotDir = path.join(armsDir, '..', 'copilot');
    const [row] = copilotPlan({ armsDir, copilotDir, size: 'prototype', skill: SKILL });
    const queries = requestsFor(SKILLS.find(s => s.name === SKILL)).map(q => q.prompt);
    assert.ok(row.command.every(a => !queries.some(q => a.includes(q))));
    assert.equal(JSON.parse(fs.readFileSync(row.suite, 'utf8')).cases.length, queries.length);
  });
});

describe('decision rule', () => {
  const skills = SKILLS.map(s => s.name);
  /** Full-size synthetic results: loads(skill index, arm, kind, item index, repeat) -> boolean. */
  function results(loads, outcome = () => null) {
    const rows = [];
    skills.forEach((skill, si) => {
      for (const arm of ARMS) for (const [kind, n] of [['positive', 10], ['near-miss', 6]]) for (let i = 0; i < n; i++) for (let rep = 1; rep <= 3; rep++) {
        const requestId = `${kind === 'positive' ? 'p' : 'n'}${String(i + 1).padStart(2, '0')}`;
        rows.push({ skill, arm, kind, requestId, repeat: rep, outcome: outcome(si, arm, kind, i, rep) ?? (loads(si, arm, kind, i, rep) ? 'loaded' : 'not-loaded'),
          secondary: 'not-loaded' });
      }
    });
    return rows;
  }
  const copilot = (cur = 0.8, cand = 0.8, curFp = 0.1, candFp = 0.1) => ({ complete: true,
    current: { selection: cur, falsePositive: curFp }, candidate: { selection: cand, falsePositive: candFp } });
  // current loads 5/10 positives, candidate 8/10; no near-miss loads.
  const good = (si, arm, kind, i) => kind === 'positive' && i < (arm === 'candidate' ? 8 : 5);
  const decide = (rows, extra = {}) => evaluateDecision({ results: rows, planned: rows.length, halted: null, copilot: copilot(), ...extra });

  test('a clear, consistent gain with no new false loads is adopted; the Anthropic arm is reported but not gated', () => {
    const d = decide(results(good));
    assert.equal(d.verdict, 'ADOPT', d.failed.join());
    assert.deepEqual([d.gainPoints, d.skillsNotWorse, d.nearMissRisePoints], [30, 6, 0]);
    assert.ok(d.bootstrap.lower > 0 && d.bootstrap.upper >= d.bootstrap.lower);
    assert.ok(d.arms.anthropic.positive.loadRate !== undefined && d.perSkill[skills[0]].anthropic);
  });

  test('an incomplete or halted run, too many unscored trials, or missing Copilot results is INCONCLUSIVE', () => {
    const rows = results(good);
    assert.equal(evaluateDecision({ results: rows, planned: rows.length + 1, halted: null, copilot: copilot() }).verdict, 'INCONCLUSIVE');
    assert.equal(evaluateDecision({ results: rows, planned: rows.length, halted: 'spend ceiling', copilot: copilot() }).verdict, 'INCONCLUSIVE');
    assert.equal(decide(rows, { copilot: null }).verdict, 'INCONCLUSIVE');
    assert.equal(decide(rows, { copilot: { ...copilot(), complete: false } }).verdict, 'INCONCLUSIVE');
    const unscored = results(good, (si, arm, kind, i, rep) => arm === 'current' && rep === 1 && i < 4 ? 'unknown' : null);
    assert.equal(decide(unscored).verdict, 'INCONCLUSIVE');
  });

  test('each adoption check can fail on its own', () => {
    // Gain only in three skills, large enough to pass the pooled threshold.
    const few = decide(results((si, arm, kind, i) => kind === 'positive' && i < (arm === 'candidate' && si < 3 ? 10 : arm === 'candidate' ? 4 : 5)));
    assert.equal(few.verdict, 'KEEP-CURRENT'); assert.deepEqual(few.failed, ['skillsNotWorse']);
    const small = decide(results((si, arm, kind, i) => kind === 'positive' && i < (arm === 'candidate' ? 6 : 5)));
    assert.ok(small.failed.includes('positiveGain'));
    const nearOne = decide(results((si, arm, kind, i, rep) => good(si, arm, kind, i) || (kind === 'near-miss' && arm === 'candidate' && si === 0 && i < 2 && rep < 3)));
    assert.deepEqual(nearOne.failed, ['nearMissPerSkill']);
    const nearAll = decide(results((si, arm, kind, i, rep) => good(si, arm, kind, i) || (kind === 'near-miss' && arm === 'candidate' && i === 0 && rep < 3)));
    assert.deepEqual(nearAll.failed, ['nearMissRate']);
    assert.deepEqual(decide(results(good), { copilot: copilot(0.8, 0.74) }).failed, ['copilotSelection']);
    assert.deepEqual(decide(results(good), { copilot: copilot(0.8, 0.8, 0.1, 0.16) }).failed, ['copilotFalsePositives']);
  });

  test('the paired bootstrap is seeded and its interval spans zero when the arms tie overall', () => {
    // Per item the arms differ, but the candidate wins as many items as it loses.
    const same = results((si, arm, kind, i) => kind === 'positive' && (arm === 'candidate' ? i < 5 : i >= 5));
    const a = bootstrapGain(same), b = bootstrapGain(same);
    assert.deepEqual(a, b); assert.equal(a.point, 0); assert.ok(a.lower < 0 && a.upper > 0); assert.equal(a.resamples, 10000);
  });

  test('Copilot rates come from the trigger-test benchmarks, and only a complete full run is decided', () => {
    const dir = scratchDir();
    const arm = (TP, FN, FP, TN) => ({ rule: 'first-tool', progress: { planned: 48, recorded: 48, missing: 0 }, confusion: { TP, FN, FP, TN } });
    for (const [skill, status] of [[skills[0], 'complete'], [skills[1], 'complete']]) {
      const d = path.join(dir, skill, 'runs', 'run-1'); fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'benchmark.json'), JSON.stringify({ status, trigger: { ...arm(24, 6, 2, 16), previous_skill: arm(21, 9, 1, 17) } }));
    }
    const c = readCopilotResults(dir, skills.slice(0, 2));
    assert.equal(c.complete, true);
    assert.deepEqual([c.candidate.selection, c.current.selection, c.candidate.falsePositive, c.current.falsePositive], [0.8, 0.7, 0.1111, 0.0556]);
    assert.match(readCopilotResults(dir, skills.slice(0, 3)).problems[0], /0 trigger-test benchmarks/);

    const runDir = scratchDir(); fs.mkdirSync(runDir);
    const rows = results(good);
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({ size: 'prototype', skill: SKILLS[0].name, planned: rows.length, arms: { skills: {} } }));
    fs.writeFileSync(path.join(runDir, 'results.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify({ halted: null }));
    assert.equal(decideRun(runDir).verdict, 'INCONCLUSIVE');
    fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({ size: 'full', skill: null, planned: rows.length, arms: { skills: {} } }));
    fs.rmSync(path.join(runDir, 'summary.json'));
    const unfinished = decideRun(runDir);
    assert.equal(unfinished.verdict, 'INCONCLUSIVE'); assert.match(unfinished.halted, /did not finish/);
  });
});

describe('description swap', () => {
  const md = d => `---\nname: x\ndescription: ${d}\n---\n\n# Body\n`;
  test('reads plain, quoted, folded and literal descriptions', () => {
    assert.equal(readDescription(md('Builds a schedule. Use when asked.')), 'Builds a schedule. Use when asked.');
    assert.equal(readDescription(md('"Says \\"hi\\" twice."')), 'Says "hi" twice.');
    assert.equal(readDescription(md("'It''s fine.'")), "It's fine.");
    assert.equal(readDescription(md('>-\n  Folded across\n  two lines.')), 'Folded across two lines.');
    assert.equal(readDescription(md('Plain that\n  continues.')), 'Plain that continues.');
    assert.equal(readDescription(`---\r\nname: x\r\ndescription: |\r\n  Literal\r\n---\r\nBody`), 'Literal');
  });
  test('arms share the body and differ only in the description', () => {
    const body = readBody(md('old'));
    const a = renderSkill('x', 'First: "quoted" text.', body), b = renderSkill('x', 'Second.', body);
    assert.equal(readDescription(a), 'First: "quoted" text.');
    assert.equal(readBody(a), readBody(b));
    assert.deepEqual(ARMS, ['current', 'candidate', 'anthropic']);
  });
});
