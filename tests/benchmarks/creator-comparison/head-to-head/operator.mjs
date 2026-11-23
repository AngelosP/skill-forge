// Head-to-head prototype operator: N first drafts per creator per task, each frozen before any execution, then every
// frozen draft executed R times in Copilot (claude-haiku-5.5, skillforge eval run) plus a no-skill control R times per
// task, graded by the delivery checker. Spend is reserved before each session against a hard ceiling and settled at the
// reported cost (ledger.jsonl). `dry-run` starts no model session. Resume: finished units are read back, never replayed;
// a unit that was claimed but never closed is recorded as interrupted and charged its reservation.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { gradeWorkspace } from '../delivery/checker.mjs';
import { makeCase as deliveryMakeCase } from '../delivery/tasks.mjs';
import { DESIGN as DELIVERY } from '../delivery/operator.mjs';
import { MODELS, AUTHOR_MODELS, CREATORS, ANTHROPIC_DRAFT, authorModelAdapter, brief, wrapped, describeDraft, skillforgeOutcome } from './authoring.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '../../../..');
const stock = path.join(repo, 'tools', 'copilot-skill-creator');
const launcher = path.join(repo, 'skills', 'copilot-skill-creator', 'scripts', 'skillforge.ps1');
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const sha = b => createHash('sha256').update(b).digest('hex');
const digest = v => sha(JSON.stringify(v));
const text = b => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
const empty = a => Array.isArray(a) && !a.length;
function need(ok, message) { if (!ok) throw new Error(message); }

export const H2H = Object.freeze({
  id: 'head-to-head-proto',
  models: MODELS,
  seconds: { author: 300, execution: 180 },
  activation: 'auto',
  usdPerCredit: 0.01,
  // Reservations (USD) taken before each session and released at the reported cost. Skillforge create keeps the
  // delivery maximum; an execution allows 3x the delivery maximum because Haiku 5.5 is new.
  reserve: { skillforge: DELIVERY.costs.authoring.max, anthropic: ANTHROPIC_DRAFT.reserveUsd, execution: 0.03 },
  firstAnthropicPauseUsd: 0.60,
  attempts: 2, // a draft is retried once, and only after a harness-side rejection
});

// ------------------------------------------------------------------------------------------- plan
export const draftLabel = (creator, d) => `${creator}-${d}`;
/** Authoring order alternates creators within each task, Anthropic first, so its cost is known after the first unit.
 *  ideal: optional {taskId: treeDigest} of supplied ideal skills; each becomes a frozen arm with no authoring session.
 *  authorModel: 'sonnet' (design) or 'haiku' (diagnostic). executor: the Copilot executor model (default Haiku 5.5).
 *  reuse: optional { from, digests: {unit: digest} }: every authoring unit re-uses an earlier run's frozen skill. */
export function plan({ tasks, drafts, repeats, seed, concurrency = 2, ideal = null, authorModel = 'sonnet', executor = MODELS.executor, reuse = null, controlRepeats = repeats }) {
  need(Object.hasOwn(AUTHOR_MODELS, authorModel), `--author-model must be one of ${Object.keys(AUTHOR_MODELS).join(', ')}`);
  need(typeof executor === 'string' && /^[a-z0-9][a-z0-9.-]{1,63}$/.test(executor), '--executor-model must be a Copilot model id');
  need(Array.isArray(tasks) && tasks.length >= 1 && new Set(tasks.map(t => t.id)).size === tasks.length, 'tasks must be a non-empty list with unique ids');
  need(Number.isSafeInteger(drafts) && drafts >= 1 && drafts <= 9, '--drafts must be 1..9');
  need(Number.isSafeInteger(repeats) && repeats >= 1 && repeats <= 20, '--repeats must be 1..20');
  need(Number.isSafeInteger(controlRepeats) && controlRepeats >= 1 && controlRepeats <= repeats, '--control-repeats must be 1..--repeats');
  need(Number.isSafeInteger(concurrency) && concurrency >= 1 && concurrency <= 8, '--concurrency must be 1..8');
  need(typeof seed === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(seed), '--seed must be a short token');
  need(ideal === null || tasks.every(t => /^[0-9a-f]{64}$/.test(ideal[t.id] ?? '')), 'every task needs an ideal skill digest');
  const authoring = [], execution = [];
  for (const t of tasks) {
    if (ideal) authoring.push({ unit: `draft:${t.id}:${draftLabel('ideal', 1)}`, task: t.id, creator: 'ideal', draft: 1, candidateDigest: ideal[t.id] });
    for (let d = 1; d <= drafts; d++) for (const creator of CREATORS) {
      authoring.push({ unit: `draft:${t.id}:${draftLabel(creator, d)}`, task: t.id, creator, draft: d, promptSha256: sha(wrapped(creator, t)) });
    }
  }
  // The control rides with the first execution unit of each task: the ideal skill when there is one.
  for (const t of tasks) {
    if (ideal) execution.push({ unit: `exec:${t.id}:${draftLabel('ideal', 1)}`, task: t.id, creator: 'ideal', draft: 1 });
    for (let d = 1; d <= drafts; d++) for (const creator of [...CREATORS].reverse()) {
      execution.push({ unit: `exec:${t.id}:${draftLabel(creator, d)}`, task: t.id, creator, draft: d });
    }
  }
  if (reuse) {
    need(typeof reuse.from === 'string' && authoring.every(u => /^[0-9a-f]{64}$/.test(reuse.digests?.[u.unit] ?? '')), 'reuse: every planned skill needs a frozen digest');
    for (const u of authoring) Object.assign(u, { candidateDigest: reuse.digests[u.unit], reusedFrom: reuse.from });
  }
  const sessions = { authoring: reuse ? 0 : tasks.length * drafts * CREATORS.length, executions: tasks.length * ((2 * drafts + (ideal ? 1 : 0)) * repeats + controlRepeats) };
  const models = { ...AUTHOR_MODELS[authorModel], executor };
  const p = { study: H2H.id, tasks: tasks.map(t => t.id), briefSha256: Object.fromEntries(tasks.map(t => [t.id, sha(brief(t))])),
    drafts, repeats, ...(controlRepeats !== repeats ? { controlRepeats } : {}), seed, models, seconds: H2H.seconds, reserve: H2H.reserve, ideal, reuse: reuse?.from ?? null, authoring, execution, sessions };
  return { ...p, planDigest: digest(p), concurrency };
}
export function formatPlan(p) {
  const n = p.tasks.length, sf = n * p.drafts, an = n * p.drafts;
  return [
    `Head-to-head prototype: ${n} task(s) [${p.tasks.join(', ')}], ${p.drafts} draft(s) per creator, ${p.repeats} repeat(s), seed ${p.seed}`,
    p.reuse ? `  authoring: none; every skill is re-used, frozen by digest, from ${p.reuse}`
      : `  authoring: ${sf} Skillforge (Copilot, ${p.models.skillforge}) + ${an} Anthropic (Claude Code, ${p.models.anthropic}) = ${p.sessions.authoring} sessions`,
    ...(p.ideal ? [`  ideal skill arm: ${n} supplied skill(s), frozen by digest, no authoring session`] : []),
    `  execution: Copilot ${p.models.executor}, ${p.sessions.executions} sessions (every frozen draft${p.ideal ? ' and ideal skill' : ''} x ${p.repeats} + control x ${p.controlRepeats ?? p.repeats} per task), --concurrency ${p.concurrency}`,
    `  reservations: Skillforge draft $${H2H.reserve.skillforge}, Anthropic draft $${H2H.reserve.anthropic} (CLI budget $${ANTHROPIC_DRAFT.budgetUsd}), execution $${H2H.reserve.execution}/session`,
    `  plan digest ${p.planDigest}`, ''].join('\n');
}

// ----------------------------------------------------------------------------------------- ledger
/** Reserve-before-start spend ledger. Unsettled reservations stay charged at their full amount. */
export function createLedger(maxUsd, entries = [], persist = () => {}) {
  need(Number.isFinite(maxUsd) && maxUsd > 0, 'a positive --max-usd is required');
  const list = [...entries];
  const spent = () => {
    const settled = new Map(), reserved = new Map();
    for (const e of list) (e.type === 'settle' ? settled : reserved).set(e.unit, e.usd);
    let s = 0;
    for (const [u, usd] of reserved) s += settled.has(u) ? settled.get(u) : usd;
    for (const [u, usd] of settled) if (!reserved.has(u)) s += usd;
    return Math.round(s * 1e6) / 1e6;
  };
  const add = e => { list.push(e); persist(e); };
  return {
    get entries() { return [...list]; },
    spent,
    open: unit => list.some(e => e.unit === unit && e.type === 'reserve') && !list.some(e => e.unit === unit && e.type === 'settle'),
    fits: usd => spent() + usd <= maxUsd + 1e-9,
    reserve(unit, usd) {
      need(!list.some(e => e.unit === unit), `ledger: ${unit} already has an entry`);
      if (spent() + usd > maxUsd + 1e-9) return false;
      add({ type: 'reserve', unit, usd, at: new Date().toISOString() }); return true;
    },
    settle(unit, usd, source) {
      need(list.some(e => e.unit === unit && e.type === 'reserve') && !list.some(e => e.unit === unit && e.type === 'settle'), `ledger: ${unit} not open`);
      const reserved = list.find(e => e.unit === unit && e.type === 'reserve').usd, rounded = Math.round(usd * 1e6) / 1e6;
      // A settled cost above its reservation is recorded as it is, flagged as an overrun.
      add({ type: 'settle', unit, usd: rounded, source, ...(rounded > reserved ? { overrunUsd: Math.round((rounded - reserved) * 1e6) / 1e6 } : {}), at: new Date().toISOString() });
    },
  };
}

// --------------------------------------------------------------------------------------- execution
export function suiteFor(task, skillName, prompt, outputs) {
  return { schemaVersion: 1, id: task, skillName, cases: [{ kind: 'execution', id: task, prompt, fixture: 'fixture', expectedArtifacts: outputs.map(o => o.name) }] };
}
export const evalArgs = (c, dry) => ['eval', 'run', c.frozen, '--suite', c.suiteFile, '--case', c.task, '--model', c.model ?? MODELS.executor,
  '--activation', H2H.activation, '--repeats', String(c.repeats), '--concurrency', String(c.concurrency), '--timeout', String(H2H.seconds.execution),
  '--sandbox-root', c.sandbox, '--out', c.out, ...(c.withControl ? ['--baseline', 'none'] : ['--skip-baseline']), '--seed', String(c.evalSeed),
  '--max-runs', String(c.sessions), ...(dry ? ['--dry-run'] : []), '--json'];
const sameDir = (a, b) => typeof b === 'string' && path.isAbsolute(b) && path.relative(a, b) === '';
/** Field names that differ between an eval preview and the plan (empty when it matches). */
export function evalPreviewProblems(c, r) {
  const d = r.data ?? {}, arms = c.withControl ? ['with_skill', 'without_skill'] : ['with_skill'];
  const checks = { exitCode: r.code === 0, dryRun: d.dryRun === true, model: d.model === (c.model ?? MODELS.executor), activation: d.activationMode === 'auto',
    repeats: d.repeats === c.repeats, concurrency: d.concurrency === c.concurrency, sessions: d.sessions === c.sessions && d.trials === c.sessions,
    noGrader: d.graderSessions === 0 && d.comparisonSessions === 0, cases: equal(d.cases, [c.task]),
    arms: Array.isArray(d.arms) && equal([...d.arms].sort(), arms), skillDir: sameDir(c.frozen, d.skill?.dir), outDir: sameDir(c.out, d.outDir) };
  return Object.keys(checks).filter(k => !checks[k]);
}
const readEvents = (io, f) => text(io.bytes(f, 32 * 1024 * 1024)).split('\n').filter(Boolean).map(s => JSON.parse(s));
async function schemas() { return import(pathToFileURL(path.join(stock, 'src', 'schemas', 'run.ts')).href); }

/** Grades every trial of one `eval run`. c: {unit, task, draft, withControl, repeats, seed(eval), out, sandbox, suiteFile,
 *  candidateDigest, fixture, outputs, promptSha256, fixtureSha256}. Rows carry costUsd = credits x $0.01, or null. */
export async function collectExecution(io, c, result) {
  const arms = c.withControl ? ['with_skill', 'without_skill'] : ['with_skill'];
  const rows = arms.flatMap(arm => Array.from({ length: c.repeats }, (_, i) => ({ unit: c.unit, task: c.task,
    draft: arm === 'with_skill' ? c.draft : 'control', arm, repeat: i + 1, status: null, reason: null, delivered: null, correct: null,
    strictPass: null, skillLoaded: null, activation: null, costCredits: null, costUsd: null, elapsedMs: null })));
  const unknown = (row, reason, breach = null) => Object.assign(row, { status: 'unknown', reason, ...(breach ? { breach } : {}) });
  const all = (reason, breach) => { for (const r of rows) unknown(r, reason, breach); return { rows, manifest: null }; };
  const d = result.data, id = d?.benchmarkId, n = rows.length;
  if (!(d && Array.isArray(d.leftovers) && empty(d.leftovers) && (!io.exists(c.sandbox) || empty(io.names(c.sandbox))))) return all('cleanup', 'unproved-cleanup');
  if (!([0, 5].includes(result.code) && d.command === 'eval run' && d.planned === n && d.recorded === n && d.aborted === false &&
    typeof id === 'string' && equal(io.names(c.out), [id]))) return all(`harness (exit ${result.code})`);
  const { manifestSchema, runRecordSchema } = io.schemas ?? await schemas(), root = path.join(c.out, id);
  let m;
  try { m = manifestSchema.parse(io.read(path.join(root, 'manifest.json'))); } catch { return all('harness'); }
  if (!(m.model === (c.model ?? MODELS.executor) && m.repeats === c.repeats && m.seed === c.evalSeed && m.suite.sha256 === sha(io.bytes(c.suiteFile)))) return all('manifest');
  const manifest = { skillName: m.skill?.name ?? null, snapshotSha256: m.skill?.snapshotSha256 ?? null, snapshotMatchesFrozen: m.skill?.snapshotSha256 === c.candidateDigest };
  for (const row of rows) {
    const rel = `cases/${c.task}/${row.arm}/trial-${String(row.repeat).padStart(3, '0')}`, trial = path.join(root, rel);
    let r, events;
    try { r = runRecordSchema.parse(io.read(path.join(trial, 'run.json'))); events = readEvents(io, path.join(trial, 'events.jsonl')); }
    catch { unknown(row, 'no-record', 'unproved-cleanup'); continue; }
    if (!(r.cleanup.stopped === true && r.cleanup.disconnected && r.cleanup.sessionDeleted && r.cleanup.sandboxRemoved && empty(r.cleanup.errors))) { unknown(row, 'cleanup', 'unproved-cleanup'); continue; }
    if (!r.mediation || r.mediation.unmediated.outside !== 0) { unknown(row, 'outside-access', 'outside-write'); continue; }
    row.costCredits = io.accounting(events).cost; row.costUsd = row.costCredits == null ? null : row.costCredits * H2H.usdPerCredit;
    row.elapsedMs = r.wallTimeMs; row.activation = r.activation?.verdict ?? null;
    if (row.arm === 'with_skill') row.skillLoaded = row.activation === 'invoked';
    const users = events.filter(e => e.type === 'user.message');
    if (!users.length && r.status === 'blocked') { Object.assign(unknown(row, 'preflight-failed'), { dispatched: false }); continue; }
    if (r.runId !== `${id}/${rel.slice('cases/'.length)}` || r.arm !== row.arm || r.trial !== row.repeat || r.evalId !== c.task ||
      users.length !== 1 || r.promptSha256 !== c.promptSha256 || sha(users[0].data.content) !== c.promptSha256) { unknown(row, 'harness'); continue; }
    if (r.model !== (c.model ?? MODELS.executor) || !equal(r.tokenUsage?.models, [c.model ?? MODELS.executor])) { unknown(row, 'runtime'); continue; }
    if (r.skillSha256 !== (row.arm === 'with_skill' ? manifest.snapshotSha256 : null) || r.isolation.snapshotUnchanged === false) { unknown(row, 'snapshot'); continue; }
    if (r.status === 'timed_out' || r.wallTimeMs > H2H.seconds.execution * 1000) { unknown(row, 'timeout'); continue; }
    if (r.status !== 'completed') { unknown(row, 'session-error'); continue; }
    const files = [];
    let ok = true;
    for (const f of r.outputs) {
      if (f.status === 'unchanged') { ok &&= f.path === 'input.json' && f.sha256 === c.fixtureSha256; files.push({ path: f.path, bytes: c.fixture }); continue; }
      const p = path.join(trial, 'outputs', ...f.path.split('/'));
      const b = f.saved && io.exists(p) ? io.bytes(p) : null;
      ok &&= b !== null && sha(b) === f.sha256 && b.length === f.bytes;
      files.push({ path: f.path, bytes: b ?? Buffer.alloc(0) });
    }
    if (!ok) { unknown(row, 'collection'); continue; }
    const outsideWrites = r.mediation.sessionFolderWrites > 0 || r.mediation.unmediated.outside > 0;
    const graded = gradeWorkspace({ inputs: { 'input.json': c.fixture }, outputs: c.outputs, files, outsideWrites });
    Object.assign(row, { status: 'graded', ...graded, sessionFolderWrites: r.mediation.sessionFolderWrites });
  }
  return { rows, manifest };
}
/** Spend of an execution unit: reported costs, and the per-session reservation for any trial without one. */
export const executionSpend = rows => rows.reduce((s, r) => s + (r.costUsd ?? H2H.reserve.execution), 0);

// ------------------------------------------------------------------------------------ live helpers
// Same launcher as the delivery study. A brief mangled on the way (quotes) is caught by collectDraft ('description-mangled').
export function realLaunch(args, cwd) {
  const env = { SKILLFORGE_ROOT: stock };
  for (const k of ['SystemRoot', 'SystemDrive', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
    'HOMEDRIVE', 'HOMEPATH', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP', 'USERNAME', 'OS']) if (process.env[k]) env[k] = process.env[k];
  return spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', launcher, ...args],
    { cwd, env, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}
function launchJson(launch, args, cwd) {
  const r = launch(args, cwd);
  need(!r.error && !r.signal && Number.isInteger(r.status), 'launcher closure uncertain');
  let data = null; try { data = JSON.parse(r.stdout); } catch { /* reported on stderr */ }
  return { code: r.status, data, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
/** Copilot load acceptance without a session: skillforge validate against the study suite (so an evals/ folder in the
 *  draft is not what gets checked). */
function validateDraft(launch, frozen, suiteFile, cwd) {
  const v = launchJson(launch, ['validate', frozen, '--suite', suiteFile, '--json'], cwd);
  const diags = v.data?.skill?.diagnostics ?? [];
  return { exitCode: v.code, ok: v.data?.ok ?? null, skillName: v.data?.skill?.name ?? null,
    errors: diags.filter(x => x.severity === 'error').map(x => `${x.code}: ${x.message}`),
    warnings: diags.filter(x => x.severity === 'warning').map(x => `${x.code}: ${x.message}`),
    notes: diags.filter(x => x.severity === 'info').map(x => x.code), suiteDiagnostics: v.data?.suite?.diagnostics?.length ?? null };
}

// ------------------------------------------------------------------------------------------- run
export async function loadTasks(moduleFile, ids) {
  const mod = moduleFile ? await import(pathToFileURL(path.resolve(moduleFile)).href) : await import('../delivery/tasks.mjs');
  need(Array.isArray(mod.TASKS), 'the task module must export TASKS');
  const all = new Map(mod.TASKS.map(t => [t.id, t]));
  const tasks = (ids ?? mod.TASKS.map(t => t.id)).map(id => { need(all.has(id), `unknown task ${id}`); return all.get(id); });
  for (const t of tasks) need(['id', 'description', 'scenario', 'hint', 'make', 'solve', 'outputs'].every(k => t[k] !== undefined), `${t.id}: not the delivery task shape`);
  return { tasks, makeCase: mod.makeCase ?? deliveryMakeCase };
}

export function parseArgs(argv) {
  const o = { cmd: argv[0], base: null, tasks: null, tasksModule: null, drafts: 2, repeats: 2, seed: null, maxUsd: null, concurrency: 2,
    idealSkills: null, authorModel: 'sonnet', executorModel: MODELS.executor, reuseDrafts: null, controlRepeats: null, holdBackUsd: 0, authorizeAiUse: false, continueAfterPause: false, json: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i], v = () => { need(i + 1 < argv.length, `${a} needs a value`); return argv[++i]; };
    if (a === '--base') o.base = v();
    else if (a === '--tasks') o.tasks = v().split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--tasks-module') o.tasksModule = v();
    else if (a === '--ideal-skills') o.idealSkills = v();
    else if (a === '--author-model') o.authorModel = v();
    else if (a === '--executor-model') o.executorModel = v();
    else if (a === '--reuse-drafts') o.reuseDrafts = v();
    else if (a === '--drafts') o.drafts = Number(v());
    else if (a === '--repeats') o.repeats = Number(v());
    else if (a === '--control-repeats') o.controlRepeats = Number(v());
    else if (a === '--hold-back-usd') o.holdBackUsd = Number(v());
    else if (a === '--seed') o.seed = v();
    else if (a === '--max-usd') o.maxUsd = Number(v());
    else if (a === '--concurrency') o.concurrency = Number(v());
    else if (a === '--authorize-ai-use') o.authorizeAiUse = true;
    else if (a === '--continue-after-pause') o.continueAfterPause = true;
    else if (a === '--json') o.json = true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}
/** Gates checked before anything is read, spawned or written. */
export function liveGate(o) {
  need(o.authorizeAiUse === true, 'Refused: a live run starts paid AI sessions; pass --authorize-ai-use to allow it.');
  need(Number.isFinite(o.maxUsd) && o.maxUsd > 0, 'Refused: pass a spend ceiling with --max-usd <dollars>.');
  need(o.maxUsd >= Math.max(H2H.reserve.anthropic, H2H.reserve.skillforge), `Refused: --max-usd ${o.maxUsd} cannot cover one draft reservation.`);
  need(typeof o.base === 'string' && typeof o.seed === 'string', 'Refused: --base and --seed are required.');
}

const unitDir = (base, unit) => path.join(base, ...unit.split(':').map((s, i) => i === 0 ? (s === 'draft' ? 'drafts' : 'exec') : s));
const readJson = (io, f) => io.read(f);

/** The dependencies a run needs; tests inject fakes. */
async function liveDeps(deps) {
  const io = deps.io ?? await import('../execute-study.mjs');
  return { io, launch: deps.launch ?? realLaunch, log: deps.log ?? (s => process.stderr.write(s + '\n')),
    anthropic: deps.anthropic ?? (await import('./authoring.mjs')).runAnthropicDraft,
    skillforge: deps.skillforge ?? (await import('./authoring.mjs')).runSkillforgeDraft };
}

/** Stage one task's fixture and a suite per draft name (skillName follows the draft's own frontmatter name). */
function stageCase(io, base, t, kase) {
  const dir = path.join(base, 'cases', t.id), fixtureDir = path.join(dir, 'fixture'), fixture = Buffer.from(kase.fixture);
  if (!io.exists(dir)) mkdirs(io, dir);
  if (!io.exists(fixtureDir)) { io.mkdir(fixtureDir); io.put(path.join(fixtureDir, 'input.json'), fixture); }
  need(io.bytes(path.join(fixtureDir, 'input.json')).equals(fixture), 'custody: staged fixture drift');
  return { dir, fixture };
}
function suiteFile(io, caseDir, label, t, skillName, kase) {
  const f = path.join(caseDir, `suite-${label}.json`), body = Buffer.from(JSON.stringify(suiteFor(t.id, skillName, kase.prompt, kase.outputs), null, 2) + '\n');
  if (!io.exists(f)) io.put(f, body);
  need(io.bytes(f).equals(body), 'custody: suite drift');
  return f;
}
const mkdirs = (io, d) => { const missing = []; for (let p = d; !io.exists(p); p = path.dirname(p)) missing.unshift(p); for (const p of missing) io.mkdir(p); };

/** Supplied ideal skills, one folder per task (<dir>/<task-id>/SKILL.md ...), identified by tree digest. */
export function idealSkills(io, dir, tasks) {
  if (dir == null) return null;
  const root = path.resolve(dir), out = {};
  for (const t of tasks) {
    const d = path.join(root, t.id);
    need(io.exists(path.join(d, 'SKILL.md')), `ideal skill missing: ${d}`);
    out[t.id] = io.treeDigest(io.inventory(d));
  }
  return { root, digests: out };
}

/** Frozen skills of an earlier run, for re-execution under other settings: its plan, draft lock and receipts. Every
 *  re-used skill must have been frozen there; the plan binds each digest, and the copy is checked against it. */
export function reuseSources(io, from, tasks) {
  const root = path.resolve(from), old = io.read(path.join(root, 'plan.json')), lock = io.read(path.join(root, 'lock.json'));
  need(lock.planDigest === old.planDigest && digest(Object.fromEntries(Object.entries(old).filter(([k]) => k !== 'planDigest'))) === old.planDigest, 'reuse: the earlier run\'s lock does not match its plan');
  need(tasks.every(t => old.tasks.includes(t.id)), 'reuse: the earlier run did not plan every task');
  const units = old.authoring.filter(u => tasks.some(t => t.id === u.task)), digests = {}, receipts = {};
  for (const u of units) {
    const l = lock.drafts.find(x => x.unit === u.unit), r = io.read(path.join(unitDir(root, u.unit), 'receipt.json'));
    need(l?.outcome === 'frozen' && r.outcome === 'frozen' && r.candidateDigest === l.candidateDigest, `reuse: ${u.unit} was not frozen in the earlier run`);
    digests[u.unit] = l.candidateDigest; receipts[u.unit] = r;
  }
  const ideal = old.ideal ? Object.fromEntries(tasks.map(t => [t.id, old.ideal[t.id]])) : null;
  return { from: root, drafts: old.drafts, digests, receipts, ideal };
}
export function planFor(o, tasks, io) {
  const reuse = o.reuseDrafts ? reuseSources(io, o.reuseDrafts, tasks) : null;
  need(!(reuse && o.idealSkills), '--reuse-drafts re-uses the earlier run\'s ideal skills; drop --ideal-skills');
  const ideal = reuse ? (reuse.ideal ? { root: null, digests: reuse.ideal } : null) : idealSkills(io, o.idealSkills, tasks);
  const p = plan({ tasks, drafts: reuse ? reuse.drafts : o.drafts, repeats: o.repeats, seed: o.seed, concurrency: o.concurrency, ideal: ideal?.digests ?? null,
    authorModel: o.authorModel ?? 'sonnet', executor: o.executorModel ?? MODELS.executor, controlRepeats: o.controlRepeats ?? o.repeats, reuse: reuse && { from: reuse.from, digests: reuse.digests } });
  return { p, ideal, reuse };
}

export async function run(o, deps = {}) {
  liveGate(o);
  const { tasks, makeCase } = await loadTasks(o.tasksModule, o.tasks);
  const { io, launch, log, anthropic, skillforge } = await liveDeps(deps);
  const { p, ideal, reuse } = planFor(o, tasks, io);
  const base = io.local(o.base);
  need(io.disjoint(repo, base), 'the base folder must be outside the checkout');
  if (!io.exists(base)) fs.mkdirSync(base, { recursive: true });
  if (!deps.io) io.privateRoot(base);
  const planFile = path.join(base, 'plan.json'), { concurrency: _c, ...bound } = p;
  if (!io.exists(planFile)) io.save(planFile, bound);
  need(equal(io.read(planFile), bound), 'Refused: this base folder holds a different plan.');
  need(!io.exists(path.join(base, 'stop.json')), `Refused: this run already stopped (${io.exists(path.join(base, 'stop.json')) ? io.read(path.join(base, 'stop.json')).reason : ''}).`);
  const ledgerFile = path.join(base, 'ledger.jsonl');
  const prior = fs.existsSync(ledgerFile) ? fs.readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
  const ledger = createLedger(o.maxUsd, prior, e => fs.appendFileSync(ledgerFile, JSON.stringify(e) + '\n', { mode: 0o600 }));
  const stop = reason => { io.save(path.join(base, 'stop.json'), { reason, spentUsd: ledger.spent() }); log(`STOP: ${reason}`); return { stopped: reason, spentUsd: ledger.spent() }; };
  const cases = new Map(tasks.map(t => { const k = makeCase(t, o.seed); return [t.id, { t, kase: k, ...stageCase(io, base, t, k) }]; }));
  const draftReceipts = new Map(), pauseFile = path.join(base, 'pause.json');
  if (io.exists(pauseFile) && !o.continueAfterPause) {
    const ps = io.read(pauseFile); log('PAUSED: see pause.json; rerun with --continue-after-pause to go on.');
    return { paused: ps.unit, costUsd: ps.costUsd, spentUsd: ledger.spent() };
  }

  // ---- authoring
  let skipRest = false;
  for (const u of p.authoring) {
    const dir = unitDir(base, u.unit), receiptFile = path.join(dir, 'receipt.json'), claimFile = path.join(dir, 'claim.json');
    const { t, kase, dir: caseDir } = cases.get(u.task);
    if (io.exists(receiptFile)) { const r = readJson(io, receiptFile); draftReceipts.set(u.unit, r); if (r.outcome === 'skipped') skipRest = true; continue; }
    if (u.creator === 'ideal' || u.reusedFrom) {
      // No authoring session and no spend: a supplied ideal skill, or an earlier run's frozen skill, is copied, checked
      // against the planned digest and validated.
      const earlier = u.reusedFrom ? reuse.receipts[u.unit] : null;
      const src = earlier ? earlier.frozen : path.join(ideal.root, t.id), dirs = [], files = io.inventory(src, dirs), frozen = path.join(dir, 'frozen', t.id);
      need(io.treeDigest(files) === u.candidateDigest, `custody: ${u.unit} changed since the plan`);
      mkdirs(io, frozen);
      for (const dd of dirs) io.mkdir(path.join(frozen, dd));
      io.copyListed(src, frozen, files);
      need(io.treeDigest(io.inventory(frozen)) === u.candidateDigest, 'custody: frozen ideal copy differs');
      const out = { ...u, outcome: 'frozen', source: src, frozen, costUsd: 0, chargedUsd: 0, files, directories: dirs,
        ...(earlier ? { original: { costUsd: earlier.costUsd ?? null, observedModel: earlier.observedModel ?? null, activationAttested: earlier.activationAttested ?? null,
          activation: earlier.activation ?? null, elapsedMs: earlier.elapsedMs ?? null } } : {}) };
      out.contents = describeDraft(t.id, files, io.bytes(path.join(frozen, 'SKILL.md')).toString('utf8'));
      out.suiteFile = suiteFile(io, caseDir, draftLabel(u.creator, u.draft), t, out.contents.name ?? t.id, kase);
      out.copilotValidate = validateDraft(launch, frozen, out.suiteFile, dir);
      io.save(receiptFile, out); draftReceipts.set(u.unit, out);
      log(`${u.unit}: frozen (${earlier ? 're-used' : 'supplied'}), validate exit ${out.copilotValidate.exitCode}`);
      continue;
    }
    if (io.exists(claimFile)) {
      const r = { ...u, outcome: 'unknown', reason: 'interrupted', costUsd: null };
      if (ledger.open(u.unit)) ledger.settle(u.unit, H2H.reserve[u.creator], 'reservation (interrupted)');
      io.save(receiptFile, r); draftReceipts.set(u.unit, r); continue;
    }
    const reserveUsd = H2H.reserve[u.creator];
    // Whole drafts first: once a new draft plus the money held back for executing the drafts already made would not fit,
    // no further draft starts (recorded as skipped, not as a creator loss) and the run goes on to execution.
    if (skipRest || !ledger.fits(reserveUsd + (o.holdBackUsd ?? 0))) {
      if (!skipRest) log(`spend ceiling: $${ledger.spent()} spent; no new draft starts (next reserves $${reserveUsd}, $${o.holdBackUsd ?? 0} held back)`);
      skipRest = true;
      const r = { ...u, outcome: 'skipped', reason: 'spend ceiling', costUsd: 0, chargedUsd: 0 };
      mkdirs(io, dir); io.save(receiptFile, r); draftReceipts.set(u.unit, r); continue;
    }
    if (!ledger.reserve(u.unit, reserveUsd)) return stop(`spend ceiling: $${ledger.spent()} spent, next draft reserves $${reserveUsd}`);
    mkdirs(io, dir);
    const prompt = wrapped(u.creator, t);
    need(sha(prompt) === u.promptSha256, 'custody: prompt drift');
    io.save(claimFile, { unit: u.unit, planDigest: p.planDigest, reserveUsd, spentBefore: ledger.spent() });
    log(`${u.unit}: authoring`);
    const attempts = [];
    let receipt = null, cost = 0, costKnown = true;
    for (let n = 1; n <= H2H.attempts; n++) {
      const at = path.join(dir, `attempt-${n}`), workspace = path.join(at, 'workspace'), authored = path.join(workspace, t.id);
      const recordDir = path.join(at, 'record'), frozen = path.join(at, 'frozen', t.id);
      io.mkdir(at); io.mkdir(workspace);
      let a;
      if (u.creator === 'anthropic') {
        io.mkdir(authored); io.mkdir(recordDir);
        const r = await anthropic({ workspace, recordDir, name: t.id, prompt, model: p.models.anthropic });
        a = { outcome: r.outcome === 'drafted' ? 'drafted' : r.outcome === 'rejected' ? 'unknown' : r.outcome, reason: r.failure ?? r.reason,
          retry: r.outcome === 'rejected', costUsd: r.costUsd, observedModel: [...new Set([r.observedModels?.init, ...(r.observedModels?.assistant ?? [])].filter(Boolean))].join(',') || null,
          elapsedMs: r.elapsedMs, activation: r.activation, activationAttested: r.activation?.attested === true, skillToolSelected: r.skillToolSelected,
          toolCalls: r.toolCalls, turns: r.turns, maxContextTokens: r.maxContextTokens, usageEstimateUsd: r.usageEstimateUsd,
          outsideRequestsRefused: r.outsideRequestsRefused, cleanup: r.cleanup, guardReason: r.guardReason };
        if (r.outcome === 'drafted') {
          try {
            const dirs = [], files = io.inventory(authored, dirs);
            io.mkdir(path.join(at, 'frozen')); io.mkdir(frozen);
            for (const dd of dirs) io.mkdir(path.join(frozen, dd));
            io.copyListed(authored, frozen, files);
            const copied = [];
            need(equal(io.inventory(frozen, copied), files) && equal(copied, dirs), 'custody: frozen copy differs');
            Object.assign(a, { outcome: 'frozen', frozen, candidateDigest: io.treeDigest(files), files, directories: dirs,
              workspaceExtras: io.names(workspace).filter(x => x !== t.id) });
          } catch (e) { Object.assign(a, { outcome: 'failed', reason: `unfreezable: ${e.message}` }); }
        }
      } else {
        const c = { block: u.unit, task: t.id, prompt, dir: at, authored, recordDir, sandbox: path.join(at, 'sandbox'),
          frozenParent: path.join(at, 'frozen'), frozen };
        const r = skillforge({ io, launch, c, model: p.models.skillforge });
        const m = skillforgeOutcome(r.row);
        a = { outcome: m.outcome, reason: m.reason, retry: m.retry, costUsd: r.row.costCredits == null ? null : r.row.costCredits * H2H.usdPerCredit,
          costCredits: r.row.costCredits, observedModel: r.observedModel, elapsedMs: r.row.elapsedMs ?? r.wallMs, activationAttested: null,
          exitCode: r.exitCode, sessionFolderWrites: r.row.sessionFolderWrites ?? null };
        if (m.outcome === 'frozen') Object.assign(a, { frozen, candidateDigest: r.row.candidateDigest, files: r.row.files, directories: r.row.directories });
      }
      if (a.costUsd == null) costKnown = false; else cost += a.costUsd;
      attempts.push({ attempt: n, outcome: a.outcome, reason: a.reason ?? null, costUsd: a.costUsd ?? null });
      receipt = a;
      if (!a.retry || a.outcome === 'breach') break;
      if (n < H2H.attempts && !ledger.fits(reserveUsd)) break;
    }
    // A cost that was never reported is charged at the reservation, per attempt.
    const charged = costKnown ? cost : cost + attempts.filter(x => x.costUsd == null).length * reserveUsd;
    ledger.settle(u.unit, charged, costKnown ? 'reported' : 'reported + reservation for unreported attempts');
    const { files, directories, retry: _r, ...rest } = receipt;
    const out = { ...u, ...rest, attempts, costUsd: costKnown ? cost : null, chargedUsd: charged };
    if (receipt.outcome === 'frozen') {
      const skillMd = io.bytes(path.join(receipt.frozen, 'SKILL.md')).toString('utf8');
      out.contents = describeDraft(t.id, files, skillMd);
      out.files = files;
      const sf = suiteFile(io, caseDir, draftLabel(u.creator, u.draft), t, out.contents.name ?? t.id, kase);
      out.copilotValidate = validateDraft(launch, receipt.frozen, sf, dir);
      out.suiteFile = sf;
    }
    io.save(receiptFile, out); draftReceipts.set(u.unit, out);
    log(`${u.unit}: ${out.outcome}${out.reason ? ` (${out.reason})` : ''}, $${(out.costUsd ?? charged).toFixed(4)}${u.creator === 'anthropic' ? `, activation ${out.activationAttested ? out.activation?.via : 'NOT attested'}` : ''}`);
    if (receipt.outcome === 'breach') return stop(`breach in ${u.unit}: ${receipt.reason}`);
    if (receipt.outcome === 'not-started') return stop(`${u.unit} could not start: ${receipt.reason}`);
    const firstAnthropic = p.authoring.find(x => x.creator === 'anthropic');
    if (u.unit === firstAnthropic.unit && !o.continueAfterPause && !(out.costUsd != null && out.costUsd <= H2H.firstAnthropicPauseUsd)) {
      io.save(pauseFile, { unit: u.unit, costUsd: out.costUsd, limit: H2H.firstAnthropicPauseUsd });
      log(`PAUSE: the first Anthropic draft cost ${out.costUsd == null ? 'an unreported amount' : `$${out.costUsd}`} (limit $${H2H.firstAnthropicPauseUsd}). Rerun with --continue-after-pause to go on.`);
      return { paused: u.unit, costUsd: out.costUsd, spentUsd: ledger.spent() };
    }
  }

  // ---- lock every draft before any execution
  const lock = { planDigest: p.planDigest, drafts: p.authoring.map(u => { const r = draftReceipts.get(u.unit); return { unit: u.unit, outcome: r.outcome, candidateDigest: r.candidateDigest ?? null }; }) };
  const lockFile = path.join(base, 'lock.json');
  if (!io.exists(lockFile)) io.save(lockFile, lock);
  need(equal(io.read(lockFile), lock), 'custody: draft lock changed');

  // ---- execution
  let concurrency = o.concurrency, controlDone = new Set();
  for (const u of p.execution) {
    const dir = unitDir(base, u.unit), receiptFile = path.join(dir, 'receipt.json'), claimFile = path.join(dir, 'claim.json');
    const d = draftReceipts.get(`draft:${u.task}:${draftLabel(u.creator, u.draft)}`), { t, kase, fixture } = cases.get(u.task);
    if (io.exists(receiptFile)) { const r = readJson(io, receiptFile); if (r.withControl && r.ran) controlDone.add(u.task); if (r.concurrencyFallback) concurrency = 1; continue; }
    const withControl = !controlDone.has(u.task);
    const label = draftLabel(u.creator, u.draft);
    if (io.exists(claimFile)) {
      const c = readJson(io, claimFile), sr = c.skillRepeats ?? o.repeats, cr = c.controlRepeats ?? (c.withControl ? o.repeats : 0);
      const rows = [...Array.from({ length: sr }, (_, i) => ({ draft: label, arm: 'with_skill', repeat: i + 1 })), ...Array.from({ length: cr }, (_, i) => ({ draft: 'control', arm: 'without_skill', repeat: i + 1 }))]
        .map(r => ({ unit: u.unit, task: u.task, ...r, status: 'unknown', reason: 'interrupted', costUsd: null }));
      if (ledger.open(u.unit)) ledger.settle(u.unit, c.sessions * H2H.reserve.execution, 'reservation (interrupted)');
      io.save(receiptFile, { ...u, withControl: c.withControl, ran: true, rows }); if (c.withControl) controlDone.add(u.task); continue;
    }
    mkdirs(io, dir);
    if (d.outcome !== 'frozen') {
      io.save(receiptFile, { ...u, withControl: false, ran: false, notRun: `draft ${d.outcome}`, rows: Array.from({ length: o.repeats }, (_, i) => ({
        unit: u.unit, task: u.task, draft: label, arm: 'with_skill', repeat: i + 1, status: d.outcome === 'skipped' ? 'skipped' : 'draft-failed', reason: d.reason ?? d.outcome, costUsd: null })) });
      continue;
    }
    need(io.treeDigest(io.inventory(d.frozen)) === d.candidateDigest, `custody: frozen draft ${u.unit} changed`);
    // eval run gives both arms the same number of trials, so a control smaller than R runs as K paired trials and then
    // R-K skill-only trials (runs-2/, sandbox-2/); rows keep the run folder and trial number and count repeats 1..R.
    const R = o.repeats, K = withControl ? (p.controlRepeats ?? R) : 0, sessions = R + K;
    const parts = withControl && K < R ? [{ control: true, repeats: K, offset: 0, tag: '' }, { control: false, repeats: R - K, offset: K, tag: '-2' }]
      : [{ control: withControl, repeats: R, offset: 0, tag: '' }];
    const cs = parts.map(part => ({ unit: u.unit, task: u.task, draft: label, model: p.models.executor, withControl: part.control, repeats: part.repeats,
      sessions: (part.control ? 2 : 1) * part.repeats, concurrency, frozen: d.frozen, suiteFile: d.suiteFile, out: path.join(dir, 'runs' + part.tag),
      sandbox: path.join(dir, 'sandbox' + part.tag), evalSeed: parseInt(sha(`${o.seed}\0${u.unit}${part.tag}`).slice(0, 8), 16) % 1e9,
      candidateDigest: d.candidateDigest, fixture, outputs: kase.outputs, promptSha256: sha(kase.prompt), fixtureSha256: sha(fixture) }));
    // Checked before the preview is saved too, so a ceiling stop leaves this unit untouched for a later resume.
    const reserveUsd = sessions * H2H.reserve.execution;
    if (!ledger.fits(reserveUsd)) return stop(`spend ceiling: $${ledger.spent()} spent, next execution reserves $${reserveUsd}`);
    let problems = [], rejected = false, rejection = null;
    for (const [i, c] of cs.entries()) {
      const preview = launchJson(launch, evalArgs(c, true), dir), pr = evalPreviewProblems(c, preview);
      io.save(path.join(dir, `preview${parts[i].tag}.json`), { argv: evalArgs(c, false), code: preview.code, data: preview.data, stderr: preview.stderr.slice(-4000), problems: pr });
      need(!io.exists(c.out) && !io.exists(c.sandbox), 'dry run wrote output');
      if (pr.length) { problems = pr; rejected = preview.code === 3; rejection = rejected ? preview.stderr.slice(-2000) : null; break; }
    }
    if (problems.length) {
      // Copilot (skillforge eval) refused the draft as it is: a recorded format rejection, not repaired. No session ran.
      io.save(receiptFile, { ...u, withControl: false, ran: false, notRun: rejected ? 'copilot-rejected' : `preview mismatch: ${problems.join(', ')}`,
        rejection, rows: Array.from({ length: R }, (_, i) => ({ unit: u.unit, task: u.task, draft: label,
          arm: 'with_skill', repeat: i + 1, status: rejected ? 'copilot-rejected' : 'unknown', reason: rejected ? 'eval refused the draft (exit 3)' : 'preview', costUsd: null })) });
      log(`${u.unit}: not run (${rejected ? 'copilot-rejected' : problems.join(', ')})`);
      continue;
    }
    if (!ledger.reserve(u.unit, reserveUsd)) return stop(`spend ceiling: $${ledger.spent()} spent, next execution reserves $${reserveUsd}`);
    io.save(claimFile, { unit: u.unit, withControl, sessions, skillRepeats: R, controlRepeats: K, concurrency, reserveUsd, spentBefore: ledger.spent() });
    log(`${u.unit}: executing ${sessions} session(s)${withControl ? ` (with control x ${K})` : ''}, concurrency ${concurrency}`);
    const rows = [], exitCodes = [], manifests = [];
    for (const [i, c] of cs.entries()) {
      const tag = parts[i].tag, live = launchJson(launch, evalArgs(c, false), dir);
      io.put(path.join(dir, `stdout${tag}.txt`), live.stdout); io.put(path.join(dir, `stderr${tag}.txt`), live.stderr);
      const got = await collectExecution(io, c, live);
      for (const r of got.rows) rows.push({ ...r, runs: 'runs' + tag, trial: r.repeat, repeat: r.repeat + parts[i].offset });
      exitCodes.push(live.code); manifests.push(got.manifest);
      if (got.rows.some(r => r.breach)) break;
    }
    const spend = executionSpend(rows) + (sessions - rows.length) * H2H.reserve.execution;
    ledger.settle(u.unit, spend, rows.length === sessions && rows.every(r => r.costUsd != null) ? 'reported' : 'reported + reservation for unreported trials');
    const unscored = rows.filter(r => r.status === 'unknown');
    const fallback = concurrency > 1 && unscored.length > 0;
    io.save(receiptFile, { ...u, withControl, ran: true, exitCode: exitCodes[0], ...(cs.length > 1 ? { exitCodes, manifests, controlRepeats: K } : {}),
      concurrency, concurrencyFallback: fallback, manifest: manifests[0], chargedUsd: spend, rows });
    if (withControl) controlDone.add(u.task);
    log(`${u.unit}: ${rows.map(r => `${r.draft}#${r.repeat}=${r.status === 'graded' ? (r.correct ? 'correct' : r.delivered ? 'wrong' : 'missing') : r.status}`).join(' ')}`);
    if (fallback) { concurrency = 1; log(`concurrency falls back to 1: ${unscored.length} unscored trial(s) at concurrency ${cs[0].concurrency}`); }
    const breach = rows.find(r => r.breach);
    if (breach) return stop(`breach in ${u.unit}: ${breach.reason} (${breach.breach})`);
  }
  for (const t of tasks) if (!controlDone.has(t.id)) log(`${t.id}: control not run (no executable draft)`);
  return { done: true, spentUsd: ledger.spent() };
}

// ---------------------------------------------------------------------------------------- dry run
/** Everything a live run checks before its first session, with no model session: task shapes and cases, the shared brief
 *  inside both wrappers, the Claude host binary and the pinned creator, Skillforge create previews, eval previews (both
 *  with and without the control) against a placeholder skill, and the ledger's ability to cover each reservation. */
export async function dryRun(o, deps = {}) {
  need(typeof o.base === 'string' && typeof o.seed === 'string', '--base and --seed are required');
  need(Number.isFinite(o.maxUsd) && o.maxUsd > 0, 'pass a spend ceiling with --max-usd <dollars>');
  const { tasks, makeCase } = await loadTasks(o.tasksModule, o.tasks);
  const io = deps.io ?? await import('../execute-study.mjs'), launch = deps.launch ?? realLaunch;
  const { p, ideal, reuse } = planFor(o, tasks, io);
  const base = io.local(o.base), root = path.join(base, `dry-run-${Date.now()}`);
  need(io.disjoint(repo, base), 'the base folder must be outside the checkout');
  fs.mkdirSync(root, { recursive: true });
  const report = { planDigest: p.planDigest, tasks: [], host: null };
  if (!deps.skipHost) {
    const { nativeGuards: g } = await import('../claude-native.mjs'), { CREATOR, HOST } = await import('../trigger/claude-trigger.mjs');
    const files = g.offering(CREATOR, 'skill-creator');
    report.host = { claudeBinary: g.nativeBinary() ? 'found' : null, pinnedSha256: HOST.binarySha256, creatorFiles: files.size ?? Object.keys(files).length };
  }
  const { createArgs, checkCreatePreview } = await import('../delivery/operator.mjs');
  for (const t of tasks) {
    const k = makeCase(t, o.seed), row = { task: t.id, outputs: k.outputs.map(x => x.name) };
    const [a, s] = CREATORS.map(cr => wrapped(cr, t));
    row.briefIdentical = a.includes(brief(t)) && s === brief(t);
    const dir = path.join(root, t.id); fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });
    const c = { task: t.id, prompt: s, dir, authored: path.join(dir, 'workspace', t.id), recordDir: path.join(dir, 'record'), sandbox: path.join(dir, 'sandbox') };
    if (reuse) row.createPreview = 'ok';
    else {
      const ad = authorModelAdapter(p.models.skillforge, c.recordDir), cp = launchJson(launch, ad.args(createArgs(c, true)), dir);
      try { checkCreatePreview(c, ad.preview(cp)); row.createPreview = 'ok'; } catch (e) { row.createPreview = e.message; }
    }
    // A placeholder skill only to exercise the eval preview; a dry run never starts its sessions.
    const ph = path.join(dir, 'placeholder', t.id); fs.mkdirSync(ph, { recursive: true });
    fs.writeFileSync(path.join(ph, 'SKILL.md'), `---\nname: ${t.id}\ndescription: Placeholder for a dry run of the head-to-head runner.\n---\n\nPlaceholder.\n`);
    fs.mkdirSync(path.join(dir, 'fixture')); fs.writeFileSync(path.join(dir, 'fixture', 'input.json'), k.fixture);
    const sf = path.join(dir, 'suite.json'); fs.writeFileSync(sf, JSON.stringify(suiteFor(t.id, t.id, k.prompt, k.outputs), null, 2) + '\n');
    for (const withControl of [true, false]) {
      const reps = withControl ? (p.controlRepeats ?? o.repeats) : o.repeats;
      const ec = { task: t.id, frozen: ph, model: p.models.executor, suiteFile: sf, repeats: reps, concurrency: o.concurrency, withControl, sessions: (withControl ? 2 : 1) * reps,
        out: path.join(dir, 'runs'), sandbox: path.join(dir, 'sandbox'), evalSeed: 1 };
      const ep = launchJson(launch, evalArgs(ec, true), dir);
      row[withControl ? 'evalPreviewWithControl' : 'evalPreviewSkillOnly'] = evalPreviewProblems(ec, ep).join(', ') || 'ok';
    }
    row.validatePlaceholder = validateDraft(launch, ph, sf, dir).exitCode;
    if (ideal?.root) { const v = validateDraft(launch, path.join(ideal.root, t.id), sf, dir); row.validateIdeal = v.exitCode; row.idealDigest = ideal.digests[t.id]; }
    if (reuse) {
      row.reused = {};
      for (const [unit, r] of Object.entries(reuse.receipts).filter(([, r]) => r.task === t.id)) {
        const files = io.inventory(r.frozen, []), same = io.treeDigest(files) === reuse.digests[unit];
        row.reused[unit] = same ? validateDraft(launch, r.frozen, sf, dir).exitCode : 'digest-mismatch';
      }
    }
    row.noOutput = !fs.existsSync(path.join(dir, 'runs')) && !fs.existsSync(path.join(dir, 'record')) && !fs.existsSync(path.join(dir, 'sandbox'));
    report.tasks.push(row);
  }
  const worst = reuse ? H2H.reserve.execution * 2 * o.concurrency : Math.max(H2H.reserve.anthropic, H2H.reserve.skillforge);
  report.models = p.models; report.sessions = p.sessions;
  report.ceiling = { maxUsd: o.maxUsd, largestReservation: worst, fits: o.maxUsd >= worst };
  report.ok = report.tasks.every(r => r.briefIdentical && r.createPreview === 'ok' && r.evalPreviewWithControl === 'ok' && r.evalPreviewSkillOnly === 'ok' && r.noOutput && r.validatePlaceholder === 0 && (r.validateIdeal ?? 0) === 0 && Object.values(r.reused ?? {}).every(x => x === 0)) && report.ceiling.fits;
  report.folder = root;
  return report;
}
