import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { nativeGuards as g } from '../creator-comparison/claude-native.mjs';
import { runCreatorValidationSlot, offline as nativeChecks } from '../creator-comparison/claude-slot.mjs';
import { UNATTRIBUTABLE, OUTSIDE_ACCESS, sessionObservations, unknownCapExceeded } from '../creator-comparison/study-stops.mjs';
import { analyze } from './analysis.mjs';
import { gradeSeatOutput } from './grader.mjs';
import { loadCommittedCase } from './custody.mjs';
import {
  ARMS, NATIVE, SETTINGS, analysisOptions, analysisRow, authorDisposition, canonical, createLock, digest, fields, need,
  recoveryReason, schedule, sha256,
} from './protocol.mjs';
import {
  disjointPaths, makePrivate, makePrivateDirectories, nativeRequest, pathsFor, privateDirectory, readAuthorLock, readJson,
  readPrivateBytes, readRegistration, treeFiles, verifyManifest, verifyAnthropicOffering, verifySources, writeNew, writeNewFiles,
} from './storage.mjs';

const amount = value => Number.isFinite(value) && value >= 0 ? value : null;
const empty = value => Array.isArray(value) && value.length === 0;
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const stopReasons = ['preflight', 'custody', 'contamination', 'unproved-shutdown', 'runner-exception',
  'allocation-exhausted', 'operator-interruption', 'source-change', 'persistence-or-report-failure', 'unknown-session-cap'];
const contaminated = reason => ['catalog', 'tools', 'snapshot', 'fixture', 'contamination', 'forced', OUTSIDE_ACCESS].includes(reason);
class StudyStop extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}
export function stopReasonFor(result) {
  if (result.stopReason != null) {
    need(stopReasons.includes(result.stopReason), 'Unknown stop reason');
    return result.stopReason;
  }
  if (result.contamination === true) return 'contamination';
  if (result.started === true && result.shutdownProven !== true) return 'unproved-shutdown';
  if (result.terminalReason === 'no-frozen-author') return null;
  return result.status === 'not-started' ? 'preflight' : null;
}
export function dependentOutcome(slot, lock) {
  if (slot.phase === 'author' || slot.arm === 'none') return null;
  const author = lock.drafts.find(d => d.slotId === `author-${slot.draft}-${slot.arm}`);
  return author.status === 'frozen' ? null : {
    status: author.status === 'author-failed' ? 'author-failed' : 'not-started', terminalReason: 'no-frozen-author',
  };
}
export class NativeStallMonitor {
  constructor() {
    this.histogram = monitorEventLoopDelay({ resolution: 10 });
    this.histogram.enable();
  }
  async stop() {
    try {
      // Let an overdue histogram timer sample the final synchronous collection.
      await new Promise(resolve => setTimeout(resolve, 0));
      const value = Math.ceil(this.histogram.max / 1e6);
      return this.histogram.count > 0 && Number.isSafeInteger(value) && value >= 0 ? value : null;
    } finally { this.histogram.disable(); }
  }
}
async function liveNative(request, stalls, deps) {
  let monitor;
  try { monitor = new NativeStallMonitor(); } catch { /* Diagnostics cannot change a slot's disposition. */ }
  try { return await deps.runCreatorValidationSlot(request); }
  finally {
    let value = null;
    try { if (monitor) value = await monitor.stop(); } catch { /* Unavailable diagnostics remain null. */ }
    stalls.set(request.slotId, value);
  }
}
function maximumStall(stalls) {
  const values = [...stalls.values()].filter(value => Number.isSafeInteger(value) && value >= 0);
  return values.length ? Math.max(...values) : null;
}
export function uncertaintySummary(receipts) {
  const contaminationCount = receipts.filter(r => r.contamination === true).length;
  const infrastructureUnknownCount = receipts.filter(r => r.infrastructureUnknown === true).length;
  return { contamination: contaminationCount > 0, contaminationCount,
    infrastructureUnknown: infrastructureUnknownCount > 0, infrastructureUnknownCount };
}
export class FinalDispatchQueue {
  constructor(slots, limit = SETTINGS.executionConcurrency) {
    need([1, SETTINGS.executionConcurrency].includes(limit), 'Invalid final concurrency limit');
    need(slots.every((s, i) => s.phase === 'final' && (i === 0 || s.sequence > slots[i - 1].sequence)),
      'Final queue must follow registered sequence');
    this.slots = [...slots]; this.index = 0; this.pending = new Set(); this.stopReason = null; this.limit = limit;
  }
  take() {
    if (this.stopReason || this.pending.size >= this.limit) return null;
    const slot = this.slots[this.index];
    if (!slot) return null;
    this.index++; this.pending.add(slot.slotId);
    return slot;
  }
  settle(slotId) {
    need(this.pending.delete(slotId), 'Unattributed final completion');
  }
  stop(reason) {
    need(stopReasons.includes(reason), 'Unknown queue stop reason');
    this.stopReason ??= reason;
  }
}
export function previewChecks(registration, prepared) {
  const zeroGeneration = prepared.every(({ preview: p, slot, candidateDigest }) =>
    p.status === 'dry-run' && p.started === false && p.slotId === slot.slotId &&
    p.planDigest === registration.registrationDigest && p.candidateDigest === candidateDigest &&
    p.preflightOK === true && p.catalogOK === true && p.toolsOK === true && p.uncontaminated === true &&
    p.localCommand?.numTurns === 0 && p.localCommand.totalCostUsd === 0 &&
    p.command?.maxUsd === NATIVE.maxUsd &&
    p.command.seconds === (slot.phase === 'author' ? SETTINGS.authorSeconds : SETTINGS.executionSeconds) &&
    Array.isArray(p.command.tools) && p.command.tools.includes('Skill') === (slot.arm !== 'none') &&
    p.cleanup?.rootExitedCleanly === true && p.cleanup.descendantsAbsent === true && p.cleanup.privateStageRemoved === true);
  const scopes = prepared.map(({ paths }) => [paths.base, paths.workspace, paths.native,
    path.join(paths.native, 'private-host', 'home'), path.join(paths.native, 'private-host', 'config')]);
  const disjoint = scopes.every((scope, i) => scopes.slice(i + 1).every(other =>
    scope.every(a => other.every(b => disjointPaths(a, b)))));
  return { zeroGeneration, disjointWorkspaces: disjoint, disjointRecords: disjoint,
    disjointRuntimeHomes: disjoint, attestedCatalogs: zeroGeneration };
}
export function concurrencyProof(registration, prepared, eligible = registration.slots.filter(s => s.phase === 'final')) {
  need(eligible.every((s, i) => s.phase === 'final' && registration.slots.some(row =>
    row.slotId === s.slotId && row.sequence === s.sequence) && (i === 0 || s.sequence > eligible[i - 1].sequence)),
  'Eligible finals must follow registered sequence');
  const expected = eligible.slice(0, SETTINGS.executionConcurrency);
  need(prepared.length === expected.length &&
    prepared.every((p, i) => p.slot.slotId === expected[i].slotId), 'Wrong concurrent preview slots');
  const checks = previewChecks(registration, prepared);
  need(checks.zeroGeneration && checks.attestedCatalogs, 'Concurrent native preflight failed');
  const proved = prepared.length === SETTINGS.executionConcurrency && Object.values(checks).every(Boolean);
  const reason = proved ? null : prepared.length < SETTINGS.executionConcurrency ? 'insufficient-eligible-slots' : 'scopes-not-disjoint';
  const effectiveLimit = proved ? SETTINGS.executionConcurrency : 1;
  const proof = { schema: 1, registrationDigest: registration.registrationDigest,
    slotIds: prepared.map(p => p.slot.slotId), concurrency: effectiveLimit, proved, reason, effectiveLimit, checks,
    previewDigests: prepared.map(({ preview }) => digest(preview)) };
  return { ...proof, proofDigest: digest(proof) };
}

export function reservationPlan(registration, reserved, slotId) {
  need(Array.isArray(reserved) && new Set(reserved).size === reserved.length, 'Duplicate reservation');
  const slots = registration.slots, byId = new Map(slots.map(row => [row.slotId, row]));
  need(reserved.every(id => byId.has(id)) && byId.has(slotId) && !reserved.includes(slotId), 'Unknown or consumed slot');
  const proposed = [...reserved, slotId].map(id => byId.get(id));
  need(proposed.length <= SETTINGS.maximumSessions &&
    proposed.filter(row => row.phase === 'author').length <= SETTINGS.authors &&
    proposed.filter(row => row.phase === 'author' && row.arm !== 'anthropic').length <= SETTINGS.copilotAuthors,
  'Session allocation exceeded');
  const slot = byId.get(slotId);
  return { schema: 1, registrationDigest: registration.registrationDigest, slotId, sequence: slot.sequence };
}
export function reserve(root, registration, slot, reserved) {
  const dir = path.join(root, 'reservations');
  try {
    need(Array.isArray(reserved), 'Missing process reservation history');
    const expected = new Set(reserved.map(id => `${id}.json`)), names = fs.readdirSync(dir);
    need(names.length === expected.size && names.every(name => expected.has(name)), 'Reservation names changed');
  } catch { throw new StudyStop('custody'); }
  let reservation;
  try { reservation = reservationPlan(registration, reserved, slot.slotId); }
  catch { throw new StudyStop('allocation-exhausted'); }
  writeNew(pathsFor(root, slot).reservation, reservation);
  reserved.push(slot.slotId);
}

export function authorArguments({ creatorRoot, brief, paths, dryRun }) {
  need(typeof brief === 'string' && brief.trim().length > 0 && brief.length <= 16000, 'Invalid author brief');
  return [path.join(creatorRoot, 'dist', 'cli', 'index.js'), 'create', brief,
    '--out', paths.output, '--record', paths.record, '--sandbox-root', paths.sandbox,
    '--no-interview', '--max-repairs', '0', '--model', SETTINGS.copilotModel,
    '--timeout', String(SETTINGS.authorSeconds), '--json', ...(dryRun ? ['--dry-run'] : [])];
}
function verifyAuthorRuntime(operator, registration, arm) {
  need(!process.env.NODE_OPTIONS && !process.env.NODE_PATH, 'Ambient Node overrides refused');
  const root = g.directory(operator.creatorRoots[arm]);
  verifyManifest(root, registration.creators[arm].files, { skipDependencies: true });
  let ancestor = root;
  while (!exists(path.join(ancestor, 'node_modules')) && ancestor !== path.dirname(ancestor)) ancestor = path.dirname(ancestor);
  need(exists(path.join(ancestor, 'node_modules')), 'Installed creator dependencies unavailable');
  verifyManifest(path.join(ancestor, 'node_modules'), registration.tooling.dependencies[arm]);
  need(sha256(g.bytes(operator.nodePath, 256 * 1024 * 1024)) === registration.tooling.nodeSha256 &&
    sha256(g.bytes(operator.runtimePath, 256 * 1024 * 1024)) === registration.tooling.runtimeSha256,
  'Node or Copilot runtime changed');
}
export function authorEnvironment(paths, operator) {
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'ProgramFiles', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE',
    'HOMEPATH', 'PATHEXT', 'ComSpec', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'SKILLFORGE_GITHUB_TOKEN', 'COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.PATH = [path.dirname(operator.nodePath), path.join(process.env.SystemRoot, 'System32'),
    path.join(process.env.ProgramFiles, 'Git', 'cmd'), path.join(process.env.ProgramFiles, 'GitHub CLI')].join(';');
  need(disjointPaths(paths.temp, paths.sandbox), 'Author temp overlaps sandbox root');
  env.TEMP = paths.temp; env.TMP = paths.temp;
  env.GIT_CONFIG_NOSYSTEM = '1'; env.GIT_CONFIG_GLOBAL = 'NUL'; env.GIT_TERMINAL_PROMPT = '0';
  return env;
}
export function treeKillCommand(pid) {
  need(Number.isSafeInteger(pid) && pid > 0, 'Invalid owned child PID');
  return { file: path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
    args: ['/PID', String(pid), '/T', '/F'], options: { windowsHide: true, timeout: 10000 } };
}
export function cliCompletion(child) {
  let resolve, killTimer, settled = false, killing = false;
  const destroy = () => {
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      try { stream?.destroy(); } catch { /* Shutdown remains unproved. */ }
    }
  };
  const promise = new Promise(done => { resolve = done; });
  const finish = result => {
    if (settled) return;
    settled = true; clearTimeout(killTimer);
    child.removeListener('error', onError); child.removeListener('close', onClose); child.removeListener('exit', onExit);
    resolve(result);
  };
  const onError = () => finish({ code: null, signal: null, spawnFailed: true, shutdownUnproved: true });
  const onClose = (code, signal) => finish({ code, signal, spawnFailed: false, shutdownUnproved: killing });
  const onExit = (code, signal) => {
    if (killTimer) { destroy(); finish({ code, signal, spawnFailed: false, shutdownUnproved: true }); }
  };
  child.once('error', onError); child.once('close', onClose); child.on('exit', onExit);
  return { promise, afterKill() {
    killing = true;
    if (settled || killTimer) return;
    killTimer = setTimeout(() => {
      destroy();
      finish({ code: child.exitCode, signal: child.signalCode, spawnFailed: false, shutdownUnproved: true });
    }, 10000);
    if (child.exitCode !== null || child.signalCode !== null) onExit(child.exitCode, child.signalCode);
  } };
}
async function cli(operator, args, paths, seconds) {
  const child = spawn(operator.nodePath, args, { cwd: paths.base, env: authorEnvironment(paths, operator),
    shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let bytes = 0, overflow = false, timedOut = false;
  const treeKill = { attempted: false, exitCode: null };
  const completion = cliCompletion(child);
  const terminate = () => {
    if (!treeKill.attempted && child.exitCode === null && child.signalCode === null && child.pid) {
      treeKill.attempted = true;
      try {
        const command = treeKillCommand(child.pid);
        const result = spawnSync(command.file, command.args, command.options);
        treeKill.exitCode = Number.isInteger(result.status) ? result.status : null;
      } catch { /* The caller still treats shutdown as unproved. */ }
    }
    completion.afterKill();
    try { child.kill(); } catch { /* A failed kill still has a bounded wait. */ }
  };
  const stdout = [], stderr = [];
  const collect = target => b => {
    bytes += b.length;
    if (bytes > 16 * 1024 * 1024) { overflow = true; terminate(); }
    else target.push(b);
  };
  child.stdout.on('data', collect(stdout)); child.stderr.on('data', collect(stderr));
  const timer = setTimeout(() => { timedOut = true; terminate(); }, seconds * 1000);
  const result = await completion.promise;
  clearTimeout(timer);
  return { ...result, timedOut, overflow, treeKill, stdout: Buffer.concat(stdout).toString('utf8'),
    stderr: Buffer.concat(stderr).toString('utf8') };
}
function outputJson(result) {
  need(result.code === 0 && !result.signal && !result.timedOut && !result.overflow, 'CLI did not finish cleanly');
  return JSON.parse(result.stdout);
}
function setupSlot(root, slot) {
  const p = pathsFor(root, slot);
  makePrivateDirectories([p.base, p.workspace, p.native, p.record, p.sandbox, p.temp,
    ...(slot.phase === 'author' && slot.arm === 'anthropic' ? [path.join(p.workspace, 'seat-rotation')] : [])]);
  return p;
}
function authorSession(paths, registration) {
  const roots = fs.readdirSync(paths.record);
  need(roots.length === 1 && /^[a-z0-9-]+$/.test(roots[0]), 'Expected exactly one author record');
  const sessions = path.join(paths.record, roots[0], 'sessions');
  need(fs.readdirSync(sessions).join(',') === '01-draft', 'Unexpected author session count');
  const folder = path.join(sessions, '01-draft');
  const raw = readJson(path.join(folder, 'session.json'));
  need(raw.model === SETTINGS.copilotModel && raw.runtime?.sdkVersion === registration.tooling.sdkVersion &&
    raw.runtime?.runtimeVersion === registration.tooling.runtimeVersion, 'Author runtime did not match registration');
  const cleanupOK = raw.cleanup?.stopped === true && empty(raw.cleanup.errors);
  const isolationOK = raw.usable === true && raw.rejectedPermissions === 0 &&
    raw.mediation?.unmediated?.outside === 0 && empty(raw.writtenElsewhere);
  return { raw, folder, status: raw.status, cleanupOK, isolationOK,
    premiumRequests: amount(raw.premiumRequests) };
}
function recoveredAuthorFiles(session) {
  const raw = session.raw;
  need(session.status === 'timed_out' && session.cleanupOK && raw.failure?.code === 'TIMEOUT' &&
    raw.rejectedPermissions === 0 && raw.mediation?.unmediated?.outside === 0 &&
    empty(raw.writtenElsewhere) && Array.isArray(raw.files), 'Author timeout recovery not attributable');
  const recorded = raw.files.filter(file => file.status !== 'unchanged'), root = path.join(session.folder, 'files');
  const files = exists(root) ? treeFiles(root) : new Map();
  need(files.size === recorded.length && recorded.every(row => files.has(row.path) &&
    files.get(row.path).length === row.bytes && sha256(files.get(row.path)) === row.sha256),
  'Partial author output was not completely saved');
  return path.join(root, 'seat-rotation');
}
function frozenArtifact(root, slot, source) {
  if (!exists(source)) return { valid: false, candidateDigest: null };
  const files = treeFiles(source);
  const candidateDigest = nativeChecks.treeDigest(files);
  try {
    need([...files].every(([name, bytes]) => name.split('/').length < 5 && bytes.length <= 256 * 1024 &&
      /\.(md|txt|json|csv|tsv)$/i.test(name) && !name.split('/').slice(0, -1).some(part =>
        /^(?:evals|scripts|hooks|agents|commands|plugins|skills)$/i.test(part))), 'Unsupported passive artifact');
    nativeChecks.passive(files, 'seat-rotation', candidateDigest);
  }
  catch { return { valid: false, candidateDigest: null }; }
  const parent = makePrivate(path.join(root, 'drafts', slot.slotId));
  const destination = makePrivate(path.join(parent, 'seat-rotation'));
  for (const [name, bytes] of files) {
    const file = path.join(destination, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, 'wx', 0o400);
    try { g.requirePrivate(file); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.chmodSync(file, 0o400);
  }
  need(nativeChecks.treeDigest(treeFiles(destination)) === candidateDigest, 'Frozen copy mismatch');
  return { valid: true, candidateDigest };
}
function nativeUsable(native) {
  return (native.status === 'completed' && native.started === true && native.preflightOK === true &&
    native.observedModel === NATIVE.model && native.catalogOK === true && native.toolsOK === true && native.uncontaminated === true &&
    native.cleanup?.rootExitedCleanly === true && native.cleanup?.descendantsAbsent === true &&
    native.cleanup?.privateStageRemoved === true) ||
    (native.postLimitCollection?.verified === true && recoveryReason(native) !== null);
}
function nativeEvidence(native) {
  const contamination = contaminated(native.reason);
  const terminalReason = native.postLimitCollection?.terminalReason ??
    (native.status === 'completed' ? 'completed' : native.reason ?? native.status);
  return { started: native.started === true, nativeApiEstimate: amount(native.estimatedUsd),
    command: { maxUsd: amount(native.command?.maxUsd), seconds: amount(native.command?.seconds) },
    shutdownProven: native.started === true ?
      native.cleanup?.descendantsAbsent === true && native.cleanup?.privateStageRemoved === true &&
        typeof native.cleanup?.rootExitedCleanly === 'boolean' : null,
    terminalReason, nativeTerminalReason: terminalReason,
    // An unattributable session is excluded from scoring and the study continues (study-stops.mjs).
    unattributable: native.reason === UNATTRIBUTABLE, observations: sessionObservations(native),
    contamination, infrastructureUnknown: native.postLimitCollection?.infrastructureUnknown === true ||
      (native.started === true && !nativeUsable(native) && !contamination) };
}
export function nativeOutcome(native, slot, kind, grade) {
  const base = nativeEvidence(native);
  if (!nativeUsable(native)) return { ...base, status: native.started ?
    (native.status === 'timeout' ? 'timeout' : 'infra-invalid') : 'not-started', correct: null, selection: null };
  const selection = slot.arm === 'none' ? 'not-loaded' : native.selection === 'selected' ? 'loaded' :
    native.selection === 'absent' ? 'not-loaded' : null;
  return { ...base, status: 'graded', correct: kind === 'negative' ? null : grade.correct, selection };
}
export function nativeAuthorOutcome(native, artifact) {
  const disposition = authorDisposition({ native, artifactValid: artifact.valid });
  return { ...nativeEvidence(native), ...artifact, disposition,
    status: disposition === 'frozen' ? 'graded' : disposition, correct: disposition === 'frozen' ? true : null };
}
export function copilotAuthorOutcome(session, exitCode, artifact) {
  const disposition = authorDisposition({ exitCode, session, artifactValid: artifact.valid });
  return { ...artifact, disposition, status: disposition === 'frozen' ? 'graded' : disposition,
    correct: disposition === 'frozen' ? true : null, started: true, shutdownProven: session.cleanupOK === true,
    premiumRequests: session.premiumRequests, infrastructureUnknown: ['timeout', 'infra-invalid'].includes(disposition),
    terminalReason: session.status === 'timed_out' ? 'hang-timeout' : `cli-exit-${exitCode}` };
}
function collectedWorkspace(paths, native) {
  need(nativeUsable(native) && Array.isArray(native.inventory) && empty(native.saveWarnings), 'No verified collection');
  const files = treeFiles(paths.workspace);
  need(files.size === native.inventory.length && native.inventory.every(row => files.has(row.path) &&
    sha256(files.get(row.path)) === row.sha256 && files.get(row.path).length === row.bytes), 'Collected bytes changed');
  return files;
}
function persistReceipt(root, registration, slot, result, lockDigest = null) {
  const receipt = { schema: 1, registrationDigest: registration.registrationDigest, slotId: slot.slotId,
    sequence: slot.sequence,
    lockDigest, candidateDigest: result.candidateDigest ?? null, terminalReason: result.terminalReason ?? null,
    nativeTerminalReason: result.nativeTerminalReason ?? null,
    stopReason: stopReasonFor(result), contamination: result.contamination === true,
    infrastructureUnknown: result.infrastructureUnknown === true, started: result.started === true,
    shutdownProven: result.shutdownProven ?? null, command: result.command ?? null,
    runnerMaxStallMs: result.runnerMaxStallMs ?? null,
    unattributable: result.unattributable === true, observations: result.observations ?? null,
    row: analysisRow(slot, result) };
  writeNew(pathsFor(root, slot).receipt, receipt);
  return receipt;
}

export function validateDoctor(checked, registration) {
  need(checked.ok === true && checked.facts?.sdk === registration.tooling.sdkVersion &&
    `v${checked.facts?.node}` === registration.tooling.nodeVersion &&
    checked.facts?.runtime === registration.tooling.runtimeVersion &&
    checked.facts?.model === SETTINGS.copilotModel &&
    checked.checks?.every(c => !['fail', 'warn'].includes(c.status)), 'Author doctor not clean');
}
async function prepareCopilotAuthor(root, registration, operator, slot, brief, deps = REAL_DEPS) {
  const p = setupSlot(root, slot);
  verifyAuthorRuntime(operator, registration, slot.arm);
  const dry = await deps.cli(operator, authorArguments({ creatorRoot: operator.creatorRoots[slot.arm], brief, paths: p, dryRun: true }), p, 90);
  writeNew(path.join(p.base, 'cli-preview.json'), dry);
  const preview = outputJson(dry);
  need(preview.dryRun === true && preview.maxSessions === 1 && preview.interview === false &&
    preview.maxRepairs === 0 && preview.model === SETTINGS.copilotModel, 'Wrong author dry-run');
  const doctor = await deps.cli(operator, [path.join(operator.creatorRoots[slot.arm], 'dist', 'cli', 'index.js'),
    'doctor', '--json', '--model', SETTINGS.copilotModel, '--sandbox-root', p.sandbox], p, 180);
  writeNew(path.join(p.base, 'doctor.json'), doctor);
  const checked = outputJson(doctor);
  validateDoctor(checked, registration);
  verifySources(registration);
  verifyAuthorRuntime(operator, registration, slot.arm);
  return p;
}
async function copilotAuthor(root, registration, operator, slot, brief, interrupted, reserved, deps) {
  const p = await prepareCopilotAuthor(root, registration, operator, slot, brief, deps);
  if (interrupted()) throw new StudyStop('operator-interruption');
  reserve(root, registration, slot, reserved);
  const execution = await deps.cli(operator, authorArguments({
    creatorRoot: operator.creatorRoots[slot.arm], brief, paths: p, dryRun: false,
  }), p, SETTINGS.authorSeconds + 180);
  writeNew(path.join(p.base, 'cli-result.json'), execution);
  if (execution.timedOut || execution.overflow || execution.signal || execution.spawnFailed || execution.shutdownUnproved) {
    return { status: 'infra-invalid', disposition: 'infra-invalid', started: true, shutdownProven: false,
      infrastructureUnknown: true, terminalReason: 'unproved-cli-shutdown', stopReason: 'unproved-shutdown' };
  }
  let session;
  try { session = authorSession(p, registration); }
  catch { return { status: 'infra-invalid', disposition: 'infra-invalid', started: true, shutdownProven: false,
    infrastructureUnknown: true, terminalReason: 'author-record-unverified', stopReason: 'unproved-shutdown' }; }
  if (!session.cleanupOK) return { status: 'infra-invalid', disposition: 'infra-invalid', started: true,
    shutdownProven: false, premiumRequests: session.premiumRequests, infrastructureUnknown: true,
    terminalReason: 'unproved-author-shutdown', stopReason: 'unproved-shutdown' };
  const raw = session.raw;
  if (['CONTAMINATED_CATALOG', 'CONTAMINATED_SURFACE'].includes(raw.failure?.code) ||
      raw.rejectedPermissions > 0 || raw.mediation?.unmediated?.outside > 0 || raw.writtenElsewhere?.length > 0) {
    return { status: 'infra-invalid', disposition: 'infra-invalid', started: true, shutdownProven: true,
      premiumRequests: session.premiumRequests, contamination: true, terminalReason: 'author-isolation-violation' };
  }
  let artifact = { valid: false, candidateDigest: null };
  let collectionFailed = false;
  try {
    if (session.status === 'completed' && session.cleanupOK && session.isolationOK && execution.code === 0) {
      const result = outputJson(execution);
      need(result.exitCode === 0 && result.validation?.ok === true && result.attempts?.length === 1 &&
        result.usage?.sessions === 1 && empty(result.warnings), 'Author output or cleanup did not verify');
      artifact = frozenArtifact(root, slot, p.output);
    } else if (session.status === 'timed_out' && session.cleanupOK) {
      const source = recoveredAuthorFiles(session);
      artifact = frozenArtifact(root, slot, source);
      session.recoveryVerified = true;
    }
  } catch { collectionFailed = true; }
  try {
    verifyAuthorRuntime(operator, registration, slot.arm);
    verifySources(registration);
  } catch {
    return { status: 'infra-invalid', disposition: 'infra-invalid', started: true, shutdownProven: true,
      premiumRequests: session.premiumRequests, contamination: true, terminalReason: 'author-source-changed', stopReason: 'source-change' };
  }
  if (collectionFailed) return {
    status: session.status === 'timed_out' ? 'timeout' : 'infra-invalid',
    disposition: session.status === 'timed_out' ? 'timeout' : 'infra-invalid',
    started: true, shutdownProven: true, infrastructureUnknown: true, premiumRequests: session.premiumRequests,
    terminalReason: session.status === 'timed_out' ? 'hang-timeout' : 'author-collection-unverified',
  };
  return copilotAuthorOutcome(session, execution.code, artifact);
}
export function previewRequest(root, registration, slot) {
  return Object.freeze({ runRoot: root, registrationDigest: registration.registrationDigest, slotId: slot.slotId, dryRun: true });
}
function postNativeCheck(registration, request, sent, native, item, paths) {
  if (native.started !== true) return null;
  const failed = (terminalReason, stopReason) => ({
    ...nativeEvidence(native), status: 'infra-invalid', disposition: 'infra-invalid', contamination: true,
    terminalReason, ...(stopReason ? { stopReason } : {}),
  });
  try { verifySources(registration); } catch { return failed('source-change', 'source-change'); }
  try {
    need(digest(nativeRequest({ ...request, dryRun: false }).options) === digest(sent), 'Post-slot binding changed');
  } catch { return failed('binding-changed', 'custody'); }
  if (item) {
    try {
      const file = path.join(paths.workspace, 'input.json');
      if (!exists(file)) return failed('fixture');
      if (sha256(readPrivateBytes(file)) !== item.inputSha256) return failed('fixture');
    } catch { return failed('post-slot-unverified', 'custody'); }
  }
  return null;
}
async function nativeAuthor(root, registration, slot, prepared, interrupted, reserved, stalls, deps) {
  const p = prepared ?? setupSlot(root, slot), request = previewRequest(root, registration, slot);
  if (!prepared) {
    const preview = await deps.runCreatorValidationSlot(request);
    need(preview.status === 'dry-run' && preview.localCommand?.numTurns === 0 &&
      preview.localCommand.totalCostUsd === 0, 'Native author zero-generation preview failed');
  }
  if (interrupted()) throw new StudyStop('operator-interruption');
  reserve(root, registration, slot, reserved);
  const live = { ...request, dryRun: false }, sent = nativeRequest(live).options;
  const native = await liveNative(live, stalls, deps);
  const failed = postNativeCheck(registration, live, sent, native);
  if (failed) return failed;
  let artifact = { valid: false, candidateDigest: null };
  try {
    if (nativeUsable(native)) {
      collectedWorkspace(p, native);
      artifact = frozenArtifact(root, slot, path.join(p.workspace, 'seat-rotation'));
    }
  } catch {
    return { ...nativeEvidence(native), status: 'infra-invalid', disposition: 'infra-invalid',
      infrastructureUnknown: true, terminalReason: 'author-collection-unverified' };
  }
  return nativeAuthorOutcome(native, artifact);
}
export function prepareExecutionFiles(root, registration, operator, slot, lock) {
  const p = setupSlot(root, slot), item = registration.cases.find(c => c.id === slot.caseId);
  // The case loader is reached only after the complete immutable author lock.
  let material;
  try {
    need(readAuthorLock(root, registration).lockDigest === lock.lockDigest, 'Author lock changed before case exposure');
    material = loadCommittedCase(operator.custodyRoot, item);
  } catch { throw new StudyStop('custody'); }
  const input = JSON.parse(material.input);
  writeNewFiles([[path.join(p.workspace, 'input.json'), material.input],
    [path.join(p.base, 'request.json'), canonical({ schema: 1, registrationDigest: registration.registrationDigest,
      lockDigest: lock.lockDigest, slotId: slot.slotId, prompt: material.prompt.toString('utf8') })]]);
  const request = previewRequest(root, registration, slot);
  return { paths: p, item, input, slot, request,
    candidateDigest: slot.arm === 'none' ? null : lock.drafts.find(d => d.slotId === `author-${slot.draft}-${slot.arm}`).candidateDigest };
}
async function prepareExecution(root, registration, operator, slot, lock, deps = REAL_DEPS) {
  const prepared = prepareExecutionFiles(root, registration, operator, slot, lock);
  const { request } = prepared;
  const preview = await deps.runCreatorValidationSlot(request);
  need(preview.status === 'dry-run' && preview.localCommand?.numTurns === 0 &&
    preview.localCommand.totalCostUsd === 0, 'Native execution preview failed');
  return { ...prepared, preview };
}
async function liveExecution(root, registration, prepared, reserved, stalls, deps) {
  const { paths: p, item, input, slot, request, candidateDigest } = prepared;
  reserve(root, registration, slot, reserved);
  const live = { ...request, dryRun: false }, sent = nativeRequest(live).options;
  const native = await liveNative(live, stalls, deps);
  const failed = postNativeCheck(registration, live, sent, native, item, p);
  if (failed) return { ...failed, candidateDigest };
  let grade = null;
  try {
    if (nativeUsable(native)) {
      const files = collectedWorkspace(p, native);
      if (!files.has('input.json') || sha256(files.get('input.json')) !== item.inputSha256) {
        return { ...nativeEvidence(native), status: 'infra-invalid', contamination: true, terminalReason: 'fixture' };
      }
      if (item.kind !== 'negative') grade = gradeSeatOutput({ input, files });
    }
  } catch {
    return { ...nativeEvidence(native), status: 'infra-invalid', infrastructureUnknown: true,
      terminalReason: 'collection-or-grader-unverified', candidateDigest };
  }
  return { ...nativeOutcome(native, slot, item.kind, grade), candidateDigest };
}

const ROOT_FIELDS = ['root', 'registrationDigest', 'creatorRoots', 'nodePath', 'runtimePath', 'custodyRoot', 'brief'];
function createRoot(input, purpose) {
  fields(input, ROOT_FIELDS, ['dryRun']);
  const registration = readRegistration(input.registrationDigest);
  fields(input.creatorRoots, ARMS);
  need(typeof input.brief === 'string' && sha256(input.brief) === registration.briefSha256, 'Wrong author brief');
  const parent = privateDirectory(path.dirname(input.root));
  need(path.join(parent, path.basename(input.root)) === input.root, 'Noncanonical run root');
  need([input.custodyRoot, ...Object.values(input.creatorRoots)].every(p => typeof p === 'string' &&
    path.isAbsolute(p) && disjointPaths(input.root, p)), 'Run root overlaps custody or source');
  const root = makePrivate(input.root);
  const operator = { schema: 1, registrationDigest: input.registrationDigest, creatorRoots: input.creatorRoots,
    nodePath: input.nodePath, runtimePath: input.runtimePath, custodyRoot: input.custodyRoot };
  writeNew(path.join(root, 'operator.json'), operator);
  writeNew(path.join(root, 'registration.json'), registration);
  for (const name of ['slots', 'reservations', 'receipts', 'drafts']) makePrivate(path.join(root, name));
  fs.writeFileSync(path.join(root, 'brief.txt'), input.brief, { flag: 'wx', mode: 0o600 });
  g.requirePrivate(path.join(root, 'brief.txt'));
  writeNew(path.join(root, 'run-start.json'), { schema: 1, registrationDigest: input.registrationDigest, singleUse: true, purpose });
  return { root, registration, operator };
}

/** Default invocation is a pure unpaid plan. Live calls claim a NEW private
 * root. Authors/development are serial; concurrent finals require their proof. */
export const REAL_DEPS = Object.freeze({ runCreatorValidationSlot, cli });
export const runStudy = input => runStudyWith(REAL_DEPS, input);
export async function runStudyWith(deps, input = {}) {
  fields(deps, ['runCreatorValidationSlot', 'cli']);
  need(typeof deps.runCreatorValidationSlot === 'function' && typeof deps.cli === 'function', 'Invalid study dependencies');
  deps = Object.freeze({ ...deps });
  fields(input, [], ['dryRun', ...ROOT_FIELDS]);
  const dryRun = input.dryRun === undefined ? true : input.dryRun;
  need(typeof dryRun === 'boolean', 'Invalid dry-run selector');
  if (dryRun) return { dryRun: true, settings: SETTINGS, slots: schedule(), concurrency: SETTINGS.executionConcurrency };
  const { root, registration, operator } = createRoot(input, 'study');
  const receipts = [], drafts = [], reserved = [], stalls = new Map();
  let stopped = false, stopReason = null, lock = null, concurrencyProofDigest = null, actualConcurrency = 0, executionConcurrencyLimit = 1;
  let interrupted = false;
  let preparedAuthor;
  const halt = reason => { stopped = true; stopReason ??= reason; };
  const interrupt = () => { interrupted = true; halt('operator-interruption'); };
  const stoppedResult = () => ({ status: 'not-started', disposition: 'not-started',
    terminalReason: stopReason, stopReason });
  const eligibility = slot => dependentOutcome(slot, lock);
  const exceptionResult = (slot, error) => {
    const consumed = exists(pathsFor(root, slot).reservation);
    const reason = error instanceof StudyStop ? error.reason : consumed ? 'runner-exception' : 'preflight';
    return { status: consumed ? 'infra-invalid' : 'not-started', disposition: consumed ? 'infra-invalid' : 'not-started',
      started: consumed, contamination: ['source-change', 'contamination'].includes(reason),
      infrastructureUnknown: consumed, terminalReason: reason, stopReason: reason };
  };
  const finish = (slot, result) => {
    const unknown = receipts.filter(r => r.unattributable).length + (result.unattributable === true ? 1 : 0);
    if (result.unattributable === true && stopReasonFor(result) === null && unknownCapExceeded(unknown, registration.slots.length)) {
      result = { ...result, stopReason: 'unknown-session-cap' };
    }
    const reason = stopReasonFor(result);
    if (reason) halt(reason);
    if (result.started) actualConcurrency = Math.max(actualConcurrency, 1);
    if (slot.phase === 'author') drafts.push({ slotId: slot.slotId, status: result.disposition ?? result.status,
      candidateDigest: result.candidateDigest ?? null });
    receipts.push(persistReceipt(root, registration, slot,
      { ...result, runnerMaxStallMs: stalls.get(slot.slotId) ?? null }, lock?.lockDigest ?? null));
  };
  const verify = () => {
    try { verifySources(registration); } catch { throw new StudyStop('source-change'); }
  };
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  try {
    try {
      const firstNative = registration.slots.find(s => s.phase === 'author' && s.arm === 'anthropic');
      const paths = setupSlot(root, firstNative);
      const proof = await deps.runCreatorValidationSlot(previewRequest(root, registration, firstNative));
      need(proof.status === 'dry-run' && proof.localCommand?.numTurns === 0 &&
        proof.localCommand.totalCostUsd === 0 && proof.cleanup?.descendantsAbsent === true,
      'Actual binder zero-generation proof failed');
      preparedAuthor = { slotId: firstNative.slotId, paths };
      writeNew(path.join(root, 'native-zero-generation.json'), { schema: 1,
        registrationDigest: registration.registrationDigest, slotId: firstNative.slotId,
        numTurns: proof.localCommand.numTurns, estimatedUsd: proof.localCommand.totalCostUsd });
    } catch { halt('preflight'); }
    for (const slot of registration.slots.filter(s => s.phase !== 'final')) {
      let result;
      if (slot.sequence === 19) {
        lock = createLock(registration, drafts);
        writeNew(path.join(root, 'author-lock.json'), lock);
      }
      result = stopped ? stoppedResult() : eligibility(slot);
      if (!result) {
        try {
          verify();
          if (slot.phase === 'author') result = slot.arm === 'anthropic' ?
              await nativeAuthor(root, registration, slot, preparedAuthor?.slotId === slot.slotId ? preparedAuthor.paths : null,
                () => interrupted, reserved, stalls, deps) :
              await copilotAuthor(root, registration, operator, slot, input.brief, () => interrupted, reserved, deps);
          else {
            const prepared = await prepareExecution(root, registration, operator, slot, lock, deps);
            result = stopped ? stoppedResult() : await liveExecution(root, registration, prepared, reserved, stalls, deps);
          }
        } catch (error) { result = exceptionResult(slot, error); }
      }
      finish(slot, result);
    }

    const finals = registration.slots.filter(s => s.phase === 'final'), preflighted = new Map();
    if (!stopped) {
      const eligible = finals.filter(slot => eligibility(slot) === null);
      const first = eligible.slice(0, SETTINGS.executionConcurrency);
      try {
        verify();
        // Wait for every preview, including after one fails; no native process
        // is abandoned and no paid call is released before this proof.
        const outcomes = await Promise.allSettled(first.map(slot => prepareExecution(root, registration, operator, slot, lock, deps)));
        const failed = outcomes.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        const prepared = outcomes.map(result => result.value);
        const proof = concurrencyProof(registration, prepared, eligible);
        writeNew(path.join(root, 'concurrency-proof.json'), proof);
        concurrencyProofDigest = proof.proofDigest;
        executionConcurrencyLimit = proof.effectiveLimit;
        for (const item of prepared) preflighted.set(item.slot.slotId, item);
      } catch (error) { halt(error instanceof StudyStop ? error.reason : 'preflight'); }
    }

    const queue = new FinalDispatchQueue(finals, executionConcurrencyLimit), active = new Map();
    let fatal = null;
    try {
      while ((!stopped && !fatal && queue.index < finals.length) || active.size > 0) {
        if (interrupted) halt('operator-interruption');
        if (stopped) queue.stop(stopReason);
        const slot = !fatal ? queue.take() : null;
        if (!slot) {
          if (!active.size) break;
          await Promise.race(active.values());
          continue;
        }
        const skip = eligibility(slot);
        if (skip) { finish(slot, skip); queue.settle(slot.slotId); continue; }
        let prepared;
        try {
          verify();
          prepared = preflighted.get(slot.slotId) ?? await prepareExecution(root, registration, operator, slot, lock, deps);
        } catch (error) {
          finish(slot, exceptionResult(slot, error)); queue.settle(slot.slotId); continue;
        }
        if (stopped || interrupted) {
          finish(slot, stoppedResult()); queue.settle(slot.slotId); continue;
        }
        actualConcurrency = Math.max(actualConcurrency, active.size + 1);
        // Reservation happens synchronously inside liveExecution before its
        // first await. This single dispatcher preserves registered send order.
        const task = (async () => {
          let result;
          try { result = await liveExecution(root, registration, prepared, reserved, stalls, deps); }
          catch (error) { result = exceptionResult(slot, error); }
          finish(slot, result);
        })().catch(error => { fatal = error; halt('persistence-or-report-failure'); })
          .finally(() => { queue.settle(slot.slotId); active.delete(slot.slotId); });
        active.set(slot.slotId, task);
      }
    } finally {
      await Promise.allSettled(active.values());
    }
    if (fatal) throw fatal;
    const recorded = new Set(receipts.map(receipt => receipt.slotId));
    for (const slot of finals) if (!recorded.has(slot.slotId)) finish(slot, stoppedResult());
    receipts.sort((a, b) => a.sequence - b.sequence);
    need(lock && receipts.length === 364, 'Incomplete disposition list');
    const uncertainty = uncertaintySummary(receipts);
    const rows = receipts.map(r => r.row);
    const report = analyze(rows, analysisOptions(registration, { stopped, ...uncertainty }));
    const published = { schema: 1, registrationDigest: registration.registrationDigest, lockDigest: lock.lockDigest,
      stopped, stopReason, ...uncertainty, concurrencyProofDigest, executionConcurrencyLimit,
      credits: SETTINGS.credits, concurrency: actualConcurrency, runnerMaxStallMs: maximumStall(stalls), receipts, report };
    writeNew(path.join(root, 'report.json'), published);
    return published;
  } catch {
    const incomplete = { schema: 1, registrationDigest: registration.registrationDigest,
      lockDigest: lock?.lockDigest ?? null, stopped: true, stopReason: 'persistence-or-report-failure',
      ...uncertaintySummary(receipts), credits: SETTINGS.credits, concurrency: actualConcurrency,
      concurrencyProofDigest, executionConcurrencyLimit, runnerMaxStallMs: maximumStall(stalls),
      receipts: receipts.sort((a, b) => a.sequence - b.sequence) };
    // A new basename only; an ambiguous receipt is never overwritten or resumed.
    writeNew(path.join(root, 'stopped-incomplete.json'), incomplete);
    return incomplete;
  } finally {
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
  }
}

export function rehearsalLock(registration, stubDigest) {
  return createLock(registration, registration.slots.filter(slot => slot.phase === 'author').map(slot => ({
    slotId: slot.slotId, status: slot.draft === 1 && ['baseline', 'candidate'].includes(slot.arm) ? 'frozen' : 'not-started',
    candidateDigest: slot.draft === 1 && ['baseline', 'candidate'].includes(slot.arm) ? stubDigest : null,
  })));
}

/** Rehearsal roots are exclusive and cannot be reused by runStudy. No
 * reservation, live authoring or live native execution is reachable here. */
export async function rehearse(input) {
  fields(input, ROOT_FIELDS);
  const { root, registration, operator } = createRoot(input, 'rehearsal');
  const checks = { copilotPresteps: false, nativeAuthor: false, authorLock: false, development: false, noReservations: false };
  const slotIds = [], counts = { copilotDryRuns: 0, copilotDoctors: 0, nativeAuthorPreviews: 0, nativeExecutionPreviews: 0 };
  let ready = false, offering = null;
  try {
    for (const arm of ['baseline', 'candidate']) {
      const slot = registration.slots.find(row => row.phase === 'author' && row.arm === arm && row.draft === 1);
      await prepareCopilotAuthor(root, registration, operator, slot, input.brief);
      slotIds.push(slot.slotId); counts.copilotDryRuns++; counts.copilotDoctors++;
    }
    checks.copilotPresteps = true;
    offering = verifyAnthropicOffering(operator.creatorRoots.anthropic, registration.creators.anthropic.files);
    const author = registration.slots.find(slot => slot.slotId === 'author-1-anthropic');
    const authorPaths = setupSlot(root, author);
    const preview = await REAL_DEPS.runCreatorValidationSlot(previewRequest(root, registration, author));
    need(Object.values(previewChecks(registration, [{ slot: author, paths: authorPaths, preview, candidateDigest: null }])).every(Boolean),
      'Rehearsal author preview failed');
    checks.nativeAuthor = true; counts.nativeAuthorPreviews++; slotIds.push(author.slotId);

    const stub = Buffer.from('---\nname: seat-rotation\ndescription: Rehearsal stub for the seat-rotation catalog.\n---\n' +
      'REHEARSAL STUB ONLY. This is not a study draft and provides no task solution.\n');
    const files = new Map([['SKILL.md', stub]]), stubDigest = nativeChecks.treeDigest(files);
    nativeChecks.passive(files, 'seat-rotation', stubDigest);
    for (const arm of ['baseline', 'candidate']) {
      const parent = makePrivate(path.join(root, 'drafts', `author-1-${arm}`));
      const folder = makePrivate(path.join(parent, 'seat-rotation'));
      const file = path.join(folder, 'SKILL.md'), fd = fs.openSync(file, 'wx', 0o400);
      try { g.requirePrivate(file); fs.writeFileSync(fd, stub); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.chmodSync(file, 0o400);
    }
    const lock = rehearsalLock(registration, stubDigest);
    writeNew(path.join(root, 'author-lock.json'), lock);
    checks.authorLock = true;
    const development = ['none', 'baseline', 'candidate'].map(arm =>
      registration.slots.find(slot => slot.phase === 'development' && slot.arm === arm));
    const outcomes = await Promise.allSettled(development.map(slot =>
      prepareExecution(root, registration, operator, slot, lock)));
    counts.nativeExecutionPreviews = outcomes.filter(result => result.status === 'fulfilled').length;
    slotIds.push(...development.map(slot => slot.slotId));
    need(outcomes.every(result => result.status === 'fulfilled'), 'Rehearsal development preview failed');
    need(Object.values(previewChecks(registration, outcomes.map(result => result.value))).every(Boolean),
      'Rehearsal development isolation not proved');
    checks.development = true;
    checks.noReservations = fs.readdirSync(path.join(root, 'reservations')).length === 0;
    need(checks.noReservations, 'Rehearsal unexpectedly consumed a slot');
    ready = true;
  } catch { /* Private preview records retain details; public output carries no payloads. */ }
  const proof = { schema: 1, registrationDigest: registration.registrationDigest, rehearsalOnly: true,
    ready, checks, slotIds, counts, generationCommands: 0, anthropicOffering: offering };
  const summary = { ...proof, proofDigest: digest(proof) };
  writeNew(path.join(root, 'rehearsal-proof.json'), summary);
  return summary;
}
