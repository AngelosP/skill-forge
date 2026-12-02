import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { REPO } from './run-config.mjs';
import { FINAL_REQUESTS_DIR } from './study.mjs';
import { assertPrivateTree, defaultFinalRequestsDirectory, ensurePrivateDirectory, writePrivateFile } from './private-storage.mjs';
import { nativeGuards } from '../claude-native.mjs';

function scratch(t) {
  const dir = path.join(path.dirname(REPO), `.look-alikes-private-${randomUUID()}`);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function addForeignReadAccess(target, directory) {
  const systemRoot = process.env.SystemRoot;
  const script = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $path = $env:LOOK_ALIKES_TEST_PATH
  $directory = $env:LOOK_ALIKES_TEST_DIRECTORY -eq '1'
  if ($directory) { $acl = [IO.Directory]::GetAccessControl($path) }
  else { $acl = [IO.File]::GetAccessControl($path) }
  $inherit = [Security.AccessControl.InheritanceFlags]::None
  if ($directory) {
    $inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor
      [Security.AccessControl.InheritanceFlags]::ObjectInherit
  }
  $sid = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')
  $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,
    [Security.AccessControl.FileSystemRights]::ReadAndExecute, $inherit,
    [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
  [void]$acl.AddAccessRule($rule)
  if ($directory) { [IO.Directory]::SetAccessControl($path, $acl) }
  else { [IO.File]::SetAccessControl($path, $acl) }
  exit 0
} catch { exit 1 }`;
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: systemRoot, stdio: 'ignore', windowsHide: true, timeout: 8000,
    env: { SystemRoot: systemRoot, WINDIR: systemRoot, LOOK_ALIKES_TEST_PATH: target,
      LOOK_ALIKES_TEST_DIRECTORY: directory ? '1' : '0' },
  });
  assert.equal(result.status, 0, 'test ACL helper must install the foreign access rule');
}

test('default final request location never falls back to the shared temporary directory', () => {
  const home = path.join(path.dirname(REPO), 'private-home-fixture');
  const resolved = defaultFinalRequestsDirectory({}, home);
  assert.equal(resolved, path.join(home, '.local', 'share', 'look-alikes-followup-20261202', 'final-requests'));
  const tempRelative = path.relative(os.tmpdir(), resolved);
  assert.ok(tempRelative === '..' || tempRelative.startsWith(`..${path.sep}`) || path.isAbsolute(tempRelative));
  assert.equal(FINAL_REQUESTS_DIR, defaultFinalRequestsDirectory());
});

test('default and explicit final-request locations create private directories and files', t => {
  const root = scratch(t), defaultDir = defaultFinalRequestsDirectory({ LOCALAPPDATA: path.join(root, 'local-data') });
  const overrideDir = path.join(root, 'explicit-override');
  for (const [dir, name] of [[defaultDir, 'default.json'], [overrideDir, 'override.json']]) {
    ensurePrivateDirectory(dir, { create: true });
    const file = path.join(dir, name);
    writePrivateFile(file, '{"synthetic":true}\n');
    assertPrivateTree(dir);
    if (process.platform === 'win32') {
      nativeGuards.requirePrivate(dir, file);
    } else {
      const directoryMode = fs.statSync(dir).mode & 0o777;
      const fileMode = fs.statSync(file).mode & 0o777;
      assert.equal(directoryMode & 0o077, 0);
      assert.equal(fileMode & 0o077, 0);
    }
  }
});

test('insecure existing request directories and files are refused, not repaired', t => {
  const root = scratch(t), insecureDir = path.join(root, 'insecure-directory');
  const secureDir = path.join(root, 'secure-directory');
  if (process.platform === 'win32') {
    ensurePrivateDirectory(insecureDir, { create: true });
    addForeignReadAccess(insecureDir, true);
    assert.throws(() => ensurePrivateDirectory(insecureDir), /private operator owner, inheritable DACL or local disk not verified/);
    ensurePrivateDirectory(secureDir, { create: true });
    const insecureFile = path.join(secureDir, 'request.json');
    writePrivateFile(insecureFile, '{}\n');
    addForeignReadAccess(insecureFile, false);
    assert.throws(() => assertPrivateTree(secureDir), /private operator owner, inheritable DACL or local disk not verified/);
    assert.throws(() => writePrivateFile(insecureFile, '{"overwrite":true}\n'), /private operator owner, inheritable DACL or local disk not verified/);
  } else {
    fs.mkdirSync(insecureDir, { mode: 0o755 });
    fs.chmodSync(insecureDir, 0o755);
    assert.throws(() => ensurePrivateDirectory(insecureDir), /private run root required/);

    ensurePrivateDirectory(secureDir, { create: true });
    const insecureFile = path.join(secureDir, 'request.json');
    fs.writeFileSync(insecureFile, '{}\n', { mode: 0o644 });
    fs.chmodSync(insecureFile, 0o644);
    assert.throws(() => assertPrivateTree(secureDir), /private request file permissions required/);
    assert.throws(() => writePrivateFile(insecureFile, '{"overwrite":true}\n'), /private request file permissions required/);
  }
});
