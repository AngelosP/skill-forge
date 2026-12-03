import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import * as custody from '../execute-study.mjs';
import { brief, describeDraft } from '../head-to-head/authoring.mjs';
import { collectTrigger, seedOrder, seededShuffle, triggerArgs, triggerPreviewProblems, unscoredStop } from '../head-to-head/operator-study.mjs';
import { unitSeed, writeSuite } from '../head-to-head/run-trigger.mjs';
import { ARMS, DEV, FINAL, MODEL, REPO, RESERVE, STUDY_ID, USD_PER_CREDIT, assertRunning, disjoint, exists, fileBytes, json,
  need, parseJson, readJson, realPathAllowMissing, recordStop, sha, sha256, writeOnce } from './run-config.mjs';
import { unitId } from './gate.mjs';
import { openLedger, withRunLock } from './ledger.mjs';
import { GuardFailure, NOT_STARTED, NOT_STARTED_REASON, launchUntilStarted, neverStartedDraft } from './preflight-retry.mjs';
import { assertPrivateFinalRequests, checkRecordNames, devBindingFile, openSealedStudy, studyInputs } from './seal.mjs';
import { sanitizePrivatePaths } from './private-storage.mjs';
import { loadArm } from './worktrees.mjs';

const round = value => Math.round(value * 1e6) / 1e6;
export const unitDir = (run, unit) => path.join(run, 'units', ...unit.split(':'));
const reserveFor = unit => RESERVE[unit.split(':')[0]];
const trialUnit = unit => /^(correct|trigger):/.test(unit);
const briefBytes = task => Buffer.from(brief(task), 'utf8');

export function planDev(tasks, requests, seed) {
  const byId = new Map(tasks.map(t => [t.id, t]));
  return seedOrder(seed, [...byId.keys()]).map(id => {
    const arms = seedOrder(`${seed}\0${id}\0arms`, ARMS);
    const drafts = Array.from({ length: DEV.drafts }, (_, i) => arms.map(arm => ({ arm, draft: i + 1 }))).flat();
    const questions = seededShuffle(requests.get(id), `${seed}\0${id}\0requests`);
    return { task: id, briefSha256: sha(briefBytes(byId.get(id))), drafts, requests: questions,
      order: [...drafts.map(d => unitId('draft', id, d.arm, d.draft)), ...drafts.map(d => unitId('correct', id, d.arm, d.draft)),
        ...questions.flatMap(q => drafts.map(d => unitId('trigger', id, d.arm, d.draft, q.id)))] };
  });
}

export function devPreview(maxUsd) {
  const drafts = DEV.tasks * ARMS.length * DEV.drafts;
  const sessions = { draft: drafts, correct: drafts, trigger: drafts * (DEV.positives + DEV.nearMisses) };
  const nominalReservationUsd = round(Object.entries(sessions).reduce((sum, [kind, n]) => sum + n * RESERVE[kind], 0));
  return { stage: 'dev', dryRun: true, models: MODEL, sessions, reservePerSessionUsd: RESERVE, nominalReservationUsd, maxUsd };
}

export function stageBytes(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!exists(file)) fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600, flush: true });
  need(fileBytes(file).equals(bytes), `custody: staged file changed: ${file}`);
}
function stageBrief(run, task, digest) {
  const bytes = briefBytes(task);
  need(sha(bytes) === digest, `custody: expected brief changed for ${task.id}`);
  const file = path.join(run, 'briefs', `${task.id}.txt`);
  stageBytes(file, bytes);
  return file;
}
export function launchJson(launch, args, dir) {
  const r = launch(args, dir);
  need(!r.error && !r.signal && Number.isInteger(r.status), 'launcher closure uncertain');
  let data = null;
  try { data = JSON.parse(r.stdout); } catch { /* collector marks it unscored */ }
  return { code: r.status, data, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
function runTool(ctx, args, dir, paths) {
  return launchUntilStarted(ctx, { dir, ...paths }, () => {
    const r = launchJson(ctx.executor.launch, args, dir);
    ctx.io.put(path.join(dir, 'stdout.txt'), r.stdout);
    ctx.io.put(path.join(dir, 'stderr.txt'), r.stderr);
    return r;
  });
}
const savedText = file => exists(file) ? fs.readFileSync(file, 'utf8') : null;
const badPreview = (preview, problems) => ({ started: false, scored: false, outcome: preview.code === 3 ? 'invalid' : 'preview-mismatch',
  reason: preview.code === 3 ? 'Skillforge rejected the draft' : problems.join(', '),
  ...(preview.code === 3 ? { rejection: preview.stderr.slice(-2000) } : { breach: 'preview differs from the plan' }) });
function noPreviewWrites(out, sandbox) {
  need(!exists(out) && !exists(sandbox), 'unexpected preview output');
}

export function assertFrozen(io, draft) {
  const dirs = [], files = io.inventory(draft.frozen, dirs);
  need(sha256(draft.candidateDigest) && io.treeDigest(files) === draft.candidateDigest &&
    (!draft.directories || equal(dirs, draft.directories)), 'custody: draft tree differs from its frozen receipt');
}

/** A single draft, with the template checked by the authoring module imported from this arm. */
export async function createDraft(ctx, { unit, task, arm, briefSha256 }) {
  const file = stageBrief(ctx.run, task, briefSha256), bytes = fileBytes(file);
  need(sha(bytes) === briefSha256, `custody: brief bytes differ for ${task.id} ${arm}`);
  const dir = unitDir(ctx.run, unit), workspace = path.join(dir, 'workspace'), frozenParent = path.join(dir, 'frozen');
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const c = { block: unit, task: task.id, prompt: new TextDecoder('utf-8', { fatal: true }).decode(bytes), dir,
    authored: path.join(workspace, task.id), recordDir: path.join(dir, 'record'), sandbox: path.join(dir, 'sandbox'),
    frozenParent, frozen: path.join(frozenParent, task.id) };
  const tool = ctx.arms[arm];
  const { result: draft, attempts, started } = await launchUntilStarted(ctx,
    { dir, missing: [c.authored, c.frozen], emptyOrMissing: [c.sandbox, c.recordDir] }, async () => {
      const launched = await tool.runSkillforgeDraft({ io: ctx.io, launch: tool.launch, c, model: MODEL.author });
      return { ...launched, code: launched.exitCode, stdout: savedText(path.join(dir, 'stdout.txt')),
        stderr: savedText(path.join(dir, 'stderr.txt')) };
    });
  if (!started) return { outcome: NOT_STARTED, reason: NOT_STARTED_REASON, briefSha256, observedModel: null,
    exitCode: draft.exitCode, elapsedMs: draft.wallMs ?? null, costUsd: null, attempts };
  const { row, observedModel, exitCode, wallMs } = draft;
  let { outcome, reason } = tool.skillforgeOutcome(row);
  if (outcome === 'frozen' && observedModel !== MODEL.author) { outcome = 'lost'; reason = 'wrong-model'; }
  if (outcome === 'unknown' || outcome === 'failed') outcome = row.reason === 'invalid-draft' ? 'invalid' :
    /no-skill-md|missing-folder/.test(row.reason ?? '') ? 'never-written' : 'lost';
  const result = { outcome, reason, briefSha256, observedModel: observedModel ?? null, exitCode,
    elapsedMs: row.elapsedMs ?? wallMs, costUsd: row.costCredits == null ? null : row.costCredits * USD_PER_CREDIT, attempts,
    ...(outcome === 'breach' || row.reason === 'description-mangled' ? { breach: reason } : {}) };
  if (outcome !== 'frozen') return result;
  const artifact = { frozen: c.frozen, candidateDigest: row.candidateDigest, directories: row.directories };
  assertFrozen(ctx.io, artifact);
  return { ...result, ...artifact, contents: describeDraft(task.id, row.files, ctx.io.bytes(path.join(c.frozen, 'SKILL.md')).toString('utf8')) };
}

/** Runs one correctness session, grading its own case rather than a paraphrase from the request bank. */
export async function runCorrectness(ctx, { unit, task, kase, draft, seed, label, withControl = false }) {
  assertFrozen(ctx.io, draft);
  const io = ctx.io, dir = unitDir(ctx.run, unit), fixture = Buffer.from(kase.fixture);
  const expectedArms = withControl ? ['with_skill', 'without_skill'] : ['with_skill'];
  stageBytes(path.join(dir, 'fixture', 'input.json'), fixture);
  const suiteFile = path.join(dir, 'suite.json');
  stageBytes(suiteFile, Buffer.from(json(ctx.executor.suiteFor(task, draft.contents?.name ?? task, kase.prompt, kase.outputs))));
  const c = { unit, task, draft: label, model: MODEL.executor, withControl, repeats: 1, concurrency: 1, sessions: expectedArms.length,
    frozen: draft.frozen, suiteFile, out: path.join(dir, 'runs'), sandbox: path.join(dir, 'sandbox'), evalSeed: unitSeed(seed, unit),
    candidateDigest: draft.candidateDigest, fixture, outputs: kase.outputs, promptSha256: sha(kase.prompt), fixtureSha256: sha(fixture) };
  const { evalArgs, evalPreviewProblems, collectExecution } = ctx.executor;
  const preview = launchJson(ctx.executor.launch, evalArgs(c, true), dir), problems = evalPreviewProblems(c, preview);
  noPreviewWrites(c.out, c.sandbox);
  if (problems.length) return badPreview(preview, problems);
  const { result: r, attempts, started } = await runTool(ctx, evalArgs(c, false), dir, { missing: [c.out], emptyOrMissing: [c.sandbox] });
  if (!started) return { started: true, scored: false, correct: null, strict: null, reason: NOT_STARTED_REASON, breach: null,
    costUsd: null, exitCode: r.code, rows: expectedArms.map(arm => ({ unit, task, draft: arm === 'with_skill' ? label : 'control', arm,
      repeat: 1, status: 'unknown', reason: NOT_STARTED, dispatched: false })), manifest: null, attempts, candidateDigest: draft.candidateDigest };
  const { rows, manifest } = await collectExecution(io, c, r);
  const row = rows.find(row => row.arm === 'with_skill');
  const rowsComplete = rows.length === expectedArms.length &&
    expectedArms.every(arm => rows.filter(candidate => candidate.arm === arm).length === 1);
  const breach = rows.find(row => row.breach)?.breach ?? (manifest && !manifest.snapshotMatchesFrozen ? 'correctness snapshot differs from frozen draft' : null);
  const scored = rowsComplete && !breach && row?.status === 'graded' && typeof row.correct === 'boolean';
  const costRows = rows.filter(row => row.costUsd != null);
  return { started: true, scored, correct: scored ? row.correct : null, strict: scored ? row.strictPass : null,
    reason: breach ?? (!rowsComplete ? 'correctness collector omitted an expected arm' : row?.reason ?? null), breach,
    costUsd: rowsComplete && costRows.length === rows.length && rows.length ? costRows.reduce((sum, item) => sum + item.costUsd, 0) : null,
    exitCode: r.code, rows, manifest, attempts,
    candidateDigest: draft.candidateDigest };
}

/** One offered skill and one request, scored by the unchanged first-tool collector plus observed-model evidence. */
export async function runSkillChoice(ctx, { unit, task, fixture, draft, request }) {
  assertFrozen(ctx.io, draft);
  const io = ctx.io, dir = unitDir(ctx.run, unit), suiteDir = path.join(dir, 'suite');
  const { file } = writeSuite(task, [request], fixture, suiteDir, draft.contents?.name ?? task, 'Look-alikes study: request judged without seeing the skills.');
  const out = path.join(dir, 'runs'), sandbox = path.join(dir, 'sandbox');
  const args = dry => triggerArgs(draft.frozen, file, out, sandbox, 1, 1, dry);
  const preview = launchJson(ctx.executor.launch, args(true), dir);
  noPreviewWrites(out, sandbox);
  const problems = triggerPreviewProblems(preview, draft.frozen, out, [request], 1);
  if (problems.length) return badPreview(preview, problems);
  const { result: r, attempts, started } = await runTool(ctx, args(false), dir, { missing: [out], emptyOrMissing: [sandbox] });
  if (!started) return { started: true, scored: false, loaded: null, loadedAnyTime: null, observedModels: null, reason: NOT_STARTED_REASON,
    breach: null, costUsd: null, exitCode: r.code, request: request.id, attempts, candidateDigest: draft.candidateDigest };
  const collected = collectTrigger(io, out, draft.candidateDigest, [request]), trial = collected.trials[0];
  let record;
  if (collected.benchmark) {
    const file = path.join(collected.benchmark, 'cases', request.id, 'with_skill', 'trial-001', 'run.json');
    if (io.exists(file)) {
      try { record = io.read(file); } catch { /* not scored */ }
    }
  }
  const cleanup = record?.cleanup;
  const clean = Array.isArray(r.data?.leftovers) && r.data.leftovers.length === 0 &&
    (!io.exists(sandbox) || io.names(sandbox).length === 0) && (!record || (cleanup?.stopped === true &&
      cleanup.disconnected && cleanup.sessionDeleted && cleanup.sandboxRemoved && cleanup.errors?.length === 0));
  const breach = (collected.benchmark && !collected.custody ? 'trigger snapshot differs from frozen draft' : null) ??
    (clean ? null : 'trigger cleanup not proved') ??
    (record?.mediation?.unmediated?.outside > 0 ? 'trigger outside access' : null);
  const observedModels = record?.tokenUsage?.models ?? null;
  const actual = record?.model === MODEL.executor && equal(observedModels, [MODEL.executor]);
  const attested = actual && record.skillSha256 === draft.candidateDigest && record.promptSha256 === sha(request.prompt) &&
    record.status === 'completed' && ['invoked', 'not_invoked'].includes(record.activation?.firstToolVerdict?.verdict) &&
    (record.activation.firstToolVerdict.verdict === 'invoked') === trial?.loaded;
  const finished = r.data?.command === 'trigger test' && r.data.planned === 1 && r.data.recorded === 1 && r.data.aborted === false &&
    collected.benchmark && r.data.benchmarkId === path.basename(collected.benchmark);
  const scored = !breach && [0, 5].includes(r.code) && !!finished && collected.problems.length === 0 && trial?.valid === true && attested;
  return { started: true, scored, loaded: scored ? trial.loaded : null, loadedAnyTime: scored ? trial.loadedAnyTime : null,
    observedModels, reason: breach ?? (scored ? null : collected.problems[0] ?? trial?.invalidReasons?.[0] ?? 'unattributed trigger trial'),
    breach, costUsd: trial?.costUsd ?? null, exitCode: r.code, request: request.id, attempts, candidateDigest: draft.candidateDigest };
}

export function prepareRoot(run, io) {
  const root = io.local(path.resolve(run));
  const projected = realPathAllowMissing(root);
  need(disjoint(REPO, root) && disjoint(fs.realpathSync(REPO), projected), '--run must be outside the checkout');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  io.privateRoot(root);
  return fs.realpathSync(root);
}
function ensureJson(file, expected) {
  if (!exists(file)) writeOnce(file, expected);
  need(equal(readJson(file), expected), `custody: ${path.basename(file)} differs; use the original run and cap`);
}
export function checkBudget(maxUsd, stage) {
  const cap = stage === 'dev' ? DEV.maxUsd : FINAL.maxUsd;
  need(Number.isFinite(maxUsd) && maxUsd > 0 && maxUsd <= cap && Math.round(maxUsd * 1e6) > 0 && maxUsd === round(maxUsd),
    `--max-usd must be positive, at most $${cap}, with up to 6 decimal places`);
}

/** Shared private run context and per-session guard; the final stage adds its own plan and verdict. */
export async function withSealedRun(options, deps, fn) {
  need(options.authorizeAiUse === true, 'refused: paid sessions require --authorize-ai-use');
  checkBudget(options.maxUsd, options.stage);
  assertRunning(options.study, options.run);
  const io = deps.io ?? custody, sealed = await (deps.openSealedStudy ?? openSealedStudy)(options, deps);
  const run = (deps.prepareRoot ?? prepareRoot)(options.run, io);
  for (const arm of ARMS) need(disjoint(run, sealed.manifest.pins.arms[arm].dir), 'run and worktree folders overlap');
  return withRunLock(run, async () => {
    const arms = Object.fromEntries(await Promise.all(ARMS.map(async arm => [arm, await (deps.loadArm ?? loadArm)(sealed.manifest.pins.arms[arm])])));
    const ledger = openLedger(run, options.maxUsd);
    const ctx = { ...sealed, run, io, arms, executor: arms.candidate, ledger, ...(deps.sleep ? { sleep: deps.sleep } : {}),
      stop: (reason, kind) => ({ ...recordStop(run, sanitizePrivatePaths(reason,
        [sealed.finalRequests, options.finalRequests].filter(Boolean)), kind), spentUsd: ledger.spent() }),
      bind: doc => ensureJson(path.join(run, 'run.json'), { study: STUDY_ID, manifestSha256: sealed.manifestSha256,
        ...(sealed.manifest.runnerCommit ? { runnerCommit: sealed.manifest.runnerCommit } : {}),
        candidateCommit: sealed.manifest.pins.arms.candidate.commit, maxUsd: options.maxUsd, revision: !!options.revision,
        stage: options.stage, ...(options.developmentBinding ? { development: options.developmentBinding } : {}), ...doc }) };
    return fn(ctx);
  });
}

export async function runDev(options, deps = {}) {
  assertRunning(options.study, options.run);
  checkBudget(options.maxUsd, 'dev');
  if (options.dryRun) {
    if (options.finalRequests) assertPrivateFinalRequests(options.finalRequests, [deps.repo ?? REPO]);
    checkRecordNames(await (deps.studyInputs ?? studyInputs)());
    return devPreview(options.maxUsd);
  }
  return withSealedRun({ ...options, stage: 'dev' }, deps, async ctx => {
    const { run, ledger, io, devSeed } = ctx, plan = planDev(ctx.tasks, ctx.devRequests, devSeed);
    const taskDefs = new Map(ctx.tasks.map(t => [t.id, t])), units = new Set(plan.flatMap(task => task.order));
    if (options.revision) {
      const initialRun = readJson(devBindingFile(options.study)).run;
      need(path.relative(fs.realpathSync(initialRun), fs.realpathSync(run)) !== '', 'the revision needs a different run folder from the initial run');
    }
    ctx.bind({ tasks: plan });
    ensureJson(devBindingFile(options.study, !!options.revision), { run, manifestSha256: ctx.manifestSha256 });
    need(ledger.units().every(unit => units.has(unit)), 'ledger has units outside this plan');
    const flags = [];
    for (const { unit, receipt } of ledger.history()) {
      if (receipt?.breach) return ctx.stop(`breach in ${unit}: ${receipt.breach}`, 'custody');
      if ((trialUnit(unit) && receipt?.started) || neverStartedDraft(unit, receipt)) flags.push(receipt.scored === true);
      if (unit.startsWith('draft:') && receipt?.outcome === 'frozen') {
        try { assertFrozen(io, receipt); } catch (e) { return ctx.stop(`${unit}: ${e.message}`, 'custody'); }
      }
    }
    if (ledger.spent() > options.maxUsd) return ctx.stop(`spend ceiling: reported cost overran the cap ($${ledger.spent()})`, 'budget');
    const initialHalt = unscoredStop(flags);
    if (initialHalt) return ctx.stop(initialHalt, 'unscored');
    for (const t of plan) {
      const task = taskDefs.get(t.task), kase = ctx.makeCase(task, devSeed);
      const byRequest = new Map(t.requests.map(q => [q.id, q]));
      for (const unit of t.order) {
        if (ledger.receipt(unit)) continue;
        const [kind, id, arm, draftNo, requestId] = unit.split(':');
        const draft = ledger.receipt(unitId('draft', id, arm, draftNo));
        if (kind !== 'draft' && draft?.outcome !== 'frozen') continue;
        await ctx.guard();
        let receipt;
        try {
          receipt = await ledger.run({ unit, reserveUsd: reserveFor(unit) }, () => {
            if (kind === 'draft') return createDraft(ctx, { unit, task, arm, briefSha256: t.briefSha256 });
            if (kind === 'correct') return runCorrectness(ctx, { unit, task: id, kase, draft, seed: devSeed, label: `${arm}-${draftNo}` });
            return runSkillChoice(ctx, { unit, task: id, draft, request: byRequest.get(requestId), fixture: Buffer.from(kase.fixture) });
          });
        } catch (e) {
          if (e instanceof GuardFailure) {
            await ledger.run({ unit, reserveUsd: reserveFor(unit) }, () => { throw new Error('an interrupted unit must not be launched again'); });
            throw e.cause;
          }
          if (/^custody: |^unexpected preview output|^launcher closure uncertain/.test(e.message)) return ctx.stop(`${unit}: ${e.message}`, 'custody');
          throw e;
        }
        if (!receipt) return ctx.stop(`spend ceiling: $${ledger.spent()} charged; ${unit} reserves $${reserveFor(unit)}`, 'budget');
        if (receipt.breach) return ctx.stop(`breach in ${unit}: ${receipt.breach}`, 'custody');
        if (ledger.spent() > options.maxUsd) return ctx.stop(`spend ceiling: reported cost overran the cap ($${ledger.spent()})`, 'budget');
        if ((trialUnit(unit) && receipt.started) || neverStartedDraft(unit, receipt)) {
          flags.push(receipt.scored === true);
          const halt = unscoredStop(flags);
          if (halt) return ctx.stop(halt, 'unscored');
        }
      }
    }
    return { done: true, spentUsd: ledger.spent(), startedTrials: flags.length, scoredTrials: flags.filter(Boolean).length };
  });
}
