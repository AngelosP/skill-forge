import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BATCHES, STUDY_TASKS, TASKS, TASK_IDS, combineBatches, batchFile } from './tasks-study.mjs';
import { loadTasks } from './operator.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fake = (batch, ids) => ({ batch, mod: { BATCH: batch, TOPIC_WORDS: ['x'], TASKS: ids.map(id => ({ id, split: 'study' })) } });

test('the study list gathers exactly the batch files that exist, in batch order', () => {
  const present = [1, 2, 3, 4, 5, 6].filter(n => fs.existsSync(batchFile(n)));
  assert.deepEqual(BATCHES.map(b => b.batch), present);
  assert.equal(TASKS, STUDY_TASKS);
  assert.deepEqual(TASK_IDS, BATCHES.flatMap(b => b.tasks.map(t => t.id)));
  assert.ok(STUDY_TASKS.every(t => t.split === 'study'));
});

test('duplicate ids across batches, or reused from the main or pilot tasks, are refused', () => {
  assert.equal(combineBatches([fake(1, ['a', 'b']), fake(2, ['c'])], []).length, 2);
  assert.throws(() => combineBatches([fake(1, ['a']), fake(3, ['a'])], []), /duplicate task id a: in batch 3 and in batch 1/);
  assert.throws(() => combineBatches([fake(2, ['naming-poll'])]), /duplicate task id naming-poll/);
  assert.throws(() => combineBatches([{ batch: 4, mod: { BATCH: 5, TASKS: [] } }], []), /exports BATCH 5/);
  assert.throws(() => combineBatches([{ batch: 1, mod: { BATCH: 1, TASKS: [{ id: 'p', split: 'pilot' }] } }], []), /split must be 'study'/);
});

test('the runner can select study tasks by id through --tasks-module', async () => {
  if (!TASK_IDS.length) return;
  const ids = TASK_IDS.slice(0, 2);
  const { tasks } = await loadTasks(path.join(here, 'tasks-study.mjs'), ids);
  assert.deepEqual(tasks.map(t => t.id), ids);
  for (const id of ids) assert.ok(fs.existsSync(path.join(here, 'ideal-skills-study', id, 'SKILL.md')), `ideal skill for ${id}`);
});
