import test from 'node:test';
import assert from 'node:assert/strict';
import { TASKS } from '../delivery/tasks.mjs';
import { authorPrompt } from '../delivery/operator.mjs';
import { authorModelAdapter, brief, wrapped, unwrap, frontmatter, describeDraft, attestActivation, anthropicOutcome, anthropicErrorOutcome,
  skillforgeOutcome, usageUsd, ANTHROPIC_DRAFT, SLASH, NO_COMMANDS } from './authoring.mjs';

test('both creators receive byte-identical briefs; only the documented host wrapper differs', async () => {
  const fresh = (await import('./tasks.mjs')).TASKS;
  for (const t of TASKS) assert.equal(brief(t), authorPrompt(t.id).replace(' One draft only', ` ${NO_COMMANDS} One draft only`), t.id);
  for (const t of [...TASKS, ...fresh]) {
    assert.ok(brief(t).startsWith(`${t.description}\n\n`) && brief(t).includes(NO_COMMANDS), t.id);
    const s = wrapped('skillforge', t), a = wrapped('anthropic', t);
    assert.equal(s, brief(t));
    assert.ok(a.startsWith('/skill-creator '));
    assert.equal(unwrap('anthropic', t.id, a), brief(t));
    assert.equal(unwrap('skillforge', t.id, s), brief(t));
  }
  assert.throws(() => wrapped('other', TASKS[0]), /unknown creator/);
});

test('draft description records frontmatter fields beyond name/description, folders and scripts', () => {
  const md = '---\nname: league-table\ndescription: "Builds standings."\nlicense: MIT\nmetadata:\n  author: x\n---\nBody\n';
  assert.deepEqual(frontmatter(md), { present: true, fields: ['name', 'description', 'license', 'metadata'], name: 'league-table', description: 'Builds standings.' });
  assert.equal(frontmatter('no frontmatter').present, false);
  assert.equal(frontmatter('---\nname: x\ndescription: >\n  folded\n---\n').description, null);
  const files = [{ path: 'SKILL.md', bytes: 10 }, { path: 'scripts/build.py', bytes: 5 }, { path: 'evals/evals.json', bytes: 3 }];
  const d = describeDraft('league-table', files, md);
  assert.deepEqual(d.folders, ['evals', 'scripts']);
  assert.deepEqual(d.scripts, ['scripts/build.py']);
  assert.deepEqual(d.extraFrontmatter, ['license', 'metadata']);
  assert.equal(d.nameMatchesFolder, true); assert.equal(d.bytes, 18); assert.equal(d.hasScripts, true);
});

test('activation is attested by the Skill tool or by the slash injection, never by the prompt alone', () => {
  const u = n => ({ messageBreakdown: { userMessageTokens: n } });
  const slash = attestActivation({ skillToolSelected: false, before: u(88), after: u(88 + SLASH.measuredInjectionTokens + 300), promptBytes: 600 });
  assert.equal(slash.attested, true); assert.equal(slash.via, 'slash');
  const plain = attestActivation({ skillToolSelected: false, before: u(88), after: u(1200), promptBytes: 2000 });
  assert.equal(plain.attested, false); assert.equal(plain.evidenceAvailable, true);
  assert.equal(attestActivation({ skillToolSelected: true, before: null, after: null, promptBytes: 10 }).via, 'skill-tool');
  const none = attestActivation({ skillToolSelected: false, before: u(88), after: null, promptBytes: 10 });
  assert.equal(none.evidenceAvailable, false);
  assert.deepEqual(anthropicOutcome({ hasSkillMd: true, activation: none }), { outcome: 'rejected', reason: 'activation evidence unavailable' });
  assert.equal(anthropicOutcome({ hasSkillMd: true, activation: plain }).reason, 'creator-not-activated');
  assert.equal(anthropicOutcome({ hasSkillMd: false, activation: slash }).reason, 'no-skill-md');
  assert.equal(anthropicOutcome({ hasSkillMd: true, activation: slash }).outcome, 'drafted');
});

test('draft failures are losses; only harness-side rejections are retried', () => {
  const m = 'claude-sonnet-5-5';
  assert.deepEqual(anthropicErrorOutcome({ started: true, guardReason: 'runtime', observed: { init: 'claude-haiku-4-5', assistant: [] }, model: m }), { outcome: 'failed', reason: 'wrong-model' });
  assert.deepEqual(anthropicErrorOutcome({ started: true, guardReason: 'context-guard', observed: { init: m, assistant: [m] }, model: m }), { outcome: 'failed', reason: 'context-guard' });
  assert.equal(anthropicErrorOutcome({ started: true, guardReason: 'timeout', observed: { init: m, assistant: [m] }, model: m }).outcome, 'failed');
  assert.equal(anthropicErrorOutcome({ started: false, guardReason: 'host', observed: {}, model: m }).outcome, 'not-started');
  assert.deepEqual(skillforgeOutcome({ status: 'frozen' }), { outcome: 'frozen', reason: null, retry: false });
  assert.equal(skillforgeOutcome({ status: 'author-failed', reason: 'invalid' }).outcome, 'failed');
  assert.deepEqual(skillforgeOutcome({ status: 'unknown', reason: 'runtime' }), { outcome: 'failed', reason: 'wrong-model', retry: false });
  assert.equal(skillforgeOutcome({ status: 'unknown', reason: 'harness' }).retry, true);
  assert.equal(skillforgeOutcome({ status: 'unknown', reason: 'outside-access', breach: 'outside-write' }).outcome, 'breach');
});

test('Sonnet 5.5 usage pricing and the reservation covering one guarded overrun turn', () => {
  const usd = usageUsd({ input_tokens: 10, output_tokens: 6, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });
  assert.ok(Math.abs(usd - (10 * 2e-6 + 6 * 10e-6)) < 1e-12);
  assert.ok(ANTHROPIC_DRAFT.reserveUsd > ANTHROPIC_DRAFT.budgetUsd);
});

test('author-model adapter: identity when pinned; rewrites the model only when every record names the requested model', () => {
  const rec = 'C:\\r', bytes = new Map(), io = { bytes: f => bytes.get(f) };
  assert.equal(authorModelAdapter('claude-sonnet-5.5', rec).args(['create', '--model', 'claude-sonnet-5.5'])[2], 'claude-sonnet-5.5');
  const ad = authorModelAdapter('claude-haiku-5.5', rec), view = ad.io(io);
  assert.deepEqual(ad.args(['create', '--model', 'claude-sonnet-5.5']), ['create', '--model', 'claude-haiku-5.5']);
  assert.equal(ad.preview({ data: { model: 'claude-haiku-5.5' } }).data.model, 'claude-sonnet-5.5');
  assert.equal(ad.preview({ data: { model: 'gpt-x' } }).data.model, 'gpt-x');
  const usage = m => JSON.stringify({ type: 'assistant.usage', data: { model: m } });
  bytes.set('C:\\r\\a\\session.json', Buffer.from(JSON.stringify({ model: 'claude-haiku-5.5' })));
  bytes.set('C:\\r\\a\\events.jsonl', Buffer.from([usage('claude-haiku-5.5'), usage('claude-haiku-5.5')].join('\n')));
  bytes.set('C:\\r\\b\\events.jsonl', Buffer.from([usage('claude-haiku-5.5'), usage('gpt-x')].join('\n')));
  bytes.set('C:\\elsewhere\\session.json', Buffer.from(JSON.stringify({ model: 'claude-haiku-5.5' })));
  assert.equal(JSON.parse(view.bytes('C:\\r\\a\\session.json')).model, 'claude-sonnet-5.5');
  assert.ok(view.bytes('C:\\r\\a\\events.jsonl').toString().split('\n').filter(Boolean).every(l => JSON.parse(l).data.model === 'claude-sonnet-5.5'));
  assert.ok(view.bytes('C:\\r\\b\\events.jsonl').toString().includes('gpt-x')); // a mixed record passes through for delivery to fail
  assert.equal(JSON.parse(view.bytes('C:\\elsewhere\\session.json')).model, 'claude-haiku-5.5');
  assert.throws(() => ad.args(['create', '--model', 'other']), /model flag/);
});