import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nativeGuards as g } from '../creator-comparison/claude-native.mjs';
import { SOURCE_FILES, canonical, createRegistration, manifestDigest, need, sha256, validateRegistration } from './protocol.mjs';
import { PUBLIC, readJson, treeFiles } from './storage.mjs';

const ANTHROPIC = Object.freeze({
  revision: '2dd6bcc0a4733ede749ff44362114a650b66c33a', tree: '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8',
});
const TREE = Object.freeze({ privateTree: false, hashOnly: true, maxFiles: 100000, maxBytes: 512 * 1024 * 1024 });
const RECORD_LIMIT = 2 * 1024 * 1024, BINARY_LIMIT = 256 * 1024 * 1024;
// storage.readRegistration refuses public registrations above this size.
const REGISTRATION_LIMIT = 4 * 1024 * 1024;
export const REPOSITORY_ROOT = path.resolve(PUBLIC, '..', '..', '..');
const DEFAULT_NODE_MODULES = path.join(REPOSITORY_ROOT, 'tools', 'copilot-skill-creator', 'node_modules');
const DEFAULT_ANTHROPIC_REPO = path.resolve(REPOSITORY_ROOT, '..', 'skill-creator-comparison', 'anthropic-skills');
const SKILL = 'skill-creator';
const publicDir = (root = REPOSITORY_ROOT) => path.join(root, 'tests', 'benchmarks', 'creator-validation');

export const BRIEF_SHA256_OF = text => sha256(Buffer.from(text, 'utf8'));

export function authorBrief(repositoryRoot = REPOSITORY_ROOT) {
  const briefs = JSON.parse(fs.readFileSync(
    path.join(repositoryRoot, 'tests', 'benchmarks', 'creator-comparison', 'followup', 'briefs.json'), 'utf8'));
  const matches = Array.isArray(briefs) ? briefs.filter(brief => brief?.id === 'seat-rotation') : [];
  need(matches.length === 1 && typeof matches[0].description === 'string' && matches[0].description.trim(),
    'Missing seat-rotation brief');
  const brief = `${matches[0].description}\n\nDeliver one passive file-only Agent Skill named seat-rotation. Use SKILL.md and optional passive text references only. Do not include scripts, hooks, tool grants, external resources or evals. One draft only, with no follow-up questions or revisions.`;
  need(brief.length <= 16000 && !brief.includes('"'), 'Author brief is not a safe single argument');
  return brief;
}

// Never start git by bare name: on Windows that can resolve from the current folder.
// Take the first git executable in an absolute PATH directory instead.
const GIT_FILE = process.platform === 'win32' ? 'git.exe' : 'git';
const absoluteDirectory = dir => process.platform === 'win32'
  ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(dir) : path.isAbsolute(dir);
export function resolveGit(entries = process.env.PATH ?? '') {
  const list = Array.isArray(entries) ? entries : entries.split(path.delimiter);
  for (const entry of list.map(item => String(item).trim().replace(/^"(.*)"$/, '$1'))) {
    if (!absoluteDirectory(entry)) continue;
    const file = path.join(entry, GIT_FILE);
    if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  }
  throw new Error(`${GIT_FILE} was not found in any absolute PATH directory`);
}
let gitPath;
function runGit(args) {
  gitPath ??= resolveGit();
  const result = spawnSync(gitPath, args, { shell: false, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  need(!result.error && result.status === 0, `git ${args.slice(2).join(' ')} failed`);
  return result.stdout;
}

function snapshotCreator(snapshots, arm) {
  const pin = snapshots?.creators?.[arm];
  need(pin && Array.isArray(pin.files), `Missing ${arm} source snapshot`);
  const files = Object.fromEntries(pin.files.map(file => [file.path, file.sha256]));
  need(Object.keys(files).length === pin.files.length, `Duplicate ${arm} snapshot path`);
  const snapshotSha256 = manifestDigest(files);
  need(snapshotSha256 === pin.snapshotSha256, `${arm} snapshot digest mismatch`);
  return { revision: pin.commit, tree: pin.gitTree, files, snapshotSha256 };
}

// Claude is offered exactly the creator's 19 tracked files, CRLF-normalized to reproduce
// the pinned tree. Ignored local files such as __pycache__ are never read or offered.
const offerAnthropic = root =>
  Object.fromEntries([...g.offering(g.directory(root), SKILL)].map(([name, bytes]) => [name, sha256(bytes)]));

function anthropicCreator(anthropicRepo, git, offer) {
  const repo = g.directory(anthropicRepo);
  need(git(['-C', repo, 'rev-parse', 'HEAD']).trim() === ANTHROPIC.revision, 'Anthropic checkout is not at the pinned revision');
  need(git(['-C', repo, 'rev-parse', `${ANTHROPIC.revision}:skills/skill-creator`]).trim() === ANTHROPIC.tree,
    'Anthropic skill-creator tree mismatch');
  need(git(['-C', repo, 'status', '--porcelain', '--', 'skills/skill-creator']).trim() === '',
    'Anthropic skill-creator has local changes');
  const tracked = new Set(git(['-C', repo, 'ls-tree', '-r', '--name-only', '-z', ANTHROPIC.tree]).split('\0').filter(Boolean));
  const offered = offer(path.join(repo, 'skills', SKILL)), names = Object.keys(offered).sort();
  const extra = names.filter(name => !tracked.has(name)).length;
  const missing = [...tracked].filter(name => !Object.hasOwn(offered, name)).length;
  need(tracked.size > 0 && extra === 0 && missing === 0,
    `Anthropic offering differs from the pinned tree (${extra} extra, ${missing} missing)`);
  const files = Object.fromEntries(names.map(name => [name, offered[name]]));
  return { ...ANTHROPIC, files, snapshotSha256: manifestDigest(files) };
}

function nodeVersion(nodePath) {
  const result = spawnSync(nodePath, ['--version'], { shell: false, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const version = result.stdout?.trim();
  need(!result.error && result.status === 0 && /^v\d+\.\d+\.\d+$/.test(version), 'Node version unavailable');
  return version;
}

export function collectPins({ repositoryRoot = REPOSITORY_ROOT, anthropicRepo = DEFAULT_ANTHROPIC_REPO, nodePath, runtimePath,
  nodeModulesRoot, runtimeVersion, git = runGit, offer = offerAnthropic } = {}) {
  need(typeof runtimeVersion === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(runtimeVersion),
    'Runtime version required');
  const file = name => path.resolve(publicDir(repositoryRoot), name);
  const sources = Object.fromEntries(SOURCE_FILES.map(name => [name, sha256(g.bytes(file(name), RECORD_LIMIT))]));
  const snapshots = readJson(file('source-snapshots.json'), RECORD_LIMIT, false);
  const commitment = readJson(file('commitment.json'), RECORD_LIMIT, false);
  need(commitment.schema === 1 && commitment.study === 'creator-validation-17', 'Unrecognized case commitment');
  const creators = {
    baseline: snapshotCreator(snapshots, 'baseline'), candidate: snapshotCreator(snapshots, 'candidate'),
    anthropic: anthropicCreator(anthropicRepo, git, offer),
  };
  const sdk = JSON.parse(fs.readFileSync(path.join(nodeModulesRoot, '@github', 'copilot-sdk', 'package.json'), 'utf8'));
  need(typeof sdk.version === 'string' && sdk.version.length > 0, 'Copilot SDK version unavailable');
  const dependencies = Object.fromEntries(treeFiles(nodeModulesRoot, TREE));
  return {
    sources, creators,
    tooling: {
      nodeVersion: nodeVersion(nodePath), nodeSha256: sha256(g.bytes(nodePath, BINARY_LIMIT)), sdkVersion: sdk.version,
      runtimeVersion, runtimeSha256: sha256(g.bytes(runtimePath, BINARY_LIMIT)),
      dependencies: { baseline: dependencies, candidate: dependencies },
    },
    briefSha256: BRIEF_SHA256_OF(authorBrief(repositoryRoot)),
    cases: commitment.cases,
    exclusionDigest: commitment.corpusDigest,
    calibrationDigest: sha256(g.bytes(file('calibration-results.json'), RECORD_LIMIT)),
  };
}

const registrationFile = options => path.join(publicDir(options.repositoryRoot), 'registration.json');
const summary = (registration, bytes, started) => ({
  registrationDigest: registration.registrationDigest, slots: registration.slots.length,
  sizes: {
    registrationBytes: bytes.length, dependencyFiles: Object.keys(registration.tooling.dependencies.baseline).length,
    anthropicFiles: Object.keys(registration.creators.anthropic.files).length,
  },
  ms: Math.round(performance.now() - started),
});

export function writeRegistration(options) {
  const started = performance.now(), target = registrationFile(options);
  need(!fs.existsSync(target), 'registration.json already exists');
  const registration = createRegistration(collectPins(options)), bytes = canonical(registration);
  need(bytes.length <= REGISTRATION_LIMIT, 'Registration exceeds the 4 MiB reader limit');
  const fd = fs.openSync(target, 'wx');
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return summary(registration, bytes, started);
}

export function checkRegistration(options) {
  const started = performance.now(), bytes = g.bytes(registrationFile(options), REGISTRATION_LIMIT);
  const stored = validateRegistration(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  need(bytes.equals(canonical(createRegistration(collectPins(options)))), 'Registration differs from recomputed pins');
  return summary(stored, bytes, started);
}

const USAGE = 'Usage: node register.mjs write|check --runtime-version <version> [--anthropic-repo <repo>] ' +
  '[--node <path>] [--runtime <path>] [--node-modules <path>]';
const FLAGS = Object.freeze({
  '--runtime-version': 'runtimeVersion', '--node': 'nodePath', '--runtime': 'runtimePath',
  '--anthropic-repo': 'anthropicRepo', '--node-modules': 'nodeModulesRoot',
});
function parseArguments([command, ...rest]) {
  need(command === 'write' || command === 'check', USAGE);
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = FLAGS[rest[i]];
    need(key && !Object.hasOwn(options, key) && typeof rest[i + 1] === 'string', `Unexpected argument ${rest[i]}. ${USAGE}`);
    options[key] = key === 'runtimeVersion' ? rest[i + 1] : path.resolve(rest[i + 1]);
  }
  options.anthropicRepo ??= DEFAULT_ANTHROPIC_REPO;
  options.nodePath ??= process.execPath;
  options.nodeModulesRoot ??= DEFAULT_NODE_MODULES;
  options.runtimePath ??= path.join(options.nodeModulesRoot, '@github', 'copilot-sdk-win32-x64', 'prebuilds', 'win32-x64',
    'copilot-runtime.exe');
  return { command, options };
}

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && samePath(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  let command = 'register';
  try {
    const parsed = parseArguments(process.argv.slice(2));
    command = parsed.command;
    const result = command === 'write' ? writeRegistration(parsed.options) : checkRegistration(parsed.options);
    console.log(JSON.stringify({ command, ok: true, ...result }));
  } catch (error) {
    console.error(`${command} failed: ${error.message}`);
    process.exitCode = 1;
  }
}
