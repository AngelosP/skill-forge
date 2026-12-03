import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CANDIDATE_COMMIT, OLD_COMMIT, RECORD_NAME_MAX, REPO, fitsRecordName, realPathAllowMissing } from './run-config.mjs';
import { FINAL_TASK_IDS } from './study.mjs';
import { TASK_IDS } from './tasks-dev.mjs';

const unusedDrive = process.platform === 'win32' && [...'ZYXWVUTSRQPONMLKJIHGFEDCBA'].find(letter => !fs.existsSync(`${letter}:\\`));
const studyIds = [...TASK_IDS, ...FINAL_TASK_IDS];
const stopped = 'inscription-rubbing-match';

test('path verification projects a missing suffix from its existing ancestor', () => {
  const dir = path.dirname(process.execPath);
  const missing = path.join(dir, 'missing-directory-for-look-alikes', 'nested');
  assert.equal(realPathAllowMissing(missing), path.join(fs.realpathSync(dir), 'missing-directory-for-look-alikes', 'nested'));
});

test('path verification terminates when the drive has no existing ancestor', { skip: !unusedDrive }, () => {
  const file = new URL('./run-config.mjs', import.meta.url).href;
  const script = `import { realPathAllowMissing } from ${JSON.stringify(file)}; realPathAllowMissing(process.argv[1]);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, `${unusedDrive}:\\missing\\child`],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no existing ancestor/);
});

test('every study task id fits the record-folder name; the id that stopped the earlier study does not', () => {
  assert.equal(studyIds.length, 40);
  for (const id of studyIds) assert.ok(fitsRecordName(id), id);
  assert.equal(fitsRecordName(stopped), false);
});

test("each pinned arm's record names are found by its own draft collector for every study task id", t => {
  const pinned = {};
  for (const [arm, commit] of [['old', OLD_COMMIT], ['candidate', CANDIDATE_COMMIT]]) {
    try {
      pinned[arm] = ['tools/copilot-skill-creator/src/authoring/session.ts', 'tests/benchmarks/creator-comparison/delivery/operator.mjs']
        .map(file => execFileSync('git', ['show', `${commit}:${file}`], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    } catch {
      t.skip(`git cannot show the pinned ${arm} commit ${commit}`);
      return;
    }
  }
  const now = new Date('2026-12-03T06:00:00Z');
  for (const [arm, [session, operator]] of Object.entries(pinned)) {
    const body = session.match(/^export function recordId\([^)]*\): string \{\r?\n([\s\S]*?)\r?\n\}/m)?.[1];
    assert.ok(body, `${arm}: recordId not found`);
    assert.equal(Number(body.match(/\.slice\(0, (\d+)\)\s*\.replace\(\/-\+\$\/, ""\)/)?.[1]), RECORD_NAME_MAX, arm);
    const recordId = new Function('kind', 'name', 'now', 'suffix', body);
    const patterns = [...operator.matchAll(/new RegExp\(`(\^[^`]*-create-\$\{c\.task\}[^`]*)`\)/g)].map(match => match[1]);
    assert.equal(patterns.length, 1, `${arm}: one draft collector pattern`);
    const collected = new Function('c', `return new RegExp(\`${patterns[0]}\`);`);
    for (const id of studyIds) assert.match(recordId('create', id, now, 'abcd'), collected({ task: id }), `${arm}: ${id}`);
    assert.doesNotMatch(recordId('create', stopped, now, 'abcd'), collected({ task: stopped }), arm);
  }
});
