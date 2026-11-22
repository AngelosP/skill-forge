import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { offline } from '../creator-comparison/claude-slot.mjs';
import { NATIVE, analysisOptions, analysisRow, caseRows, schedule, validationCollectionResult } from './protocol.mjs';
import { analyze } from './analysis.mjs';
import { copilotAuthorOutcome, nativeAuthorOutcome, nativeOutcome, uncertaintySummary } from './runner.mjs';

function recover(mutate = () => {}, authoring = false) {
  const slot = schedule().find(s => authoring ? s.phase === 'author' && s.arm === 'anthropic' :
    s.phase === 'final' && s.arm === 'none');
  const sid = randomUUID(), o = { sid, authoring, tools: NATIVE.tools };
  const tracker = offline.trace(o, { observed: [], host: { preTools: { lifecycle: [] } } });
  const report = { slotId: slot.slotId, status: 'infra-invalid', started: true, preflightOK: true,
    estimatedUsd: null, cleanup: { rootExitedCleanly: false, descendantsAbsent: true, privateStageRemoved: true } };
  offline.observeStudyFrame(tracker, { type: 'assistant', uuid: randomUUID(), session_id: sid, parent_tool_use_id: null,
    message: { role: 'assistant', type: 'message', id: 'msg_synthetic', model: NATIVE.model,
      content: [{ type: 'text', text: 'Synthetic offline result.' }] } }, report);
  report.observedModel = tracker.model;
  const frame = { type: 'result', uuid: randomUUID(), session_id: sid, subtype: 'error_max_budget_usd',
    is_error: true, num_turns: 1, total_cost_usd: 2.01, permission_denials: [],
    modelUsage: { [NATIVE.model]: { costUSD: 2.01, outputTokens: 10, webSearchRequests: 0 } } };
  mutate(frame);
  const flags = ['isSynthetic', 'is_synthetic', 'synthetic', 'isReplay', 'is_replay', 'isSidechain',
    'isMeta', 'is_meta', 'replayed', 'local_command_run', 'local_command_source', 'local_command_outcome', 'context_usage'];
  if (frame.type === 'result' && frame.session_id === sid &&
      !flags.some(k => frame[k] != null && frame[k] !== false) &&
      Number.isFinite(frame.total_cost_usd) && frame.total_cost_usd >= 0) report.estimatedUsd = frame.total_cost_usd;
  assert.throws(() => offline.observeStudyFrame(tracker, frame, report), error => {
    report.reason = error.reason;
    return error.reason === 'session-error' && error.message === 'incomplete or unsuccessful model, usage or tool result';
  });
  return validationCollectionResult(report, [], 2, false);
}

test('actual rejected native frame: total 2.01 versus model cost 0.01 is not a clean budget stop', () => {
  const result = recover(frame => { frame.modelUsage[NATIVE.model].costUSD = 0.01; });
  assert.equal(result.estimatedUsd, 2.01);
  assert.equal(result.postLimitCollection.infrastructureUnknown, true);
  assert.equal(result.postLimitCollection.terminalReason, 'unsuccessful-native-result');
});
test('actual rejected native frame: clean execution usage and budget signals permit a clean budget stop', () => {
  const result = recover();
  assert.equal(result.postLimitCollection.usageClean, true);
  assert.equal(result.postLimitCollection.terminalReason, 'budget-backstop');
  assert.equal(result.postLimitCollection.infrastructureUnknown, false);
});
for (const [name, mutate] of [
  ['wrong model key', f => { f.modelUsage = { foreign: f.modelUsage[NATIVE.model] }; }],
  ['extra model key', f => { f.modelUsage.foreign = {}; }],
  ['web search', f => { f.modelUsage[NATIVE.model].webSearchRequests = 1; }],
  ['permission denial', f => { f.permission_denials = [{ tool_name: 'SYNTHETIC_PRIVATE_TEXT' }]; }],
  ['cost mismatch', f => { f.modelUsage[NATIVE.model].costUSD = 0.01; }],
  ['non-finite total', f => { f.total_cost_usd = Infinity; }],
  ['non-finite model cost', f => { f.modelUsage[NATIVE.model].costUSD = NaN; }],
  ['negative total', f => { f.total_cost_usd = -1; }],
  ['negative model cost', f => { f.modelUsage[NATIVE.model].costUSD = -1; }],
  ['missing model usage', f => { delete f.modelUsage; }],
  ['missing model entry', f => { f.modelUsage = {}; }],
  ['unknown subtype', f => { f.subtype = 'error_during_execution'; }],
  ['estimate below backstop', f => { f.total_cost_usd = f.modelUsage[NATIVE.model].costUSD = 1.99; }],
]) {
  test(`actual rejected native frame: ${name} stays infrastructure-unknown`, () => {
    const result = recover(mutate);
    assert.equal(result.postLimitCollection.infrastructureUnknown, true);
    assert.equal(result.postLimitCollection.terminalReason, 'unsuccessful-native-result');
    if (name === 'unknown subtype') assert.equal(result.postLimitCollection.rejectedSubtype, 'other');
  });
}
test('actual rejected native frame: clean authoring budget usage still cannot attest creator activation', () => {
  const result = recover(() => {}, true);
  assert.equal(result.postLimitCollection.usageClean, true);
  assert.equal(result.postLimitCollection.infrastructureUnknown, true);
  assert.equal(result.postLimitCollection.terminalReason, 'unsuccessful-native-result');
});
test('a false, null or absent usage attestation cannot upgrade an actually rejected frame', () => {
  const original = recover();
  for (const usageClean of [false, null, undefined]) {
    const rejectedFrame = { ...original.rejectedFrame, usageClean };
    if (usageClean === undefined) delete rejectedFrame.usageClean;
    const result = validationCollectionResult({ ...original, rejectedFrame }, [], 2, false);
    assert.equal(result.postLimitCollection.infrastructureUnknown, true);
    assert.equal(result.postLimitCollection.terminalReason, 'unsuccessful-native-result');
  }
});

const artifact = { valid: true, candidateDigest: 'a'.repeat(64) };
const completed = { status: 'completed', started: true, preflightOK: true, observedModel: NATIVE.model,
  catalogOK: true, toolsOK: true, uncontaminated: true, estimatedUsd: 0.01, selection: null,
  cleanup: { rootExitedCleanly: true, descendantsAbsent: true, privateStageRemoved: true } };
function timedOut(slotId) {
  const slot = schedule().find(s => s.slotId === slotId);
  return validationCollectionResult({ ...completed, slotId, status: 'timeout', reason: null,
    selection: slot.phase === 'author' || slot.arm === 'none' ? null : 'unknown',
    cleanup: { ...completed.cleanup, rootExitedCleanly: false } }, [], 2, false);
}
test('native author timeout retains a frozen artifact but records infrastructure-unknown', () => {
  const native = timedOut('author-1-anthropic');
  assert.equal(native.postLimitCollection.verified, true);
  assert.equal(native.postLimitCollection.terminalReason, 'hang-timeout');
  assert.equal(native.postLimitCollection.infrastructureUnknown, true);
  const outcome = nativeAuthorOutcome(native, artifact);
  assert.equal(outcome.disposition, 'frozen');
  assert.equal(outcome.status, 'graded');
  assert.equal(outcome.infrastructureUnknown, true);
});
test('native execution timeout remains a known hang limit with actual-artifact grading', () => {
  const slot = schedule().find(s => s.phase === 'final' && s.arm === 'candidate'), native = timedOut(slot.slotId);
  assert.equal(native.postLimitCollection.infrastructureUnknown, false);
  assert.equal(native.postLimitCollection.terminalReason, 'hang-timeout');
  const outcome = nativeOutcome(native, slot, 'positive', { correct: true });
  assert.equal(outcome.status, 'graded');
  assert.equal(outcome.infrastructureUnknown, false);
});
test('completed clean Anthropic authors retain their existing disposition and certainty', () => {
  const outcome = nativeAuthorOutcome({ ...completed, slotId: 'author-1-anthropic' }, artifact);
  assert.equal(outcome.disposition, 'frozen');
  assert.equal(outcome.status, 'graded');
  assert.equal(outcome.infrastructureUnknown, false);
});
test('native author timeout uncertainty reaches analysis even with complete favorable outcomes', () => {
  const slots = schedule(), cases = caseRows();
  const outcomes = slots.map(slot => {
    if (slot.phase === 'author') return slot.arm === 'anthropic' ? nativeAuthorOutcome(completed, artifact) :
      copilotAuthorOutcome({ status: 'completed', cleanupOK: true, isolationOK: true, premiumRequests: 0.33 }, 0, artifact);
    return nativeOutcome({ ...completed, selection: slot.arm === 'none' ? null : 'absent' },
      slot, cases.find(c => c.id === slot.caseId).kind, { correct: slot.arm !== 'baseline' });
  });
  const registration = { cases };
  const rows = () => slots.map((slot, i) => analysisRow(slot, outcomes[i]));
  assert.equal(analyze(rows(), analysisOptions(registration, {
    stopped: false, contamination: false, infrastructureUnknown: false,
  })).verdict, 'improved in this screen');
  const index = slots.findIndex(s => s.slotId === 'author-1-anthropic');
  outcomes[index] = nativeAuthorOutcome(timedOut(slots[index].slotId), artifact);
  const summary = uncertaintySummary(outcomes);
  assert.deepEqual(summary, { contamination: false, contaminationCount: 0,
    infrastructureUnknown: true, infrastructureUnknownCount: 1 });
  const options = analysisOptions(registration, { stopped: false, ...summary });
  assert.equal(options.contamination, true);
  const report = analyze(rows(), options);
  assert.equal(report.verdict, 'inconclusive');
});
