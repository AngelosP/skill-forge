import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { probe } from './probe.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
async function run(...argv) {
  const lines = [];
  const code = await probe(argv, { spawn: () => assert.fail('the probe spawned a process'),
    nativeBinary: () => 'C:\\pinned\\claude.exe', log: line => lines.push(line), error: line => lines.push(line) });
  return { code, text: lines.join('\n') };
}

test('the probe refuses output inside or above the checkout, relative paths and unknown flags, even when authorized', async () => {
  const unused = path.join(path.parse(repo).root, `skillforge-probe-${randomUUID()}`);
  for (const [argv, why] of [
    [['--out', path.join(repo, 'probe-output')], /outside the repository/],
    [['--out', repo], /outside the repository/],
    [['--out', path.dirname(repo)], /outside the repository/],
    [['--out', 'probe-output'], /absolute/],
    [['--out', unused, '--case', 's1-p1'], /Usage/],
    [['--out', unused, '--unknown'], /Usage/],
  ]) {
    for (const authorize of [[], ['--authorize-ai-use']]) {
      const { code, text } = await run(...argv, ...authorize);
      assert.equal(code, 1);
      assert.match(text, why);
    }
  }
  assert.ok(!fs.existsSync(path.join(repo, 'probe-output')));
  assert.ok(!fs.existsSync(unused));
});

test('without --authorize-ai-use the probe prints the #17 control plan and neither spawns nor writes', async () => {
  const out = path.join(path.parse(repo).root, `skillforge-probe-${randomUUID()}`);
  const { code, text } = await run('--out', out);
  assert.equal(code, 0);
  assert.match(text, /DRY RUN\. Nothing was spawned or written/);
  assert.ok(text.includes(path.join(out, 'frames.jsonl')));
  assert.ok(text.includes('"C:\\pinned\\claude.exe" "--print" "--restricted" "--verbose"'));
  assert.match(text, /"--model" "claude-haiku-4-5-20251001" "--max-budget-usd" "2" /);
  assert.match(text, /"--tools" "Read,Glob,Grep,Write,Edit" "--settings"/);
  assert.doesNotMatch(text, /--plugin-dir/);
  assert.match(text, /Environment keys \(nothing else inherited\): SystemRoot, .*CLAUDE_CONFIG_DIR, .*CC16_JOB$/m);
  assert.ok(!fs.existsSync(out));
});
