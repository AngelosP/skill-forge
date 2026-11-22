import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runSeatRoutingSlot } from '../claude-slot.mjs';
import { loadPanel } from './panels.mjs';
import { OUTSIDE_ACCESS, UNATTRIBUTABLE, sessionDisposition, unknownSessionTally } from '../study-stops.mjs';

const cli = fileURLToPath(new URL('./run.mjs', import.meta.url));
const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

test('every published panel can be planned without supplying private data', () => {
  for (const [name, prefix] of [['routing', './'], ['confirmation', './confirmation/'], ['exact-rule', './exact-rule/'], ['cues', './cues/']]) {
    const result = invoke('plan', name);
    assert.equal(result.status, 0, result.stderr);
    const plan = JSON.parse(result.stdout);
    const saved = JSON.parse(readFileSync(new URL(prefix + 'receipts.json', import.meta.url)));
    const recorded = saved.rows.map(r => `${r.case}:${r.arm}`);
    assert.equal(plan.protocolSha256, saved.protocolSha256);
    assert.equal(plan.draftLockSha256, saved.draftLockSha256);
    assert.equal(plan.maximumSessions, recorded.length);
    assert.ok(plan.order.slice(0, 3).every(s => s.startsWith('dev1:')));
    assert.deepEqual(plan.order.slice(3), recorded.filter(s => !s.startsWith('dev1:')));
  }
});

test('the stopped description panel binds its committed lock and executed only planned leading slots', () => {
  const result = invoke('plan', 'description');
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  const stopped = JSON.parse(readFileSync(new URL('./description/stopped-runs.json', import.meta.url)));
  const lock = readFileSync(new URL('./description/draft-lock.json', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const sha = text => createHash('sha256').update(text).digest('hex');
  assert.equal(stopped.protocolSha256, plan.protocolSha256);
  // Stopped records hash the lock file; the planner hashes compact JSON of the same lock.
  assert.equal(stopped.draftLockSha256, sha(lock));
  assert.equal(plan.draftLockSha256, sha(JSON.stringify(JSON.parse(lock))));
  assert.equal(stopped.runs.length, 2);
  for (const run of stopped.runs) {
    const executed = plan.order.slice(0, run.rows.length);
    assert.ok(run.rows.length < plan.maximumSessions);
    assert.deepEqual(run.rows.map(r => `${r.case}:${r.arm}`).sort(), [...executed].sort());
    assert.equal(run.haltedAt, executed.at(-1));
  }
});

test('omitting spending authorization stops before validating any private roots', () => {
  const result = invoke('run', 'routing', 'unused-pack', 'unused-skills', 'unused-run');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage:.*--authorize-ai-use/);
  assert.equal(result.stdout, '');
});

test('the native entry point refuses substituted prompts, cases or drafts before spawn', async () => {
  const panel = loadPanel('routing'), slot = panel.slots[0];
  const options = { workspace: null, recordDir: null, skillDir: 'unused', skillName: 'seat-rotation',
    prompt: 'not the committed prompt', authoring: false, dryRun: false,
    planDigest: panel.protocolSha256, amendmentSha256: panel.draftLockSha256, slotId: slot.slotId,
    candidateDigest: panel.lock.digests[slot.offering], fixtureSha256: slot.case.inputSha256 };
  for (const [patch, why] of [
    [{}, /prompt or fixture/],
    [{ slotId: 'dev1:unplanned-arm' }, /scheduled Claude command/],
    [{ candidateDigest: '1'.repeat(64) }, /draft differ/],
    [{ amendmentSha256: '1'.repeat(64) }, /not a registered seat-rotation trial/],
  ]) {
    const result = await runSeatRoutingSlot('routing', { ...options, ...patch });
    assert.equal(result.status, 'not-started');
    assert.equal(result.cleanup.processStarted, false);
    assert.match(result.missingFact, why);
  }
});

test('a seat-routing panel stops only on a breach or too many unknown sessions, never on a refused outside request', () => {
  const ended = (reason, more = {}) => ({ started: true, status: reason ? 'infra-invalid' : 'completed', reason,
    cleanup: { descendantsAbsent: true }, observations: { outputLimitHits: 0, outsideRequestRefused: 0 }, ...more });
  const refused = sessionDisposition(ended(null, { observations: { outputLimitHits: 1, outsideRequestRefused: 1 } }));
  assert.deepEqual(refused, { kind: 'session', observations: { outputLimitHits: 1, outsideRequestRefused: 1 } });
  assert.equal(sessionDisposition(ended(OUTSIDE_ACCESS, { missingFact: 'not refused' })).kind, 'stop');
  assert.equal(sessionDisposition(ended(UNATTRIBUTABLE, { cleanup: { descendantsAbsent: null } })).kind, 'stop');
  assert.equal(sessionDisposition(ended('session-error')).kind, 'session');
  const unknown = sessionDisposition(ended(UNATTRIBUTABLE, { unattributable: { check: 'foreign, replayed or synthetic study event' } }));
  assert.equal(unknown.kind, 'unknown');
  // 12 planned sessions: the cap is 2; 40 planned: 10% (4).
  for (const [planned, allowed] of [[12, 2], [40, 4]]) {
    const tally = unknownSessionTally(planned);
    for (let i = 0; i < allowed; i++) tally.record(unknown);
    tally.record(refused);
    assert.throws(() => tally.record(unknown), /unknown sessions exceed the cap/);
  }
});