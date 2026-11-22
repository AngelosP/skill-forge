// Requires the local-only operator; excluded from checkout test discovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { plan } from './study.mjs';
import { offline } from './execute-study.mjs';

const p = plan(), sha = b => createHash('sha256').update(b).digest('hex');
function scratch(t) {
  const d = path.resolve(`.creator-comparison-test-${randomUUID()}`);
  fs.mkdirSync(d); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d;
}
const file = (name, b) => ({ path: name, sha256: sha(b), bytes: Buffer.byteLength(b) });

test('all six dispositions and the entire candidate tree are required before choosing a fallback', t => {
  const d = scratch(t);
  let changed;
  for (const [i, s] of p.rows.slice(0, 6).entries()) {
    const root = path.join(d, 'drafts', s.briefId, s.offering), c = path.join(root, 'candidate', s.briefId);
    fs.mkdirSync(c, { recursive: true }); fs.writeFileSync(path.join(c, 'SKILL.md'), 'synthetic');
    let row = { slotId: s.slotId, status: 'frozen', candidateDigest: sha(`SKILL.md\0${sha('synthetic')}\n`), elapsedMs: 1, cost: null };
    if (i === 0) row = { ...row, status: 'author-failed', reason: 'invalid-draft', candidateDigest: null };
    if (i === 5) { assert.throws(() => offline.readDrafts(d, p)); changed = path.join(c, 'SKILL.md'); }
    fs.writeFileSync(path.join(root, 'draft-status.json'), JSON.stringify({ schema: 1, planDigest: p.planDigest, rows: [row] }));
  }
  const { drafts, lockDigest } = offline.readDrafts(d, p);
  assert.match(lockDigest, /^[a-f0-9]{64}$/);
  const blocks = offline.allocation(p, drafts.rows, {});
  assert.deepEqual(blocks[0].skip, { status: 'not-started', reason: 'no-candidate' });
  assert.deepEqual(blocks[1], p.design.copilotPreviews[0].anthropicOnly[0]);
  assert.deepEqual(blocks.filter(b => !b.skip).flatMap(b => b.slotIds), p.rows.slice(6)
    .filter(s => s.draftSlot !== drafts.rows[0].slotId).map(s => s.slotId));
  fs.appendFileSync(changed, 'changed'); assert.throws(() => offline.readDrafts(d, p), /frozen draft/);
});

test('saved-output warnings, nested spelling and file bytes control collection, not the native pass bit', t => {
  const trial = scratch(t), input = Buffer.from('{"synthetic":true}\n'), answer = Buffer.from('[1]\r\n');
  const ctx = { input, pins: { fixtureSha256: sha(input) } };
  const r = { deletedFixtureFiles: [], warnings: [], outputs: [
    { ...file('input.json', input), status: 'unchanged', saved: false },
    { ...file('nested/recipe.json', answer), status: 'created', saved: true }] };
  const nested = path.join(trial, 'outputs', 'nested'); fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'recipe.json'), answer);
  const dest = path.join(trial, 'final_recipe-scale-a_copilot_none');
  assert.throws(() => offline.collectNative(trial, { ...r, warnings: ['Could not save an artifact'] }, ctx, dest));
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(offline.collectNative(trial, r, ctx, dest), [file('input.json', input), file('nested/recipe.json', answer)]);
  assert.equal(fs.existsSync(path.join(dest, 'recipe.json')), false);
  fs.writeFileSync(path.join(nested, 'recipe.json'), '[2]'); assert.throws(() => offline.collectNative(trial, r, ctx, dest + '-other'));
});

test('a stale preview cannot claim slots and an ambiguous reservation cannot dispatch again', t => {
  const dir = scratch(t), preview = { planDigest: p.planDigest, slotIds: p.design.copilotPreviews[0].both[1].slotIds };
  fs.writeFileSync(path.join(dir, 'preview.json'), JSON.stringify(preview));
  const pin = sha(JSON.stringify(preview)), reserve = (v, hash) => offline.claimPreview(dir, v, hash, {});
  assert.throws(() => reserve({ ...preview, slotIds: [] }, pin), /exact preview/);
  reserve(preview, pin); // Simulate process loss before the native result is persisted.
  assert.throws(() => reserve(preview, pin), { code: 'EEXIST' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'started.json'))).slotIds, preview.slotIds);
});

test('selection needs a correlated agent event; checkpoints are neither additive nor proof of a bill', () => {
  const s = p.rows[6], md = `candidate.snapshot/${s.briefId}/SKILL.md`;
  const event = { type: 'skill.invoked', id: 'one', data: { name: s.briefId, trigger: 'agent-invoked', path: '<benchmark>/' + md } };
  const r = { activationMode: 'auto', activation: { verdict: 'invoked' }, activationCrossCheck: { agrees: true },
    activatedSkills: [{ eventId: 'one', matchesExpected: true, name: s.briefId, path: md, trigger: 'agent-invoked' }] };
  assert.equal(offline.nativeSelection(r, [event], s), 'selected');
  assert.throws(() => offline.nativeSelection(r, [event], { ...s, draftSlot: null }), /contamination/);
  assert.throws(() => offline.nativeSelection(r, [{ ...event, data: { ...event.data, path: 'elsewhere' } }], s), /contamination/);
  const checkpoint = n => ({ type: 'session.usage_checkpoint', data: { totalNanoAiu: n } });
  const last = { type: 'session.shutdown', data: { totalNanoAiu: 1e9, shutdownType: 'routine' } };
  assert.deepEqual(offline.accounting([checkpoint(5), checkpoint(10)]), { totalNanoAiu: 10, source: 'session.usage_checkpoint', cost: null });
  assert.equal(offline.accounting([checkpoint(5), last]).cost, null);
  assert.equal(offline.accounting([{ type: 'assistant.usage', data: { aiCreditsStatus: 'complete' } }, checkpoint(5), last]).cost, 1);
});

test('unmodified official launcher dry-runs one external synthetic fixture without starting or writing a run', {
  skip: process.platform !== 'win32' || !fs.existsSync('tools/copilot-skill-creator/node_modules/@github/copilot-sdk/package.json')
}, t => {
  const dir = scratch(t), slot = p.rows[7], model = p.design.hosts.copilot.requestedModel;
  const c = { dir, slot, model, ...p.design.copilotPreviews[0].both[1], candidateDir: path.join(dir, slot.briefId),
    suiteFile: path.join(dir, 'suite.json'), out: path.join(dir, 'runs'), sandbox: path.join(dir, 'sandboxes') };
  fs.mkdirSync(c.candidateDir); fs.mkdirSync(path.join(dir, 'fixture'));
  fs.writeFileSync(path.join(c.candidateDir, 'SKILL.md'), '---\nname: recipe-scale\ndescription: Check a simulated case in an offline planning test.\n---\nCount toy objects.\n');
  fs.writeFileSync(path.join(dir, 'fixture', 'input.json'), '{"test":true}\n');
  fs.writeFileSync(c.suiteFile, JSON.stringify(offline.suiteFor(slot, 'Synthetic no-send fixture.')));
  const preview = offline.previewStock(c, p);
  assert.equal(preview.dryRun, true); assert.equal(preview.sessions, 2);
  assert.equal(fs.existsSync(c.out), false); assert.equal(fs.existsSync(c.sandbox), false);
});
