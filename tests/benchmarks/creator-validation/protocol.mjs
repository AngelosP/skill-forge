import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';

export const ARMS = Object.freeze(['baseline', 'candidate', 'anthropic']);
export const NATIVE = Object.freeze({
  version: '2.1.326', model: 'claude-haiku-4-5-20251001',
  binarySha256: '44e85ac6d3e36b924a0d631d3f69c13a6907491115d71e97c8eb6160c82b2aed',
  tools: Object.freeze(['Read', 'Glob', 'Grep', 'Write', 'Edit']), maxUsd: 2,
  builtinNames: Object.freeze(['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring']),
});
export const SETTINGS = Object.freeze({
  id: 'creator-validation-17', authors: 18, copilotAuthors: 12, nativeEvaluations: 346, maximumSessions: 364,
  authorSeconds: 900, executionSeconds: 600, copilotModel: 'claude-haiku-4.5',
  executionConcurrency: 3,
  interviews: false, repairs: 0, retries: 0, bootstrapReplicates: 10000, analysisSeed: 170017,
  credits: 'not independently counted',
});
export const SOURCE_FILES = Object.freeze([
  'protocol.mjs', 'protocol.md', 'runner.mjs', 'storage.mjs', 'custody.mjs', 'cases.mjs', 'grader.mjs', 'analysis.mjs', 'calibration.mjs',
  'source-snapshots.json', 'commitment.json',
  '../creator-comparison/claude-slot.mjs', '../creator-comparison/claude-native.mjs',
]);
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const canonical = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
export const digest = value => sha256(canonical(value));
export const manifestDigest = files => sha256(Object.keys(files).sort().map(name => `${name}\0${files[name]}\n`).join(''));
export const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function need(ok, message) { if (!ok) throw new Error(message); }
export function fields(value, keys, optional = []) {
  need(value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).every(k => typeof k === 'string' && [...keys, ...optional].includes(k) &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, k), 'value')) &&
    keys.every(k => Object.hasOwn(value, k)), 'Unexpected data fields');
}
export const caseRows = () => [{ id: 'dev1', set: 0, kind: 'development' },
  ...[1, 2, 3].flatMap(set => [
    { id: `s${set}-p1`, set, kind: 'positive' }, { id: `s${set}-p2`, set, kind: 'positive' },
    { id: `s${set}-n1`, set, kind: 'negative' },
  ])];
export function analysisOptions(registration, { stopped, contamination, infrastructureUnknown }) {
  return { cases: registration.cases.filter(c => c.set !== 0).map(c => ({
    caseId: c.id, set: String(c.set), kind: c.kind === 'negative' ? 'near-miss' : 'positive',
  })), developmentCase: { caseId: 'dev1', set: '0', kind: 'positive' },
  bootstrapReplicates: SETTINGS.bootstrapReplicates, seed: SETTINGS.analysisSeed, stopped,
  contamination: contamination || infrastructureUnknown };
}
const orders = [
  ['baseline', 'candidate', 'anthropic'], ['baseline', 'anthropic', 'candidate'],
  ['candidate', 'baseline', 'anthropic'], ['candidate', 'anthropic', 'baseline'],
  ['anthropic', 'baseline', 'candidate'], ['anthropic', 'candidate', 'baseline'],
];
export function schedule() {
  const slots = [], add = row => slots.push({ sequence: slots.length + 1, ...row });
  for (let draft = 1; draft <= 6; draft++) for (const arm of orders[draft - 1]) {
    add({ slotId: `author-${draft}-${arm}`, phase: 'author', arm, draft, set: null, caseId: null, repeat: null });
  }
  for (const arm of [...ARMS, 'none']) add({
    slotId: `development-dev1-${arm}`, phase: 'development', arm, draft: arm === 'none' ? null : 1,
    set: '0', caseId: 'dev1', repeat: 1,
  });
  for (const [index, item] of caseRows().slice(1).entries()) for (const repeat of [1, 2]) {
    for (let draft = 1; draft <= 6; draft++) {
      let arms = [...orders[(index + draft - 1) % 6]];
      if (repeat === 2) arms.reverse();
      if (draft === 1) arms.splice((index + repeat - 1) % 4, 0, 'none');
      for (const arm of arms) add({
        slotId: `final-${item.id}-${repeat}-${arm}-${arm === 'none' ? 0 : draft}`,
        phase: 'final', arm, draft: arm === 'none' ? null : draft, set: String(item.set), caseId: item.id, repeat,
      });
    }
  }
  return slots;
}

function manifest(value) {
  need(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0, 'Missing source manifest');
  for (const [name, hash] of Object.entries(value)) {
    need(/^[A-Za-z0-9_.@+-]+(?:\/[A-Za-z0-9_.@+-]+)*$/.test(name) &&
      !name.split('/').some(p => p === '.' || p === '..' || /^\.git$/i.test(p)) && hex(hash), 'Invalid manifest entry');
  }
}
export function validateRegistration(value) {
  fields(value, ['schema', 'settings', 'native', 'sources', 'creators', 'tooling', 'briefSha256',
    'cases', 'exclusionDigest', 'calibrationDigest', 'slots', 'registrationDigest']);
  need(value.schema === 1 && equal(value.settings, SETTINGS) && equal(value.native, NATIVE), 'Unrecognized fixed study');
  fields(value.sources, SOURCE_FILES);
  need(Object.values(value.sources).every(hex), 'Missing study source pin');
  fields(value.creators, ARMS);
  for (const arm of ARMS) {
    const creator = value.creators[arm];
    fields(creator, ['revision', 'tree', 'files', 'snapshotSha256']);
    need(/^[a-f0-9]{40}$/.test(creator.revision) && /^[a-f0-9]{40}$/.test(creator.tree), 'Invalid creator revision');
    manifest(creator.files);
    need(creator.snapshotSha256 === manifestDigest(creator.files), 'Creator snapshot digest mismatch');
    need(Object.hasOwn(creator.files, arm === 'anthropic' ? 'SKILL.md' : 'dist/cli/index.js'), 'Missing creator entry point');
  }
  need(value.creators.baseline.revision === 'd7be635e127c44d7399ff74b1a08f0c1884b27d2' &&
    value.creators.baseline.tree === '5e520992d6d4410a9b8c998842a6edc65865805f' &&
    value.creators.candidate.revision === '83885b36a09b91333296129064a0cc1a8fae8c03' &&
    value.creators.candidate.tree === '0ec51be513be94b8e0494e376649b54607ff38ac' &&
    value.creators.anthropic.revision === '2dd6bcc0a4733ede749ff44362114a650b66c33a' &&
    value.creators.anthropic.tree === '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8', 'Creator identity mismatch');
  fields(value.tooling, ['nodeVersion', 'nodeSha256', 'sdkVersion', 'runtimeVersion', 'runtimeSha256', 'dependencies']);
  need(typeof value.tooling.nodeVersion === 'string' && /^v\d+\.\d+\.\d+$/.test(value.tooling.nodeVersion) &&
    hex(value.tooling.nodeSha256) && hex(value.tooling.runtimeSha256) &&
    typeof value.tooling.sdkVersion === 'string' && typeof value.tooling.runtimeVersion === 'string', 'Missing runtime pin');
  fields(value.tooling.dependencies, ['baseline', 'candidate']);
  for (const arm of ['baseline', 'candidate']) manifest(value.tooling.dependencies[arm]);
  need([value.briefSha256, value.exclusionDigest, value.calibrationDigest].every(hex), 'Missing study commitment');
  need(Array.isArray(value.cases) && value.cases.length === 10, 'Wrong case count');
  for (const [i, row] of value.cases.entries()) {
    fields(row, ['id', 'set', 'kind', 'promptSha256', 'inputSha256', 'keySha256', 'output']);
    need(equal({ id: row.id, set: row.set, kind: row.kind }, caseRows()[i]) &&
      [row.promptSha256, row.inputSha256, row.keySha256].every(hex) &&
      ['seats.json', 'validation.json', 'namecards.json'].includes(row.output), 'Invalid case commitment');
  }
  need(equal(value.slots, schedule()), 'Unregistered slot ordering');
  const { registrationDigest, ...body } = value;
  need(hex(registrationDigest) && digest(body) === registrationDigest, 'Registration digest mismatch');
  return value;
}
export function createRegistration(pins) {
  fields(pins, ['sources', 'creators', 'tooling', 'briefSha256', 'cases', 'exclusionDigest', 'calibrationDigest']);
  const body = { schema: 1, settings: SETTINGS, native: NATIVE, ...pins, slots: schedule() };
  return validateRegistration({ ...body, registrationDigest: digest(body) });
}
export function validateLock(lock, registration) {
  fields(lock, ['schema', 'registrationDigest', 'drafts', 'lockDigest']);
  need(lock.schema === 1 && lock.registrationDigest === registration.registrationDigest &&
    Array.isArray(lock.drafts) && lock.drafts.length === 18, 'Invalid author lock');
  for (const [i, draft] of lock.drafts.entries()) {
    fields(draft, ['slotId', 'status', 'candidateDigest']);
    need(draft.slotId === registration.slots[i].slotId &&
      ['frozen', 'author-failed', 'timeout', 'infra-invalid', 'not-started'].includes(draft.status) &&
      (draft.status === 'frozen' ? hex(draft.candidateDigest) : draft.candidateDigest === null), 'Invalid draft disposition');
  }
  const { lockDigest, ...body } = lock;
  need(hex(lockDigest) && digest(body) === lockDigest, 'Author lock digest mismatch');
  return lock;
}
export function createLock(registration, drafts) {
  const body = { schema: 1, registrationDigest: registration.registrationDigest, drafts };
  return validateLock({ ...body, lockDigest: digest(body) }, registration);
}
export function analysisRow(slot, result = {}) {
  return {
    slotId: slot.slotId, phase: slot.phase, arm: slot.arm, draft: slot.draft, set: slot.set,
    caseId: slot.caseId, repeat: slot.repeat, status: result.status ?? 'not-started',
    correct: result.correct ?? null, selection: result.selection ?? null,
    cost: { nativeApiEstimate: result.nativeApiEstimate ?? null, premiumRequests: result.premiumRequests ?? null },
  };
}
export function validationNativeOptions(request) {
  fields(request, ['slot', 'hostBaseline', 'options']);
  const { slot, options: raw, hostBaseline } = request;
  need(raw.authoring === (slot.phase === 'author') && raw.maxUsd === NATIVE.maxUsd &&
    (slot.phase !== 'author' || slot.arm === 'anthropic'), 'Invalid fixed native settings');
  const name = raw.skillName;
  return { ...raw, name, promptSha256: sha256(raw.prompt),
    row: { phase: raw.authoring ? 'draft' : 'final', briefId: 'seat-rotation', offering: slot.arm, host: 'claude' },
    tools: [...NATIVE.tools, ...(name ? ['Skill'] : [])],
    seconds: raw.authoring ? SETTINGS.authorSeconds : SETTINGS.executionSeconds, hostBaseline };
}
export function recoveryReason(result) {
  if (result.started !== true || result.preflightOK !== true || result.observedModel !== NATIVE.model ||
      result.cleanup?.descendantsAbsent !== true || result.cleanup?.privateStageRemoved !== true) return null;
  if (result.status === 'timeout') return 'hang-timeout';
  return result.status === 'infra-invalid' && result.reason === 'session-error' &&
    result.rejectedFrame?.type === 'result' ? 'unsuccessful-native-result' : null;
}
function recoveryDiagnostics(result) {
  const labels = ['init', 'thinking_tokens', 'success', 'error_max_budget_usd', 'other', 'none'];
  const subtype = result.rejectedFrame?.subtype;
  return { rejectedSubtype: subtype === undefined ? 'none' : labels.includes(subtype) ? subtype : 'other',
    estimatedUsd: Number.isFinite(result.estimatedUsd) ? result.estimatedUsd : null,
    usageClean: typeof result.rejectedFrame?.usageClean === 'boolean' ? result.rejectedFrame.usageClean : null };
}
export function validationCollectionFailure(result, reason, offered) {
  return { ...result, status: 'infra-invalid', reason, inventory: null, saveWarnings: null, uncontaminated: false,
    selection: offered ? 'unknown' : null, postLimitCollection: { verified: false, ...recoveryDiagnostics(result) } };
}
function sameInventory(left, right) {
  try {
    const normalized = rows => {
      need(Array.isArray(rows), 'Missing inventory');
      for (const row of rows) {
        fields(row, ['path', 'sha256', 'bytes']);
        need(typeof row.path === 'string' && hex(row.sha256) && Number.isSafeInteger(row.bytes) && row.bytes >= 0, 'Invalid inventory');
      }
      need(new Set(rows.map(row => row.path)).size === rows.length, 'Duplicate inventory path');
      return rows.map(({ path, sha256, bytes }) => [path, sha256, bytes]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    };
    return equal(normalized(left), normalized(right));
  } catch { return false; }
}
export function validationCollectionResult(result, inventory, maxUsd, offered) {
  if (result.status === 'completed') {
    return sameInventory(inventory, result.inventory) ? result : validationCollectionFailure(result, 'contamination', offered);
  }
  const reason = recoveryReason(result);
  need(reason !== null && Number.isFinite(maxUsd) && maxUsd > 0, 'Not an eligible native recovery');
  const { rejectedSubtype, estimatedUsd, usageClean } = recoveryDiagnostics(result);
  const executionSlot = schedule().some(slot => slot.slotId === result.slotId && slot.phase !== 'author');
  const authoringSlot = schedule().some(slot => slot.slotId === result.slotId && slot.phase === 'author');
  const budget = reason === 'unsuccessful-native-result' && result.rejectedFrame?.type === 'result' &&
    rejectedSubtype === 'error_max_budget_usd' && Number.isFinite(estimatedUsd) && estimatedUsd >= maxUsd &&
    usageClean === true && executionSlot;
  return { ...result, inventory, saveWarnings: [], postLimitCollection: {
    verified: true, terminalReason: budget ? 'budget-backstop' : reason,
    infrastructureUnknown: (reason === 'unsuccessful-native-result' && !budget) || (authoringSlot && reason === 'hang-timeout'),
    rejectedSubtype, estimatedUsd, usageClean,
  } };
}
export function authorDisposition({ exitCode, session, artifactValid, native }) {
  if (native) {
    if (!native.started) return 'not-started';
    if (native.postLimitCollection?.verified === true && recoveryReason(native)) {
      return artifactValid ? 'frozen' : 'author-failed';
    }
    if (native.status === 'timeout') return 'timeout';
    if (native.status !== 'completed' || native.cleanup?.descendantsAbsent !== true ||
      native.cleanup?.rootExitedCleanly !== true || native.uncontaminated !== true) return 'infra-invalid';
    return artifactValid ? 'frozen' : 'author-failed';
  }
  if (!session) return 'infra-invalid';
  if (session.status === 'timed_out' && session.cleanupOK === true && session.recoveryVerified === true) {
    return artifactValid ? 'frozen' : 'author-failed';
  }
  if (session.status === 'timed_out') return 'timeout';
  if (session.status !== 'completed' || session.cleanupOK !== true || session.isolationOK !== true) return 'infra-invalid';
  if (![0, 3].includes(exitCode)) return 'infra-invalid';
  return exitCode === 0 && artifactValid ? 'frozen' : 'author-failed';
}
