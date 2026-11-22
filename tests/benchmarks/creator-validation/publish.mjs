import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { nativeGuards as g } from '../creator-comparison/claude-native.mjs';
import { analyze } from './analysis.mjs';
import { NATIVE, SETTINGS, analysisOptions, analysisRow, canonical, digest, fields, hex, need, validateRegistration } from './protocol.mjs';
import { PUBLIC, privateDirectory, readJson } from './storage.mjs';

export const DEFAULT_OUT = path.join(PUBLIC, 'results');
export const DEFAULT_REGISTRATION = path.join(PUBLIC, 'registration.json');
const RECORD_LIMIT = 8 * 1024 * 1024, REGISTRATION_LIMIT = 4 * 1024 * 1024;
const INCOMPLETE_REASON = 'persistence-or-report-failure';
const ROW_KEYS = ['slotId', 'phase', 'arm', 'draft', 'set', 'caseId', 'repeat', 'status', 'correct', 'selection'];
const DIMENSIONS = ['slotId', 'phase', 'arm', 'draft', 'set', 'caseId', 'repeat'];
const REPORT_KEYS = ['schemaVersion', 'rates', 'primary', 'eligible', 'verdict', 'verdictReason', 'authorDispositions',
  'developmentDispositions', 'costs', 'costScope', 'credits', 'counts', 'interpretation'];
const PROOF_KEYS = ['schema', 'registrationDigest', 'slotIds', 'concurrency', 'proved', 'reason', 'effectiveLimit',
  'checks', 'previewDigests', 'proofDigest'];
// runner.mjs stopReasons.
export const STOP_REASONS = Object.freeze(['preflight', 'custody', 'contamination', 'unproved-shutdown', 'runner-exception',
  'allocation-exhausted', 'operator-interruption', 'source-change', INCOMPLETE_REASON, 'unknown-session-cap']);
// Every terminalReason runner.mjs can persist: stop reasons (stopped and
// exception results), runner literals including postNativeCheck, protocol.mjs
// post-limit reasons, and the native status/reason fallbacks from
// claude-slot.mjs and claude-native.mjs. nativeTerminalReason (nativeEvidence)
// is drawn from the post-limit and native subsets of the same list.
export const TERMINAL_REASONS = Object.freeze([...STOP_REASONS,
  'no-frozen-author', 'unproved-cli-shutdown', 'author-record-unverified', 'unproved-author-shutdown',
  'author-isolation-violation', 'author-source-changed', 'author-collection-unverified', 'collection-or-grader-unverified',
  'binding-changed', 'post-slot-unverified',
  'hang-timeout', 'unsuccessful-native-result', 'budget-backstop',
  'completed', 'timeout', 'infra-invalid', 'not-started',
  'preflight-failed', 'preview-only', 'budget', 'snapshot', 'fixture', 'runtime', 'tools', 'compatibility',
  'collection', 'catalog', 'harness', 'session-error', 'forced', 'unattributable', 'outside-access']);
const CLI_EXIT = /^cli-exit-(?:0|-?[1-9]\d{0,9})$/;
// runner.mjs previewChecks keys, in its order.
const PROOF_CHECKS = ['zeroGeneration', 'disjointWorkspaces', 'disjointRecords', 'disjointRuntimeHomes', 'attestedCatalogs'];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PATHLIKE = [/[a-z]:[\\/]/i, /\/\/|\\\\/, /file:/i, /%[a-z_]+%/i, /^~[\\/]/, /\\device\\/i];

const own = (value, key) => Object.hasOwn(value, key);
const object = (value, message) => need(value !== null && typeof value === 'object' && !Array.isArray(value), message);
const int = value => Number.isSafeInteger(value) && value >= 0;
const digestOrNull = value => value === null || hex(value);
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
export const terminalReasonAllowed = value => value === null ||
  (typeof value === 'string' && (TERMINAL_REASONS.includes(value) || CLI_EXIT.test(value)));

function identities() {
  const names = new Set([os.userInfo().username, process.env.USERNAME, process.env.USER, os.hostname()]
    .filter(name => typeof name === 'string' && name.length > 0).map(name => name.toLowerCase()));
  const profiles = new Set([os.homedir(), process.env.USERPROFILE, process.env.HOME]
    .filter(p => typeof p === 'string' && p.length > 3).map(p => p.toLowerCase().replaceAll('/', '\\')));
  return { names: [...names], profiles: [...profiles] };
}
function containsName(text, name) {
  if (name.length >= 3) return text.includes(name);
  return new RegExp(`(?:^|[^a-z0-9])${name.replace(/[^a-z0-9]/g, '\\$&')}(?:$|[^a-z0-9])`).test(text);
}
// Rejects every picked string (and key) that could leak a machine path, the
// operator's identity or host, or a native session ID. Digests never contain hyphens.
export function assertPublishable(value, where = 'value', ids = identities()) {
  if (typeof value === 'string') {
    const lower = value.toLowerCase(), slashed = lower.replaceAll('/', '\\');
    need(!PATHLIKE.some(pattern => pattern.test(value)), `Absolute path in ${where}`);
    need(!ids.profiles.some(p => slashed.includes(p)), `Profile path in ${where}`);
    need(!ids.names.some(name => containsName(lower, name)), `User or host name in ${where}`);
    need(!UUID.test(value), `Session-like identifier in ${where}`);
  } else if (Array.isArray(value)) value.forEach((item, i) => assertPublishable(item, `${where}[${i}]`, ids));
  else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      assertPublishable(key, `${where} key`, ids);
      assertPublishable(item, `${where}.${key}`, ids);
    }
  } else need(value === null || typeof value === 'boolean' || Number.isFinite(value), `Unsupported value in ${where}`);
  return value;
}

// Deep copy of plain JSON data only; analysis output is pure numbers, strings,
// booleans, nulls, arrays and plain objects.
function plain(value) {
  if (Array.isArray(value)) return value.map(plain);
  if (value !== null && typeof value === 'object') {
    need([null, Object.prototype].includes(Object.getPrototypeOf(value)), 'Unexpected object type');
    return Object.fromEntries(Object.keys(value).map(key => [key, plain(value[key])]));
  }
  need(value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value), 'Unexpected analysis value');
  return value;
}
const stall = (source, target) => {
  if (own(source, 'runnerMaxStallMs')) {
    need(source.runnerMaxStallMs === null || int(source.runnerMaxStallMs), 'Invalid runnerMaxStallMs');
    target.runnerMaxStallMs = source.runnerMaxStallMs;
  }
  return target;
};
// Optional: receipts written before study-stops.mjs carry neither field.
const sessionFields = (source, target) => {
  if (own(source, 'unattributable')) {
    need(typeof source.unattributable === 'boolean', 'Invalid receipt unattributable');
    target.unattributable = source.unattributable;
  }
  if (own(source, 'observations')) {
    const o = source.observations;
    need(o === null || (typeof o === 'object' && !Array.isArray(o) &&
      Object.keys(o).sort().join() === 'outputLimitHits,outsideRequestRefused' && Object.values(o).every(v => v === null || int(v))),
    'Invalid receipt observations');
    target.observations = o && { outputLimitHits: o.outputLimitHits, outsideRequestRefused: o.outsideRequestRefused };
  }
  return target;
};

export function pickRow(row, slot) {
  object(row, 'Missing analysis row');
  const picked = {};
  for (const key of ROW_KEYS) { need(own(row, key), `Missing row field ${key}`); picked[key] = row[key]; }
  const expected = analysisRow(slot);
  need(DIMENSIONS.every(key => picked[key] === expected[key]), 'Row dimensions differ from the registered slot');
  need(['graded', 'author-failed', 'timeout', 'infra-invalid', 'not-started'].includes(picked.status) &&
    [null, 'loaded', 'not-loaded'].includes(picked.selection) && [null, true, false].includes(picked.correct),
  'Invalid analysis row value');
  if (own(row, 'cost') && row.cost !== null) {
    object(row.cost, 'Invalid row cost');
    const cost = { nativeApiEstimate: row.cost.nativeApiEstimate ?? null, premiumRequests: row.cost.premiumRequests ?? null };
    need(Object.values(cost).every(v => v === null || (Number.isFinite(v) && v >= 0)), 'Invalid row cost');
    picked.cost = cost;
  } else if (own(row, 'cost')) picked.cost = null;
  return picked;
}

function pickCommand(command, slot) {
  if (command === null) return null;
  need(slot.phase !== 'author' || slot.arm === 'anthropic', 'Copilot author receipts record no native command');
  object(command, 'Invalid receipt command');
  const seconds = slot.phase === 'author' ? SETTINGS.authorSeconds : SETTINGS.executionSeconds;
  const picked = { maxUsd: command.maxUsd ?? null, seconds: command.seconds ?? null };
  need([null, NATIVE.maxUsd].includes(picked.maxUsd) && [null, seconds].includes(picked.seconds), 'Unregistered command limits');
  return picked;
}

export function pickReceipt(receipt, slot, lockDigest) {
  object(receipt, 'Missing receipt');
  need(receipt.slotId === slot.slotId && receipt.sequence === slot.sequence, 'Receipt does not match its registered slot');
  const picked = {
    slotId: slot.slotId, sequence: slot.sequence, lockDigest: receipt.lockDigest,
    candidateDigest: receipt.candidateDigest, terminalReason: receipt.terminalReason,
    nativeTerminalReason: receipt.nativeTerminalReason, stopReason: receipt.stopReason,
    contamination: receipt.contamination, infrastructureUnknown: receipt.infrastructureUnknown,
    started: receipt.started, shutdownProven: receipt.shutdownProven,
  };
  // Authors are persisted before the author lock exists.
  need(picked.lockDigest === (slot.phase === 'author' ? null : lockDigest), 'Receipt lockDigest differs from the report');
  need(own(receipt, 'nativeTerminalReason') && terminalReasonAllowed(picked.nativeTerminalReason),
    'Invalid receipt nativeTerminalReason');
  need(digestOrNull(picked.candidateDigest) && terminalReasonAllowed(picked.terminalReason) &&
    (picked.stopReason === null || STOP_REASONS.includes(picked.stopReason)) &&
    [picked.contamination, picked.infrastructureUnknown, picked.started].every(v => typeof v === 'boolean') &&
    [null, true, false].includes(picked.shutdownProven), 'Invalid receipt value');
  need(own(receipt, 'command'), 'Missing receipt command');
  picked.command = pickCommand(receipt.command, slot);
  stall(receipt, picked); sessionFields(receipt, picked);
  picked.row = pickRow(receipt.row, slot);
  receiptInvariants(picked);
  return picked;
}

// Only flag combinations runner.mjs makes impossible by construction: every
// result comes from stoppedResult, dependentOutcome, exceptionResult, the
// Copilot author returns, nativeOutcome or nativeAuthorOutcome, and
// persistReceipt derives stopReason with stopReasonFor.
function receiptInvariants(r) {
  const { status, correct } = r.row;
  const rules = [
    ['graded requires started', status !== 'graded' || r.started],
    ['not-started requires started false', status !== 'not-started' || !r.started],
    ['unstarted receipts have no shutdown proof', r.started || r.shutdownProven === null],
    ['contamination requires a stop reason', !r.contamination || r.stopReason !== null],
    ['an unproved shutdown requires a stop reason', !r.started || r.shutdownProven === true || r.stopReason !== null],
    ['not-started requires a stop reason or a missing author',
      status !== 'not-started' || r.terminalReason === 'no-frozen-author' || r.stopReason !== null],
    ['a missing author is an unstarted, unstopped dependent', r.terminalReason !== 'no-frozen-author' ||
      (!r.started && r.stopReason === null && !r.contamination && ['author-failed', 'not-started'].includes(status))],
    ['correctness requires a graded row', correct === null || status === 'graded'],
  ];
  for (const [rule, ok] of rules) need(ok, `Receipt invariant failed: ${rule}`);
}

// Full reports hold every registered slot in order; an incomplete report holds
// an ordered subset.
function registeredSlots(receipts, registration, complete) {
  need(Array.isArray(receipts) && (complete ? receipts.length === registration.slots.length :
    receipts.length <= registration.slots.length), 'Report does not hold the registered receipts');
  let next = 0;
  return receipts.map(receipt => {
    object(receipt, 'Missing receipt');
    if (!complete) while (next < registration.slots.length && registration.slots[next].sequence < receipt.sequence) next++;
    const slot = registration.slots[next++];
    need(slot && slot.slotId === receipt.slotId && slot.sequence === receipt.sequence, 'Receipt does not match its registered slot');
    return slot;
  });
}

export function pickAnalysis(report) {
  object(report, 'Missing analysis report');
  fields(report, REPORT_KEYS);
  return Object.fromEntries(REPORT_KEYS.map(key => [key, plain(report[key])]));
}

export function pickReport(report, registration, form = 'report', { partialReportPresent, unreferencedProofFilePresent } = {}) {
  object(report, 'Missing report');
  need(['report', 'incomplete'].includes(form), 'Unknown report form');
  const complete = form === 'report';
  const picked = {
    schema: report.schema, registrationDigest: report.registrationDigest, lockDigest: report.lockDigest,
    stopped: report.stopped, stopReason: report.stopReason,
    contamination: report.contamination, contaminationCount: report.contaminationCount,
    infrastructureUnknown: report.infrastructureUnknown, infrastructureUnknownCount: report.infrastructureUnknownCount,
    concurrencyProofDigest: report.concurrencyProofDigest, unreferencedProofFilePresent,
    executionConcurrencyLimit: report.executionConcurrencyLimit, credits: report.credits, concurrency: report.concurrency,
  };
  need(picked.schema === 1 && picked.registrationDigest === registration.registrationDigest,
    'Report belongs to another registration');
  need(complete ? hex(picked.lockDigest) : digestOrNull(picked.lockDigest), 'Invalid report lockDigest');
  need(typeof picked.stopped === 'boolean' && (picked.stopReason === null || STOP_REASONS.includes(picked.stopReason)) &&
    picked.stopped === (picked.stopReason !== null), 'Invalid stop state');
  need(complete || (picked.stopped && picked.stopReason === INCOMPLETE_REASON), 'Invalid incomplete-report stop state');
  need(typeof picked.contamination === 'boolean' && int(picked.contaminationCount) &&
    typeof picked.infrastructureUnknown === 'boolean' && int(picked.infrastructureUnknownCount), 'Invalid uncertainty summary');
  need(digestOrNull(picked.concurrencyProofDigest) &&
    [1, SETTINGS.executionConcurrency].includes(picked.executionConcurrencyLimit) &&
    (picked.concurrencyProofDigest !== null || picked.executionConcurrencyLimit === 1), 'Invalid concurrency limit');
  // A failed proof write can leave a file the report never references; it is
  // disclosed, never read or published.
  need(typeof unreferencedProofFilePresent === 'boolean' &&
    (picked.concurrencyProofDigest === null || !unreferencedProofFilePresent), 'Invalid unreferencedProofFilePresent');
  need(picked.credits === SETTINGS.credits, 'Unregistered credits statement');
  stall(report, picked);
  const slots = registeredSlots(report.receipts, registration, complete);
  picked.receipts = report.receipts.map((receipt, i) => pickReceipt(receipt, slots[i], picked.lockDigest));
  need(picked.stopped || picked.receipts.every(r => r.stopReason === null), 'Receipt stop reason in an unstopped study');
  const started = picked.receipts.some(r => r.started);
  // runner.mjs raises actualConcurrency before persistReceipt and before
  // liveExecution reserves, so an incomplete report can record concurrency
  // without retaining any started receipt.
  const lowest = started ? 1 : 0, highest = started || !complete ? picked.executionConcurrencyLimit : 0;
  need(int(picked.concurrency) && picked.concurrency >= lowest && picked.concurrency <= highest,
    'Observed concurrency outside the proved limit');
  const contaminationCount = picked.receipts.filter(r => r.contamination).length;
  const infrastructureUnknownCount = picked.receipts.filter(r => r.infrastructureUnknown).length;
  need(picked.contaminationCount === contaminationCount && picked.contamination === contaminationCount > 0 &&
    picked.infrastructureUnknownCount === infrastructureUnknownCount &&
    picked.infrastructureUnknown === infrastructureUnknownCount > 0, 'Uncertainty summary differs from receipts');
  if (complete) picked.report = pickAnalysis(report.report);
  else {
    need(typeof partialReportPresent === 'boolean', 'Missing partialReportPresent');
    picked.verdict = 'inconclusive';
    picked.partialReportPresent = partialReportPresent;
  }
  return assertPublishable(picked, 'report');
}

export function pickProof(proof, report, registration) {
  object(proof, 'Missing concurrency proof');
  fields(proof, PROOF_KEYS);
  fields(proof.checks, PROOF_CHECKS);
  const checks = Object.fromEntries(PROOF_CHECKS.map(key => [key, proof.checks[key]]));
  need(Object.values(checks).every(value => typeof value === 'boolean'), 'Invalid proof check');
  const finals = new Map(registration.slots.filter(s => s.phase === 'final').map(s => [s.slotId, s.sequence]));
  need(Array.isArray(proof.slotIds) && proof.slotIds.length <= SETTINGS.executionConcurrency &&
    proof.slotIds.every((id, i) => finals.has(id) && (i === 0 || finals.get(id) > finals.get(proof.slotIds[i - 1]))) &&
    Array.isArray(proof.previewDigests) && proof.previewDigests.length === proof.slotIds.length &&
    proof.previewDigests.every(hex), 'Invalid concurrency proof value');
  // runner.mjs concurrencyProof derives proved, reason and the limit from these,
  // and writes no proof unless zeroGeneration and attestedCatalogs hold.
  const proved = proof.slotIds.length === SETTINGS.executionConcurrency && Object.values(checks).every(Boolean);
  const reason = proved ? null :
    proof.slotIds.length < SETTINGS.executionConcurrency ? 'insufficient-eligible-slots' : 'scopes-not-disjoint';
  need(checks.zeroGeneration && checks.attestedCatalogs && proof.proved === proved && proof.reason === reason &&
    proof.effectiveLimit === (proved ? SETTINGS.executionConcurrency : 1), 'Concurrency proof content is inconsistent');
  // runner.mjs concurrencyProof key order, so proofDigest is recomputable from the public file.
  const body = {
    schema: proof.schema, registrationDigest: proof.registrationDigest, slotIds: [...proof.slotIds],
    concurrency: proof.concurrency, proved: proof.proved, reason: proof.reason, effectiveLimit: proof.effectiveLimit,
    checks, previewDigests: [...proof.previewDigests],
  };
  need(body.schema === 1 && body.registrationDigest === report.registrationDigest &&
    body.concurrency === body.effectiveLimit, 'Invalid concurrency proof value');
  const proofDigest = digest(body);
  need(proof.proofDigest === proofDigest && report.concurrencyProofDigest === proofDigest, 'Concurrency proof digest mismatch');
  need(body.effectiveLimit === report.executionConcurrencyLimit, 'Proof limit differs from the report');
  return assertPublishable({ ...body, proofDigest }, 'concurrency proof');
}

// runner.mjs runStudy passes protocol.mjs analysisOptions to analyze().
export function recompute(published, registration) {
  need(published.registrationDigest === registration.registrationDigest, 'Report belongs to another registration');
  const { stopped, contamination, infrastructureUnknown } = published;
  return analyze(published.receipts.map(receipt => receipt.row),
    analysisOptions(registration, { stopped, contamination, infrastructureUnknown }));
}

export function loadRegistration(file = DEFAULT_REGISTRATION) {
  need(exists(file), `Public registration.json is absent (${path.basename(file)}); run register.mjs first`);
  return readJson(file, REGISTRATION_LIMIT, false);
}

export function exportRun({ runRoot, out = DEFAULT_OUT, registration, registrationFile = DEFAULT_REGISTRATION }) {
  registration = validateRegistration(registration ?? loadRegistration(registrationFile));
  need(typeof runRoot === 'string' && path.isAbsolute(runRoot), 'Absolute --run-root required');
  const root = privateDirectory(runRoot);
  out = path.resolve(out);
  const parent = g.directory(path.dirname(out));
  need(!exists(out), 'Output directory already exists');
  const privateRegistration = readJson(path.join(root, 'registration.json'), REGISTRATION_LIMIT);
  need(digest(privateRegistration) === digest(registration), 'Private run belongs to a different registration');
  // stopped-incomplete.json wins: a failed report write or fsync can leave a
  // partial report.json beside it, which is never read.
  const reportFile = path.join(root, 'report.json'), incompleteFile = path.join(root, 'stopped-incomplete.json');
  const full = !exists(incompleteFile);
  need(!full || exists(reportFile), 'Run root holds neither report.json nor stopped-incomplete.json');
  const raw = readJson(full ? reportFile : incompleteFile, RECORD_LIMIT);
  const proofFile = path.join(root, 'concurrency-proof.json');
  const unreferencedProofFilePresent = raw?.concurrencyProofDigest === null && exists(proofFile);
  const report = pickReport(raw, registration, full ? 'report' : 'incomplete',
    { unreferencedProofFilePresent, ...(full ? {} : { partialReportPresent: exists(reportFile) }) });
  if (full) need(digest(recompute(report, registration)) === digest(report.report), 'Private report differs from its analysis');
  let proof = null;
  if (report.concurrencyProofDigest !== null) {
    need(exists(proofFile), 'Referenced concurrency proof is missing');
    proof = pickProof(readJson(proofFile, RECORD_LIMIT), report, registration);
  }
  const staging = path.join(parent, `.${path.basename(out)}.staging-${randomUUID()}`);
  fs.mkdirSync(staging);
  try {
    for (const [name, value] of [['report.json', report], ...(proof ? [['concurrency-proof.json', proof]] : [])]) {
      fs.writeFileSync(path.join(staging, name), canonical(value), { flag: 'wx' });
    }
    fs.renameSync(staging, out);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return { form: full ? 'report' : 'stopped-incomplete', receipts: report.receipts.length, proof: proof !== null,
    verdict: full ? report.report.verdict : report.verdict };
}

export function replay({ dir = DEFAULT_OUT, registration, registrationFile = DEFAULT_REGISTRATION } = {}) {
  registration = validateRegistration(registration ?? loadRegistration(registrationFile));
  const published = readJson(path.join(dir, 'report.json'), RECORD_LIMIT, false);
  object(published, 'Missing published report');
  const full = own(published, 'report');
  // Re-picking proves the public file holds only allowlisted, registry-bound data.
  need(digest(pickReport(published, registration, full ? 'report' : 'incomplete',
    { unreferencedProofFilePresent: published.unreferencedProofFilePresent,
      ...(full ? {} : { partialReportPresent: published.partialReportPresent }) })) === digest(published),
    'Published report holds non-allowlisted or inconsistent data');
  const proofFile = path.join(dir, 'concurrency-proof.json');
  if (published.concurrencyProofDigest === null) need(!exists(proofFile), 'Unbound concurrency proof');
  else {
    need(exists(proofFile), 'Referenced concurrency proof is missing');
    const proof = readJson(proofFile, RECORD_LIMIT, false);
    need(digest(pickProof(proof, published, registration)) === digest(proof), 'Published proof holds non-allowlisted data');
  }
  if (!full) return { ok: true, form: 'stopped-incomplete', analysisReplayed: false, receipts: published.receipts.length };
  const expected = digest(recompute(published, registration)), actual = digest(published.report);
  return { ok: expected === actual, form: 'report', analysisReplayed: true, expected, actual, verdict: published.report.verdict };
}

const USAGE = 'Usage: node publish.mjs export --run-root <private root> [--out <dir>] | replay [--dir <dir>]';
function parseArguments([command, ...rest]) {
  const flags = command === 'export' ? { '--run-root': 'runRoot', '--out': 'out' } :
    command === 'replay' ? { '--dir': 'dir' } : need(false, USAGE);
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = flags[rest[i]];
    need(key && !own(options, key) && typeof rest[i + 1] === 'string', `Unexpected argument ${rest[i]}. ${USAGE}`);
    options[key] = path.resolve(rest[i + 1]);
  }
  need(command !== 'export' || options.runRoot, USAGE);
  return { command, options };
}

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && samePath(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  let command = 'publish';
  try {
    const parsed = parseArguments(process.argv.slice(2));
    command = parsed.command;
    if (command === 'export') {
      const r = exportRun(parsed.options);
      console.log(`export ok: ${r.form}, ${r.receipts} receipts, proof ${r.proof ? 'written' : 'absent'}, verdict ${r.verdict}`);
    } else {
      const r = replay(parsed.options);
      if (!r.analysisReplayed) console.log(`replay pass (stopped-incomplete): ${r.receipts} receipts verified; no analysis replayed`);
      else console.log(r.ok ? `replay pass: ${r.actual}` : `replay FAIL: published ${r.actual}, recomputed ${r.expected}`);
      if (!r.ok) process.exitCode = 1;
    }
  } catch (error) {
    console.error(`${command} failed: ${error.message}`);
    process.exitCode = 1;
  }
}
