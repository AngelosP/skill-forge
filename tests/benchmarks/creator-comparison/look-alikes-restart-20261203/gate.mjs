import fs from 'node:fs';
import path from 'node:path';
import { inventory, treeDigest } from '../execute-study.mjs';
import { ARMS, DEV, STUDY_ID, json, need, readJson, sha256, taskId } from './run-config.mjs';
import { openLedger } from './ledger.mjs';

const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
const loads = rows => rows.filter(r => r.loaded).length;
const scored = (rows, n) => Array.isArray(rows) && rows.length === n &&
  new Set(rows.map(r => r.id)).size === n && rows.every(r => typeof r.loaded === 'boolean');
const expectedDrafts = ARMS.flatMap(arm => [1, 2].map(draft => `${arm}-${draft}`));
const result = (decision, reason, stats = null, revisionEvidence = []) => ({ decision, reason, stats, revisionEvidence,
  revisionAllowed: decision === 'NOT ADVANCED' && new Set(revisionEvidence.map(r => r.task)).size >= 2 });

/** Each task has four drafts, each with matching/nearMisses [{id, prompt, loaded}] and a boolean correct result. */
export function evaluateGate(tasks) {
  const complete = tasks.length === DEV.tasks && new Set(tasks.map(t => t.task)).size === DEV.tasks && tasks.every(t => {
    const keys = new Set(t.drafts.map(d => `${d.arm}-${d.draft}`));
    if (t.drafts.length !== expectedDrafts.length || !expectedDrafts.every(k => keys.has(k))) return false;
    for (const [kind, n] of [['matching', DEV.positives], ['nearMisses', DEV.nearMisses]]) {
      if (!t.drafts.every(d => scored(d[kind], n))) return false;
      const ids = new Set(t.drafts[0][kind].map(r => r.id));
      if (!t.drafts.every(d => d[kind].every(r => ids.has(r.id)))) return false;
    }
    return t.drafts.every(d => d.outcome === 'frozen' && typeof d.correct === 'boolean');
  });
  if (!complete) return result('INCONCLUSIVE', 'incomplete');

  const perTask = tasks.map(t => {
    const counts = arm => {
      const drafts = t.drafts.filter(d => d.arm === arm);
      return { falseLoads: sum(drafts, d => loads(d.nearMisses)), matchingLoads: sum(drafts, d => loads(d.matching)),
        correct: drafts.filter(d => d.correct).length };
    };
    return { task: t.task, old: counts('old'), candidate: counts('candidate') };
  });
  const oldFalseLoads = sum(perTask, t => t.old.falseLoads), candidateFalseLoads = sum(perTask, t => t.candidate.falseLoads);
  const fewerFalseLoads = oldFalseLoads - candidateFalseLoads;
  const improvedTasks = perTask.filter(t => t.old.falseLoads > t.candidate.falseLoads).length;
  const matchingLosses = sum(perTask, t => Math.max(0, t.old.matchingLoads - t.candidate.matchingLoads));
  const correctLosses = sum(perTask, t => Math.max(0, t.old.correct - t.candidate.correct));
  const stats = { oldFalseLoads, candidateFalseLoads, lookAlikeTrialsPerArm: DEV.tasks * DEV.drafts * DEV.nearMisses,
    fewerFalseLoads, improvedTasks, matchingLosses, correctLosses, perTask };
  if (oldFalseLoads <= 2 && candidateFalseLoads <= 2) return result('INCONCLUSIVE', 'floor', stats);
  if (fewerFalseLoads >= 6 && improvedTasks >= 4 && matchingLosses <= 1 && correctLosses <= 1) return result('ADVANCE', null, stats);

  const evidence = tasks.flatMap(({ task, drafts }) => {
    const [a, b] = drafts.filter(d => d.arm === 'candidate');
    const loadedByBoth = new Set(b.nearMisses.filter(r => r.loaded).map(r => r.id));
    return a.nearMisses.filter(r => r.loaded && loadedByBoth.has(r.id)).map(r => ({ task, request: r.prompt ?? r.id }));
  });
  return result('NOT ADVANCED', 'thresholds', stats, evidence);
}

export const unitId = (kind, task, arm, draft, request) => [kind, task, arm, draft, ...(request ? [request] : [])].join(':');

export function gateFromRun(run, io = { inventory, treeDigest }) {
  const root = fs.realpathSync(run);
  const doc = readJson(path.join(root, 'run.json'));
  need(doc.study === STUDY_ID && doc.stage === 'dev' && sha256(doc.manifestSha256) &&
    doc.tasks?.length === DEV.tasks && doc.tasks.every(t => taskId(t.task) && Array.isArray(t.requests)), 'not a look-alikes dev run');
  const ledger = openLedger(root, doc.maxUsd);
  const tasks = doc.tasks.map(({ task, requests }) => ({ task, drafts: ARMS.flatMap(arm =>
    Array.from({ length: DEV.drafts }, (_, i) => {
      const draft = i + 1, unit = kind => unitId(kind, task, arm, draft);
      const artifact = ledger.receipt(unit('draft')), correction = ledger.receipt(unit('correct'));
      const draftDir = path.join(root, 'units', ...unit('draft').split(':'), 'frozen', task);
      if (artifact?.outcome === 'frozen') {
        need(artifact.frozen === draftDir && io.treeDigest(io.inventory(draftDir)) === artifact.candidateDigest,
          `custody: frozen draft ${task} ${arm}-${draft} differs from its receipt`);
      }
      const rows = kind => requests.filter(q => q.kind === kind).map(({ id, prompt }) => {
        const r = ledger.receipt(unitId('trigger', task, arm, draft, id));
        return { id, prompt, loaded: r?.scored === true && r.candidateDigest === artifact?.candidateDigest ? r.loaded : null };
      });
      return { arm, draft, outcome: artifact?.outcome ?? 'missing', matching: rows('positive'), nearMisses: rows('near-miss'),
        correct: correction?.scored === true && correction.candidateDigest === artifact?.candidateDigest ? correction.correct : null };
    })) }));
  return { manifestSha256: doc.manifestSha256, candidateCommit: doc.candidateCommit, revision: doc.revision,
    chargedUsd: ledger.spent(), ...evaluateGate(tasks) };
}

export function writeGate(run, io) {
  const root = fs.realpathSync(run), gate = gateFromRun(root, io);
  fs.writeFileSync(path.join(root, 'gate.json'), json(gate), { mode: 0o600, flush: true });
  return gate;
}
