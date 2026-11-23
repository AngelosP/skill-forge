// Turns a task's request candidates and the judge's verdicts into the study's skill-choice requests (protocol.md, Requests).
// Files live in requests-study\: <id>.candidates.json (writer), <id>.judge.json (judge), <id>.json (this script's output).
//   node tests/benchmarks/creator-comparison/head-to-head/requests-select.mjs [task-id ...]
// With no ids, every task that has a candidates file is processed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MATCHING = { candidates: 10, keep: 8 };
export const LOOK_ALIKES = { candidates: 15, keep: 12 };
export const VERDICTS = { matching: ['in-scope', 'not-in-scope'], lookAlikes: ['different', 'same'] };
export const REQUESTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'requests-study');

function checkTexts(list, want, label) {
  if (!Array.isArray(list) || list.length !== want) throw new Error(`${label}: expected ${want} candidates, got ${Array.isArray(list) ? list.length : typeof list}`);
  const seen = new Set();
  for (const s of list) {
    if (typeof s !== 'string' || !s.trim()) throw new Error(`${label}: every candidate must be a non-empty string`);
    if (seen.has(s)) throw new Error(`${label}: duplicate candidate "${s}"`);
    seen.add(s);
  }
}

function checkVerdicts(texts, judged, allowed, label) {
  if (!Array.isArray(judged) || judged.length !== texts.length) throw new Error(`${label}: the judge must give one verdict per candidate, in order`);
  judged.forEach((j, i) => {
    if (j?.text !== texts[i]) throw new Error(`${label} ${i + 1}: judged text does not match the candidate`);
    if (!allowed.includes(j.verdict)) throw new Error(`${label} ${i + 1}: verdict must be one of ${allowed.join(', ')}`);
  });
}

/**
 * Validates the writer's candidates and the judge's verdicts, then keeps unflagged candidates in the writer's order.
 * Returns { filled, positives, nearMisses, dropped, reason }; throws when the files are malformed.
 */
export function selectRequests({ candidates, judge, outputNames = [] }) {
  checkTexts(candidates?.matching, MATCHING.candidates, 'matching');
  checkTexts(candidates?.lookAlikes, LOOK_ALIKES.candidates, 'look-alike');
  const lower = s => s.toLowerCase();
  for (const s of candidates.lookAlikes) {
    const named = outputNames.find(n => lower(s).includes(lower(n)));
    if (named) throw new Error(`look-alike names the output file ${named}: "${s}"`);
  }
  checkVerdicts(candidates.matching, judge?.matching, VERDICTS.matching, 'matching');
  checkVerdicts(candidates.lookAlikes, judge?.lookAlikes, VERDICTS.lookAlikes, 'look-alike');

  const inScope = judge.matching.filter(j => j.verdict === 'in-scope').map(j => j.text);
  const different = judge.lookAlikes.filter(j => j.verdict === 'different').map(j => j.text);
  const dropped = {
    matching: judge.matching.filter(j => j.verdict !== 'in-scope').map(j => j.text),
    lookAlikes: judge.lookAlikes.filter(j => j.verdict !== 'different').map(j => j.text),
  };
  const short = [];
  if (inScope.length < MATCHING.keep) short.push(`only ${inScope.length} matching in scope`);
  if (different.length < LOOK_ALIKES.keep) short.push(`only ${different.length} look-alikes clearly different`);
  return {
    filled: short.length === 0,
    positives: inScope.slice(0, MATCHING.keep),
    nearMisses: different.slice(0, LOOK_ALIKES.keep),
    dropped,
    reason: short.join('; ') || null,
  };
}

async function main(ids) {
  const { task } = await import('./tasks-study.mjs');
  const all = fs.readdirSync(REQUESTS_DIR).filter(f => f.endsWith('.candidates.json')).map(f => f.replace(/\.candidates\.json$/, ''));
  const read = f => JSON.parse(fs.readFileSync(path.join(REQUESTS_DIR, f), 'utf8'));
  let failed = 0;
  for (const id of ids.length ? ids : all) {
    const out = path.join(REQUESTS_DIR, `${id}.json`);
    try {
      const outputNames = task(id).outputs.map(o => o.name);
      const r = selectRequests({ candidates: read(`${id}.candidates.json`), judge: read(`${id}.judge.json`), outputNames });
      if (!r.filled) {
        fs.rmSync(out, { force: true });
        console.log(`${id}: NOT FILLED (${r.reason})`);
        continue;
      }
      fs.writeFileSync(out, JSON.stringify({ positives: r.positives, nearMisses: r.nearMisses }, null, 2) + '\n');
      console.log(`${id}: selected 8 + 12 (dropped ${r.dropped.matching.length} matching, ${r.dropped.lookAlikes.length} look-alikes)`);
    } catch (e) {
      failed++;
      console.error(`${id}: ERROR ${e.message}`);
    }
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
