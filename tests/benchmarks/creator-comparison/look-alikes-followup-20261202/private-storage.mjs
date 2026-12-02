import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { nativeGuards } from '../claude-native.mjs';
import { privateRoot } from '../execute-study.mjs';

const need = (condition, message) => { if (!condition) throw new Error(message); };
const exists = target => fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined;
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WINDOWS_ACL = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $path = $env:LOOK_ALIKES_PRIVATE_PATH
  $isDirectory = $env:LOOK_ALIKES_PRIVATE_DIRECTORY -eq '1'
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
  if ($isDirectory) { $acl = [IO.Directory]::GetAccessControl($path) }
  else { $acl = [IO.File]::GetAccessControl($path) }
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.Access)) { [void]$acl.RemoveAccessRuleSpecific($rule) }
  $acl.SetOwner($user)
  $inherit = [Security.AccessControl.InheritanceFlags]::None
  if ($isDirectory) {
    $inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor
      [Security.AccessControl.InheritanceFlags]::ObjectInherit
  }
  foreach ($sid in @($user, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'),
      [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,
      [Security.AccessControl.FileSystemRights]::FullControl, $inherit,
      [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
    [void]$acl.AddAccessRule($rule)
  }
  if ($isDirectory) { [IO.Directory]::SetAccessControl($path, $acl) }
  else { [IO.File]::SetAccessControl($path, $acl) }
  exit 0
} catch { exit 1 }`;

function setWindowsAcl(target, directory) {
  const systemRoot = process.env.SystemRoot;
  need(process.platform === 'win32' && systemRoot && path.isAbsolute(systemRoot), 'cannot set a private Windows ACL');
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_ACL], {
    cwd: systemRoot, stdio: 'ignore', windowsHide: true, timeout: 8000,
    env: { SystemRoot: systemRoot, WINDIR: systemRoot, LOOK_ALIKES_PRIVATE_PATH: target,
      LOOK_ALIKES_PRIVATE_DIRECTORY: directory ? '1' : '0' },
  });
  need(!result.error && result.status === 0, 'could not apply a private Windows ACL');
}

function verifyPrivateFile(file, verifyWindowsAcl = true) {
  const stat = fs.lstatSync(file);
  need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'private request must be an unlinked regular file');
  if (process.platform === 'win32') {
    if (verifyWindowsAcl) nativeGuards.requirePrivate(file);
  } else need(process.geteuid?.() === stat.uid && (stat.mode & 0o077) === 0, 'private request file permissions required');
}

function secureNewDirectory(dir) {
  fs.mkdirSync(dir, { mode: 0o700 });
  if (process.platform === 'win32') setWindowsAcl(dir, true);
  else fs.chmodSync(dir, 0o700);
}

export function defaultFinalRequestsDirectory(env = process.env, home = os.homedir()) {
  const root = env.LOCALAPPDATA || path.join(home, '.local', 'share');
  return path.join(root, 'look-alikes-followup-20261202', 'final-requests');
}

export function sanitizePrivatePaths(message, paths = []) {
  let safe = String(message);
  const candidates = paths.filter(value => typeof value === 'string' && value.length)
    .flatMap(value => [value, path.resolve(value), value.replace(/[\\/]+/g, path.sep), value.replace(/\\/g, '/')])
    .sort((a, b) => b.length - a.length);
  for (const candidate of new Set(candidates)) {
    safe = safe.replace(new RegExp(escapeRegex(candidate), process.platform === 'win32' ? 'gi' : 'g'), '[private request location]');
  }
  return safe;
}

export function ensurePrivateDirectory(dir, { create = false } = {}) {
  const sensitive = [dir];
  try {
    need(typeof dir === 'string' && path.isAbsolute(dir), 'an absolute private directory is required');
    if (!exists(dir)) {
      need(create, 'private directory does not exist');
      const missing = [];
      for (let current = dir; !exists(current); current = path.dirname(current)) {
        need(path.dirname(current) !== current, 'cannot create private directory');
        missing.push(current);
        sensitive.push(current);
      }
      for (const current of missing.reverse()) secureNewDirectory(current);
    }
    privateRoot(dir);
    return fs.realpathSync.native(dir);
  } catch (error) {
    throw new Error(sanitizePrivatePaths(error.message, sensitive), { cause: error });
  }
}

export function assertPrivateTree(dir, { recursive = false } = {}) {
  const sensitive = [dir];
  try {
    const root = nativeGuards.directory(dir);
    const directories = [root], files = [];
    function walk(directory) {
      for (const name of fs.readdirSync(directory)) {
        const target = path.join(directory, name), stat = fs.lstatSync(target);
        sensitive.push(target);
        if (stat.isDirectory() && recursive) {
          nativeGuards.directory(target);
          directories.push(target);
          walk(target);
        } else {
          verifyPrivateFile(target, false);
          files.push(target);
        }
      }
    }
    walk(root);
    if (process.platform === 'win32') nativeGuards.requirePrivate(...directories, ...files);
    else {
      for (const directory of directories) {
        const stat = fs.lstatSync(directory);
        need(stat.isDirectory() && process.geteuid?.() === stat.uid && (stat.mode & 0o077) === 0,
          'private directory permissions required');
      }
      for (const file of files) verifyPrivateFile(file);
    }
    return root;
  } catch (error) {
    throw new Error(sanitizePrivatePaths(error.message, sensitive), { cause: error });
  }
}

export function writePrivateFile(file, content, { parentVerified = false, existingFilesVerified = false } = {}) {
  const sensitive = [file, path.dirname(file)];
  try {
    if (parentVerified) nativeGuards.directory(path.dirname(file));
    else ensurePrivateDirectory(path.dirname(file), { create: true });
    if (exists(file)) {
      verifyPrivateFile(file, !existingFilesVerified);
      fs.writeFileSync(file, content);
    } else {
      fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
      if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
    }
    verifyPrivateFile(file, !parentVerified && !existingFilesVerified);
  } catch (error) {
    throw new Error(sanitizePrivatePaths(error.message, sensitive), { cause: error });
  }
}
