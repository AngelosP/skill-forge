// Summary of a head-to-head prototype run: per task, every creator x draft x repeat (correct / strict pass), the
// no-skill control, authoring facts, the agreement between repeats of one draft vs between drafts of one creator, and
// costs. Reads only the run's own receipts and ledger. Usage: node run-summary.mjs --base <dir> [--json]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const mean = xs => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
const pairs = xs => { const out = []; for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) out.push([xs[i], xs[j]]); return out; };

/** Pairwise agreement on `correct` among graded trials of one creator and task: within one draft (repeat noise) and
 *  across different drafts (repeat noise plus draft-to-draft variation). trials: [{creator, task, draft, correct}]. */
export function agreement(trials, field = 'correct') {
  const groups = new Map();
  for (const t of trials) if (typeof t[field] === 'boolean' && t.creator !== 'control') {
    const k = `${t.creator}\0${t.task}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t);
  }
  const tally = () => ({ pairs: 0, agree: 0 });
  const out = { withinDraft: tally(), betweenDrafts: tally(), byCreator: {} };
  for (const list of groups.values()) {
    const creator = list[0].creator, c = out.byCreator[creator] ??= { withinDraft: tally(), betweenDrafts: tally() };
    for (const [a, b] of pairs(list)) {
      const kind = a.draft === b.draft ? 'withinDraft' : 'betweenDrafts', same = a[field] === b[field] ? 1 : 0;
      out[kind].pairs++; out[kind].agree += same; c[kind].pairs++; c[kind].agree += same;
    }
  }
  const rate = x => ({ ...x, rate: x.pairs ? x.agree / x.pairs : null });
  return { withinDraft: rate(out.withinDraft), betweenDrafts: rate(out.betweenDrafts),
    byCreator: Object.fromEntries(Object.entries(out.byCreator).map(([k, v]) => [k, { withinDraft: rate(v.withinDraft), betweenDrafts: rate(v.betweenDrafts) }])) };
}

export function spentFromLedger(entries) {
  const reserved = new Map(), settled = new Map();
  for (const e of entries) (e.type === 'settle' ? settled : reserved).set(e.unit, e.usd);
  let s = 0; for (const [u, usd] of reserved) s += settled.has(u) ? settled.get(u) : usd;
  return Math.round(s * 1e6) / 1e6;
}

/** Pure: plan + receipts -> summary object. drafts/execs: receipts keyed by unit. */
export function summarize({ plan, drafts, execs, ledger = [] }) {
  const trials = [], tasks = [];
  for (const task of plan.tasks) {
    const rows = [];
    for (const u of plan.authoring.filter(x => x.task === task)) {
      const r0 = drafts[u.unit] ?? { outcome: 'not-run' }, d = r0.original ? { ...r0, ...r0.original, reused: true } : r0, e = execs[`exec:${task}:${u.creator}-${u.draft}`];
      const reps = (e?.rows ?? []).filter(r => r.arm === 'with_skill').sort((a, b) => a.repeat - b.repeat);
      for (const r of reps) if (r.status === 'graded') trials.push({ creator: u.creator, task, draft: u.draft, repeat: r.repeat, correct: r.correct, strictPass: r.strictPass });
      rows.push({ creator: u.creator, draft: u.draft, outcome: d.outcome, reason: d.reason ?? null, authorCostUsd: d.costUsd ?? null,
        observedModel: d.observedModel ?? null, activation: d.creator === 'anthropic' ? (d.activationAttested ? d.activation?.via : d.outcome === 'not-run' ? null : 'not attested') : 'n/a',
        scripts: d.contents?.scripts?.length ?? null, extraFrontmatter: d.contents?.extraFrontmatter ?? null, folders: d.contents?.folders ?? null,
        name: d.contents?.name ?? null, copilotValidate: d.copilotValidate ? (d.copilotValidate.exitCode === 0 ? 'ok' : `exit ${d.copilotValidate.exitCode}`) : null,
        executed: e?.ran ?? false, notRun: e?.notRun ?? null,
        repeats: reps.map(r => ({ repeat: r.repeat, status: r.status, correct: r.correct ?? null, strictPass: r.strictPass ?? null, loaded: r.skillLoaded ?? null, costUsd: r.costUsd ?? null, reason: r.reason ?? null })) });
    }
    const control = Object.values(execs).filter(e => e.task === task).flatMap(e => e.rows ?? []).filter(r => r.arm === 'without_skill').sort((a, b) => a.repeat - b.repeat)
      .map(r => ({ repeat: r.repeat, status: r.status, correct: r.correct ?? null, strictPass: r.strictPass ?? null, costUsd: r.costUsd ?? null }));
    tasks.push({ task, rows, control });
  }
  const allDrafts = Object.values(drafts).map(d => d.original ? { ...d, ...d.original } : d), allRows = Object.values(execs).flatMap(e => e.rows ?? []);
  const byCreator = c => {
    const ds = allDrafts.filter(d => d.creator === c), graded = trials.filter(t => t.creator === c);
    return { drafts: ds.length, frozen: ds.filter(d => d.outcome === 'frozen').length,
      skipped: ds.filter(d => d.outcome === 'skipped').length,
      failures: ds.filter(d => d.outcome !== 'frozen' && d.outcome !== 'skipped').map(d => `${d.unit}: ${d.outcome}${d.reason ? ` (${d.reason})` : ''}`),
      activationAttested: c === 'anthropic' ? ds.filter(d => d.activationAttested).length : null,
      copilotAccepted: ds.filter(d => d.copilotValidate?.exitCode === 0).length,
      withScripts: ds.filter(d => d.contents?.hasScripts).length,
      extraFrontmatter: [...new Set(ds.flatMap(d => d.contents?.extraFrontmatter ?? []))],
      extraFolders: [...new Set(ds.flatMap(d => (d.contents?.folders ?? []).filter(f => f !== 'scripts')))],
      meanAuthorCostUsd: mean(ds.map(d => d.costUsd).filter(x => x != null)),
      graded: graded.length, correct: graded.filter(t => t.correct).length, strictPass: graded.filter(t => t.strictPass).length,
      skillLoaded: allRows.filter(r => r.arm === 'with_skill' && r.skillLoaded && r.unit.includes(`:${c}-`)).length };
  };
  const ctl = allRows.filter(r => r.arm === 'without_skill' && r.status === 'graded');
  const execCosts = allRows.map(r => r.costUsd).filter(x => x != null);
  return { models: plan.models ?? null, reusedFrom: plan.reuse ?? null, tasks, creators: { ...(plan.ideal ? { ideal: byCreator('ideal') } : {}), skillforge: byCreator('skillforge'), anthropic: byCreator('anthropic') },
    control: { graded: ctl.length, correct: ctl.filter(r => r.correct).length, strictPass: ctl.filter(r => r.strictPass).length },
    agreement: agreement(trials), agreementStrict: agreement(trials, 'strictPass'),
    costs: { meanExecutionUsd: mean(execCosts), executionsWithCost: execCosts.length, executions: allRows.filter(r => r.status === 'graded' || r.status === 'unknown').length,
      spentUsd: spentFromLedger(ledger) } };
}

const mark = v => v === true ? 'Y' : v === false ? 'n' : '?';
const usd = v => v == null ? '-' : `$${v.toFixed(4)}`;
const pct = r => r.rate == null ? '-' : `${r.agree}/${r.pairs} (${Math.round(r.rate * 100)}%)`;
export function formatSummary(s) {
  const out = [];
  if (s.models) out.push(`Executor ${s.models.executor}; ` + (s.reusedFrom ? `skills re-used from ${s.reusedFrom} (authoring cost and activation as originally recorded)`
    : `authors ${s.models.skillforge} / ${s.models.anthropic}`));
  for (const t of s.tasks) {
    out.push(`\n## ${t.task}`, 'creator     draft  authoring             cost      activation  validate  scripts  repeats (correct/strict, L=skill loaded)');
    for (const r of t.rows) {
      const reps = r.repeats.length ? r.repeats.map(x => x.status === 'graded' ? `${mark(x.correct)}/${mark(x.strictPass)}${x.loaded ? 'L' : ''}` : x.status).join('  ') : (r.notRun ?? '-');
      out.push(`${r.creator.padEnd(11)} ${String(r.draft).padEnd(6)} ${(r.outcome + (r.reason ? ` (${r.reason})` : '')).slice(0, 21).padEnd(21)} ${usd(r.authorCostUsd).padEnd(9)} ${String(r.activation ?? '-').padEnd(11)} ${String(r.copilotValidate ?? '-').padEnd(9)} ${String(r.scripts ?? '-').padEnd(8)} ${reps}`);
    }
    out.push(`${'control'.padEnd(11)} ${'-'.padEnd(6)} ${''.padEnd(21)} ${''.padEnd(9)} ${''.padEnd(11)} ${''.padEnd(9)} ${''.padEnd(8)} ${t.control.length ? t.control.map(x => x.status === 'graded' ? `${mark(x.correct)}/${mark(x.strictPass)}` : x.status).join('  ') : 'not run'}`);
  }
  out.push('\n## Totals');
  for (const [c, v] of Object.entries(s.creators)) {
    out.push(`${c}: ${v.frozen}/${v.drafts} drafts frozen${v.skipped ? ` (${v.skipped} skipped at the spend ceiling, not losses)` : ''}; correct ${v.correct}/${v.graded} graded, strict ${v.strictPass}/${v.graded}; skill loaded in ${v.skillLoaded}; ` +
      `${v.activationAttested != null ? `activation attested ${v.activationAttested}/${v.drafts}; ` : ''}validate ok ${v.copilotAccepted}; with scripts ${v.withScripts}; ` +
      `mean draft ${usd(v.meanAuthorCostUsd)}${v.extraFrontmatter.length ? `; extra frontmatter: ${v.extraFrontmatter.join(', ')}` : ''}${v.extraFolders.length ? `; extra folders: ${v.extraFolders.join(', ')}` : ''}`);
    for (const f of v.failures) out.push(`  - ${f}`);
  }
  out.push(`control: correct ${s.control.correct}/${s.control.graded}, strict ${s.control.strictPass}/${s.control.graded}`);
  out.push('\n## Agreement on correct (pairs of graded trials, same creator and task)');
  out.push(`between repeats of one draft: ${pct(s.agreement.withinDraft)}; between different drafts: ${pct(s.agreement.betweenDrafts)}`);
  for (const [c, v] of Object.entries(s.agreement.byCreator)) out.push(`  ${c}: within ${pct(v.withinDraft)}, between ${pct(v.betweenDrafts)}`);
  out.push(`\n## Cost\nmean execution ${usd(s.costs.meanExecutionUsd)} (${s.costs.executionsWithCost}/${s.costs.executions} with a reported cost); total charged ${usd(s.costs.spentUsd)}`);
  return out.join('\n') + '\n';
}

/** Reads a run's base folder. */
export function load(base) {
  const plan = readJson(path.join(base, 'plan.json')), drafts = {}, execs = {};
  for (const u of plan.authoring) { const f = path.join(base, 'drafts', u.task, `${u.creator}-${u.draft}`, 'receipt.json'); if (fs.existsSync(f)) drafts[u.unit] = readJson(f); }
  for (const u of plan.execution) { const f = path.join(base, 'exec', u.task, `${u.creator}-${u.draft}`, 'receipt.json'); if (fs.existsSync(f)) execs[u.unit] = readJson(f); }
  const lf = path.join(base, 'ledger.jsonl');
  const ledger = fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
  return { plan, drafts, execs, ledger };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const argv = process.argv.slice(2), i = argv.indexOf('--base');
  if (i < 0 || !argv[i + 1]) { process.stderr.write('usage: node run-summary.mjs --base <dir> [--json]\n'); process.exit(2); }
  const s = summarize(load(argv[i + 1]));
  process.stdout.write(argv.includes('--json') ? JSON.stringify(s, null, 2) + '\n' : formatSummary(s));
}
