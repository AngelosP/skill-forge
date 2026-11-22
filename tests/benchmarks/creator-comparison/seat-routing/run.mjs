import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { nativeGuards as g } from '../claude-native.mjs';
import { offline, runSeatRoutingSlot } from '../claude-slot.mjs';
import { sessionDisposition, unknownSessionTally } from '../study-stops.mjs';
import { loadPanel, sha } from './panels.mjs';
import { summarizePanel } from './replay.mjs';

const setJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', {
  flag: 'wx', mode: 0o600, flush: true,
});
const mkdir = dir => fs.mkdirSync(dir, { mode: 0o700 });
const privateDir = dir => {
  const actual = g.directory(dir);
  g.privateLocation(actual);
  g.requirePrivate(actual);
  return actual;
};
const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
};
const overlaps = (a, b) => inside(a, b) || inside(b, a);
const limit = 64 * 1024;

function verifyInputs(panel, packDir, frozenDir) {
  const pack = privateDir(packDir), frozen = privateDir(frozenDir);
  if (overlaps(pack, frozen)) throw Error('Keep the private pack and frozen skills separate.');
  // The model gets neither the pack directory nor the key; verify corpus custody before staging anything.
  const entries = panel.protocol.inputCommitments.cases.flatMap(({ id }) => {
    const dir = g.directory(path.join(pack, id));
    return [dir, ...['prompt.txt', 'input.json', 'expected.json'].map(f => path.join(dir, f))];
  });
  g.requirePrivate(...entries);
  panel.verify(pack, panel.protocol.inputCommitments);
  const skills = new Map();
  for (const arm of panel.arms) {
    const dir = privateDir(path.join(frozen, arm, 'seat-rotation'));
    const skill = path.join(dir, 'SKILL.md');
    g.requirePrivate(skill);
    if (!equal(fs.readdirSync(dir), ['SKILL.md'])) throw Error(`Unexpected skill files for ${arm}.`);
    offline.passive(new Map([['SKILL.md', g.bytes(skill, limit)]]), 'seat-rotation', panel.lock.digests[arm]);
    skills.set(arm, dir);
  }
  return { pack, frozen, skills };
}

function inputFile(dir, name, digest) {
  const data = g.bytes(path.join(dir, name), limit);
  if (sha(data) !== digest) throw Error('A private case file changed.');
  return data;
}

function gradeOutput(panel, slot, workspace, key, native) {
  if (native.status !== 'completed') return { delivered: null, correct: null, artifactSha256: null };
  const { output, inputSha256 } = slot.case;
  inputFile(workspace, 'input.json', inputSha256);
  const file = native.inventory.find(f => f.path === output);
  const present = fs.readdirSync(workspace).includes(output);
  if (present !== Boolean(file)) throw Error('The output differs from the native file inventory.');
  const data = file ? inputFile(workspace, output, file.sha256) : null;
  return { delivered: present, correct: panel.grade(slot.case, key(), data), artifactSha256: file?.sha256 ?? null };
}

async function run(name, panel, { pack, frozen, skills }, root) {
  const parent = privateDir(path.dirname(root));
  if (!path.isAbsolute(root) || !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(path.basename(root))) {
    throw Error('Use a new, absolute run directory under a private parent.');
  }
  const dir = path.join(parent, path.basename(root));
  if ([pack, frozen].some(input => overlaps(input, dir))) throw Error('The run directory overlaps private inputs.');
  mkdir(dir); // Exclusive: never resume, overwrite, or append to an earlier run.
  privateDir(dir);
  const { protocolSha256, draftLockSha256, protocol } = panel;
  setJson(path.join(dir, 'run.json'), { panel: name, protocolSha256, draftLockSha256, startedAt: new Date().toISOString() });
  const rows = [], tally = unknownSessionTally(panel.slots.length);
  let reserved = 0;
  for (const slot of panel.slots) {
    if (reserved + 1 > protocol.stops.claudeStudyUsd) throw Error('Study budget reached; completed receipts were kept.');
    const { slotId, offering, case: test } = slot;
    const source = path.join(pack, test.id), trial = path.join(dir, slotId.replace(':', '_'));
    const workspace = path.join(trial, 'workspace'), recordDir = path.join(trial, 'native');
    for (const folder of [trial, workspace, recordDir]) mkdir(folder);
    fs.writeFileSync(path.join(workspace, 'input.json'), inputFile(source, 'input.json', test.inputSha256), { flag: 'wx', mode: 0o600 });
    const options = { workspace, recordDir, skillDir: skills.get(offering), skillName: 'seat-rotation',
      prompt: inputFile(source, 'prompt.txt', test.promptSha256).toString('utf8'), authoring: false,
      planDigest: protocolSha256, amendmentSha256: draftLockSha256, slotId,
      candidateDigest: panel.lock.digests[offering], fixtureSha256: test.inputSha256 };
    const preview = await runSeatRoutingSlot(name, { ...options, dryRun: true });
    if (preview.status !== 'dry-run') throw Error(`${slotId}: preview refused (${preview.missingFact ?? preview.reason}).`);
    const native = await runSeatRoutingSlot(name, { ...options, dryRun: false });
    if (native.started) reserved += native.estimatedUsd === null ? 1 : 1.1 * native.estimatedUsd;
    const row = { case: test.id, kind: test.kind, arm: offering,
      candidateDigest: options.candidateDigest,
      status: native.status === 'completed' ? 'graded' : native.status,
      reason: native.reason, started: native.started, selection: native.selection,
      estimatedUsd: native.estimatedUsd, elapsedMs: native.elapsedMs, turns: native.numTurns ?? null,
      delivered: null, correct: null, artifactSha256: null,
      // Excluded from scoring: the stream guard rejected a frame it could not attribute (which check, flag names only).
      unattributable: native.unattributable ?? null, observations: native.observations ?? null };
    try {
      Object.assign(row, gradeOutput(panel, slot, workspace, () => inputFile(source, 'expected.json', test.keySha256), native));
    } catch (error) {
      setJson(path.join(trial, 'receipt.json'), { ...row, status: 'infra-invalid', reason: 'grade-error' });
      throw Error(`${slotId}: grading failed; the native record was kept.`, { cause: error });
    }
    setJson(path.join(trial, 'receipt.json'), row);
    rows.push(row);
    console.log(`${slotId}: ${row.status}${row.correct === null ? '' : row.correct ? ' (correct)' : ' (incorrect)'}`);
    // Stops only on an integrity breach or too many unknown sessions; a refused outside request is only an observation.
    const disposition = sessionDisposition(native);
    if (disposition.kind === 'stop') throw Error(`${slotId}: cannot continue (${disposition.why}).`);
    try { tally.record(disposition); } catch (error) { throw Error(`${slotId}: ${error.message}`); }
  }
  const known = rows.map(r => r.estimatedUsd).filter(value => value !== null);
  const summary = { study: protocol.study, protocolSha256, draftLockSha256,
    ...summarizePanel(protocol.inputCommitments.cases, panel.arms, rows),
    claudeEstimatedUsd: known.length ? known.reduce((total, value) => total + value, 0) : null,
    estimatesReported: known.length, actualClaudeUsd: null };
  setJson(path.join(dir, 'receipts.json'), rows);
  setJson(path.join(dir, 'summary.json'), summary);
  console.log(JSON.stringify(summary, null, 2));
}

const usage = 'Usage: node run.mjs plan PANEL | verify PANEL PACK FROZEN | run PANEL PACK FROZEN NEW_RUN --authorize-ai-use';
const [command, name, pack, frozen, root, authorization, ...extra] = process.argv.slice(2);
try {
  const planning = command === 'plan' && process.argv.length === 4;
  const verifying = command === 'verify' && process.argv.length === 6;
  const running = command === 'run' && authorization === '--authorize-ai-use' && !extra.length;
  if (!(planning || verifying || running)) throw Error(usage);
  const panel = loadPanel(name);
  if (planning) {
    console.log(JSON.stringify({ panel: name, protocolSha256: panel.protocolSha256, draftLockSha256: panel.draftLockSha256,
      maximumSessions: panel.slots.length, limits: panel.protocol.stops, order: panel.slots.map(s => s.slotId) }, null, 2));
  } else {
    const inputs = verifyInputs(panel, pack, frozen);
    if (running) await run(name, panel, inputs, root);
    else console.log(`Verified ${panel.slots.length} trial positions, the private cases, and all three frozen skills. No sessions started.`);
  }
} catch (error) {
  console.error(`Seat rotation: ${error.message}`);
  process.exitCode = 1;
}
