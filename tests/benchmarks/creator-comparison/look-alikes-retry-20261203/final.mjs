import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { brief, describeDraft } from '../head-to-head/authoring.mjs';
import { analyse } from '../head-to-head/operator-analysis.mjs';
import { seedOrder, seededShuffle, unscoredStop } from '../head-to-head/operator-study.mjs';
import { loadRequests } from '../head-to-head/run-trigger.mjs';
import { FINAL, MODEL, RESERVE, STUDY_ID, exists, fileBytes, json,
  need, parseJson, readJson, sha, sha256, writeOnce } from './run-config.mjs';
import { gateFromRun } from './gate.mjs';
import { ledgerFile } from './ledger.mjs';
import { checkBudget, createDraft, runCorrectness, runSkillChoice, unitDir, withSealedRun } from './dev.mjs';
import { GuardFailure, NOT_STARTED, NOT_STARTED_REASON, neverStartedDraft } from './preflight-retry.mjs';
import { devBindingFile, devSealFile, openSealedStudy } from './seal.mjs';
import { frozenDraftDir } from './import.mjs';
import { idealSkillDir } from './seal.mjs';
import { sanitizePrivatePaths } from './private-storage.mjs';

const round = value => Math.round(value * 1e6) / 1e6;
const pathSha = value => sha(Buffer.from(path.resolve(value)));

export function finalPreview(maxUsd = FINAL.maxUsd, development = null) {
  const sessions = Object.freeze({ candidateDrafts: FINAL.tasks * FINAL.drafts, correctness: FINAL.tasks * (FINAL.drafts * 2 + 2),
    skillChoice: FINAL.tasks * FINAL.drafts * 2 * (FINAL.positives + FINAL.nearMisses),
    calibration: FINAL.tasks * FINAL.drafts * (FINAL.positives + FINAL.nearMisses) });
  const reservationUsd = {
    candidateDrafts: sessions.candidateDrafts * RESERVE.draft,
    correctness: sessions.correctness * RESERVE.correct,
    skillChoice: sessions.skillChoice * RESERVE.trigger,
    calibration: sessions.calibration * RESERVE.trigger,
  };
  for (const key of Object.keys(reservationUsd)) reservationUsd[key] = round(reservationUsd[key]);
  return { stage: 'final', dryRun: true, study: STUDY_ID, models: MODEL, sessions,
    reservationUsd, nominalReservationUsd: round(Object.values(reservationUsd).reduce((a, b) => a + b, 0)),
    maxUsd, capSemantics: 'Sequential reservation ceiling: reservations settle at reported cost. A session may exceed its reservation or the remaining cap; stop immediately on an over-cap settlement, but that charge cannot be prevented or bounded here.',
    ...(development ? { development } : {}) };
}

function finalUnit(kind, task, creator, draft, request) {
  return [kind, task, creator, draft, ...(request ? [request] : [])].join(':');
}
const requestOrder = (requests, seed, id) => seededShuffle(requests, `${seed}\0${id}\0requests`);

export function planFinal(tasks, requestsByTask, seed, ids = FINAL.tasks === tasks.length ? tasks.map(t => t.id) : []) {
  need(tasks.length === FINAL.tasks && ids.length === FINAL.tasks && new Set(ids).size === FINAL.tasks, 'final plan needs the 32 sealed task ids');
  const byId = new Map(tasks.map(task => [task.id, task]));
  need(ids.every(id => byId.has(id) && requestsByTask.has(id)), 'final plan task or request set differs');
  const taskOrder = seedOrder(seed, ids);
  const taskPlans = taskOrder.map(id => {
    const requests = requestOrder(requestsByTask.get(id), seed, id);
    need(requests.length === FINAL.positives + FINAL.nearMisses, `wrong final request count for ${id}`);
    const candidateDrafts = Array.from({ length: FINAL.drafts }, (_, i) => ({ creator: 'skillforge', draft: i + 1 }));
    const archivedDrafts = Array.from({ length: FINAL.drafts }, (_, i) => ({ creator: 'anthropic', draft: i + 1 }));
    const creatorOrder = seedOrder(`${seed}\0${id}\0creators`, ['skillforge', 'anthropic']);
    const primaryDrafts = Array.from({ length: FINAL.drafts }, (_, i) =>
      creatorOrder.map(creator => ({ creator, draft: i + 1 }))).flat();
    const draftOrder = candidateDrafts.map(d => finalUnit('draft', id, d.creator, d.draft));
    const correctnessOrder = [...primaryDrafts.map(d => finalUnit('correct', id, d.creator, d.draft)),
      finalUnit('control', id, 'ideal', 1)];
    const triggerOrder = requests.flatMap(request => primaryDrafts.map(d => finalUnit('trigger', id, d.creator, d.draft, request.id)));
    return { task: id, candidateDrafts, archivedDrafts, primaryDrafts, requests, draftOrder, correctnessOrder, triggerOrder };
  });
  const calibration = taskPlans.flatMap(({ task, requests }) => Array.from({ length: FINAL.drafts }, (_, i) =>
    requests.map(request => finalUnit('calibration', task, 'skillforge', i + 1, request.id))).flat());
  return { seed, taskOrder, tasks: taskPlans, calibration,
    order: [...taskPlans.flatMap(task => task.draftOrder), ...taskPlans.flatMap(task => task.correctnessOrder),
      ...taskPlans.flatMap(task => task.triggerOrder), ...calibration] };
}

export function approveDevelopment({ study, devRun, revision = false }, deps = {}) {
  const root = fs.realpathSync(devRun);
  const binding = readJson((deps.devBindingFile ?? devBindingFile)(study, revision));
  need(fs.realpathSync(binding.run) === root, 'selected development run differs from its sealed binding');
  const sealFile = (deps.devSealFile ?? devSealFile)(study, revision), sealBytes = fileBytes(sealFile);
  const manifestSha256 = sha(sealBytes), seal = parseJson(sealBytes);
  need(binding.manifestSha256 === manifestSha256 && seal.stage === 'dev' && seal.study === STUDY_ID && seal.revision === revision,
    'selected development seal does not match its run binding');
  const gate = (deps.gateFromRun ?? gateFromRun)(root);
  need(exists(path.join(root, 'gate.json')), 'development gate has not been explicitly written');
  const gateBytes = fileBytes(path.join(root, 'gate.json'));
  need(equal(parseJson(gateBytes), gate), 'development gate receipt differs from the current ledger');
  need(gate.manifestSha256 === manifestSha256 && gate.candidateCommit === seal.pins.arms.candidate.commit &&
    gate.revision === revision, 'development gate does not match the selected seal and candidate pin');
  need(revision ? gate.decision === 'ADVANCE' : ['ADVANCE', 'INCONCLUSIVE'].includes(gate.decision),
    'development gate does not approve a final comparison');
  const run = readJson(path.join(root, 'run.json'));
  need(run.stage === 'dev' && run.runnerCommit === seal.runnerCommit && /^[a-f0-9]{40}$/.test(seal.runnerCommit) &&
    run.candidateCommit === gate.candidateCommit && run.revision === revision &&
    sha256(run.manifestSha256) && run.manifestSha256 === manifestSha256,
    'development run binding differs from the selected gate');
  return Object.freeze({ devRun: root, revision, runnerCommit: seal.runnerCommit, devSealSha256: manifestSha256, gateSha256: sha(gateBytes),
    decision: gate.decision, candidateCommit: gate.candidateCommit });
}

function sameSelection(a, b) { return equal(a, b); }
export function recheckDevelopmentSelection(options, approved, deps = {}) {
  const current = approveDevelopment(options, deps);
  need(sameSelection(current, approved), 'selected development gate, seal or candidate pin changed');
  return current;
}
function archivedDraft(study, id, creator, number, io) {
  const frozen = frozenDraftDir(study, id, creator, number), directories = [], files = io.inventory(frozen, directories);
  const candidateDigest = io.treeDigest(files);
  return { outcome: 'frozen', frozen, candidateDigest, directories,
    contents: describeDraft(id, files, io.bytes(path.join(frozen, 'SKILL.md')).toString('utf8')) };
}
function idealDraft(id, io) {
  const frozen = idealSkillDir(id), directories = [], files = io.inventory(frozen, directories);
  return { outcome: 'frozen', frozen, candidateDigest: io.treeDigest(files), directories,
    contents: describeDraft(id, files, io.bytes(path.join(frozen, 'SKILL.md')).toString('utf8')) };
}
export function reserveFor(unit) {
  if (unit.startsWith('draft:')) return RESERVE.draft;
  if (unit.startsWith('control:')) return 2 * RESERVE.correct;
  if (unit.startsWith('correct:')) return RESERVE.correct;
  if (unit.startsWith('trigger:') || unit.startsWith('calibration:')) return RESERVE.trigger;
  throw new Error(`unknown final unit: ${unit}`);
}
function skippedFile(run, unit) { return path.join(unitDir(run, unit), 'skipped.json'); }
function markSkipped(run, unit, reason) {
  const file = skippedFile(run, unit), value = { unit, status: 'not-applicable', reason };
  if (!exists(file)) writeOnce(file, value);
  need(equal(readJson(file), value), `custody: skipped unit changed: ${unit}`);
}
function unitDone(ctx, unit) { return !!ctx.ledger.receipt(unit) || exists(skippedFile(ctx.run, unit)); }
function requestById(plan) { return new Map(plan.requests.map(request => [request.id, request])); }
function trialUnit(unit) { return /^(correct|control|trigger|calibration):/.test(unit); }
export function settlementStopReason(ledger, capUsd, unit) {
  const spentUsd = ledger.spent();
  return spentUsd > capUsd ? `spend ceiling exceeded after settlement of ${unit} ($${spentUsd})` : null;
}

export function countScoredTrial(receipt, flags) {
  if (receipt?.rows) flags.push(...receipt.rows.map(row => row.status === 'graded'));
  else if (receipt?.started === true || receipt?.outcome === NOT_STARTED) flags.push(receipt.scored === true);
}
function artifactsFromPlan(ctx, taskPlan, task, receipts) {
  return [...taskPlan.candidateDrafts, ...taskPlan.archivedDrafts].map(({ creator, draft }) => {
    const ledgerName = creator === 'skillforge' ? `draft:${task}:${creator}:${draft}` : null;
    const produced = ledgerName ? receipts.get(ledgerName) : archivedDraft(ctx.studyDir, task, 'anthropic', draft, ctx.io);
    const outcome = produced?.outcome ?? 'missing';
    const correctness = receipts.get(finalUnit('correct', task, creator, draft));
    const triggers = taskPlan.requests.map(request => receipts.get(finalUnit('trigger', task, creator, draft, request.id)));
    const count = kind => {
      const selected = taskPlan.requests.filter(request => request.kind === kind);
      const rows = selected.map(request => ({ id: request.id, prompt: request.prompt,
        loaded: receipts.get(finalUnit('trigger', task, creator, draft, request.id))?.scored === true
          ? receipts.get(finalUnit('trigger', task, creator, draft, request.id)).loaded : null,
        anyTime: receipts.get(finalUnit('trigger', task, creator, draft, request.id))?.scored === true
          ? receipts.get(finalUnit('trigger', task, creator, draft, request.id)).loadedAnyTime : null }));
      return { scored: rows.filter(row => typeof row.loaded === 'boolean').length, loaded: rows.filter(row => row.loaded === true).length,
        anyTime: rows.filter(row => row.anyTime === true).length };
    };
    const mappedOutcome = outcome === 'frozen' ? 'frozen' : ['lost', 'invalid', 'never-written', 'skipped', 'interrupted', 'missing', NOT_STARTED].includes(outcome) ? outcome : 'lost';
    return { creator, draft, outcome: mappedOutcome, reason: produced?.reason ?? null,
      ...(mappedOutcome === 'frozen' ? { trigger: { positives: count('positive'), nearMisses: count('near-miss') },
        correctness: { scored: correctness?.scored === true ? 1 : 0,
          correct: correctness?.scored === true && correctness.correct ? 1 : 0,
          strict: correctness?.scored === true && correctness.strict ? 1 : 0 } } : {}) };
  });
}

export function analysisInput(ctx, plan, receipts) {
  const tasks = plan.tasks.map(taskPlan => {
    const task = taskPlan.task, controls = receipts.get(finalUnit('control', task, 'ideal', 1));
    const ideal = controls?.rows?.find(row => row.arm === 'with_skill');
    const control = controls?.rows?.find(row => row.arm === 'without_skill');
    return { task, drafts: artifactsFromPlan(ctx, taskPlan, task, receipts),
      ideal: ideal ? { scored: ideal.status === 'graded' ? 1 : 0, correct: ideal.correct === true ? 1 : 0,
        strict: ideal.strictPass === true ? 1 : 0 } : null,
      control: control ? { scored: control.status === 'graded' ? 1 : 0, correct: control.correct === true ? 1 : 0,
        strict: control.strictPass === true ? 1 : 0 } : null };
  });
  return tasks;
}

export function finalAnalysis(ctx, plan, receipts) {
  return analyse(analysisInput(ctx, plan, receipts));
}

function receiptMap(ledger) { return new Map(ledger.history().filter(row => row.receipt).map(row => [row.unit, row.receipt])); }
function allUnitsDone(ctx, plan) { return plan.order.every(unit => unitDone(ctx, unit)); }
function sanitizeResult(value, paths) {
  if (typeof value === 'string') return sanitizePrivatePaths(value, paths);
  if (Array.isArray(value)) return value.map(item => sanitizeResult(item, paths));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [sanitizePrivatePaths(key, paths), sanitizeResult(item, paths)]));
  }
  return value;
}
function writeFinalResult(run, result, privatePaths = []) {
  const safe = sanitizeResult(result, privatePaths);
  fs.writeFileSync(path.join(run, 'final-result.json'), json(safe), { mode: 0o600, flush: true });
  return safe;
}
// A trial whose every launch stopped at pre-flight counts towards the unscored stops, but is not reported as started.
export function calibrationSummary(plan, receipts) {
  const entries = plan.calibration.map(unit => receipts.get(unit)).filter(Boolean);
  const trials = entries.length, neverStarted = receipt => receipt.reason === NOT_STARTED_REASON;
  return { excludedFromVerdict: true, plannedTrials: FINAL.tasks * FINAL.drafts * (FINAL.positives + FINAL.nearMisses),
    startedTrials: entries.filter(receipt => receipt.started === true && !neverStarted(receipt)).length,
    notStartedTrials: entries.filter(neverStarted).length,
    scoredTrials: entries.filter(receipt => receipt.scored === true).length,
    loaded: entries.filter(receipt => receipt.scored === true && receipt.loaded === true).length,
    loadedAnyTime: entries.filter(receipt => receipt.scored === true && receipt.loadedAnyTime === true).length,
    recordedUnits: trials };
}

export async function runFinal(options, deps = {}) {
  need(options.study && options.run && options.devRun, '--study, --run and --dev-run are required');
  checkBudget(options.maxUsd, 'final');
  if (options.dryRun) return finalPreview(options.maxUsd, approveDevelopment(options, deps));
  need(options.authorizeAiUse === true, 'refused: paid sessions require --authorize-ai-use');
  const approved = approveDevelopment(options, deps);
  const open = deps.openSealedStudy ?? openSealedStudy;
  const selectedOpen = async (request, moreDeps) => {
    const sealed = await open({ ...request, revision: approved.revision }, moreDeps);
    need(sealed.manifest.pins.arms.candidate.commit === approved.candidateCommit, 'selected development revision is not the final candidate pin');
    const guard = sealed.guard;
    sealed.guard = async () => {
      const result = await guard();
      recheckDevelopmentSelection(options, approved, deps);
      return result;
    };
    sealed.studyDir = options.study;
    return sealed;
  };
  const runOptions = { ...options, stage: 'final', revision: approved.revision, developmentBinding: approved };
  const runWithSeal = deps.withSealedRun ?? withSealedRun;
  return runWithSeal(runOptions, { ...deps, openSealedStudy: selectedOpen }, async ctx => {
    const { TASKS, makeCase } = await import('../head-to-head/tasks-study.mjs');
    const { STUDY_SEED, FINAL_TASK_IDS } = await import('./study.mjs');
    const allTasks = new Map(TASKS.map(task => [task.id, task]));
    const finalTasks = FINAL_TASK_IDS.map(id => allTasks.get(id));
    need(finalTasks.every(Boolean), 'a sealed final task is missing from the task source');
    const requestsByTask = new Map(FINAL_TASK_IDS.map(id => [id, loadRequests(parseJson(fileBytes(ctx.requestFile('final', id))), id, FINAL)]));
    const plan = planFinal(finalTasks, requestsByTask, STUDY_SEED, FINAL_TASK_IDS);
    const taskById = new Map(finalTasks.map(task => [task.id, task]));
    const cases = new Map(finalTasks.map(task => [task.id, makeCase(task, STUDY_SEED)]));
    const units = new Set(plan.order);
    ctx.bind({ plan: { tasks: plan.taskOrder, sessions: finalPreview(options.maxUsd).sessions, orderSha256: sha(Buffer.from(plan.order.join('\n'))) },
      development: approved, privatePathBindingSha256: pathSha(ctx.finalRequests) });
    writeOnce(path.join(ctx.run, 'plan.json'), { study: STUDY_ID, manifestSha256: ctx.manifestSha256,
      candidateCommit: approved.candidateCommit, development: approved, order: plan.order });
    need(ctx.ledger.units().every(unit => units.has(unit)), 'ledger has units outside the final plan');
    const flags = [];
    const privatePaths = [ctx.finalRequests, options.finalRequests].filter(Boolean);
    const stop = (reason, kind) => {
      const safeReason = sanitizePrivatePaths(reason, privatePaths);
      const result = ctx.stop(safeReason, kind);
      return writeFinalResult(ctx.run, { status: 'stopped', stopped: result.stopped, reason: result.stopped, kind,
        custody: { manifestSha256: ctx.manifestSha256, runnerCommit: approved.runnerCommit, candidateCommit: approved.candidateCommit, development: approved,
          privatePathBindingSha256: pathSha(ctx.finalRequests) }, spentUsd: ctx.ledger.spent() }, privatePaths);
    };
    for (const { unit, receipt } of ctx.ledger.history()) {
      if (receipt?.breach) return stop(`custody breach in ${unit}: ${receipt.breach}`, 'custody');
      if ((trialUnit(unit) && receipt?.started) || neverStartedDraft(unit, receipt)) countScoredTrial(receipt, flags);
      if (receipt?.outcome === 'frozen') {
        try { ctx.io.treeDigest(ctx.io.inventory(receipt.frozen)); need(receipt.candidateDigest, 'missing digest'); }
        catch (error) { return stop(`custody: ${unit}: ${error.message}`, 'custody'); }
      }
    }
    const initialHalt = unscoredStop(flags);
    if (initialHalt) return stop(initialHalt, 'unscored');
    if (ctx.ledger.spent() > options.maxUsd) return stop(`spend ceiling exceeded by settled charges ($${ctx.ledger.spent()})`, 'budget');
    if (allUnitsDone(ctx, plan)) {
      const receipts = receiptMap(ctx.ledger), analysis = finalAnalysis(ctx, plan, receipts);
      return writeFinalResult(ctx.run, { status: analysis.complete === FINAL.tasks ? 'complete' : 'incomplete',
        reason: analysis.complete === FINAL.tasks ? null : `${FINAL.tasks - analysis.complete} task(s) have incomplete trials`,
        custody: { manifestSha256: ctx.manifestSha256, runnerCommit: approved.runnerCommit, candidateCommit: approved.candidateCommit, development: approved,
          privatePathBindingSha256: pathSha(ctx.finalRequests) }, analysis, calibration: calibrationSummary(plan, receipts),
        spentUsd: ctx.ledger.spent(), ledger: path.basename(ledgerFile(ctx.run)) }, privatePaths);
    }
    let progressed = false;
    for (const unit of plan.order) {
      if (unitDone(ctx, unit)) continue;
      const parts = unit.split(':'), [kind, id, creator, draftNo, requestId] = parts;
      const task = taskById.get(id), taskPlan = plan.tasks.find(item => item.task === id), requests = requestById(taskPlan);
      const draft = kind === 'calibration' ? archivedDraft(ctx.studyDir, id, 'skillforge', Number(draftNo), ctx.io)
        : creator === 'skillforge' ? ctx.ledger.receipt(finalUnit('draft', id, creator, draftNo))
          : creator === 'anthropic' ? archivedDraft(ctx.studyDir, id, 'anthropic', Number(draftNo), ctx.io)
            : idealDraft(id, ctx.io);
      if (['correct', 'trigger', 'calibration'].includes(kind) && draft?.outcome !== 'frozen') {
        markSkipped(ctx.run, unit, `draft ${draft?.outcome ?? 'missing'}`);
        continue;
      }
      try { await ctx.guard(); }
      catch (error) { return stop(`custody verification failed before ${unit}: ${error.message}`, 'custody'); }
      let receipt;
      try {
        receipt = await ctx.ledger.run({ unit, reserveUsd: reserveFor(unit) }, async () => {
          if (kind === 'draft') {
            const result = await createDraft(ctx, { unit, task, arm: 'candidate', briefSha256: sha(Buffer.from(brief(task), 'utf8')) });
            return { ...result, label: `${creator}-${draftNo}` };
          }
          if (kind === 'correct') return runCorrectness(ctx, { unit, task: id, kase: cases.get(id), draft, seed: STUDY_SEED,
            label: `${creator}-${draftNo}` });
          if (kind === 'control') return runCorrectness(ctx, { unit, task: id, kase: cases.get(id), draft: idealDraft(id, ctx.io),
            seed: STUDY_SEED, label: 'ideal-1', withControl: true });
          const request = requests.get(requestId);
          if (kind === 'trigger') return runSkillChoice(ctx, { unit, task: id, fixture: Buffer.from(cases.get(id).fixture), draft, request });
          return runSkillChoice(ctx, { unit, task: id, fixture: Buffer.from(cases.get(id).fixture), draft, request });
        });
      } catch (error) {
        const pending = ctx.ledger.history().some(entry => entry.unit === unit && !entry.receipt);
        if (pending) {
          try {
            await ctx.ledger.run({ unit, reserveUsd: reserveFor(unit) }, () => {
              throw new Error('interrupted final unit must not be launched again');
            });
          } catch (settleError) {
            return stop(`final unit ${unit} failed and its interrupted reservation could not be settled: ${settleError.message}`, 'failure');
          }
        }
        if (error instanceof GuardFailure) return stop(`custody verification failed before ${unit}: ${error.message}`, 'custody');
        return stop(`final unit ${unit} failed before a durable result: ${error.message}`, 'failure');
      }
      if (!receipt) return stop(`spend ceiling: $${ctx.ledger.spent()} charged; ${unit} reserves $${reserveFor(unit)}`, 'budget');
      progressed = true;
      if (receipt.breach) return stop(`custody breach in ${unit}: ${receipt.breach}`, 'custody');
      const overCap = settlementStopReason(ctx.ledger, options.maxUsd, unit);
      if (overCap) return stop(overCap, 'budget');
      if ((trialUnit(unit) && receipt.started) || neverStartedDraft(unit, receipt)) {
        countScoredTrial(receipt, flags);
        const halt = unscoredStop(flags);
        if (halt) return stop(halt, 'unscored');
      }
    }
    if (!allUnitsDone(ctx, plan)) {
      return stop(progressed ? 'final execution ended with unrecorded planned units' : 'final execution made no progress; planned units remain', 'incomplete');
    }
    const receipts = receiptMap(ctx.ledger), analysis = finalAnalysis(ctx, plan, receipts);
    const result = { status: analysis.complete === FINAL.tasks ? 'complete' : 'incomplete',
      reason: analysis.complete === FINAL.tasks ? null : `${FINAL.tasks - analysis.complete} task(s) have incomplete trials`,
      custody: { manifestSha256: ctx.manifestSha256, runnerCommit: approved.runnerCommit, candidateCommit: approved.candidateCommit, development: approved,
        privatePathBindingSha256: pathSha(ctx.finalRequests) }, analysis, calibration: calibrationSummary(plan, receipts),
      spentUsd: ctx.ledger.spent(), ledger: path.basename(ledgerFile(ctx.run)) };
    return writeFinalResult(ctx.run, result, privatePaths);
  });
}
