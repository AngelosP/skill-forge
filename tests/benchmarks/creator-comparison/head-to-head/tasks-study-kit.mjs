// Shared kit for the study batch modules (tasks-study-b<N>.mjs). Builders import from here and never edit it.
// A batch module builds its tasks with the helpers below and ends with:
//   const B = defineBatch({ batch: N, tasks: [...], topicWords: [...] });
//   export const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, task, outputsFor, promptFor, makeCase, nearMisses, wrongReadings } = B;
import { generator, makeCase as deliveryMakeCase, promptFor as deliveryPromptFor, outputsFor as deliveryOutputsFor } from '../delivery/tasks.mjs';
import { json, csv, ascii, ceilDiv, roundWith, roundHalfUp, hundredths, guarded, wrongReadings, everyConventionBites, MAX_ATTEMPTS } from './tasks-common.mjs';
import { withBrief } from './tasks-examples.mjs';

export { generator, json, csv, ascii, ceilDiv, roundWith, roundHalfUp, hundredths, guarded, wrongReadings, everyConventionBites, MAX_ATTEMPTS, withBrief };

export const BATCH_NUMBERS = Object.freeze([1, 2, 3, 4, 5, 6]);
export const STYLES = Object.freeze(['rules', 'hard', 'examples']);
/** Allowed number of conventions (rules with a tested wrong reading) per style. */
export const CONVENTION_RANGE = Object.freeze({ rules: [3, 6], hard: [10, 14], examples: [3, 5] });
/** Every example-driven brief ends with this sentence; the freshness check treats it as boilerplate. */
export const EXAMPLES_OUTRO = 'The worked examples below show exactly what the output must contain; produce the same for any input of this shape.';
export const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
export const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Whole cents as dollars with two decimals: 1250 -> "12.50". */
export const dollars = cents => hundredths(cents);

const REQUIRED = ['id', 'family', 'style', 'split', 'outputs', 'description', 'scenario', 'hint', 'conventions', 'nearMisses', 'make', 'solve'];

/** Validates a batch's tasks and returns the exports every batch module must have. */
export function defineBatch({ batch, tasks, topicWords }) {
  if (!BATCH_NUMBERS.includes(batch)) throw new Error(`batch must be one of ${BATCH_NUMBERS.join(', ')}`);
  if (!Array.isArray(topicWords) || !topicWords.length) throw new Error(`batch ${batch}: topicWords must list the words that identify this batch's topics`);
  const ids = new Set();
  for (const t of tasks) {
    for (const k of REQUIRED) if (t[k] === undefined) throw new Error(`${t.id ?? '?'}: missing ${k}`);
    if (t.split !== 'study') throw new Error(`${t.id}: split must be 'study'`);
    if (!STYLES.includes(t.style)) throw new Error(`${t.id}: style must be one of ${STYLES.join(', ')}`);
    if (t.style === 'examples' && !Array.isArray(t.examples)) throw new Error(`${t.id}: example-driven tasks need examples`);
    if (ids.has(t.id)) throw new Error(`batch ${batch}: duplicate task id ${t.id}`);
    ids.add(t.id);
  }
  const TASKS = Object.freeze([...tasks]);
  return Object.freeze({
    BATCH: batch,
    TASKS,
    TASK_IDS: Object.freeze(TASKS.map(t => t.id)),
    TOPIC_WORDS: Object.freeze([...topicWords]),
    task: id => { const t = TASKS.find(x => x.id === id); if (!t) throw new Error(`unknown task ${id} in batch ${batch}`); return t; },
    outputsFor: deliveryOutputsFor,
    promptFor: deliveryPromptFor,
    makeCase: deliveryMakeCase,
    nearMisses: () => TASKS.flatMap(t => t.nearMisses.map(n => ({ taskId: t.id, ...n }))),
    wrongReadings,
  });
}
