// Head-to-head prototype: first drafts from both creators on one byte-identical brief.
//   Skillforge  authors in Copilot (skillforge create, Sonnet 5.5, --no-interview, --max-repairs 0), as the delivery study does.
//   Anthropic   authors in Claude Code (its home host) with the pinned public skill-creator, on Sonnet 5.5.
// Nothing here edits a draft. Pure helpers are exported for the offline tests; the two live runners are
// only reached from operator.mjs after --authorize-ai-use.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual as equal } from 'node:util';
import { offline as slot, transport, OUTPUT_TOKEN_CAP } from '../claude-slot.mjs';
import { nativeGuards as g } from '../claude-native.mjs';
import { CREATOR, HOST, TOOLS, closeSession, draftErrorOutcome } from '../trigger/claude-trigger.mjs';
import { createArgs, checkCreatePreview, offline as delivery, DESIGN } from '../delivery/operator.mjs';

export const MODELS = Object.freeze({
  skillforge: 'claude-sonnet-5.5', // Copilot model id (delivery DESIGN.models.author)
  anthropic: 'claude-sonnet-5-5', // Claude Code 2.1.326 id for Sonnet 5.5; init, assistant and result frames all report it
  executor: 'claude-haiku-5.5',
});
// Author-model lever. Default 'sonnet' is the study design; 'haiku' is a diagnostic. The Claude Code id for Haiku 5.5 was
// checked with a one-word probe (init, assistant and result frames all reported claude-haiku-5-5).
export const SHUTDOWN_PROOF_MS = 20000;
export const AUTHOR_MODELS = Object.freeze({
  sonnet: Object.freeze({ skillforge: MODELS.skillforge, anthropic: MODELS.anthropic }),
  haiku: Object.freeze({ skillforge: 'claude-haiku-5.5', anthropic: 'claude-haiku-5-5' }),
});
export const CREATORS = Object.freeze(['anthropic', 'skillforge']);
// Sonnet 5.5 list prices per token, as Claude Code bills them (checked against a reported total_cost_usd to the 1e-7).
export const SONNET_PRICE = Object.freeze({ input: 2e-6, output: 10e-6, cacheWrite: 2.5e-6, cacheRead: 0.1e-6 });
// Haiku 5.5 list prices (Copilot's model catalog); used only for the per-turn usage estimate, never for settlement.
export const HAIKU_PRICE = Object.freeze({ input: 0.1e-6, output: 0.5e-6, cacheWrite: 0.125e-6, cacheRead: 0.01e-6 });
const PRICE_BY_MODEL = { [AUTHOR_MODELS.sonnet.anthropic]: SONNET_PRICE, [AUTHOR_MODELS.haiku.anthropic]: HAIKU_PRICE };
const cents = n => Math.round(n * 100) / 100;
// Anthropic draft spend (see protocol-proto.md). The first prototype's six drafts cost $0.066-$0.070 with at most 19.8k
// context tokens, so the CLI budget is about 2x the observed maximum and the context guard about 3x the observed peak.
// The CLI checks its budget between turns, so one more turn can overrun it. That turn is estimated, not bounded: the
// guarded context re-read from cache, one large fresh tool result, and half the output cap. A settled cost above the
// reservation is recorded as an overrun in the ledger.
export const CONTEXT_GUARD_TOKENS = 60000;
export const OVERRUN_TURN = Object.freeze({ cachedTokens: CONTEXT_GUARD_TOKENS, freshTokens: 25000, outputTokens: OUTPUT_TOKEN_CAP / 2 });
export const SONNET_TURN_USD = cents(OVERRUN_TURN.cachedTokens * SONNET_PRICE.cacheRead + OVERRUN_TURN.freshTokens * SONNET_PRICE.cacheWrite +
  OVERRUN_TURN.outputTokens * SONNET_PRICE.output);
export const ANTHROPIC_DRAFT = Object.freeze({ budgetUsd: 0.15, seconds: 300, reserveUsd: cents(0.15 + SONNET_TURN_USD) });
// Slash activation leaves no frame: Claude Code puts the skill text into the user turn. Measured with the pinned creator:
// 8,430 extra user-message tokens (88 before, 8,518 after "/skill-creator Reply with only the word OK"), on Haiku 4.5 and Sonnet 5.5.
export const SLASH = Object.freeze({ measuredInjectionTokens: 8430, minInjectedTokens: 6000 });

// ------------------------------------------------------------------------------------------- brief
/** The brief both creators receive: delivery's authorPrompt(id) plus the executor's tool limits (added for the screening
 *  run, after the first prototype's drafts relied on scripts that the executor cannot run). */
export const NO_COMMANDS = 'The agent that will use this skill can read and write files in its working folder but cannot run commands, scripts or programs, so the skill must work through instructions alone.';
export function brief(t) {
  return `${t.description}\n\nWrite one reusable Agent Skill named ${t.id} that lets an agent do this task correctly for any input of this shape. ${NO_COMMANDS} One draft only, with no follow-up questions or revisions.`;
}
/** The minimum host wrapper. Skillforge gets the brief as its create request (its own author template wraps it, as in
 *  the delivery study, and --out names the folder). Claude Code gets the creator's slash command in front and the
 *  output folder after it, because nothing else tells it where to save. */
export const WRAPPERS = Object.freeze({
  skillforge: Object.freeze({ before: '', after: '' }),
  anthropic: Object.freeze({ before: '/skill-creator ', after: id => `\n\nSave the skill's files under the precreated ${id}/ folder in your working directory.` }),
});
export function wrapped(creator, t) {
  const w = WRAPPERS[creator];
  if (!w) throw new Error(`unknown creator ${creator}`);
  return w.before + brief(t) + (typeof w.after === 'function' ? w.after(t.id) : w.after);
}
/** The brief recovered from a wrapped prompt, or null. Tests use it to prove both prompts carry identical brief bytes. */
export function unwrap(creator, id, prompt) {
  const w = WRAPPERS[creator], after = typeof w.after === 'function' ? w.after(id) : w.after;
  return prompt.startsWith(w.before) && prompt.endsWith(after) ? prompt.slice(w.before.length, prompt.length - after.length) : null;
}

// --------------------------------------------------------------------------------- draft description
/** Top-level frontmatter keys of a SKILL.md, plus name and description when they are plain scalars. */
export function frontmatter(text) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return { present: false, fields: [], name: null, description: null };
  const fields = [], values = {};
  for (const line of m[1].split(/\r?\n/)) {
    const k = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (k) { fields.push(k[1]); values[k[1]] = k[2].trim(); }
  }
  const scalar = v => { if (v == null || v === '' || /^[|>]/.test(v)) return null; return v.replace(/^(['"])(.*)\1$/, '$2'); };
  return { present: true, fields, name: scalar(values.name), description: scalar(values.description) };
}
/** What a frozen draft contains, for the receipt. files: [{path, sha256, bytes}] from execute-study inventory(). */
export function describeDraft(folderName, files, skillMd) {
  const fm = skillMd == null ? { present: false, fields: [], name: null, description: null } : frontmatter(skillMd);
  const top = [...new Set(files.filter(f => f.path.includes('/')).map(f => f.path.split('/')[0]))].sort();
  const scripts = files.filter(f => f.path.startsWith('scripts/')).map(f => f.path);
  return { fileCount: files.length, bytes: files.reduce((s, f) => s + f.bytes, 0), folders: top, scripts, hasScripts: scripts.length > 0,
    frontmatterFields: fm.fields, extraFrontmatter: fm.fields.filter(k => !['name', 'description'].includes(k)),
    name: fm.name, nameMatchesFolder: fm.name === folderName, hasDescription: !!fm.description };
}

// --------------------------------------------------------------------------- Anthropic activation proof
/** Activation counts when the model called the Skill tool for the creator, or when the slash command put the creator's
 *  text into the user turn (user-message tokens grew by much more than the prompt itself can explain). */
export function attestActivation({ skillToolSelected, before, after, promptBytes }) {
  const b = before?.messageBreakdown?.userMessageTokens, a = after?.messageBreakdown?.userMessageTokens;
  const known = Number.isSafeInteger(b) && Number.isSafeInteger(a);
  // bytes/2 over-counts the prompt's own tokens, so the injected estimate errs low.
  const injected = known ? a - b - Math.ceil(promptBytes / 2) : null;
  const slash = known && injected >= SLASH.minInjectedTokens, tool = skillToolSelected === true;
  return { attested: tool || slash, via: tool && slash ? 'slash+skill-tool' : tool ? 'skill-tool' : slash ? 'slash' : null,
    evidenceAvailable: known, userMessageTokensBefore: known ? b : null, userMessageTokensAfter: known ? a : null, injectedEstimate: injected };
}
/** Final outcome of a session that reached its result frame. */
export function anthropicOutcome({ hasSkillMd, activation }) {
  if (!activation?.evidenceAvailable && !activation?.attested) return { outcome: 'rejected', reason: 'activation evidence unavailable' };
  if (!activation.attested) return { outcome: 'failed', reason: 'creator-not-activated' };
  if (!hasSkillMd) return { outcome: 'failed', reason: 'no-skill-md' };
  return { outcome: 'drafted', reason: null };
}
/** Outcome of a session that ended with a guard error. A wrong model is a draft failure, as is the context guard. */
export function anthropicErrorOutcome({ started, guardReason, observed, model }) {
  const seen = [observed?.init, ...(observed?.assistant ?? []), ...(observed?.result ?? [])].filter(Boolean);
  if (started && seen.some(m => m !== model)) return { outcome: 'failed', reason: 'wrong-model' };
  if (started && guardReason === 'context-guard') return { outcome: 'failed', reason: 'context-guard' };
  const outcome = draftErrorOutcome(started, guardReason);
  return { outcome, reason: outcome === 'failed' ? guardReason : null };
}
export function usageUsd(u, price = SONNET_PRICE) {
  if (!u || typeof u !== 'object') return 0;
  return (u.input_tokens ?? 0) * price.input + (u.output_tokens ?? 0) * price.output +
    (u.cache_creation_input_tokens ?? 0) * price.cacheWrite + (u.cache_read_input_tokens ?? 0) * price.cacheRead;
}
const contextTokens = u => (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);

// ---------------------------------------------------------------------------- Skillforge outcome map
// delivery collectDraft statuses -> head-to-head outcomes. Timeouts, session errors, a wrong model and invalid drafts are
// the creator's losses; harness-side problems are retried once; anything with a breach stops the run.
const SF_RETRY = new Set(['harness', 'description-mangled', 'preflight-failed', 'collection']);
const SF_LOSS = { timeout: 'timeout', 'session-error': 'session-error', runtime: 'wrong-model' };
export function skillforgeOutcome(row) {
  if (row.status === 'frozen') return { outcome: 'frozen', reason: null, retry: false };
  if (row.breach) return { outcome: 'breach', reason: `${row.reason} (${row.breach})`, retry: false };
  if (row.status === 'author-failed') return { outcome: 'failed', reason: row.reason, retry: false };
  if (SF_LOSS[row.reason]) return { outcome: 'failed', reason: SF_LOSS[row.reason], retry: false };
  return { outcome: 'unknown', reason: row.reason, retry: SF_RETRY.has(row.reason) };
}

// ------------------------------------------------------------------------------------- live: Claude
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => Number.isFinite(v) && v >= 0 ? v : null;
const inside = (a, b) => { const p = path.relative(a, b); return !path.isAbsolute(p) && p !== '..' && !p.startsWith('..' + path.sep); };
const userFrame = (o, content) => ({ type: 'user', session_id: o.sid, parent_tool_use_id: null, message: { role: 'user', content } });
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n', { flag: 'wx', mode: 0o600 });

async function open(o, files) {
  const exe = g.nativeBinary();
  o.hostBaseline = { binarySha256: HOST.binarySha256 };
  o.claim = g.claimStage(o.r);
  Object.assign(o, g.stagePlugin(o.claim.root, o.name, files));
  o.settings = g.settingsFor(o);
  o.job = transport.startJob(o, o.claim.root, exe, files, []);
  const io = transport.channel(o.job.child), ready = await io.next();
  if (ready.job !== 'ready' || !Number.isSafeInteger(ready.pid)) throw Object.assign(Error(`native supervisor refused: ${ready.step ?? 'unknown'}`), { reason: 'host' });
  const pre = await slot.preflight(io, o, ready.pid);
  if (!equal([...pre.host.builtinPlugins].sort(), [...HOST.builtinNames].sort())) throw Object.assign(Error('native built-ins differ from the pinned host'), { reason: 'host' });
  return { io, pre };
}

/**
 * One Anthropic first draft on the pinned host. The workspace holds only the empty `<name>/` folder; the record folder
 * starts empty. The trace runs without its authoring check (that check only knows the Skill-tool path); activation is
 * attested here instead, by either path. Outcomes: drafted | failed | rejected (retryable) | breach | not-started.
 */
export async function runAnthropicDraft({ workspace, recordDir, name, prompt, model = MODELS.anthropic,
  budgetUsd = ANTHROPIC_DRAFT.budgetUsd, seconds = ANTHROPIC_DRAFT.seconds, contextGuardTokens = CONTEXT_GUARD_TOKENS }) {
  const receipt = { creator: 'anthropic', name, requestedModel: model, started: false, outcome: 'rejected', reason: null, guardReason: null,
    observedModels: { init: null, assistant: [], result: null }, costUsd: null, costSource: null, usageEstimateUsd: 0, elapsedMs: null,
    turns: 0, maxContextTokens: 0, activation: null, skillToolSelected: null, outsideRequestsRefused: 0, toolCalls: {}, cleanup: null };
  const o = { name: 'skill-creator', tools: [...TOOLS], authoring: false, refusedOutside: true, maxUsd: budgetUsd, seconds, sid: randomUUID(), model };
  const frames = [];
  let force = true, io = null, start = null;
  try {
    const w = g.directory(workspace), r = g.directory(recordDir);
    if (inside(w, r) || inside(r, w)) throw Error('workspace and record folders overlap');
    g.privateLocation(w); g.privateLocation(r); g.requirePrivate(w, r);
    Object.assign(o, { w, r });
    if (!equal(fs.readdirSync(w), [name]) || fs.readdirSync(path.join(w, name)).length || fs.readdirSync(r).length) {
      throw Error('workspace must hold only the empty output folder and the record folder must be empty');
    }
    const files = g.offering(CREATOR, 'skill-creator');
    const opened = await open(o, files);
    io = opened.io;
    const t = slot.trace(o, opened.pre);
    const before = await io.control('get_context_usage', { detail: 'full' });
    writeJson(path.join(r, 'draft-start.json'), { name, sid: o.sid, model, releaseAuthorized: true });
    start = performance.now(); receipt.started = true; io.end = start + seconds * 1000;
    await io.send(userFrame(o, prompt));
    let paid = null;
    while (!paid) {
      const m = await io.next();
      frames.push(m);
      if (object(m) && m.session_id === o.sid) {
        if (m.type === 'system' && m.subtype === 'init') receipt.observedModels.init = m.model ?? null;
        if (m.type === 'assistant' && object(m.message)) {
          const mm = m.message.model;
          if (typeof mm === 'string' && !receipt.observedModels.assistant.includes(mm)) receipt.observedModels.assistant.push(mm);
          receipt.turns++; receipt.usageEstimateUsd += usageUsd(m.message.usage, PRICE_BY_MODEL[model] ?? SONNET_PRICE);
          receipt.maxContextTokens = Math.max(receipt.maxContextTokens, contextTokens(m.message.usage));
          for (const b of Array.isArray(m.message.content) ? m.message.content : []) if (b?.type === 'tool_use') receipt.toolCalls[b.name] = (receipt.toolCalls[b.name] ?? 0) + 1;
        }
        if (m.type === 'result') {
          receipt.costUsd = finite(m.total_cost_usd); receipt.costSource = receipt.costUsd === null ? null : 'result';
          receipt.observedModels.result = object(m.modelUsage) ? Object.keys(m.modelUsage) : null; receipt.resultSubtype = m.subtype ?? null;
        }
      }
      paid = t.observe(m);
      if (!paid && receipt.maxContextTokens > contextGuardTokens) throw Object.assign(Error('context passed the guard'), { reason: 'context-guard' });
    }
    receipt.elapsedMs = Math.ceil(performance.now() - start);
    receipt.skillToolSelected = t.selected; receipt.outsideRequestsRefused = t.outsideRequestRefused;
    io.end = performance.now() + 30000;
    let after = null;
    try { after = await io.control('get_context_usage', { detail: 'full' }); } catch (e) { receipt.activationError = e?.message ?? String(e); }
    receipt.activation = attestActivation({ skillToolSelected: t.selected, before, after, promptBytes: Buffer.byteLength(prompt) });
    force = false;
    Object.assign(receipt, anthropicOutcome({ hasSkillMd: fs.existsSync(path.join(o.w, name, 'SKILL.md')), activation: receipt.activation }));
  } catch (e) {
    if (start !== null && receipt.elapsedMs === null) receipt.elapsedMs = Math.ceil(performance.now() - start);
    receipt.reason = e?.message ?? 'harness failure';
    receipt.guardReason = e?.reason ?? null;
    const v = anthropicErrorOutcome({ started: receipt.started, guardReason: receipt.guardReason, observed: receipt.observedModels, model });
    receipt.outcome = v.outcome;
    if (v.reason) { receipt.failure = v.reason; }
    if (receipt.started && receipt.resultSubtype === 'error_max_budget_usd' && receipt.failure !== 'wrong-model') Object.assign(receipt, { outcome: 'failed', failure: 'budget-stop' });
  } finally {
    receipt.usageEstimateUsd = Math.round(receipt.usageEstimateUsd * 1e6) / 1e6;
    // A forced stop after real traffic can take longer than the shared 6 s proof window; a longer wait keeps a guard stop a draft loss.
    await closeSession(o, receipt, force, io, { shutdown: (job, failed) => transport.shutdown(job, failed, SHUTDOWN_PROOF_MS) });
    if (o.r) {
      try { fs.writeFileSync(path.join(o.r, 'frames.jsonl'), frames.map(f => JSON.stringify(f)).join('\n') + '\n', { flag: 'wx', mode: 0o600 }); } catch { /* best effort */ }
      try { writeJson(path.join(o.r, 'draft.json'), receipt); } catch { /* the operator keeps the receipt */ }
    }
  }
  return receipt;
}

// ----------------------------------------------------------------------------------- live: Skillforge
/** Lets delivery's create checks run on a requested author model without editing delivery. With the pinned model it is
 *  the identity. Otherwise: the create command asks for `model`; the preview must report `model`; and the recorded
 *  session (session.json model, every assistant.usage model) is shown to collectDraft as the pinned model only when every
 *  recorded model equals `model` exactly. Any other model is passed through unchanged, so delivery fails it ('runtime'). */
export function authorModelAdapter(model, recordDir, pinned = DESIGN.models.author) {
  if (model === pinned) return { args: a => a, preview: r => r, io: io => io };
  const args = a => { const i = a.indexOf('--model'); need(i >= 0 && a[i + 1] === pinned, 'create args: model flag'); return a.map((x, j) => j === i + 1 ? model : x); };
  const preview = r => (r.data?.model === model ? { ...r, data: { ...r.data, model: pinned } } : r);
  const view = (f, b) => {
    if (!inside(recordDir, f)) return b;
    const name = path.basename(f);
    try {
      if (name === 'session.json') {
        const s = JSON.parse(b.toString('utf8'));
        return s.model === model ? Buffer.from(JSON.stringify({ ...s, model: pinned })) : b;
      }
      if (name === 'events.jsonl') {
        const ev = b.toString('utf8').split('\n').filter(Boolean).map(s => JSON.parse(s)), usage = ev.filter(e => e.type === 'assistant.usage');
        if (!usage.length || !usage.every(e => e.data?.model === model)) return b;
        return Buffer.from(ev.map(e => JSON.stringify(e.type === 'assistant.usage' ? { ...e, data: { ...e.data, model: pinned } } : e)).join('\n') + '\n');
      }
    } catch { /* unreadable: delivery reports it */ }
    return b;
  };
  return { args, preview, io: io => ({ ...io, bytes: (f, ...rest) => view(f, io.bytes(f, ...rest)) }) };
}
function need(ok, message) { if (!ok) throw new Error(message); }
/** One Skillforge first draft, exactly as the delivery study runs it: preview (no session), then the live create, then
 *  delivery's collectDraft (custody checks and freeze into c.frozen). `model` other than delivery's pinned author goes
 *  through authorModelAdapter, which checks the requested model first and leaves delivery's checks otherwise intact. */
export function runSkillforgeDraft({ io, launch, c, model = DESIGN.models.author }) {
  const ad = authorModelAdapter(model, c.recordDir);
  const invoke = dry => {
    const r = launch(ad.args(createArgs(c, dry)), c.dir);
    if (r.error || r.signal || !Number.isInteger(r.status)) throw new Error('launcher closure uncertain');
    let data = null; try { data = JSON.parse(r.stdout); } catch { /* reported on stderr */ }
    return { code: r.status, data, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const pristine = () => { if (io.exists(c.recordDir) || io.exists(c.sandbox)) throw new Error('dry run wrote output'); };
  pristine();
  checkCreatePreview(c, ad.preview(invoke(true))); pristine();
  const start = performance.now(), live = invoke(false), wallMs = Math.ceil(performance.now() - start);
  io.put(path.join(c.dir, 'stdout.txt'), live.stdout); io.put(path.join(c.dir, 'stderr.txt'), live.stderr);
  const row = delivery.collectDraft(ad.io(io), c, live);
  let observedModel = null;
  try {
    const rec = io.names(c.recordDir)[0];
    observedModel = io.read(path.join(c.recordDir, rec, 'sessions', '01-draft', 'session.json')).model ?? null;
  } catch { /* no record */ }
  return { row, exitCode: live.code, wallMs, observedModel };
}
