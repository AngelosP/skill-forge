import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { ARMS, AUTHOR_PROMPT, OLD_COMMIT, PRODUCT, PUBLISHED_COMMIT, disjoint, fileBytes, need, parseJson, readJson, sha } from './run-config.mjs';

const hex = s => /^[a-f0-9]{40}$/.test(s);
const H2H = ['tests', 'benchmarks', 'creator-comparison', 'head-to-head'];
const envKeys = ['SystemRoot', 'SystemDrive', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
  'HOMEDRIVE', 'HOMEPATH', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP', 'USERNAME', 'OS'];

export function git(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const r = spawnSync('git', ['--no-pager', '--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args],
    { cwd, env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  need(r.status === 0, `git ${args[0]} failed in ${cwd}: ${r.error?.message ?? r.stderr?.toString('utf8').trim()}`);
  return r.stdout;
}
const textGit = (...args) => git(...args).toString('utf8').trim();
const samePath = (a, b) => path.relative(a, b) === '';
export function resolveCommit(repo, ref = 'HEAD') {
  const commit = textGit(repo, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
  need(hex(commit), `not a commit: ${ref}`);
  return commit;
}

export function productTrees(repo, commit) {
  need(hex(commit), 'product trees need a full commit SHA');
  const hashes = textGit(repo, ['rev-parse', ...Object.values(PRODUCT).map(dir => `${commit}:${dir}`)]).split(/\r?\n/);
  need(hashes.length === 2 && hashes.every(hex), `missing product trees at ${commit}`);
  return { tool: hashes[0], skill: hashes[1] };
}
export function baselineFacts(repo) {
  const trees = productTrees(repo, PUBLISHED_COMMIT);
  need(equal(productTrees(repo, OLD_COMMIT), trees), 'old and published product trees differ');
  return { commit: PUBLISHED_COMMIT, trees };
}
export function checkRevision(repo, original, revision) {
  need(hex(original) && hex(revision), 'revision needs full commit SHAs');
  const testsDir = `${PRODUCT.tool}/tests/`, harness = H2H.join('/');
  const paths = git(repo, ['diff', '--name-only', '-z', '--no-ext-diff', '--no-renames', original, revision, '--', ...Object.values(PRODUCT), harness])
    .toString('utf8').split('\0').filter(Boolean);
  need(!paths.some(file => file === harness || file.startsWith(`${harness}/`)), `a revision may not change the head-to-head harness (${harness})`);
  need(paths.includes(AUTHOR_PROMPT), `a revision must change ${AUTHOR_PROMPT}`);
  need(paths.every(file => file === AUTHOR_PROMPT || file.startsWith(testsDir)),
    `a revision may change only ${AUTHOR_PROMPT} and files under ${testsDir} in the product`);
}

export function defaultWorktreeRoot(env = process.env) {
  need(env.LOCALAPPDATA && path.isAbsolute(env.LOCALAPPDATA), 'set --worktrees or provide an absolute LOCALAPPDATA');
  return path.join(env.LOCALAPPDATA, 'look-alikes-followup-20261202', 'worktrees');
}
export function worktreeDirs(root, commits) {
  return Object.fromEntries(ARMS.map(arm => {
    need(hex(commits[arm]), `invalid ${arm} commit`);
    return [arm, path.join(root, `${arm}-${commits[arm].slice(0, 12)}`)];
  }));
}

function directory(dir) {
  need(fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory(), `not a regular directory: ${dir}`);
  return fs.realpathSync(dir);
}
/** Proves this is the specified, clean linked worktree of this repository, not a directory within either checkout. */
export function verifyWorktree(repo, dir, commit) {
  need(hex(commit), 'worktree needs a full commit SHA');
  const checkout = directory(repo), root = directory(dir);
  need(disjoint(checkout, root), `worktree must be outside the checkout: ${dir}`);
  const [top, common, head] = textGit(root, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', 'HEAD']).split(/\r?\n/);
  need(top && common && samePath(root, top) && fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })?.isFile(),
    `not a linked worktree root: ${dir}`);
  need(samePath(fs.realpathSync(common), fs.realpathSync(textGit(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir']))),
    `worktree belongs to another repository: ${dir}`);
  need(head === commit, `worktree SHA mismatch: expected ${commit}, found ${head} in ${dir}`);
  need(!git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']).length,
    `worktree is not clean: ${dir}`);
  return root;
}

export function armFacts(repo, dir, commit) {
  const root = verifyWorktree(repo, dir, commit), tool = path.join(root, PRODUCT.tool);
  const lock = fileBytes(path.join(tool, 'package-lock.json'));
  need(lock.equals(git(root, ['show', `${commit}:${PRODUCT.tool}/package-lock.json`])), `package-lock.json differs from ${commit}`);
  const modules = path.join(tool, 'node_modules');
  directory(modules);
  const installed = fileBytes(path.join(modules, '.package-lock.json'));
  const expected = parseJson(lock).packages, got = parseJson(installed).packages;
  need(expected && got && Object.entries(got).every(([name, p]) => expected[name]?.version === p.version),
    `installed dependencies differ from the lockfile in ${tool}`);
  const required = new Set([...Object.keys(expected['']?.dependencies ?? {}), '@github/copilot-sdk']);
  const platformPackage = `@github/copilot-sdk-${process.platform}-${process.arch}`;
  if (expected[`node_modules/${platformPackage}`]) required.add(platformPackage);
  const packages = new Map([...required].map(name => {
    const key = `node_modules/${name}`, pkg = readJson(path.join(tool, key, 'package.json'));
    need(pkg.name === name && pkg.version === expected[key]?.version && pkg.version === got[key]?.version,
      `missing or unpinned dependency: ${name} in ${tool}`);
    return [name, pkg];
  }));
  const sdk = packages.get('@github/copilot-sdk');
  need(typeof sdk.copilotCliVersion === 'string' && sdk.copilotCliVersion.length > 0, `Copilot CLI version missing in ${tool}`);
  return { dir: root, commit, trees: productTrees(root, commit), lockfileSha256: sha(lock), installedLockSha256: sha(installed),
    sdkVersion: sdk.version, copilotCliVersion: sdk.copilotCliVersion };
}

export async function loadArm({ dir }) {
  const load = name => import(pathToFileURL(path.join(dir, ...H2H, name)).href);
  const [authoring, operator] = await Promise.all([load('authoring.mjs'), load('operator.mjs')]);
  // Use the arm's source entry point and the sealed Node, with realLaunch's isolated environment.
  // Passing a UTF-8 brief straight to Node avoids PowerShell 5.1's second round of argument parsing.
  const tool = path.join(dir, PRODUCT.tool), entry = path.join(tool, 'src', 'cli', 'index.ts');
  const launch = (args, cwd) => {
    const env = { SKILLFORGE_ROOT: tool };
    for (const key of envKeys) if (process.env[key]) env[key] = process.env[key];
    return spawnSync(process.execPath, [entry, ...args], { cwd, env, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  };
  return { ...operator, launch, runSkillforgeDraft: authoring.runSkillforgeDraft, skillforgeOutcome: authoring.skillforgeOutcome };
}
