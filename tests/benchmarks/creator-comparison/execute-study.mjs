// Operator only. Importing this module never opens custody, starts a host, or reads a login.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { plan, report } from './study.mjs';
import { nativeGuards } from './claude-native.mjs';
import { OUTSIDE_ACCESS, UNATTRIBUTABLE } from './study-stops.mjs';
// The transport's newer guard reasons are recorded under this study's original 'contamination' label.
export const contaminationReason = reason => [OUTSIDE_ACCESS, UNATTRIBUTABLE].includes(reason) ? 'contamination' : reason;

const here = path.dirname(fileURLToPath(import.meta.url)), checkout = path.resolve(here, '..', '..', '..');
const AMENDMENT = '4fa596004d8618da07e267f67c5578b15ee97c6f370a15a1b971c0952c381b76';
const RUNTIME = '29b87c03b2a8c0342c5c72d3a2c25414012945d4092d8a32bfb27f05597e8d1c';
const artifact = { 'recipe-scale': 'recipe.json', 'calendar-conflicts': 'conflicts.json', 'bibliography-index': 'bibliography.json' };
const sha = b => createHash('sha256').update(b).digest('hex');
const digest = value => sha(JSON.stringify(value));
const text = b => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
const json = v => JSON.stringify(v, null, 2) + '\n';
const idName = s => s.replaceAll(':', '_');
const empty = v => Array.isArray(v) && v.length === 0;
const count = n => Number.isSafeInteger(n) && n >= 0;
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const setIs = (a, b) => Array.isArray(a) && equal([...a].sort(), [...b].sort());
function need(ok, reason = 'harness') { if (!ok) throw new Error(reason); }
const exists = f => fs.lstatSync(f, { throwIfNoEntry: false }) !== undefined;
const goodName = s => !!s && s !== '.' && s !== '..' && !/[\\/:*?"<>|\x00-\x1f]|[ .]$/.test(s) &&
  !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\.|$)/i.test(s);
function local(p) {
  need(typeof p === 'string' && p.length <= 4096 && (process.platform === 'win32' ? /^[a-z]:[\\/]/i : /^\/(?!\/)/).test(p) &&
    p.slice(path.parse(p).root.length).split(process.platform === 'win32' ? /[\\/]/ : '/').every(goodName), 'absolute local path required');
  return path.resolve(p);
}
const inside = (a, b) => { const r = path.relative(a, b); return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep); };
const disjoint = (a, b) => !inside(a, b) && !inside(b, a);
const { directory } = nativeGuards;
const bytes = (f, max = 4 * 1024 * 1024) => nativeGuards.bytes(f, max);
function privateRoot(d) {
  directory(d);
  for (let p = d; ; p = path.dirname(p)) {
    need(!exists(path.join(p, '.git')), 'private root must be outside any checkout');
    if (path.dirname(p) === p) break;
  }
  if (process.platform === 'win32') nativeGuards.requirePrivate(d);
  else {
    const st = fs.statSync(d);
    need(process.geteuid?.() === st.uid && !(st.mode & 0o077), 'private run root required');
  }
}
const read = f => JSON.parse(text(bytes(f)));
function mkdir(d) { directory(path.dirname(d)); fs.mkdirSync(d, { mode: 0o700 }); }
function put(f, b) {
  directory(path.dirname(f));
  fs.writeFileSync(f, b, { flag: 'wx', mode: 0o600, flush: true });
}
const save = (f, v) => put(f, json(v));
function names(d) {
  const list = [], h = fs.opendirSync(directory(d));
  try { let e; while ((e = h.readSync())) { need(list.length < 256, 'tree too large'); list.push(e.name); } } finally { h.closeSync(); }
  need(list.every(goodName) && new Set(list.map(s => s.toLowerCase())).size === list.length, 'ambiguous directory');
  return list;
}
function inventory(d, directories = []) {
  const files = [];
  let entries = 0, size = 0;
  function walk(rel) {
    for (const n of names(path.join(d, rel))) {
      need(++entries <= 256, 'tree too large');
      const p = rel ? `${rel}/${n}` : n, f = path.join(d, p);
      if (fs.lstatSync(f).isDirectory()) { directories.push(p); walk(p); }
      else {
        const b = bytes(f);
        need((size += b.length) <= 16 * 1024 * 1024, 'tree too large');
        files.push({ path: p, sha256: sha(b), bytes: b.length });
      }
    }
  }
  walk(''); directories.sort();
  return files.sort((a, b) => a.path < b.path ? -1 : 1);
}
const treeDigest = files => sha(files.map(f => `${f.path}\0${f.sha256}\n`).join(''));
function copyListed(src, dest, files) {
  for (const f of files) {
    let d = dest;
    for (const part of f.path.split('/').slice(0, -1)) { d = path.join(d, part); if (!exists(d)) mkdir(d); }
    const b = bytes(path.join(src, f.path));
    need(sha(b) === f.sha256 && b.length === f.bytes, 'copy source changed');
    put(path.join(dest, f.path), b);
  }
}
function publicBinding(expected) {
  const a = read(path.join(here, 'execution-amendment.json')), p = plan(expected.commitmentDigest);
  need(digest(a) === AMENDMENT && (expected.amendmentSha256 ?? AMENDMENT) === AMENDMENT &&
    p.binding === 'BOUND' && p.planDigest === expected.planDigest && a.basePlanDigest === p.planDigest &&
    a.holdoutCommitment === p.inputs.commitmentDigest && a.holdoutCommitment === expected.commitmentDigest &&
    equal(p, read(path.join(here, 'preregistration.json'))), 'public protocol or amendment mismatch');
  return p;
}
const envelope = (p, rows) => ({ schema: 1, planDigest: p.planDigest, rows });
function draftDir(root, slot) { return path.join(root, 'drafts', slot.briefId, slot.offering); }
function candidate(root, slot) { return path.join(draftDir(root, slot), 'candidate', slot.briefId); }
function readDrafts(root, p) {
  const seals = [], rows = [];
  for (const slot of p.rows.filter(s => s.phase === 'draft')) {
    const b = bytes(path.join(draftDir(root, slot), 'draft-status.json'), 64 * 1024), v = JSON.parse(text(b));
    const e = v.rows ? v : envelope(p, [v]);
    need(e.rows.length === 1 && e.rows[0].slotId === slot.slotId, 'wrong draft receipt');
    report(p, [e]);
    const row = e.rows[0], directories = [], files = row.status === 'frozen' ? inventory(candidate(root, slot), directories) : [];
    if (row.status === 'frozen') need(files.some(f => f.path === 'SKILL.md') && !directories.some(d => /^evals$/i.test(d)) &&
      treeDigest(files) === row.candidateDigest, 'frozen draft differs from original');
    rows.push(row); seals.push({ slotId: row.slotId, receiptSha256: sha(b), files, directories });
  }
  const drafts = envelope(p, rows), { lockDigest } = report(p, [drafts]);
  need(hex(lockDigest));
  return { drafts, seals, lockDigest };
}

// Pick exactly one preregistered branch per Copilot case. Compatibility is sealed before any case access.
function allocation(p, rows, incompatible) {
  const out = [], byId = new Map(rows.map(r => [r.slotId, r]));
  for (const [id, reason] of Object.entries(incompatible)) {
    const s = p.rows.find(s => s.slotId === id);
    need(s?.draftSlot && byId.get(s.draftSlot)?.status === 'frozen' && ['skill-format', 'tool-surface'].includes(reason), 'bad incompatibility');
  }
  for (const a of p.rows.filter(s => s.phase === 'final' && (s.sequence - 7) % 3 === 0)) {
    const group = p.rows.filter(s => s.caseId === a.caseId && s.host === a.host);
    const eligible = group.filter(s => s.draftSlot && byId.get(s.draftSlot).status === 'frozen' && !incompatible[s.slotId]);
    const branch = eligible.length === 2 ? 'both' : eligible.length ? eligible[0].offering + 'Only' : 'neither';
    const blocks = p.design.copilotPreviews.find(b => b.caseId === a.caseId)[branch];
    for (const s of group) {
      const reason = incompatible[s.slotId] ?? (s.draftSlot && !eligible.includes(s) ? 'no-candidate' :
        s.host === 'copilot' && branch === 'neither' ? 'preflight-failed' : null);
      if (reason) out.push({ slotIds: [s.slotId], skip: { status: incompatible[s.slotId] ? 'incompatible' : 'not-started', reason } });
      else if (s.host === 'claude') out.push({ slotIds: [s.slotId], offering: s.offering });
      else { const block = blocks.find(b => b.slotIds[0] === s.slotId); if (block) out.push(block); }
    }
  }
  const ids = out.flatMap(b => b.slotIds);
  need(ids.length === 36 && new Set(ids).size === 36, 'incomplete allocation');
  return out;
}

function suiteFor(slot, prompt) {
  return { schemaVersion: 1, id: slot.caseId, skillName: slot.briefId, cases: [{ kind: 'execution', id: slot.caseId,
    prompt, fixture: 'fixture', expectedArtifacts: [artifact[slot.briefId]] }] };
}
function nativeArgs(c, dryRun) {
  const n = c.slotIds.length;
  return ['eval', 'run', c.candidateDir, '--suite', c.suiteFile, '--case', c.slot.caseId, '--model', c.model,
    '--activation', 'auto', '--repeats', '1', '--concurrency', '1', '--timeout', '180', '--sandbox-root', c.sandbox,
    '--out', c.out, ...(n === 2 ? ['--baseline', 'none'] : ['--skip-baseline']), '--seed', String(c.seed), '--max-runs', String(n),
    ...(dryRun ? ['--dry-run'] : []), '--json'];
}
const stock = path.join(checkout, 'tools', 'copilot-skill-creator');
const launcher = path.join(checkout, 'skills', 'copilot-skill-creator', 'scripts', 'skillforge.ps1');
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
function stockPins(p, binary = true) {
  need(process.platform === 'win32' && process.arch === 'x64', 'pinned native Windows host required');
  const { rev, tree, version } = p.design.creators.skillforge, { sdk } = p.design.hosts.copilot;
  const git = (...args) => {
    const r = spawnSync('git', ['--no-pager', '--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args],
      { cwd: checkout, encoding: 'utf8', windowsHide: true });
    need(r.status === 0, 'unverified stock checkout'); return r.stdout.trim();
  };
  need(git('rev-parse', `${rev}:tools/copilot-skill-creator`) === tree &&
    !git('diff', '--name-only', '--no-ext-diff', rev, '--', 'tools/copilot-skill-creator', path.relative(checkout, launcher)) &&
    !git('ls-files', '--others', '--exclude-standard', '--', 'tools/copilot-skill-creator/src') &&
    read(path.join(stock, 'package.json')).version === version, 'stock source/launcher pin mismatch');
  const packages = path.join(stock, 'node_modules', '@github');
  for (const n of ['copilot-sdk', 'copilot-sdk-win32-x64']) need(read(path.join(packages, n, 'package.json')).version === sdk, 'SDK pin mismatch');
  if (binary) {
    const bin = path.join(packages, 'copilot-sdk-win32-x64', 'prebuilds', 'win32-x64', 'runtime.node');
    directory(path.dirname(bin)); need(fs.lstatSync(bin).isFile());
    const file = fs.openSync(bin, 'r'), h = createHash('sha256'), buf = Buffer.alloc(1024 * 1024);
    try { let n; while ((n = fs.readSync(file, buf)) > 0) h.update(buf.subarray(0, n)); } finally { fs.closeSync(file); }
    need(h.digest('hex') === RUNTIME, 'runtime binary pin mismatch');
  }
}
// No shell command text or ambient token/environment pass-through. Native sign-in is provisioned by the operator.
function launchStock(c, dryRun) {
  const env = { SKILLFORGE_ROOT: stock };
  for (const k of ['SystemRoot', 'SystemDrive', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
    'HOMEDRIVE', 'HOMEPATH', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP', 'USERNAME', 'OS']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', launcher, ...nativeArgs(c, dryRun)];
  const r = spawnSync(powershell, args, { cwd: c.dir, env, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (!dryRun) { put(path.join(c.dir, 'stdout.txt'), r.stdout ?? ''); put(path.join(c.dir, 'stderr.txt'), r.stderr ?? ''); }
  need(!r.error && r.signal === null && Number.isInteger(r.status), 'native process shutdown not established');
  return { code: r.status, data: JSON.parse(r.stdout.trim()) };
}
function checkPreview(c, r) {
  const d = r.data, n = c.slotIds.length;
  need(r.code === 0 && d.command === 'eval run' && d.schemaVersion === 1 && d.dryRun === true && d.model === c.model &&
    d.activationMode === 'auto' && d.repeats === 1 && d.concurrency === 1 && d.timeoutMs === 180000 && d.maxRuns === n &&
    d.sessions === n && d.trials === n && d.graderSessions === 0 && d.comparisonSessions === 0 && d.graderModel === null &&
    d.blindCompare === false && !d.baseline && equal(d.cases, [c.slot.caseId]) &&
    setIs(d.arms, n === 2 ? ['with_skill', 'without_skill'] : ['with_skill']) &&
    d.suite.id === c.slot.caseId && path.relative(c.suiteFile, d.suite.file) === '' && d.skill.name === c.slot.briefId &&
    path.relative(c.candidateDir, d.skill.dir) === '' && path.relative(c.out, d.outDir) === '', 'native preview differs from locked block');
  return d;
}
function previewStock(c, p) {
  stockPins(p);
  return checkPreview(c, launchStock(c, true)); // No live switch on the standalone test/preview entry point.
}

const armOf = s => s.offering === 'none' ? 'without_skill' : 'with_skill';
const artifactFor = (c, slot) => c.followup === true ? c.outputName : artifact[slot.briefId];
const fileInfo = ({ path, sha256, bytes }) => ({ path, sha256, bytes });
const rowsOf = (c, slot) => ({ slotId: slot.slotId, lockDigest: c.lockDigest,
  candidateDigest: slot.offering === 'none' ? null : c.drafts.rows.find(r => r.slotId === slot.draftSlot).candidateDigest,
  cost: null, elapsedMs: null, selection: null, delivered: null, correct: null });
function accounting(events) {
  const usage = events.filter(e => ['session.shutdown', 'session.usage_checkpoint'].includes(e.type) && count(e.data.totalNanoAiu)).at(-1);
  const totalNanoAiu = usage?.data.totalNanoAiu ?? null, calls = events.filter(e => e.type === 'assistant.usage');
  // A checkpoint is a cumulative subtotal, not another charge. Stock redacts per-call copilotUsage.
  const complete = usage?.type === 'session.shutdown' && usage.data.shutdownType === 'routine' && calls.length > 0 &&
    calls.every(e => e.data.aiCreditsStatus === 'complete');
  return { totalNanoAiu, source: usage?.type ?? null, cost: complete ? totalNanoAiu / 1e9 : null };
}
function nativeSelection(r, events, slot) {
  const offered = !!slot.draftSlot, expected = `candidate.snapshot/${slot.briefId}/SKILL.md`;
  const invoked = events.filter(e => e.type === 'skill.invoked');
  need(invoked.length === r.activatedSkills.length && (!invoked.length || offered), 'contamination');
  for (const [i, e] of invoked.entries()) {
    const a = r.activatedSkills[i], raw = e.data.path?.replaceAll('\\', '/');
    need(a.eventId === e.id && a.matchesExpected && a.name === slot.briefId && a.path === expected &&
      e.data.name === a.name && raw === `<benchmark>/${expected}` && a.trigger === (e.data.trigger ?? 'unknown'), 'contamination');
    need(!['user-invoked', 'context-load'].includes(a.trigger), 'forced');
  }
  need(r.activationMode === 'auto' && r.activation.verdict !== 'forced', 'forced');
  need(r.activationCrossCheck.agrees !== false, 'contamination');
  if (!offered) return null;
  if (invoked.some(e => e.data.trigger === 'agent-invoked')) {
    need(r.activation.verdict === 'invoked', 'contamination'); return 'selected';
  }
  return !invoked.length && r.activation.verdict === 'not_invoked' && r.status === 'completed' &&
    events.some(e => e.type === 'session.idle' || e.type === 'assistant.turn_end') ? 'absent' : 'unknown';
}
function checkNativeTrial(c, slot, r, events, grading) {
  const offered = !!slot.draftSlot, expected = `candidate.snapshot/${slot.briefId}/SKILL.md`;
  need(r.sdkVersion === '1.0.34' && r.runtimeVersion === '1.0.112' && r.protocolVersion === 3 && r.model === c.model, 'runtime');
  const usage = events.filter(e => e.type === 'assistant.usage');
  if (r.status === 'timed_out' && !usage.length) return { status: 'timeout', selection: offered ? 'unknown' : null };
  need(usage.length && usage.every(e => e.data.model === c.model) && r.tokenUsage?.apiCalls === usage.length &&
    equal(r.tokenUsage.models, [c.model]), 'runtime');
  need(r.promptSha256 === c.pins.promptSha256 && r.fixtureSha256 === c.fixtureTree && r.isolation.sourceFixtureUnchanged === true, 'fixture');
  need(r.skillName === (offered ? slot.briefId : null) && r.skillSha256 === (offered ? c.candidateDigest : null) &&
    r.skillMdSha256 === (offered ? c.skillMdSha256 : null) && r.isolation.snapshotUnchanged === (offered ? true : null), 'snapshot');
  const expectedCatalog = offered ? [{ name: slot.briefId, path: expected }] : [];
  need(r.catalog.ok && empty(r.catalog.problems) && equal(r.catalog.expected, expectedCatalog) &&
    equal(r.catalog.actual.map(({ name, path }) => ({ name, path })), expectedCatalog) &&
    r.catalog.actual.every(e => e.enabled), 'catalog');
  const tools = ['view', 'glob', 'grep', 'create', 'edit', ...(offered ? ['skill'] : [])];
  need(r.surface?.ok === true && empty(r.surface.problems) && setIs(r.surface.tools, tools) &&
    r.surface.mcpServers?.every(s => ['not_configured', 'disabled'].includes(s.status)) &&
    r.permissionsProfile.policy === 'sandboxed-write' && r.permissionsProfile.toolsProfile === 'read-write' &&
    Object.keys(r.toolCalls.byTool).every(t => tools.includes(t)) && events.filter(e => e.type === 'tool.execution_start')
      .every(e => tools.includes(e.data.toolName)), 'tools');
  need(r.mediation?.unmediated.outside === 0 && r.mediation.unmediated.sessionFolder === 0 &&
    !events.some(e => e.type.startsWith('subagent.') || e.type.startsWith('session.compaction_start')), 'contamination');
  const selection = nativeSelection(r, events, slot);
  if (r.status === 'timed_out' || r.wallTimeMs > 180000) return { status: 'timeout', selection: selection === 'absent' ? 'unknown' : selection };
  if (r.status !== 'completed') return { status: 'infra-invalid', reason: 'session-error', selection: offered && selection !== 'selected' ? 'unknown' : selection };
  need(!r.errors.some(e => /collect the trial.s output/i.test(e.message)), 'collection');
  need(r.validForScoring && empty(r.invalidReasons) && empty(r.errors) && !events.some(e => e.type === 'session.error') &&
    grading.kind === 'execution' && grading.graded && !grading.modelGrader && grading.totalCount === 1 &&
    grading.assertions.length === 1 && grading.assertions[0].id === `artifact:${artifactFor(c, slot)}`, 'harness');
  return { status: 'completed', selection };
}
// Reconstruct from the *attested* saved-output inventory, never from a presumed empty outputs/ folder.
function collectNative(trial, r, c, dest) {
  need(!r.warnings.some(w => /could not save |did not match its recorded hash|not collected as outputs/i.test(w)) &&
    empty(r.deletedFixtureFiles), 'collection');
  const input = r.outputs.filter(f => f.path === 'input.json');
  need(input.length === 1 && input[0].status === 'unchanged' && input[0].sha256 === c.pins.fixtureSha256 &&
    input[0].bytes === c.input.length && !input[0].saved, 'collection');
  const changed = r.outputs.filter(f => f !== input[0]);
  need(changed.every(f => f.saved && f.status === 'created'), 'collection');
  const src = path.join(trial, 'outputs'), actual = exists(src) ? inventory(src) : [];
  const sorted = rows => rows.map(fileInfo).sort((a, b) => a.path < b.path ? -1 : 1);
  need(equal(actual, sorted(changed)), 'collection');
  if (!exists(dest)) { mkdir(dest); put(path.join(dest, 'input.json'), c.input); copyListed(src, dest, actual); }
  const files = inventory(dest);
  need(equal(files, sorted(r.outputs)), 'collection'); return files;
}
async function grade(c, slot, dest, files, evidence) {
  try {
    const { run } = c.followup === true ? await import('./followup/pack.mjs') : await import('./pack.mjs');
    const g = run(['grade', c.pack, c.binding.commitmentDigest, slot.slotId, dest]);
    evidence.grade = g;
    const output = files.find(f => f.path === artifactFor(c, slot));
    need(g.slotId === slot.slotId && g.commitmentDigest === c.binding.commitmentDigest && g.fixtureSha256 === c.pins.fixtureSha256 &&
      equal(inventory(dest), files), 'checker');
    if (['pass', 'incorrect'].includes(g.status)) {
      need(g.delivery === true && g.correctness === (g.status === 'pass') && output && output.sha256 === g.artifactSha256, 'checker');
      return { status: 'graded', delivered: true, correct: g.correctness };
    }
    need(['unsafe', 'missing'].includes(g.status) && g.delivery === false && g.correctness === false && g.artifactSha256 === null &&
      (g.status === 'missing' ? !output : !!output), 'checker');
    return { status: `${g.status}-output`, delivered: false, correct: false };
  } catch { return { status: 'infra-invalid', reason: 'checker', delivered: null, correct: null }; }
}
async function collectCopilot(c, closed) {
  const { data: d, code } = closed, n = c.slots.length, id = d.benchmarkId;
  need([0, 5].includes(code) && d.exitCode === code && d.schemaVersion === 1 && d.command === 'eval run' &&
    /^[0-9]{8}-[0-9]{6}-eval-[a-z0-9-]+-[a-f0-9]{4}$/.test(id) && equal(names(c.out), [id]) &&
    d.planned === n && d.recorded === n && d.aborted === false && empty(d.leftovers), 'incomplete native command; do not replay');
  const root = path.join(c.out, id);
  need(path.relative(root, local(d.runDir)) === '' && (!exists(c.sandbox) || empty(names(c.sandbox))), 'shutdown unconfirmed');
  const { manifestSchema, gradingSchema, runRecordSchema } =
    await import(pathToFileURL(path.join(stock, 'src', 'schemas', 'run.ts')).href);
  const m = manifestSchema.parse(read(path.join(root, 'manifest.json'))), s = c.slot;
  const planned = c.slots.map(slot => ({ evalId: s.caseId, caseKind: 'execution', arm: armOf(slot), trial: 1 })), dirs = [];
  need(m.benchmarkId === id && m.kind === 'eval' && equal(m.tool, { name: 'skillforge', version: '0.2.0' }) &&
    m.model === c.model && m.runtime.sdkVersion === '1.0.34' && m.runtime.runtimeVersion === '1.0.112' && m.runtime.protocolVersion === 3 &&
    m.environment.sandboxRoot === 'custom' && m.environment.tokenSource === null &&
    m.activationMode === 'auto' && m.repeats === 1 && m.concurrency === 1 && m.timeoutMs === 180000 &&
    m.seed === c.seed && m.maxRuns === n && !m.modelGrading && !m.blindComparison && !m.baseline &&
    equal(m.plan, planned) && setIs(m.arms, planned.map(x => x.arm)) && equal(m.selection, { caseIds: [s.caseId], tags: [] }) &&
    m.suite.id === s.caseId && m.suite.sha256 === sha(bytes(c.suiteFile)) && sha(bytes(path.join(root, m.suite.snapshotFile))) === m.suite.sha256 &&
    m.skill.name === s.briefId && m.skill.snapshotSha256 === c.candidateDigest && m.skill.skillMdSha256 === c.skillMdSha256 &&
    equal(names(path.join(root, m.skill.snapshotDir)), [s.briefId]) &&
    equal(inventory(path.join(root, m.skill.snapshotDir, s.briefId), dirs), c.files) && equal(dirs, c.directories), 'native manifest/snapshot mismatch');
  const cases = path.join(root, 'cases'), armDir = path.join(cases, s.caseId);
  need(equal(names(cases), [s.caseId]) && setIs(names(armDir), m.arms), 'unexpected trial');
  let end = -Infinity;
  const observations = [];
  // Check order, complete block identity and teardown of *both* trials before grading either.
  for (const slot of c.slots) {
    const arm = armOf(slot), relative = `cases/${s.caseId}/${arm}/trial-001`, trial = path.join(root, relative);
    need(equal(names(path.join(armDir, arm)), ['trial-001']), 'unexpected repeat');
    const r = runRecordSchema.parse(read(path.join(trial, 'run.json'))), g = gradingSchema.parse(read(path.join(trial, 'grading.json')));
    need(r.runId === `${id}/${s.caseId}/${arm}/trial-001` && r.benchmarkId === id && r.suiteId === s.caseId && r.evalId === s.caseId &&
      r.caseKind === 'execution' && r.arm === arm && r.trial === 1 && r.eventsFile === `${relative}/events.jsonl` &&
      Date.parse(r.startedAt) >= end && Date.parse(r.finishedAt) >= Date.parse(r.startedAt), 'trial identity or chronology');
    end = Date.parse(r.finishedAt);
    need(r.cleanup.stopped === true && r.cleanup.disconnected && r.cleanup.sessionDeleted && r.cleanup.sandboxRemoved &&
      empty(r.cleanup.errors), 'shutdown unconfirmed; stop');
    const eb = bytes(path.join(trial, 'events.jsonl'), 32 * 1024 * 1024);
    const events = text(eb).split('\n').filter(Boolean).map(line => JSON.parse(line));
    need(events.length === r.eventCount && events.every(e => typeof e.type === 'string' && e.data), 'incomplete native events');
    const users = events.filter(e => e.type === 'user.message');
    const noSend = r.status === 'blocked' && r.errors.some(e => e.code === 'CONTAMINATED_CATALOG') && !users.length && !r.tokenUsage;
    need(noSend || (users.length === 1 && sha(users[0].data.content) === c.pins.promptSha256), 'prompt dispatch uncertain; do not replay');
    observations.push({ slot, trial, r, g, events, noSend, eventsSha256: sha(eb) });
  }
  const rows = [], evidence = [];
  for (const { slot, trial, r, g, events, noSend, eventsSha256 } of observations) {
    const row = rowsOf(c, slot), bill = accounting(events);
    const ev = { slotId: slot.slotId, runId: r.runId, eventsSha256, ...bill }; evidence.push(ev); rows.push(row);
    if (noSend) { Object.assign(row, { status: 'not-started', reason: 'preflight-failed' }); continue; }
    Object.assign(row, { elapsedMs: r.wallTimeMs, cost: bill.cost, selection: slot.draftSlot ? 'unknown' : null });
    try { Object.assign(row, checkNativeTrial(c, slot, r, events, g)); }
    catch (e) { Object.assign(row, { status: 'infra-invalid', reason: e.message }); }
    if (row.status !== 'completed') continue;
    const dest = c.collection(slot);
    let files;
    try { files = collectNative(trial, r, c, dest); }
    catch { Object.assign(row, { status: 'infra-invalid', reason: 'collection' }); continue; }
    Object.assign(row, await grade(c, slot, dest, files, ev));
  }
  return { rows, evidence };
}

function claudeArgs(c, dryRun) {
  return { workspace: c.workspace, recordDir: c.recordDir, skillDir: c.candidateDir, skillName: c.slot.draftSlot ? c.slot.briefId : 'none',
    prompt: c.prompt, authoring: false, planDigest: c.binding.planDigest, amendmentSha256: AMENDMENT, slotId: c.slot.slotId,
    candidateDigest: c.candidateDigest, fixtureSha256: c.pins.fixtureSha256, maxUsd: c.maxUsd, dryRun };
}
function checkClaudePreview(c, r) {
  const cmd = r.command;
  need(r.status === 'dry-run' && r.started === false && r.cost === null && r.preflightOK === true && r.catalogOK === true &&
    r.toolsOK === true && r.uncontaminated === true &&
    r.slotId === c.slot.slotId && r.planDigest === c.binding.planDigest && r.amendmentSha256 === AMENDMENT &&
    r.promptSha256 === c.pins.promptSha256 && r.fixtureSha256 === c.pins.fixtureSha256 && r.candidateDigest === c.candidateDigest &&
    r.cleanup?.rootExitedCleanly === true && r.cleanup.descendantsAbsent === true && r.cleanup.privateStageRemoved === true &&
    hex(cmd?.commandDigest) && cmd.model === c.model && cmd.seconds === 180 && cmd.maxUsd === c.maxUsd &&
    cmd.restricted === true && cmd.permissionMode === 'dontAsk' && cmd.localCommand === '/context' &&
    setIs(cmd.tools, ['Read', 'Glob', 'Grep', 'Write', 'Edit', ...(c.slot.draftSlot ? ['Skill'] : [])]), 'Claude preview not cleared');
}
async function collectClaude(c, r, preview) {
  const s = c.slot, row = rowsOf(c, s), ev = { slotId: s.slotId, estimatedUsd: r.estimatedUsd ?? null };
  need(r.slotId === s.slotId && r.planDigest === c.binding.planDigest &&
    r.amendmentSha256 === (c.followup === true ? c.binding.planDigest : AMENDMENT), 'unbound Claude result');
  need((r.started === false && r.cleanup?.processStarted === false) || (r.cleanup?.processStarted === true &&
    typeof r.cleanup.rootExitedCleanly === 'boolean' && r.cleanup.descendantsAbsent === true && r.cleanup.privateStageRemoved === true),
    'shutdown unconfirmed; stop');
  if (r.status === 'not-started') {
    need(r.started === false, 'unknown dispatch');
    Object.assign(row, { status: r.status, reason: ['budget', 'no-authorization', 'host-unavailable'].includes(r.reason) ? r.reason : 'preflight-failed' });
  } else {
    need(r.started === true && ['completed', 'timeout', 'infra-invalid'].includes(r.status) && r.cost === null, 'invalid Claude result');
    Object.assign(row, { elapsedMs: count(r.elapsedMs) ? r.elapsedMs : null, selection: s.draftSlot ? 'unknown' : null });
    if (r.status !== 'completed') {
      const reasons = ['runtime', 'catalog', 'tools', 'snapshot', 'fixture', 'forced', 'contamination', 'compatibility', 'session-error', 'collection', 'harness'];
      Object.assign(row, { status: r.status, ...(r.status === 'timeout' ? {} : { reason: reasons.includes(contaminationReason(r.reason)) ? contaminationReason(r.reason) : 'harness' }) });
    } else {
      try {
        need(count(r.elapsedMs) && r.elapsedMs <= 180000 && r.cleanup.rootExitedCleanly && r.preflightOK === true &&
          equal(r.command, preview.command) && equal(read(path.join(c.recordDir, 'claude-result.json')), r), 'harness');
        need(r.observedModel === c.model, 'runtime');
        need(r.catalogOK === true, 'catalog'); need(r.toolsOK === true, 'tools'); need(r.uncontaminated === true, 'contamination');
        need(r.candidateDigest === c.candidateDigest, 'snapshot');
        need(r.fixtureSha256 === c.pins.fixtureSha256 && r.promptSha256 === c.pins.promptSha256, 'fixture');
        need(s.draftSlot ? ['absent', 'selected', 'unknown'].includes(r.selection) : r.selection === null, 'contamination');
        row.selection = r.selection;
        const files = inventory(c.workspace);
        need(files.find(f => f.path === 'input.json')?.sha256 === c.pins.fixtureSha256 && empty(r.saveWarnings) &&
          Array.isArray(r.inventory) && equal(files, r.inventory.map(fileInfo).sort((a, b) => a.path < b.path ? -1 : 1)), 'collection');
        const dest = c.collection(s);
        if (!exists(dest)) { mkdir(dest); copyListed(c.workspace, dest, files); }
        need(equal(files, inventory(dest)) && equal(files, inventory(c.workspace)), 'collection');
        Object.assign(row, await grade(c, s, dest, files, ev));
      } catch (e) {
        const reason = ['harness', 'runtime', 'catalog', 'tools', 'contamination', 'snapshot', 'fixture'].includes(e.message) ? e.message : 'collection';
        Object.assign(row, { status: 'infra-invalid', reason });
      }
    }
  }
  return { rows: [row], evidence: [ev] };
}

function claimPreview(dir, preview, previewDigest, facts) {
  need(hex(previewDigest) && digest(preview) === previewDigest && equal(preview, read(path.join(dir, 'preview.json'))), 'exact preview required');
  // A reservation survives exceptions and crashes. It does NOT prove the model received a prompt.
  const { planDigest, commitmentDigest, amendmentSha256, lockDigest, slotIds } = preview;
  save(path.join(dir, 'started.json'), { ...facts, planDigest, commitmentDigest, amendmentSha256, lockDigest, slotIds, previewDigest });
}

/**
 * Importable serial operator, not a batch launch script. Caller owns preprovisioned private
 * storage, passive draft review and the verified OS boundary (stock callbacks are NOT one).
 * openStudy({runRoot, pack, runClaudeSlot, maxUsd = 0.15}) reads RUNROOT/run-binding.json.
 * lockDrafts({[incompatibleFinalSlotId]: 'skill-format'|'tool-surface'}) before opening PACK.
 * previewNext() returns the exact private preview and digest; executeNext(digest, {isolated:true,
 * doctorOK:true}) releases ONLY that block. doctorOK attests the stock preflight already ran;
 * for Claude pass claudeRemainingUsd from the coordinator's separate ledger, not an estimate of actual spend.
 * A crash/uncertain start leaves started.json permanently closed to dispatch; collectNext()
 * can ingest a persisted closed.json, never send a prompt. skipNext(reason) permanently records
 * a verified pre-dispatch stop for an unclaimed block. report() returns study.report().
 */
export function openStudy(options) {
  const root = local(options.runRoot), pack = local(options.pack); // Lexical only: no PACK I/O until lock.
  need(disjoint(root, pack) && disjoint(checkout, pack) && disjoint(checkout, root), 'roots must be disjoint');
  privateRoot(root);
  const bindingFile = path.join(root, 'run-binding.json'), bindingBytes = bytes(bindingFile, 65536), binding = JSON.parse(text(bindingBytes));
  need(binding.amendmentSha256 === AMENDMENT && Object.hasOwn(binding, 'planned') &&
    ['planDigest', 'commitmentDigest', 'amendmentSha256'].every(k => options[k] === undefined || options[k] === binding[k]), 'run binding mismatch');
  const p = publicBinding(binding);
  const op = path.join(root, 'operator'), lockFile = path.join(op, 'lock.json'), receipts = path.join(op, 'receipts');
  const draftFile = path.join(receipts, 'drafts.json'), blocks = path.join(op, 'blocks'), collections = path.join(op, 'collections');
  const blockDir = b => path.join(blocks, idName(b.slotIds[0])), receiptFile = b => path.join(receipts, idName(b.slotIds[0]) + '.json');
  const pins = { planDigest: p.planDigest, commitmentDigest: binding.commitmentDigest, amendmentSha256: AMENDMENT };
  function current() {
    need(bytes(bindingFile).equals(bindingBytes), 'run binding changed'); publicBinding(binding);
    return readDrafts(root, p);
  }
  function lockDrafts(incompatible = {}) {
    need(incompatible && typeof incompatible === 'object' && !Array.isArray(incompatible));
    const { drafts, seals, lockDigest } = current();
    const lock = { ...pins, bindingSha256: sha(bindingBytes), lockDigest, seals, incompatible, blocks: allocation(p, drafts.rows, incompatible) };
    if (exists(op)) {
      need(equal(lock, read(lockFile)) && equal(drafts, read(draftFile)), 'existing/partial lock differs'); return lockDigest;
    }
    mkdir(op); mkdir(receipts); mkdir(blocks); mkdir(collections); save(draftFile, drafts); save(lockFile, lock);
    return lockDigest;
  }
  function state() {
    const { drafts, seals, lockDigest } = current(), lock = read(lockFile);
    need(equal(drafts, read(draftFile)) && equal(lock, { ...pins, bindingSha256: sha(bindingBytes), lockDigest, seals,
      incompatible: lock.incompatible, blocks: allocation(p, drafts.rows, lock.incompatible) }), 'draft lock drift');
    const envelopes = [drafts]; let next = null, measuredCredits = drafts.rows.reduce((a, r) =>
      a + (r.slotId.endsWith(':skillforge') ? r.cost ?? 0 : 0), 0);
    for (const b of lock.blocks) {
      if (!exists(receiptFile(b))) { next ??= b; continue; }
      const file = read(receiptFile(b)), e = read(path.join(blockDir(b), 'evidence.json')), start = read(path.join(blockDir(b), 'started.json'));
      need(!next && e.amendmentSha256 === AMENDMENT && e.planDigest === p.planDigest && e.lockDigest === lockDigest &&
        e.startSha256 === digest(start) && e.receiptSha256 === digest(file) && equal(file.rows.map(r => r.slotId), b.slotIds),
      'out-of-order or unbound evidence');
      for (const entry of e.observations) measuredCredits += (entry.totalNanoAiu ?? 0) / 1e9;
      envelopes.push(file);
    }
    return { drafts, seals, lockDigest, next, envelopes, measuredCredits, report: report(p, envelopes) };
  }
  const reqClaude = async args => {
    need(typeof options.runClaudeSlot === 'function', 'real runClaudeSlot callback required');
    return options.runClaudeSlot(args);
  };
  function context(st, stage = false) {
    const b = st.next; need(b, 'no remaining slots');
    const slots = b.slotIds.map(id => p.rows.find(s => s.slotId === id)), slot = slots[0], dir = blockDir(b);
    const c = { ...b, slots, slot, dir, ...st, binding, pack, model: p.design.hosts[slot.host].requestedModel,
      collection: s => path.join(collections, idName(s.slotId)), out: path.join(dir, 'runs'), sandbox: path.join(dir, 'sandboxes'),
      fixtureDir: path.join(dir, 'fixture'), suiteFile: path.join(dir, 'suite.json'), recordDir: path.join(dir, 'record'),
      workspace: path.join(dir, 'workspace'), maxUsd: options.maxUsd ?? 0.15 };
    const fresh = !exists(dir);
    if (fresh && stage) mkdir(dir); else directory(dir);
    if (b.skip) return c;
    privateRoot(pack);
    const marker = bytes(path.join(pack, 'commitment.json'), 64 * 1024);
    need(sha(marker) === binding.commitmentDigest, 'pack commitment mismatch');
    c.pins = JSON.parse(text(marker)).cases.find(r => r.id === slot.caseId);
    const src = path.join(pack, 'final', slot.caseId);
    need(setIs(names(src), ['input.json', 'prompt.txt']), 'unexpected case inputs');
    const prompt = bytes(path.join(src, 'prompt.txt'), 64 * 1024);
    c.input = bytes(path.join(src, 'input.json'), 64 * 1024); c.prompt = text(prompt);
    need(sha(prompt) === c.pins.promptSha256 && sha(c.input) === c.pins.fixtureSha256 && sha(c.prompt) === c.pins.promptSha256, 'case commitment mismatch');
    const fixture = [{ path: 'input.json', sha256: c.pins.fixtureSha256, bytes: c.input.length }];
    c.fixtureTree = treeDigest(fixture);
    const owner = p.rows.find(s => s.phase === 'draft' && s.offering === b.offering && s.briefId === slot.briefId);
    const seal = st.seals.find(d => d.slotId === owner?.slotId);
    c.files = seal?.files ?? []; c.directories = seal?.directories ?? [];
    c.candidateDigest = owner ? treeDigest(c.files) : null;
    c.skillMdSha256 = c.files.find(f => f.path === 'SKILL.md')?.sha256 ?? null;
    c.candidateDir = owner ? path.join(dir, 'offer', slot.briefId) : null;
    const suite = suiteFor(slot, c.prompt);
    if (stage && fresh) {
      mkdir(c.fixtureDir); put(path.join(c.fixtureDir, 'input.json'), c.input);
      if (owner) {
        mkdir(path.dirname(c.candidateDir)); mkdir(c.candidateDir);
        for (const d of c.directories) mkdir(path.join(c.candidateDir, d));
        copyListed(candidate(root, owner), c.candidateDir, c.files);
      }
      if (slot.host === 'copilot') save(c.suiteFile, suite);
      else { mkdir(c.recordDir); mkdir(c.workspace); put(path.join(c.workspace, 'input.json'), c.input); }
    }
    const stagedDirs = [];
    need(equal(names(c.fixtureDir), ['input.json']) && equal(inventory(c.fixtureDir), fixture) &&
      (!owner || (equal(inventory(c.candidateDir, stagedDirs), c.files) && equal(stagedDirs, c.directories))), 'staged fixture or candidate drift');
    if (slot.host === 'copilot') need(bytes(c.suiteFile).equals(Buffer.from(json(suite))), 'staged suite drift');
    else if (!exists(path.join(dir, 'started.json'))) need(equal(names(c.workspace), ['input.json']) && equal(inventory(c.workspace), fixture), 'Claude workspace not pristine');
    return c;
  }
  function previewInfo(c, native) {
    return { ...pins, lockDigest: c.lockDigest, slotIds: c.slotIds, skip: c.skip ?? null, candidateDigest: c.candidateDigest ?? null,
      fixtureSha256: c.pins?.fixtureSha256 ?? null, promptSha256: c.pins?.promptSha256 ?? null, model: c.model,
      ...(c.slot.host === 'copilot' && !c.skip ? { launcher, skillforgeRoot: stock, argv: nativeArgs(c, false) } : {}),
      ...(c.slot.host === 'claude' && !c.skip ? { maxUsd: c.maxUsd, timeoutMs: 180000 } : {}), native };
  }
  async function previewNext() {
    const st = state(); if (!st.next) return null;
    const c = context(st, true), f = path.join(c.dir, 'preview.json');
    need(!exists(path.join(c.dir, 'started.json')), 'already claimed; collect only');
    let preview;
    if (exists(f)) { preview = read(f); need(equal(preview, previewInfo(c, preview.native)), 'preview drift'); }
    else {
      let native = null;
      if (!c.skip && c.slot.host === 'copilot') {
        native = previewStock(c, p); need(!exists(c.out) && !exists(c.sandbox), 'dry run wrote output');
      } else if (!c.skip) {
        need(Number.isFinite(c.maxUsd) && c.maxUsd >= .001 && c.maxUsd <= 0.15, 'Claude command budget');
        native = await reqClaude(claudeArgs(c, true)); checkClaudePreview(c, native);
      }
      preview = previewInfo(c, native); save(f, preview);
    }
    return { previewDigest: digest(preview), preview };
  }
  function record(st, start, rows, evidence) {
    const b = st.next, file = envelope(p, rows); report(p, [...st.envelopes, file]);
    const f = path.join(blockDir(b), 'evidence.json'), e = { ...pins, lockDigest: st.lockDigest, startSha256: digest(start),
      receiptSha256: digest(file), observations: evidence };
    if (exists(f)) need(equal(read(f), e), 'conflicting collection evidence'); else save(f, e);
    save(receiptFile(b), file); return file;
  }
  const stopReasons = ['budget', 'no-authorization', 'host-unavailable', 'preflight-failed', 'stopped'];
  async function collectNext() {
    const st = state(), b = st.next; need(b, 'no remaining slots');
    const start = read(path.join(blockDir(b), 'started.json'));
    need(Object.entries(pins).every(([k, v]) => start[k] === v) && start.lockDigest === st.lockDigest && equal(start.slotIds, b.slotIds), 'unbound start');
    if (start.noSend) {
      need(stopReasons.includes(start.noSend), 'invalid stop');
      return record(st, start, b.slotIds.map(id => ({ ...rowsOf(st, p.rows.find(s => s.slotId === id)),
        ...(b.skip ?? { status: 'not-started', reason: start.noSend }) })), []);
    }
    const c = context(st), closed = read(path.join(c.dir, 'closed.json'));
    const preview = read(path.join(c.dir, 'preview.json'));
    need(start.previewDigest === digest(preview) && equal(preview, previewInfo(c, preview.native)) &&
      closed.previewDigest === start.previewDigest && equal(start.slotIds, c.slotIds), 'command binding mismatch');
    const { rows, evidence } = c.skip ? { rows: [{ ...rowsOf(c, c.slot), ...c.skip }], evidence: [] } :
      c.slot.host === 'copilot' ? await collectCopilot(c, closed.result) : await collectClaude(c, closed.result, preview.native);
    context(state()); // After shutdown/collection: both original and offered snapshots, fixture, protocol and draft seals.
    return record(st, start, rows, evidence);
  }
  function skipNext(reason) {
    const st = state(), b = st.next; need(b && stopReasons.includes(reason), 'expected a documented no-send reason');
    const dir = blockDir(b); if (!exists(dir)) mkdir(dir);
    save(path.join(dir, 'started.json'), { ...pins, lockDigest: st.lockDigest, slotIds: b.slotIds, noSend: reason });
    return collectNext();
  }
  async function executeNext(previewDigest, guard = {}) {
    const st = state(), c = context(st), preview = read(path.join(c.dir, 'preview.json'));
    need(hex(previewDigest) && digest(preview) === previewDigest && equal(preview, previewInfo(c, preview.native)), 'exact preview required');
    if (!c.skip) {
      need(guard.isolated === true, 'verified private host boundary required');
      if (c.slot.host === 'copilot') {
        need(guard.doctorOK === true, 'stock doctor gate required');
        need(st.measuredCredits < 1500 && (st.report.spending.copilot.sumKnown ?? 0) < 1500, 'monitored credit threshold reached');
        stockPins(p); checkPreview(c, { code: 0, data: preview.native });
        need(!exists(c.out) && !exists(c.sandbox), 'occupied native output root');
      } else {
        checkClaudePreview(c, preview.native); need(typeof options.runClaudeSlot === 'function', 'real runClaudeSlot callback required');
        need(Number.isFinite(guard.claudeRemainingUsd) && guard.claudeRemainingUsd >= c.maxUsd &&
          guard.claudeRemainingUsd <= 12 - (st.report.spending.claude.sumKnown ?? 0), 'Claude budget ledger required');
      }
    }
    claimPreview(c.dir, preview, previewDigest, { reservedAt: new Date().toISOString(), isolated: guard.isolated === true, doctorOK: guard.doctorOK === true,
      claudeRemainingUsd: c.slot.host === 'claude' && !c.skip ? guard.claudeRemainingUsd : null });
    const result = c.skip ? null : c.slot.host === 'copilot' ? launchStock(c, false) : await reqClaude(claudeArgs(c, false));
    save(path.join(c.dir, 'closed.json'), { ...pins, previewDigest, result });
    return collectNext();
  }
  return { lockDrafts, previewNext, executeNext, collectNext, skipNext, report: () => state().report };
}

// No host entry point here: synthetic tests can exercise collection and plans without injecting a paid transport.
export const offline = Object.freeze({ allocation, suiteFor, previewStock, nativeSelection, collectNative, accounting, readDrafts, claimPreview });

// Fixed native evidence readers and private filesystem primitives; no v1 run binding or entry point.
export { allocation, accounting, collectCopilot, collectClaude, checkPreview, checkNativeTrial, nativeArgs, stockPins,
  local, disjoint, privateRoot, bytes, read, mkdir, put, save, names, inventory, treeDigest, copyListed, exists };
