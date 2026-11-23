// Freshness of the head-to-head tasks against every earlier study's tasks, offline.
// 1. The creator-validation duplicate check (assertFresh: normalized prompt, input and expected answer) on
//    one case per task plus every brief, request and near-miss prompt, against all prior prompts and cases.
// 2. Exact input/answer fingerprints for many seeds against the same prior cases.
// 3. Wording overlap: the highest share of 4-word phrases any new text has in common with any prior text.
// 4. Topic words of excluded topics must not appear in the new briefs, requests or near misses.
import { assertFresh, fingerprintCase, generateCases, normalizePrompt } from '../../creator-validation/cases.mjs';
import { TASKS as DELIVERY, makeCase as deliveryCase } from '../delivery/tasks.mjs';
import { SKILLS, requestsFor } from '../trigger/skills.mjs';
import { TASKS, makeCase } from './tasks.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const readBriefs = rel => JSON.parse(fs.readFileSync(path.join(here, rel), 'utf8'));
const expectedOf = c => Object.fromEntries(c.outputs.map(o => [o.name, o.text]));
const textRow = (source, prompt) => ({ source, kind: 'negative', prompt, input: { text: prompt }, expected: null });

export const EXCLUDED_TOPIC_WORDS = ['payroll', 'shift', 'loan', 'amortiz', 'grade', 'trip', 'expense', 'settle', 'subtitle', 'split', 'seat',
  'debounce', 'folder rollup', 'rollup', 'reorder', 'league', 'drift', 'visit', 'session', 'pantry', 'recipe', 'calendar', 'bibliograph',
  'timesheet', 'overtime', 'contact', 'build order', 'action item', 'lamp'];
/** Topics of the first three (rules) tasks: the later tasks must not reuse them. */
export const RULE_TASK_TOPIC_WORDS = ['throttl', 'rate limit', 'rate-limit', 'gateway', 'bake', 'judge', 'podium', 'tile', 'flooring'];
/** Topics of all seven main tasks: the pilot tasks must not reuse them either. */
export const MAIN_TASK_TOPIC_WORDS = [...RULE_TASK_TOPIC_WORDS, 'warrant', 'refurb', 'deductible', 'parcel', 'locker', 'courier', 'org chart',
  'org outline', 'reports to', 'bird', 'species', 'tally'];
/** Topics of the six pilot tasks: the study batches must not reuse them. */
export const PILOT_TASK_TOPIC_WORDS = ['ballot', 'naming poll', 'car park', 'parking', 'watering', 'house plant', 'hashtag', 'meeting room',
  'room booking', 'weather', 'thermometer'];

/** Every prior task text and case we can rebuild offline. */
export function priorCorpus() {
  const rows = [];
  for (const t of DELIVERY) {
    rows.push(textRow(`delivery:${t.id}:brief`, t.description));
    for (const seed of ['alpha', 'beta', 'gamma', 'delta']) {
      const c = deliveryCase(t, seed);
      rows.push({ source: `delivery:${t.id}:${seed}`, kind: 'positive', prompt: c.prompt, input: JSON.parse(c.fixture), expected: expectedOf(c) });
    }
  }
  for (const [file, label] of [['../briefs.json', 'creator-comparison'], ['../followup/briefs.json', 'followup']])
    for (const b of readBriefs(file)) rows.push(textRow(`${label}:${b.id}:brief`, b.description));
  for (const s of SKILLS) {
    rows.push(textRow(`trigger:${s.name}:brief`, s.brief));
    for (const q of requestsFor(s)) rows.push(textRow(`trigger:${s.name}:${q.id}`, q.prompt));
  }
  for (const c of generateCases('head-to-head-freshness', [])) rows.push({ ...c, source: `creator-validation:${c.id}` });
  return rows;
}

/** New texts: brief, request and near misses for every task, plus one case per task. */
export function newRows(seed = 'freshness', tasks = TASKS, caseOf = makeCase) {
  return tasks.flatMap(t => {
    const c = caseOf(t, seed);
    return [
      { source: `${t.id}:case`, kind: 'positive', prompt: c.prompt, input: JSON.parse(c.fixture), expected: expectedOf(c) },
      textRow(`${t.id}:brief`, t.description),
      ...t.nearMisses.map(n => textRow(`${t.id}:near-miss:${n.kind}`, n.prompt)),
    ];
  });
}

// The shared request template sentence and the example-driven briefs' closing sentence are boilerplate, not task wording.
const TEMPLATE = /Read input\.json in your current working folder and write .* beside input\.json\.|The worked examples below show exactly what [^.;]* must contain; produce the same for any [^.]* of this shape\.|Read input\.json in the working folder\.|Example \d+/gs;
const shingles = text => {
  const w = normalizePrompt(text.replace(TEMPLATE, '')).split(' ');
  return new Set(w.length < 4 ? [w.join(' ')] : w.slice(0, -3).map((_, i) => w.slice(i, i + 4).join(' ')));
};
/** Share of the new text's 4-word phrases that also occur in the prior text. */
const overlap = (a, b) => { let n = 0; for (const s of a) if (b.has(s)) n++; return n / a.size; };

const labelled = (rows, label) => rows.map(r => ({ ...r, source: `${label}:${r.source}` }));

/** Pilot tasks (tasks-pilot.mjs) pass { tasks, caseOf, pilot: true }: they are also checked against the seven main
 *  tasks, and must avoid the main tasks' topics. studyFreshnessReport passes extraPrior and bannedWords instead. */
export function freshnessReport({ seeds = 50, tasks = TASKS, caseOf = makeCase, pilot = false, extraPrior = [], bannedWords = null } = {}) {
  const prior = [...priorCorpus(), ...(pilot ? labelled(newRows('freshness'), 'main') : []), ...extraPrior];
  const fresh = newRows('freshness', tasks, caseOf);
  let duplicateCheck = 'passed';
  try { assertFresh(fresh, prior); } catch (e) { duplicateCheck = e.message; }
  const priorKeys = { input: new Set(), expected: new Set() };
  for (const row of prior) { const k = fingerprintCase(row); priorKeys.input.add(k.input); if (k.expected) priorKeys.expected.add(k.expected); }
  let fingerprintClashes = 0;
  for (const t of tasks) for (let s = 0; s < seeds; s++) {
    const c = caseOf(t, `fresh-${s}`), k = fingerprintCase({ kind: 'positive', prompt: c.prompt, input: JSON.parse(c.fixture), expected: expectedOf(c) });
    if (priorKeys.input.has(k.input) || priorKeys.expected.has(k.expected)) fingerprintClashes++;
  }
  const priorShingles = prior.map(r => ({ source: r.source, set: shingles(r.prompt) }));
  const wording = fresh.map(r => {
    const mine = shingles(r.prompt);
    const best = priorShingles.map(p => ({ source: p.source, share: overlap(mine, p.set) })).sort((a, b) => b.share - a.share)[0];
    return { source: r.source, closest: best.source, sharedPhrases: Math.round(best.share * 1000) / 1000 };
  });
  const banned = t => bannedWords ?? (pilot ? MAIN_TASK_TOPIC_WORDS : t.style === 'rules' ? [] : RULE_TASK_TOPIC_WORDS);
  const topicHits = fresh.filter(r => !r.source.endsWith(':case')).flatMap(r => EXCLUDED_TOPIC_WORDS
    .concat(banned(tasks.find(t => r.source.startsWith(`${t.id}:`))))
    .filter(w => new RegExp(`\\b${w}`, 'i').test(r.prompt)).map(w => ({ source: r.source, word: w })));
  return { priorRows: prior.length, newRows: fresh.length, duplicateCheck, casesChecked: tasks.length * seeds, fingerprintClashes, wording, topicHits };
}

/** Freshness of one study batch (tasks-study-b<N>.mjs) against every earlier study, the seven main tasks, the six pilot
 *  tasks and every other study batch that exists now. Its texts must avoid the topic words of all of those, and the
 *  topic words it claims must not appear in any of their briefs, requests or near misses (ownTopicElsewhere). */
export async function studyFreshnessReport({ batch, seeds = 50 } = {}) {
  const { BATCHES } = await import('./tasks-study.mjs');
  const pilot = await import('./tasks-pilot.mjs');
  const mine = BATCHES.find(b => b.batch === batch);
  if (!mine) throw new Error(`no tasks-study-b${batch}.mjs`);
  const others = BATCHES.filter(b => b !== mine);
  const siblings = [...labelled(newRows('freshness'), 'main'), ...labelled(newRows('freshness', pilot.TASKS, pilot.makeCase), 'pilot'),
    ...others.flatMap(b => labelled(newRows('freshness', b.tasks, b.makeCase), `b${b.batch}`))];
  const bannedWords = [...MAIN_TASK_TOPIC_WORDS, ...PILOT_TASK_TOPIC_WORDS, ...others.flatMap(b => b.topicWords)];
  const report = freshnessReport({ seeds, tasks: mine.tasks, caseOf: mine.makeCase, extraPrior: siblings, bannedWords });
  const ownTopicElsewhere = siblings.filter(r => !r.source.endsWith(':case')).flatMap(r => mine.topicWords
    .filter(w => new RegExp(`\\b${w}`, 'i').test(r.prompt)).map(w => ({ source: r.source, word: w })));
  return { batch, ...report, ownTopicElsewhere };
}

const cli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const batchArg = process.argv.indexOf('--batch');
if (cli && batchArg > 0) process.stdout.write(JSON.stringify(await studyFreshnessReport({ batch: Number(process.argv[batchArg + 1]) }), null, 2) + '\n');
else if (cli) process.stdout.write(JSON.stringify(freshnessReport(), null, 2) + '\n');
