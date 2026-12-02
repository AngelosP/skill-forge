import { makeCase, outputsFor, promptFor } from "../delivery/tasks.mjs";
import { wrongReadings } from "../head-to-head/tasks-study-kit.mjs";
import { DEV_SEED } from "./study.mjs";
import { EXAMPLE_TASKS } from "./tasks-dev-examples.mjs";
import { RULE_TASKS } from "./tasks-dev-rules.mjs";

export { DEV_SEED };
export const TASKS = Object.freeze([...RULE_TASKS, ...EXAMPLE_TASKS]);
export const TASK_IDS = Object.freeze(TASKS.map(t => t.id));
export const nearMisses = () => TASKS.flatMap(t => t.nearMisses.map(n => ({ taskId: t.id, ...n })));
export { makeCase, outputsFor, promptFor, wrongReadings };

export function task(id) {
  const found = TASKS.find(t => t.id === id);
  if (!found) throw new Error(`unknown dev task ${id}`);
  return found;
}
