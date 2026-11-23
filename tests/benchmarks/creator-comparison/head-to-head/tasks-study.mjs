// The full study's task list: gathers whichever batch modules exist (tasks-study-b1.mjs ... tasks-study-b6.mjs).
// Select it in the runner with --tasks-module tests/benchmarks/creator-comparison/head-to-head/tasks-study.mjs
// and --ideal-skills tests/benchmarks/creator-comparison/head-to-head/ideal-skills-study.
// Refuses duplicate ids across batches, and ids already used by the main or pilot tasks.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BATCH_NUMBERS, wrongReadings } from './tasks-study-kit.mjs';
import { makeCase as deliveryMakeCase, promptFor as deliveryPromptFor, outputsFor as deliveryOutputsFor } from '../delivery/tasks.mjs';
import { TASK_IDS as MAIN_IDS } from './tasks.mjs';
import { TASK_IDS as PILOT_IDS } from './tasks-pilot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const batchFile = n => path.join(here, `tasks-study-b${n}.mjs`);

/** Combines loaded batches into one list; throws on a repeated id or a batch that does not match its file. */
export function combineBatches(batches, reserved = [...MAIN_IDS, ...PILOT_IDS]) {
  const seen = new Map(reserved.map(id => [id, 'the main or pilot tasks']));
  for (const b of batches) {
    if (b.mod.BATCH !== b.batch) throw new Error(`tasks-study-b${b.batch}.mjs exports BATCH ${b.mod.BATCH}`);
    if (!Array.isArray(b.mod.TASKS)) throw new Error(`tasks-study-b${b.batch}.mjs must export TASKS`);
    for (const t of b.mod.TASKS) {
      if (seen.has(t.id)) throw new Error(`duplicate task id ${t.id}: in batch ${b.batch} and in ${seen.get(t.id)}`);
      if (t.split !== 'study') throw new Error(`${t.id}: split must be 'study'`);
      seen.set(t.id, `batch ${b.batch}`);
    }
  }
  return batches.map(b => Object.freeze({ batch: b.batch, tasks: b.mod.TASKS, topicWords: b.mod.TOPIC_WORDS ?? [], makeCase: b.mod.makeCase ?? deliveryMakeCase }));
}

const loaded = [];
for (const n of BATCH_NUMBERS) {
  if (!fs.existsSync(batchFile(n))) continue;
  try { loaded.push({ batch: n, mod: await import(pathToFileURL(batchFile(n)).href) }); }
  catch (e) { throw new Error(`tasks-study-b${n}.mjs failed to load: ${e.message}`); }
}

export const BATCHES = Object.freeze(combineBatches(loaded));
export const STUDY_TASKS = Object.freeze(BATCHES.flatMap(b => b.tasks));
export const TASKS = STUDY_TASKS;
export const TASK_IDS = Object.freeze(STUDY_TASKS.map(t => t.id));
export const task = id => { const t = STUDY_TASKS.find(x => x.id === id); if (!t) throw new Error(`unknown study task ${id}`); return t; };
export const outputsFor = deliveryOutputsFor;
export const promptFor = deliveryPromptFor;
export const makeCase = deliveryMakeCase;
export const nearMisses = () => STUDY_TASKS.flatMap(t => t.nearMisses.map(n => ({ taskId: t.id, ...n })));
export { wrongReadings };
