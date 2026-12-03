import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { inventory, treeDigest } from '../execute-study.mjs';
import { importClosure } from '../head-to-head/operator-study.mjs';
import { loadRequests } from '../head-to-head/run-trigger.mjs';
import { ARMS, CANDIDATE_COMMIT, DEV, FINAL, HERE, OLD_COMMIT, REPO, STUDY_ID, assertRecordNames, assertRunning, exists, fileBytes, gitPath,
  inside, need, parseJson, readJson, realPathAllowMissing, recordStop, sha, taskId, writeOnce } from './run-config.mjs';
import { armFacts, baselineFacts, checkRevision, defaultWorktreeRoot, git, resolveCommit, worktreeDirs } from './worktrees.mjs';
import { gateFromRun } from './gate.mjs';
import { assertPrivateTree, sanitizePrivatePaths } from './private-storage.mjs';
import { FINAL_REQUESTS_DIR } from './study.mjs';

export const devSealFile = (study, revision = false) => path.join(study, revision ? 'dev-revision-seal.json' : 'dev-seal.json');
export const devBindingFile = (study, revision = false) => path.join(study, revision ? 'dev-revision-run.json' : 'dev-run.json');
const holdoutFile = study => path.join(study, 'holdout.json');
const studyPath = path.relative(REPO, HERE);
const batchModules = () => fs.readdirSync(path.join(HERE, '..', 'head-to-head')).filter(n => /^tasks-study-b\d+\.mjs$/.test(n));

function modules(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1).flatMap(d => {
    const f = path.join(dir, d.name);
    need(!d.isSymbolicLink(), `linked study input: ${f}`);
    return d.isDirectory() ? modules(f) : d.name.endsWith('.mjs') ? [f] : [];
  });
}
function runnerHashes() {
  const historical = ['requests-select.mjs', 'operator-analysis.mjs', 'tasks-study.mjs', ...batchModules()];
  const entries = [...modules(HERE), ...historical.map(n => path.join(HERE, '..', 'head-to-head', n))];
  return Object.fromEntries(importClosure(entries).map(f => [gitPath(path.relative(REPO, f)), sha(fileBytes(f))]));
}

export async function studyInputs() {
  const [{ STUDY_SEED, DEV_SEED, FINAL_TASK_IDS, COUNTS, FINAL_REQUESTS_DIR }, { TASKS, makeCase }, { verifyFrozen }] = await Promise.all([
    import('./study.mjs'), import('./tasks-dev.mjs'), import('./import.mjs'),
  ]);
  need(COUNTS.dev?.positives === DEV.positives && COUNTS.dev?.nearMisses === DEV.nearMisses &&
    COUNTS.final?.positives === FINAL.positives && COUNTS.final?.nearMisses === FINAL.nearMisses, 'request counts differ from the protocol');
  return { studySeed: STUDY_SEED, devSeed: DEV_SEED, finalIds: FINAL_TASK_IDS, tasks: TASKS, makeCase, verifyFrozen, finalRequestsDir: FINAL_REQUESTS_DIR };
}
export const checkRecordNames = input => assertRecordNames([...input.tasks.map(t => t.id), ...input.finalIds]);
// This study reuses the halted follow-up's 32 final requests unchanged, as the halted restart did; the follow-up's committed
// holdout holds their hashes.
const HALTED_STUDY = 'look-alikes-followup-20261202';
function checkHaltedFinalRequests(study, now) {
  const file = path.join(study, '..', HALTED_STUDY, 'holdout.json');
  need(exists(file), `the halted ${HALTED_STUDY} holdout.json is missing`);
  const held = parseJson(fileBytes(file)), before = held?.inputs?.requests?.final;
  need(held?.study === HALTED_STUDY && held.stage === 'holdout' && before !== null && typeof before === 'object', `invalid ${HALTED_STUDY} holdout.json`);
  const hash = (map, id) => Object.hasOwn(map, id) ? map[id] : null;
  const ids = [...new Set([...Object.keys(before), ...Object.keys(now)])].sort(), differ = ids.filter(id => hash(before, id) !== hash(now, id));
  need(!differ.length, `final requests must equal those sealed in the halted ${HALTED_STUDY} holdout: ${differ.length} of ${ids.length} differ: ` +
    differ.map(id => `${id}.json`).join(', '));
}
const validIds = (ids, n) => Array.isArray(ids) && ids.length === n && ids.every(taskId) && new Set(ids).size === n;
export function requestFile(study, split, id, finalRequests) {
  need(taskId(id) && ['dev', 'final'].includes(split), 'invalid request split or task id');
  const dir = split === 'final' ? finalRequests : path.join(study, 'requests', 'dev');
  need(typeof dir === 'string' && path.isAbsolute(dir), 'an absolute final requests directory is required');
  return path.join(dir, `${id}.json`);
}

export function assertPrivateFinalRequests(dir, checkouts) {
  need(typeof dir === 'string' && path.isAbsolute(dir), 'an absolute final requests directory is required');
  try {
    const projected = realPathAllowMissing(dir);
    for (const checkout of checkouts) {
      need(!inside(checkout, dir) && !inside(realPathAllowMissing(checkout), projected),
        '--final-requests must be outside every checkout of this repository');
    }
    return assertPrivateTree(projected);
  } catch (error) {
    throw new Error(sanitizePrivatePaths(error.message, [dir]), { cause: error });
  }
}

function checkoutDirs(repo) {
  return git(repo, ['worktree', 'list', '--porcelain', '-z']).toString('utf8').split('\0')
    .filter(field => field.startsWith('worktree ')).map(field => field.slice('worktree '.length));
}

function runnerStudy(study, repo, expected = path.join(repo, studyPath)) {
  need(path.relative(expected, study) === '' && inside(fs.realpathSync(repo), fs.realpathSync(study)),
    '--study must be the look-alikes directory in the checkout running this command');
  return study;
}

function finalDirectory(repo, options, input, deps) {
  const requested = options.finalRequests ?? input.finalRequestsDir;
  const roots = (deps.checkoutDirs ?? checkoutDirs)(repo);
  return assertPrivateFinalRequests(requested, [repo, ...roots]);
}

export function idealSkillDir(id) {
  need(taskId(id), 'invalid ideal skill task id');
  return path.join(HERE, '..', 'head-to-head', 'ideal-skills-study', id);
}
const idealDigests = ids => Object.fromEntries(ids.map(id => [id, treeDigest(inventory(idealSkillDir(id)))]));

async function snapshot(study, finalRequests, input, deps, validateFinal = false) {
  const devIds = input.tasks.map(t => t.id), finalIds = input.finalIds;
  need(validIds(devIds, DEV.tasks) && validIds(finalIds, FINAL.tasks) && devIds.every(id => !finalIds.includes(id)), 'invalid study task sets');
  need(input.studySeed === 'look-alikes-20261129' && input.devSeed === 'look-alikes-dev-20261129', 'study seeds differ from the protocol');
  const archived = await input.verifyFrozen(study);
  const archiveProblem = Array.isArray(archived?.problems) ? archived.problems.join('; ') : 'unknown problem';
  need(archived !== null && typeof archived === 'object' && archived.ok === true, `frozen archive did not verify: ${archiveProblem}`);
  const devRequests = new Map(), hashes = {};
  for (const [split, ids] of [['dev', devIds], ['final', finalIds]]) {
    hashes[split] = Object.fromEntries(ids.map(id => {
      const bytes = fileBytes(requestFile(study, split, id, finalRequests));
      if (split === 'dev') devRequests.set(id, loadRequests(parseJson(bytes), id, DEV));
      else if (validateFinal) loadRequests(parseJson(bytes), id, FINAL);
      return [id, sha(bytes)];
    }));
  }
  return { devRequests, manifest: { protocolSha256: sha(fileBytes(path.join(study, 'protocol.md'))),
    modules: (deps.runnerHashes ?? runnerHashes)(), tasks: { dev: devIds, final: finalIds }, seeds: { dev: input.devSeed, final: input.studySeed },
    requests: hashes, idealDigests: (deps.idealDigests ?? idealDigests)(finalIds), inventorySha256: sha(fileBytes(path.join(study, 'frozen', 'inventory.json'))) } };
}

async function pinsFor(repo, commits, dirs, deps) {
  const publishedBaseline = (deps.baselineFacts ?? baselineFacts)(repo);
  const arms = Object.fromEntries(await Promise.all(ARMS.map(async arm => [arm, await (deps.armFacts ?? armFacts)(repo, dirs[arm], commits[arm])])));
  need(equal(arms.old.trees, publishedBaseline.trees), 'old arm is not the published baseline product');
  return { arms, publishedBaseline, nodeVersion: deps.nodeVersion ?? process.version };
}
const pinned = (repo, pins, deps) => pinsFor(repo,
  Object.fromEntries(ARMS.map(arm => [arm, pins.arms[arm].commit])),
  Object.fromEntries(ARMS.map(arm => [arm, pins.arms[arm].dir])), deps);
function readHoldout(study) {
  const f = holdoutFile(study);
  need(exists(f), 'seal the holdout before sealing or running development');
  const bytes = fileBytes(f), manifest = parseJson(bytes);
  need(manifest.study === STUDY_ID && manifest.stage === 'holdout' && manifest.schema === 1 &&
    /^[a-f0-9]{40}$/.test(manifest.runnerCommit) && manifest.pins?.arms?.old?.commit === OLD_COMMIT &&
    manifest.pins?.arms?.candidate?.commit === CANDIDATE_COMMIT,
    'invalid holdout seal');
  return { bytes, manifest, sha256: sha(bytes) };
}
export function committedRunnerCommit(repo, deps = {}) {
  const status = deps.runnerStatus ? deps.runnerStatus(repo) :
    git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']);
  need(!Buffer.from(status).length, 'commit all final-stage runner code before sealing the fresh holdout');
  return deps.runnerCommit ? deps.runnerCommit(repo) : (deps.resolveCommit ?? resolveCommit)(repo, 'HEAD');
}
function committedHoldout(repo, study, bytes) {
  const rel = gitPath(path.relative(repo, holdoutFile(study)));
  let committed;
  try { committed = git(repo, ['show', `HEAD:${rel}`]); } catch { /* missing from HEAD */ }
  need(committed?.equals(bytes), 'holdout.json must be committed with these exact bytes before development');
}
function assertMatch(sealed, now, prefix = 'sealed inputs changed') {
  need(equal(sealed, now), `${prefix}: ${[...new Set([...Object.keys(sealed), ...Object.keys(now)])].filter(k => !equal(sealed[k], now[k])).join(', ')}`);
}
const repoOf = deps => deps.repo ?? REPO;
async function verifySealed(study, verify, privatePaths = []) {
  try { return await verify(); }
  catch (e) {
    const message = sanitizePrivatePaths(e.message, [FINAL_REQUESTS_DIR, ...privatePaths]);
    if (/^stopped: /.test(message)) throw new Error(message, { cause: e });
    const stop = recordStop(study, `seal verification failed: ${message}`, 'custody');
    throw new Error(stop.stopped, { cause: e });
  }
}

function checkPrior(study, original, deps) {
  const binding = readJson(devBindingFile(study)), previous = (deps.gateFromRun ?? gateFromRun)(binding.run);
  need(previous.decision === 'NOT ADVANCED' && previous.revisionAllowed === true && previous.revision === false &&
    previous.manifestSha256 === sha(fileBytes(devSealFile(study))) && previous.manifestSha256 === binding.manifestSha256 &&
    previous.candidateCommit === original.arms.candidate.commit,
  'one revision is permitted only after an eligible initial dev gate');
  return { manifestSha256: previous.manifestSha256, gateSha256: sha(JSON.stringify(previous)) };
}

function checkRevisionPins(repo, original, pins) {
  checkRevision(repo, original.arms.candidate.commit, pins.arms.candidate.commit);
  assertMatch(original.arms.old, pins.arms.old, 'revision changed old arm');
  need(original.nodeVersion === pins.nodeVersion, 'revision changed Node version');
  for (const key of ['lockfileSha256', 'installedLockSha256', 'sdkVersion', 'copilotCliVersion']) {
    need(pins.arms.candidate[key] === original.arms.candidate[key], `revision changed candidate ${key}`);
  }
}

async function sealStudyInternal(options, deps = {}) {
  const { stage, revision } = options, repo = repoOf(deps), study = runnerStudy(options.study, repo, deps.studyDir);
  const commitFor = ref => (deps.resolveCommit ?? resolveCommit)(repo, ref);
  assertRunning(study);
  need(['holdout', 'dev'].includes(stage), 'seal stage must be holdout or dev');
  need(!revision || stage === 'dev', 'only development may be revised');
  const f = devSealFile(study, revision);
  need(!revision || !exists(f), 'the revision is already sealed; a second revision is not permitted');
  const holdoutExists = exists(holdoutFile(study));
  const privatePaths = [options.finalRequests, FINAL_REQUESTS_DIR].filter(Boolean);
  const verify = fn => holdoutExists ? verifySealed(study, fn, privatePaths) : fn();
  const held = holdoutExists ? await verify(() => readHoldout(study)) : null;
  const runnerCommit = stage === 'holdout' && !held ? committedRunnerCommit(repo, deps) : held?.manifest.runnerCommit;
  if (stage === 'dev') {
    need(held, 'seal the holdout before sealing or running development');
    (deps.committedHoldout ?? committedHoldout)(repo, study, held.bytes);
  }
  const input = await verify(deps.studyInputs ?? studyInputs);
  checkRecordNames(input);
  const finalRequests = finalDirectory(repo, options, input, deps);
  if (!privatePaths.includes(finalRequests)) privatePaths.push(finalRequests);
  const { manifest: inputs } = await verify(() => snapshot(study, finalRequests, input, deps, !held));
  if (stage === 'holdout' && !held) {
    checkHaltedFinalRequests(study, inputs.requests.final);
    const commits = { old: OLD_COMMIT, candidate: commitFor(options.candidate ?? CANDIDATE_COMMIT) };
    need(commits.candidate === CANDIDATE_COMMIT, 'the initial candidate pin is fixed by the protocol');
    const dirs = worktreeDirs(options.worktrees ?? defaultWorktreeRoot(), commits);
    const pins = await pinsFor(repo, commits, dirs, deps);
    writeOnce(holdoutFile(study), { schema: 1, study: STUDY_ID, stage, runnerCommit, inputs, pins });
    return { stage, sha256: sha(fileBytes(holdoutFile(study))), candidateCommit: commits.candidate };
  }
  const original = held.manifest.pins;
  await verify(async () => {
    assertMatch(held.manifest.inputs, inputs, 'holdout inputs changed');
    assertMatch(original, await pinned(repo, original, deps), 'holdout pins changed');
  });
  if (stage === 'holdout') {
    if (options.candidate) need(commitFor(options.candidate) === original.arms.candidate.commit, 'cannot change the sealed candidate');
    return { stage, sha256: held.sha256, candidateCommit: original.arms.candidate.commit };
  }
  let pins = original, prior = null;
  if (revision) {
    prior = checkPrior(study, original, deps);
    const candidate = commitFor(options.candidate ?? 'HEAD');
    const dir = worktreeDirs(options.worktrees ?? path.dirname(original.arms.candidate.dir), { old: OLD_COMMIT, candidate }).candidate;
    pins = await pinsFor(repo, { old: OLD_COMMIT, candidate }, { old: original.arms.old.dir, candidate: dir }, deps);
    checkRevisionPins(repo, original, pins);
  } else if (options.candidate) {
    need(commitFor(options.candidate) === original.arms.candidate.commit, 'development must use the candidate pinned at holdout seal');
  }
  const manifest = { schema: 1, study: STUDY_ID, stage, runnerCommit, revision: !!revision, prior, holdoutSha256: held.sha256, inputs, pins };
  if (!revision && exists(f)) await verify(() => assertMatch(readJson(f), manifest));
  else writeOnce(f, manifest);
  return { stage, revision: !!revision, sha256: sha(fileBytes(f)), candidateCommit: pins.arms.candidate.commit };
}

export async function sealStudy(options, deps = {}) {
  try { return await sealStudyInternal(options, deps); }
  catch (error) {
    throw new Error(sanitizePrivatePaths(error.message, [options?.finalRequests, FINAL_REQUESTS_DIR].filter(Boolean)), { cause: error });
  }
}

/** Opens a sealed dev input set. Final can reuse this guard to pin the winner and the original holdout. */
async function openSealedStudyInternal(options, deps = {}) {
  const { run, revision = false } = options, repo = repoOf(deps), study = runnerStudy(options.study, repo, deps.studyDir);
  const privatePaths = [options.finalRequests, FINAL_REQUESTS_DIR].filter(Boolean);
  const file = devSealFile(study, revision);
  assertRunning(study, run);
  need(exists(file), 'development is not sealed');
  const { bytes, manifest, manifestSha256 } = await verifySealed(study, () => {
    const bytes = fileBytes(file), manifest = parseJson(bytes);
    need(manifest.study === STUDY_ID && manifest.stage === 'dev' && manifest.schema === 1 && manifest.revision === revision &&
      manifest.pins?.arms?.old?.commit === OLD_COMMIT && manifest.runnerCommit === readHoldout(study).manifest.runnerCommit,
      'invalid development seal');
    return { bytes, manifest, manifestSha256: sha(bytes) };
  }, privatePaths);
  const input = await verifySealed(study, deps.studyInputs ?? studyInputs, privatePaths);
  checkRecordNames(input);
  const externalRequests = finalDirectory(repo, options, input, deps);
  if (!privatePaths.includes(externalRequests)) privatePaths.push(externalRequests);
  async function guard() {
    assertRunning(study, run);
    return verifySealed(study, async () => {
      need(fileBytes(file).equals(bytes), 'dev seal changed');
      const held = readHoldout(study);
      need(held.sha256 === manifest.holdoutSha256, 'holdout seal changed');
      (deps.committedHoldout ?? committedHoldout)(repo, study, held.bytes);
      if (!revision) assertMatch(held.manifest.pins, manifest.pins, 'development pins differ from the committed holdout');
      const finalRequests = finalDirectory(repo, options, input, deps);
      need(path.relative(externalRequests, finalRequests) === '', 'private final requests directory was redirected');
      const now = await snapshot(study, finalRequests, input, deps);
      assertMatch(held.manifest.inputs, now.manifest, 'holdout inputs changed');
      assertMatch(manifest.inputs, now.manifest);
      assertMatch(manifest.pins, await pinned(repo, manifest.pins, deps), 'sealed worktree or host changed');
      assertRunning(study, run);
      return now;
    }, privatePaths);
  }
  const { devRequests } = await guard();
  if (revision) await verifySealed(study, () => {
    const { pins: original } = readHoldout(study).manifest;
    checkRevisionPins(repo, original, manifest.pins);
    assertMatch(manifest.prior, checkPrior(study, original, deps), 'prior development gate changed');
  }, privatePaths);
  return { ...input, finalRequests: externalRequests, devRequests, manifest, manifestSha256, guard,
    requestFile: (split, id) => requestFile(study, split, id, externalRequests) };
}

export async function openSealedStudy(options, deps = {}) {
  try { return await openSealedStudyInternal(options, deps); }
  catch (error) {
    throw new Error(sanitizePrivatePaths(error.message, [options?.finalRequests, FINAL_REQUESTS_DIR].filter(Boolean)), { cause: error });
  }
}
