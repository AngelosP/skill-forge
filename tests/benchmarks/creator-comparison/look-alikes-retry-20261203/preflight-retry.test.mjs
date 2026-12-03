import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PREFLIGHT_EXIT_CODE, PREFLIGHT_FAILURES, notStarted, preflightFailure } from './preflight-retry.mjs';
import { CANDIDATE_COMMIT, OLD_COMMIT, REPO } from './run-config.mjs';

// The stderr.txt of trigger:handbell-bench-order:old:1:positive-p04, the unit that stopped look-alikes-restart-20261203.
const OBSERVED_STDERR = 'skillforge: Model: The model list could not be read: Request models.list failed with message: GenericFailure, ' +
  '{"kind":"network","message":"Model catalog request timed out after 30000ms"}\n' +
  'Check the network connection and your sign-in, then run the command again.\n';
const SRC = 'tools/copilot-skill-creator/src';

const PINNED_SOURCES = ['doctor/checks.ts', 'doctor/gate.ts', 'cli/main.ts', 'utils/errors.ts', 'runtime/isolation/env.ts',
  'runtime/isolation/leftover.ts'];
const git = args => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

for (const [arm, commit] of [['old', OLD_COMMIT], ['candidate', CANDIDATE_COMMIT]]) {
  test(`the not-started signature is the pinned ${arm} tool's own pre-flight failure message and exit code`, t => {
    try { git(['cat-file', '-e', `${commit}^{commit}`]); } catch {
      t.skip(`git cannot find the pinned ${arm} commit ${commit}`);
      return;
    }
    const source = Object.fromEntries(PINNED_SOURCES.map(file => [file, git(['show', `${commit}:${SRC}/${file}`])]));
    const tokens = [...source['runtime/isolation/env.ts'].match(/export const TOKEN_ENV_VARS[^=]*= \[([^\]]*)\]/)[1].matchAll(/"([A-Z_]+)"/g)]
      .map(match => match[1]);
    const signIn = source['doctor/checks.ts'].match(/^const SIGN_IN_HINT = `(.*)`;$/m)[1]
      .replace('${TOKEN_ENV_VARS.join(", ")}', tokens.join(', ')).replaceAll('\\`', '`');
    const failures = Object.fromEntries([...source['doctor/checks.ts'].matchAll(
      /makeCheck\(\s*"\w+",\s*"(\w+)",\s*"fail",\s*`([^`$]*)\$\{probe\.failure\.message\}`,\s*(SIGN_IN_HINT|"[^"]*"),\s*\)/g)]
      .filter(([, title]) => title in PREFLIGHT_FAILURES)
      .map(([, title, detail, hint]) => [title, { detail, hint: hint === 'SIGN_IN_HINT' ? signIn : JSON.parse(hint) }]));
    assert.deepEqual(failures, { ...PREFLIGHT_FAILURES }, arm);
    assert.ok(source['doctor/gate.ts'].includes('const hint = step.check.hint ? `\\n${step.check.hint}` : "";'), arm);
    assert.ok(source['doctor/gate.ts'].includes('`${step.check.title}: ${step.check.detail}${hint}${leftoverLines(leftovers)}`'), arm);
    assert.ok(source['runtime/isolation/leftover.ts'].includes('leftovers.map((leftover) => `\\n${describeLeftover(leftover)}`).join("")'), arm);
    assert.ok(source['cli/main.ts'].includes('ctx.io.stderr(`skillforge: ${redactText(errorMessage(error))}\\n`);'), arm);
    assert.equal(Number(source['utils/errors.ts'].match(/^\s*Failure: (\d+),$/m)[1]), PREFLIGHT_EXIT_CODE, arm);
    assert.match(source['utils/errors.ts'], /^\s*SDK_ERROR: ExitCode\.Failure,$/m, arm);
    for (const [title, { detail, hint }] of Object.entries(failures)) {
      const printed = `skillforge: ${title}: ${detail}Request failed\n${hint}`;
      assert.equal(preflightFailure(`${printed}\n`), title, arm);
      assert.equal(preflightFailure(`${printed}\nLeftover from the ${title} check: its runtime could not be stopped.\n`), null, arm);
    }
  });
}

test('the stderr of the unit that stopped look-alikes-restart-20261203 is the model pre-flight failure', () => {
  assert.equal(Buffer.byteLength(OBSERVED_STDERR), 262);
  assert.equal(preflightFailure(OBSERVED_STDERR), 'Model');
});

test('only that message, on an empty stdout with nothing left behind, counts as not started', t => {
  const root = path.join(os.tmpdir(), `.look-alikes-preflight-${randomUUID()}`), out = path.join(root, 'runs'), sandbox = path.join(root, 'sandbox');
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const paths = { missing: [out], emptyOrMissing: [sandbox] }, stopped = { code: 1, stdout: '', stderr: OBSERVED_STDERR };
  assert.equal(notStarted(stopped, paths), 'Model');
  fs.mkdirSync(sandbox, { recursive: true });
  assert.equal(notStarted(stopped, paths), 'Model');
  for (const [what, launch] of [
    ['another exit code', { ...stopped, code: 5 }],
    ['JSON on stdout', { ...stopped, stdout: '{"leftovers":[]}' }],
    ['a blank line on stdout', { ...stopped, stdout: '\n' }],
    ['a leftover line after the hint', { ...stopped, stderr: `${OBSERVED_STDERR}Leftover from the model check: a runtime could not be stopped.\n` }],
    ['another check', { ...stopped, stderr: 'skillforge: Runtime: The runtime did not start: spawn failed\nInstall the Copilot CLI.\n' }],
    ['CRLF line ends', { ...stopped, stderr: OBSERVED_STDERR.replaceAll('\n', '\r\n') }],
    ['a two-line detail', { ...stopped, stderr: OBSERVED_STDERR.replace('GenericFailure, ', 'GenericFailure,\n') }],
    ['no detail', { ...stopped, stderr: 'skillforge: Model: The model list could not be read: \nCheck the network connection and your sign-in, then run the command again.\n' }],
  ]) assert.equal(notStarted(launch, paths), null, what);
  fs.writeFileSync(path.join(sandbox, 'left.txt'), 'x');
  assert.equal(notStarted(stopped, paths), null, 'a non-empty sandbox');
  fs.rmSync(sandbox, { recursive: true });
  fs.mkdirSync(out, { recursive: true });
  assert.equal(notStarted(stopped, paths), null, 'an existing output folder');
});
