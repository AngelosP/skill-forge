#!/usr/bin/env node
// Description-rule trigger study. See protocol.md. Every command except those given
// --authorize-ai-use is offline: it starts no model session and spends nothing.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planReport, formatPlan, materializeArms, copilotPlan, runClaudeStudy, authorDrafts, decideRun, createLedger, DEFAULT_SEED } from './study.mjs';
import { buildShadowRoot, verifyVariant } from './candidate-prompt.mjs';

const USAGE = `Usage: node run.mjs <command> [options]

  plan [--prototype] [--skill <name>] [--seed <n>] [--json]
      Print the schedule, session counts and cost estimates. Offline.
  shadow <dir>
      Build the Skillforge shadow root that carries the candidate rule. Offline.
  author <draftsDir> --shadow <dir> --authorize-ai-use --max-usd <n> [--prototype] [--skill <name>]
      Write the first drafts: Skillforge current and candidate on Copilot, Anthropic on Claude Code.
  arms <draftsDir> <armsDir>
      Put the three descriptions on the current draft's body. Offline.
  copilot-plan <armsDir> <copilotDir> [--prototype] [--skill <name>] [--seed <n>] [--execute-dry-run]
      Write the Copilot suites and print (or dry-run) the trigger tests. Offline.
  copilot <armsDir> <copilotDir> --authorize-ai-use --max-usd <n> [--prototype] [--skill <name>] --seed <n>
      Run the Copilot regression check live.
  run <armsDir> <newRunDir> --seed <n> --authorize-ai-use --max-usd <n> [--prototype] [--skill <name>]
      Run the Claude Code trigger trials live.
  decide <runDir> --copilot <copilotDir>
      Apply the pre-registered decision rule to a finished full run, with the Copilot rates read
      from the trigger-test benchmarks. Anything else is INCONCLUSIVE. Offline.`;

export function parse(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { opts._.push(a); continue; }
    const key = a.slice(2);
    if (['prototype', 'json', 'authorize-ai-use', 'execute-dry-run', 'help'].includes(key)) opts[key] = true;
    else if (i + 1 < argv.length) opts[key] = argv[++i];
    else throw Error(`${a} needs a value.`);
  }
  for (const k of ['seed', 'max-usd']) {
    if (opts[k] !== undefined) {
      const n = Number(opts[k]);
      if (!Number.isFinite(n)) throw Error(`--${k} must be a number.`);
      opts[k] = n;
    }
  }
  return opts;
}

const abs = p => { if (!p) throw Error(USAGE); return path.resolve(p); };

export async function main(argv, out = s => console.log(s)) {
  const o = parse(argv), [cmd, a, b] = o._, size = o.prototype ? 'prototype' : 'full', skill = o.skill ?? null;
  if (!cmd || o.help) { out(USAGE); return 0; }
  if (cmd === 'plan') {
    const p = planReport({ size, seed: o.seed ?? DEFAULT_SEED, skill });
    out(o.json ? JSON.stringify(p, null, 2) : `${formatPlan(p)}\nCandidate rule (author.md line ${verifyVariant().line}): ${verifyVariant().candidate}`);
    return 0;
  }
  if (cmd === 'shadow') { out(`Shadow root: ${buildShadowRoot(abs(a))}`); return 0; }
  if (cmd === 'arms') { out(JSON.stringify(materializeArms(abs(a), abs(b)), null, 2)); return 0; }
  if (cmd === 'copilot-plan' || cmd === 'copilot') {
    const live = cmd === 'copilot';
    if (live && (!o['authorize-ai-use'] || !(o['max-usd'] > 0) || o.seed === undefined)) throw Error('copilot needs --authorize-ai-use, --max-usd and --seed.');
    const rows = copilotPlan({ armsDir: abs(a), copilotDir: abs(b), size, seed: o.seed ?? DEFAULT_SEED, skill,
      execute: live || !!o['execute-dry-run'], live, ledger: live ? createLedger(o['max-usd']) : null });
    out(JSON.stringify(rows, null, 2));
    return rows.every(r => !r.halted && (r.exitCode === undefined || r.exitCode === 0)) ? 0 : 1;
  }
  if (cmd === 'author') {
    const { runAnthropicDraft } = await import('./claude-trigger.mjs');
    const r = await authorDrafts({ draftsDir: abs(a), shadowRoot: o.shadow ? path.resolve(o.shadow) : null, size, skill,
      maxUsd: o['max-usd'], authorize: o['authorize-ai-use'] === true, createAnthropic: runAnthropicDraft });
    out(JSON.stringify(r, null, 2));
    return r.halted ? 1 : 0;
  }
  if (cmd === 'run') {
    if (o.seed === undefined) throw Error('Live trigger runs need an explicit --seed.');
    const { runTriggerTrial } = await import('./claude-trigger.mjs');
    const r = await runClaudeStudy({ armsDir: abs(a), runDir: abs(b), size, seed: o.seed, skill, maxUsd: o['max-usd'],
      authorize: o['authorize-ai-use'] === true, runTrial: runTriggerTrial });
    out(JSON.stringify(r, null, 2));
    return r.halted ? 1 : 0;
  }
  if (cmd === 'decide') {
    const d = decideRun(abs(a), o.copilot ? path.resolve(o.copilot) : null);
    out(JSON.stringify(d, null, 2));
    return 0;
  }
  throw Error(`Unknown command ${cmd}.\n${USAGE}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(e.message); process.exitCode = 2; });
}
