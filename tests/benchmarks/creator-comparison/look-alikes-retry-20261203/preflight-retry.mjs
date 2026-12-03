import fs from 'node:fs';
import path from 'node:path';
import { need } from './run-config.mjs';

// The pinned tool's runtime check runs before any prompt, record or output folder (src/doctor/gate.ts:85-133 at both
// arm pins). It may open a probe Copilot session, which is sent no prompt (src/runtime/copilot/runner.ts:573-595), and
// raises a failed check with that probe's own failure.code (gate.ts:116). The classifier relies only on exit code 1 and
// the exact stderr: src/cli/main.ts:139 prints one "skillforge: <title>: <detail>\n<hint>\n" message, with nothing on
// stdout. A runtime it could not confirm stopped, or a workspace it could not remove, adds lines after the hint
// (gate.ts:120); a probe session it could not delete adds nothing (src/runtime/isolation/leftover.ts:43-53).
export const PREFLIGHT_EXIT_CODE = 1;
export const RETRY_WAITS_MS = Object.freeze([30_000, 120_000]);
export const MAX_LAUNCHES = RETRY_WAITS_MS.length + 1;
export const NOT_STARTED = 'not-started';
export const NOT_STARTED_REASON = `not started: pre-flight failed ${MAX_LAUNCHES} times`;
const TOKEN_ENV_VARS = ['SKILLFORGE_GITHUB_TOKEN', 'COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];
/** The only failures retried: src/doctor/checks.ts:135-145 and 168-182, the two network probes. */
export const PREFLIGHT_FAILURES = Object.freeze({
  Authentication: { detail: 'The authentication status could not be read: ', hint: `Run \`gh auth login\`, or set one of ${TOKEN_ENV_VARS.join(', ')} to a token with Copilot access. If \`gh\` is installed somewhere unusual, add its folder to SKILLFORGE_EXTRA_PATH.` },
  Model: { detail: 'The model list could not be read: ', hint: 'Check the network connection and your sign-in, then run the command again.' },
});

/** The failed check's title when stderr is exactly one pinned pre-flight failure and nothing else, otherwise null. */
export function preflightFailure(stderr) {
  if (typeof stderr !== 'string') return null;
  for (const [title, { detail, hint }] of Object.entries(PREFLIGHT_FAILURES)) {
    const head = `skillforge: ${title}: ${detail}`, tail = `\n${hint}\n`;
    if (stderr.length <= head.length + tail.length || !stderr.startsWith(head) || !stderr.endsWith(tail)) continue;
    if (!/[\r\n]/.test(stderr.slice(head.length, -tail.length))) return title;
  }
  return null;
}

function absent(file) {
  try { fs.lstatSync(file); return false; } catch (e) { if (e.code === 'ENOENT') return true; throw e; }
}
const emptyDir = dir => fs.lstatSync(dir).isDirectory() && fs.readdirSync(dir).length === 0;

/** A launch that provably stopped at the pre-flight check: no prompt was sent and the tool reported nothing left behind. */
export function notStarted(launch, { missing = [], emptyOrMissing = [] }) {
  const check = launch.code === PREFLIGHT_EXIT_CODE && launch.stdout === '' ? preflightFailure(launch.stderr) : null;
  return check && missing.every(absent) && emptyOrMissing.every(dir => absent(dir) || emptyDir(dir)) ? check : null;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The study guard failed inside a unit, after its reservation; the runner stops as it does when the guard before a unit fails. */
export class GuardFailure extends Error {
  constructor(cause) {
    super(cause?.message ?? String(cause), { cause });
    this.name = 'GuardFailure';
  }
}

/**
 * Runs `launch` until a launch gets past the pre-flight check, at most MAX_LAUNCHES times within one ledger unit,
 * waiting RETRY_WAITS_MS between launches and running the study guard before each. Before a retry the not-started
 * launch's stdout.txt and stderr.txt in `dir` become stdout.attempt-N.txt and stderr.attempt-N.txt, and the empty
 * folders it left are removed, so the next launch starts from the same state. Any other launch is returned as is.
 * A guard failure is thrown as GuardFailure.
 */
export async function launchUntilStarted(ctx, { dir, missing = [], emptyOrMissing = [] }, launch) {
  const attempts = [];
  for (let attempt = 1; ; attempt++) {
    if (attempt > 1) await (ctx.sleep ?? wait)(RETRY_WAITS_MS[attempt - 2]);
    try { await ctx.guard(); } catch (error) { throw new GuardFailure(error); }
    const result = await launch();
    const check = notStarted(result, { missing, emptyOrMissing });
    attempts.push({ attempt, notStarted: !!check, reason: check ? `pre-flight failed: ${check}` : null });
    if (!check || attempt === MAX_LAUNCHES) return { result, attempts, started: !check };
    for (const name of ['stdout', 'stderr']) {
      const kept = path.join(dir, `${name}.attempt-${attempt}.txt`);
      need(absent(kept), `custody: ${path.basename(kept)} already exists`);
      fs.renameSync(path.join(dir, `${name}.txt`), kept);
    }
    for (const folder of emptyOrMissing) if (!absent(folder)) fs.rmdirSync(folder);
  }
}

/** A draft whose every launch stopped at pre-flight: unscored, like an unscored trial, and never a custody breach. */
export const neverStartedDraft = (unit, receipt) => unit.startsWith('draft:') && receipt?.outcome === NOT_STARTED;
