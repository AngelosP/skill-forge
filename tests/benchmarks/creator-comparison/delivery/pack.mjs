// Private case pack for the delivery rerun. Same custody conventions as ../followup/pack.mjs:
// a fresh private root outside every checkout, cases written first, commitment.json written LAST,
// only commitment.json's SHA-256 is ever published. Never resume or regenerate a partial pack.
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TASKS, TASK_IDS, task, makeCase, outputsFor, promptFor, briefs } from './tasks.mjs';
import { local, privateRoot, bytes, mkdir, put, names, exists } from '../execute-study.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sha = b => createHash('sha256').update(b).digest('hex');
const json = v => JSON.stringify(v, null, 2) + '\n';
const text = b => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
const normalized = name => text(bytes(path.join(here, name), 1024 * 1024)).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
function need(ok, message = 'invalid delivery pack') { if (!ok) throw new Error(message); }

/** The grader pin covers the task oracles and the checker, as normalized source text. */
export function rules() {
  return { briefsSha256: sha(json(briefs())), graderSha256: sha(normalized('tasks.mjs') + '\0' + normalized('checker.mjs')) };
}
const keyOf = c => json({ outputs: c.outputs });

/** Pure: records for every task from one secret seed. */
export function buildRecords(seed, ids = TASK_IDS) {
  return ids.map(id => { const c = makeCase(task(id), seed); return { id, fixture: c.fixture, prompt: c.prompt, key: keyOf(c) }; });
}
/** Re-derive each key from its fixture alone and build the public commitment. */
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
  return { version: 1, study: 'delivery-rerun', ...pins, cases };
}

const caseDir = (root, id) => path.join(root, 'final', id);
const keyFile = (root, id) => path.join(root, 'keys', `${id}.json`);
export function prepare(dir) {
  const root = local(dir), parent = path.dirname(root);
  privateRoot(parent); need(!exists(root), 'pack folder must not exist yet');
  const records = buildRecords(randomBytes(32).toString('hex')), commitment = attest(records); // The seed is never stored.
  mkdir(root); privateRoot(root);
  for (const sub of ['final', 'keys']) mkdir(path.join(root, sub));
  for (const r of records) {
    mkdir(caseDir(root, r.id));
    put(path.join(caseDir(root, r.id), 'input.json'), r.fixture); put(path.join(caseDir(root, r.id), 'prompt.txt'), r.prompt);
    put(keyFile(root, r.id), r.key);
  }
  put(path.join(root, 'commitment.json'), json(commitment));
  return verify(root).commitmentDigest;
}
const same = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
export function verify(dir, expectedDigest = null) {
  const root = local(dir); privateRoot(root);
  need(same(names(root), ['commitment.json', 'final', 'keys']) && same(names(path.join(root, 'final')), TASK_IDS) &&
    same(names(path.join(root, 'keys')), TASK_IDS.map(id => `${id}.json`)), 'unexpected pack layout');
  const published = bytes(path.join(root, 'commitment.json'), 256 * 1024), commitmentDigest = sha(published);
  need(expectedDigest === null || (hex(expectedDigest) && expectedDigest === commitmentDigest), 'pack commitment differs from the expected digest');
  const records = TASK_IDS.map(id => {
    need(same(names(caseDir(root, id)), ['input.json', 'prompt.txt']), 'unexpected case files');
    return { id, fixture: text(bytes(path.join(caseDir(root, id), 'input.json'))), prompt: text(bytes(path.join(caseDir(root, id), 'prompt.txt'))),
      key: text(bytes(keyFile(root, id))) };
  });
  need(Buffer.from(json(attest(records))).equals(published), 'commitment does not match the pack');
  return { commitmentDigest, commitment: JSON.parse(text(published)), records };
}
/** One verified case for the operator: fixture bytes, prompt and oracle outputs. */
export function loadCase(dir, expectedDigest, id) {
  const { records, commitment } = verify(dir, expectedDigest), r = records.find(x => x.id === id);
  return { fixture: Buffer.from(r.fixture), prompt: r.prompt, outputs: JSON.parse(r.key).outputs, pins: commitment.cases.find(c => c.id === id) };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [cmd, dir, digest] = process.argv.slice(2);
    need((cmd === 'prepare' && dir && !digest) || (cmd === 'verify' && dir), 'usage: node pack.mjs prepare DIR | verify DIR [HEX]');
    const out = cmd === 'prepare' ? { commitmentDigest: prepare(dir) } : { commitmentDigest: verify(dir, digest ?? null).commitmentDigest };
    process.stdout.write(json(out));
  } catch { process.stderr.write('Delivery pack refused; private details withheld.\n'); process.exitCode = 1; }
}
