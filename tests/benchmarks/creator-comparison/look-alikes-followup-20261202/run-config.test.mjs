import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { realPathAllowMissing } from './run-config.mjs';

const unusedDrive = process.platform === 'win32' && [...'ZYXWVUTSRQPONMLKJIHGFEDCBA'].find(letter => !fs.existsSync(`${letter}:\\`));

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
