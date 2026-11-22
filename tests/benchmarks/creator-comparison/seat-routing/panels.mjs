import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual as equal } from 'node:util';
import * as routing from './cases.mjs';
import * as confirmation from './confirmation/cases.mjs';
import * as exactRule from './exact-rule/cases.mjs';
import * as description from './description/cases.mjs';
import * as cues from './cues/cases.mjs';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const support = { graderSupportSha256: './confirmation/pack.mjs', commonOracleSha256: './cases.mjs' };
const panels = {
  routing: { prefix: './', cases: routing, arms: ['skillforge-old', 'skillforge-new', 'anthropic-frozen'] },
  confirmation: { prefix: './confirmation/', cases: confirmation, support,
    arms: ['routing-only', 'state-checked', 'anthropic-frozen'] },
  'exact-rule': { prefix: './exact-rule/', cases: exactRule, support,
    arms: ['intent-first', 'exact-rule', 'anthropic-frozen'] },
  description: { prefix: './description/', cases: description, support,
    arms: ['skillforge-description', 'anthropic-description', 'anthropic-frozen'] },
  cues: { prefix: './cues/', cases: cues, support,
    arms: ['skillforge-description', 'cue-description', 'anthropic-description'] },
};

export function loadPanel(name) {
  if (!Object.hasOwn(panels, name)) throw Error(`Choose ${Object.keys(panels).join(', ')}.`);
  const { prefix, cases, arms, support: shared = {} } = panels[name];
  const read = file => readFileSync(new URL(prefix + file, import.meta.url));
  const normalized = bytes => sha(bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'));
  const sourceHash = file => normalized(read(file));
  const bytes = read('protocol.json'), protocol = JSON.parse(bytes), protocolSha256 = sha(bytes);
  const lock = JSON.parse(read('draft-lock.json')), draftLockSha256 = sha(JSON.stringify(lock));
  if (protocol.schema !== 1 || lock.schema !== 1 || lock.protocolSha256 !== protocolSha256 ||
      !equal(Object.keys(lock.digests).sort(), [...arms].sort()) || !Object.values(lock.digests).every(hex) ||
      Object.entries(protocol.originalDrafts).some(([arm, digest]) => lock.digests[arm] !== digest)) {
    throw Error('The protocol and draft lock disagree.');
  }
  if (sourceHash('cases.mjs') !== protocol.graderSha256 || Object.entries(shared).some(([field, file]) =>
      normalized(readFileSync(new URL(file, import.meta.url))) !== protocol[field])) {
    throw Error('The scorer differs from the registered version.');
  }
  const commits = protocol.inputCommitments.cases;
  if (!equal(commits.map(({ id, kind, output, order }) => ({ id, kind, output, order })), cases.schedule()) ||
      commits.some(c => ![c.promptSha256, c.inputSha256, c.keySha256].every(hex))) {
    throw Error('The case commitments differ from the registered schedule.');
  }
  const slots = [...commits.filter(c => c.kind === 'dev-positive'), ...commits.filter(c => c.kind !== 'dev-positive')]
    .flatMap(c => (c.kind === 'dev-positive' ? arms : c.order).map(offering => ({
      slotId: `${c.id}:${offering}`, phase: 'final', host: 'claude', briefId: 'seat-rotation', offering, case: c,
    })));
  if (slots.length !== protocol.maximumSessions.development + protocol.maximumSessions.heldoutTotal ||
      new Set(slots.map(s => s.slotId)).size !== slots.length) throw Error('Unexpected trial count.');
  return { protocol, protocolSha256, lock, draftLockSha256, slots, arms, verify: cases.verify, grade: cases.grade };
}
