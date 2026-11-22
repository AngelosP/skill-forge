// The CLI reads public material only. Live calls are explicit, one previewed block at a time.
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { report as receiptReport } from '../study.mjs';
import * as claude from '../claude-slot.mjs';
import { allocation, accounting, collectCopilot, collectClaude, checkPreview, nativeArgs, stockPins,
  local, disjoint, privateRoot, bytes, read, mkdir, put, save, names, inventory, treeDigest, copyListed, exists, contaminationReason } from '../execute-study.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '../../../..');
const stock = path.join(repo, 'tools', 'copilot-skill-creator');
const launcherRel = path.join('skills', 'copilot-skill-creator', 'scripts', 'skillforge.ps1');
const official = path.resolve(repo, '../skill-creator-comparison/anthropic-skills/skills/skill-creator');
const sha = b => createHash('sha256').update(b).digest('hex');
const digest = value => sha(JSON.stringify(value));
const canonical = v => JSON.stringify(v, null, 2) + '\n';
const text = b => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s) && s.length === 64;
const same = (a, b) => typeof b === 'string' && path.isAbsolute(b) && path.relative(a, b) === '';
const sorted = a => [...a].sort();
const empty = a => Array.isArray(a) && !a.length;
const count = n => Number.isSafeInteger(n) && n >= 0;
const idName = s => s.replaceAll(':', '_');
function need(ok, message) { if (!ok) throw new Error(message); }
function fields(o, keys) {
  need(o && [null, Object.prototype].includes(Object.getPrototypeOf(o)) &&
    Reflect.ownKeys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k) && 'value' in Object.getOwnPropertyDescriptor(o, k)),
  'expected only documented data fields');
}
const files = { 'signal-debounce': 'signals.json', 'seat-rotation': 'seats.json', 'folder-rollup': 'folders.json' };
const ids = Object.keys(files), hosts = ['copilot', 'claude'], creators = ['skillforge', 'anthropic'], arms = [...creators, 'none'];
const cases = id => [`${id}-a`, `${id}-b`], draftId = (id, arm) => `draft:${id}:${arm}`;
const finalId = (id, host, arm) => `final:${id}:${host}:${arm}`;
const sources = ['operator.mjs', 'protocol.md', 'pack.mjs', 'briefs.json', '../pack.mjs', '../study.mjs', '../execute-study.mjs',
  '../claude-slot.mjs', '../claude-native.mjs'];
const design = {
  id: 'cc16-followup', creators: {
    skillforge: { version: '0.2.0', repo: 'AngelosP/my-copilot-config', rev: 'd7be635e127c44d7399ff74b1a08f0c1884b27d2', tree: '5e520992d6d4410a9b8c998842a6edc65865805f' },
    anthropic: { repo: 'anthropics/skills', rev: '2dd6bcc0a4733ede749ff44362114a650b66c33a', tree: '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8' },
  }, hosts: {
    copilot: { sdk: '1.0.34', runtime: '1.0.112', protocol: 3, requestedModel: 'claude-haiku-4.5',
      binarySha256: '29b87c03b2a8c0342c5c72d3a2c25414012945d4092d8a32bfb27f05597e8d1c',
      transport: 'installed skills/copilot-skill-creator/scripts/skillforge.ps1; pinned SKILLFORGE_ROOT', tools: ['view', 'glob', 'grep', 'create', 'edit'] },
    claude: { claudeCode: '2.1.326', requestedModel: 'claude-haiku-4-5-20251001',
      binarySha256: '44e85ac6d3e36b924a0d631d3f69c13a6907491115d71e97c8eb6160c82b2aed',
      transport: '../claude-slot.mjs#runFollowupClaudeSlot', tools: ['Read', 'Glob', 'Grep', 'Write', 'Edit'],
      restricted: true, permissionMode: 'dontAsk', maxTurns: 8, maxUsd: 0.15,
      builtinNames: ['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring'] },
  }, budgets: { copilot: { unit: 'Copilot AI credits', monitoredThreshold: 1500 },
    claude: { unit: 'USD', monitoredThreshold: 12, reservePerCommand: 0.15, release: 'Replace hold by complete attributable terminal API estimate; not actual billing' } },
  sessions: { draft: 6, final: 36, maximum: 42, retries: 0, repairs: 0, interviews: 0, judges: 0 },
  maxSeconds: { draft: 300, final: 180 }, activation: 'auto', repeats: 1, concurrency: 1,
  outputs: files, scoring: 'followup/pack.mjs#run grade; exact root output; pass iff all independent content and order checks pass',
  analysis: 'Case-matched within host, one reused control; equal-weight brief means, observed range, two-sided bounded Hoeffding 95% for three independent brief means. Separate started-missing-as-fail sensitivity.',
  practicalThresholdPp: 10,
};

function schedule() {
  const rows = [], add = data => rows.push({ sequence: rows.length + 1, ...data });
  ids.forEach((briefId, i) => (i % 2 ? [...creators].reverse() : creators).forEach(offering =>
    add({ slotId: draftId(briefId, offering), phase: 'draft', briefId, host: hosts[creators.indexOf(offering)], offering })));
  const orders = ['012', '120', '201', '021', '210', '102'];
  ids.flatMap(cases).forEach((caseId, i) => {
    const briefId = ids[Math.floor(i / 2)];
    for (const host of (i % 2 ? [...hosts].reverse() : hosts)) {
      for (const k of orders[(i + 3 * hosts.indexOf(host)) % 6]) {
        const offering = arms[k];
        add({ slotId: finalId(caseId, host, offering), phase: 'final', briefId, caseId, host, offering,
          draftSlot: offering === 'none' ? null : draftId(briefId, offering) });
      }
    }
  });
  return rows;
}
function branches(rows) {
  return ids.flatMap(cases).map(caseId => {
    const group = rows.filter(s => s.caseId === caseId && s.host === 'copilot');
    function blocks(eligible) {
      const kept = group.filter(s => s.offering === 'none' || eligible.includes(s.offering));
      if (kept.length < 2) return [];
      const n = kept.findIndex(s => s.offering === 'none');
      const neighbors = [kept[n - 1], kept[n + 1]].filter(Boolean);
      const mate = neighbors.find(s => s.offering === 'skillforge') ?? neighbors[0], left = Math.min(n, kept.indexOf(mate));
      let seed = 0;
      while ((parseInt(sha(`${seed}\0${caseId}`).slice(0, 8), 16) % 2 === 0) !== (kept[left] === mate)) seed++;
      return kept.flatMap((s, i) => i === left ? [{ offering: mate.offering, seed, slotIds: kept.slice(i, i + 2).map(s => s.slotId) }] :
        i === left + 1 ? [] : [{ offering: s.offering, seed: 0, slotIds: [s.slotId] }]);
    }
    return { caseId, both: blocks(creators), skillforgeOnly: blocks(['skillforge']), anthropicOnly: blocks(['anthropic']), neither: [] };
  });
}
function briefs() {
  const list = read(path.join(here, 'briefs.json'));
  need(Array.isArray(list) && equal(list.map(b => b.id), ids), 'wrong public briefs');
  for (const b of list) {
    fields(b, ['id', 'description']);
    need(typeof b.description === 'string' && b.description.length < 12000 && b.description.includes(files[b.id]), 'wrong brief description');
  }
  return list;
}
function authorPrompt(b, host) {
  const packet = `${b.description}\n\nDeliver one passive file-only Agent Skill named ${b.id}. Use SKILL.md and optional passive text references only. Do not include scripts, hooks, tool grants, external resources or evals. One draft only, with no follow-up questions or revisions.`;
  return host === 'claude' ? `Use the offered skill-creator skill to author the requested skill. Save its files under the precreated ${b.id}/ folder in your working directory.\n\n${packet}` : packet;
}
function marker(b, briefList, grader) {
  const m = JSON.parse(text(b));
  fields(m, ['version', 'briefsSha256', 'graderSha256', 'cases']);
  need(m.version === 1 && m.briefsSha256 === sha(canonical(briefList)) &&
    m.graderSha256 === sha(text(grader).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')), 'marker does not match public briefs/checker');
  const expected = ids.flatMap(id => [`${id}-dev`, ...cases(id)]);
  need(equal(m.cases.map(r => r.id), expected), 'wrong commitment case set');
  for (const r of m.cases) {
    fields(r, ['id', 'promptSha256', 'fixtureSha256', 'answerSha256']);
    need([r.promptSha256, r.fixtureSha256, r.answerSha256].every(hex), 'bad case commitment');
  }
  for (const k of ['promptSha256', 'fixtureSha256', 'answerSha256']) need(new Set(m.cases.map(r => r[k])).size === expected.length, 'duplicate commitment');
  const exact = { version: 1, briefsSha256: m.briefsSha256, graderSha256: m.graderSha256,
    cases: m.cases.map(({ id, promptSha256, fixtureSha256, answerSha256 }) => ({ id, promptSha256, fixtureSha256, answerSha256 })) };
  need(b.equals(Buffer.from(canonical(exact))), 'expected canonical marker bytes');
  return m;
}
export function plan(commitmentDigest = null) {
  need(commitmentDigest === null || hex(commitmentDigest), 'lowercase SHA-256 required');
  const inputs = {}, rows = schedule();
  for (const f of sources) {
    const p = path.join(here, f);
    inputs[f] = exists(p) ? sha(bytes(p, 1024 * 1024)) : null;
  }
  const published = path.join(here, 'commitment.json'), list = inputs['briefs.json'] ? briefs() : null;
  if (exists(published)) {
    const b = bytes(published, 65536); marker(b, list, bytes(path.join(here, 'pack.mjs')));
    need(!commitmentDigest || sha(b) === commitmentDigest, 'public commitment mismatch');
    commitmentDigest = sha(b);
  }
  inputs.commitmentDigest = commitmentDigest;
  const base = { schema: 1, inputs, design: { ...design, copilotPreviews: branches(rows) }, rows };
  const bound = !Object.values(inputs).includes(null) && exists(published) && typeof claude.runFollowupClaudeSlot === 'function';
  return { ...base, binding: bound ? 'BOUND' : 'PRELIMINARY', planDigest: digest(base) };
}

const observed = r => ['graded', 'missing-output', 'unsafe-output'].includes(r.status);
const started = r => !['not-started', 'incompatible'].includes(r.status);
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
function contrasts(rows, sensitivity) {
  const ledger = new Map(rows.map(r => [r.slotId, r]));
  function compare(legs) {
    const briefs = ids.map(briefId => {
      const groups = [];
      for (const caseId of cases(briefId)) {
        const match = legs.map(([host, arm]) => ledger.get(finalId(caseId, host, arm)));
        if (!match.every(r => r && started(r))) continue;
        const imputed = !match.every(observed);
        if (imputed && !sensitivity) continue;
        const [a, b, c = 0, d = 0] = match.map(r => Number(r.correct === true));
        groups.push({ caseId, delta: 100 * (a - b - c + d), imputed });
      }
      const delta = subset => avg(subset.map(g => g.delta)), good = groups.filter(g => !g.imputed), other = groups.filter(g => g.imputed);
      return { briefId, matchedCases: groups.map(g => g.caseId), observedGroups: good.length, imputedGroups: other.length,
        observedDeltaPp: delta(good), imputedDeltaPp: delta(other), deltaPp: delta(groups) };
    });
    const v = briefs.map(b => b.deltaPp).filter(n => n !== null), meanPp = avg(v), bound = legs.length * 50;
    const radius = 2 * bound * Math.sqrt(Math.log(40) / (2 * ids.length));
    return { briefs, acrossBriefs: { independentBriefs: v.length, meanPp, rangePp: v.length ? [Math.min(...v), Math.max(...v)] : null,
      interval95Pp: !sensitivity && v.length === ids.length ? [Math.max(-bound, meanPp - radius), Math.min(bound, meanPp + radius)] : null } };
  }
  return { hosts: Object.fromEntries(hosts.map(h => [h, {
    skillforgeMinusAnthropic: compare([[h, 'skillforge'], [h, 'anthropic']]), skillforgeMinusNone: compare([[h, 'skillforge'], [h, 'none']]),
    anthropicMinusNone: compare([[h, 'anthropic'], [h, 'none']]),
  }])), nativeLiftDifference: compare([['copilot', 'skillforge'], ['copilot', 'none'], ['claude', 'anthropic'], ['claude', 'none']]) };
}
const envelope = (p, rows) => ({ schema: 1, planDigest: p.planDigest, rows });
function validated(p, envelopes) {
  const slots = new Map(p.rows.map(s => [s.slotId, s]));
  return receiptReport(p, envelopes.map(e => ({ ...e, rows: e.rows.map(r => {
    if (!Object.hasOwn(r, 'estimatedUsd')) return r;
    const { estimatedUsd, ...original } = r;
    need(slots.get(r.slotId)?.host === 'claude' && started(r) && Number.isFinite(estimatedUsd) && estimatedUsd >= 0, 'bad terminal estimate');
    return original;
  }) })));
}
export function report(p = plan(), envelopes = []) {
  // Reuse the frozen receipt validator/arm summaries, not its v1 brief-specific contrasts.
  const base = validated(p, envelopes), rows = envelopes.flatMap(e => e.rows);
  const hasFinal = rows.some(r => r.slotId.startsWith('final:') && started(r));
  const validOnly = hasFinal ? contrasts(rows, false) : null;
  const measured = validOnly && [...Object.values(validOnly.hosts).flatMap(Object.values), validOnly.nativeLiftDifference]
    .some(c => c.acrossBriefs.independentBriefs);
  const byId = new Map(rows.map(r => [r.slotId, r]));
  const slots = base.slots.map((s, i) => {
    const r = byId.get(s.slotId), { phase, host } = p.rows[i];
    return { ...s, elapsedMs: r?.elapsedMs ?? null, cost: r?.cost ?? null, costUnit: design.budgets[host].unit,
      ...(host === 'claude' ? { estimatedUsd: r?.estimatedUsd ?? null } : {}),
      ...(phase === 'final' ? { gradeEligible: r ? observed(r) : null, delivered: r?.delivered ?? null,
        correct: r?.correct ?? null, selection: r?.selection ?? null } : {}) };
  });
  const claudeStarts = slots.filter((s, i) => p.rows[i].host === 'claude' && byId.has(s.slotId) && started(byId.get(s.slotId)));
  const estimates = claudeStarts.map(s => s.estimatedUsd).filter(n => n !== null);
  return { ...base, slots, claudeApiEstimates: { unit: 'API-equivalent USD (not actual charges)',
    sumKnown: estimates.length ? estimates.reduce((a, b) => a + b, 0) : null, reported: estimates.length, unknownStarted: claudeStarts.length - estimates.length },
    validOnly, startedMissingAsFail: hasFinal ? contrasts(rows, true) : null,
    practicalThresholdPp: design.practicalThresholdPp, outcome: measured ? 'EXPLORATORY PAIRED ESTIMATES' : 'NO RESULT' };
}

function archived(d) {
  const p = plan(d);
  need(p.binding === 'BOUND' && equal(read(path.join(here, 'preregistration.json')), p), 'archive the exact bound plan first');
  return p;
}
export function prepare(commitmentDigest) {
  need(hex(commitmentDigest), 'exact independent marker digest required');
  const p = plan(commitmentDigest), f = path.join(here, 'preregistration.json');
  need(p.binding === 'BOUND', 'both public bindings and named transports must exist');
  if (!exists(f)) save(f, p); // Publish only the hash-bound protocol; never prepare a case or replace a plan.
  return archived(commitmentDigest).planDigest;
}
function canaryGate(c) {
  fields(c, creators);
  for (const k of creators) {
    fields(c[k], ['passed', 'evidenceSha256']);
    need(c[k].passed === true && hex(c[k].evidenceSha256), 'both creator development canaries must pass first');
  }
  need(c.skillforge.evidenceSha256 !== c.anthropic.evidenceSha256, 'distinct canary attestations required');
}
export function stage(o) {
  fields(o, ['runRoot', 'pack', 'commitmentDigest', 'canaries']); canaryGate(o.canaries);
  const runRoot = local(o.runRoot), pack = local(o.pack), op = path.join(runRoot, 'operator');
  need(hex(o.commitmentDigest) && disjoint(op, pack) && disjoint(repo, runRoot) && disjoint(repo, pack), 'wrong roots or marker digest');
  privateRoot(runRoot); privateRoot(pack);
  const p = archived(o.commitmentDigest);
  need(sha(bytes(path.join(pack, 'commitment.json'), 65536)) === p.inputs.commitmentDigest, 'private pack differs from published marker');
  mkdir(op); mkdir(path.join(op, 'blocks')); mkdir(path.join(op, 'collections'));
  save(path.join(op, 'binding.json'), { runRoot, pack, planDigest: p.planDigest, commitmentDigest: o.commitmentDigest, canaries: o.canaries });
  return p.planDigest;
}

function installedLauncher() {
  return path.join(local(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot')), launcherRel);
}
function stockArgs(c, dry) {
  if (c.slot.phase === 'final') return nativeArgs(c, dry);
  return ['create', c.prompt, '--out', c.authored, '--record', c.recordDir, '--sandbox-root', c.sandbox, '--model', c.model,
    '--timeout', '300', '--no-interview', '--max-repairs', '0', ...(dry ? ['--dry-run'] : []), '--json'];
}
function invokeStock(c, dry, p) {
  stockPins(p);
  const launcher = installedLauncher();
  need(bytes(launcher).equals(bytes(path.join(repo, launcherRel))), 'installed launcher differs from verified stock');
  const env = { SKILLFORGE_ROOT: stock };
  for (const k of ['SystemRoot', 'SystemDrive', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
    'HOMEDRIVE', 'HOMEPATH', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP', 'USERNAME', 'OS']) if (process.env[k]) env[k] = process.env[k];
  const r = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', launcher, ...stockArgs(c, dry)],
    { cwd: c.dir, env, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (!dry) { put(path.join(c.dir, 'stdout.txt'), r.stdout ?? ''); put(path.join(c.dir, 'stderr.txt'), r.stderr ?? ''); }
  need(!r.error && !r.signal && Number.isInteger(r.status), 'native closure uncertain; never replay');
  let data = null;
  try { data = JSON.parse(r.stdout); } catch { /* A failed create can report its error on stderr only. */ }
  return { code: r.status, data };
}
const claudeArgs = (c, dryRun) => ({ workspace: c.workspace, recordDir: c.recordDir, skillDir: c.candidateDir,
  skillName: c.slot.phase === 'draft' ? 'skill-creator' : c.slot.draftSlot ? c.slot.briefId : 'none',
  prompt: c.prompt, authoring: c.slot.phase === 'draft', slotId: c.slot.slotId, planDigest: c.binding.planDigest,
  amendmentSha256: c.binding.planDigest, candidateDigest: c.candidateDigest, fixtureSha256: c.pins.fixtureSha256, maxUsd: c.maxUsd, dryRun });
async function invokeClaude(c, dry) {
  const { runFollowupClaudeSlot } = claude;
  need(typeof runFollowupClaudeSlot === 'function', 'named followup Claude transport unavailable');
  return runFollowupClaudeSlot(claudeArgs(c, dry));
}
function checkDry(c, r) {
  if (c.slot.host === 'copilot') {
    if (c.slot.phase === 'final') return checkPreview(c, r);
    const d = r.data;
    need(r.code === 0 && d?.schemaVersion === 1 && d.command === 'create' && d.dryRun === true && d.maxSessions === 1 &&
      d.interview === false && d.maxRepairs === 0 && d.model === c.model && d.name === c.slot.briefId && empty(d.contextFiles) &&
      same(c.authored, d.skillDir) && same(c.sandbox, d.sandboxRoot) && same(c.recordDir, d.record), 'wrong stock create preview');
  } else {
    const cmd = r.command, h = design.hosts.claude;
    need(r.status === 'dry-run' && r.started === false && r.cost === null && r.planDigest === c.binding.planDigest &&
      r.amendmentSha256 === c.binding.planDigest && r.slotId === c.slot.slotId && r.candidateDigest === c.candidateDigest &&
      r.promptSha256 === c.pins.promptSha256 && r.fixtureSha256 === c.pins.fixtureSha256 && r.preflightOK && r.catalogOK && r.toolsOK &&
      r.uncontaminated && r.cleanup?.rootExitedCleanly && r.cleanup.descendantsAbsent && r.cleanup.privateStageRemoved &&
      hex(cmd?.commandDigest) && cmd.model === c.model && cmd.seconds === design.maxSeconds[c.slot.phase] && cmd.maxUsd === c.maxUsd &&
      cmd.maxTurns === h.maxTurns && cmd.restricted && cmd.permissionMode === h.permissionMode && cmd.localCommand === '/context' &&
      equal(sorted(cmd.tools), sorted([...h.tools, ...(c.candidateDir ? ['Skill'] : [])])), 'Claude no-send preflight not cleared');
  }
}
const blankDraft = s => ({ slotId: s.slotId, candidateDigest: null, cost: null, elapsedMs: null });
function freeze(c, row, evidence) {
  let source, directories = [];
  try {
    source = inventory(c.authored, directories);
    if (!source.some(f => f.path === 'SKILL.md')) return Object.assign(row, { status: 'author-failed', reason: 'no-draft' });
    const passivePath = p => p.split('/').every(n => /^[a-z0-9][a-z0-9_.-]{0,95}$/i.test(n) &&
      !/^(?:evals|scripts|hooks|agents|commands|plugins|skills|credentials)$/i.test(n));
    need(source.every(f => passivePath(f.path) && /\.(md|txt|json|csv|tsv)$/i.test(f.path)) && directories.every(passivePath),
      'non-passive draft layout');
    const map = new Map(source.map(f => [f.path, bytes(path.join(c.authored, f.path), 256 * 1024)]));
    claude.offline.passive(map, c.slot.briefId, treeDigest(source));
  } catch { return Object.assign(row, { status: 'author-failed', reason: 'invalid-draft' }); }
  if (!exists(c.frozen)) {
    if (!exists(path.dirname(c.frozen))) mkdir(path.dirname(c.frozen));
    mkdir(c.frozen); for (const d of directories) mkdir(path.join(c.frozen, d)); copyListed(c.authored, c.frozen, source);
  }
  const copied = [];
  need(equal(inventory(c.frozen, copied), source) && equal(copied, directories), 'frozen copy differs; stop');
  Object.assign(evidence, { files: source, directories });
  return Object.assign(row, { status: 'frozen', candidateDigest: treeDigest(source) });
}
function stockDraft(c, result) {
  const row = blankDraft(c.slot), name = c.slot.briefId, records = names(c.recordDir);
  need(records.length === 1 && new RegExp(`^\\d{8}-\\d{6}-create-${name}-[0-9a-f]{4}$`).test(records[0]), 'no attributable draft record; do not replay');
  const dir = path.join(c.recordDir, records[0]), sessions = path.join(dir, 'sessions'), trial = path.join(sessions, '01-draft');
  need(equal(names(sessions), ['01-draft']), 'unexpected author session count');
  const r = read(path.join(trial, 'session.json')), eb = bytes(path.join(trial, 'events.jsonl'), 32 * 1024 * 1024);
  need(r.schemaVersion === 1 && r.runId === `${records[0]}/01-draft` && r.label === 'draft' && r.folder === '01-draft' &&
    r.cleanup?.stopped === true && r.cleanup.disconnected && r.cleanup.sessionDeleted && empty(r.cleanup.errors) &&
    (!exists(c.sandbox) || empty(names(c.sandbox))), 'author shutdown unconfirmed; stop');
  const events = text(eb).split('\n').filter(Boolean).map(s => JSON.parse(s)), users = events.filter(e => e.type === 'user.message');
  const bill = accounting(events), ev = { slotId: row.slotId, eventsSha256: sha(eb), ...bill };
  const done = (status, reason) => ({ rows: [Object.assign(row, { status, ...(reason ? { reason } : {}) })], evidence: [ev] });
  if (!users.length && r.status === 'blocked' && !r.tokenUsage) return done('not-started', 'preflight-failed');
  need(users.length === 1, 'draft dispatch uncertain; do not replay');
  row.elapsedMs = count(r.wallTimeMs) ? r.wallTimeMs : null; row.cost = bill.cost;
  const template = text(bytes(path.join(stock, 'prompts', 'author.md')));
  const prompt = template.replace(/\{\{(name|request|context)\}\}/g, (_, k) => ({ name, request: c.prompt, context: 'none' })[k]);
  if (r.promptSha256 !== sha(prompt) || sha(users[0].data.content) !== r.promptSha256) return done('infra-invalid', 'harness');
  if (r.status === 'timed_out' || r.wallTimeMs > 300000) return done('timeout');
  const usage = events.filter(e => e.type === 'assistant.usage');
  if (r.tool?.version !== design.creators.skillforge.version || r.runtime?.sdkVersion !== '1.0.34' || r.runtime.runtimeVersion !== '1.0.112' ||
      r.runtime.protocolVersion !== 3 || r.model !== c.model || !usage.length || !usage.every(e => e.data.model === c.model) ||
      r.tokenUsage?.apiCalls !== usage.length || !equal(r.tokenUsage.models, [c.model])) return done('infra-invalid', 'runtime');
  if (r.mediation?.unmediated.outside !== 0 || r.mediation.unmediated.sessionFolder !== 0 || !empty(r.writtenElsewhere) ||
      events.some(e => e.type === 'skill.invoked' || e.type.startsWith('subagent.') || e.type === 'session.compaction_start')) return done('infra-invalid', 'contamination');
  if (!r.toolCalls?.every(t => design.hosts.copilot.tools.includes(t.tool))) return done('infra-invalid', 'tools');
  if (r.status !== 'completed' || !r.usable) return done('author-failed', 'session-failed');
  const d = result.data;
  if (result.code === 3 && !exists(c.authored)) return done('author-failed', 'invalid-draft');
  if (result.code !== 0 || d?.command !== 'create' || d.schemaVersion !== 1 || d.exitCode !== 0 ||
      d.name !== name || d.chosenAttempt !== 1 || d.attempts?.length !== 1 || d.attempts[0].n !== 1 ||
      d.attempts[0].session !== '01-draft' || !d.attempts[0].usable ||
      d.usage?.sessions !== 1 || !d.validation?.ok || d.interview !== null || !same(dir, d.record) || !same(c.authored, d.skillDir)) return done('infra-invalid', 'harness');
  const actual = inventory(c.authored), prefix = `${name}/`;
  const recorded = r.files.filter(f => f.path.startsWith(prefix)).map(({ path: p, bytes, sha256 }) => ({ path: p.slice(prefix.length), bytes, sha256 }))
    .sort((a, b) => a.path < b.path ? -1 : 1);
  if (d.treeSha256 !== treeDigest(actual) || !equal(actual, recorded) || !Array.isArray(d.warnings) ||
      d.warnings.some(w => /could not save|did not match|not collected|not be fully written|leftover/i.test(w))) return done('infra-invalid', 'collection');
  return { rows: [freeze(c, row, ev)], evidence: [ev] };
}
function claudeDraft(c, r, preview) {
  const row = blankDraft(c.slot), ev = { slotId: row.slotId, estimatedUsd: r.estimatedUsd ?? null };
  need(r.slotId === row.slotId && r.planDigest === c.binding.planDigest && r.amendmentSha256 === c.binding.planDigest &&
    (r.started === false && r.cleanup?.processStarted === false || r.cleanup?.descendantsAbsent && r.cleanup.privateStageRemoved),
  'Claude author shutdown or identity unverified');
  if (r.status === 'not-started') {
    need(r.started === false, 'unknown dispatch');
    Object.assign(row, { status: 'not-started', reason: r.reason === 'budget' ? 'budget' : 'preflight-failed' });
  } else {
    need(r.started === true && r.cost === null && ['completed', 'timeout', 'infra-invalid'].includes(r.status), 'unknown author result');
    row.elapsedMs = count(r.elapsedMs) ? r.elapsedMs : null;
    if (r.status === 'timeout' || r.elapsedMs > 300000) row.status = 'timeout';
    else if (r.status === 'infra-invalid') Object.assign(row, { status: r.status, reason:
      ['runtime', 'catalog', 'tools', 'snapshot', 'fixture', 'forced', 'contamination', 'compatibility', 'session-error', 'collection'].includes(contaminationReason(r.reason)) ? contaminationReason(r.reason) : 'harness' });
    else if (!r.preflightOK || !r.catalogOK || !r.toolsOK || !r.uncontaminated || !r.cleanup.rootExitedCleanly ||
      r.observedModel !== c.model || !equal(r.command, preview.command) || r.promptSha256 !== c.pins.promptSha256 || !count(r.elapsedMs)) {
      Object.assign(row, { status: 'infra-invalid', reason: 'harness' });
    } else {
      const sortedFiles = a => [...a].sort((a, b) => a.path < b.path ? -1 : 1);
      if (!equal(r, read(path.join(c.recordDir, 'claude-result.json'))) || !empty(r.saveWarnings) ||
        !Array.isArray(r.inventory) || !equal(inventory(c.workspace), sortedFiles(r.inventory)))
        Object.assign(row, { status: 'infra-invalid', reason: 'collection' });
      else if (!equal(names(c.workspace), [c.slot.briefId])) Object.assign(row, { status: 'author-failed', reason: 'invalid-draft' });
      else freeze(c, row, ev);
    }
  }
  return { rows: [row], evidence: [ev] };
}

const stopReasons = ['budget', 'no-authorization', 'host-unavailable', 'preflight-failed', 'stopped'];
function claim(dir, facts) { save(path.join(dir, 'claim.json'), facts); } // wx + flush, never deleted, including on exceptions.
export function openStudy(options) {
  fields(options, ['runRoot']);
  const root = local(options.runRoot); privateRoot(root);
  const op = path.join(root, 'operator'), bindingPath = path.join(op, 'binding.json'), binding = read(bindingPath);
  const p = archived(binding.commitmentDigest), pack = local(binding.pack), blockRoot = path.join(op, 'blocks'), lockPath = path.join(op, 'lock.json');
  need(binding.runRoot === root && binding.planDigest === p.planDigest && disjoint(op, pack) && disjoint(root, repo) && disjoint(pack, repo), 'wrong run root');
  canaryGate(binding.canaries);
  const blockDir = b => path.join(blockRoot, idName(b.slotIds[0]));
  const frozen = s => path.join(blockRoot, idName(s.slotId), 'frozen', s.briefId);
  const slot = id => p.rows.find(s => s.slotId === id);
  const draftBlocks = p.rows.slice(0, 6).map(s => ({ slotIds: [s.slotId], offering: s.offering }));
  const lockFor = (drafts, previous, incompatible) => ({
    planDigest: p.planDigest, previous, lockDigest: validated(p, [drafts]).lockDigest,
    incompatible, blocks: allocation(p, drafts.rows, incompatible),
  });
  function state() {
    need(equal(binding, read(bindingPath)) && archived(binding.commitmentDigest).planDigest === binding.planDigest, 'run binding drift');
    let previous = digest(binding), next = null, lock = null, knownCredits = null, heldUsd = 0, settledBasisUsd = 0;
    const envelopes = [], seals = new Map(), rows = [];
    function scan(blocks) {
      for (const b of blocks) {
        const dir = blockDir(b), f = path.join(dir, 'receipt.json');
        if (!exists(f)) {
          need(!next || !exists(path.join(dir, 'claim.json')), 'out-of-order native claim');
          if (exists(path.join(dir, 'claim.json'))) {
            const pending = read(path.join(dir, 'claim.json'));
            need(pending.planDigest === p.planDigest && pending.previous === previous && equal(pending.slotIds, b.slotIds) &&
              pending.lockDigest === (lock?.lockDigest ?? null), 'pending claim binding changed');
            if (!pending.noSend && slot(b.slotIds[0]).host === 'claude') {
              need(pending.reserveUsd === design.budgets.claude.reservePerCommand, 'unreserved pending Claude claim');
              heldUsd += pending.reserveUsd;
            }
          }
          next ??= b; continue;
        }
        const v = read(f), start = read(path.join(dir, 'claim.json'));
        need(!next && start.previous === previous && start.planDigest === p.planDigest && equal(start.slotIds, b.slotIds) &&
          start.lockDigest === (lock?.lockDigest ?? null) && v.claimDigest === digest(start) &&
          equal(v.receipt.rows.map(r => r.slotId), b.slotIds) && Array.isArray(v.evidence), 'ledger chronology or identity mismatch');
        for (const r of v.receipt.rows) {
          rows.push(r);
          if (r.status === 'frozen') {
            const s = slot(r.slotId), directories = [], tree = inventory(frozen(s), directories);
            const ev = v.evidence.find(e => e.slotId === r.slotId);
            need(treeDigest(tree) === r.candidateDigest && equal(ev.files, tree) && equal(directories, ev.directories), 'frozen draft changed');
            seals.set(r.slotId, { files: tree, directories, candidateDigest: r.candidateDigest });
          }
          if (started(r) && slot(r.slotId).host === 'claude') {
            if (r.cost !== null || r.estimatedUsd !== undefined) settledBasisUsd += r.cost ?? r.estimatedUsd;
            else { need(start.reserveUsd === design.budgets.claude.reservePerCommand, 'unreserved Claude start'); heldUsd += start.reserveUsd; }
          }
        }
        for (const ev of v.evidence) if (count(ev.totalNanoAiu)) knownCredits = (knownCredits ?? 0) + ev.totalNanoAiu / 1e9;
        envelopes.push(v.receipt); previous = digest(v);
      }
    }
    scan(draftBlocks);
    const drafts = envelope(p, rows.filter(r => slot(r.slotId)?.phase === 'draft'));
    if (exists(lockPath)) {
      need(!next && drafts.rows.length === 6, 'draft lock precedes six dispositions');
      lock = read(lockPath);
      need(equal(lock, lockFor(drafts, previous, lock.incompatible)), 'allocation or draft lock changed');
      previous = digest(lock); scan(lock.blocks);
    }
    validated(p, envelopes); // Reject the whole ledger on malformed/unbound/duplicate rows.
    return { previous, next, lock, drafts, envelopes, seals, knownCredits, heldUsd, remainingUsd: Math.max(0, 12 - heldUsd - settledBasisUsd) };
  }
  function lockDrafts(incompatible = {}) {
    const st = state();
    if (st.lock) { need(equal(incompatible, st.lock.incompatible), 'allocation already locked'); return st.lock.lockDigest; }
    need(st.drafts.rows.length === 6, 'all six author dispositions required before lock');
    need(incompatible && Object.getPrototypeOf(incompatible) === Object.prototype, 'expected compatibility dispositions');
    const lock = lockFor(st.drafts, st.previous, incompatible);
    save(lockPath, lock); return lock.lockDigest;
  }
  function context(st, stageFiles = false) {
    const b = st.next; need(b && !b.skip, 'no dispatchable block');
    const slots = b.slotIds.map(slot), s = slots[0], dir = blockDir(b), fresh = !exists(dir);
    if (fresh && stageFiles) mkdir(dir);
    need(exists(dir), 'preview required');
    const workspace = path.join(dir, 'workspace'), c = { ...b, slots, slot: s, dir, binding, pack, followup: true,
      lockDigest: st.lock?.lockDigest ?? null, drafts: st.drafts, workspace, authored: path.join(workspace, s.briefId), frozen: frozen(s),
      model: design.hosts[s.host].requestedModel, maxUsd: design.hosts.claude.maxUsd,
      sandbox: path.join(dir, 'sandboxes'), out: path.join(dir, 'runs'), recordDir: path.join(dir, 'record'), suiteFile: path.join(dir, 'suite.json'),
      collection: row => path.join(op, 'collections', idName(row.slotId)), outputName: files[s.briefId],
      candidateDigest: null, candidateDir: null, pins: { fixtureSha256: null, promptSha256: null } };
    if (s.phase === 'draft') {
      c.prompt = authorPrompt(briefs().find(b => b.id === s.briefId), s.host); c.pins.promptSha256 = sha(c.prompt);
      if (s.host === 'claude') c.candidateDir = official;
      if (fresh && stageFiles) { mkdir(workspace); if (s.host === 'claude') { mkdir(c.authored); mkdir(c.recordDir); } }
    } else {
      need(st.lock && creators.every(k => st.drafts.rows.some(r => slot(r.slotId).offering === k && started(r))), 'both real creator attempts required before finals');
      privateRoot(pack);
      const m = bytes(path.join(pack, 'commitment.json'), 65536);
      need(sha(m) === binding.commitmentDigest, 'pack marker changed');
      c.pins = JSON.parse(text(m)).cases.find(r => r.id === s.caseId);
      const src = path.join(pack, 'final', s.caseId);
      need(equal(sorted(names(src)), ['input.json', 'prompt.txt']), 'unexpected final inputs');
      c.input = bytes(path.join(src, 'input.json'), 65536); c.prompt = text(bytes(path.join(src, 'prompt.txt'), 65536));
      need(sha(c.prompt) === c.pins.promptSha256 && sha(c.input) === c.pins.fixtureSha256, 'case commitment mismatch');
      const fixture = [{ path: 'input.json', bytes: c.input.length, sha256: c.pins.fixtureSha256 }]; c.fixtureTree = treeDigest(fixture);
      if (b.offering !== 'none') {
        const owner = slot(draftId(s.briefId, b.offering)), sealed = st.seals.get(owner.slotId);
        need(sealed, 'no locked offering');
        Object.assign(c, sealed, { candidateDir: frozen(owner), skillMdSha256: sealed.files.find(f => f.path === 'SKILL.md').sha256 });
      }
      const suite = { schemaVersion: 1, id: s.caseId, skillName: s.briefId, cases: [{ kind: 'execution', id: s.caseId,
        prompt: c.prompt, fixture: 'fixture', expectedArtifacts: [c.outputName] }] };
      const inputDir = s.host === 'copilot' ? path.join(dir, 'fixture') : workspace;
      if (fresh && stageFiles) {
        mkdir(inputDir); put(path.join(inputDir, 'input.json'), c.input);
        if (s.host === 'copilot') save(c.suiteFile, suite); else mkdir(c.recordDir);
      }
      if (s.host === 'copilot' || !exists(path.join(dir, 'claim.json'))) need(equal(inventory(inputDir), fixture), 'staged fixture drift');
      if (s.host === 'copilot') need(bytes(c.suiteFile).equals(Buffer.from(canonical(suite))), 'staged suite drift');
    }
    return c;
  }
  function pristine(c) {
    if (c.slot.host === 'copilot') need(!exists(c.out) && !exists(c.sandbox) && !exists(c.recordDir) &&
      (c.slot.phase !== 'draft' || empty(names(c.workspace))), 'stock dry-run output locations must be unused');
  }
  function previewInfo(c, st, native, reserveUsd) {
    return { planDigest: p.planDigest, commitmentDigest: binding.commitmentDigest, lockDigest: c.lockDigest, previous: st.previous,
      slotIds: c.slotIds, cwd: c.slot.host === 'copilot' ? c.dir : c.workspace, promptSha256: c.pins.promptSha256,
      fixtureSha256: c.pins.fixtureSha256, candidateDigest: c.candidateDigest, model: c.model, seconds: design.maxSeconds[c.slot.phase],
      transport: design.hosts[c.slot.host].transport, reserveUsd,
      ...(c.slot.host === 'copilot' ? { launcher: installedLauncher(), skillforgeRoot: stock, argv: stockArgs(c, false) } : { maxUsd: c.maxUsd }), native };
  }
  async function previewNext() {
    const st = state(), b = st.next;
    if (!b) return null;
    need(!exists(path.join(blockDir(b), 'claim.json')), 'already claimed; collect only');
    if (b.skip) return { slotIds: b.slotIds, skip: b.skip }; // no case access, even to construct a skip
    const c = context(st, true), f = path.join(c.dir, 'preview.json');
    const reserveUsd = c.slot.host === 'claude' ? design.budgets.claude.reservePerCommand : null;
    let preview;
    if (exists(f)) {
      preview = read(f);
      need(equal(preview, previewInfo(c, st, preview.native, reserveUsd)), 'preview changed');
    } else {
      pristine(c);
      const native = c.slot.host === 'copilot' ? invokeStock(c, true, p) : await invokeClaude(c, true);
      checkDry(c, native); pristine(c);
      preview = previewInfo(c, st, native, reserveUsd); save(f, preview);
    }
    return { previewDigest: digest(preview), preview };
  }
  const claimBase = (st, b) => ({ planDigest: p.planDigest, slotIds: b.slotIds, previous: st.previous, lockDigest: st.lock?.lockDigest ?? null });
  function record(st, start, { rows, evidence }) {
    const r = envelope(p, rows);
    need(equal(rows.map(r => r.slotId), st.next.slotIds), 'wrong collection');
    validated(p, [...st.envelopes, r]);
    save(path.join(blockDir(st.next), 'receipt.json'), { claimDigest: digest(start), receipt: r, evidence }); return r;
  }
  async function collectNext() {
    const st = state(), b = st.next; need(b, 'no pending block');
    const dir = blockDir(b), start = read(path.join(dir, 'claim.json'));
    need(Object.entries(claimBase(st, b)).every(([k, v]) => equal(start[k], v)), 'claim binding changed');
    if (start.noSend) {
      need(stopReasons.includes(start.noSend), 'unknown stop reason');
      return record(st, start, { rows: b.slotIds.map(id => {
        const s = slot(id);
        return { ...blankDraft(s), ...(s.phase === 'final' ? { lockDigest: st.lock.lockDigest, delivered: null, correct: null, selection: null,
          candidateDigest: st.seals.get(s.draftSlot)?.candidateDigest ?? null } : {}), ...(b.skip ?? { status: 'not-started', reason: start.noSend }) };
      }), evidence: [] });
    }
    const c = context(st), preview = read(path.join(dir, 'preview.json')), closed = read(path.join(dir, 'closed.json'));
    need(start.previewDigest === digest(preview) && equal(preview, previewInfo(c, st, preview.native, start.reserveUsd)) &&
      closed.claimDigest === digest(start), 'unbound native closure');
    const r = closed.result;
    const collected = c.slot.phase === 'draft' ? (c.slot.host === 'copilot' ? stockDraft(c, r) : claudeDraft(c, r, preview.native)) :
      (c.slot.host === 'copilot' ? await collectCopilot(c, r) : await collectClaude(c, r, preview.native));
    if (c.slot.host === 'claude' && r.status === 'completed' && r.started === true && r.preflightOK && r.uncontaminated &&
        r.observedModel === c.model && equal(r.command, preview.native.command) && r.cleanup?.rootExitedCleanly &&
        equal(read(path.join(c.recordDir, 'claude-result.json')), r) && Number.isFinite(r.estimatedUsd) && r.estimatedUsd >= 0)
      collected.rows[0].estimatedUsd = r.estimatedUsd; // A validated terminal estimate can settle the monitored reserve, never row.cost.
    context(state()); // Rehash the offered snapshot, source fixture, staged suite and protocol after collection.
    return record(st, start, collected);
  }
  function skipNext(reason = 'preflight-failed') {
    const st = state(), b = st.next;
    need(b && stopReasons.includes(reason), 'expected a documented pre-send stop');
    const dir = blockDir(b); if (!exists(dir)) mkdir(dir);
    claim(dir, { ...claimBase(st, b), noSend: reason }); return collectNext();
  }
  async function executeNext(previewDigest, guard = {}) {
    const st = state();
    need(st.next && !exists(path.join(blockDir(st.next), 'claim.json')), 'already claimed or no pending block; collect only');
    const c = context(st), preview = read(path.join(c.dir, 'preview.json'));
    need(hex(previewDigest) && digest(preview) === previewDigest && equal(preview, previewInfo(c, st, preview.native, preview.reserveUsd)),
      'approval must identify this exact preview');
    need(guard.isolated === true, 'verified private host boundary required'); pristine(c); checkDry(c, preview.native);
    if (c.slot.host === 'copilot') need(guard.doctorOK === true && (st.knownCredits ?? 0) < 1500, 'stock doctor or monitored credit gate');
    else need(Number.isFinite(guard.claudeRemainingUsd) && guard.claudeRemainingUsd <= 12 &&
      preview.reserveUsd === design.budgets.claude.reservePerCommand && Math.min(st.remainingUsd, guard.claudeRemainingUsd) >= preview.reserveUsd,
    'monitored Claude budget cannot cover the staged reserve');
    const start = { ...claimBase(st, st.next), previewDigest, reserveUsd: preview.reserveUsd, isolated: true,
      doctorOK: c.slot.host === 'copilot', remainingUsd: c.slot.host === 'claude' ? guard.claudeRemainingUsd : null };
    claim(c.dir, start);
    const result = c.slot.host === 'copilot' ? invokeStock(c, false, p) : await invokeClaude(c, false);
    save(path.join(c.dir, 'closed.json'), { claimDigest: digest(start), result }); return collectNext();
  }
  function status() {
    const st = state(), b = st.next, dir = b && blockDir(b);
    const disposition = !b ? (st.lock ? 'COMPLETE' : 'AWAITING DRAFT LOCK') :
      exists(path.join(dir, 'claim.json')) ? 'CLAIMED; COLLECT ONLY' : b.skip ? 'DOCUMENTED SKIP' :
      exists(path.join(dir, 'preview.json')) ? 'PREVIEWED' : 'READY';
    return { planDigest: p.planDigest, lockDigest: st.lock?.lockDigest ?? null, disposition, next: b,
      recorded: st.envelopes.flatMap(e => e.rows).length, claudeHeldUsd: st.heldUsd, claudeRemainingUsd: st.remainingUsd,
      observedCreditSubtotal: st.knownCredits };
  }
  return { status, previewNext, executeNext, collectNext, skipNext, lockDrafts,
    planned: () => { const st = state(); return st.lock?.blocks ?? draftBlocks; },
    receipts: () => envelope(p, state().envelopes.flatMap(e => e.rows)), report: () => report(p, state().envelopes) };
}

export const offline = Object.freeze({ schedule, branches, authorPrompt, stockArgs, checkDry, marker, canaryGate });
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [cmd, ...args] = process.argv.slice(2);
    need(['plan', 'prepare', 'check', 'report'].includes(cmd) && (args.length === 0 ||
      (['plan', 'prepare'].includes(cmd) && args.length === 2 && args[0] === '--commitment')), 'expected plan, prepare, check or report');
    const p = plan(args[1] ?? null);
    const data = cmd === 'plan' ? p : cmd === 'prepare' ? { binding: 'BOUND', planDigest: prepare(args[1]) } :
      cmd === 'check' ? { binding: archived(p.inputs.commitmentDigest).binding, planDigest: p.planDigest } :
      report(p, exists(path.join(here, 'receipts.json')) ? [read(path.join(here, 'receipts.json'))] : []);
    process.stdout.write(canonical(data));
  } catch { process.stderr.write('Followup protocol, input or command refused; private details withheld.\n'); process.exitCode = 1; }
}
