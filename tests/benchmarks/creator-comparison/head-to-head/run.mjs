// Head-to-head prototype CLI.
//   node run.mjs plan     --tasks a,b,c [--tasks-module f] [--ideal-skills DIR] [--drafts 2] [--repeats 2] --seed S [--concurrency 2]
//   node run.mjs dry-run  --base DIR --seed S --max-usd N [--tasks ...]            (starts no model session)
//   node run.mjs run      --base DIR --seed S --max-usd N --authorize-ai-use [--continue-after-pause] [--tasks ...]
//   node run.mjs summary  --base DIR [--json]
// Levers (any command but summary): --author-model sonnet|haiku, --executor-model <copilot id>, --reuse-drafts <earlier base>.
//
// Study (protocol.md; operator-study.mjs), all on one study folder with one ledger:
//   node run.mjs seal          --study DIR [--allow-shortfall] [--rehearsal --seed S --tasks-module f --ideal-skills DIR --requests DIR]
//   node run.mjs study-dry-run --study DIR                                      (starts no model session)
//   node run.mjs screen|draft|correct|trigger|run-all --study DIR --max-usd 30 --authorize-ai-use [--tasks a,b]
//   node run.mjs analyse|status --study DIR [--json]
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, loadTasks, planFor, formatPlan, dryRun, run } from './operator.mjs';
import { load, summarize, formatSummary } from './run-summary.mjs';
import { STUDY_COMMANDS, studyMain } from './operator-study.mjs';

export async function main(argv, deps = {}) {
  const out = deps.out ?? (s => process.stdout.write(s));
  if (STUDY_COMMANDS.includes(argv[0])) return studyMain(argv, deps);
  const o = parseArgs(argv);
  if (o.cmd === 'plan') {
    const { tasks } = await loadTasks(o.tasksModule, o.tasks);
    const { p } = planFor({ ...o, seed: o.seed ?? 'plan' }, tasks, await import('../execute-study.mjs'));
    out(o.json ? JSON.stringify(p, null, 2) + '\n' : formatPlan(p)); return 0;
  }
  if (o.cmd === 'dry-run') { const r = await dryRun(o, deps); out(JSON.stringify(r, null, 2) + '\n'); return r.ok ? 0 : 1; }
  if (o.cmd === 'run') { const r = await run(o, deps); out(JSON.stringify(r) + '\n'); return r.done ? 0 : r.paused ? 4 : 1; }
  if (o.cmd === 'summary') {
    if (!o.base) throw new Error('--base is required');
    const s = summarize(load(o.base)); out(o.json ? JSON.stringify(s, null, 2) + '\n' : formatSummary(s)); return 0;
  }
  throw new Error(`usage: node run.mjs plan|dry-run|run|summary|${STUDY_COMMANDS.join('|')} [options]`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { process.stderr.write(`${e.message}\n`); process.exitCode = 2; });
}
