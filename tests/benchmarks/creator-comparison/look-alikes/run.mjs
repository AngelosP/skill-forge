import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runDev } from './dev.mjs';
import { writeGate } from './gate.mjs';
import { json, need } from './run-config.mjs';
import { sealStudy } from './seal.mjs';

export const SEALED_INPUT_OPTIONS = Object.freeze(['--study', '--final-requests']);
const PATH_OPTIONS = new Set([...SEALED_INPUT_OPTIONS, '--run', '--worktrees']);
const COMMANDS = {
  seal: { flags: ['--revision'], values: ['--stage', ...SEALED_INPUT_OPTIONS, '--candidate', '--worktrees'], run: sealStudy },
  dev: { flags: ['--dry-run', '--authorize-ai-use', '--revision'], values: [...SEALED_INPUT_OPTIONS, '--run', '--max-usd'], run: runDev },
  gate: { flags: [], values: ['--run'], run: (o, deps) => writeGate(o.run, deps.io) },
};
// The final stage should use SEALED_INPUT_OPTIONS and the guard and request paths returned by openSealedStudy.
const names = { '--stage': 'stage', '--study': 'study', '--run': 'run', '--candidate': 'candidate', '--worktrees': 'worktrees',
  '--final-requests': 'finalRequests', '--max-usd': 'maxUsd', '--revision': 'revision', '--dry-run': 'dryRun', '--authorize-ai-use': 'authorizeAiUse' };

export function parseArgs(argv) {
  const [cmd, ...args] = argv, command = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : null;
  need(command, `usage: node run.mjs ${Object.keys(COMMANDS).join('|')} [options]`);
  const out = { cmd };
  for (let i = 0; i < args.length; i++) {
    const option = args[i], name = names[option];
    need(command.flags.includes(option) || command.values.includes(option), `unknown ${cmd} option: ${option}`);
    need(!Object.hasOwn(out, name), `duplicate option: ${option}`);
    if (command.flags.includes(option)) { out[name] = true; continue; }
    const value = args[++i];
    need(value && !value.startsWith('--'), `${option} needs a value`);
    out[name] = option === '--max-usd' ? Number(value) : PATH_OPTIONS.has(option) ? path.resolve(value) : value;
  }
  if (cmd !== 'gate') need(out.study, '--study DIR is required');
  if (cmd !== 'seal') need(out.run, '--run DIR is required');
  if (cmd === 'seal') {
    need(['holdout', 'dev'].includes(out.stage), '--stage holdout|dev is required');
    need(!out.revision || out.stage === 'dev', '--revision applies only to the dev seal');
  }
  return out;
}

export async function main(argv, deps = {}) {
  const options = parseArgs(argv), result = await COMMANDS[options.cmd].run(options, deps);
  (deps.out ?? (s => process.stdout.write(s)))(json(result));
  return result.stopped ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { process.stderr.write(`${e.message}\n`); process.exitCode = 2; });
}
