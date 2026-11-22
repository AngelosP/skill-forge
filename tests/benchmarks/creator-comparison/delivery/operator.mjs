// Delivery rerun operator: Skillforge (current main, Copilot) first drafts vs a Copilot no-skill control.
// `plan` reads public material only and never starts a process. `run` needs --authorize-ai-use and a
// --max-usd spend ceiling before it touches git, the pack or the launcher. Ledger conventions follow
// ../followup/operator.mjs: preview -> claim (wx) -> closed -> receipt, chained by digests, never replayed.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { TASK_IDS, task, briefs, outputsFor } from './tasks.mjs';
import { gradeWorkspace } from './checker.mjs';
import { sessionDisposition, studyStop, unknownSessionLimit } from './stop-rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '../../../..');
const stock = path.join(repo, 'tools', 'copilot-skill-creator');
const launcherRel = 'skills/copilot-skill-creator/scripts/skillforge.ps1';
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const sha = b => createHash('sha256').update(b).digest('hex');
const digest = v => sha(JSON.stringify(v));
const canonical = v => JSON.stringify(v, null, 2) + '\n';
const text = b => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const empty = a => Array.isArray(a) && !a.length;
const count = n => Number.isSafeInteger(n) && n >= 0;
const sameDir = (a, b) => typeof b === 'string' && path.isAbsolute(b) && path.relative(a, b) === '';
function need(ok, message) { if (!ok) throw new Error(message); }

export const DESIGN = Object.freeze({
  id: 'delivery-rerun',
  question: 'On fresh tasks, does Copilot + a Skillforge first draft now deliver every required output file?',
  skillforge: { commit: 'af219bb308eb975e907910674e71e563116add2c', tree: 'b019ce499c45bc0afd2bb1392db57aaf2ed6d073', version: '0.2.0',
    sdk: '1.0.34', launcher: launcherRel, fixFile: 'tools/copilot-skill-creator/src/runtime/copilot/sdk-port.ts',
    fixText: 'sections: { environment_context: { action: "preserve" } }' },
  // Mirrors the complete-skill pilot (Sonnet author, Haiku executor), whose gap this retests.
  models: { author: 'claude-sonnet-5.5', executor: 'claude-haiku-5.5' },
  arms: { skillforge: 'with_skill', control: 'without_skill' },
  host: 'Copilot (Skillforge checkout launcher, SKILLFORGE_ROOT=tools/copilot-skill-creator)',
  repeats: 2, seconds: { author: 300, execution: 180 }, activation: 'auto', concurrency: 1, interviews: 0, repairs: 0,
  // USD per session (1 credit = $0.01). Means were measured in the 2026-11-22 one-task live prototype (~6 credits per
  // first-draft create, ~0.3 credits per execution); maxima stay conservative (pilot execution max 0.856 credits).
  costs: { usdPerCredit: 0.01, source: 'measured: one-task live prototype, 2026-11-22 (dlv-proto-20261122)',
    authoring: { mean: 0.06, max: 0.20 }, execution: { mean: 0.003, max: 0.009 } },
  // Skillforge create/eval expose no per-session spend cap; sessions are bounded by count (--max-repairs 0, --max-runs) and time.
  sessionCaps: { spend: null, author: '--max-repairs 0, 1 session, --timeout 300', execution: '--max-runs 4, --timeout 180' },
  baseline: { source: 'complete-skill-pilot (historical, different tasks)', anthropic: '39/39', skillforge: '33/39', none: '19/39' },
  success: { deliveryRate: 0.9, minimumValidShare: 0.8 },
});
const sources = ['operator.mjs', 'tasks.mjs', 'checker.mjs', 'pack.mjs', 'stop-rules.mjs', 'protocol.md'];
// Shared, still-evolving modules are not hashed whole. The run binds the top-level declarations it depends on: the
// functions it calls and the module-level helpers and constants those call (plus the cap's values), so unrelated edits to
// those files never block a resume but a change to anything used does.
export const SHARED_USED = Object.freeze({
  '../execute-study.mjs': ['local', 'disjoint', 'privateRoot', 'bytes', 'read', 'mkdir', 'put', 'save', 'names', 'inventory', 'treeDigest',
    'copyListed', 'exists', 'accounting', /* helpers */ 'sha', 'text', 'json', 'count', 'need', 'goodName', 'inside', 'directory'],
  '../claude-native.mjs': ['bytes', 'directory', 'requirePrivate', /* helpers */ 'need', 'Stop', 'stat', 'samePath', 'sameID', 'ACL'],
  '../study-stops.mjs': ['unknownSessionLimit', 'unknownCapExceeded', /* helpers */ 'UNKNOWN_SESSION_CAP'],
});
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Source text of one top-level declaration (function, class, const/let incl. destructuring), or null when absent. */
export function declaration(source, name) {
  const lines = source.split(/\r?\n/), n = escapeRe(name);
  const start = new RegExp(`^(?:export\\s+)?(?:(?:async\\s+)?function\\*?\\s+${n}\\b|class\\s+${n}\\b|(?:const|let)\\s+(?:${n}\\b|\\{[^}]*\\b${n}\\b[^}]*\\}))`);
  const top = /^(?:export\s|const\s|let\s|var\s|function[\s*]|async\s+function|class\s|import\s|\/\/|\/\*)/;
  const i = lines.findIndex(l => start.test(l));
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !top.test(lines[j])) j++;
  return lines.slice(i, j).join('\n').trimEnd();
}
/** Fingerprint of the shared code this study depends on, and the unknown cap at the planned size. */
export function sharedFingerprint(sources, stops, plannedSessions) {
  const functions = {};
  for (const [file, names] of Object.entries(SHARED_USED)) for (const n of names) {
    const d = declaration(sources[file] ?? '', n);
    functions[`${file}#${n}`] = d === null ? null : sha(d);
  }
  const limit = stops.unknownSessionLimit(plannedSessions);
  return { functions, unknownLimit: limit,
    capAtLimit: [stops.unknownCapExceeded(limit, plannedSessions), stops.unknownCapExceeded(limit + 1, plannedSessions)] };
}
async function loadShared() {
  const sources = Object.fromEntries(Object.keys(SHARED_USED).map(f => [f, fs.readFileSync(path.join(here, f), 'utf8')]));
  return [sources, await import('../study-stops.mjs')];
}
// ------------------------------------------------------------------------------------------ plan
export function plan(tasks = TASK_IDS.length) {
  need(Number.isSafeInteger(tasks) && tasks >= 1 && tasks <= TASK_IDS.length, `--tasks must be 1..${TASK_IDS.length}`);
  const ids = TASK_IDS.slice(0, tasks), R = DESIGN.repeats, c = DESIGN.costs;
  const blocks = [
    ...ids.map(id => ({ block: `author:${id}`, phase: 'author', task: id, sessions: 1, maxUsd: c.authoring.max })),
    ...ids.map((id, i) => ({ block: `execute:${id}`, phase: 'execute', task: id, seed: i + 1, sessions: 2 * R, maxUsd: 2 * R * c.execution.max })),
  ].map((b, i) => ({ sequence: i + 1, ...b }));
  const sessions = { authoring: tasks, withSkill: tasks * R, control: tasks * R, execution: 2 * tasks * R, total: tasks + 2 * tasks * R };
  const usd = (n, k) => +(n * c[k].mean).toFixed(4), top = (n, k) => +(n * c[k].max).toFixed(4);
  const cost = { authoring: { sessions: tasks, meanUsd: usd(tasks, 'authoring'), maxUsd: top(tasks, 'authoring') },
    execution: { sessions: sessions.execution, meanUsd: usd(sessions.execution, 'execution'), maxUsd: top(sessions.execution, 'execution') } };
  cost.total = { meanUsd: +(cost.authoring.meanUsd + cost.execution.meanUsd).toFixed(4), maxUsd: +(cost.authoring.maxUsd + cost.execution.maxUsd).toFixed(4) };
  const inputs = Object.fromEntries(sources.map(f => { const p = path.join(here, f); return [f, fs.existsSync(p) ? sha(fs.readFileSync(p)) : null]; }));
  const body = { design: DESIGN, tasks: ids, blocks, sessions,
    sessionsByHost: { copilot: sessions.total, claudeCode: 0 }, cost,
    success: { threshold: Math.ceil(DESIGN.success.deliveryRate * sessions.withSkill), of: sessions.withSkill },
    unknownSessionLimit: unknownSessionLimit(sessions.total), briefsSha256: sha(canonical(briefs())), inputs };
  return { ...body, planDigest: digest(body) };
}

const money = n => `$${n.toFixed(2)}`;
export function formatPlan(p) {
  const L = [];
  L.push(`Delivery rerun plan (${p.tasks.length} task${p.tasks.length === 1 ? '' : 's'}) - DRY RUN, nothing is started`);
  L.push(`Question: ${DESIGN.question}`);
  L.push(`Skillforge: based on commit ${DESIGN.skillforge.commit.slice(0, 7)} (tool tree ${DESIGN.skillforge.tree.slice(0, 8)}), v${DESIGN.skillforge.version}, SDK ${DESIGN.skillforge.sdk}; working-folder fix required in sdk-port.ts; tool folder and launcher pinned by content when the run starts`);
  L.push(`Models: author ${DESIGN.models.author}, executor ${DESIGN.models.executor} (same as the complete-skill pilot)`);
  L.push(`Arms: Skillforge first draft (with_skill) vs no-skill control (without_skill), both on Copilot; ${DESIGN.repeats} repeats each`);
  L.push(`Comparison point: pilot's historical Anthropic result ${DESIGN.baseline.anthropic} delivered (not a same-task head-to-head)`);
  L.push('', 'Schedule:');
  L.push('  #   block                          sessions  max $');
  for (const b of p.blocks) L.push(`  ${String(b.sequence).padStart(2)}  ${b.block.padEnd(30)} ${String(b.sessions).padStart(8)}  ${b.maxUsd.toFixed(3)}`);
  L.push('', 'Sessions by host:');
  L.push(`  Copilot     ${p.sessionsByHost.copilot} (${p.sessions.authoring} authoring + ${p.sessions.withSkill} with skill + ${p.sessions.control} control)`);
  L.push(`  Claude Code ${p.sessionsByHost.claudeCode}`);
  const c = DESIGN.costs;
  L.push('', `Cost estimate (Copilot; per-session means ${c.source}; maxima conservative):`);
  L.push(`  authoring  ${p.cost.authoring.sessions} x $${c.authoring.mean} (max $${c.authoring.max}) = ${money(p.cost.authoring.meanUsd)} (max ${money(p.cost.authoring.maxUsd)})`);
  L.push(`  execution  ${p.cost.execution.sessions} x $${c.execution.mean} (max $${c.execution.max}) = ${money(p.cost.execution.meanUsd)} (max ${money(p.cost.execution.maxUsd)})`);
  L.push(`  total      ${money(p.cost.total.meanUsd)} (max ${money(p.cost.total.maxUsd)})`);
  L.push('  Claude Code / Anthropic authoring: not in this study (cost unknown, not estimated)');
  L.push('', `Success (fixed in advance): with-skill trials delivering all required files >= 90% (${p.success.threshold}/${p.success.of} for this plan; 22/24 at full size); correctness reported alongside.`);
  if (p.tasks.length < TASK_IDS.length) L.push('PROTOTYPE: fewer than 12 tasks measures real cost only; it is not a study observation and needs its own pack and run root.');
  L.push(`Stops: integrity breach, or more than ${p.unknownSessionLimit} unknown sessions; a stop that leaves blocks unrun makes the verdict INCONCLUSIVE.`);
  L.push('Spend ceiling: checked before each block against that block\'s worst case (max $ above). Skillforge has no per-session spend cap, so one block can still overrun it.');
  L.push(`Plan digest: ${p.planDigest}`);
  return L.join('\n') + '\n';
}

// ------------------------------------------------------------------------------- pure helpers
/** True when a block whose worst case is blockMaxUsd still fits under the ceiling. Checked before a block only: Skillforge
 *  create/eval have no per-session spend cap, so a block whose real cost exceeds its planned maximum can overrun the ceiling. */
export const ceilingAllows = ({ spentUsd, blockMaxUsd, maxUsd }) => spentUsd + blockMaxUsd <= maxUsd + 1e-9;
/** Spend so far: known session costs, and each unknown-cost session charged at its maximum. */
export function spent(rows) {
  return rows.reduce((s, r) => s + (r.costCredits != null ? r.costCredits * DESIGN.costs.usdPerCredit :
    r.dispatched ? DESIGN.costs[r.phase === 'author' ? 'authoring' : 'execution'].max : 0), 0);
}
export function authorPrompt(id) {
  const b = briefs().find(x => x.id === id);
  return `${b.description}\n\nWrite one reusable Agent Skill named ${id} that lets an agent do this task correctly for any input of this shape. One draft only, with no follow-up questions or revisions.`;
}
export const createArgs = (c, dry) => ['create', c.prompt, '--out', c.authored, '--record', c.recordDir, '--sandbox-root', c.sandbox,
  '--model', DESIGN.models.author, '--timeout', String(DESIGN.seconds.author), '--no-interview', '--max-repairs', '0', ...(dry ? ['--dry-run'] : []), '--json'];
export const evalArgs = (c, dry) => ['eval', 'run', c.frozen, '--suite', c.suiteFile, '--case', c.task, '--model', DESIGN.models.executor,
  '--activation', DESIGN.activation, '--repeats', String(DESIGN.repeats), '--concurrency', '1', '--timeout', String(DESIGN.seconds.execution),
  '--sandbox-root', c.sandbox, '--out', c.out, '--baseline', 'none', '--seed', String(c.seed), '--max-runs', String(2 * DESIGN.repeats),
  ...(dry ? ['--dry-run'] : []), '--json'];
export function checkCreatePreview(c, r) {
  const d = r.data ?? {};
  const checks = { exitCode: r.code === 0, schemaVersion: d.schemaVersion === 1, command: d.command === 'create', dryRun: d.dryRun === true,
    maxSessions: d.maxSessions === 1, interview: d.interview === false, maxRepairs: d.maxRepairs === 0, model: d.model === DESIGN.models.author,
    name: d.name === c.task, contextFiles: empty(d.contextFiles), skillDir: sameDir(c.authored, d.skillDir),
    sandboxRoot: sameDir(c.sandbox, d.sandboxRoot), record: sameDir(c.recordDir, d.record) };
  const bad = Object.keys(checks).filter(k => !checks[k]);
  // Field names only: values may echo a mangled task description.
  need(!bad.length, `create preview differs from the plan (${bad.join(', ')})`);
}
export function checkEvalPreview(c, r) {
  const d = r.data, n = 2 * DESIGN.repeats;
  need(r.code === 0 && d?.schemaVersion === 1 && d.command === 'eval run' && d.dryRun === true && d.model === DESIGN.models.executor &&
    d.activationMode === 'auto' && d.repeats === DESIGN.repeats && d.concurrency === 1 && d.timeoutMs === DESIGN.seconds.execution * 1000 &&
    d.maxRuns === n && d.sessions === n && d.trials === n && d.graderSessions === 0 && d.comparisonSessions === 0 && d.graderModel === null &&
    d.blindCompare === false && equal(d.cases, [c.task]) && equal([...d.arms].sort(), ['with_skill', 'without_skill']) &&
    d.suite?.id === c.task && sameDir(c.suiteFile, d.suite.file) && d.skill?.name === c.task && sameDir(c.frozen, d.skill.dir) &&
    sameDir(c.out, d.outDir), 'eval preview differs from the plan');
}

/** Fixed-in-advance verdict from ledger rows. */
export function summarize(p, rows, stop = null) {
  const exec = rows.filter(r => r.phase === 'execute'), authors = rows.filter(r => r.phase === 'author');
  const arm = a => {
    const all = exec.filter(r => r.arm === a), graded = all.filter(r => r.status === 'graded');
    const lost = a === 'with_skill' ? all.filter(r => r.status === 'author-failed') : [];
    const k = f => graded.filter(r => r[f]).length;
    return { scheduled: a === 'with_skill' ? p.sessions.withSkill : p.sessions.control, graded: graded.length,
      authorFailed: lost.length, unknown: all.filter(r => r.status === 'unknown').length,
      delivered: k('delivered'), correct: k('correct'), strictPass: k('strictPass') };
  };
  const sf = arm('with_skill'), ctl = arm('without_skill');
  // Author failures count as non-delivery for Skillforge: the product produced no usable skill.
  const denominator = sf.graded + sf.authorFailed, rate = denominator ? sf.delivered / denominator : null;
  const validShare = (sf.graded + sf.authorFailed) / p.sessions.withSkill;
  const unknownSessions = rows.filter(r => r.status === 'unknown').length;
  const ran = new Set(rows.map(r => r.block)), unrun = p.blocks.filter(b => !ran.has(b.block)).map(b => b.block);
  // Any stop (spend ceiling included) or unrun block leaves the planned sample incomplete: no gap verdict either way.
  const verdict = stop ? `INCONCLUSIVE (stopped: ${stop}${unrun.length ? `; ${unrun.length} blocks unrun` : ''})` :
    unrun.length ? `INCONCLUSIVE (${unrun.length} blocks unrun)` :
    validShare < DESIGN.success.minimumValidShare ? 'INCONCLUSIVE (too few valid trials)' :
    rate >= DESIGN.success.deliveryRate ? 'GAP CLOSED' : 'GAP NOT CLOSED';
  return { planDigest: p.planDigest, verdict, stop, unrunBlocks: unrun,
    skillforge: { ...sf, deliveryRate: rate, threshold: Math.ceil(DESIGN.success.deliveryRate * denominator),
      deliveredUnknownAsFail: `${sf.delivered}/${sf.scheduled}`, correctRate: denominator ? sf.correct / denominator : null },
    control: { ...ctl, deliveryRate: ctl.graded ? ctl.delivered / ctl.graded : null, correctRate: ctl.graded ? ctl.correct / ctl.graded : null },
    authoring: { scheduled: p.sessions.authoring, frozen: authors.filter(r => r.status === 'frozen').length,
      failed: authors.filter(r => r.status === 'author-failed').length, unknown: authors.filter(r => r.status === 'unknown').length },
    unknownSessions, spentUsd: +spent(rows).toFixed(4), historical: DESIGN.baseline };
}

// ---------------------------------------------------------------------------- live dependencies
function realGit(...args) {
  const r = spawnSync('git', ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  need(r.status === 0, 'git failed'); return r.stdout.trim();
}
function realLaunch(args, cwd) {
  const env = { SKILLFORGE_ROOT: stock };
  for (const k of ['SystemRoot', 'SystemDrive', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
    'HOMEDRIVE', 'HOMEPATH', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP', 'USERNAME', 'OS']) if (process.env[k]) env[k] = process.env[k];
  return spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(repo, launcherRel), ...args],
    { cwd, env, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
}
/** Content digest of the Skillforge tool folder as it is on disk: every file git would track there (tracked or new, not
 *  ignored), sorted by relative path, with the SHA-256 of its bytes (null if deleted). Ignored folders (node_modules, dist,
 *  .skillforge, release, coverage) are left out: the launcher runs src/cli/index.ts from source, and the SDK it loads from
 *  node_modules is pinned by version separately. */
export function toolContent(git = realGit, readFile = fs.readFileSync) {
  const listed = git('ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'tools/copilot-skill-creator');
  const files = [...new Set(listed.split('\0').filter(Boolean))].sort();
  need(files.length > 0, 'Skillforge source pin mismatch (no tool files)');
  const lines = files.map(f => {
    let b = null;
    try { b = readFile(path.join(repo, ...f.split('/'))); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
    return `${f}\0${b === null ? 'deleted' : sha(b)}\n`;
  });
  return { files: files.length, sha256: sha(lines.join('')) };
}
/** Source pins, bound by content when the run starts and compared before and after every block: the tool folder's
 *  working-tree files and the launcher's bytes (both may carry uncommitted fixes), the version, the SDK and the
 *  working-folder fix. Git HEAD is not a pin; run() records it as information only. */
export function sourcePins(git = realGit, readFile = fs.readFileSync) {
  const s = DESIGN.skillforge, readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
  const pins = {
    toolContent: toolContent(git, readFile),
    launcherSha256: sha(readFile(path.join(repo, ...launcherRel.split('/')))),
    version: readJson(path.join(stock, 'package.json')).version,
    sdk: ['copilot-sdk', 'copilot-sdk-win32-x64'].map(n => readJson(path.join(stock, 'node_modules', '@github', n, 'package.json')).version),
    fix: fs.readFileSync(path.join(repo, s.fixFile), 'utf8').includes(s.fixText),
  };
  need(pins.version === s.version && pins.sdk.every(v => v === s.sdk) && pins.fix,
    'Skillforge source pin mismatch (version, SDK or working-folder fix)');
  return pins;
}

// -------------------------------------------------------------------------------- collection
async function schemas() { return import(pathToFileURL(path.join(stock, 'src', 'schemas', 'run.ts')).href); }
const readEvents = (io, f) => text(io.bytes(f, 32 * 1024 * 1024)).split('\n').filter(Boolean).map(s => JSON.parse(s));
const unknown = (row, reason, breach = null) => Object.assign(row, { status: 'unknown', reason, ...(breach ? { breach } : {}) });

/** The {{request}} part of a recorded author prompt, or null if the prompt is missing or does not fit the template. */
export function receivedDescription(io, template, name, file) {
  let recorded;
  try { recorded = text(io.bytes(file)); } catch { return null; }
  const fill = t => t.replace(/\{\{(name|context)\}\}/g, (_, k) => ({ name, context: 'none' })[k]);
  const [head, tail, ...more] = template.split('{{request}}');
  if (tail === undefined || more.length) return null;
  const before = fill(head), after = fill(tail);
  return recorded.length >= before.length + after.length && recorded.startsWith(before) && recorded.endsWith(after)
    ? recorded.slice(before.length, recorded.length - after.length) : null;
}

function collectDraft(io, c, result) {
  const row = { block: c.block, phase: 'author', task: c.task, status: null, reason: null, dispatched: true, candidateDigest: null,
    costCredits: null, elapsedMs: null, activation: null };
  const records = io.exists(c.recordDir) ? io.names(c.recordDir) : [];
  if (records.length !== 1 || !new RegExp(`^\\d{8}-\\d{6}-create-${c.task}-[0-9a-f]{4}$`).test(records[0])) return unknown(row, 'no-record', 'unproved-cleanup');
  const trial = path.join(c.recordDir, records[0], 'sessions', '01-draft');
  let r, events;
  try { r = JSON.parse(text(io.bytes(path.join(trial, 'session.json')))); events = readEvents(io, path.join(trial, 'events.jsonl')); }
  catch { return unknown(row, 'no-record', 'unproved-cleanup'); }
  if (!(r.cleanup?.stopped === true && r.cleanup.disconnected && r.cleanup.sessionDeleted && empty(r.cleanup.errors) &&
    (!io.exists(c.sandbox) || empty(io.names(c.sandbox))))) return unknown(row, 'cleanup', 'unproved-cleanup');
  if (!r.mediation || r.mediation.unmediated.outside !== 0) return unknown(row, 'outside-access', 'outside-write');
  row.costCredits = io.accounting(events).cost; row.elapsedMs = count(r.wallTimeMs) ? r.wallTimeMs : null;
  const users = events.filter(e => e.type === 'user.message');
  if (!users.length && r.status === 'blocked') return Object.assign(unknown(row, 'preflight-failed'), { dispatched: false });
  const template = text(io.bytes(path.join(stock, 'prompts', 'author.md')));
  // The description Skillforge actually received must be exactly authorPrompt(task); a launcher that mangles quotes
  // would otherwise author a skill for a different brief. Evidence: the recorded prompt.md, which embeds it verbatim.
  if (receivedDescription(io, template, c.task, path.join(trial, 'prompt.md')) !== c.prompt) return unknown(row, 'description-mangled');
  const prompt = template.replace(/\{\{(name|request|context)\}\}/g, (_, k) => ({ name: c.task, request: c.prompt, context: 'none' })[k]);
  if (users.length !== 1 || r.promptSha256 !== sha(prompt) || sha(users[0].data.content) !== r.promptSha256) return unknown(row, 'harness');
  if (r.status === 'timed_out' || r.wallTimeMs > DESIGN.seconds.author * 1000) return unknown(row, 'timeout');
  const usage = events.filter(e => e.type === 'assistant.usage');
  if (r.tool?.version !== DESIGN.skillforge.version || (r.runtime?.sdkVersion ?? r.tool?.sdkVersion) !== DESIGN.skillforge.sdk ||
    r.model !== DESIGN.models.author || !usage.length || !usage.every(e => e.data.model === DESIGN.models.author)) return unknown(row, 'runtime');
  if (!empty(r.writtenElsewhere) || events.some(e => e.type === 'skill.invoked' || e.type.startsWith('subagent.'))) return unknown(row, 'contamination');
  row.sessionFolderWrites = r.mediation.sessionFolderWrites;
  // A session that did not complete (SDK error, cancelled, ...) says nothing about Skillforge's draft: unknown.
  if (r.status !== 'completed') return unknown(row, 'session-error');
  const d = result.data;
  // author-failed only when the session completed and Skillforge itself rejected the draft.
  if (!r.usable || d?.validation?.ok === false || result.code === 3) return Object.assign(row, { status: 'author-failed', reason: 'invalid-draft' });
  if (!io.exists(c.authored)) return unknown(row, 'session-error');
  if (result.code !== 0 || d?.command !== 'create' || d.exitCode !== 0 || d.name !== c.task || d.chosenAttempt !== 1 ||
    d.attempts?.length !== 1 || !sameDir(c.authored, d.skillDir)) return unknown(row, 'harness');
  const dirs = [], files = io.inventory(c.authored, dirs);
  if (!files.some(f => f.path === 'SKILL.md')) return Object.assign(row, { status: 'author-failed', reason: 'no-skill-md' });
  if (d.treeSha256 !== io.treeDigest(files)) return unknown(row, 'collection');
  // Freeze the first draft as produced; no edits. Locked before any execution.
  io.mkdir(c.frozenParent); io.mkdir(c.frozen); for (const dd of dirs) io.mkdir(path.join(c.frozen, dd)); io.copyListed(c.authored, c.frozen, files);
  const copied = [];
  need(equal(io.inventory(c.frozen, copied), files) && equal(copied, dirs), 'custody: frozen copy differs');
  return Object.assign(row, { status: 'frozen', candidateDigest: io.treeDigest(files), files, directories: dirs,
    hasScripts: files.some(f => f.path.startsWith('scripts/')) });
}

async function collectExecution(io, c, result) {
  const arms = ['with_skill', 'without_skill'], R = DESIGN.repeats;
  const rows = arms.flatMap(arm => Array.from({ length: R }, (_, i) => ({ block: c.block, phase: 'execute', task: c.task, arm, trial: i + 1,
    status: null, reason: null, dispatched: true, costCredits: null, elapsedMs: null, activation: null })));
  const all = (reason, breach) => { for (const r of rows) unknown(r, reason, breach); return rows; };
  const d = result.data, id = d?.benchmarkId;
  if (!(d && Array.isArray(d.leftovers) && empty(d.leftovers) && (!io.exists(c.sandbox) || empty(io.names(c.sandbox))))) return all('cleanup', 'unproved-cleanup');
  if (!([0, 5].includes(result.code) && d.command === 'eval run' && d.planned === 2 * R && d.recorded === 2 * R && d.aborted === false &&
    typeof id === 'string' && equal(io.names(c.out), [id]))) return all('harness');
  const { manifestSchema, runRecordSchema } = io.schemas ?? await schemas(), root = path.join(c.out, id);
  let m;
  try { m = manifestSchema.parse(io.read(path.join(root, 'manifest.json'))); } catch { return all('harness'); }
  if (!(m.model === DESIGN.models.executor && m.repeats === R && m.seed === c.seed && m.skill?.name === c.task &&
    m.skill.snapshotSha256 === c.candidateDigest && m.runtime.sdkVersion === DESIGN.skillforge.sdk &&
    m.suite.sha256 === sha(io.bytes(c.suiteFile)))) return all('snapshot');
  for (const row of rows) {
    const rel = `cases/${c.task}/${row.arm}/trial-${String(row.trial).padStart(3, '0')}`, trial = path.join(root, rel);
    let r, events;
    try { r = runRecordSchema.parse(io.read(path.join(trial, 'run.json'))); events = readEvents(io, path.join(trial, 'events.jsonl')); }
    catch { unknown(row, 'no-record', 'unproved-cleanup'); continue; }
    if (!(r.cleanup.stopped === true && r.cleanup.disconnected && r.cleanup.sessionDeleted && r.cleanup.sandboxRemoved && empty(r.cleanup.errors))) {
      unknown(row, 'cleanup', 'unproved-cleanup'); continue;
    }
    if (!r.mediation || r.mediation.unmediated.outside !== 0) { unknown(row, 'outside-access', 'outside-write'); continue; }
    row.costCredits = io.accounting(events).cost; row.elapsedMs = r.wallTimeMs; row.activation = r.activation.verdict;
    const users = events.filter(e => e.type === 'user.message');
    if (!users.length && r.status === 'blocked') { Object.assign(unknown(row, 'preflight-failed'), { dispatched: false }); continue; }
    if (r.runId !== `${id}/${rel.slice('cases/'.length)}` || r.arm !== row.arm || r.trial !== row.trial || r.evalId !== c.task ||
      users.length !== 1 || r.promptSha256 !== c.pins.promptSha256 || sha(users[0].data.content) !== c.pins.promptSha256) { unknown(row, 'harness'); continue; }
    if (r.model !== DESIGN.models.executor || r.sdkVersion !== DESIGN.skillforge.sdk || !equal(r.tokenUsage?.models, [DESIGN.models.executor])) { unknown(row, 'runtime'); continue; }
    if (r.skillSha256 !== (row.arm === 'with_skill' ? c.candidateDigest : null) || r.isolation.snapshotUnchanged === false) { unknown(row, 'snapshot'); continue; }
    if (r.status === 'timed_out' || r.wallTimeMs > DESIGN.seconds.execution * 1000) { unknown(row, 'timeout'); continue; }
    if (r.status !== 'completed') { unknown(row, 'session-error'); continue; }
    // Rebuild the final workspace from the attested output list: unchanged files are the staged fixture.
    const files = [];
    let ok = true;
    for (const f of r.outputs) {
      if (f.status === 'unchanged') { ok &&= f.path === 'input.json' && f.sha256 === c.pins.fixtureSha256; files.push({ path: f.path, bytes: c.fixture }); continue; }
      const p = path.join(trial, 'outputs', ...f.path.split('/'));
      const b = f.saved && io.exists(p) ? io.bytes(p) : null;
      ok &&= b !== null && sha(b) === f.sha256 && b.length === f.bytes;
      files.push({ path: f.path, bytes: b ?? Buffer.alloc(0) });
    }
    if (!ok) { unknown(row, 'collection'); continue; }
    const outsideWrites = r.mediation.sessionFolderWrites > 0 || r.mediation.unmediated.outside > 0;
    const g = gradeWorkspace({ inputs: { 'input.json': c.fixture }, outputs: c.outputs, files, outsideWrites });
    Object.assign(row, { status: 'graded', ...g, sessionFolderWrites: r.mediation.sessionFolderWrites });
  }
  return rows;
}

// ---------------------------------------------------------------------------------- live run
export function parseArgs(argv) {
  const o = { cmd: argv[0], tasks: TASK_IDS.length, json: false, authorizeAiUse: false, maxUsd: null, runRoot: null, pack: null, commitment: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i], v = () => { need(i + 1 < argv.length, `${a} needs a value`); return argv[++i]; };
    if (a === '--tasks') o.tasks = Number(v());
    else if (a === '--json') o.json = true;
    else if (a === '--authorize-ai-use') o.authorizeAiUse = true;
    else if (a === '--max-usd') o.maxUsd = Number(v());
    else if (a === '--run-root') o.runRoot = v();
    else if (a === '--pack') o.pack = v();
    else if (a === '--commitment') o.commitment = v();
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

/** Gates that must pass before anything is read, spawned or written. */
export function liveGate(o) {
  need(o.authorizeAiUse === true, 'Refused: a live run starts paid AI sessions; pass --authorize-ai-use to allow it.');
  need(Number.isFinite(o.maxUsd) && o.maxUsd > 0, 'Refused: pass a spend ceiling with --max-usd <dollars>.');
  const p = plan(o.tasks);
  need(ceilingAllows({ spentUsd: 0, blockMaxUsd: p.blocks[0].maxUsd, maxUsd: o.maxUsd }), `Refused: --max-usd ${o.maxUsd} cannot cover even the first block (max $${p.blocks[0].maxUsd}).`);
  need(typeof o.runRoot === 'string' && typeof o.pack === 'string' && hex(o.commitment), 'Refused: --run-root, --pack and --commitment <sha256> are required.');
  return p;
}

export async function run(o, deps = {}) {
  const p = liveGate(o);
  const git = deps.git ?? realGit, launch = deps.launch ?? realLaunch, log = deps.log ?? (s => process.stderr.write(s + '\n'));
  const io = await import('../execute-study.mjs'), packs = await import('./pack.mjs');
  const pins = sourcePins(git);
  const runRoot = io.local(o.runRoot), pack = io.local(o.pack), op = path.join(runRoot, 'operator');
  need(io.disjoint(repo, runRoot) && io.disjoint(repo, pack) && io.disjoint(runRoot, pack), 'run root and pack must be outside the checkout and apart');
  io.privateRoot(runRoot); packs.verify(pack, o.commitment);
  const shared = sharedFingerprint(...await loadShared(), p.sessions.total);
  need(Object.values(shared.functions).every(Boolean), 'a shared helper this study uses is missing');
  const binding = { study: DESIGN.id, planDigest: p.planDigest, tasks: p.tasks, commitmentDigest: o.commitment, runRoot, pack, pins, shared };
  const bindingFile = path.join(op, 'binding.json');
  // HEAD is information only: it is saved beside the binding but never compared.
  if (!io.exists(op)) { io.mkdir(op); io.mkdir(path.join(op, 'blocks')); io.save(bindingFile, { ...binding, info: { head: git('rev-parse', 'HEAD') } }); }
  const { info: _info, ...bound } = io.read(bindingFile);
  need(equal(bound, binding), 'Refused: this run root is bound to a different plan, pack, source pin or shared helper.');
  need(!io.exists(path.join(op, 'stop.json')), `Refused: this study already stopped (${io.exists(path.join(op, 'stop.json')) ? io.read(path.join(op, 'stop.json')).reason : ''}).`);
  const blockDir = b => path.join(op, 'blocks', `${String(b.sequence).padStart(2, '0')}-${b.block.replace(':', '-')}`);
  const lockFile = path.join(op, 'lock.json'), authors = p.blocks.filter(b => b.phase === 'author');
  let previous = digest(binding);
  const rows = [], breaches = [], drafts = new Map();
  const halt = reason => { io.save(path.join(op, 'stop.json'), { reason, previous }); return reason; };
  let stop = null;

  for (const b of p.blocks) {
    if (b.phase === 'execute' && b === p.blocks[authors.length]) { // Lock all first drafts before any execution.
      const lock = { previous, drafts: authors.map(a => { const r = rows.find(x => x.block === a.block);
        return { task: a.task, status: r.status, candidateDigest: r.candidateDigest ?? null }; }) };
      if (!io.exists(lockFile)) io.save(lockFile, lock);
      need(equal(io.read(lockFile), lock), 'custody: draft lock changed');
      previous = digest(lock);
    }
    const dir = blockDir(b), claimFile = path.join(dir, 'claim.json'), receiptFile = path.join(dir, 'receipt.json');
    const c = { block: b.block, task: b.task, seed: b.seed, dir, workspace: path.join(dir, 'workspace'), authored: path.join(dir, 'workspace', b.task),
      recordDir: path.join(dir, 'record'), sandbox: path.join(dir, 'sandbox'), out: path.join(dir, 'runs'), suiteFile: path.join(dir, 'suite.json'),
      frozenParent: path.join(dir, 'frozen'), frozen: path.join(dir, 'frozen', b.task) };
    if (b.phase === 'execute') {
      const owner = drafts.get(b.task);
      Object.assign(c, owner ? { frozen: owner.frozen, candidateDigest: owner.candidateDigest } : {});
    }
    if (io.exists(receiptFile)) { // Resume: verify the chain and move on, never replay.
      const v = io.read(receiptFile), start = io.read(claimFile);
      need(start.previous === previous && v.claimDigest === digest(start) && v.rows.every(r => r.block === b.block), 'custody: ledger chain mismatch');
      rows.push(...v.rows); previous = digest(v);
      for (const r of v.rows) if (r.status === 'frozen') {
        need(io.treeDigest(io.inventory(c.frozen)) === r.candidateDigest, 'custody: frozen draft changed');
        drafts.set(b.task, { frozen: c.frozen, candidateDigest: r.candidateDigest });
      }
      continue;
    }
    if (io.exists(claimFile)) { // Claimed but never closed: the sessions' outcome is unknown and is not retried.
      const start = io.read(claimFile);
      need(start.previous === previous, 'custody: ledger chain mismatch');
      const lost = b.phase === 'author' ? [{ block: b.block, phase: 'author', task: b.task, status: 'unknown', reason: 'interrupted', dispatched: true, costCredits: null }] :
        ['with_skill', 'without_skill'].flatMap(arm => [1, 2].map(trial => ({ block: b.block, phase: 'execute', task: b.task, arm, trial, status: 'unknown', reason: 'interrupted', dispatched: true, costCredits: null })));
      const v = { claimDigest: digest(start), rows: lost }; io.save(receiptFile, v); rows.push(...lost); previous = digest(v);
    } else {
      // Spend ceiling: halt before a block whose worst case would exceed it.
      const spentUsd = spent(rows);
      if (!ceilingAllows({ spentUsd, blockMaxUsd: b.maxUsd, maxUsd: o.maxUsd })) { stop = 'spend-ceiling'; log(`Halted before ${b.block}: spent ~$${spentUsd.toFixed(3)}, ceiling $${o.maxUsd}.`); break; }
      need(equal(sourcePins(git), pins), 'source-pin-change');
      if (!io.exists(dir)) io.mkdir(dir);
      let collected;
      if (b.phase === 'execute' && !c.candidateDigest) { // No usable first draft: nothing to execute; no session is started.
        const reason = rows.find(r => r.block === `author:${b.task}`).status === 'author-failed' ? 'author-failed' : 'unknown';
        const start = { planDigest: p.planDigest, block: b.block, previous, noSend: reason };
        io.save(claimFile, start);
        collected = ['with_skill', 'without_skill'].flatMap(arm => [1, 2].map(trial => ({ block: b.block, phase: 'execute', task: b.task, arm, trial,
          status: arm === 'with_skill' && reason === 'author-failed' ? 'author-failed' : 'not-run', reason: 'no-draft', dispatched: false, costCredits: null })));
        const v = { claimDigest: digest(start), rows: collected }; io.save(receiptFile, v); rows.push(...collected); previous = digest(v);
        log(`${b.block}: not run (no draft)`);
        continue;
      }
      if (b.phase === 'author') {
        c.prompt = authorPrompt(b.task); io.mkdir(c.workspace);
      } else {
        const kase = packs.loadCase(pack, o.commitment, b.task);
        Object.assign(c, { fixture: kase.fixture, outputs: kase.outputs, pins: kase.pins, prompt: kase.prompt });
        need(io.treeDigest(io.inventory(c.frozen)) === c.candidateDigest, 'custody: frozen draft changed');
        const suite = { schemaVersion: 1, id: b.task, skillName: b.task, cases: [{ kind: 'execution', id: b.task, prompt: c.prompt, fixture: 'fixture',
          expectedArtifacts: c.outputs.map(x => x.name) }] };
        if (!io.exists(path.join(dir, 'fixture'))) { io.mkdir(path.join(dir, 'fixture')); io.put(path.join(dir, 'fixture', 'input.json'), c.fixture); io.save(c.suiteFile, suite); }
        need(io.bytes(path.join(dir, 'fixture', 'input.json')).equals(c.fixture) && io.bytes(c.suiteFile).equals(Buffer.from(canonical(suite))), 'custody: staged case drift');
      }
      const args = b.phase === 'author' ? createArgs : evalArgs;
      const invoke = dry => {
        const r = launch(args(c, dry), dir);
        need(!r.error && !r.signal && Number.isInteger(r.status), 'launcher closure uncertain');
        let data = null; try { data = JSON.parse(r.stdout); } catch { /* failure reported on stderr */ }
        return { code: r.status, data, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      };
      const pristine = () => need(!io.exists(c.out) && !io.exists(c.sandbox) && !io.exists(c.recordDir), 'dry run wrote output');
      pristine();
      const dry = invoke(true);
      (b.phase === 'author' ? checkCreatePreview : checkEvalPreview)(c, dry); pristine();
      const preview = { planDigest: p.planDigest, block: b.block, argv: args(c, false), native: dry.data };
      if (io.exists(path.join(dir, 'preview.json'))) need(equal(io.read(path.join(dir, 'preview.json')), preview), 'preview changed');
      else io.save(path.join(dir, 'preview.json'), preview);
      const start = { planDigest: p.planDigest, block: b.block, previous, previewDigest: digest(preview), maxUsd: o.maxUsd, spentUsd };
      io.save(claimFile, start);
      log(`${b.block}: running (${b.sessions} session${b.sessions > 1 ? 's' : ''})`);
      const live = invoke(false);
      io.put(path.join(dir, 'stdout.txt'), live.stdout); io.put(path.join(dir, 'stderr.txt'), live.stderr);
      io.save(path.join(dir, 'closed.json'), { claimDigest: digest(start), code: live.code, data: live.data });
      collected = b.phase === 'author' ? [collectDraft(io, c, live)] : await collectExecution(io, c, live);
      for (const r of collected) if (r.status === 'frozen') drafts.set(b.task, { frozen: c.frozen, candidateDigest: r.candidateDigest });
      const v = { claimDigest: digest(start), rows: collected.map(({ files, directories, ...r }) => r) };
      io.save(receiptFile, v); rows.push(...v.rows); previous = digest(v);
      log(`${b.block}: ${v.rows.map(r => r.status + (r.delivered != null ? (r.delivered ? '/delivered' : '/missing') : '')).join(', ')}`);
    }
    for (const r of rows.filter(x => x.block === b.block)) {
      const d = sessionDisposition({ status: r.status, breach: r.breach ?? null });
      if (d.studyStop) breaches.push(d.studyStop);
    }
    try { need(equal(sourcePins(git), pins), 'pins'); } catch { breaches.push('source-pin-change'); }
    stop = studyStop({ breaches, unknownSessions: rows.filter(r => r.status === 'unknown').length, plannedSessions: p.sessions.total });
    if (stop) { halt(stop); log(`Study stopped: ${stop}`); break; }
  }
  return summarize(p, rows, stop);
}

export const offline = Object.freeze({ collectDraft, collectExecution });

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const o = parseArgs(process.argv.slice(2));
    need(['plan', 'run'].includes(o.cmd), 'usage: node operator.mjs plan [--tasks N] [--json] | run --authorize-ai-use --max-usd X --run-root DIR --pack DIR --commitment SHA256 [--tasks N]');
    if (o.cmd === 'plan') { const p = plan(o.tasks); process.stdout.write(o.json ? canonical(p) : formatPlan(p)); }
    else process.stdout.write(canonical(await run(o)));
  } catch (e) { process.stderr.write(`${e.message}\n`); process.exitCode = 1; }
}
