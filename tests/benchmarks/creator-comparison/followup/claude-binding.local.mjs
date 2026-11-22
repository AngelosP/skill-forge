// Requires the local-only planner; excluded from checkout test discovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { offline, runClaudeSlot, runFollowupClaudeSlot } from '../claude-slot.mjs';
import { plan } from './operator.mjs';

test('the fresh operator and transport agree; rehashing a changed native contract cannot authorize it', () => {
  const p = plan(); // In memory only; never archive or open a workspace.
  const checked = offline.verifyFollowupPlan(p, p.planDigest);
  assert.deepEqual(checked.hostBaseline, p.design.hosts.claude);
  for (const [edit, refusal] of [
    [q => { q.inputs['../claude-slot.mjs'] = '0'.repeat(64); }, /public source changed/],
    [q => { q.inputs.commitmentDigest = '0'.repeat(64); }, /commitment changed/],
    [q => { q.design.hosts.claude.permissionMode = 'other'; }, /native settings/],
    [q => { q.design.creators.anthropic.tree = '0'.repeat(40); }, /official creator/],
    [q => { q.rows[6].caseId = 'signal-debounce-dev'; }, /scheduled slots/],
  ]) {
    const q = structuredClone(p);
    edit(q);
    const { schema, inputs, design, rows } = q;
    q.planDigest = createHash('sha256').update(JSON.stringify({ schema, inputs, design, rows })).digest('hex');
    assert.throws(() => offline.verifyFollowupPlan(q, q.planDigest), refusal);
  }
});

test('named dispatchers refuse cross-bindings, unregistered packets and caller-selected policies before spawn', async () => {
  const { planDigest } = plan();
  const input = { planDigest, amendmentSha256: planDigest, slotId: 'draft:signal-debounce:anthropic', authoring: true,
    dryRun: true, prompt: 'not the public author packet', skillName: 'skill-creator', skillDir: 'invalid', workspace: null, recordDir: null };
  for (const [run, args, refusal] of [
    [runClaudeSlot, input, /unrecognized study binding/],
    [runFollowupClaudeSlot, { ...input, amendmentSha256: '0'.repeat(64) }, /unrecognized follow-up binding/],
    [runFollowupClaudeSlot, { ...input, planPath: 'another-plan.json' }, /documented slot data fields/],
    [runFollowupClaudeSlot, input, /no archived bound follow-up plan|does not match the fixed public author packet/],
  ]) {
    const r = await run(args);
    assert.equal(r.status, 'not-started');
    assert.equal(r.cleanup.processStarted, false);
    assert.match(r.missingFact, refusal);
  }
});
