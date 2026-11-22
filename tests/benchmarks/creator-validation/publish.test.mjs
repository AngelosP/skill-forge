import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { analyze } from './analysis.mjs';
import { analysisOptions, analysisRow, canonical, caseRows, createRegistration, digest, manifestDigest, SOURCE_FILES } from './protocol.mjs';
import { exportRun, replay } from './publish.mjs';

const h = c => c.repeat(64);
const user = os.userInfo().username;

function registration(briefSha256 = h('1')) {
  const creator = (revision, tree, entry) => {
    const files = { [entry]: h('c') };
    return { revision, tree, files, snapshotSha256: manifestDigest(files) };
  };
  return createRegistration({
    sources: Object.fromEntries(SOURCE_FILES.map(file => [file, h('a')])),
    creators: {
      baseline: creator('d7be635e127c44d7399ff74b1a08f0c1884b27d2', '5e520992d6d4410a9b8c998842a6edc65865805f', 'dist/cli/index.js'),
      candidate: creator('83885b36a09b91333296129064a0cc1a8fae8c03', '0ec51be513be94b8e0494e376649b54607ff38ac', 'dist/cli/index.js'),
      anthropic: creator('2dd6bcc0a4733ede749ff44362114a650b66c33a', '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8', 'SKILL.md'),
    },
    tooling: { nodeVersion: 'v26.13.1', nodeSha256: h('d'), sdkVersion: '1.0.34', runtimeVersion: '1.0.112',
      runtimeSha256: h('e'), dependencies: { baseline: { 'x/index.js': h('f') }, candidate: { 'x/index.js': h('f') } } },
    briefSha256, exclusionDigest: h('2'), calibrationDigest: h('3'),
    cases: caseRows().map(row => ({ ...row, promptSha256: h('4'), inputSha256: h('5'), keySha256: h('6'),
      output: 'seats.json' })),
  });
}

// A complete synthetic run in the runner's report shape, with real analysisRow
// rows and planted private fields the exporter must never copy.
function privateRun(reg) {
  const kinds = new Map(caseRows().map(row => [row.id, row.kind]));
  const lockDigest = h('7');
  const unknownAt = reg.slots.findIndex(s => s.phase === 'final') + 10, contaminatedAt = reg.slots.length - 1;
  const receipts = reg.slots.map((slot, i) => {
    const copilot = slot.phase === 'author' && slot.arm !== 'anthropic';
    const failed = [unknownAt, contaminatedAt].includes(i);
    const result = failed ? { status: 'infra-invalid', selection: null, correct: null, nativeApiEstimate: 0.05 } :
      { status: 'graded', selection: slot.phase === 'author' ? null : slot.arm === 'none' ? 'not-loaded' : 'loaded',
        correct: kinds.get(slot.caseId) === 'negative' ? null : (slot.phase === 'author' || (i * 7) % 3 !== 0),
        ...(copilot ? { premiumRequests: 1 } : { nativeApiEstimate: 0.05 }) };
    return { schema: 1, registrationDigest: reg.registrationDigest, slotId: slot.slotId, sequence: slot.sequence,
      lockDigest: slot.phase === 'author' ? null : lockDigest, candidateDigest: slot.arm === 'none' ? null : h('8'),
      terminalReason: i === unknownAt ? 'collection-or-grader-unverified' : i === contaminatedAt ? 'binding-changed' :
        copilot ? 'cli-exit-0' : 'completed',
      // postNativeCheck keeps the native label beneath its own override.
      nativeTerminalReason: copilot ? null : i === contaminatedAt ? 'collection' : 'completed',
      stopReason: i === contaminatedAt ? 'custody' : null, contamination: i === contaminatedAt,
      infrastructureUnknown: i === unknownAt, started: true, shutdownProven: i !== contaminatedAt,
      command: copilot ? null : { maxUsd: 2, seconds: slot.phase === 'author' ? 900 : 600 },
      runnerMaxStallMs: i % 2 ? 12 : null,
      row: { ...analysisRow(slot, result), workspace: `C:\\Users\\${user}\\private\\${slot.slotId}` },
      stdout: `RAW STDOUT session ${randomUUID()}`, native: { sessionId: randomUUID(), account: user } };
  });
  const base = { schema: 1, registrationDigest: reg.registrationDigest, lockDigest, stopped: true, stopReason: 'custody',
    contamination: true, contaminationCount: 1, infrastructureUnknown: true, infrastructureUnknownCount: 1 };
  const rows = receipts.map(r => {
    const { workspace, ...row } = r.row;
    return row;
  });
  const report = analyze(rows, analysisOptions(reg, base));
  const body = { schema: 1, registrationDigest: reg.registrationDigest,
    slotIds: reg.slots.filter(s => s.phase === 'final').slice(0, 3).map(s => s.slotId), concurrency: 3,
    proved: true, reason: null, effectiveLimit: 3, checks: { zeroGeneration: true, disjointWorkspaces: true,
      disjointRecords: true, disjointRuntimeHomes: true, attestedCatalogs: true },
    previewDigests: [h('9'), h('a'), h('b')] };
  const proof = { ...body, proofDigest: digest(body) };
  return { ...base, concurrencyProofDigest: proof.proofDigest, executionConcurrencyLimit: 3, credits: 'not independently counted',
    concurrency: 3, runnerMaxStallMs: 12, inventory: [{ path: `C:\\Users\\${user}\\seats.json` }],
    operatorRoot: `\\\\host\\${user}`, receipts, report, proof };
}

const REG = registration(), RUN = privateRun(REG);
function incomplete(report) {
  const { report: analysis, ...rest } = report;
  const receipts = rest.receipts.slice(0, 100), count = key => receipts.filter(r => r[key]).length;
  return { ...rest, stopped: true, stopReason: 'persistence-or-report-failure', receipts,
    contamination: count('contamination') > 0, contaminationCount: count('contamination'),
    infrastructureUnknown: count('infrastructureUnknown') > 0, infrastructureUnknownCount: count('infrastructureUnknown') };
}

function fixture(t, { patch = r => r, proofPatch = p => p, form = 'report', proofFile = 'valid' } = {}) {
  const parent = path.join(os.tmpdir(), `cv-publish-${randomUUID()}`), runRoot = path.join(parent, 'run');
  fs.mkdirSync(runRoot, { recursive: true });
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { proof, ...report } = structuredClone(RUN);
  const name = form === 'report' ? 'report.json' : 'stopped-incomplete.json';
  fs.writeFileSync(path.join(runRoot, name), canonical(patch(form === 'report' ? report : incomplete(report))));
  fs.writeFileSync(path.join(runRoot, 'registration.json'), canonical(REG));
  if (proofFile === 'valid') fs.writeFileSync(path.join(runRoot, 'concurrency-proof.json'), canonical(proofPatch(proof)));
  if (proofFile === 'truncated') fs.writeFileSync(path.join(runRoot, 'concurrency-proof.json'), '{"schema": 1, "slot');
  return { parent, runRoot, out: path.join(parent, 'results') };
}
const run = (f, extra = {}) => exportRun({ runRoot: f.runRoot, out: f.out, registration: REG, ...extra });
const read = (f, name) => JSON.parse(fs.readFileSync(path.join(f.out, name), 'utf8'));
function rewrite(f, name, edit) {
  const value = read(f, name);
  edit(value);
  fs.writeFileSync(path.join(f.out, name), canonical(value));
}

test('export picks only allowlisted fields and its output replays exactly', t => {
  const f = fixture(t);
  const result = run(f);
  assert.equal(result.receipts, 364);
  assert.equal(result.proof, true);
  const text = fs.readFileSync(path.join(f.out, 'report.json'), 'utf8') +
    fs.readFileSync(path.join(f.out, 'concurrency-proof.json'), 'utf8');
  assert.ok(!text.includes('\r'));
  for (const planted of ['stdout', 'RAW STDOUT', '"native"', 'inventory', 'operatorRoot', 'workspace', 'sessionId', 'C:\\\\', user]) {
    assert.ok(!text.includes(planted), `published output contains ${planted}`);
  }
  const published = read(f, 'report.json'), proof = read(f, 'concurrency-proof.json');
  assert.deepEqual([published.contaminationCount, published.infrastructureUnknownCount, published.stopReason],
    [1, 1, 'custody']);
  const bound = published.receipts.at(-1);
  assert.deepEqual([bound.terminalReason, bound.nativeTerminalReason, bound.contamination, bound.stopReason],
    ['binding-changed', 'collection', true, 'custody']);
  assert.deepEqual(Object.keys(published.receipts[1]), ['slotId', 'sequence', 'lockDigest', 'candidateDigest',
    'terminalReason', 'nativeTerminalReason', 'stopReason', 'contamination', 'infrastructureUnknown', 'started',
    'shutdownProven', 'command', 'runnerMaxStallMs', 'row']);
  assert.deepEqual(Object.keys(published.receipts[0].row),
    ['slotId', 'phase', 'arm', 'draft', 'set', 'caseId', 'repeat', 'status', 'correct', 'selection', 'cost']);
  const { proofDigest, ...body } = proof;
  assert.equal(Object.keys(proof)[0], 'schema');
  assert.equal(digest(body), proofDigest);
  assert.equal(replay({ dir: f.out, registration: REG }).ok, true);
});

test('an ineligible screen replays with the exact verdictReason analysis produces', t => {
  const f = fixture(t);
  run(f);
  const published = read(f, 'report.json');
  const { stopped, contamination, infrastructureUnknown } = published;
  const expected = analyze(published.receipts.map(r => r.row),
    analysisOptions(REG, { stopped, contamination, infrastructureUnknown }));
  assert.match(expected.verdictReason, /^Not eligible: .+\.$/);
  assert.equal(published.report.verdictReason, expected.verdictReason);
  assert.equal(replay({ dir: f.out, registration: REG }).ok, true);
});

test('tampering with one published correctness value fails replay', t => {
  const f = fixture(t);
  run(f);
  rewrite(f, 'report.json', published => {
    const row = published.receipts.find(r => r.row.phase === 'final' && typeof r.row.correct === 'boolean').row;
    row.correct = !row.correct;
  });
  const result = replay({ dir: f.out, registration: REG });
  assert.equal(result.ok, false);
  assert.notEqual(result.expected, result.actual);
});

test('replay rejects tampered proof and receipt metadata', async t => {
  const cases = [
    ['proof proved', 'concurrency-proof.json', p => { p.proved = false; }, /proof content is inconsistent/],
    ['proof effectiveLimit', 'concurrency-proof.json', p => { p.effectiveLimit = 1; }, /proof content is inconsistent/],
    ['unknown terminalReason', 'report.json', r => { r.receipts[5].terminalReason = 'mystery'; }, /Invalid receipt value/],
    ['unknown nativeTerminalReason', 'report.json', r => { r.receipts[5].nativeTerminalReason = 'mystery'; },
      /Invalid receipt nativeTerminalReason/],
    ['swapped sequence', 'report.json', r => {
      [r.receipts[0].sequence, r.receipts[1].sequence] = [r.receipts[1].sequence, r.receipts[0].sequence];
    }, /registered slot/],
    ['swapped slotId', 'report.json', r => {
      [r.receipts[0].slotId, r.receipts[1].slotId] = [r.receipts[1].slotId, r.receipts[0].slotId];
    }, /registered slot/],
    ['edited lockDigest', 'report.json', r => { r.receipts.at(-1).lockDigest = h('0'); }, /lockDigest/],
  ];
  for (const [name, file, edit, reason] of cases) {
    await t.test(name, t2 => {
      const f = fixture(t2);
      run(f);
      rewrite(f, file, edit);
      assert.throws(() => replay({ dir: f.out, registration: REG }), reason);
    });
  }
});

test('replay fails clearly without the public registration', t => {
  const f = fixture(t);
  run(f);
  assert.throws(() => replay({ dir: f.out, registrationFile: path.join(f.out, 'registration.json') }),
    /registration\.json is absent/);
});

test('export refuses machine paths, identities and unregistered metadata in allowlisted fields', async t => {
  const inAnalysis = text => ({ patch: r => ({ ...r, report: { ...r.report, interpretation: text } }) });
  const cases = [
    ['//host', inAnalysis('see //host/share'), /Absolute path in report\.report\.interpretation/],
    ['x//host', inAnalysis('x//host'), /Absolute path/],
    ['file://', inAnalysis('file://evidence'), /Absolute path/],
    ['C:/', inAnalysis('C:/study'), /Absolute path/],
    ['abcC:\\', inAnalysis('abcC:\\study'), /Absolute path/],
    ['%LOCALAPPDATA%', inAnalysis('%LOCALAPPDATA%'), /Absolute path/],
    ['~\\', inAnalysis('~\\runs'), /Absolute path/],
    ['upper-case user name', inAnalysis(`run by ${user.toUpperCase()}`), /User or host name/],
    ['host name', inAnalysis(`on ${os.hostname()}`), /User or host name/],
    ['session ID', { patch: r => ({ ...r, receipts: r.receipts.map((x, i) => i ? x : { ...x, terminalReason: randomUUID() }) }) },
      /Invalid receipt value/],
    ['unknown nativeTerminalReason', { patch: r => ({ ...r, receipts: r.receipts.map((x, i) => i !== 20 ? x :
      { ...x, nativeTerminalReason: 'mystery' }) }) }, /Invalid receipt nativeTerminalReason/],
    ['arbitrary credits', { patch: r => ({ ...r, credits: 'about 40 credits' }) }, /credits/],
    ['concurrency above limit', { patch: r => ({ ...r, concurrency: 4 }) }, /Observed concurrency/],
  ];
  for (const [name, options, reason] of cases) {
    await t.test(name, t2 => {
      const f = fixture(t2, options);
      assert.throws(() => run(f), reason);
      assert.equal(fs.existsSync(f.out), false);
    });
  }
});

test('a registration digest mismatch is refused before any output exists', t => {
  const f = fixture(t);
  assert.throws(() => run(f, { registration: registration(h('0')) }), /different registration/);
  assert.deepEqual(fs.readdirSync(f.parent), ['run']);
});

test('export never overwrites an existing output directory', t => {
  const f = fixture(t);
  fs.mkdirSync(f.out);
  assert.throws(() => run(f), /already exists/);
  assert.deepEqual(fs.readdirSync(f.out), []);
});

test('a failed second write leaves neither the output nor its staging folder', t => {
  const f = fixture(t), actual = fs.writeFileSync;
  let staged = 0;
  t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (String(file).includes('.staging-') && ++staged === 2) throw new Error('synthetic write failure');
    return actual(file, ...rest);
  });
  assert.throws(() => run(f), /synthetic write failure/);
  t.mock.restoreAll();
  assert.equal(staged, 2);
  assert.deepEqual(fs.readdirSync(f.parent), ['run']);
});

test('a stopped-incomplete run exports its receipts as inconclusive and replays integrity only', t => {
  const f = fixture(t, { form: 'incomplete' });
  const result = run(f);
  assert.deepEqual([result.form, result.receipts, result.verdict], ['stopped-incomplete', 100, 'inconclusive']);
  const published = read(f, 'report.json');
  assert.equal(Object.hasOwn(published, 'report'), false);
  assert.equal(published.stopReason, 'persistence-or-report-failure');
  assert.equal(published.partialReportPresent, false);
  assert.deepEqual(replay({ dir: f.out, registration: REG }),
    { ok: true, form: 'stopped-incomplete', analysisReplayed: false, receipts: 100 });
  rewrite(f, 'report.json', r => { r.verdict = 'improved in this screen'; });
  assert.throws(() => replay({ dir: f.out, registration: REG }), /non-allowlisted or inconsistent/);
});

test('stopped-incomplete wins over a partial report.json, which is never read', t => {
  const f = fixture(t, { form: 'incomplete' });
  fs.writeFileSync(path.join(f.runRoot, 'report.json'), '{"schema": 1, "receipts": [{"slot');
  const result = run(f);
  assert.deepEqual([result.form, result.verdict], ['stopped-incomplete', 'inconclusive']);
  const published = read(f, 'report.json');
  assert.equal(published.partialReportPresent, true);
  assert.equal(replay({ dir: f.out, registration: REG }).ok, true);
});

test('proof content that contradicts the runner derivation is refused at export and replay', async t => {
  const cases = [
    ['proved with a failed check', p => { p.checks.disjointRecords = false; }],
    ['proved with two slots', p => { p.slotIds = p.slotIds.slice(0, 2); p.previewDigests = p.previewDigests.slice(0, 2); }],
  ];
  for (const [name, edit] of cases) {
    await t.test(`export: ${name}`, t2 => {
      const f = fixture(t2, { proofPatch: p => { edit(p); return p; } });
      assert.throws(() => run(f), /proof content is inconsistent/);
      assert.equal(fs.existsSync(f.out), false);
    });
    await t.test(`replay: ${name}`, t2 => {
      const f = fixture(t2);
      run(f);
      rewrite(f, 'concurrency-proof.json', edit);
      assert.throws(() => replay({ dir: f.out, registration: REG }), /proof content is inconsistent/);
    });
  }
});

test('receipt flags and summaries that the runner cannot produce are refused', async t => {
  const graded = RUN.receipts.findIndex(r => r.row.phase === 'final' && r.row.status === 'graded');
  const receipt = (edit) => ({ patch: r => { edit(r.receipts[graded]); return r; } });
  // Valid runner shapes in the incomplete form (no analysis recompute); each
  // refusal row then changes one field so only its own rule can fire.
  const at = 30;
  const notStarted = x => ({ ...x, terminalReason: 'preflight', nativeTerminalReason: null, stopReason: 'preflight',
    contamination: false, infrastructureUnknown: false, started: false, shutdownProven: null, command: null,
    row: { ...x.row, status: 'not-started', correct: null, selection: null } });
  const shapes = { graded: x => x, notStarted,
    dependent: x => ({ ...notStarted(x), terminalReason: 'no-frozen-author', stopReason: null }) };
  const shaped = (shape, edit = () => {}) => ({ form: 'incomplete', patch: r => {
    const x = shapes[shape](r.receipts[at]);
    edit(x);
    r.receipts[at] = x;
    return r;
  } });
  for (const shape of Object.keys(shapes)) {
    await t.test(`valid ${shape} shape exports`, t2 => {
      assert.equal(run(fixture(t2, shaped(shape))).receipts, 100);
    });
  }
  const cases = [
    ['graded but not started', receipt(x => { x.started = false; x.shutdownProven = null; }), /graded requires started/],
    ['not-started but started', shaped('notStarted', x => { x.started = true; }), /not-started requires started false/],
    ['unstarted with a shutdown proof', shaped('notStarted', x => { x.shutdownProven = true; }),
      /unstarted receipts have no shutdown proof/],
    ['contaminated without a stop reason', receipt(x => { x.contamination = true; }), /contamination requires a stop reason/],
    ['unproved shutdown without a stop reason', shaped('graded', x => { x.shutdownProven = false; }),
      /an unproved shutdown requires a stop reason/],
    ['not-started without a stop reason', shaped('notStarted', x => { x.stopReason = null; }),
      /not-started requires a stop reason or a missing author/],
    ['stopped missing-author dependent', shaped('dependent', x => { x.stopReason = 'preflight'; }),
      /a missing author is an unstarted, unstopped dependent/],
    ['correctness on an ungraded row', shaped('notStarted', x => { x.row.correct = true; }),
      /correctness requires a graded row/],
    ['receipt stop reason in an unstopped study', { patch: r => ({ ...r, stopped: false, stopReason: null }) },
      /Receipt stop reason in an unstopped study/],
    ['unknown count differs from receipts', { patch: r => ({ ...r, infrastructureUnknownCount: 2 }) },
      /Uncertainty summary differs/],
  ];
  for (const [name, options, reason] of cases) {
    await t.test(name, t2 => {
      const f = fixture(t2, options);
      assert.throws(() => run(f), reason);
      assert.equal(fs.existsSync(f.out), false);
    });
  }
});

test('stopped-incomplete wins even over a complete, valid report.json', t => {
  const f = fixture(t, { form: 'incomplete' });
  const { proof, ...report } = structuredClone(RUN);
  fs.writeFileSync(path.join(f.runRoot, 'report.json'), canonical(report));
  const result = run(f);
  assert.deepEqual([result.form, result.receipts, result.verdict], ['stopped-incomplete', 100, 'inconclusive']);
  assert.equal(read(f, 'report.json').partialReportPresent, true);
});

test('replay binds the published proof file to the report digest and limit', async t => {
  await t.test('a proof file beside a null digest', t2 => {
    const f = fixture(t2, { proofFile: 'none',
      patch: r => ({ ...r, concurrencyProofDigest: null, executionConcurrencyLimit: 1, concurrency: 1 }) });
    run(f);
    const { proof } = structuredClone(RUN);
    fs.writeFileSync(path.join(f.out, 'concurrency-proof.json'), canonical(proof));
    assert.throws(() => replay({ dir: f.out, registration: REG }), /Unbound concurrency proof/);
  });
  await t.test('a non-null digest without its proof file', t2 => {
    const f = fixture(t2);
    run(f);
    fs.rmSync(path.join(f.out, 'concurrency-proof.json'));
    assert.throws(() => replay({ dir: f.out, registration: REG }), /Referenced concurrency proof is missing/);
  });
  // A self-consistent, unproved proof (limit 1) bound to a report claiming limit 3.
  const { proof: base } = structuredClone(RUN);
  const { proofDigest: _, ...body } = base;
  Object.assign(body, { proved: false, reason: 'scopes-not-disjoint', effectiveLimit: 1, concurrency: 1,
    checks: { ...body.checks, disjointRecords: false } });
  const unproved = { ...body, proofDigest: digest(body) };
  await t.test('export: an unproved proof beside a limit-3 report', t2 => {
    const f = fixture(t2, { proofPatch: () => structuredClone(unproved),
      patch: r => ({ ...r, concurrencyProofDigest: unproved.proofDigest }) });
    assert.throws(() => run(f), /Proof limit differs from the report/);
    assert.equal(fs.existsSync(f.out), false);
  });
  await t.test('replay: an unproved proof beside a limit-3 report', t2 => {
    const f = fixture(t2);
    run(f);
    fs.writeFileSync(path.join(f.out, 'concurrency-proof.json'), canonical(unproved));
    rewrite(f, 'report.json', r => { r.concurrencyProofDigest = unproved.proofDigest; });
    assert.throws(() => replay({ dir: f.out, registration: REG }), /Proof limit differs from the report/);
  });
});

test('an incomplete report may record concurrency without a retained started receipt', async t => {
  const none = r => ({ ...r, receipts: [], contamination: false, contaminationCount: 0,
    infrastructureUnknown: false, infrastructureUnknownCount: 0 });
  await t.test('concurrency 1 exports and replays', t2 => {
    const f = fixture(t2, { form: 'incomplete', patch: r => ({ ...none(r), concurrency: 1 }) });
    assert.equal(run(f).receipts, 0);
    assert.equal(read(f, 'report.json').concurrency, 1);
    assert.equal(replay({ dir: f.out, registration: REG }).ok, true);
  });
  await t.test('concurrency above the limit is refused', t2 => {
    const f = fixture(t2, { form: 'incomplete', patch: r => ({ ...none(r), concurrency: 4 }) });
    assert.throws(() => run(f), /Observed concurrency/);
  });
});

test('a proof file the report does not reference is disclosed, never read or published', async t => {
  const unproved = r => ({ ...r, concurrencyProofDigest: null, executionConcurrencyLimit: 1, concurrency: 1 });
  for (const [proofFile, disclosed] of [['truncated', true], ['none', false]]) {
    await t.test(`proof file ${proofFile}`, t2 => {
      const f = fixture(t2, { patch: unproved, proofFile });
      assert.equal(run(f).proof, false);
      assert.deepEqual(fs.readdirSync(f.out), ['report.json']);
      const published = read(f, 'report.json');
      assert.equal(published.unreferencedProofFilePresent, disclosed);
      assert.deepEqual(Object.keys(published).slice(9, 12),
        ['concurrencyProofDigest', 'unreferencedProofFilePresent', 'executionConcurrencyLimit']);
      assert.equal(replay({ dir: f.out, registration: REG }).ok, true);
      rewrite(f, 'report.json', r => { r.unreferencedProofFilePresent = 'yes'; });
      assert.throws(() => replay({ dir: f.out, registration: REG }), /unreferencedProofFilePresent/);
    });
  }
  await t.test('a referenced proof that is missing is refused', t2 => {
    const f = fixture(t2, { proofFile: 'none' });
    assert.throws(() => run(f), /Referenced concurrency proof is missing/);
    assert.equal(fs.existsSync(f.out), false);
  });
});