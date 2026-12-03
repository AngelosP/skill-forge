import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MODELS } from '../head-to-head/authoring.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..', '..', '..');
export const STUDY_ID = 'look-alikes-restart-20261203';
export const OLD_COMMIT = 'f8ec0950b439682e40f1982c241dac3b2c4fc86f';
export const CANDIDATE_COMMIT = '9f08aed2e3bb95884c20a618fb2a78ad89c0082e';
export const PUBLISHED_COMMIT = 'de736ec9a56a4daac6ec171335a88cfdcb6eb342';
export const PRODUCT = Object.freeze({ tool: 'tools/copilot-skill-creator', skill: 'skills/copilot-skill-creator' });
export const AUTHOR_PROMPT = `${PRODUCT.tool}/prompts/author.md`;
export const ARMS = Object.freeze(['old', 'candidate']);
export const DEV = Object.freeze({ tasks: 8, drafts: 2, positives: 4, nearMisses: 8, maxUsd: 10 });
export const FINAL = Object.freeze({ tasks: 32, drafts: 3, positives: 8, nearMisses: 12, maxUsd: 30 });
export const RESERVE = Object.freeze({ draft: 0.20, correct: 0.03, trigger: 0.02 });
export const MODEL = Object.freeze({ author: MODELS.skillforge, executor: MODELS.executor });
export const USD_PER_CREDIT = 0.01;

export function need(ok, message) { if (!ok) throw new Error(message); }
export const exists = file => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
export function realPathAllowMissing(location) {
  const target = path.resolve(location);
  for (let dir = target;;) {
    if (exists(dir)) return path.join(fs.realpathSync.native(dir), path.relative(dir, target));
    const parent = path.dirname(dir);
    need(parent !== dir, `no existing ancestor for ${target}`);
    dir = parent;
  }
}
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const json = value => JSON.stringify(value, null, 2) + '\n';
export const parseJson = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
export function fileBytes(file) {
  need(fs.lstatSync(file, { throwIfNoEntry: false })?.isFile(), `not a regular file: ${file}`);
  return fs.readFileSync(file);
}
export const readJson = file => parseJson(fileBytes(file));
export const writeOnce = (file, value) => fs.writeFileSync(file, json(value), { flag: 'wx', mode: 0o600, flush: true });
export const gitPath = file => file.split(path.sep).join('/');
export const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
};
export const disjoint = (a, b) => !inside(a, b) && !inside(b, a);
export const taskId = id => typeof id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && id.length <= 64;
// The pinned tool keeps only the first 24 characters of a task id in its record-folder name, and the pinned draft
// collector looks for the whole id there. A longer id loses every draft of its task, so refuse it before sealing.
export const RECORD_NAME_MAX = 24;
export const fitsRecordName = id => taskId(id) && id.length <= RECORD_NAME_MAX;
export function assertRecordNames(ids) {
  const unfit = ids.filter(id => !fitsRecordName(id));
  need(!unfit.length, `task ids would not survive the tool's record-folder name (lowercase letters, digits and single ` +
    `hyphens, at most ${RECORD_NAME_MAX} characters), so their drafts could never be collected: ${unfit.join(', ')}`);
}
export function stopReason(file) {
  try { return readJson(file)?.reason ?? file; } catch { return file; }
}
export function assertRunning(...dirs) {
  for (const dir of dirs.filter(Boolean)) {
    const file = path.join(dir, 'stop.json');
    need(!exists(file), `stopped: ${exists(file) ? stopReason(file) : file}`);
  }
}
export function recordStop(dir, reason, kind = 'halt') {
  const file = path.join(dir, 'stop.json');
  try { writeOnce(file, { reason, kind, at: new Date().toISOString() }); }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  return { stopped: stopReason(file), kind };
}
