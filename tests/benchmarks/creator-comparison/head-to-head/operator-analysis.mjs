// Head-to-head study analysis (protocol.md, "Measures and decision rule" and "Draft failures"): per-task rates pooled over
// each creator's drafts, paired differences over complete tasks, one-sided t bounds, the verdict, and the write-up tables.
// Pure functions over plain records; operator-study.mjs reads the study folder into these records.
import { STUDY } from './operator-config.mjs';

export const CREATORS = Object.freeze(['skillforge', 'anthropic']);
/** Draft outcomes that count against their creator (0 loads, 0 correct), and outcomes that leave the task incomplete. */
export const FAILED = Object.freeze(['lost', 'invalid', 'never-written']);
export const INCOMPLETE = Object.freeze(['skipped', 'interrupted', 'missing']);

// ------------------------------------------------------------------------------------ Student t quantile
function lnGamma(x) {
  const g = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  x -= 1;
  let a = 0.99999999999980993; const t = x + 7.5;
  for (let i = 0; i < 8; i++) a += g[i] / (x + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
function betaCf(a, b, x) {
  const tiny = 1e-300; let c = 1, d = 1 - (a + b) * x / (a + 1);
  d = 1 / (Math.abs(d) < tiny ? tiny : d); let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    for (const aa of [m * (b - m) * x / ((a + m2 - 1) * (a + m2)), -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1))]) {
      d = 1 + aa * d; d = 1 / (Math.abs(d) < tiny ? tiny : d);
      c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
      h *= d * c;
    }
    if (Math.abs(d * c - 1) < 1e-15) break;
  }
  return h;
}
/** Regularized incomplete beta I_x(a, b). */
export function incBeta(x, a, b) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? front * betaCf(a, b, x) / a : 1 - front * betaCf(b, a, 1 - x) / b;
}
export function tCdf(t, df) {
  const tail = 0.5 * incBeta(df / (df + t * t), df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}
/** The p-quantile of Student's t with df degrees of freedom (p in (0.5, 1)), by bisection. */
export function tQuantile(p, df) {
  if (!(p > 0.5 && p < 1 && df >= 1)) throw new Error('tQuantile: needs 0.5 < p < 1 and df >= 1');
  let lo = 0, hi = 1e3;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (tCdf(mid, df) < p) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

/** One-sided bounds: m -/+ t(conf, n-1) * s / sqrt(n). Undefined below 2 values; with s = 0 both bounds equal m. */
export function bounds(values, confidence = STUDY.decision.confidence) {
  const n = values.length;
  if (n === 0) return { n, mean: null, sd: null, t: null, lower: null, upper: null };
  const mean = values.reduce((s, v) => s + v, 0) / n;
  if (n < 2) return { n, mean, sd: null, t: null, lower: null, upper: null };
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
  if (sd === 0) return { n, mean, sd, t: null, lower: mean, upper: mean };
  const t = tQuantile(confidence, n - 1), half = t * sd / Math.sqrt(n);
  return { n, mean, sd, t, lower: mean - half, upper: mean + half };
}

// ------------------------------------------------------------------------------------------ per task
const rate = (k, n) => n > 0 ? k / n : null;
const pts = (a, b) => a == null || b == null ? null : 100 * (a - b);

/** Pools one creator's drafts for one task. Failed drafts count as every trial scored and nothing loaded or correct;
 *  leaveOutFailed drops them instead (the sensitivity figure). */
function pool(drafts, c, leaveOutFailed = false) {
  const s = { pos: 0, posLoaded: 0, posAny: 0, near: 0, nearLoaded: 0, cor: 0, correct: 0, strict: 0, failed: [] };
  for (const d of drafts) {
    if (FAILED.includes(d.outcome)) {
      s.failed.push(`${d.creator}-${d.draft} (${d.outcome}${d.reason ? `: ${d.reason}` : ''})`);
      if (leaveOutFailed) continue;
      s.pos += c.requests.positives; s.near += c.requests.nearMisses; s.cor += 1; continue;
    }
    if (d.outcome !== 'frozen') continue;
    const p = d.trigger?.positives, n = d.trigger?.nearMisses, k = d.correctness;
    if (p) { s.pos += p.scored; s.posLoaded += p.loaded; s.posAny += p.anyTime ?? 0; }
    if (n) { s.near += n.scored; s.nearLoaded += n.loaded; }
    if (k) { s.cor += k.scored; s.correct += k.correct; s.strict += k.strict ?? 0; }
  }
  return { ...s, FT: rate(s.nearLoaded, s.near), REC: rate(s.posLoaded, s.pos), COR: rate(s.correct, s.cor),
    STRICT: rate(s.strict, s.cor), ANY: rate(s.posAny, s.pos) };
}

/** Rates, completeness and paired differences (points) for one task. */
export function aggregateTask(task, c = STUDY) {
  const incomplete = [];
  for (const cr of CREATORS) {
    const ds = task.drafts.filter(d => d.creator === cr);
    if (ds.length !== c.drafts) incomplete.push(`${cr}: ${ds.length} of ${c.drafts} drafts recorded`);
  }
  for (const d of task.drafts) {
    const name = `${d.creator}-${d.draft}`;
    if (INCOMPLETE.includes(d.outcome) || !['frozen', ...FAILED].includes(d.outcome)) { incomplete.push(`${name} ${d.outcome}`); continue; }
    if (d.outcome !== 'frozen') continue;
    const p = d.trigger?.positives, n = d.trigger?.nearMisses;
    if (!p || p.scored < c.minScored.positives) incomplete.push(`${name}: ${p?.scored ?? 0} of ${c.requests.positives} matching trials scored`);
    if (!n || n.scored < c.minScored.nearMisses) incomplete.push(`${name}: ${n?.scored ?? 0} of ${c.requests.nearMisses} look-alike trials scored`);
    if (!(d.correctness?.scored >= 1)) incomplete.push(`${name}: correctness trial not scored`);
  }
  const by = Object.fromEntries(CREATORS.map(cr => [cr, pool(task.drafts.filter(d => d.creator === cr), c)]));
  const loose = Object.fromEntries(CREATORS.map(cr => [cr, pool(task.drafts.filter(d => d.creator === cr), c, true)]));
  const sf = by.skillforge, an = by.anthropic;
  return { task: task.task, complete: incomplete.length === 0, incomplete, creators: by,
    diff: { ft: pts(an.FT, sf.FT), rec: pts(sf.REC, an.REC), cor: pts(sf.COR, an.COR) },
    sensitivityFt: pts(loose.anthropic.FT, loose.skillforge.FT), ideal: task.ideal ?? null, control: task.control ?? null };
}

// ---------------------------------------------------------------------------------------------- verdict
/** protocol.md: the first matching verdict applies (WORSE, BETTER, NOT WORSE, INCONCLUSIVE); with fewer complete tasks
 *  than minCompleteTasks only WORSE or INCONCLUSIVE can be reported. */
export function verdict(b, n, c = STUDY) {
  const d = c.decision;
  const defined = [b.ft, b.rec, b.cor].every(x => x.lower != null && x.upper != null);
  const tests = defined ? {
    primary: b.ft.lower > d.primaryMarginPts,
    recall: b.rec.lower > d.recallMarginPts,
    correct: b.cor.lower > d.correctMarginPts,
    worse: b.rec.upper < d.recallMarginPts || b.cor.upper < d.correctMarginPts,
  } : null;
  let v = 'INCONCLUSIVE', why = defined ? null : 'fewer than 2 complete tasks: bounds undefined';
  if (tests) {
    if (tests.worse) v = 'WORSE';
    else if (tests.primary && tests.recall && tests.correct) v = 'BETTER';
    else if (tests.recall && tests.correct) v = 'NOT WORSE';
  }
  if (n < d.minCompleteTasks && (v === 'BETTER' || v === 'NOT WORSE')) { why = `${v} by the rule, but only ${n} complete task(s) (fewer than ${d.minCompleteTasks})`; v = 'INCONCLUSIVE'; }
  return { verdict: v, tests, why };
}

export function analyse(tasks, c = STUDY) {
  const rows = tasks.map(t => aggregateTask(t, c)), done = rows.filter(r => r.complete);
  const b = { ft: bounds(done.map(r => r.diff.ft), c.decision.confidence), rec: bounds(done.map(r => r.diff.rec), c.decision.confidence),
    cor: bounds(done.map(r => r.diff.cor), c.decision.confidence) };
  const sens = done.filter(r => r.sensitivityFt != null);
  const sensitivity = { ...bounds(sens.map(r => r.sensitivityFt), c.decision.confidence), tasksDropped: done.length - sens.length };
  return { complete: done.length, planned: tasks.length, rows, bounds: b, sensitivity, ...verdict(b, done.length, c) };
}

// ---------------------------------------------------------------------------------------------- tables
const f1 = x => x == null ? '-' : x.toFixed(1);
const pct = x => x == null ? '-' : `${(100 * x).toFixed(1)}%`;
const frac = (k, n) => `${k}/${n}`;

/** Markdown tables for the results write-up. extras: { authoring: {creator: {drafts, costUsd, meanMs}}, spend, stop, deviations }. */
export function formatAnalysis(a, extras = {}, c = STUDY) {
  const d = c.decision, L = [];
  L.push(`# Head-to-head study results`, '', `Complete tasks: ${a.complete} of ${a.planned}.${extras.stop ? ` Run stopped: ${extras.stop}.` : ''}`, '');
  L.push('## Verdict', '', `**${a.verdict}**${a.why ? ` (${a.why})` : ''}`, '');
  L.push('| Test | Mean (points) | Lower bound | Upper bound | Needed | Passes |', '|---|---|---|---|---|---|');
  const row = (name, b, need, pass) => L.push(`| ${name} | ${f1(b.mean)} | ${f1(b.lower)} | ${f1(b.upper)} | ${need} | ${pass == null ? '-' : pass ? 'yes' : 'no'} |`);
  row('Primary: FT(A) - FT(SF)', a.bounds.ft, `lower > ${d.primaryMarginPts}`, a.tests?.primary);
  row('Recall guard: REC(SF) - REC(A)', a.bounds.rec, `lower > ${d.recallMarginPts}`, a.tests?.recall);
  row('Correctness guard: COR(SF) - COR(A)', a.bounds.cor, `lower > ${d.correctMarginPts}`, a.tests?.correct);
  L.push('', `Sensitivity (failed drafts left out): primary mean ${f1(a.sensitivity.mean)}, lower ${f1(a.sensitivity.lower)}, upper ${f1(a.sensitivity.upper)} points over ${a.sensitivity.n} task(s); does not change the verdict.`, '');
  L.push('## Per task', '', '| Task | Complete | FT SF | FT A | REC SF | REC A | COR SF | COR A | Ideal | Control |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const r of a.rows) {
    const s = r.creators.skillforge, n = r.creators.anthropic;
    L.push(`| ${r.task} | ${r.complete ? 'yes' : 'no'} | ${frac(s.nearLoaded, s.near)} | ${frac(n.nearLoaded, n.near)} | ${frac(s.posLoaded, s.pos)} | ${frac(n.posLoaded, n.pos)} | ${frac(s.correct, s.cor)} | ${frac(n.correct, n.cor)} | ${r.ideal ? frac(r.ideal.correct, r.ideal.scored) : '-'} | ${r.control ? frac(r.control.correct, r.control.scored) : '-'} |`);
  }
  const tot = Object.fromEntries(CREATORS.map(cr => [cr, a.rows.filter(r => r.complete).reduce((t, r) => {
    const x = r.creators[cr]; for (const k of ['pos', 'posLoaded', 'posAny', 'near', 'nearLoaded', 'cor', 'correct', 'strict']) t[k] += x[k]; return t;
  }, { pos: 0, posLoaded: 0, posAny: 0, near: 0, nearLoaded: 0, cor: 0, correct: 0, strict: 0 })]));
  L.push('', '## Pooled over complete tasks (reported, not tested)', '', '| Creator | False triggers | Recall (first tool) | Recall (any time) | Correct | Strict |', '|---|---|---|---|---|---|');
  for (const cr of CREATORS) { const t = tot[cr]; L.push(`| ${cr} | ${frac(t.nearLoaded, t.near)} (${pct(rate(t.nearLoaded, t.near))}) | ${frac(t.posLoaded, t.pos)} (${pct(rate(t.posLoaded, t.pos))}) | ${frac(t.posAny, t.pos)} | ${frac(t.correct, t.cor)} | ${frac(t.strict, t.cor)} |`); }
  const ic = a.rows.filter(r => r.complete).reduce((t, r) => { for (const k of ['ideal', 'control']) if (r[k]) { t[k].c += r[k].correct; t[k].n += r[k].scored; t[k].s += r[k].strict ?? 0; } return t; },
    { ideal: { c: 0, n: 0, s: 0 }, control: { c: 0, n: 0, s: 0 } });
  L.push('', `Ideal skill correct ${frac(ic.ideal.c, ic.ideal.n)} (strict ${ic.ideal.s}); no-skill control correct ${frac(ic.control.c, ic.control.n)} (strict ${ic.control.s}).`);
  if (extras.authoring) {
    L.push('', '## Authoring', '', '| Creator | Drafts | Frozen | Failed | Mean cost | Mean duration |', '|---|---|---|---|---|---|');
    for (const [cr, x] of Object.entries(extras.authoring)) L.push(`| ${cr} | ${x.drafts} | ${x.frozen} | ${x.failed} | ${x.meanCostUsd == null ? '-' : `$${x.meanCostUsd.toFixed(4)}`} | ${x.meanMs == null ? '-' : `${(x.meanMs / 1000).toFixed(0)} s`} |`);
  }
  const failed = a.rows.flatMap(r => CREATORS.flatMap(cr => r.creators[cr].failed.map(f => `${r.task}: ${f}`)));
  L.push('', '## Draft failures', '', ...(failed.length ? failed.map(f => `- ${f}`) : ['None.']));
  const inc = a.rows.filter(r => !r.complete);
  L.push('', '## Incomplete tasks (not pooled)', '', ...(inc.length ? inc.map(r => `- ${r.task}: ${r.incomplete.join('; ')}`) : ['None.']));
  L.push('', '## Per draft', '', '| Task | Draft | Outcome | Matching loaded | Look-alike loaded | Any-time | Correct | Strict |', '|---|---|---|---|---|---|---|---|');
  for (const t of extras.tasks ?? []) for (const x of t.drafts) {
    const p = x.trigger?.positives, n = x.trigger?.nearMisses, k = x.correctness;
    L.push(`| ${t.task} | ${x.creator}-${x.draft} | ${x.outcome}${x.reason ? ` (${x.reason})` : ''} | ${p ? frac(p.loaded, p.scored) : '-'} | ${n ? frac(n.loaded, n.scored) : '-'} | ${p ? frac(p.anyTime, p.scored) : '-'} | ${k ? frac(k.correct, k.scored) : '-'} | ${k ? frac(k.strict, k.scored) : '-'} |`);
  }
  if (extras.spend) L.push('', '## Spend', '', `Charged $${extras.spend.chargedUsd.toFixed(4)} of the $${c.maxUsd} ceiling; reported cost $${extras.spend.reportedUsd.toFixed(4)}; ${extras.spend.unreportedUnits} unit(s) charged at their reservation.`);
  if (extras.deviations?.length) L.push('', '## Deviations', '', ...extras.deviations.map(x => `- ${x}`));
  return L.join('\n') + '\n';
}
