#!/usr/bin/env node
// Skill-choice prototype: does Copilot load each creator's frozen draft for requests that should match it, and stay
// quiet for look-alike requests on the same files? Reuses the trigger study's Copilot path (`skillforge trigger test
// <skillforge draft> --baseline <anthropic draft> --trigger-rule first-tool`) on drafts frozen by an earlier
// head-to-head run. No authoring session runs here.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createLedger, realLaunch } from './operator.mjs';
import { accounting, inventory, treeDigest } from '../execute-study.mjs';

export const TRIGGER = Object.freeze({
  model: 'claude-haiku-5.5',
  rule: 'first-tool',
  positives: 8,
  nearMisses: 4,
  // About 10x the mean Haiku 5.5 execution session in the pilot ($0.0016); settled at the reported cost.
  reservePerSessionUsd: 0.02,
  usdPerCredit: 0.01,
  arms: Object.freeze({ with_skill: 'skillforge', previous_skill: 'anthropic' }),
});

const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const sha = b => createHash('sha256').update(b).digest('hex');
const round6 = x => Math.round(x * 1e6) / 1e6;
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };

/** A request file: {positives: [...], nearMisses: [...]} with exactly counts.positives and counts.nearMisses entries
 *  (the prototype's 8 and 4 by default; the study passes its own 8 and 12). */
export function loadRequests(doc, taskId, counts = TRIGGER) {
  need(doc && Array.isArray(doc.positives) && Array.isArray(doc.nearMisses), `${taskId}: requests need positives and nearMisses arrays`);
  need(doc.positives.length === counts.positives && doc.nearMisses.length === counts.nearMisses,
    `${taskId}: expected ${counts.positives} positives and ${counts.nearMisses} near misses, got ${doc.positives.length} and ${doc.nearMisses.length}`);
  const all = [...doc.positives, ...doc.nearMisses];
  need(all.every(p => typeof p === 'string' && p.trim().length > 0), `${taskId}: every request must be a non-empty string`);
  need(new Set(all.map(p => p.trim())).size === all.length, `${taskId}: duplicate requests`);
  return [
    ...doc.positives.map((prompt, i) => ({ id: `positive-p${String(i + 1).padStart(2, '0')}`, kind: 'positive', prompt })),
    ...doc.nearMisses.map((prompt, i) => ({ id: `near-miss-n${String(i + 1).padStart(2, '0')}`, kind: 'near-miss', prompt })),
  ];
}

/** Trigger suite in the trigger study's format; every request gets the task's sample input.json as its fixture. */
export function writeSuite(taskId, requests, fixtureBytes, dir, skillName = taskId, description = 'Head-to-head skill-choice prototype: blind requests written from the brief only.') {
  const suite = { schemaVersion: 1, skillName, id: `${taskId}-trigger`, description, cases: [] };
  for (const q of requests) {
    const fixture = path.join(dir, 'fixtures', q.id);
    fs.mkdirSync(fixture, { recursive: true });
    fs.writeFileSync(path.join(fixture, 'input.json'), fixtureBytes);
    suite.cases.push({ id: q.id, kind: 'trigger', prompt: q.prompt, shouldInvoke: q.kind === 'positive', tags: [q.kind], fixture: `fixtures/${q.id}` });
  }
  const file = path.join(dir, 'evals.json');
  writeJson(file, suite);
  return { file, sha256: sha(fs.readFileSync(file)) };
}

export const unitSeed = (seed, unit) => parseInt(sha(`${seed}:${unit}`).slice(0, 8), 16) % 2147483647;

/** One batch per task and draft number: the Skillforge draft dN is the candidate, the Anthropic draft dN the baseline. */
export function plan({ tasks, drafts, repeats, seed, model = TRIGGER.model, concurrency = 2, source }) {
  const units = [];
  for (const d of drafts) for (const t of tasks) {
    const unit = `trig:${t}:d${d}`, sessions = (TRIGGER.positives + TRIGGER.nearMisses) * 2 * repeats;
    units.push({ unit, task: t, draft: d, sessions, reserveUsd: round6(sessions * TRIGGER.reservePerSessionUsd), seed: unitSeed(seed, unit),
      skillforge: `skillforge-${d}`, anthropic: `anthropic-${d}` });
  }
  return { kind: 'h2h-trigger', source, tasks, drafts, repeats, seed, model, concurrency, rule: TRIGGER.rule, units };
}

export const triggerArgs = (u, p, paths, dry) => ['trigger', 'test', paths.skillforge, '--baseline', paths.anthropic, '--suite', paths.suite,
  '--repeats', String(p.repeats), '--trigger-rule', TRIGGER.rule, '--seed', String(u.seed), '--model', p.model, '--max-runs', String(u.sessions),
  '--concurrency', String(p.concurrency), '--out', paths.out, '--sandbox-root', paths.sandbox, ...(dry ? ['--dry-run'] : []), '--json'];

/** The frozen draft of an earlier head-to-head run, checked against the digest its receipt recorded. */
export function frozenDraft(sourceBase, task, label) {
  const receipt = readJson(path.join(sourceBase, 'drafts', task, label, 'receipt.json'));
  need(receipt.outcome === 'frozen' && receipt.frozen && receipt.candidateDigest, `${task} ${label}: not a frozen draft`);
  need(treeDigest(inventory(receipt.frozen)) === receipt.candidateDigest, `custody: ${task} ${label} changed since it was frozen`);
  return { dir: receipt.frozen, digest: receipt.candidateDigest };
}

/** Reads one finished batch: per-request load verdicts for both arms, snapshot custody, and reported cost. */
export function collectBatch(u, p, out, digests, requests) {
  const runs = fs.existsSync(out) ? fs.readdirSync(out).filter(d => fs.existsSync(path.join(out, d, 'benchmark.json'))) : [];
  need(runs.length === 1, `${u.unit}: ${runs.length} benchmarks, expected 1`);
  const root = path.join(out, runs[0]), doc = readJson(path.join(root, 'benchmark.json'));
  const problems = [];
  if (doc.model !== p.model) problems.push(`model ${doc.model}`);
  if (doc.status !== 'complete') problems.push(`status ${doc.status}`);
  for (const [snap, creator] of [['candidate.snapshot', 'skillforge'], ['baseline.snapshot', 'anthropic']]) {
    const dir = path.join(root, snap, u.task);
    if (!fs.existsSync(dir) || treeDigest(inventory(dir)) !== digests[creator]) problems.push(`${creator} snapshot differs from the frozen draft`);
  }
  const kinds = new Map(requests.map(q => [q.id, q.kind]));
  const trials = (doc.trials ?? []).map(t => {
    const events = path.join(root, 'cases', t.evalId, t.arm, `trial-${String(t.trial).padStart(3, '0')}`, 'events.jsonl');
    let credits = null;
    try { credits = accounting(fs.readFileSync(events, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s))).cost; } catch { /* unreported */ }
    return { creator: TRIGGER.arms[t.arm] ?? null, request: t.evalId, kind: kinds.get(t.evalId) ?? null, repeat: t.trial, valid: t.valid === true,
      loaded: t.valid === true ? t.firstToolVerdict === 'invoked' : null, loadedAnyTime: t.valid === true ? t.anyTimeVerdict === 'invoked' : null,
      invalidReasons: t.invalidReasons ?? [], costUsd: credits == null ? null : round6(credits * TRIGGER.usdPerCredit) };
  });
  if (trials.length !== u.sessions) problems.push(`${trials.length} trials, expected ${u.sessions}`);
  if (trials.some(t => !t.creator || !t.kind)) problems.push('unexpected arm or request id');
  const costUsd = round6(trials.reduce((s, t) => s + (t.costUsd ?? TRIGGER.reservePerSessionUsd), 0)
    + Math.max(0, u.sessions - trials.length) * TRIGGER.reservePerSessionUsd);
  return { benchmark: root, problems, trials, costUsd, unreported: trials.filter(t => t.costUsd == null).length };
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv, o = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i].replace(/^--/, ''), flag = ['authorize-ai-use'].includes(k);
    o[k] = flag ? true : rest[++i];
  }
  return o;
}

export function summarize(base) {
  const receipts = fs.readdirSync(path.join(base, 'units')).map(u => path.join(base, 'units', u, 'receipt.json')).filter(f => fs.existsSync(f)).map(readJson);
  const lines = [], tot = {};
  lines.push('task              draft  creator     positives  near-misses  (any-time pos)  invalid');
  for (const r of receipts.sort((a, b) => a.draft - b.draft || a.task.localeCompare(b.task))) {
    if (r.status !== 'done') lines.push(`${r.task.padEnd(18)}d${r.draft}     ${r.status}${r.reason ? `: ${r.reason}` : ''}`);
    if (!r.trials?.length) continue;
    for (const c of ['skillforge', 'anthropic']) {
      const ts = r.trials.filter(t => t.creator === c), pos = ts.filter(t => t.kind === 'positive' && t.valid), nm = ts.filter(t => t.kind === 'near-miss' && t.valid);
      const a = tot[c] ??= { tp: 0, p: 0, fp: 0, n: 0, late: 0, invalid: 0 };
      const tp = pos.filter(t => t.loaded).length, fp = nm.filter(t => t.loaded).length, any = pos.filter(t => t.loadedAnyTime).length, inv = ts.filter(t => !t.valid).length;
      Object.assign(a, { tp: a.tp + tp, p: a.p + pos.length, fp: a.fp + fp, n: a.n + nm.length, late: a.late + any, invalid: a.invalid + inv });
      lines.push(`${r.task.padEnd(18)}d${r.draft}     ${c.padEnd(12)}${`${tp}/${pos.length}`.padEnd(11)}${`${fp}/${nm.length}`.padEnd(13)}${`${any}/${pos.length}`.padEnd(16)}${inv}`);
    }
  }
  for (const [c, a] of Object.entries(tot)) lines.push(`${c}: recall ${a.tp}/${a.p} = ${(a.tp / a.p).toFixed(3)}, false triggers ${a.fp}/${a.n} = ${(a.fp / a.n).toFixed(3)}, any-time recall ${a.late}/${a.p}, invalid ${a.invalid}`);
  const charged = receipts.reduce((s, r) => s + (r.costUsd ?? 0), 0), unreported = receipts.reduce((s, r) => s + (r.unreported ?? 0), 0);
  lines.push(`charged $${round6(charged)}; trials without a reported cost (charged at reservation): ${unreported}`);
  return lines.join('\n');
}

export async function main(argv, launch = realLaunch) {
  const o = parseArgs(argv);
  need(['dry-run', 'run', 'summary'].includes(o.cmd), 'usage: run-trigger.mjs dry-run|run|summary --base <dir> ...');
  need(o.base, '--base is required');
  const base = path.resolve(o.base);
  if (o.cmd === 'summary') return console.log(summarize(base));
  for (const k of ['source', 'requests', 'tasks', 'seed']) need(o[k], `--${k} is required`);
  const live = o.cmd === 'run';
  if (live) need(o['authorize-ai-use'] === true && Number(o['max-usd']) > 0, 'a live run needs --authorize-ai-use and --max-usd');
  const p = plan({ tasks: o.tasks.split(','), drafts: (o.drafts ?? '1').split(',').map(Number), repeats: Number(o.repeats ?? 1), seed: Number(o.seed),
    model: o.model ?? TRIGGER.model, concurrency: Number(o.concurrency ?? 2), source: path.resolve(o.source) });
  const holdBack = Number(o['hold-back-usd'] ?? 0);
  const planFile = path.join(base, `plan-d${p.drafts.join('-')}.json`);
  if (live) {
    if (fs.existsSync(planFile)) need(JSON.stringify(readJson(planFile)) === JSON.stringify(p), `${planFile} differs from this plan`);
    else writeJson(planFile, p);
  }
  const ledgerFile = path.join(base, 'ledger.jsonl');
  const entries = fs.existsSync(ledgerFile) ? fs.readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
  const ledger = live ? createLedger(Number(o['max-usd']), entries, e => { fs.mkdirSync(base, { recursive: true }); fs.appendFileSync(ledgerFile, JSON.stringify(e) + '\n'); }) : null;
  let skipRest = false;
  for (const u of p.units) {
    const dir = path.join(base, live ? 'units' : `dry-run-${Date.now()}`, u.unit.replaceAll(':', '-')), receiptFile = path.join(dir, 'receipt.json');
    if (live && fs.existsSync(receiptFile)) { console.log(`${u.unit}: already recorded`); continue; }
    need(!live || !ledger.open(u.unit), `${u.unit}: claimed earlier but never settled; review before re-running`);
    const requests = loadRequests(readJson(path.join(o.requests, `${u.task}.json`)), u.task);
    const fixture = fs.readFileSync(path.join(p.source, 'cases', u.task, 'fixture', 'input.json'));
    const sf = frozenDraft(p.source, u.task, u.skillforge), an = frozenDraft(p.source, u.task, u.anthropic);
    const suite = writeSuite(u.task, requests, fixture, path.join(dir, 'suite'));
    const paths = { skillforge: sf.dir, anthropic: an.dir, suite: suite.file, out: path.join(dir, 'runs'), sandbox: path.join(dir, 'sandbox') };
    const receipt = { unit: u.unit, task: u.task, draft: u.draft, model: p.model, seed: u.seed, sessions: u.sessions, suiteSha256: suite.sha256,
      fixtureSha256: sha(fixture), digests: { skillforge: sf.digest, anthropic: an.digest } };
    if (live && (skipRest || !ledger.fits(u.reserveUsd + holdBack))) {
      skipRest = true;
      writeJson(receiptFile, { ...receipt, status: 'skipped', reason: `spend: $${ledger.spent()} spent, batch reserve $${u.reserveUsd}, hold-back $${holdBack}` });
      console.log(`${u.unit}: skipped at the spend ceiling`); continue;
    }
    const args = triggerArgs(u, p, paths, !live);
    if (!live) {
      const r = launch(args, dir);
      let data = null; try { data = JSON.parse(r.stdout); } catch { /* shown below */ }
      const ok = data && data.model === p.model && data.sessions === u.sessions && data.triggerRule === TRIGGER.rule && data.cases?.length === requests.length;
      console.log(`${u.unit}: dry-run exit ${r.status}; ${data ? `model ${data.model}, ${data.sessions} sessions, rule ${data.triggerRule}, ${data.cases?.length} cases: ${ok ? 'ok' : 'MISMATCH'}` : (r.stderr ?? '').slice(-600)}`);
      if (!ok) process.exitCode = 1;
      continue;
    }
    need(ledger.reserve(u.unit, u.reserveUsd), `${u.unit}: reservation refused`);
    const started = Date.now(), r = launch(args, dir);
    let result;
    try { result = collectBatch(u, p, paths.out, receipt.digests, requests); }
    catch (e) { result = { problems: [e.message], trials: [], costUsd: u.reserveUsd, unreported: u.sessions }; }
    ledger.settle(u.unit, result.costUsd, result.unreported ? 'partly-reserved' : 'reported');
    writeJson(receiptFile, { ...receipt, status: result.problems.length ? 'problem' : 'done', reason: result.problems.join('; ') || null,
      exitCode: r.status, elapsedMs: Date.now() - started, ...result });
    console.log(`${u.unit}: exit ${r.status}, $${result.costUsd}, ${result.problems.length ? result.problems.join('; ') : 'ok'}; spent $${ledger.spent()}`);
  }
  if (live) console.log(JSON.stringify({ done: true, spentUsd: ledger.spent() }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
}
