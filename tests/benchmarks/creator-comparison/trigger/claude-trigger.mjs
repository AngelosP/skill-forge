import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual as equal } from 'node:util';
import { offline, transport, OUTPUT_TOKEN_CAP } from '../claude-slot.mjs';
import { nativeGuards as g } from '../claude-native.mjs';
import { FRAME_FLAGS } from '../frame-diagnostics.mjs';
import { OUTSIDE_ACCESS } from '../study-stops.mjs';

// Trigger-only Claude Code trial: one fresh session, exactly one offered skill. The primary
// measure is Claude's first tool call; a secondary measure follows up to three read-only calls
// (through the shared trace guard) to see whether the skill is loaded within the first four calls.
//
// The pinned host, settings, plugin staging, preflight, frame guards, owned-job launch, control
// channel and shutdown all come from the shared transport (claude-native.mjs, claude-slot.mjs).
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CREATOR = path.resolve(HERE, '../../../../../skill-creator-comparison/anthropic-skills/skills/skill-creator');
export const MODEL = 'claude-haiku-4-5-20251001';
export const PLUGIN = 'cc16-catalog';
export const TOOLS = Object.freeze(['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Skill']);
export const READ_ONLY = Object.freeze(['Read', 'Glob', 'Grep']);
// The secondary measure: the skill counts as loaded within this many tool calls.
export const SECONDARY_CALLS = 4;
export const HOST = Object.freeze({ claudeCode: '2.1.326', binarySha256: '44e85ac6d3e36b924a0d631d3f69c13a6907491115d71e97c8eb6160c82b2aed',
  builtinNames: Object.freeze(['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring']) });
// Haiku 4.5 list prices per token. Claude Code writes 5-minute cache entries.
export const HAIKU_PRICE = Object.freeze({ input: 1e-6, output: 5e-6, cacheWrite: 1.25e-6, cacheRead: 0.1e-6 });
export const HAIKU_CONTEXT_TOKENS = 200000;
const cents = n => Math.round(n * 100) / 100;
// The CLI's --max-budget-usd is checked between model turns, so one turn can overrun it. The worst
// turn bills a full context at the dearer of the input and cache-write prices, plus the output cap.
export const MAX_TURN_USD = cents(HAIKU_CONTEXT_TOKENS * Math.max(HAIKU_PRICE.input, HAIKU_PRICE.cacheWrite) + OUTPUT_TOKEN_CAP * HAIKU_PRICE.output);
export const TRIAL = Object.freeze({ maxUsd: 0.05, reserveUsd: cents(0.05 + MAX_TURN_USD), seconds: 120, drainSeconds: 30 });
export const DRAFT = Object.freeze({ maxUsd: 0.5, reserveUsd: cents(0.5 + MAX_TURN_USD), seconds: 300 });
/** Prefix of a not-started reason when the shared passive-content check refused the offered arm. */
export const ARM_REFUSED = 'arm refused by the passive-content check';
export const OUTCOMES = Object.freeze(['loaded', 'not-loaded', 'unknown', 'invalid', 'breach']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const flagged = m => FRAME_FLAGS.some(k => m[k] != null && m[k] !== false);
const inside = (a, b) => { const p = path.relative(a, b); return !path.isAbsolute(p) && p !== '..' && !p.startsWith('..' + path.sep); };
const sameSet = (a, b) => equal([...a].sort(), [...b].sort());
const finite = v => Number.isFinite(v) && v >= 0 ? v : null;

/** List-price estimate from assistant usage blocks. Informational only: spend tracking never uses it. */
export function estimateUsd(usages) {
  let usd = 0;
  for (const u of usages) {
    if (!object(u)) continue;
    usd += (u.input_tokens ?? 0) * HAIKU_PRICE.input + (u.output_tokens ?? 0) * HAIKU_PRICE.output +
      (u.cache_creation_input_tokens ?? 0) * HAIKU_PRICE.cacheWrite + (u.cache_read_input_tokens ?? 0) * HAIKU_PRICE.cacheRead;
  }
  return usd;
}

/**
 * Pure classifier over the study frames sent after the prompt. observe() returns null while the
 * trial goes on and the final verdict once it must end; after that it keeps returning the verdict.
 *
 * Primary (first tool call):
 *   loaded      the first tool call is the Skill tool naming the offered skill
 *   not-loaded  the first tool call is another offered tool, or a successful final result comes first
 *   unknown     the session failed, or a frame could not be attributed, before either of those
 *   invalid     the first tool call names a foreign skill or a tool that was not offered, or the host changed
 *   breach      a frame from another valid session id, or a file request outside the workspace that Claude Code does not refuse
 * A refused outside request keeps the primary result and makes only the secondary measure unknown.
 * Secondary (loadedAtCall): up to three read-only calls may run, through the shared trace guard;
 * the Skill tool for the offered skill at call 1..4 sets loadedAtCall. Any other call ends the trial.
 *
 * Usage blocks are collected from every frame of this session, decided or not, and only reported.
 */
export function createDecider(o, pre, { trace = offline.trace } = {}) {
  const names = new Set([pre.observed[0]?.name, o.name, `${PLUGIN}:${o.name}`].filter(Boolean));
  // Claude Code refuses file requests outside the workspace in dontAsk mode; the guard then
  // requires that refusal (an error tool_result) instead of stopping on sight.
  const t = trace({ ...o, refusedOutside: true }, pre), usages = [], toolNames = [];
  let primary = null, secondary = null, breach = null, verdict = null, calls = 0, awaiting = null, outsideRefused = false;

  const first = d => { primary ??= { firstTool: null, skill: null, reason: null, costUsd: null, ...d }; };
  const second = (status, loadedAtCall = null, reason = null) => { secondary ??= { status, loadedAtCall, reason }; };
  function end(endedAt, costUsd = null) {
    const p = primary ?? { outcome: 'unknown', firstTool: null, skill: null, reason: 'no decision', costUsd: null };
    second('unknown', null, 'ended before the secondary measure was settled');
    verdict = Object.freeze({
      outcome: breach ? 'breach' : p.outcome, endedAt, firstTool: p.firstTool, skill: p.skill,
      reason: breach ?? p.reason ?? secondary.reason, costUsd: finite(costUsd ?? p.costUsd),
      secondary: secondary.status, loadedAtCall: secondary.loadedAtCall, calls, toolNames: Object.freeze([...toolNames]),
      secondaryUnknown: outsideRefused ? 'outside-refused' : null, outsideRefused,
    });
    return verdict;
  }
  // A failure decides the primary measure if it is still open, otherwise only the secondary one.
  function fail(outcome, reason, endedAt = 'error', costUsd = null) {
    if (outcome === 'breach') breach = reason;
    first({ outcome: outcome === 'breach' ? 'unknown' : outcome, reason, costUsd });
    second('unknown', null, reason);
    return end(endedAt, costUsd);
  }
  function collect(m) {
    if (m.type === 'assistant' && object(m.message?.usage)) usages.push(m.message.usage);
  }
  function sessionOf(m) {
    if (m.session_id === o.sid) return 'own';
    return typeof m.session_id === 'string' && UUID.test(m.session_id) ? 'foreign' : 'missing';
  }
  function guard(m) {
    try { return { result: t.observe(m) }; } catch (e) { return { error: e?.reason ?? 'guard' }; }
  }

  function tools(m, blocks) {
    if (flagged(m) || m.parent_tool_use_id !== null) return fail('unknown', 'synthetic or linked tool frame', 'tool');
    if (m.message.model !== MODEL) return fail('invalid', 'unexpected model', 'tool');
    let stop = false;
    for (const b of blocks) {
      calls++; toolNames.push(String(b.name));
      if (!o.tools.includes(b.name) || !object(b.input)) {
        first({ outcome: 'invalid', firstTool: String(b.name), reason: 'tool not offered' });
        second('unknown', null, 'tool not offered'); stop = true; break;
      }
      if (b.name === 'Skill') {
        const skill = typeof b.input.skill === 'string' ? b.input.skill : null;
        if (names.has(skill)) { first({ outcome: 'loaded', firstTool: 'Skill', skill }); second('loaded', calls); }
        else { first({ outcome: 'invalid', firstTool: 'Skill', reason: 'foreign skill' }); second('unknown', null, 'foreign skill'); }
        stop = true; break;
      }
      first({ outcome: 'not-loaded', firstTool: b.name });
      if (!READ_ONLY.includes(b.name) || calls >= SECONDARY_CALLS) { second('not-loaded'); stop = true; break; }
    }
    // Every tool frame goes through the shared guard: read calls that run must be in scope.
    const wasOutside = t.outsideUnresolved, { error } = guard(m);
    if (error === OUTSIDE_ACCESS) return fail('breach', 'file request outside the scoped workspace', 'tool');
    if (!error && !wasOutside && t.outsideUnresolved) {
      // An outside request: the primary measure stays as recorded and scored, the secondary one is
      // unknown, and the trial waits for Claude Code's refusal of this frame's calls before it ends.
      secondary = { status: 'unknown', loadedAtCall: null, reason: 'file request outside the workspace' };
      awaiting = new Set(blocks.map(b => b.id));
      return null;
    }
    if (error && !stop) { second('unknown', null, `guard: ${error}`); stop = true; }
    return stop ? end('tool') : null;
  }
  // After an outside request only the guard runs: a refusal keeps the primary result, anything else is a breach.
  function refusal(m) {
    const { result, error } = guard(m);
    if (error === OUTSIDE_ACCESS) return fail('breach', 'file request outside the workspace was not refused');
    if (error) return fail('unknown', `guard after an outside request: ${error}`, m.type === 'result' ? 'result' : 'error', m.type === 'result' ? m.total_cost_usd : null);
    if (result) { outsideRefused = true; return end('result', result.total_cost_usd); }
    if (m.type === 'user' && Array.isArray(m.message?.content)) for (const b of m.message.content) awaiting.delete(b?.tool_use_id);
    if (awaiting.size) return null;
    outsideRefused = true;
    return end('tool');
  }

  return {
    /** The primary decision so far, or null. */
    get primary() { return primary ? { ...primary } : null; },
    /** True while an outside file request waits for Claude Code's refusal. */
    get awaitingRefusal() { return !!awaiting && !verdict; },
    get verdict() { return verdict; },
    get usageEstimateUsd() { return estimateUsd(usages); },
    observe(m) {
      if (verdict) return verdict;
      if (!object(m)) return fail('unknown', 'non-object frame');
      const who = sessionOf(m);
      if (who === 'foreign') return fail('breach', 'frame from another session');
      if (who === 'missing') return fail('unknown', 'frame without a valid session id');
      collect(m);
      if (awaiting) return refusal(m);
      const blocks = m.type === 'assistant' && Array.isArray(m.message?.content) ? m.message.content.filter(b => b?.type === 'tool_use') : [];
      if (blocks.length) return tools(m, blocks);
      const { result, error } = guard(m);
      if (error === OUTSIDE_ACCESS) return fail('breach', 'file request outside the scoped workspace');
      if (error) {
        if (m.type === 'result') return fail('unknown', `${m.subtype ?? 'result'}: ${error}`, 'result', m.total_cost_usd);
        return fail(['tools', 'catalog'].includes(error) ? 'invalid' : 'unknown', error);
      }
      if (!result) return null;
      first({ outcome: 'not-loaded' }); second('not-loaded');
      return end('result', result.total_cost_usd);
    },
    /**
     * After an interrupt: collects usage and the native result's cost. A frame from another valid
     * session is still a breach. Returns the cost (or null) once this session's result arrives.
     */
    drain(m) {
      if (!object(m)) return { done: false };
      const who = sessionOf(m);
      if (who === 'foreign') { breach ??= 'frame from another session after the interrupt'; return { done: true, breach }; }
      if (who !== 'own') return { done: false };
      collect(m);
      return m.type === 'result' ? { done: true, costUsd: finite(m.total_cost_usd), subtype: m.subtype ?? null } : { done: false };
    },
    get breach() { return breach; },
  };
}

// ---- Live wiring (never reached by plan, dry-run or tests) ----

function readTree(dir) {
  const files = new Map();
  (function visit(d, prefix) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name, full = path.join(d, e.name);
      if (e.isDirectory()) visit(full, rel);
      else if (e.isFile()) files.set(rel, g.bytes(full, 256 * 1024));
      else throw Error(`${full} is neither a file nor a folder.`);
    }
  })(g.directory(dir), '');
  return files;
}
function privateDirs(workspace, recordDir) {
  const w = g.directory(workspace), r = g.directory(recordDir);
  if (inside(w, r) || inside(r, w)) throw Error('workspace and record folders overlap');
  g.privateLocation(w); g.privateLocation(r); g.requirePrivate(w, r);
  return { w, r };
}
const userFrame = (o, content) => ({ type: 'user', session_id: o.sid, parent_tool_use_id: null, message: { role: 'user', content } });

/** Starts the pinned host with one staged skill and returns everything a trial or draft needs. */
async function open(o, files, inputs) {
  const exe = g.nativeBinary();
  o.hostBaseline = { binarySha256: HOST.binarySha256 };
  o.claim = g.claimStage(o.r);
  Object.assign(o, g.stagePlugin(o.claim.root, o.name, files));
  o.settings = g.settingsFor(o);
  o.job = transport.startJob(o, o.claim.root, exe, files, inputs);
  const io = transport.channel(o.job.child), ready = await io.next();
  if (ready.job !== 'ready' || !Number.isSafeInteger(ready.pid)) throw Object.assign(Error(`native supervisor refused: ${ready.step ?? 'unknown'}`), { reason: 'host' });
  const pre = await offline.preflight(io, o, ready.pid);
  if (!sameSet(pre.host.builtinPlugins, HOST.builtinNames)) throw Object.assign(Error('native built-ins differ from the pinned host'), { reason: 'host' });
  return { io, pre };
}
// The shared shutdown: the owned broker attests that nothing is left running, and it falls back to
// killing the broker if that attestation does not come. Unproved shutdown is a breach.
// A clean (non-forced) shutdown first ends stdin and reads stdout to its end, as claude-slot.mjs
// does: the host does not exit while its output sits unread. If that drain fails, the shutdown is forced.
export async function closeSession(o, receipt, force, io = null, { shutdown = transport.shutdown, drainSeconds = 10 } = {}) {
  if (o.job) {
    let failed = force;
    if (!failed) {
      try {
        const d = await drainToEnd(o.job, io, o.sid, drainSeconds);
        if (d.extraFrames) receipt.extraFrames = d.extraFrames;
        if (d.foreign) { receipt.outcome = 'breach'; receipt.reason = 'frame from another session before shutdown'; }
      } catch (e) { failed = true; receipt.drainError ??= `stdout drain: ${e?.message ?? e}`; }
    }
    try {
      const proof = await shutdown(o.job, failed);
      receipt.cleanup = { rootExitedCleanly: proof.clean, descendantsAbsent: true };
    } catch (e) {
      receipt.cleanup = { rootExitedCleanly: null, descendantsAbsent: null };
      receipt.outcome = 'breach'; receipt.reason = `shutdown not proved: ${e.message}`;
    }
  }
  if (o.claim && (!o.job || receipt.cleanup?.descendantsAbsent === true)) {
    receipt.cleanup ??= {};
    try { o.claim.remove(); receipt.cleanup.stageRemoved = true; } catch { receipt.cleanup.stageRemoved = false; }
  }
}
/** Ends stdin and reads the rest of stdout until it ends. Without a channel, stdout is just resumed. */
async function drainToEnd(job, io, sid, seconds) {
  job.child.stdin.end();
  if (!io) { job.child.stdout.resume(); return { extraFrames: 0, foreign: false }; }
  io.end = performance.now() + seconds * 1000;
  let extraFrames = 0, foreign = false;
  for (;;) {
    let m;
    try { m = await io.next(); } catch (e) { if (e?.reason === 'runtime' && /ended/.test(e.message)) break; throw e; }
    extraFrames++;
    if (object(m) && typeof m.session_id === 'string' && UUID.test(m.session_id) && m.session_id !== sid) foreign = true;
  }
  return { extraFrames, foreign };
}
function save(r, name, receipt) {
  fs.writeFileSync(path.join(r, name), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return receipt;
}

/**
 * One live trigger trial. The workspace must hold exactly `inputs`; the record folder must be empty.
 * Started trials are never retried: the receipt is written before the prompt is sent. costUsd is
 * only ever a cost Claude Code reported; without one it stays null and the caller charges the worst case.
 */
export async function runTriggerTrial({ trialId, workspace, recordDir, skillDir, skillName, prompt, inputs, maxUsd = TRIAL.maxUsd }) {
  const receipt = { trialId, started: false, outcome: 'unknown', reason: null, firstTool: null, skill: null,
    secondary: null, loadedAtCall: null, toolNames: null, costUsd: null, costSource: null, usageEstimateUsd: null, elapsedMs: null, cleanup: null };
  const o = { name: skillName, tools: [...TOOLS], authoring: false, maxUsd, seconds: TRIAL.seconds, sid: randomUUID() };
  let decider, io = null, force = true;
  try {
    // The offered arm is checked first: it needs no workspace and a refusal names its own cause.
    if (path.basename(skillDir) !== skillName) throw Error('skill folder name differs from the skill name');
    const files = readTree(skillDir);
    try { offline.passive(files, skillName, offline.treeDigest(files)); }
    catch (e) { throw Error(`${ARM_REFUSED}: ${e?.message ?? e}`); }
    Object.assign(o, privateDirs(workspace, recordDir));
    if (!sameSet(fs.readdirSync(o.w), inputs) || fs.readdirSync(o.r).length) throw Error('workspace must hold exactly the request files and the record folder must be empty');
    const opened = await open(o, files, inputs);
    io = opened.io;
    decider = createDecider(o, opened.pre);
    save(o.r, 'trial-start.json', { trialId, sid: o.sid, releaseAuthorized: true });
    const start = performance.now(); receipt.started = true; io.end = start + o.seconds * 1000;
    await io.send(userFrame(o, prompt));
    let v = null;
    while (!v) v = decider.observe(await io.next());
    receipt.elapsedMs = Math.ceil(performance.now() - start);
    Object.assign(receipt, { outcome: v.outcome, reason: v.reason, firstTool: v.firstTool, skill: v.skill,
      secondary: v.secondary, loadedAtCall: v.loadedAtCall, toolNames: v.toolNames, secondaryUnknown: v.secondaryUnknown, outsideRefused: v.outsideRefused });
    if (v.costUsd !== null) Object.assign(receipt, { costUsd: v.costUsd, costSource: 'result' });
    if (v.endedAt === 'result') force = false;
    else if (v.outcome !== 'breach') {
      // End the turn, then wait briefly for the native result and its cost.
      io.end = performance.now() + TRIAL.drainSeconds * 1000;
      await io.send({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } });
      for (;;) {
        const d = decider.drain(await io.next());
        if (!d.done) continue;
        if (d.breach) Object.assign(receipt, { outcome: 'breach', reason: d.breach });
        else {
          if (d.costUsd !== null) Object.assign(receipt, { costUsd: d.costUsd, costSource: 'result-after-interrupt' });
          receipt.resultSubtype = d.subtype;
          force = receipt.costUsd === null;
        }
        break;
      }
    }
  } catch (e) {
    const message = e?.message ?? 'harness failure';
    // After the verdict only the cost is missing (for example no result after the interrupt).
    if (decider?.verdict) { receipt.drainError = message; if (decider.breach) Object.assign(receipt, { outcome: 'breach', reason: decider.breach }); }
    else {
      receipt.reason = message;
      if (!receipt.started) receipt.outcome = 'not-started';
      // Claude Code never confirmed its refusal of an outside file request in time.
      else if (decider?.awaitingRefusal) Object.assign(receipt, { outcome: 'breach', reason: `outside file request not refused: ${message}` });
      else if (decider?.primary) Object.assign(receipt, { outcome: decider.primary.outcome, firstTool: decider.primary.firstTool,
        skill: decider.primary.skill, secondary: 'unknown' });
    }
  } finally {
    if (decider) receipt.usageEstimateUsd = decider.usageEstimateUsd;
    await closeSession(o, receipt, force, io);
    if (o.r) {
      const left = fs.existsSync(o.w ?? '') ? fs.readdirSync(o.w) : [];
      receipt.workspaceChanged = !sameSet(left, inputs);
      try { save(o.r, 'trial.json', receipt); } catch { /* The caller's ledger still has the receipt. */ }
    }
  }
  return receipt;
}

// Reasons that mean the draft itself was unsuccessful (including running out of time), not that the
// harness rejected the stream. Only a rejection is retried.
const DRAFT_FAILURES = new Set(['session-error', 'compatibility', 'timeout']);
/** The outcome of an Anthropic draft that ended with an error carrying this guard reason. */
export function draftErrorOutcome(started, reason) {
  if (!started) return 'not-started';
  if (reason === OUTSIDE_ACCESS) return 'breach';
  return DRAFT_FAILURES.has(reason) ? 'failed' : 'rejected';
}

/**
 * One Anthropic first draft: the pinned official skill-creator is the only offered skill and the
 * workspace holds only the empty `<name>/` output folder. Runs to the final result.
 *   drafted      the session succeeded and left <name>/SKILL.md
 *   failed       the session finished unsuccessfully, timed out, or wrote no SKILL.md (a property of the draft)
 *   rejected     the harness rejected the stream (unattributable frame, protocol); retryable
 *   breach       outside access or unproved shutdown; the study stops
 *   not-started  the host could not start
 */
export async function runAnthropicDraft({ workspace, recordDir, name, prompt, maxUsd = DRAFT.maxUsd }) {
  const receipt = { name, started: false, outcome: 'rejected', reason: null, guardReason: null, costUsd: null, files: null, cleanup: null };
  const o = { name: 'skill-creator', tools: [...TOOLS], authoring: true, refusedOutside: true, maxUsd, seconds: DRAFT.seconds, sid: randomUUID() };
  let force = true, io = null;
  try {
    Object.assign(o, privateDirs(workspace, recordDir));
    if (!equal(fs.readdirSync(o.w), [name]) || fs.readdirSync(path.join(o.w, name)).length || fs.readdirSync(o.r).length) {
      throw Error('workspace must hold only the empty output folder and the record folder must be empty');
    }
    const files = g.offering(CREATOR, 'skill-creator');
    const opened = await open(o, files, []);
    io = opened.io;
    const t = offline.trace(o, opened.pre);
    save(o.r, 'draft-start.json', { name, sid: o.sid, releaseAuthorized: true });
    receipt.started = true; io.end = performance.now() + o.seconds * 1000;
    await io.send(userFrame(o, prompt));
    let paid = null;
    while (!paid) {
      const m = await io.next();
      if (object(m) && m.type === 'result' && m.session_id === o.sid) receipt.costUsd = finite(m.total_cost_usd);
      paid = t.observe(m);
    }
    force = false;
    receipt.outcome = fs.existsSync(path.join(o.w, name, 'SKILL.md')) ? 'drafted' : 'failed';
    if (receipt.outcome === 'failed') receipt.reason = 'no SKILL.md in the output folder';
  } catch (e) {
    receipt.reason = e?.message ?? 'harness failure';
    receipt.guardReason = e?.reason ?? null;
    receipt.outcome = draftErrorOutcome(receipt.started, e?.reason);
  } finally {
    await closeSession(o, receipt, force, io);
    if (o.w && receipt.outcome === 'drafted') receipt.files = [...readTree(path.join(o.w, name)).keys()].sort();
    if (o.r) { try { save(o.r, 'draft.json', receipt); } catch { /* reported by the caller */ } }
  }
  return receipt;
}
