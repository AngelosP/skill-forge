import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { armFacts, baselineFacts, git, loadArm, verifyWorktree } from './worktrees.mjs';
import { REPO, PRODUCT } from './run-config.mjs';

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}
const defaultGit = (repo, ...args) => git(repo, args).toString('utf8').trim();
function fixture(t) {
  const root = path.join(os.tmpdir(), `.look-alikes-git-${randomUUID()}`), repo = path.join(root, 'repo'), wt = path.join(root, 'candidate');
  fs.mkdirSync(repo, { recursive: true });
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  defaultGit(repo, 'init', '--quiet');
  write(path.join(repo, '.gitattributes'), '* -text\n');
  write(path.join(repo, '.gitignore'), 'node_modules/\n');
  write(path.join(repo, PRODUCT.skill, 'SKILL.md'), 'fake skill\n');
  const name = '@github/copilot-sdk', pkg = { name, version: '1.2.3', copilotCliVersion: '4.5.6' }, key = `node_modules/${name}`;
  const pkgs = { '': { dependencies: { [name]: pkg.version } }, [key]: { version: pkg.version } };
  const lock = JSON.stringify({ packages: pkgs }) + '\n';
  write(path.join(repo, PRODUCT.tool, 'package-lock.json'), lock);
  const h2h = path.join(repo, 'tests', 'benchmarks', 'creator-comparison', 'head-to-head');
  write(path.join(h2h, 'authoring.mjs'), 'export const runSkillforgeDraft = () => import.meta.url;\n');
  write(path.join(h2h, 'operator.mjs'), 'export const origin = import.meta.url;\n');
  write(path.join(repo, PRODUCT.tool, 'src', 'cli', 'index.ts'),
    'console.log(JSON.stringify({ args: process.argv.slice(2), root: process.env.SKILLFORGE_ROOT, node: process.version }));\n');
  defaultGit(repo, 'add', '.');
  const tree = defaultGit(repo, 'write-tree');
  const commit = defaultGit(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit-tree', tree, '-m', 'fixture');
  defaultGit(repo, 'worktree', 'add', '--quiet', '--detach', wt, commit);
  const install = () => {
    write(path.join(wt, PRODUCT.tool, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { [key]: { version: pkg.version } } }));
    write(path.join(wt, PRODUCT.tool, key, 'package.json'), JSON.stringify(pkg));
  };
  return { repo, wt, commit, install, lock };
}

test('old and published product trees match in the historical Git objects', () => {
  const f = baselineFacts(REPO);
  assert.equal(f.trees.tool, '0c8223eecaef311330f3a066145c33c7f5292eec');
  assert.equal(f.trees.skill, 'f0c9e9a07a7ca292fce3c99e2dc68471ec6db00b');
});

test('worktree SHA, registration, and tracked and untracked cleanliness are checked', t => {
  const { repo, wt, commit } = fixture(t);
  assert.equal(verifyWorktree(repo, wt, commit), fs.realpathSync(wt));
  assert.throws(() => verifyWorktree(repo, wt, '0'.repeat(40)), /SHA mismatch/);
  assert.throws(() => verifyWorktree(repo, repo, commit), /outside the checkout/);
  assert.throws(() => verifyWorktree(repo, path.join(wt, PRODUCT.skill), commit), /not a linked worktree/);
  write(path.join(wt, 'unexpected'), '?');
  assert.throws(() => verifyWorktree(repo, wt, commit), /not clean/);
  fs.unlinkSync(path.join(wt, 'unexpected'));
  write(path.join(wt, PRODUCT.skill, 'SKILL.md'), 'edited\n');
  assert.throws(() => verifyWorktree(repo, wt, commit), /not clean/);
});

test('dependencies must be present at locked versions and record a Copilot CLI version', t => {
  const { repo, wt, commit, install } = fixture(t);
  assert.throws(() => armFacts(repo, wt, commit), /node_modules/);
  install();
  const facts = armFacts(repo, wt, commit);
  assert.equal(facts.commit, commit);
  assert.equal(facts.copilotCliVersion, '4.5.6');
  assert.match(facts.lockfileSha256, /^[0-9a-f]{64}$/);
  write(path.join(wt, PRODUCT.tool, 'node_modules', '@github', 'copilot-sdk', 'package.json'), JSON.stringify({ name: '@github/copilot-sdk', version: '9.9.9' }));
  assert.throws(() => armFacts(repo, wt, commit), /unpinned dependency/);
});

test('loads the draft collector and launches the CLI from the same pinned worktree', async t => {
  const { repo, wt, commit, install } = fixture(t);
  install();
  const arm = await loadArm(armFacts(repo, wt, commit));
  const authoring = fileURLToPath(arm.runSkillforgeDraft());
  assert.equal(path.relative(wt, authoring), path.join('tests', 'benchmarks', 'creator-comparison', 'head-to-head', 'authoring.mjs'));
  assert.equal(path.dirname(fileURLToPath(arm.origin)), path.dirname(authoring));
  const args = ['create', 'Quoted "r\u00e9sum\u00e9" \n\nfolder\\name\\', '--dry-run'];
  const result = arm.launch(args, wt);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { args, root: path.join(wt, PRODUCT.tool), node: process.version });
});
