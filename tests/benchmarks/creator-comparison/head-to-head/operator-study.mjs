// Head-to-head STUDY driver (protocol.md): seal, screen, draft, correct, trigger and analyse, with one cumulative ledger,
// a hold-back by whole units, resume without paying twice, a per-session seal re-check, the unscored-trial stop and the
// one-restart rule. operator.mjs is used only through its exported building blocks (ledger, eval commands, preview
// checks, trial collection); its own prototype run loop is not used here and is unchanged.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { STUDY, taskReserveUsd, screenReserveUsd } from './operator-config.mjs';
import { analyse, formatAnalysis, FAILED } from './operator-analysis.mjs';
import { createLedger, evalArgs, evalPreviewProblems, collectExecution, executionSpend, realLaunch, suiteFor, loadTasks, H2H } from './operator.mjs';
import { MODELS, wrapped, brief, describeDraft, skillforgeOutcome } from './authoring.mjs';
import { loadRequests, writeSuite } from './run-trigger.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '../../../..');
export const DEFAULTS = Object.freeze({
  tasksModule: path.join(HERE, 'tasks-study.mjs'), idealSkills: path.join(HERE, 'ideal-skills-study'),
  requests: path.join(HERE, 'requests-study'), protocol: path.join(HERE, 'protocol.md'),
});
const LAUNCHER = path.join(REPO, 'skills', 'copilot-skill-creator', 'scripts', 'skillforge.ps1');
// Unit durations measured in the prototype ledgers (seconds, sequential units, concurrency 2 inside a unit).
export const DURATION_S = Object.freeze({ screenTask: 45, skillforgeDraft: 25, anthropicDraft: 30, execSession: 15, triggerSession: 4.2 });

const sha = b => createHash('sha256').update(b).digest('hex');
const round6 = x => Math.round(x * 1e6) / 1e6;
const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const exists = f => fs.existsSync(f);
function writeOnce(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n', { flag: 'wx' }); }
const appendLine = (f, v) => fs.appendFileSync(f, JSON.stringify(v) + '\n');
const readLines = f => exists(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
const rel = f => path.relative(REPO, f).split(path.sep).join('/');
const label = (creator, d) => `${creator}-${d}`;

/** The run's pins must be the protocol's: operator.mjs reservations, execution limits and the executor model. */
export function checkPins() {
  need(equal({ ...H2H.reserve }, { ...STUDY.reserve }), `operator.mjs reserves ${JSON.stringify(H2H.reserve)}, the study config ${JSON.stringify(STUDY.reserve)}`);
  need(H2H.seconds.execution === 180 && H2H.activation === 'auto', 'correctness trials must be eval run --activation auto, 180 s');
  need(MODELS.executor === STUDY.trigger.model && MODELS.skillforge === 'claude-sonnet-5.5' && MODELS.anthropic === 'claude-sonnet-5-5', 'model pins differ from protocol.md');
}

// ------------------------------------------------------------------------------------------- order
/** protocol.md "Study set": eligible tasks ordered by SHA-256 of (seed, NUL, task id). */
export const seedOrder = (seed, ids) => ids.map(id => [sha(`${seed}\0${id}`), id]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map(x => x[1]);
/** Deterministic Fisher-Yates shuffle keyed by a string. */
export function seededShuffle(list, key) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = parseInt(sha(`${key}\0${i}`).slice(0, 12), 16) % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
/** protocol.md "Unscored trials": scored is the started trials' scored flags in start order. */
export function unscoredStop(scored, c = STUDY.unscoredStop) {
  const started = scored.length, unscored = scored.filter(x => !x).length;
  if (started >= c.minStarted && started > 0 && unscored / started > c.maxRate) return `${unscored} of ${started} started trials unscored (more than ${100 * c.maxRate}%)`;
  let run = 0;
  for (const s of scored) { run = s ? 0 : run + 1; if (run >= c.maxRun) return `${c.maxRun} unscored trials in a row`; }
  return null;
}

// -------------------------------------------------------------------------------------------- seal
function walk(dir, base = dir, out = []) {
  for (const n of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, n), s = fs.lstatSync(f);
    if (s.isDirectory()) walk(f, base, out); else out.push([path.relative(base, f).split(path.sep).join('/'), sha(fs.readFileSync(f))]);
  }
  return out;
}
const treeHash = dir => exists(dir) ? sha(walk(dir).map(([p, h]) => `${p}\0${h}\n`).join('')) : null;
/** Relative static and literal dynamic imports, followed from the entry files. */
export function importClosure(entries) {
  const seen = new Set(), queue = entries.map(f => path.resolve(f));
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f) || !exists(f)) continue;
    seen.add(f);
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) queue.push(path.resolve(path.dirname(f), m[1]));
  }
  return [...seen].sort();
}
const hashFiles = files => Object.fromEntries(files.map(f => [rel(f), sha(fs.readFileSync(f))]));
/** The task module, its batch files (same stem) and everything they import. */
function taskModuleFiles(moduleFile) {
  const dir = path.dirname(moduleFile), stem = path.basename(moduleFile, '.mjs');
  const siblings = fs.readdirSync(dir).filter(n => n.startsWith(`${stem}-`) && n.endsWith('.mjs') && !n.endsWith('.test.mjs')).map(n => path.join(dir, n));
  return importClosure([moduleFile, ...siblings]);
}
function git(args, cwd = REPO) { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }); return r.status === 0 ? r.stdout.trim() : null; }
/** Host facts for the manifest: Skillforge content (tool and skill trees, launcher) and the Anthropic creator. */
export async function hostFacts() {
  const { CREATOR, HOST } = await import('../trigger/claude-trigger.mjs'), root = path.resolve(CREATOR, '../..');
  return {
    skillforge: { head: git(['rev-parse', 'HEAD']), toolTree: git(['rev-parse', 'HEAD:tools/copilot-skill-creator']), skillTree: git(['rev-parse', 'HEAD:skills/copilot-skill-creator']),
      launcherSha256: sha(fs.readFileSync(LAUNCHER)), clean: git(['status', '--porcelain', '--', 'tools/copilot-skill-creator', 'skills/copilot-skill-creator']) === '' },
    anthropic: { revision: git(['rev-parse', 'HEAD'], root), tree: git(['rev-parse', 'HEAD:skills/skill-creator'], root), skillMdSha256: sha(fs.readFileSync(path.join(CREATOR, 'SKILL.md'))),
      folderSha256: treeHash(CREATOR), clean: git(['status', '--porcelain', '--', 'skills/skill-creator'], root) === '' },
    claudeCode: { version: HOST.claudeCode, binarySha256: HOST.binarySha256 },
  };
}
/** manifest.json content (protocol.md "Sealing"). Skillforge's HEAD commit is recorded but not re-checked: its tool and
 *  skill trees and a clean working tree pin the content, so an unrelated commit during the run does not halt it. */
export async function computeManifest(study, deps = {}) {
  const { TASKS } = await import(pathToFileURL(study.tasksModule).href), ids = TASKS.map(t => t.id);
  const requests = {};
  for (const id of ids) for (const suffix of ['.json', '.candidates.json', '.judge.json']) {
    const f = path.join(study.requests, id + suffix); requests[id + suffix] = exists(f) ? sha(fs.readFileSync(f)) : null;
  }
  const select = path.join(HERE, 'requests-select.mjs');
  return {
    study: STUDY.id, seed: study.seed, configSha256: sha(JSON.stringify(STUDY)),
    protocol: { file: rel(study.protocol), sha256: sha(fs.readFileSync(study.protocol)) },
    taskModules: hashFiles(taskModuleFiles(study.tasksModule)), tasks: ids,
    idealSkills: Object.fromEntries(ids.map(id => [id, treeHash(path.join(study.idealSkills, id))])),
    requests, requestSelector: exists(select) ? sha(fs.readFileSync(select)) : null,
    runner: hashFiles(importClosure([path.join(HERE, 'run.mjs')])),
    ...(await (deps.hostFacts ?? hostFacts)()),
  };
}
/** Field paths that differ between the sealed manifest and now (Skillforge HEAD excluded, see computeManifest). */
export function manifestDiff(sealed, now) {
  const out = [], skip = new Set(['skillforge.head']);
  const visit = (a, b, p) => {
    if (skip.has(p)) return;
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) visit(a[k], b[k], p ? `${p}.${k}` : k);
    } else if (!equal(a, b)) out.push(p);
  };
  visit(sealed, now, '');
  return out;
}
/** Problems that make a manifest unfit for the real study (a rehearsal may still be sealed with them). */
export function sealProblems(m) {
  const p = [];
  if (m.seed !== STUDY.seed) p.push(`seed ${m.seed} is not the study seed ${STUDY.seed}`);
  if (!m.skillforge.clean) p.push('Skillforge tool or skill folder has uncommitted changes');
  if (m.anthropic.revision !== STUDY.anthropic.revision || m.anthropic.tree !== STUDY.anthropic.tree) p.push('Anthropic creator is not the pinned revision/tree');
  if (!m.anthropic.clean) p.push('Anthropic creator folder has local changes');
  const filled = m.tasks.filter(id => m.requests[`${id}.json`]).length;
  if (filled < STUDY.tasks) p.push(`only ${filled} task(s) have a final request selection (fewer than ${STUDY.tasks}); seal with --allow-shortfall to accept`);
  if (m.tasks.some(id => m.idealSkills[id] == null)) p.push(`no ideal skill: ${m.tasks.filter(id => m.idealSkills[id] == null).join(', ')}`);
  return p;
}

export async function seal(o, deps = {}) {
  need(o.study, '--study is required');
  const dir = path.resolve(o.study);
  const studyFile = path.join(dir, 'study.json');
  if (!exists(studyFile)) {
    const s = { study: STUDY.id, seed: o.seed ?? STUDY.seed, tasksModule: path.resolve(o.tasksModule ?? DEFAULTS.tasksModule),
      idealSkills: path.resolve(o.idealSkills ?? DEFAULTS.idealSkills), requests: path.resolve(o.requests ?? DEFAULTS.requests),
      protocol: path.resolve(o.protocol ?? DEFAULTS.protocol) };
    need(!o.rehearsal ? s.seed === STUDY.seed : true, `the study seed is ${STUDY.seed}`);
    fs.mkdirSync(dir, { recursive: true }); writeOnce(studyFile, s);
  }
  const study = readJson(studyFile), mf = path.join(dir, 'manifest.json');
  const now = await computeManifest(study, deps), problems = sealProblems(now);
  if (exists(mf)) {
    const sealed = readJson(mf), diff = manifestDiff(sealed.manifest, now);
    return { sealed: true, manifestSha256: sha(fs.readFileSync(mf)), matches: diff.length === 0, diff, rehearsal: sealed.rehearsal };
  }
  const blocking = o.allowShortfall ? problems.filter(x => !/final request selection/.test(x)) : problems;
  if (blocking.length && !o.rehearsal) return { sealed: false, problems };
  if (!o.rehearsal && !deps.hostFacts) { const { nativeGuards } = await import('../claude-native.mjs'); nativeGuards.nativeBinary(); }
  writeOnce(mf, { rehearsal: !!o.rehearsal, allowShortfall: !!o.allowShortfall, problems, sealedAt: new Date().toISOString(), manifest: now });
  const h = sha(fs.readFileSync(mf));
  fs.writeFileSync(path.join(dir, 'manifest.sha256'), `${h}  manifest.json\n`, { flag: 'wx' });
  return { sealed: true, manifestSha256: h, matches: true, diff: [], rehearsal: !!o.rehearsal, problems };
}

// -------------------------------------------------------------------------------------- run context
function launchJson(launch, args, cwd) {
  const r = launch(args, cwd);
  need(!r.error && !r.signal && Number.isInteger(r.status), 'launcher closure uncertain');
  let data = null; try { data = JSON.parse(r.stdout); } catch { /* reported on stderr */ }
  return { code: r.status, data, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Opens a paid phase: gates, seal, stop, lock, the one-restart rule, ledger and tasks. */
async function open(o, deps, phase) {
  checkPins();
  need(o.authorizeAiUse === true, 'Refused: this phase starts paid AI sessions; pass --authorize-ai-use to allow it.');
  need(Number.isFinite(o.maxUsd) && o.maxUsd > 0 && o.maxUsd <= STUDY.maxUsd, `Refused: pass --max-usd (at most the protocol's $${STUDY.maxUsd}).`);
  const dir = path.resolve(o.study), study = readJson(path.join(dir, 'study.json')), mf = path.join(dir, 'manifest.json');
  need(exists(mf), 'Refused: the study is not sealed; run seal first.');
  const sealed = readJson(mf);
  need(!sealed.rehearsal || deps.allowRehearsal || o.rehearsal, 'Refused: this is a rehearsal seal; paid phases need a real seal.');
  need(fs.readFileSync(path.join(dir, 'manifest.sha256'), 'utf8').startsWith(sha(fs.readFileSync(mf))), 'Refused: manifest.json does not match its archived hash.');
  const firstDiff = manifestDiff(sealed.manifest, await computeManifest(study, deps));
  need(firstDiff.length === 0, `Refused: sealed inputs changed: ${firstDiff.join(', ')}`);
  const stopFile = path.join(dir, 'stop.json');
  need(!exists(stopFile), `Refused: the study stopped (${exists(stopFile) ? readJson(stopFile).reason : ''}).`);
  const io = deps.io ?? await import('../execute-study.mjs'), launch = deps.launch ?? realLaunch, log = deps.log ?? (s => process.stderr.write(s + '\n'));
  if (!deps.io) io.privateRoot(dir);
  // One process at a time; a lock left by a dead process is a fault, counted below.
  const lockFile = path.join(dir, 'run.lock');
  if (exists(lockFile)) { const l = readJson(lockFile); need(!pidAlive(l.pid) || l.pid === process.pid && deps.allowSamePid, `Refused: another run (pid ${l.pid}) holds ${lockFile}.`); fs.rmSync(lockFile); }
  const runsFile = path.join(dir, 'runs.jsonl'), runs = readLines(runsFile);
  const ended = new Set(runs.filter(r => r.event === 'end').map(r => r.id)), faults = runs.filter(r => r.event === 'start' && !ended.has(r.id)).length;
  if (faults > STUDY.restarts) {
    writeOnce(stopFile, { reason: `harness fault number ${faults}: early stop (protocol allows ${STUDY.restarts} restart)`, kind: 'faults', at: new Date().toISOString() });
    throw new Error(`Refused: ${faults} harness faults; the protocol allows ${STUDY.restarts} restart. The run ends as an early stop.`);
  }
  const id = randomUUID();
  writeOnce(lockFile, { pid: process.pid, id, phase });
  appendLine(runsFile, { event: 'start', id, phase, pid: process.pid, faultsBefore: faults, at: new Date().toISOString() });
  if (faults) log(`RESTART after ${faults} harness fault(s): closed units are kept; unclosed ones are charged their reservation.`);
  const ledgerFile = path.join(dir, 'ledger.jsonl');
  const ledger = createLedger(o.maxUsd, readLines(ledgerFile), e => appendLine(ledgerFile, e));
  const { tasks, makeCase } = await loadTasks(study.tasksModule);
  const trialsFile = path.join(dir, 'trials.jsonl'), concFile = path.join(dir, 'concurrency.json');
  const ctx = {
    dir, study, sealed, io, launch, log, ledger, makeCase, tasks: new Map(tasks.map(t => [t.id, t])), runId: id,
    anthropic: deps.anthropic ?? (await import('./authoring.mjs')).runAnthropicDraft,
    skillforge: deps.skillforge ?? (await import('./authoring.mjs')).runSkillforgeDraft,
    concurrency: exists(concFile) ? readJson(concFile).concurrency : (o.concurrency ?? STUDY.concurrency),
    scored: readLines(trialsFile).flatMap(x => x.scored),
    async guard() {
      if (exists(stopFile)) return `stopped: ${readJson(stopFile).reason}`;
      const diff = manifestDiff(sealed.manifest, await computeManifest(study, deps));
      return diff.length ? `sealed inputs changed: ${diff.join(', ')}` : null;
    },
    logTrials(unit, scored) {
      appendLine(trialsFile, { unit, scored }); ctx.scored.push(...scored);
      return unscoredStop(ctx.scored);
    },
    fallback(reason) {
      if (ctx.concurrency === 1) return;
      ctx.concurrency = 1; writeOnce(concFile, { concurrency: 1, reason, at: new Date().toISOString() }); log(`concurrency falls back to 1: ${reason}`);
    },
    stop(reason, kind = 'halt') {
      if (!exists(stopFile)) writeOnce(stopFile, { reason, kind, spentUsd: ledger.spent(), at: new Date().toISOString() });
      log(`STOP (${kind}): ${reason}`); return { stopped: reason, kind, spentUsd: ledger.spent() };
    },
    close(outcome) { appendLine(runsFile, { event: 'end', id, phase, outcome, spentUsd: ledger.spent(), at: new Date().toISOString() }); if (exists(lockFile)) fs.rmSync(lockFile); },
  };
  return ctx;
}
const hasEntry = (ctx, unit) => ctx.ledger.entries.some(e => e.unit === unit);
async function withRun(o, deps, phase, fn) {
  const ctx = await open(o, deps, phase);
  let r;
  try { r = await fn(ctx); } catch (e) { ctx.log(`FAULT: ${e.message}`); throw e; } // no end event: a fault
  ctx.close(r.stopped ? `stopped: ${r.stopped}` : 'done');
  return { ...r, spentUsd: ctx.ledger.spent() };
}

// ------------------------------------------------------------------------------------------ staging
function mkdirs(io, d) { const missing = []; for (let p = d; !io.exists(p); p = path.dirname(p)) missing.unshift(p); for (const p of missing) io.mkdir(p); }
function stageCase(ctx, root, id) {
  const t = ctx.tasks.get(id), kase = ctx.makeCase(t, ctx.study.seed), fixture = Buffer.from(kase.fixture);
  const caseDir = path.join(root, 'case'), fx = path.join(caseDir, 'fixture', 'input.json');
  if (!ctx.io.exists(fx)) { mkdirs(ctx.io, path.dirname(fx)); ctx.io.put(fx, fixture); }
  need(ctx.io.bytes(fx).equals(fixture), 'custody: staged fixture drift');
  return { t, kase, fixture, caseDir };
}
function suiteFile(ctx, st, name, skillName) {
  const f = path.join(st.caseDir, `suite-${name}.json`), body = Buffer.from(JSON.stringify(suiteFor(st.t.id, skillName, st.kase.prompt, st.kase.outputs), null, 2) + '\n');
  if (!ctx.io.exists(f)) ctx.io.put(f, body);
  need(ctx.io.bytes(f).equals(body), 'custody: suite drift');
  return f;
}
function validate(ctx, frozen, suite, cwd) {
  const v = launchJson(ctx.launch, ['validate', frozen, '--suite', suite, '--json'], cwd);
  need(v.data, `skillforge validate gave no result (exit ${v.code})`);
  const diags = v.data.skill?.diagnostics ?? [];
  return { exitCode: v.code, ok: v.data.ok === true, skillName: v.data.skill?.name ?? null,
    errors: diags.filter(x => x.severity === 'error').map(x => `${x.code}: ${x.message}`), warnings: diags.filter(x => x.severity === 'warning').map(x => x.code) };
}
/** A supplied ideal skill, copied and checked against its sealed digest; no session. */
function freezeIdeal(ctx, st, dir) {
  const receiptFile = path.join(dir, 'receipt.json');
  if (exists(receiptFile)) return readJson(receiptFile);
  const id = st.t.id, src = path.join(ctx.study.idealSkills, id), frozen = path.join(dir, 'frozen', id);
  need(treeHash(src) === ctx.sealed.manifest.idealSkills[id], `custody: ideal skill ${id} differs from the seal`);
  const dirs = [], files = ctx.io.inventory(src, dirs);
  mkdirs(ctx.io, frozen); for (const d of dirs) ctx.io.mkdir(path.join(frozen, d));
  ctx.io.copyListed(src, frozen, files);
  const digest = ctx.io.treeDigest(files);
  need(ctx.io.treeDigest(ctx.io.inventory(frozen)) === digest, 'custody: frozen ideal copy differs');
  const contents = describeDraft(id, files, ctx.io.bytes(path.join(frozen, 'SKILL.md')).toString('utf8'));
  const suite = suiteFile(ctx, st, 'ideal-1', contents.name ?? id), v = validate(ctx, frozen, suite, dir);
  const r = { creator: 'ideal', draft: 1, outcome: v.ok ? 'frozen' : 'invalid', studyOutcome: v.ok ? 'frozen' : 'invalid', frozen, candidateDigest: digest, files, contents, suiteFile: suite, copilotValidate: v };
  writeOnce(receiptFile, r); return r;
}

// ---------------------------------------------------------------------------------------- execution
/** One correctness unit: the skill R times, plus the control K times paired with the first K (eval run gives both arms
 *  the same count, so K < R runs as K paired trials and then R-K skill-only trials). */
async function execUnit(ctx, { unit, dir, st, name, skill, repeats, controlRepeats }) {
  const io = ctx.io, receiptFile = path.join(dir, 'receipt.json'), claimFile = path.join(dir, 'claim.json');
  if (exists(receiptFile)) return { receipt: readJson(receiptFile) };
  const R = repeats, K = controlRepeats, sessions = R + K, reserveUsd = round6(sessions * STUDY.reserve.execution);
  const rowsFor = (status, reason) => [...Array.from({ length: R }, (_, i) => ({ arm: 'with_skill', draft: name, repeat: i + 1 })), ...Array.from({ length: K }, (_, i) => ({ arm: 'without_skill', draft: 'control', repeat: i + 1 }))]
    .map(r => ({ unit, task: st.t.id, ...r, status, reason, costUsd: null }));
  if (exists(claimFile)) {
    // Started but never closed: charged its reservation, never rerun; its task becomes incomplete.
    if (ctx.ledger.open(unit)) ctx.ledger.settle(unit, reserveUsd, 'reservation (interrupted)');
    const receipt = { unit, ran: true, interrupted: true, chargedUsd: reserveUsd, rows: rowsFor('unknown', 'interrupted') };
    writeOnce(receiptFile, receipt);
    const halt = ctx.logTrials(unit, receipt.rows.map(() => false));
    return halt ? { receipt, stop: ctx.stop(halt) } : { receipt };
  }
  const why = await ctx.guard();
  if (why) return { stop: ctx.stop(why) };
  need(io.treeDigest(io.inventory(skill.frozen)) === skill.candidateDigest, `custody: frozen skill ${unit} changed`);
  mkdirs(io, dir);
  const parts = K === 0 ? [{ control: false, repeats: R, offset: 0, tag: '' }] : K === R ? [{ control: true, repeats: R, offset: 0, tag: '' }]
    : [{ control: true, repeats: K, offset: 0, tag: '' }, { control: false, repeats: R - K, offset: K, tag: '-2' }];
  const cs = parts.map(p => ({ unit, task: st.t.id, draft: name, model: STUDY.trigger.model, withControl: p.control, repeats: p.repeats,
    sessions: (p.control ? 2 : 1) * p.repeats, concurrency: ctx.concurrency, frozen: skill.frozen, suiteFile: skill.suiteFile, out: path.join(dir, 'runs' + p.tag),
    sandbox: path.join(dir, 'sandbox' + p.tag), evalSeed: parseInt(sha(`${ctx.study.seed}\0${unit}${p.tag}`).slice(0, 8), 16) % 1e9,
    candidateDigest: skill.candidateDigest, fixture: st.fixture, outputs: st.kase.outputs, promptSha256: sha(st.kase.prompt), fixtureSha256: sha(st.fixture) }));
  for (const [i, c] of cs.entries()) {
    const pv = launchJson(ctx.launch, evalArgs(c, true), dir), problems = evalPreviewProblems(c, pv);
    need(!io.exists(c.out) && !io.exists(c.sandbox), 'eval preview wrote output');
    if (problems.length) {
      if (pv.code === 3) { // Copilot refused the skill as it is: an invalid draft, recorded, never repaired; no session.
        const receipt = { unit, ran: false, invalid: true, notRun: 'copilot-rejected', rejection: pv.stderr.slice(-2000), rows: rowsFor('copilot-rejected', 'eval refused the skill (exit 3)').filter(r => r.arm === 'with_skill') };
        writeOnce(receiptFile, receipt); return { receipt };
      }
      return { stop: ctx.stop(`eval preview mismatch in ${unit}${parts[i].tag}: ${problems.join(', ')}`) };
    }
  }
  if (!ctx.ledger.open(unit) && !ctx.ledger.reserve(unit, reserveUsd)) return { stop: ctx.stop(`spend ceiling: $${ctx.ledger.spent()} spent, ${unit} reserves $${reserveUsd}`, 'budget') };
  writeOnce(claimFile, { unit, sessions, skillRepeats: R, controlRepeats: K, concurrency: ctx.concurrency, reserveUsd, runId: ctx.runId });
  ctx.log(`${unit}: ${sessions} session(s)${K ? ` (control x ${K})` : ''}, concurrency ${ctx.concurrency}`);
  const rows = [];
  for (const [i, c] of cs.entries()) {
    const live = launchJson(ctx.launch, evalArgs(c, false), dir);
    io.put(path.join(dir, `stdout${parts[i].tag}.txt`), live.stdout); io.put(path.join(dir, `stderr${parts[i].tag}.txt`), live.stderr);
    const got = await collectExecution(io, c, live);
    for (const r of got.rows) rows.push({ ...r, runs: 'runs' + parts[i].tag, trial: r.repeat, repeat: r.repeat + parts[i].offset });
    if (got.rows.some(r => r.breach)) break;
  }
  const charged = round6(executionSpend(rows) + (sessions - rows.length) * STUDY.reserve.execution);
  ctx.ledger.settle(unit, charged, rows.length === sessions && rows.every(r => r.costUsd != null) ? 'reported' : 'reported + reservation for unreported trials');
  const scored = [...rows.map(r => r.status === 'graded'), ...Array(sessions - rows.length).fill(false)];
  const receipt = { unit, ran: true, concurrency: cs[0].concurrency, chargedUsd: charged, rows };
  writeOnce(receiptFile, receipt);
  ctx.log(`${unit}: ${rows.map(r => `${r.draft}#${r.repeat}=${r.status === 'graded' ? (r.correct ? 'correct' : 'wrong') : r.status}`).join(' ')}`);
  const breach = rows.find(r => r.breach);
  if (breach) return { receipt, stop: ctx.stop(`breach in ${unit}: ${breach.reason} (${breach.breach})`) };
  if (scored.some(s => !s) && cs[0].concurrency > 1) ctx.fallback(`unscored trial(s) in ${unit}`);
  const halt = ctx.logTrials(unit, scored);
  return halt ? { receipt, stop: ctx.stop(halt) } : { receipt };
}

// ----------------------------------------------------------------------------------------- screening
function requestsStatus(study, id) {
  const f = path.join(study.requests, `${id}.json`);
  if (!exists(f)) return { filled: false, reason: 'requests not filled (no final selection file)' };
  try { loadRequests(readJson(f), id, STUDY.requests); return { filled: true }; } catch (e) { return { filled: false, reason: `requests not filled: ${e.message}` }; }
}
const count = (rows, pred) => rows.filter(pred).length;
/** Keep/drop for one screened task (protocol.md "Screening"); an unscored trial counts as not correct. */
export function screenDecision(rows, c = STUDY.screen) {
  const ideal = rows.filter(r => r.arm === 'with_skill'), control = rows.filter(r => r.arm === 'without_skill');
  const res = { ideal: { correct: count(ideal, r => r.correct === true), scored: count(ideal, r => r.status === 'graded'), trials: ideal.length },
    control: { correct: count(control, r => r.correct === true), scored: count(control, r => r.status === 'graded'), trials: control.length } };
  const reasons = [];
  if (res.control.correct > c.controlMaxCorrect) reasons.push(`control correct ${res.control.correct} of ${res.control.trials}`);
  if (res.ideal.correct < c.idealMinCorrect) reasons.push(`ideal correct ${res.ideal.correct} of ${res.ideal.trials}`);
  return { ...res, keep: reasons.length === 0, reason: reasons.join('; ') || null };
}
/** The selection from the screening receipts; null while screening is unfinished. */
export function selectionFrom(dir, study, ids, manifestSha256) {
  const order = seedOrder(study.seed, ids), screened = [], selected = [];
  for (const id of order) {
    if (selected.length >= STUDY.tasks) break;
    const rq = requestsStatus(study, id);
    if (!rq.filled) { screened.push({ task: id, keep: false, reason: rq.reason }); continue; }
    const ir = path.join(dir, 'screen', id, 'ideal', 'receipt.json'), er = path.join(dir, 'screen', id, 'exec', 'receipt.json');
    if (exists(ir) && readJson(ir).studyOutcome !== 'frozen') { screened.push({ task: id, keep: false, reason: 'ideal skill refused by skillforge validate' }); continue; }
    if (!exists(er)) return null;
    const rec = readJson(er);
    const d = rec.invalid ? { keep: false, reason: 'ideal skill refused by the eval preview' } : screenDecision(rec.rows);
    screened.push({ task: id, ...d });
    if (d.keep) selected.push(id);
  }
  return { manifestSha256, seed: study.seed, order, screened, selected, shortfall: Math.max(0, STUDY.tasks - selected.length) };
}
function readSelection(dir) {
  const f = path.join(dir, 'screen', 'selection.json');
  need(exists(f), 'Refused: screening has not finished; run screen first.');
  return readJson(f);
}
async function checkSelection(ctx) {
  const s = readSelection(ctx.dir), again = selectionFrom(ctx.dir, ctx.study, ctx.sealed.manifest.tasks, sha(fs.readFileSync(path.join(ctx.dir, 'manifest.json'))));
  need(equal(s, again), 'custody: selection.json does not follow from the screening receipts and the seal');
  return s;
}

export async function screen(o, deps = {}) {
  return withRun(o, deps, 'screen', async ctx => {
    const ids = ctx.sealed.manifest.tasks, mh = sha(fs.readFileSync(path.join(ctx.dir, 'manifest.json')));
    let kept = 0;
    for (const id of seedOrder(ctx.study.seed, ids)) {
      if (kept >= STUDY.tasks) break;
      if (!requestsStatus(ctx.study, id).filled) { ctx.log(`${id}: dropped, requests not filled`); continue; }
      const root = path.join(ctx.dir, 'screen', id), unit = `screen:${id}`;
      if (!exists(path.join(root, 'exec', 'receipt.json'))) {
        if (!hasEntry(ctx, unit) && !ctx.ledger.fits(screenReserveUsd())) return ctx.stop(`hold-back: $${ctx.ledger.spent()} spent; screening ${id} needs $${screenReserveUsd()}`, 'budget');
        const st = stageCase(ctx, root, id), ideal = freezeIdeal(ctx, st, path.join(root, 'ideal'));
        if (ideal.studyOutcome !== 'frozen') { ctx.log(`${id}: dropped, ideal skill refused by validate`); continue; }
        const r = await execUnit(ctx, { unit, dir: path.join(root, 'exec'), st, name: 'ideal-1', skill: ideal, repeats: STUDY.screen.idealRepeats, controlRepeats: STUDY.screen.controlRepeats });
        if (r.stop) return r.stop;
      }
      const rec = readJson(path.join(root, 'exec', 'receipt.json')), d = rec.invalid ? { keep: false } : screenDecision(rec.rows);
      ctx.log(`${id}: ${d.keep ? 'KEEP' : 'drop'}${d.reason ? ` (${d.reason})` : ''}`);
      if (d.keep) kept++;
    }
    const sel = selectionFrom(ctx.dir, ctx.study, ids, mh), f = path.join(ctx.dir, 'screen', 'selection.json');
    if (!exists(f)) writeOnce(f, sel);
    need(equal(readJson(f), sel), 'custody: selection.json changed');
    ctx.log(`selection: ${sel.selected.length} task(s)${sel.shortfall ? `, shortfall ${sel.shortfall}` : ''}`);
    return { done: true, selected: sel.selected, shortfall: sel.shortfall };
  });
}

// --------------------------------------------------------------------------------------------- drafts
/** Authoring order within a task: the 6 drafts alternating creators, Anthropic first. */
export const draftOrder = (c = STUDY) => Array.from({ length: c.drafts }, (_, i) => ['anthropic', 'skillforge'].map(cr => ({ creator: cr, draft: i + 1 }))).flat();
const mainUnits = id => ({
  drafts: draftOrder().map(d => ({ ...d, unit: `draft:${id}:${label(d.creator, d.draft)}`, reserveUsd: STUDY.reserve[d.creator] })),
  exec: [{ creator: 'ideal', draft: 1 }, ...draftOrder()].map(d => ({ ...d, unit: `exec:${id}:${label(d.creator, d.draft)}`,
    reserveUsd: round6((d.creator === 'ideal' ? STUDY.correct.repeats + STUDY.correct.controlRepeats : STUDY.correct.repeats) * STUDY.reserve.execution) })),
  trigger: draftOrder().map(d => ({ ...d, unit: `trig:${id}:${label(d.creator, d.draft)}`,
    reserveUsd: round6((STUDY.requests.positives + STUDY.requests.nearMisses) * STUDY.trigger.repeats * STUDY.trigger.reservePerSessionUsd) })),
});
const unitDir = (dir, unit) => { const [kind, id, l] = unit.split(':'); return path.join(dir, kind === 'trig' ? 'trigger' : 'main', id, kind === 'draft' ? 'drafts' : kind === 'exec' ? 'exec' : '', l); };
/** What the task still needs reserved: every unit with no receipt and no ledger entry yet. */
export function remainingUsd(ctx, id) {
  const u = mainUnits(id);
  return round6([...u.drafts, ...u.exec, ...u.trigger].filter(x => !exists(path.join(unitDir(ctx.dir, x.unit), 'receipt.json')) && !hasEntry(ctx, x.unit)).reduce((s, x) => s + x.reserveUsd, 0));
}
export const MAIN_KINDS = new Set(['draft', 'exec', 'trig']);
/** A study task has started once any of its draft, correctness or skill-choice units has a ledger entry; screening is
 *  its own unit and does not start a task. */
export const startedTasks = (entries, selected, except) => selected.filter(t => t !== except && entries.some(e => {
  const [kind, id] = e.unit.split(':'); return id === t && MAIN_KINDS.has(kind);
}));
/** protocol.md "Hold-back": a study task starts only if what is spent, what started tasks still need and this task's
 *  remaining reservation all fit under the ceiling. */
function holdBack(ctx, id, selected) {
  const started = startedTasks(ctx.ledger.entries, selected, id);
  const needUsd = round6([...started, id].reduce((s, t) => s + remainingUsd(ctx, t), 0));
  return ctx.ledger.fits(needUsd) ? null : ctx.stop(`hold-back: $${ctx.ledger.spent()} spent; ${id} and the started tasks still reserve $${needUsd}`, 'budget');
}

const NEVER_WRITTEN = /no-draft|never|missing-folder|no draft folder/i;
async function draftUnit(ctx, st, u) {
  const io = ctx.io, dir = unitDir(ctx.dir, u.unit), receiptFile = path.join(dir, 'receipt.json'), claimFile = path.join(dir, 'claim.json');
  if (exists(receiptFile)) return { receipt: readJson(receiptFile) };
  if (exists(claimFile)) {
    if (ctx.ledger.open(u.unit)) ctx.ledger.settle(u.unit, u.reserveUsd, 'reservation (interrupted)');
    const receipt = { ...u, outcome: 'unknown', studyOutcome: 'interrupted', reason: 'interrupted', chargedUsd: u.reserveUsd };
    writeOnce(receiptFile, receipt); return { receipt };
  }
  const why = await ctx.guard();
  if (why) return { stop: ctx.stop(why) };
  if (!ctx.ledger.open(u.unit) && !ctx.ledger.reserve(u.unit, u.reserveUsd)) {
    // Skipped by the budget: not a loss; the task becomes incomplete, and the run stops cleanly.
    mkdirs(io, dir); const receipt = { ...u, outcome: 'skipped', studyOutcome: 'skipped', reason: 'spend ceiling', chargedUsd: 0 };
    writeOnce(receiptFile, receipt);
    return { receipt, stop: ctx.stop(`spend ceiling: $${ctx.ledger.spent()} spent, ${u.unit} reserves $${u.reserveUsd}`, 'budget') };
  }
  mkdirs(io, dir);
  const prompt = wrapped(u.creator, st.t);
  writeOnce(claimFile, { unit: u.unit, reserveUsd: u.reserveUsd, promptSha256: sha(prompt), briefSha256: sha(brief(st.t)), runId: ctx.runId });
  ctx.log(`${u.unit}: authoring`);
  const attempts = []; let a = null, cost = 0, costKnown = true;
  for (let n = 1; n <= H2H.attempts; n++) {
    const at = path.join(dir, `attempt-${n}`), workspace = path.join(at, 'workspace'), authored = path.join(workspace, st.t.id);
    const recordDir = path.join(at, 'record'), frozen = path.join(at, 'frozen', st.t.id);
    io.mkdir(at); io.mkdir(workspace);
    if (u.creator === 'anthropic') {
      io.mkdir(authored); io.mkdir(recordDir);
      const r = await ctx.anthropic({ workspace, recordDir, name: st.t.id, prompt, model: MODELS.anthropic });
      a = { outcome: r.outcome === 'drafted' ? 'drafted' : r.outcome === 'rejected' ? 'unknown' : r.outcome, reason: r.failure ?? r.reason ?? null, retry: r.outcome === 'rejected',
        costUsd: r.costUsd ?? null, observedModel: [...new Set([r.observedModels?.init, ...(r.observedModels?.assistant ?? [])].filter(Boolean))].join(',') || null,
        elapsedMs: r.elapsedMs ?? null, activation: r.activation ?? null, activationAttested: r.activation?.attested === true, guardReason: r.guardReason ?? null };
      if (r.outcome === 'drafted') {
        try {
          const dirs = [], files = io.inventory(authored, dirs);
          io.mkdir(path.join(at, 'frozen')); io.mkdir(frozen);
          for (const d of dirs) io.mkdir(path.join(frozen, d));
          io.copyListed(authored, frozen, files);
          const copied = [];
          need(equal(io.inventory(frozen, copied), files) && equal(copied, dirs), 'custody: frozen copy differs');
          Object.assign(a, { outcome: 'frozen', frozen, candidateDigest: io.treeDigest(files), files, directories: dirs });
        } catch (e) { Object.assign(a, { outcome: 'failed', reason: `unfreezable: ${e.message}` }); }
      }
    } else {
      const c = { block: u.unit, task: st.t.id, prompt, dir: at, authored, recordDir, sandbox: path.join(at, 'sandbox'), frozenParent: path.join(at, 'frozen'), frozen };
      const r = await ctx.skillforge({ io, launch: ctx.launch, c, model: MODELS.skillforge }), m = skillforgeOutcome(r.row);
      a = { outcome: m.outcome, reason: m.reason, retry: m.retry, costUsd: r.row.costCredits == null ? null : r.row.costCredits * H2H.usdPerCredit,
        observedModel: r.observedModel ?? null, elapsedMs: r.row.elapsedMs ?? r.wallMs ?? null, activationAttested: null };
      if (m.outcome === 'frozen') Object.assign(a, { frozen, candidateDigest: r.row.candidateDigest, files: r.row.files, directories: r.row.directories });
    }
    if (a.costUsd == null) costKnown = false; else cost += a.costUsd;
    attempts.push({ attempt: n, outcome: a.outcome, reason: a.reason, costUsd: a.costUsd });
    if (!a.retry || a.outcome === 'breach') break;
    if (n < H2H.attempts && !ctx.ledger.fits(u.reserveUsd)) break;
  }
  const charged = round6(costKnown ? cost : cost + attempts.filter(x => x.costUsd == null).length * u.reserveUsd);
  ctx.ledger.settle(u.unit, charged, costKnown ? 'reported' : 'reported + reservation for unreported attempts');
  const { files, directories: _d, retry: _r, ...rest } = a;
  const receipt = { ...u, ...rest, attempts, costUsd: costKnown ? round6(cost) : null, chargedUsd: charged };
  if (a.outcome === 'frozen') {
    receipt.files = files;
    receipt.contents = describeDraft(st.t.id, files, io.bytes(path.join(a.frozen, 'SKILL.md')).toString('utf8'));
    receipt.suiteFile = suiteFile(ctx, st, label(u.creator, u.draft), receipt.contents.name ?? st.t.id);
    receipt.copilotValidate = validate(ctx, a.frozen, receipt.suiteFile, dir);
    receipt.studyOutcome = receipt.copilotValidate.ok ? 'frozen' : 'invalid';
  } else if (a.outcome === 'not-started') receipt.studyOutcome = 'interrupted';
  else receipt.studyOutcome = NEVER_WRITTEN.test(a.reason ?? '') ? 'never-written' : 'lost'; // failed, breach, or a second harness rejection
  writeOnce(receiptFile, receipt);
  ctx.log(`${u.unit}: ${receipt.studyOutcome}${receipt.reason ? ` (${receipt.reason})` : ''}, $${charged.toFixed(4)}${u.creator === 'anthropic' ? `, activation ${receipt.activationAttested ? receipt.activation?.via : 'NOT attested'}` : ''}`);
  if (a.outcome === 'breach') return { receipt, stop: ctx.stop(`breach in ${u.unit}: ${a.reason}`) };
  if (a.outcome === 'not-started') return { receipt, stop: ctx.stop(`${u.unit} could not start: ${a.reason}`) };
  return { receipt };
}
const draftReceipt = (dir, id, l) => { const f = path.join(dir, 'main', id, 'drafts', l, 'receipt.json'); return exists(f) ? readJson(f) : null; };

async function draftTask(ctx, id, selected) {
  const root = path.join(ctx.dir, 'main', id), lockFile = path.join(root, 'lock.json');
  if (exists(lockFile)) return null;
  const hb = holdBack(ctx, id, selected); if (hb) return hb;
  const st = stageCase(ctx, root, id);
  freezeIdeal(ctx, st, path.join(root, 'drafts', 'ideal-1'));
  for (const u of mainUnits(id).drafts) { const r = await draftUnit(ctx, st, u); if (r.stop) return r.stop; }
  const lock = { drafts: ['ideal-1', ...draftOrder().map(d => label(d.creator, d.draft))].map(l => { const r = draftReceipt(ctx.dir, id, l); return { draft: l, outcome: r.studyOutcome, candidateDigest: r.candidateDigest ?? null }; }) };
  writeOnce(lockFile, lock);
  return null;
}
async function correctTask(ctx, id, selected) {
  const root = path.join(ctx.dir, 'main', id);
  need(exists(path.join(root, 'lock.json')), `Refused: ${id} drafts are not locked; run draft first.`);
  const hb = holdBack(ctx, id, selected); if (hb) return hb;
  const st = stageCase(ctx, root, id);
  for (const u of mainUnits(id).exec) {
    const l = label(u.creator, u.draft), d = draftReceipt(ctx.dir, id, l), dir = unitDir(ctx.dir, u.unit);
    if (exists(path.join(dir, 'receipt.json'))) continue;
    if (d.studyOutcome !== 'frozen') { mkdirs(ctx.io, dir); writeOnce(path.join(dir, 'receipt.json'), { unit: u.unit, ran: false, notRun: `draft ${d.studyOutcome}`, rows: [] }); continue; }
    const ideal = u.creator === 'ideal';
    const r = await execUnit(ctx, { unit: u.unit, dir, st, name: l, skill: d, repeats: STUDY.correct.repeats, controlRepeats: ideal ? STUDY.correct.controlRepeats : 0 });
    if (r.stop) return r.stop;
  }
  return null;
}

// -------------------------------------------------------------------------------------------- trigger
export const triggerArgs = (frozen, suite, out, sandbox, concurrency, sessions, dry) => ['trigger', 'test', frozen, '--suite', suite,
  '--repeats', String(STUDY.trigger.repeats), '--trigger-rule', STUDY.trigger.rule, '--model', STUDY.trigger.model, '--max-runs', String(sessions),
  '--concurrency', String(concurrency), '--out', out, '--sandbox-root', sandbox, ...(dry ? ['--dry-run'] : []), '--json'];
const sameDir = (a, b) => typeof b === 'string' && path.isAbsolute(b) && path.relative(a, b) === '';
export function triggerPreviewProblems(pv, frozen, out, requests, concurrency) {
  const d = pv.data ?? {}, n = requests.length * STUDY.trigger.repeats;
  const checks = { exitCode: pv.code === 0, dryRun: d.dryRun === true, model: d.model === STUDY.trigger.model, rule: d.triggerRule === STUDY.trigger.rule,
    repeats: d.repeats === STUDY.trigger.repeats, arms: equal(d.arms, ['with_skill']), cases: equal(d.cases, requests.map(q => q.id)), sessions: d.sessions === n && d.trials === n,
    noGrader: d.graderSessions === 0 && d.comparisonSessions === 0, concurrency: d.concurrency === concurrency, skillDir: sameDir(frozen, d.skill?.dir), outDir: sameDir(out, d.outDir) };
  return Object.keys(checks).filter(k => !checks[k]);
}
/** One finished single-skill trigger batch: per-request first-tool and any-time verdicts, custody, cost. */
export function collectTrigger(io, out, digest, requests) {
  const runs = exists(out) ? fs.readdirSync(out).filter(d => exists(path.join(out, d, 'benchmark.json'))) : [];
  if (runs.length !== 1) return { problems: [`${runs.length} benchmarks, expected 1`], custody: false, trials: [] };
  const root = path.join(out, runs[0]), doc = readJson(path.join(root, 'benchmark.json')), problems = [];
  const snaps = exists(path.join(root, 'candidate.snapshot')) ? fs.readdirSync(path.join(root, 'candidate.snapshot')) : [];
  const custody = snaps.length === 1 && io.treeDigest(io.inventory(path.join(root, 'candidate.snapshot', snaps[0]))) === digest;
  if (!custody) problems.push('snapshot differs from the frozen draft');
  if (doc.model !== STUDY.trigger.model) problems.push(`model ${doc.model}`);
  if (doc.status !== 'complete') problems.push(`status ${doc.status}`);
  const kinds = new Map(requests.map(q => [q.id, q.kind])), seen = new Set();
  const trials = (doc.trials ?? []).filter(t => t.arm === 'with_skill' && kinds.has(t.evalId) && !seen.has(t.evalId) && seen.add(t.evalId)).map(t => {
    let credits = null;
    try { credits = io.accounting(fs.readFileSync(path.join(root, 'cases', t.evalId, t.arm, `trial-${String(t.trial).padStart(3, '0')}`, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s))).cost; } catch { /* unreported */ }
    const valid = t.valid === true && doc.model === STUDY.trigger.model;
    return { request: t.evalId, kind: kinds.get(t.evalId), valid, loaded: valid ? t.firstToolVerdict === 'invoked' : null, loadedAnyTime: valid ? t.anyTimeVerdict === 'invoked' : null,
      invalidReasons: t.invalidReasons ?? [], costUsd: credits == null ? null : round6(credits * STUDY.trigger.usdPerCredit) };
  });
  if ((doc.trials ?? []).length !== requests.length) problems.push(`${(doc.trials ?? []).length} trials, expected ${requests.length}`);
  return { benchmark: root, problems, custody, trials };
}
async function triggerUnit(ctx, st, u) {
  const io = ctx.io, dir = unitDir(ctx.dir, u.unit), receiptFile = path.join(dir, 'receipt.json'), claimFile = path.join(dir, 'claim.json');
  if (exists(receiptFile)) return {};
  const id = st.t.id, l = label(u.creator, u.draft), d = draftReceipt(ctx.dir, id, l), ex = readJson(path.join(unitDir(ctx.dir, `exec:${id}:${l}`), 'receipt.json'));
  if (d.studyOutcome !== 'frozen' || ex.invalid) { mkdirs(io, dir); writeOnce(receiptFile, { unit: u.unit, status: 'not-run', reason: `draft ${ex.invalid ? 'invalid' : d.studyOutcome}`, trials: [] }); return {}; }
  const n = STUDY.requests.positives + STUDY.requests.nearMisses, sessions = n * STUDY.trigger.repeats;
  const requests = seededShuffle(loadRequests(readJson(path.join(ctx.study.requests, `${id}.json`)), id, STUDY.requests), `${ctx.study.seed}\0${id}\0${l}`);
  const out = path.join(dir, 'runs'), sandbox = path.join(dir, 'sandbox'), settleFrom = (res, interrupted) => {
    const cost = round6(res.trials.reduce((s, t) => s + (t.costUsd ?? STUDY.trigger.reservePerSessionUsd), 0) + Math.max(0, sessions - res.trials.length) * STUDY.trigger.reservePerSessionUsd);
    if (ctx.ledger.open(u.unit)) ctx.ledger.settle(u.unit, interrupted ? u.reserveUsd : cost, interrupted ? 'reservation (interrupted)' : res.trials.every(t => t.costUsd != null) && res.trials.length === sessions ? 'reported' : 'reported + reservation for unreported trials');
    return interrupted ? u.reserveUsd : cost;
  };
  const finish = (res, extra) => {
    const charged = settleFrom(res, extra.interrupted);
    const receipt = { unit: u.unit, task: id, draft: l, status: extra.interrupted ? 'interrupted' : res.problems.length ? 'problem' : 'done', reason: res.problems?.join('; ') || (extra.interrupted ? 'interrupted' : null),
      sessions, chargedUsd: charged, candidateDigest: d.candidateDigest, ...extra, trials: res.trials };
    writeOnce(receiptFile, receipt);
    const scored = [...res.trials.map(t => t.valid), ...Array(Math.max(0, sessions - res.trials.length)).fill(false)];
    ctx.log(`${u.unit}: ${receipt.status}, matching ${res.trials.filter(t => t.kind === 'positive' && t.loaded).length}/${res.trials.filter(t => t.kind === 'positive' && t.valid).length}, look-alike ${res.trials.filter(t => t.kind === 'near-miss' && t.loaded).length}/${res.trials.filter(t => t.kind === 'near-miss' && t.valid).length}, $${charged}`);
    if (res.custody === false && !extra.interrupted && res.benchmark) return { stop: ctx.stop(`custody in ${u.unit}: ${res.problems.join('; ')}`) };
    if (scored.some(s => !s) && (extra.concurrency ?? 1) > 1) ctx.fallback(`unscored trial(s) in ${u.unit}`);
    const halt = ctx.logTrials(u.unit, scored);
    return halt ? { stop: ctx.stop(halt) } : {};
  };
  if (exists(claimFile)) {
    // A batch whose sessions all finished is collected, not rerun; otherwise it is charged its reservation.
    const c = readJson(claimFile), res = collectTrigger(io, out, d.candidateDigest, requests);
    if (res.benchmark && res.trials.length === sessions) return finish(res, { recovered: true, concurrency: c.concurrency, suiteSha256: c.suiteSha256 });
    return finish({ trials: [], problems: [] }, { interrupted: true });
  }
  const why = await ctx.guard();
  if (why) return { stop: ctx.stop(why) };
  need(io.treeDigest(io.inventory(d.frozen)) === d.candidateDigest, `custody: frozen draft ${l} of ${id} changed`);
  mkdirs(io, dir);
  const suiteDir = path.join(dir, 'suite');
  const suite = exists(path.join(suiteDir, 'evals.json')) ? { file: path.join(suiteDir, 'evals.json'), sha256: sha(fs.readFileSync(path.join(suiteDir, 'evals.json'))) }
    : writeSuite(id, requests, st.fixture, suiteDir, d.contents?.name ?? id, 'Head-to-head study: judged requests written from the brief only.');
  const pv = launchJson(ctx.launch, triggerArgs(d.frozen, suite.file, out, sandbox, ctx.concurrency, sessions, true), dir);
  need(!exists(out) && !exists(sandbox), 'trigger preview wrote output');
  const problems = triggerPreviewProblems(pv, d.frozen, out, requests, ctx.concurrency);
  if (problems.length) {
    if (pv.code === 3) { writeOnce(receiptFile, { unit: u.unit, status: 'invalid', reason: 'trigger preview refused the draft (exit 3)', rejection: pv.stderr.slice(-2000), trials: [] }); return {}; }
    return { stop: ctx.stop(`trigger preview mismatch in ${u.unit}: ${problems.join(', ')}`) };
  }
  if (!ctx.ledger.open(u.unit) && !ctx.ledger.reserve(u.unit, u.reserveUsd)) return { stop: ctx.stop(`spend ceiling: $${ctx.ledger.spent()} spent, ${u.unit} reserves $${u.reserveUsd}`, 'budget') };
  writeOnce(claimFile, { unit: u.unit, sessions, concurrency: ctx.concurrency, suiteSha256: suite.sha256, reserveUsd: u.reserveUsd, runId: ctx.runId });
  ctx.log(`${u.unit}: ${sessions} skill-choice session(s), concurrency ${ctx.concurrency}`);
  const started = Date.now(), live = launchJson(ctx.launch, triggerArgs(d.frozen, suite.file, out, sandbox, ctx.concurrency, sessions, false), dir);
  io.put(path.join(dir, 'stdout.txt'), live.stdout); io.put(path.join(dir, 'stderr.txt'), live.stderr);
  return finish(collectTrigger(io, out, d.candidateDigest, requests), { exitCode: live.code, elapsedMs: Date.now() - started, concurrency: ctx.concurrency, suiteSha256: suite.sha256 });
}
async function triggerTask(ctx, id, selected) {
  const units = mainUnits(id);
  need(units.exec.every(u => exists(path.join(unitDir(ctx.dir, u.unit), 'receipt.json'))), `Refused: ${id} correctness trials are not finished; run correct first.`);
  const hb = holdBack(ctx, id, selected); if (hb) return hb;
  const st = stageCase(ctx, path.join(ctx.dir, 'main', id), id);
  // protocol.md "Order": the skill-choice trials are shuffled with a seed from the study seed and the task id (draft
  // order here; request order inside each draft's batch in triggerUnit).
  for (const u of seededShuffle(units.trigger, `${ctx.study.seed}\0${id}`)) { const r = await triggerUnit(ctx, st, u); if (r.stop) return r.stop; }
  return null;
}

// ---------------------------------------------------------------------------------------------- phases
const PHASES = { draft: [draftTask], correct: [correctTask], trigger: [triggerTask], 'run-all': [draftTask, correctTask, triggerTask] };
/** draft | correct | trigger | run-all over the selected tasks, in the seeded order; run-all finishes each task before the next. */
export async function mainPhase(phase, o, deps = {}) {
  return withRun(o, deps, phase, async ctx => {
    const sel = await checkSelection(ctx), ids = o.tasks ?? sel.selected;
    need(ids.every(id => sel.selected.includes(id)), 'Refused: --tasks must be selected study tasks');
    for (const id of sel.selected.filter(x => ids.includes(x))) for (const step of PHASES[phase]) { const s = await step(ctx, id, sel.selected); if (s) return s; }
    return { done: true };
  });
}

// --------------------------------------------------------------------------------------------- analyse
const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
/** The study folder read into the analysis records (operator-analysis.mjs). */
export function loadStudy(dir) {
  const sel = readSelection(dir), tasks = [];
  for (const id of sel.selected) {
    const exec = l => { const f = path.join(dir, 'main', id, 'exec', l, 'receipt.json'); return exists(f) ? readJson(f) : null; };
    const trig = l => { const f = path.join(dir, 'trigger', id, l, 'receipt.json'); return exists(f) ? readJson(f) : null; };
    const tally = rows => rows.length ? { scored: count(rows, r => r.status === 'graded'), correct: count(rows, r => r.correct === true), strict: count(rows, r => r.strictPass === true) } : null;
    const drafts = draftOrder().map(({ creator, draft }) => {
      const l = label(creator, draft), r = draftReceipt(dir, id, l), e = exec(l), g = trig(l);
      let outcome = r ? r.studyOutcome : 'missing';
      if (outcome === 'frozen' && (e?.invalid || g?.status === 'invalid')) outcome = 'invalid';
      if (outcome === 'frozen' && g?.status === 'interrupted') outcome = 'frozen';
      const side = kind => { const ts = (g?.trials ?? []).filter(t => t.kind === kind); return { scored: count(ts, t => t.valid), loaded: count(ts, t => t.loaded === true), anyTime: count(ts, t => t.loadedAnyTime === true) }; };
      return { creator, draft, outcome, reason: r?.reason ?? null, costUsd: r?.costUsd ?? null, elapsedMs: r?.elapsedMs ?? null,
        correctness: e?.ran ? tally(e.rows.filter(x => x.arm === 'with_skill')) : null,
        trigger: g && g.status !== 'not-run' ? { positives: side('positive'), nearMisses: side('near-miss') } : null };
    });
    const ie = exec('ideal-1');
    tasks.push({ task: id, drafts, ideal: ie?.ran ? tally(ie.rows.filter(x => x.arm === 'with_skill')) : null, control: ie?.ran ? tally(ie.rows.filter(x => x.arm === 'without_skill')) : null });
  }
  return { selection: sel, tasks };
}
export function studyExtras(dir, tasks) {
  const all = tasks.flatMap(t => t.drafts), authoring = {};
  for (const c of ['skillforge', 'anthropic']) {
    const ds = all.filter(d => d.creator === c), costs = ds.filter(d => d.costUsd != null), times = ds.filter(d => d.elapsedMs != null);
    authoring[c] = { drafts: ds.length, frozen: count(ds, d => d.outcome === 'frozen'), failed: count(ds, d => FAILED.includes(d.outcome)),
      meanCostUsd: costs.length ? sum(costs, d => d.costUsd) / costs.length : null, meanMs: times.length ? sum(times, d => d.elapsedMs) / times.length : null };
  }
  const entries = readLines(path.join(dir, 'ledger.jsonl')), settles = entries.filter(e => e.type === 'settle');
  const ledger = createLedger(1e9, entries, () => {});
  const spend = { chargedUsd: ledger.spent(), reportedUsd: round6(sum(settles.filter(e => e.source === 'reported'), e => e.usd)), unreportedUnits: count(settles, e => e.source !== 'reported') };
  const stopFile = path.join(dir, 'stop.json'), runs = readLines(path.join(dir, 'runs.jsonl'));
  const ended = new Set(runs.filter(r => r.event === 'end').map(r => r.id)), faults = runs.filter(r => r.event === 'start' && !ended.has(r.id) && !exists(path.join(dir, 'run.lock')));
  const deviations = [...faults.map(f => `harness fault in the ${f.phase} run started ${f.at}; resumed from the ledger`),
    ...(exists(path.join(dir, 'concurrency.json')) ? [`concurrency fell back to 1: ${readJson(path.join(dir, 'concurrency.json')).reason}`] : [])];
  return { authoring, spend, stop: exists(stopFile) ? readJson(stopFile).reason : null, deviations, tasks };
}
export function analyseStudy(o) {
  const dir = path.resolve(o.study), { selection, tasks } = loadStudy(dir), a = analyse(tasks), extras = studyExtras(dir, tasks);
  const md = formatAnalysis(a, extras) + (selection.shortfall ? `\nScreening shortfall: ${selection.shortfall} task(s) fewer than ${STUDY.tasks}.\n` : '');
  fs.writeFileSync(path.join(dir, 'results.md'), md); fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ analysis: a, extras }, null, 2) + '\n');
  return { analysis: a, markdown: md };
}

// ------------------------------------------------------------------------------------- status, estimate
export function estimate(nTasks = STUDY.tasks, nCandidates = Math.round(STUDY.tasks * 1.3)) {
  const d = DURATION_S, drafts = nTasks * STUDY.drafts, s = {
    screen: nCandidates * d.screenTask,
    draft: drafts * (d.skillforgeDraft + d.anthropicDraft),
    correct: nTasks * (2 * STUDY.drafts + 1 + 1) * d.execSession,
    trigger: nTasks * 2 * STUDY.drafts * (STUDY.requests.positives + STUDY.requests.nearMisses) * STUDY.trigger.repeats * d.triggerSession,
  };
  return { seconds: s, hours: round6(Object.values(s).reduce((a, b) => a + b, 0) / 3600), maxReserveUsd: round6(nCandidates * screenReserveUsd() + nTasks * taskReserveUsd()) };
}
export function status(o) {
  const dir = path.resolve(o.study), lines = [], has = f => exists(path.join(dir, f));
  const ledger = createLedger(1e9, readLines(path.join(dir, 'ledger.jsonl')), () => {});
  lines.push(`study ${dir}`, `sealed: ${has('manifest.json') ? 'yes' : 'no'}; stopped: ${has('stop.json') ? readJson(path.join(dir, 'stop.json')).reason : 'no'}; spent $${ledger.spent()}`);
  if (has('screen/selection.json')) {
    const sel = readJson(path.join(dir, 'screen', 'selection.json'));
    lines.push(`selection: ${sel.selected.length} task(s), shortfall ${sel.shortfall}`);
    for (const id of sel.selected) {
      const n = (sub, f) => exists(path.join(dir, sub, id)) ? fs.readdirSync(path.join(dir, sub, id, f)).filter(x => exists(path.join(dir, sub, id, f, x, 'receipt.json'))).length : 0;
      lines.push(`  ${id}: drafts ${exists(path.join(dir, 'main', id, 'drafts')) ? n('main', 'drafts') : 0}/7, correctness ${exists(path.join(dir, 'main', id, 'exec')) ? n('main', 'exec') : 0}/7, skill choice ${exists(path.join(dir, 'trigger', id)) ? n('trigger', '') : 0}/6`);
    }
  } else lines.push('screening not finished');
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------- dry run
/** Every check a paid phase makes before its first session, with no model session: seal, pins, request files and trigger
 *  suites, eval previews for screening and correctness, trigger previews, Skillforge create previews, the Claude host
 *  and creator, ideal-skill validation, and the plan's sessions, reservations and time. */
export async function dryRun(o, deps = {}) {
  checkPins();
  const dir = path.resolve(o.study), study = readJson(path.join(dir, 'study.json')), mf = path.join(dir, 'manifest.json');
  const io = deps.io ?? await import('../execute-study.mjs'), launch = deps.launch ?? realLaunch;
  const report = { seal: null, host: null, tasks: [], ok: true };
  report.seal = exists(mf) ? { manifestSha256: sha(fs.readFileSync(mf)), diff: manifestDiff(readJson(mf).manifest, await computeManifest(study, deps)), rehearsal: readJson(mf).rehearsal } : { missing: true };
  if (!exists(mf) || report.seal.diff.length) report.ok = false;
  if (!deps.skipHost) {
    const { nativeGuards: g } = await import('../claude-native.mjs'), { CREATOR, HOST } = await import('../trigger/claude-trigger.mjs');
    let binary; try { g.nativeBinary(); binary = 'pinned binary found'; } catch (e) { binary = e.message; report.ok = false; }
    let creator; try { creator = `pinned tree, ${g.offering(CREATOR, 'skill-creator').size} files`; } catch (e) { creator = e.message; report.ok = false; }
    report.host = { claudeCode: HOST.claudeCode, binary, creator };
  }
  const { tasks, makeCase } = await loadTasks(study.tasksModule), root = path.join(dir, `dry-run-${Date.now()}`);
  fs.mkdirSync(root, { recursive: true });
  const { createArgs, checkCreatePreview } = await import('../delivery/operator.mjs');
  const { authorModelAdapter } = await import('./authoring.mjs');
  const conc = o.concurrency ?? STUDY.concurrency;
  for (const id of seedOrder(study.seed, tasks.map(t => t.id))) {
    const t = tasks.find(x => x.id === id), k = makeCase(t, study.seed), row = { task: id }, tdir = path.join(root, id);
    fs.mkdirSync(path.join(tdir, 'case', 'fixture'), { recursive: true }); fs.writeFileSync(path.join(tdir, 'case', 'fixture', 'input.json'), k.fixture);
    const a = wrapped('anthropic', t), s = wrapped('skillforge', t);
    row.brief = a.startsWith('/skill-creator ') && a.includes(brief(t)) && s === brief(t) ? 'ok' : 'MISMATCH';
    const rq = requestsStatus(study, id); row.requests = rq.filled ? 'filled' : rq.reason;
    const ideal = path.join(study.idealSkills, id);
    if (!exists(path.join(ideal, 'SKILL.md'))) row.ideal = 'missing';
    else {
      const suite = path.join(tdir, 'case', 'suite.json'); fs.writeFileSync(suite, JSON.stringify(suiteFor(id, id, k.prompt, k.outputs), null, 2) + '\n');
      const v = launchJson(launch, ['validate', ideal, '--suite', suite, '--json'], tdir); row.ideal = v.data?.ok === true ? 'valid' : `validate exit ${v.code}`;
      const base = { unit: 'dry', task: id, draft: 'ideal-1', model: STUDY.trigger.model, concurrency: conc, frozen: ideal, suiteFile: suite, evalSeed: 1 };
      const shapes = { screenPaired: [true, STUDY.screen.controlRepeats], screenSkillOnly: [false, STUDY.screen.idealRepeats - STUDY.screen.controlRepeats],
        correctPaired: [true, STUDY.correct.repeats], correctSkillOnly: [false, STUDY.correct.repeats] };
      for (const [name, [withControl, repeats]] of Object.entries(shapes)) {
        const c = { ...base, withControl, repeats, sessions: (withControl ? 2 : 1) * repeats, out: path.join(tdir, `runs-${name}`), sandbox: path.join(tdir, `sb-${name}`) };
        const pv = launchJson(launch, evalArgs(c, true), tdir); row[name] = evalPreviewProblems(c, pv).join(', ') || 'ok';
      }
      if (rq.filled) {
        const requests = seededShuffle(loadRequests(readJson(path.join(study.requests, `${id}.json`)), id, STUDY.requests), `${study.seed}\0${id}\0dry`);
        const suiteT = writeSuite(id, requests, Buffer.from(k.fixture), path.join(tdir, 'trigger-suite'), id, 'dry run');
        const out = path.join(tdir, 'trig-runs'), n = requests.length * STUDY.trigger.repeats;
        const pv = launchJson(launch, triggerArgs(ideal, suiteT.file, out, path.join(tdir, 'trig-sb'), conc, n, true), tdir);
        row.trigger = triggerPreviewProblems(pv, ideal, out, requests, conc).join(', ') || `ok (${n} sessions)`;
      }
    }
    const c = { task: id, prompt: s, dir: tdir, authored: path.join(tdir, 'workspace', id), recordDir: path.join(tdir, 'record'), sandbox: path.join(tdir, 'sandbox') };
    fs.mkdirSync(path.join(tdir, 'workspace'), { recursive: true });
    const ad = authorModelAdapter(MODELS.skillforge, c.recordDir), cp = launchJson(launch, ad.args(createArgs(c, true)), tdir);
    try { checkCreatePreview(c, ad.preview(cp)); row.createPreview = 'ok'; } catch (e) { row.createPreview = e.message; }
    if (Object.entries(row).some(([key, v]) => key !== 'task' && key !== 'requests' && typeof v === 'string' && v !== 'ok' && v !== 'valid' && v !== 'filled' && !v.startsWith('ok ('))) report.ok = false;
    report.tasks.push(row);
  }
  report.plan = { candidates: tasks.length, filled: report.tasks.filter(r => r.requests === 'filled').length, perTaskReserveUsd: taskReserveUsd(), screenReserveUsd: screenReserveUsd(),
    sessions: { screen: `${STUDY.screen.idealRepeats + STUDY.screen.controlRepeats} per screened task`, drafts: STUDY.tasks * 2 * STUDY.drafts,
      correctness: STUDY.tasks * (2 * STUDY.drafts + 2), skillChoice: STUDY.tasks * 2 * STUDY.drafts * (STUDY.requests.positives + STUDY.requests.nearMisses) },
    estimate: estimate(STUDY.tasks, Math.min(tasks.length, Math.round(STUDY.tasks * 1.3))) };
  fs.rmSync(root, { recursive: true, force: true });
  return report;
}

// ------------------------------------------------------------------------------------------------- CLI
export function parseStudyArgs(argv) {
  const o = { cmd: argv[0], concurrency: undefined, authorizeAiUse: false, rehearsal: false, json: false };
  const keys = { '--study': 'study', '--tasks-module': 'tasksModule', '--ideal-skills': 'idealSkills', '--requests': 'requests', '--protocol': 'protocol', '--seed': 'seed' };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i], v = () => { need(i + 1 < argv.length, `${a} needs a value`); return argv[++i]; };
    if (keys[a]) o[keys[a]] = v();
    else if (a === '--tasks') o.tasks = v().split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--max-usd') o.maxUsd = Number(v());
    else if (a === '--concurrency') o.concurrency = Number(v());
    else if (a === '--authorize-ai-use') o.authorizeAiUse = true;
    else if (a === '--rehearsal') o.rehearsal = true;
    else if (a === '--allow-shortfall') o.allowShortfall = true;
    else if (a === '--json') o.json = true;
    else throw new Error(`unknown option ${a}`);
  }
  need(o.study, '--study <folder> is required');
  need(o.concurrency === undefined || o.concurrency === 1 || o.concurrency === 2, '--concurrency must be 1 or 2 (2 is validated)');
  return o;
}
export const STUDY_COMMANDS = Object.freeze(['seal', 'screen', 'draft', 'correct', 'trigger', 'run-all', 'analyse', 'status', 'study-dry-run']);
export async function studyMain(argv, deps = {}) {
  const out = deps.out ?? (s => process.stdout.write(s)), o = parseStudyArgs(argv);
  const print = r => out((o.json || typeof r !== 'string' ? JSON.stringify(r, null, 2) : r) + '\n');
  if (o.cmd === 'seal') { const r = await seal(o, deps); print(r); return r.sealed && r.matches ? 0 : 1; }
  if (o.cmd === 'screen') { const r = await screen(o, deps); print(r); return r.done ? 0 : 1; }
  if (['draft', 'correct', 'trigger', 'run-all'].includes(o.cmd)) {
    if (o.cmd === 'run-all') {
      const sel = path.join(path.resolve(o.study), 'screen', 'selection.json');
      if (!exists(sel)) { const s = await screen(o, deps); if (!s.done) { print(s); return 1; } }
      const r = await mainPhase('run-all', o, deps);
      if (!r.done && !r.kind) { print(r); return 1; }
      print(r); out(analyseStudy(o).markdown); return r.done ? 0 : 1;
    }
    const r = await mainPhase(o.cmd, o, deps); print(r); return r.done ? 0 : 1;
  }
  if (o.cmd === 'analyse') { const r = analyseStudy(o); out(o.json ? JSON.stringify(r.analysis, null, 2) + '\n' : r.markdown); return 0; }
  if (o.cmd === 'status') { out(status(o)); return 0; }
  if (o.cmd === 'study-dry-run') { const r = await dryRun(o, deps); print(r); return r.ok ? 0 : 1; }
  throw new Error(`usage: node run.mjs ${STUDY_COMMANDS.join('|')} --study <folder> [options]`);
}
