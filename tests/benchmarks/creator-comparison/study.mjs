import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BRIEFS = ['recipe-scale', 'calendar-conflicts', 'bibliography-index'];
const HOSTS = ['copilot', 'claude'];
const CREATORS = ['skillforge', 'anthropic'];
const OFFERINGS = [...CREATORS, 'none'];
const HOST_FOR = { skillforge: 'copilot', anthropic: 'claude' };
const LIMIT = { draft: 300, final: 180 };
const BUDGET = {
  copilot: { unit: 'Copilot AI credits', ceiling: 1500 },
  claude: { unit: 'USD', ceiling: 12 },
};
const MARGIN_PP = 10;
const DESIGN = {
  creators: {
    skillforge: {
      version: '0.2.0', repo: 'AngelosP/my-copilot-config',
      rev: 'd7be635e127c44d7399ff74b1a08f0c1884b27d2', tree: '5e520992d6d4410a9b8c998842a6edc65865805f',
    },
    anthropic: {
      repo: 'anthropics/skills',
      rev: '2dd6bcc0a4733ede749ff44362114a650b66c33a', tree: '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8',
    },
  },
  hosts: {
    copilot: { sdk: '1.0.34', runtime: '1.0.112', requestedModel: 'claude-haiku-4.5' },
    claude: { claudeCode: '2.1.326', requestedModel: 'claude-haiku-4-5-20251001' },
  },
  authoring: 'Same written brief and rules. First and only draft; no clarifications, edits, optimization or repair.',
  freeze: 'Commit the independent final pack and analysis before authoring; seal all six draft dispositions before final access.',
  evaluation: 'Fresh isolated session per slot; one repeat; identical settings and tools within host; offer only the unmodified locked skill or none.',
  primary: 'Within each host, paired strict correctness: Skillforge minus Anthropic on matched final cases.',
  controls: 'Pair each offering with its host control. Native comparison is a difference of within-host lifts on four-way matched cases.',
  selection: 'Automatic selection of the offered snapshot at any time; independent of delivery and correctness. No negative prompt set.',
  analysis: 'Describe equal-weight brief effects and their range. Conditional 95% bounded Hoeffding interval for three independent valid-only means; started missing-as-fail is a separate descriptive scenario.',
  practicalThresholdPp: MARGIN_PP, repeats: 1, maxSeconds: LIMIT, budgets: BUDGET,
  sessions: { draft: 6, final: 36, tuning: 0, selectionOnly: 0, judging: 0, retries: 0, maximum: 42 },
  spending: 'Ceilings are separate, not authorization or enforced by this tool. No premium-request conversion. Stop before sending if spend cannot be bounded.',
};

class StudyError extends Error {}
function requireThat(condition, message) {
  if (!condition) throw new StudyError(message);
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const decoder = new TextDecoder('utf-8', { fatal: true });
function utf8(bytes) {
  try { return decoder.decode(bytes); } catch { throw new StudyError('Expected UTF-8 input.'); }
}
const isDigest = value => typeof value === 'string' && value.length === 64 && /^[0-9a-f]+$/.test(value);
const digestOf = value => hash(JSON.stringify(value));
const canonical = value => JSON.stringify(value, null, 2) + '\n';
const caseIds = brief => [`${brief}-a`, `${brief}-b`];
const draftId = (brief, creator) => `draft:${brief}:${creator}`;
const finalId = (id, host, offering) => `final:${id}:${host}:${offering}`;

function schedule() {
  const rows = [];
  function add(row) { rows.push({ sequence: rows.length + 1, ...row }); }
  for (const [i, briefId] of BRIEFS.entries()) {
    for (const offering of i % 2 ? [...CREATORS].reverse() : CREATORS) {
      add({ slotId: draftId(briefId, offering), phase: 'draft', briefId, host: HOST_FOR[offering], offering });
    }
  }
  const orders = [
    [0, 1, 2], [1, 2, 0], [2, 0, 1],
    [0, 2, 1], [2, 1, 0], [1, 0, 2],
  ];
  for (const [i, caseId] of BRIEFS.flatMap(caseIds).entries()) {
    const briefId = BRIEFS[Math.floor(i / 2)];
    for (const host of i % 2 ? [...HOSTS].reverse() : HOSTS) {
      const order = orders[(i + HOSTS.indexOf(host) * 3) % orders.length];
      for (const index of order) {
        const offering = OFFERINGS[index];
        add({ slotId: finalId(caseId, host, offering), phase: 'final', briefId, caseId, host, offering,
          draftSlot: offering === 'none' ? null : draftId(briefId, offering) });
      }
    }
  }
  return rows;
}

// Repeat 1 in the pinned native planner rotates [with_skill, without_skill] by this parity.
function pairSeed(caseId, skillFirst) {
  for (let seed = 0; seed < 256; seed++) {
    const even = parseInt(hash(`${seed}\0${caseId}`).slice(0, 8), 16) % 2 === 0;
    if (even === skillFirst) return seed;
  }
  throw new StudyError('No matching pair seed for this plan.');
}

function copilotBlocks(slots, candidates) {
  const kept = slots.filter(s => s.offering === 'none' || candidates.includes(s.offering));
  if (kept.length === 1) return []; // No native control-only command.
  const control = kept.findIndex(s => s.offering === 'none');
  const neighbors = [kept[control - 1], kept[control + 1]].filter(Boolean);
  const paired = neighbors.find(s => s.offering === 'skillforge') ?? neighbors[0];
  const pair = kept.filter(s => s === paired || s.offering === 'none');
  return kept.flatMap(s => {
    if (s === pair[0]) return [{ offering: paired.offering, seed: pairSeed(s.caseId, s === paired),
      slotIds: pair.map(row => row.slotId) }];
    return s === pair[1] ? [] : [{ offering: s.offering, seed: 0, slotIds: [s.slotId] }];
  });
}

function copilotPreviews(rows) {
  return BRIEFS.flatMap(caseIds).map(caseId => {
    const slots = rows.filter(s => s.caseId === caseId && s.host === 'copilot');
    return { caseId, both: copilotBlocks(slots, CREATORS), skillforgeOnly: copilotBlocks(slots, ['skillforge']),
      anthropicOnly: copilotBlocks(slots, ['anthropic']), neither: copilotBlocks(slots, []) };
  });
}

function parseJson(bytes) {
  try { return JSON.parse(utf8(bytes)); }
  catch { throw new StudyError('Expected JSON; input contents withheld.'); }
}
function fields(object, required, optional = []) {
  requireThat(object !== null && typeof object === 'object' && !Array.isArray(object)
    && required.every(key => Object.hasOwn(object, key))
    && Object.keys(object).every(key => required.includes(key) || optional.includes(key)),
  'Unexpected or missing fields; only the documented schema is accepted.');
}
const PUBLIC_DIR = path.dirname(fileURLToPath(import.meta.url));
const FILE_BYTES = 64 * 1024, TOTAL_BYTES = 256 * 1024;
const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\.|$)/i;
function localRoot(root) {
  const win = process.platform === 'win32';
  requireThat(typeof root === 'string' && root.length <= 4096 &&
    (win ? /^[a-z]:[\\/]/i : /^\/(?!\/)/).test(root), 'Expected an absolute local directory.');
  const parts = root.slice(path.parse(root).root.length).split(win ? /[\\/]/ : '/');
  requireThat(!parts.some(p => p === '.' || p === '..' || /[\\:*?"<>|\x00-\x1f]|[ .]$/.test(p) || deviceName.test(p)),
    'Invalid local directory.');
  return path.resolve(root);
}
function checkDirectory(dir) {
  const root = path.parse(dir).root;
  let current = root;
  requireThat(fs.lstatSync(current).isDirectory(), 'Expected an ordinary local directory.');
  for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    requireThat(fs.lstatSync(current).isDirectory(), 'Linked or non-directory input ancestor.');
  }
  requireThat(path.relative(dir, fs.realpathSync.native(dir)) === '', 'Redirected input directory.');
}

// Quiescent operator-owned directories only. Bound the descriptor read even if the file grows.
function localFile(root, name, limit, optional = false) {
  try {
    const dir = localRoot(root), file = path.join(dir, name);
    checkDirectory(dir);
    const stat = () => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    const before = stat();
    if (!before && optional) return null;
    requireThat(before?.isFile() && before.nlink === 1n, 'Expected an ordinary, non-linked input file.');
    requireThat(before.size > 0n && before.size <= BigInt(limit), 'Empty input or input byte limit exceeded.');
    const same = s => s?.isFile() && s.nlink === 1n && s.dev === before.dev && s.ino === before.ino &&
      s.size === before.size && s.mtimeNs === before.mtimeNs && s.ctimeNs === before.ctimeNs;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      requireThat(same(fs.fstatSync(fd, { bigint: true })), 'Input changed before reading.');
      const bytes = Buffer.alloc(Number(before.size));
      for (let offset = 0; offset < bytes.length;) {
        const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
        requireThat(n > 0, 'Input changed during read.');
        offset += n;
      }
      checkDirectory(dir);
      requireThat(same(fs.fstatSync(fd, { bigint: true })) && same(stat()), 'Input changed during read.');
      return bytes;
    } finally { fs.closeSync(fd); }
  } catch (error) {
    if (error instanceof StudyError) throw error;
    throw new StudyError('Cannot read local input; paths and contents withheld.');
  }
}
const localPublic = (name, limit) => localFile(PUBLIC_DIR, name, limit, true);

function inputBudget() {
  let remaining = TOTAL_BYTES;
  return (reader, ...args) => {
    const max = Math.min(FILE_BYTES, remaining);
    const value = reader(...args, max);
    if (value === null) return null;
    requireThat(typeof value === 'string' || Buffer.isBuffer(value) || value instanceof Uint8Array, 'Expected input bytes.');
    const length = Buffer.byteLength(value);
    requireThat(length > 0 && length <= max, 'Empty input or input byte limit exceeded.');
    remaining -= length;
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
  };
}

// Check the public manifest, not the preimages. Only the independent custodian can verify those.
function checkCommitment(bytes, inputs) {
  const c = parseJson(bytes);
  fields(c, ['version', 'briefsSha256', 'graderSha256', 'cases']);
  requireThat(c.version === 1 && isDigest(c.briefsSha256) && isDigest(c.graderSha256)
    && (!inputs['briefs.json'] || c.briefsSha256 === inputs['briefs.json'])
    && (!inputs['pack.mjs'] || c.graderSha256 === inputs['pack.mjs']), 'Public commitment does not match the brief/checker pins.');
  const expected = BRIEFS.flatMap(id => [`${id}-dev`, ...caseIds(id)]);
  requireThat(Array.isArray(c.cases) && c.cases.length === expected.length, 'Invalid public case commitments.');
  const prompts = new Set(), answers = new Set();
  const cases = c.cases.map((row, i) => {
    fields(row, ['id', 'promptSha256', 'fixtureSha256', 'answerSha256']);
    const { id, promptSha256, fixtureSha256, answerSha256 } = row;
    requireThat(id === expected[i] && [promptSha256, fixtureSha256, answerSha256].every(isDigest),
      'Invalid public case commitment.');
    prompts.add(promptSha256);
    answers.add(answerSha256);
    return { id, promptSha256, fixtureSha256, answerSha256 };
  });
  requireThat(prompts.size === c.cases.length && answers.size === c.cases.length, 'Duplicate prompt or shared answer commitment.');
  const manifest = { version: 1, briefsSha256: c.briefsSha256, graderSha256: c.graderSha256, cases };
  requireThat(bytes.equals(Buffer.from(canonical(manifest))), 'Expected exact canonical public manifest bytes.');
}

// Only these public inputs are read. Never discover cases, import a checker, or open a private pack.
function buildPlan(commitment, readPublic, read) {
  const inputs = {};
  for (const name of ['study.mjs', 'README.md', 'native.md', 'briefs.json', 'pack.mjs']) {
    const bytes = read(readPublic, name);
    inputs[name] = bytes === null ? null : hash(utf8(bytes).replace(/\r\n/g, '\n'));
    if (name === 'briefs.json' && bytes !== null) {
      const briefs = parseJson(bytes);
      requireThat(Array.isArray(briefs) && briefs.length === BRIEFS.length, 'Wrong public brief set.');
      for (const brief of briefs) {
        fields(brief, ['id', 'description']);
        requireThat(typeof brief.description === 'string' && brief.description.trim(), 'Missing public brief description.');
      }
      requireThat(BRIEFS.every((id, i) => briefs[i].id === id), 'Wrong public brief IDs or order.');
      inputs[name] = hash(canonical(briefs));
    }
  }
  const published = read(readPublic, 'commitment.json');
  if (published !== null) checkCommitment(published, inputs);
  const publishedDigest = published === null ? null : hash(published);
  requireThat(commitment === null || isDigest(commitment), 'Expected a lowercase SHA-256 commitment.');
  requireThat(!publishedDigest || !commitment || publishedDigest === commitment, 'Public commitment mismatch.');
  inputs.commitmentDigest = publishedDigest ?? commitment;
  const rows = schedule();
  const design = { schema: 1, inputs, design: { ...DESIGN, copilotPreviews: copilotPreviews(rows) }, rows };
  return { ...design, binding: Object.values(inputs).includes(null) ? 'PRELIMINARY' : 'BOUND',
    planDigest: digestOf(design) };
}
export function plan(commitment = null, readPublic = localPublic) {
  return buildPlan(commitment, readPublic, inputBudget());
}

const REASONS = {
  'author-failed': ['no-draft', 'invalid-draft', 'session-failed'],
  'infra-invalid': ['runtime', 'catalog', 'tools', 'snapshot', 'fixture', 'forced', 'contamination',
    'compatibility', 'session-error', 'collection', 'checker', 'harness'],
  'not-started': ['no-authorization', 'budget', 'host-unavailable', 'preflight-failed', 'no-candidate', 'stopped'],
  incompatible: ['skill-format', 'tool-surface'],
};
const DRAFT_STATUS = ['frozen', 'author-failed', 'timeout', 'infra-invalid', 'not-started'];
const FINAL_STATUS = ['graded', 'missing-output', 'unsafe-output', 'timeout', 'infra-invalid', 'not-started', 'incompatible'];
const started = row => row.status !== 'not-started' && row.status !== 'incompatible';
const eligible = row => ['frozen', 'graded', 'missing-output', 'unsafe-output'].includes(row.status);
const disposition = row => row.reason ? `${row.status}:${row.reason}` : row.status;

function checkRow(slot, row) {
  const draft = slot.phase === 'draft';
  const base = ['slotId', 'status', 'candidateDigest', 'elapsedMs', 'cost'];
  fields(row, draft ? base : [...base, 'lockDigest', 'selection', 'delivered', 'correct'], ['reason']);
  const check = (ok, message) => requireThat(ok, `${slot.slotId}: ${message}`);
  check((draft ? DRAFT_STATUS : FINAL_STATUS).includes(row.status), 'invalid status.');
  const reasons = REASONS[row.status];
  check(reasons ? reasons.includes(row.reason) : row.reason == null, 'invalid disposition reason.');
  check(row.candidateDigest === null || isDigest(row.candidateDigest), 'invalid candidate digest.');
  check(row.elapsedMs === null || (Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0), 'invalid elapsedMs.');
  check(row.cost === null || (Number.isFinite(row.cost) && row.cost >= 0 && row.cost <= Number.MAX_SAFE_INTEGER),
    'invalid cost.');
  if (!started(row)) check(row.cost === null && row.elapsedMs === null, 'unstarted session has measurements.');
  if (eligible(row) && row.elapsedMs !== null) check(row.elapsedMs <= LIMIT[slot.phase] * 1000, 'time limit exceeded.');
  if (draft) {
    check((row.status === 'frozen') === isDigest(row.candidateDigest), 'only a frozen first draft has a candidate.');
    check(row.reason !== 'no-candidate', 'not a draft disposition.');
    return;
  }
  check(isDigest(row.lockDigest), 'missing draft lock.');
  if (slot.offering === 'none') {
    check(row.candidateDigest === null && row.status !== 'incompatible', 'control cannot have a candidate or incompatibility.');
  }
  if (!started(row) || slot.offering === 'none') {
    check(row.selection === null, 'selection is not applicable.');
  } else {
    check(['selected', 'absent', 'unknown'].includes(row.selection), 'invalid automatic selection.');
    if (row.status === 'timeout' || row.reason === 'session-error') check(row.selection !== 'absent', 'incomplete telemetry is not absence.');
    if (row.status === 'infra-invalid' && !['checker', 'collection', 'session-error'].includes(row.reason)) {
      check(row.selection === 'unknown', 'selection not attributable to the offered snapshot.');
    }
  }
  check(row.delivered === null || typeof row.delivered === 'boolean', 'invalid delivery.');
  if (row.status === 'graded') {
    check(row.delivered === true && typeof row.correct === 'boolean', 'a grade requires delivery and a mechanical verdict.');
  } else if (row.status === 'missing-output' || row.status === 'unsafe-output') {
    check(row.delivered === false && row.correct === false, 'missing or unsafe output is not a deliverable and must fail.');
  } else {
    check(row.correct === null, 'excluded or unstarted row has a grade.');
    check(row.delivered !== false, 'negative delivery requires a completed missing-output or unsafe-output.');
    if (!started(row) || row.reason === 'collection') check(row.delivered === null, 'delivery was not measured.');
  }
}

function readLedger(study, envelopes) {
  requireThat(Array.isArray(envelopes) && envelopes.length <= DESIGN.sessions.maximum, 'Invalid receipt file count.');
  const slots = new Map(study.rows.map(slot => [slot.slotId, slot]));
  const rows = new Map();
  for (const file of envelopes) {
    requireThat(study.binding === 'BOUND', 'Preliminary plan cannot accept receipts.');
    fields(file, ['schema', 'planDigest', 'rows']);
    requireThat(file.schema === 1 && file.planDigest === study.planDigest, 'Evidence schema or plan digest mismatch.');
    requireThat(Array.isArray(file.rows) && file.rows.length > 0 && file.rows.length <= slots.size, 'Invalid receipt count.');
    for (const row of file.rows) {
      const slot = slots.get(row?.slotId);
      requireThat(slot, 'Unknown slot ID.');
      requireThat(!rows.has(slot.slotId), 'Duplicate slot ID; no retries or overriding receipts.');
      checkRow(slot, row);
      rows.set(slot.slotId, row);
    }
  }
  const drafts = study.rows.filter(slot => slot.phase === 'draft').map(slot => rows.get(slot.slotId));
  // Costs may arrive late; it is the six terminal dispositions and artifact identities that must not change.
  const lockDigest = drafts.every(Boolean) ? digestOf({ planDigest: study.planDigest,
    drafts: drafts.map(row => [row.slotId, row.status, row.reason ?? null, row.candidateDigest]) }) : null;
  for (const slot of study.rows) {
    const row = rows.get(slot.slotId);
    if (!row || slot.phase !== 'final') continue;
    requireThat(lockDigest && row.lockDigest === lockDigest, 'Final evidence does not match the complete six-draft lock.');
    const candidate = slot.draftSlot ? rows.get(slot.draftSlot).candidateDigest : null;
    requireThat(row.candidateDigest === candidate, 'Final candidate differs from the frozen draft or control.');
    if (slot.draftSlot && candidate === null) {
      requireThat(row.status === 'not-started' && row.reason === 'no-candidate', 'No frozen candidate for this slot.');
    } else {
      requireThat(row.reason !== 'no-candidate', 'Incorrect no-candidate disposition.');
    }
  }
  return { rows, lockDigest };
}

function counts(values) {
  const result = {};
  for (const value of values) result[value] = (result[value] ?? 0) + 1;
  return result;
}
function measure(attempts, key, noReceipt) {
  const known = attempts.map(row => row[key]).filter(value => value !== null);
  const sumKnown = known.length ? known.reduce((a, b) => a + b, 0) : null;
  const unknown = attempts.length - known.length;
  return { sumKnown, reported: known.length, unknownStarted: unknown,
    total: unknown || noReceipt ? null : sumKnown };
}
const rate = (n, denominator) => denominator ? 100 * n / denominator : null;
function summarize(slots, ledger) {
  const rows = slots.map(slot => ledger.get(slot.slotId)).filter(Boolean);
  const attempts = rows.filter(started);
  const valid = rows.filter(eligible);
  const excluded = rows.filter(row => !eligible(row));
  const noReceipt = slots.length - rows.length;
  return { scheduled: slots.length, 'NOT RUN': noReceipt, started: attempts.length,
    documentedUnstarted: rows.length - attempts.length, eligible: valid.length, excluded: excluded.length,
    dispositions: counts(rows.map(disposition)), exclusionReasons: counts(excluded.map(disposition)),
    elapsedMs: measure(attempts, 'elapsedMs', noReceipt), cost: measure(attempts, 'cost', noReceipt) };
}

function armReport(slots, ledger) {
  const { phase, host, offering } = slots[0];
  const summary = summarize(slots, ledger);
  const rows = slots.map(slot => ledger.get(slot.slotId)).filter(Boolean);
  const failures = rows.filter(row => started(row) && (row.status !== 'frozen' && row.correct !== true));
  const arm = { phase, host, offering, ...summary, costUnit: BUDGET[host].unit,
    failures: counts(failures.map(row => row.status === 'graded' ? 'wrong-output' : disposition(row))) };
  if (phase === 'draft') return arm;
  const attempts = rows.filter(started);
  const selected = attempts.filter(row => row.selection === 'selected').length;
  const absent = attempts.filter(row => row.selection === 'absent').length;
  const delivered = attempts.filter(row => row.delivered === true).length;
  const missing = attempts.filter(row => row.status === 'missing-output').length;
  const unsafe = attempts.filter(row => row.status === 'unsafe-output').length;
  const passed = rows.filter(row => row.correct === true).length;
  return { ...arm,
    correctness: { passed, failed: summary.eligible - passed, pct: rate(passed, summary.eligible),
      startedMissingAsFailPct: rate(passed, attempts.length) },
    delivery: { delivered, missing, unsafe, unknown: attempts.length - delivered - missing - unsafe,
      knownPct: rate(delivered, delivered + missing + unsafe) },
    selection: offering === 'none' ? null : { selected, absent, unknown: attempts.length - selected - absent,
      knownPct: rate(selected, selected + absent) } };
}

function acrossBriefs(briefs, bound, missingAsFail) {
  const values = briefs.map(row => row.deltaPp).filter(value => value !== null);
  const n = values.length;
  const mean = n ? values.reduce((a, b) => a + b, 0) / n : null;
  let interval95Pp = null;
  if (!missingAsFail && n === BRIEFS.length) {
    // Two-sided Hoeffding, alpha = .05; one independent bounded observation per brief, not per case.
    const radius = (2 * bound) * Math.sqrt(Math.log(2 / 0.05) / (2 * n));
    interval95Pp = [Math.max(-bound, mean - radius), Math.min(bound, mean + radius)];
  }
  const result = { independentBriefs: n, meanPp: mean, rangePp: n ? [Math.min(...values), Math.max(...values)] : null,
    interval95Pp, interpretation: !n ? 'NO RESULT' : missingAsFail ? 'SENSITIVITY ONLY; NO INFERENCE' : 'DESCRIPTIVE ONLY; INCONCLUSIVE' };
  if (missingAsFail) {
    const shifts = briefs.map(b => b.changeFromValidOnlyPp).filter(value => value !== null);
    result.changeFromValidOnlyPp = n && shifts.length === n ? shifts.reduce((a, b) => a + b, 0) / n : null;
  }
  return result;
}

function pairedAnalysis(ledger, missingAsFail) {
  function contrast(arms) {
    const fourWay = arms.length === 4;
    const observedKey = fourWay ? 'observedGroups' : 'observedPairs';
    const imputedKey = fourWay ? 'imputedGroups' : 'imputedPairs';
    const briefs = BRIEFS.map(briefId => {
      const groups = [];
      for (const id of caseIds(briefId)) {
        const rows = arms.map(([host, offering]) => ledger.get(finalId(id, host, offering)));
        if (!rows.every(row => row && started(row))) continue;
        const imputed = !rows.every(eligible);
        if (imputed && !missingAsFail) continue;
        const scores = rows.map(row => eligible(row) ? Number(row.correct) : 0);
        const [a, b, c, d] = scores;
        groups.push({ id, scores, imputed, effect: (a - b) - (fourWay ? c - d : 0) });
      }
      const observed = groups.filter(g => !g.imputed), imputed = groups.filter(g => g.imputed);
      const delta = subset => rate(subset.reduce((sum, g) => sum + g.effect, 0), subset.length);
      const pairs = groups.length;
      const common = { briefId, matchedCases: groups.map(g => g.id), pairs,
        [observedKey]: observed.length, [imputedKey]: imputed.length,
        observedDeltaPp: delta(observed), imputedDeltaPp: delta(imputed), deltaPp: delta(groups) };
      if (missingAsFail) common.changeFromValidOnlyPp = observed.length ? common.deltaPp - common.observedDeltaPp : null;
      if (fourWay) {
        const lift = index => rate(groups.reduce((sum, { scores }) => sum + scores[index] - scores[index + 1], 0), pairs);
        return { ...common, copilotSkillforgeLiftPp: lift(0), claudeAnthropicLiftPp: lift(2) };
      }
      const tally = (a, b) => groups.filter(({ scores }) => scores[0] === a && scores[1] === b).length;
      const leftOnly = tally(1, 0), rightOnly = tally(0, 1), both = tally(1, 1);
      return { ...common, leftOnly, rightOnly, both, neither: tally(0, 0),
        leftCorrectPct: rate(leftOnly + both, pairs), rightCorrectPct: rate(rightOnly + both, pairs) };
    });
    const total = key => briefs.reduce((sum, b) => sum + b[key], 0);
    return { briefs, acrossBriefs: { ...acrossBriefs(briefs, fourWay ? 200 : 100, missingAsFail),
      [observedKey]: total(observedKey), [imputedKey]: total(imputedKey) } };
  }
  const compare = (host, left, right) => contrast([[host, left], [host, right]]);
  const hosts = Object.fromEntries(HOSTS.map(host => [host, {
    skillforgeMinusAnthropic: compare(host, 'skillforge', 'anthropic'),
    skillforgeMinusNone: compare(host, 'skillforge', 'none'),
    anthropicMinusNone: compare(host, 'anthropic', 'none'),
  }]));
  const nativeLiftDifference = contrast([['copilot', 'skillforge'], ['copilot', 'none'], ['claude', 'anthropic'], ['claude', 'none']]);
  return { hosts, nativeLiftDifference };
}

export function report(study, envelopes = []) {
  const { rows, lockDigest } = readLedger(study, envelopes);
  const arms = [];
  for (const phase of ['draft', 'final']) {
    for (const host of HOSTS) {
      for (const offering of OFFERINGS) {
        const slots = study.rows.filter(s => s.phase === phase && s.host === host && s.offering === offering);
        if (slots.length) arms.push(armReport(slots, rows));
      }
    }
  }
  const spending = Object.fromEntries(HOSTS.map(host => {
    const slots = study.rows.filter(s => s.host === host);
    const { cost, started, 'NOT RUN': noReceipt } = summarize(slots, rows);
    const overCeiling = cost.sumKnown !== null && cost.sumKnown > BUDGET[host].ceiling;
    return [host, { ...BUDGET[host], ...cost, started, noReceipt,
      spendStatus: overCeiling ? 'REPORTED OVER CEILING' : cost.total === null ? 'UNKNOWN' : 'REPORTED WITHIN CEILING' }];
  }));
  const hasFinalStart = study.rows.some(s => s.phase === 'final' && rows.has(s.slotId) && started(rows.get(s.slotId)));
  const validOnly = hasFinalStart ? pairedAnalysis(rows, false) : null;
  const comparisons = validOnly ? [...Object.values(validOnly.hosts).flatMap(Object.values), validOnly.nativeLiftDifference] : [];
  const slots = study.rows.map(({ sequence, slotId }) => {
    const row = rows.get(slotId);
    return { sequence, slotId, status: row?.status ?? 'NOT RUN', reason: row ? row.reason ?? null : 'no-receipt' };
  });
  return { schema: 1, binding: study.binding, planDigest: study.planDigest, lockDigest, plannedSessions: DESIGN.sessions,
    status: !rows.size ? 'NOT RUN' : rows.size === study.rows.length ? 'ALL SLOTS ACCOUNTED FOR' : 'PARTIAL RECEIPTS',
    outcome: comparisons.some(c => c.acrossBriefs.independentBriefs) ? 'EXPLORATORY PAIRED ESTIMATES' : 'NO RESULT',
    counts: { scheduled: study.rows.length, receipts: rows.size, 'NOT RUN': study.rows.length - rows.size,
      started: [...rows.values()].filter(started).length }, slots, arms, spending,
    validOnly, startedMissingAsFail: hasFinalStart ? pairedAnalysis(rows, true) : null,
    limits: [
      'NOT RUN denotes no receipt, not verified zero spend. Incompatible and explicitly unstarted slots are separate; neither is imputed.',
      'Delivery and automatic selection are not correctness. Absent requires complete telemetry; no negative prompts or specificity estimate.',
      'Valid-only interval: 95% two-sided Hoeffding for three independent bounded brief means, conditional on observed support. Independence and nonselective missingness are not established. These chosen briefs do not generalize; no ranking or parity claim.',
      'Started missing-as-fail is an imputed scenario, not a direction-of-effect finding. A four-way native lift difference does not isolate creator quality.',
      'This offline report validates bindings, not the truth, chronology or completeness of operator evidence. No billing cap is enforced here.',
    ] };
}

export function main(args, readPublic = localPublic, readEvidence = localFile) {
  const [command, ...rest] = args;
  requireThat(command === 'plan' || command === 'report', 'Usage: node study.mjs plan|report [--commitment SHA256] [--receipts-root LOCAL_DIR BASENAME.json ...]');
  let commitment = null;
  if (rest[0] === '--commitment') {
    rest.shift();
    commitment = rest.shift();
    requireThat(isDigest(commitment), 'Expected a lowercase SHA-256 commitment.');
  }
  requireThat(command === 'report' || !rest.length, 'Plan does not take evidence.');
  let root;
  if (rest.length) {
    requireThat(rest.shift() === '--receipts-root', 'Evidence needs an explicit --receipts-root and basenames.');
    root = localRoot(rest.shift());
    requireThat(rest.length > 0 && rest.length <= DESIGN.sessions.maximum, 'Invalid receipt file count.');
    requireThat(rest.every(name => typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,122}\.json$/i.test(name)
      && !deviceName.test(name)), 'Invalid receipt basename.');
    requireThat(new Set(rest.map(s => s.toLowerCase())).size === rest.length, 'Duplicate receipt basename.');
  }
  const read = inputBudget();
  const study = buildPlan(commitment, readPublic, read);
  if (command === 'plan') return study;
  requireThat(!rest.length || study.binding === 'BOUND', 'Preliminary plan cannot accept receipts.');
  const files = rest.map(name => {
    let bytes;
    try { bytes = read(readEvidence, root, name); }
    catch (error) {
      if (error instanceof StudyError) throw error;
      throw new StudyError('Cannot read receipt; path withheld.');
    }
    return parseJson(bytes);
  });
  return report(study, files);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { console.log(JSON.stringify(main(process.argv.slice(2)), null, 2)); }
  catch (error) {
    console.error(error instanceof StudyError ? error.message : 'Cannot read study input; paths and contents withheld.');
    process.exitCode = 1;
  }
}
