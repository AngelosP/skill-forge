// Thin pack wrapper: the delivery pack's record and attestation logic is bound to the delivery task list,
// so this applies the same steps (one secret seed -> canonical fixture, prompt and oracle key per task,
// key re-derived from the fixture alone) to the head-to-head tasks. Custody (writing the private pack
// folder) is left to the runner.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASKS, TASK_IDS, task, makeCase, outputsFor, promptFor, briefs } from './tasks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sha = b => createHash('sha256').update(b).digest('hex');
const json = v => JSON.stringify(v, null, 2) + '\n';
const source = rel => fs.readFileSync(path.join(here, rel), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
function need(ok, message) { if (!ok) throw new Error(message); }

/** The grader pin covers the task modules (helpers live in tasks-common and delivery) and the reused checker. */
export function rules() {
  return { briefsSha256: sha(json(briefs())),
    graderSha256: sha(['tasks.mjs', 'tasks-common.mjs', 'tasks-hard.mjs', 'tasks-examples.mjs', '../delivery/tasks.mjs', '../delivery/checker.mjs'].map(source).join('\0')) };
}
const keyOf = c => json({ outputs: c.outputs });

export function buildRecords(seed, ids = TASK_IDS) {
  return ids.map(id => { const c = makeCase(task(id), seed); return { id, fixture: c.fixture, prompt: c.prompt, key: keyOf(c) }; });
}
export function attest(records, pins = rules()) {
  need(records.length === TASKS.length && records.every((r, i) => r.id === TASK_IDS[i]), 'wrong case set');
  const cases = records.map(r => {
    const t = task(r.id), input = JSON.parse(r.fixture);
    need(r.fixture === json(input) && r.prompt === promptFor(t, input), 'fixture or prompt not canonical');
    const expected = t.solve(input), outputs = outputsFor(t, input).map(s => ({ ...s, text: expected[s.name] }));
    need(r.key === json({ outputs }), 'key does not match the oracle');
    return { id: r.id, promptSha256: sha(r.prompt), fixtureSha256: sha(r.fixture), answerSha256: sha(r.key) };
  });
  for (const k of ['fixtureSha256', 'answerSha256']) need(new Set(cases.map(c => c[k])).size === cases.length, 'duplicate case');
  return { version: 1, study: 'head-to-head-prototype', ...pins, cases };
}
