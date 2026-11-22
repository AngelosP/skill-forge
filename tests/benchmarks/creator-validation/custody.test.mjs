import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import {
  verifyExclusionSource, verifyCommittedCase, prepareCaseCustody, loadCommittedCase, loadExclusionCorpus, CustodyError,
} from './custody.mjs';
import { assertFresh } from './cases.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = value => Buffer.from(JSON.stringify(value) + '\n');
const families = ['recipe-scale', 'calendar-conflicts', 'bibliography-index'];
function original() {
  const records = families.flatMap(family => ['dev', 'a', 'b'].map(role => ({
    id: `${family}-${role}`, prompt: Buffer.from(`Synthetic ${family} ${role}\n`),
    input: bytes({ generic: `${family}-${role}` }), key: bytes([{ result: `${family}-${role}` }]),
  })));
  return { sourceId: 'creator16-original', records, commitment: { version: 1, cases: records.map(record => ({
    id: record.id, promptSha256: sha(record.prompt), fixtureSha256: sha(record.input), answerSha256: sha(record.key),
  })) } };
}
function panel() {
  const records = [...Array.from({ length: 6 }, (_, i) => `p${i + 1}`), 'n1', 'n2', 'dev1'].map(id => ({
    id, prompt: Buffer.from(`Synthetic diagnostic ${id}\n`), input: bytes({ generic: id }),
    key: bytes(id === 'n1' ? [] : id === 'n2' ? null : [{ result: id }]),
  }));
  return { sourceId: 'creator16-routing', records, commitment: { version: 'seat-routing-v1', cases: records.map(record => ({
    id: record.id, kind: record.id.startsWith('n') ? 'negative' : record.id === 'dev1' ? 'dev-positive' : 'positive',
    promptSha256: sha(record.prompt), inputSha256: sha(record.input), keySha256: sha(record.key),
  })) } };
}
function committed(id = 'dev1') {
  const negative = id.includes('-n');
  const record = {
    prompt: Buffer.from('Synthetic seating task.\n'),
    input: bytes({ guests: ['A', 'B', 'C'], moves: [{ seats: [3, 1, 2], steps: -4 }] }),
    key: bytes(negative ? null : [{ guest: 'A', seat: 3 }, { guest: 'B', seat: 1 }, { guest: 'C', seat: 2 }]),
  };
  const set = id === 'dev1' ? 0 : Number(id[1]);
  const pin = { id, set, kind: set === 0 ? 'development' : negative ? 'negative' : 'positive',
    output: negative && set === 2 ? 'validation.json' : negative && set === 3 ? 'namecards.json' : 'seats.json',
    promptSha256: sha(record.prompt), inputSha256: sha(record.input), keySha256: sha(record.key) };
  return { pin, record };
}

test('original exclusion corpus includes every generic-family case and development key', () => {
  const sample = original(), result = verifyExclusionSource(sample);
  assert.equal(result.cases.length, 9);
  assert.equal(result.cases.filter(row => row.kind === 'development').length, 3);
  assert.deepEqual(result.cases[0].expected, [{ result: 'recipe-scale-dev' }]);
  assert.deepEqual(Object.keys(result.attestation).sort(), ['count', 'digest', 'sourceId']);
  assert.match(result.attestation.digest, /^[a-f0-9]{64}$/);
  const reversed = { ...sample, records: [...sample.records].reverse() };
  assert.deepEqual(verifyExclusionSource(reversed), result);
  assert.throws(() => assertFresh([result.cases[0]], result.cases), /duplicate/);
});

test('historical negative array values and nulls are preserved rather than normalized', () => {
  const sample = panel();
  let result = verifyExclusionSource(sample);
  assert.deepEqual(result.cases[6].expected, []);
  assert.equal(result.cases[7].expected, null);
  sample.records[6].key = bytes([{ unchanged: true }]);
  sample.commitment.cases[6].keySha256 = sha(sample.records[6].key);
  result = verifyExclusionSource(sample);
  assert.deepEqual(result.cases[6].expected, [{ unchanged: true }]);
  assert.throws(() => assertFresh([{ ...result.cases[6], prompt: 'A different prompt', input: { other: true } }], result.cases),
    /duplicate expected/);
});

test('each diagnostic panel requires its entire registered ID set, including development', () => {
  for (const [suffix, count, negatives] of [
    ['routing', 6, true], ['confirmation', 6, true], ['exact-rule', 8, false],
    ['description', 8, true], ['cues', 8, true],
  ]) {
    const sample = panel();
    sample.sourceId = `creator16-${suffix}`;
    sample.commitment.version = `seat-routing${suffix === 'routing' ? '' : '-' + suffix}-v1`;
    if (count === 8) {
      for (const id of ['p7', 'p8']) {
        const record = { ...sample.records[0], id, prompt: Buffer.from(`Synthetic ${suffix} ${id}\n`) };
        sample.records.push(record);
        sample.commitment.cases.push({ ...sample.commitment.cases[0], id, promptSha256: sha(record.prompt) });
      }
    }
    if (!negatives) {
      sample.records = sample.records.filter(row => !row.id.startsWith('n'));
      sample.commitment.cases = sample.commitment.cases.filter(row => !row.id.startsWith('n'));
    }
    assert.equal(verifyExclusionSource(sample).cases.length, count + 1 + (negatives ? 2 : 0));
    sample.records = sample.records.filter(row => row.id !== 'dev1');
    sample.commitment.cases = sample.commitment.cases.filter(row => row.id !== 'dev1');
    assert.throws(() => verifyExclusionSource(sample), /incomplete/);
  }
});

test('exclusion verification refuses missing, extra, duplicate and unknown sources or cases', () => {
  for (const mutate of [
    s => { s.records.pop(); },
    s => { s.records.push(s.records[0]); },
    s => { s.commitment.cases.pop(); s.records.pop(); },
    s => { s.commitment.cases[0].id = '../escape'; },
    s => { s.records[0].id = s.records[1].id; },
    s => { s.commitment.version = 2; },
    s => { s.sourceId = 'unregistered'; },
  ]) {
    const sample = original(); mutate(sample);
    assert.throws(() => verifyExclusionSource(sample));
  }
});

test('each exact private preimage digest is checked, including development cases and whitespace', () => {
  for (const field of ['prompt', 'input', 'key']) {
    const sample = original();
    sample.records[0][field] = Buffer.concat([sample.records[0][field], Buffer.from(' ')]);
    assert.throws(() => verifyExclusionSource(sample), /digest mismatch/);
  }
  const sample = original();
  sample.records[0].prompt = Buffer.from(sample.records[0].prompt.toString().replace('\n', '\r\n'));
  assert.throws(() => verifyExclusionSource(sample), /digest mismatch/);
});

test('unknown key wrappers, positive null, malformed JSON and encoding fail without echoing payload', () => {
  for (const key of [bytes({ expected: [] }), bytes(null), Buffer.from('PRIVATE_SYNTHETIC_INVALID'), Buffer.from([0xff])]) {
    const sample = original();
    sample.records[0].key = key;
    sample.commitment.cases[0].answerSha256 = sha(key);
    assert.throws(() => verifyExclusionSource(sample), error =>
      /format/.test(error.message) && !error.message.includes('PRIVATE_SYNTHETIC_INVALID'));
  }
});

test('new committed development and positive bytes pass independent signed-circle grading', () => {
  for (const id of ['dev1', 's1-p1', 's3-p2']) {
    const { pin, record } = committed(id);
    assert.deepEqual(verifyCommittedCase(pin, record), record);
    const wrong = bytes([{ guest: 'A', seat: 1 }, { guest: 'B', seat: 3 }, { guest: 'C', seat: 2 }]);
    assert.throws(() => verifyCommittedCase({ ...pin, keySha256: sha(wrong) }, { ...record, key: wrong }),
      /Independent grader mismatch/);
  }
});

test('new negative keys must be canonical null, not the historical array format', () => {
  for (const id of ['s1-n1', 's2-n1', 's3-n1']) {
    const { pin, record } = committed(id);
    verifyCommittedCase(pin, record);
    const key = bytes([]);
    assert.throws(() => verifyCommittedCase({ ...pin, keySha256: sha(key) }, { ...record, key }), /must be null/);
    const input = bytes(null);
    assert.throws(() => verifyCommittedCase({ ...pin, inputSha256: sha(input) }, { ...record, input }), /input format/);
  }
});

test('committed reader rejects changed bytes and metadata injection', () => {
  const { pin, record } = committed();
  for (const field of ['prompt', 'input', 'key']) {
    assert.throws(() => verifyCommittedCase(pin, { ...record, [field]: Buffer.from('changed') }), /digest mismatch/);
  }
  for (const changed of [
    { ...pin, id: '../escape' }, { ...pin, set: 1 }, { ...pin, kind: 'negative' },
    { ...pin, output: '..\\seats.json' }, { ...pin, seed: 'not-public' },
  ]) assert.throws(() => verifyCommittedCase(changed, record));
});

test('production preparation requires the complete unchanged loader-issued corpus before any I/O', () => {
  assert.throws(() => prepareCaseCustody({ root: 'synthetic-not-a-path', priorCases: [], seed: 'synthetic' }),
    { code: 'exclusion-corpus' });
  assert.throws(() => prepareCaseCustody({ root: 'synthetic-not-a-path', priorCases: original().records }),
    { code: 'seed-required' });
  assert.throws(() => loadCommittedCase('synthetic-not-a-path', { id: '../escape' }), { code: 'invalid-pin' });
});

test('safe failure codes distinguish layout, digest, key format and independent grading', () => {
  const missing = original();
  missing.records.pop();
  assert.throws(() => verifyExclusionSource(missing), { code: 'incomplete-layout' });
  const changed = original();
  changed.records[0].key = bytes([]);
  assert.throws(() => verifyExclusionSource(changed), { code: 'digest-mismatch' });
  changed.commitment.cases[0].answerSha256 = sha(changed.records[0].key = bytes({ expected: [] }));
  assert.throws(() => verifyExclusionSource(changed), { code: 'payload-format' });
  const { pin, record } = committed();
  const key = bytes([]);
  assert.throws(() => verifyCommittedCase({ ...pin, keySha256: sha(key) }, { ...record, key }),
    { code: 'independent-grader' });
});

test('root wrappers retain the failed guard and attach only fixed source identifiers', () => {
  assert.throws(() => prepareCaseCustody({ root: 'synthetic-not-a-path', priorCases: [] }), { code: 'seed-required' });
  assert.throws(() => prepareCaseCustody({ root: 'synthetic-not-a-path', priorCases: [], seed: 'synthetic' }),
    { code: 'exclusion-corpus' });
  assert.throws(() => loadCommittedCase('synthetic-not-a-path', { id: '../escape' }), { code: 'invalid-pin' });
  assert.throws(() => loadCommittedCase('synthetic-not-a-path', committed().pin), { code: 'private-directory' });
  assert.throws(() => loadExclusionCorpus({ repositoryRoot: 'synthetic-not-a-path', localAppData: 'synthetic-not-a-path' }),
    { code: 'public-directory', sourceId: 'creator16-original' });
});

test('I/O classification retains only safe causal codes under serialization and inspection', () => {
  const sensitive = 'SYNTHETIC_PRIVATE_SENTINEL';
  const cause = Object.assign(new Error(sensitive, { cause: new Error(sensitive) }), {
    code: 'EACCES', path: sensitive, syscall: sensitive,
  });
  const error = new CustodyError('io', { cause, sourceId: sensitive });
  assert.equal(error.code, 'io');
  assert.equal(error.cause.code, 'EACCES');
  assert.equal(Object.hasOwn(error, 'sourceId'), false);
  for (const rendered of [String(error), JSON.stringify(error), inspect(error, { depth: null })]) {
    assert.equal(rendered.includes(sensitive), false);
  }
  const unknown = new CustodyError(sensitive, { cause: { code: sensitive, message: sensitive } });
  assert.equal(unknown.code, 'unexpected');
  assert.equal(unknown.cause.code, 'unexpected');
  assert.equal(inspect(unknown, { depth: null }).includes(sensitive), false);
});
