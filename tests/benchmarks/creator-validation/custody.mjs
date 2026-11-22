import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { nativeGuards as g } from '../creator-comparison/claude-native.mjs';
import { generateCases, assertFresh, fingerprintCase } from './cases.mjs';
import { expectedSeats } from './grader.mjs';

const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const messages = Object.freeze({
  'incomplete-layout': 'Unknown or incomplete case format.',
  'invalid-bytes': 'Case preimages must be bytes.',
  'invalid-encoding': 'Invalid case encoding format.',
  'invalid-json': 'Unknown case JSON format.',
  'invalid-commitment': 'Unknown commitment format.',
  'commitment-version': 'Unknown commitment version.',
  'invalid-digest': 'Invalid case digest.',
  'invalid-kind': 'Unknown case kind.',
  'unknown-source': 'Unknown exclusion source.',
  'missing-records': 'Missing exclusion records.',
  'digest-mismatch': 'Case preimage digest mismatch.',
  'payload-format': 'Unknown case payload format.',
  'checkout-overlap': 'Private custody overlaps checkout.',
  'public-directory': 'Public directory guard failed.',
  'private-directory': 'Private directory guard failed.',
  'private-permissions': 'Private permissions guard failed.',
  'io': 'Custody file operation failed.',
  'invalid-pin': 'Invalid committed case pin.',
  'empty-prompt': 'Empty committed prompt.',
  'invalid-input': 'Unknown committed input format.',
  'negative-key': 'New negative key must be null.',
  'independent-grader': 'Independent grader mismatch.',
  'seed-required': 'Private seed required.',
  'exclusion-corpus': 'Load the complete verified exclusion corpus first.',
  'invalid-root': 'Invalid absolute private custody root.',
  'existing-root': 'New root required.',
  'generation': 'Offline case generation failed.',
  'freshness': 'Case freshness verification failed.',
  'unexpected': 'Unexpected custody operation failure.',
});
const systemCodes = new Set(['ENOENT', 'EEXIST', 'EACCES', 'EPERM', 'EIO', 'ENOTDIR', 'EISDIR',
  'ENOSPC', 'EMFILE', 'ENFILE', 'EROFS', 'ELOOP', 'EINVAL', 'ETIMEDOUT']);

// Raw errors can contain private paths or JSON excerpts, including in their
// stack/cause. Preserve only an allowlisted causal code, safe even under inspect().
function safeCause(error) {
  let code = 'unexpected';
  try {
    if (error instanceof CustodyError && Object.hasOwn(messages, error.code)) code = error.code;
    else if (systemCodes.has(error?.code)) code = error.code;
  } catch { /* A foreign error need not expose safe readable properties. */ }
  return Object.freeze({ code, message: 'Underlying custody operation failed.' });
}

export class CustodyError extends Error {
  constructor(code, { cause, sourceId } = {}) {
    const safeCode = Object.hasOwn(messages, code) ? code : 'unexpected';
    super(messages[safeCode], cause === undefined ? undefined : { cause: safeCause(cause) });
    this.name = 'CustodyError';
    this.code = safeCode;
    if (sources.some(source => source.id === sourceId)) this.sourceId = sourceId;
  }
}
function failure(error, code, sourceId) {
  if (error instanceof CustodyError && sourceId === undefined) return error;
  if (error instanceof CustodyError) {
    return new CustodyError(error.code, { sourceId, cause: error.cause });
  }
  return new CustodyError(code, { sourceId, cause: error });
}
function guarded(code, action) {
  try { return action(); } catch (error) { throw failure(error, code); }
}
const need = (ok, code) => { if (!ok) throw new CustodyError(code); };
const files = ['prompt.txt', 'input.json', 'expected.json'];
const loadedCorpora = new WeakMap();
const originals = families => families.flatMap(family => ['dev', 'a', 'b'].map(role => `${family}-${role}`));
const panelIds = count => [...Array.from({ length: count }, (_, i) => `p${i + 1}`), 'dev1'];
const sources = [
  { id: 'creator16-original', public: ['commitment.json'], private: ['my-copilot-config-creator16-7f385ca0', 'holdout'],
    format: 'original', ids: originals(['recipe-scale', 'calendar-conflicts', 'bibliography-index']) },
  { id: 'creator16-followup', public: ['followup', 'commitment.json'], private: ['cc16-followup-7f385ca0', 'custody', 'pack'],
    format: 'original', ids: originals(['signal-debounce', 'seat-rotation', 'folder-rollup']) },
  ...[
    ['routing', [], 'skillforge-claude-routing-7f385ca0-01', 6, true],
    ['confirmation', ['confirmation'], 'skillforge-claude-routing-7f385ca0-02', 6, true],
    ['exact-rule', ['exact-rule'], 'skillforge-claude-exact-rule-01', 8, false],
    ['description', ['description'], 'skillforge-claude-description-01', 8, true],
    ['cues', ['cues'], 'skillforge-claude-cues-01', 8, true],
  ].map(([id, sub, root, count, negatives]) => ({
    id: `creator16-${id}`, public: ['seat-routing', ...sub, 'protocol.json'],
    private: [root, 'custody', 'cases'], format: 'panel',
    ids: [...panelIds(count), ...(negatives ? ['n1', 'n2'] : [])],
  })),
];

function names(actual, expected) {
  need(equal([...actual].sort(), [...expected].sort()), 'incomplete-layout');
}
function decode(bytes) {
  need(Buffer.isBuffer(bytes), 'invalid-bytes');
  return guarded('invalid-encoding', () => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
}
function parse(bytes) {
  return guarded('invalid-json', () => JSON.parse(decode(bytes)));
}
function validatePins(source, commitment) {
  need(commitment && Array.isArray(commitment.cases) &&
    commitment.cases.every(row => row && typeof row === 'object'), 'invalid-commitment');
  need(source.format === 'original' ? commitment.version === 1
    : commitment.version === `seat-routing${source.id === 'creator16-routing' ? '' : '-' + source.id.slice(10)}-v1`,
  'commitment-version');
  names(commitment.cases.map(row => row.id), source.ids);
  for (const row of commitment.cases) {
    const fields = source.format === 'original'
      ? ['promptSha256', 'fixtureSha256', 'answerSha256'] : ['promptSha256', 'inputSha256', 'keySha256'];
    need(fields.every(field => /^[a-f0-9]{64}$/.test(row[field])), 'invalid-digest');
    if (source.format === 'panel') {
      need(row.kind === (row.id === 'dev1' ? 'dev-positive' : row.id.startsWith('n') ? 'negative' : 'positive'),
        'invalid-kind');
    }
  }
}

/**
 * Pure verification seam for offline synthetic tests; never authorizes filesystem I/O.
 * Records are {id, prompt, input, key}, all three preimages Buffers. Original
 * pack keys are JSON arrays, NOT {expected: ...} wrappers. Preserve old negative
 * arrays, including [], exactly; only a negative may have a null key.
 */
export function verifyExclusionSource({ sourceId, commitment, records }) {
  const source = sources.find(row => row.id === sourceId);
  need(source, 'unknown-source');
  validatePins(source, commitment);
  need(Array.isArray(records) && records.every(row => row && typeof row === 'object'), 'missing-records');
  names(records.map(row => row.id), source.ids);
  const cases = commitment.cases.map(pin => {
    const record = records.find(row => row.id === pin.id);
    const hashes = [pin.promptSha256, pin.fixtureSha256 ?? pin.inputSha256, pin.answerSha256 ?? pin.keySha256];
    [record.prompt, record.input, record.key].forEach((bytes, index) => {
      need(Buffer.isBuffer(bytes) && sha(bytes) === hashes[index], 'digest-mismatch');
    });
    const prompt = decode(record.prompt), input = parse(record.input), expected = parse(record.key);
    const kind = source.format === 'original' ? pin.id.endsWith('-dev') ? 'development' : 'positive'
      : pin.kind === 'dev-positive' ? 'development' : pin.kind;
    need(input && typeof input === 'object' && !Array.isArray(input) &&
      (Array.isArray(expected) || (expected === null && kind === 'negative')), 'payload-format');
    const row = { prompt, input, expected, kind };
    guarded('payload-format', () => fingerprintCase(row));
    return row;
  });
  return {
    cases,
    // Fixed UTF-8 JSON.stringify projection in PUBLIC commitment order; never
    // normalize private preimages (not even CRLF/BOM). No source-code rewriting.
    attestation: { sourceId, count: cases.length, digest: sha(Buffer.from(JSON.stringify(commitment.cases.map(pin => ({
      id: pin.id, promptSha256: pin.promptSha256,
      inputSha256: pin.fixtureSha256 ?? pin.inputSha256,
      keySha256: pin.answerSha256 ?? pin.keySha256,
    }))))) },
  };
}

const inside = (a, b) => {
  const relative = path.relative(a, b);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};
function privateDirectory(root, repositoryRoot = checkout) {
  const dir = guarded('private-directory', () => g.directory(root));
  need(!inside(dir, repositoryRoot) && !inside(repositoryRoot, dir) &&
    !inside(dir, checkout) && !inside(checkout, dir), 'checkout-overlap');
  guarded('private-directory', () => g.privateLocation(dir));
  guarded('private-permissions', () => g.requirePrivate(dir));
  return dir;
}
function exactDirectory(dir, expected) {
  const actual = guarded('private-directory', () => g.directory(dir));
  names(guarded('io', () => fs.readdirSync(actual)), expected);
  return actual;
}
function readPrivate(paths) {
  guarded('private-permissions', () => g.requirePrivate(...paths));
  return paths.map(file => guarded('io', () => g.bytes(file, 1024 * 1024)));
}

/**
 * Returns PRIVATE parsed preimages and public digest/count/source-only attestations.
 * sourceDigest hashes the exact public commitment/protocol file bytes, without
 * newline normalization. The corpus digest hashes UTF-8 JSON.stringify of these
 * attestations in the fixed seven-source order above.
 */
export function loadExclusionCorpus({ repositoryRoot, localAppData }) {
  const cases = [], attestations = [];
  for (const source of sources) {
    try {
      const repository = guarded('public-directory', () => g.directory(repositoryRoot));
      const local = guarded('private-directory', () => g.directory(localAppData));
      const publicBytes = guarded('io', () =>
        g.bytes(path.join(repository, 'tests', 'benchmarks', 'creator-comparison', ...source.public), 1024 * 1024));
      const document = parse(publicBytes);
      const commitment = source.format === 'original' ? document : document.inputCommitments;
      validatePins(source, commitment);
      const root = privateDirectory(path.join(local, ...source.private), repository);
      let records;
      if (source.format === 'original') {
        exactDirectory(root, ['development', 'final', 'keys', 'commitment.json']);
        const keys = exactDirectory(path.join(root, 'keys'), source.ids.map(id => id + '.json'));
        for (const split of ['development', 'final']) {
          exactDirectory(path.join(root, split), source.ids.filter(id => id.endsWith('-dev') === (split === 'development')));
        }
        const [marker] = readPrivate([path.join(root, 'commitment.json')]);
        need(equal(parse(marker), commitment), 'digest-mismatch');
        records = commitment.cases.map(({ id }) => {
          const dir = exactDirectory(path.join(root, id.endsWith('-dev') ? 'development' : 'final', id), ['prompt.txt', 'input.json']);
          const [prompt, input, key] = readPrivate([path.join(dir, 'prompt.txt'), path.join(dir, 'input.json'), path.join(keys, id + '.json')]);
          return { id, prompt, input, key };
        });
      } else {
        exactDirectory(root, source.ids);
        records = commitment.cases.map(({ id }) => {
          const dir = exactDirectory(path.join(root, id), files);
          const [prompt, input, key] = readPrivate(files.map(file => path.join(dir, file)));
          return { id, prompt, input, key };
        });
      }
      const verified = verifyExclusionSource({ sourceId: source.id, commitment, records });
      cases.push(...verified.cases);
      attestations.push({ ...verified.attestation, sourceDigest: sha(publicBytes) });
    } catch (error) {
      throw failure(error, 'unexpected', source.id);
    }
  }
  // Prevent callers from substituting a partial or mutated corpus before preparation.
  loadedCorpora.set(cases, { snapshot: JSON.stringify(cases), digest: sha(Buffer.from(JSON.stringify(attestations))) });
  return { cases, attestations };
}

function validNewPin(pin) {
  need(pin && typeof pin.id === 'string' && /^(?:dev1|s[1-3]-(?:p[12]|n1))$/.test(pin.id),
    'invalid-pin');
  names(Object.keys(pin), ['id', 'set', 'kind', 'output', 'promptSha256', 'inputSha256', 'keySha256']);
  const set = pin.id === 'dev1' ? 0 : Number(pin.id[1]);
  const kind = set === 0 ? 'development' : pin.id.includes('-n') ? 'negative' : 'positive';
  const output = kind !== 'negative' || set === 1 ? 'seats.json' : set === 2 ? 'validation.json' : 'namecards.json';
  need(pin.set === set && pin.kind === kind && pin.output === output &&
    ['promptSha256', 'inputSha256', 'keySha256'].every(field => /^[a-f0-9]{64}$/.test(pin[field])), 'invalid-pin');
}

/** Pure exact-byte verification; returned Buffers remain PRIVATE. */
export function verifyCommittedCase(pin, { prompt, input, key }) {
  validNewPin(pin);
  [prompt, input, key].forEach((bytes, index) => {
    need(Buffer.isBuffer(bytes) && sha(bytes) === pin[['promptSha256', 'inputSha256', 'keySha256'][index]],
      'digest-mismatch');
  });
  const fixture = parse(input), expected = parse(key);
  need(decode(prompt).trim(), 'empty-prompt');
  need(fixture && typeof fixture === 'object' && !Array.isArray(fixture), 'invalid-input');
  if (pin.kind === 'negative') need(expected === null, 'negative-key');
  else {
    guarded('independent-grader', () => need(equal(expected, expectedSeats(fixture)), 'independent-grader'));
  }
  return { prompt, input, key };
}

/** Case directory is the pack root, not an individual case folder. */
export function loadCommittedCase(caseDirectory, pin) {
  try {
    validNewPin(pin);
    const root = privateDirectory(caseDirectory);
    const dir = exactDirectory(path.join(root, pin.id), files);
    const [prompt, input, key] = readPrivate(files.map(file => path.join(dir, file)));
    return verifyCommittedCase(pin, { prompt, input, key });
  } catch (error) { throw failure(error, 'unexpected'); }
}

/**
 * Fresh root only. The operator provisions its private parent; this code never
 * changes ACLs or retries/resumes a partial pack. Seed is not persisted.
 */
export function prepareCaseCustody({ root, priorCases, seed }) {
  try {
    need(typeof seed === 'string' && seed.trim(), 'seed-required');
    const corpus = loadedCorpora.get(priorCases);
    need(corpus && corpus.snapshot === JSON.stringify(priorCases), 'exclusion-corpus');
    need(typeof root === 'string' && path.isAbsolute(root), 'invalid-root');
    const leaf = path.basename(root);
    need(/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(leaf) && !/[.]$/.test(leaf) &&
      !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9])(?:\.|$)/i.test(leaf), 'invalid-root');
    const parent = privateDirectory(path.dirname(root));
    const destination = path.join(parent, leaf);
    need(destination === root && !guarded('io', () => fs.lstatSync(destination, { throwIfNoEntry: false })), 'existing-root');
    const cases = guarded('generation', () => generateCases(seed, priorCases));
    guarded('freshness', () => assertFresh(cases, priorCases));
    const records = cases.map(row => {
      const record = { prompt: Buffer.from(row.prompt), input: json(row.input), key: json(row.expected) };
      const pin = { id: row.id, set: row.set, kind: row.kind, output: row.output,
        promptSha256: sha(record.prompt), inputSha256: sha(record.input), keySha256: sha(record.key) };
      verifyCommittedCase(pin, record);
      return { pin, record };
    });
    // All preimages and independent positive/development keys pass before ANY write.
    guarded('io', () => fs.mkdirSync(destination, { mode: 0o700 }));
    privateDirectory(destination);
    for (const { pin, record } of records) {
      const dir = path.join(destination, pin.id);
      guarded('io', () => fs.mkdirSync(dir, { mode: 0o700 }));
      privateDirectory(dir);
      for (const [name, bytes] of [['prompt.txt', record.prompt], ['input.json', record.input], ['expected.json', record.key]]) {
        guarded('io', () => fs.writeFileSync(path.join(dir, name), bytes, { flag: 'wx', mode: 0o600 }));
      }
      loadCommittedCase(destination, pin);
    }
    exactDirectory(destination, records.map(({ pin }) => pin.id));
    return { commitments: records.map(({ pin }) => pin), caseDirectory: destination, corpusDigest: corpus.digest };
  } catch (error) { throw failure(error, 'unexpected'); }
}
