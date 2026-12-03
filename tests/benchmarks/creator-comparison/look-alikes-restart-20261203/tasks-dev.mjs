import { makeCase as generateCase, outputsFor, promptFor } from "../delivery/tasks.mjs";
import { wrongReadings } from "../head-to-head/tasks-study-kit.mjs";
import { DEV_SEED } from "./study.mjs";
import { EXAMPLE_TASKS } from "./tasks-dev-examples.mjs";
import { RULE_TASKS } from "./tasks-dev-rules.mjs";

export { DEV_SEED };
export const TASKS = Object.freeze([...RULE_TASKS, ...EXAMPLE_TASKS]);
export const TASK_IDS = Object.freeze(TASKS.map(t => t.id));
export const nearMisses = () => TASKS.flatMap(t => t.nearMisses.map(n => ({ taskId: t.id, ...n })));
export { outputsFor, promptFor, wrongReadings };

// The case generator keys on the task id. The restart renamed this task, so it keeps its original key: the
// fixtures its requests were written against, its answer keys and its blind-key cases stay byte-identical.
const CASE_KEYS = Object.freeze({ "rubbing-catalogue-match": "inscription-rubbing-match" });
export function makeCase(t, seed) {
  if (!Object.hasOwn(CASE_KEYS, t.id)) return generateCase(t, seed);
  return { ...generateCase({ ...t, id: CASE_KEYS[t.id] }, seed), taskId: t.id };
}

export function task(id) {
  const found = TASKS.find(t => t.id === id);
  if (!found) throw new Error(`unknown dev task ${id}`);
  return found;
}
