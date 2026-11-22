import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn as spawnProcess } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { offline, OUTPUT_TOKEN_CAP } from '../creator-comparison/claude-slot.mjs';
import { nativeGuards as g } from '../creator-comparison/claude-native.mjs';
import { observeWithFlagDetail } from '../creator-comparison/frame-diagnostics.mjs';
import { NATIVE, SETTINGS, canonical, sha256 } from './protocol.mjs';
import { generateCases } from './cases.mjs';
import { loadCommittedCase } from './custody.mjs';

// Operator-run diagnostic: ONE Claude Code session launched like #17's no-skill
// control slot, with every raw stdout byte kept in a private file outside the
// checkout and the registered guard run in observe-only mode. Not a study slot:
// no registration, reservation, receipt, grading or retry.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const SLOT = 'final-s1-p1-1-none-0';
const USAGE = 'Usage: node probe.mjs --out ABSOLUTE_DIR [--case CASE_ID --custody CASES_DIR] [--harness-output-cap] [--authorize-ai-use]';
// #17 ran every slot with this per-response output cap. --harness-output-cap uses the current harness cap instead.
const STUDY_17_OUTPUT_TOKENS = 4096;
const OPTIONS = new Map([['--out', 'out'], ['--case', 'caseId'], ['--custody', 'custody']]);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const within = (a, b) => { const r = path.relative(a, b); return r === '' || (!path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep)); };
const label = v => v === undefined ? null : typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(v) ? v : 'other';
const wait = ms => new Promise(ok => setTimeout(ok, ms).unref());
function need(ok, message) { if (!ok) throw new Error(message); }

function parse(argv) {
  const a = { authorized: false, outputTokens: STUDY_17_OUTPUT_TOKENS };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--authorize-ai-use' && !a.authorized) { a.authorized = true; continue; }
    if (argv[i] === '--harness-output-cap' && a.outputTokens === STUDY_17_OUTPUT_TOKENS) { a.outputTokens = OUTPUT_TOKEN_CAP; continue; }
    const field = OPTIONS.get(argv[i]), value = argv[i + 1];
    need(field && a[field] === undefined && typeof value === 'string' && value && !value.startsWith('--'), USAGE);
    a[field] = value; i++;
  }
  need(a.out !== undefined && (a.caseId === undefined) === (a.custody === undefined), USAGE);
  return a;
}
function outside(dir, flag) {
  need(/^[a-z]:[\\/]/i.test(dir), `${flag} must be an absolute local path`);
  const d = path.resolve(dir);
  need(!within(REPO, d) && !within(d, REPO), `${flag} must be outside the repository checkout`);
  for (let p = d; ; p = path.dirname(p)) {
    need(!fs.existsSync(path.join(p, '.git')), `${flag} must be outside any git checkout`);
    if (p === path.dirname(p)) return d;
  }
}

// Same arguments as claude-slot.mjs command() for a no-skill slot (no --plugin-dir).
const command = (o, sid) => ['--print', '--restricted', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
  '--session-id', sid, '--no-session-persistence', '--model', NATIVE.model, '--max-budget-usd', String(o.maxUsd),
  '--prompt-suggestions', 'false', '--permission-mode', 'dontAsk',
  '--permission-prompts', 'none', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  '--tools', o.tools.join(','), '--settings', JSON.stringify(o.settings)];
// Same supervisor environment as claude-slot.mjs startJob() for a no-skill slot, except
// CLAUDE_CODE_MAX_OUTPUT_TOKENS keeps #17's value unless --harness-output-cap is given.
function supervisor(o, root, exe, sid) {
  const win = 'C:\\Windows', sys = path.join(win, 'System32'), ps = path.join(sys, 'WindowsPowerShell', 'v1.0');
  const home = path.join(root, 'home'), config = path.join(root, 'config'), tmp = path.join(root, 'scratch');
  const stop = path.join(root, 'stop'), done = path.join(root, 'done'), locks = [path.join(o.w, 'input.json')];
  const env = {
    SystemRoot: win, WINDIR: win, ProgramFiles: process.env.ProgramFiles, ComSpec: path.join(sys, 'cmd.exe'),
    APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
    PATH: [sys, path.join(process.env.ProgramFiles, 'Git', 'cmd')].join(';'), PSModulePath: path.join(ps, 'Modules'), PATHEXT: '.EXE;.COM',
    HOME: home, USERPROFILE: process.env.USERPROFILE, CLAUDE_CONFIG_DIR: config, TMP: tmp, TEMP: tmp, CLAUDE_CODE_TMPDIR: tmp,
    PSModuleAnalysisCachePath: path.join(tmp, 'ModuleAnalysisCache'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0',
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTO_COMPACT: '1', DISABLE_COMPACT: '1', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0', CLAUDE_CODE_MAX_RETRIES: '0', ANTHROPIC_MAX_RETRIES: '0', CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(o.outputTokens),
    CC16_JOB: JSON.stringify({ parent: process.pid, exe, args: command(o, sid).map(offline.quoteArg).join(' '),
      pin: NATIVE.binarySha256, cwd: o.w, locks, dirs: [], stop, done, horizon: (o.seconds + 100) * 1000 }),
  };
  return { env, sys, exe: path.join(ps, 'powershell.exe'), dirs: [home, config, tmp], locks, stop, done };
}

function plan(out, outputTokens) {
  const o = { outputTokens, w: path.join(out, 'workspace'), r: path.join(out, 'native'), name: null, authoring: false,
    tools: [...NATIVE.tools], maxUsd: NATIVE.maxUsd, seconds: SETTINGS.executionSeconds };
  o.settings = g.settingsFor(o);
  return { out, o, frames: path.join(out, 'frames.jsonl'), summary: path.join(out, 'summary.json'), prompt: path.join(out, 'prompt.txt') };
}
function chooseCase(a) {
  if (a.caseId === undefined) {
    // Disposable inputs from #17's own generator, in the shape of its halted case s1-p1.
    const row = generateCases(randomBytes(32).toString('hex'), []).find(c => c.id === 's1-p1');
    return { source: 'disposable', id: 's1-p1-shaped', prompt: row.prompt, input: canonical(row.input) };
  }
  const { cases } = JSON.parse(fs.readFileSync(path.join(HERE, 'registration.json'), 'utf8'));
  const pin = cases.find(c => c.id === a.caseId);
  need(pin, `--case must be one of ${cases.map(c => c.id).join(', ')}`);
  const material = loadCommittedCase(outside(a.custody, '--custody'), pin);
  return { source: 'study-17-holdout', id: pin.id, prompt: material.prompt.toString('utf8'), input: material.input };
}

function describe(a, p, d) {
  let exe = '<claude.exe on PATH>', binary;
  try { exe = d.nativeBinary(); binary = `pinned SHA-256 verified (${NATIVE.binarySha256})`; }
  catch (e) { binary = `NOT verified: ${g.fact(e)}; a live run would refuse`; }
  const s = supervisor(p.o, path.join(p.o.r, 'private-host'), exe, '<fresh-session-uuid>');
  let state = 'does not exist yet; create it (private to you, empty) before a live run';
  if (fs.existsSync(p.out)) state = fs.readdirSync(p.out).length ? 'exists but is NOT empty; a live run would refuse' : 'exists and is empty';
  let kase = `fresh disposable case from cases.mjs (same generator and shape as #17's s1-p1), new seed at launch; prompt kept in ${p.prompt}`;
  if (a.caseId !== undefined) {
    const c = chooseCase(a);
    kase = `#17 holdout case ${c.id} from ${a.custody}; prompt and input match the registration pins `
      + `(prompt ${sha256(Buffer.from(c.prompt))}, input ${sha256(c.input)}). RESULTS.md advises against reusing this holdout.`;
  }
  d.log([
    'Claude Code stream probe: DRY RUN. Nothing was spawned or written.',
    `Mirrors #17 no-skill control slot ${SLOT}: Claude Code ${NATIVE.version}, ${NATIVE.model}, tools ${p.o.tools.join(',')},`
      + ` dontAsk, $${p.o.maxUsd} per-command stop, ${p.o.seconds} s turn deadline, 60 s preflight.`,
    `Output cap: CLAUDE_CODE_MAX_OUTPUT_TOKENS=${p.o.outputTokens} (${p.o.outputTokens === STUDY_17_OUTPUT_TOKENS ? "#17's value; add --harness-output-cap for the current harness cap " + OUTPUT_TOKEN_CAP : 'current harness cap; #17 used ' + STUDY_17_OUTPUT_TOKENS})`,
    `Binary: ${exe} (${binary})`,
    `Case: ${kase}`,
    `Output directory: ${p.out} (${state})`,
    `  raw stdout, verbatim: ${p.frames}`,
    `  summary:              ${p.summary}`,
    `  workspace:            ${p.o.w} (input.json only)`,
    `  record:               ${p.o.r} (private-host stage, removed afterwards)`,
    `Supervisor (cwd ${s.sys}): ${s.exe} -NoLogo -NoProfile -NonInteractive -Command <claude-slot.mjs broker script, `
      + `${offline.brokerSource.length} chars, sha256 ${sha256(offline.brokerSource)}>`,
    `Claude command line, inside the supervisor's Windows job (cwd ${p.o.w}):`,
    `${offline.quoteArg(exe)} ${command(p.o, '<fresh-session-uuid>').map(offline.quoteArg).join(' ')}`,
    `Environment keys (nothing else inherited): ${Object.keys(s.env).join(', ')}`,
    'Session: initialize, catalog/settings/permissions/hooks attestation, free /context, then the one prompt; no retry.',
    `Run live: node ${path.join(HERE, 'probe.mjs')} --out ${offline.quoteArg(p.out)}`
      + `${a.caseId === undefined ? '' : ` --case ${a.caseId} --custody ${offline.quoteArg(a.custody)}`}`
      + `${a.outputTokens === STUDY_17_OUTPUT_TOKENS ? '' : ' --harness-output-cap'} --authorize-ai-use`,
  ].join('\n'));
  return 0;
}

function channel(child, raw, rows, spawned) {
  async function* tee(stream) {
    for await (const chunk of stream) {
      for (let at = 0; at < chunk.length;) at += fs.writeSync(raw, chunk, at);
      yield chunk;
    }
  }
  const stream = g.frames(tee(child.stdout));
  const before = p => {
    let t;
    return Promise.race([p, new Promise((_, no) => {
      t = setTimeout(() => no(new Error('probe deadline passed')), Math.max(0, io.end - performance.now()));
    })]).finally(() => clearTimeout(t));
  };
  const note = m => {
    const supervisorLine = m.type === undefined && typeof m.job === 'string';
    rows.push({ index: rows.length, phase: io.phase, ms: Math.round(performance.now() - spawned),
      type: supervisorLine ? 'supervisor' : label(m.type), subtype: label(supervisorLine ? m.job : m.subtype) });
    return m;
  };
  const io = { end: performance.now() + 60000, phase: 'supervisor',
    async next() {
      const { value, done } = await before(stream.next());
      need(!done, 'native stream ended early');
      return note(value);
    },
    async rest() { for (let r; !(r = await before(stream.next())).done;) note(r.value); },
    send: m => before(new Promise((ok, no) => child.stdin.write(JSON.stringify(m) + '\n', e => e ? no(e) : ok()))),
    async control(subtype, fields = {}) {
      const id = randomUUID();
      await io.send({ type: 'control_request', request_id: id, request: { subtype, ...fields } });
      const m = await io.next();
      need(m.type === 'control_response' && m.response?.request_id === id && m.response.subtype === 'success' &&
        object(m.response.response), `native ${subtype} attestation unavailable`);
      return m.response.response;
    },
  };
  return io;
}
async function shutdown(job, io, failed) {
  if (failed) {
    try { fs.writeFileSync(job.stop, '', { flag: 'wx' }); } catch {}
    if (io) { io.end = performance.now() + 6000; await io.rest().catch(() => {}); }
    job.child.stdout.resume();
  }
  job.child.stdin.end();
  let closed = await Promise.race([job.closed, wait(6000).then(() => null)]);
  if (closed === null) { job.child.kill(); closed = await Promise.race([job.closed, wait(2000).then(() => false)]); }
  let proof = null;
  try { proof = JSON.parse(g.bytes(job.done, 128)); } catch {}
  return { supervisorExitedCleanly: closed === true, jobEmpty: proof?.empty === true, rootExitedCleanly: proof?.clean ?? null };
}

async function live(a, p, d) {
  const out = g.directory(p.out), { o } = p;
  g.privateLocation(out); g.requirePrivate(out);
  need(!fs.readdirSync(out).length, '--out must be an existing, empty directory private to you');
  const kase = chooseCase(a), input = path.join(o.w, 'input.json');
  for (const dir of [o.w, o.r]) fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(input, kase.input, { flag: 'wx', mode: 0o600 });
  if (kase.source === 'disposable') fs.writeFileSync(p.prompt, kase.prompt, { flag: 'wx', mode: 0o600 });
  g.requirePrivate(o.w, o.r, input);
  const exe = d.nativeBinary(), sid = randomUUID(), raw = fs.openSync(p.frames, 'wx', 0o600);
  const summary = { probe: 'claude-stream-probe', mirrors: SLOT, version: NATIVE.version, model: NATIVE.model,
    maxUsd: o.maxUsd, seconds: o.seconds, outputTokens: o.outputTokens, case: { source: kase.source, id: kase.id,
      promptSha256: sha256(Buffer.from(kase.prompt)), inputSha256: sha256(kase.input) },
    status: 'not-started', failure: null, promptReleasedAtMs: null, result: null, firstRejection: null, frames: [] };
  let claim, job, io, failed = true;
  try {
    g.requirePrivate(p.frames);
    claim = g.claimStage(o.r);
    g.requirePrivate(claim.root);
    const s = supervisor(o, claim.root, exe, sid);
    o.sid = sid;
    for (const dir of s.dirs) fs.mkdirSync(dir);
    g.requirePrivate(...s.dirs, ...s.locks);
    const spawned = performance.now();
    const child = d.spawn(s.exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', offline.brokerSource],
      { cwd: s.sys, env: s.env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.on('error', () => {});
    const closed = new Promise(ok => {
      child.once('error', () => ok(false));
      child.once('close', (code, signal) => ok(code === 0 && !signal));
    });
    job = { child, closed, stop: s.stop, done: s.done };
    io = channel(child, raw, summary.frames, spawned);
    const ready = await io.next();
    need(ready.job === 'ready' && Number.isSafeInteger(ready.pid) && ready.pid > 0, `native supervisor refused: ${label(ready.step)}`);
    io.phase = 'preflight';
    const pre = await offline.preflight(io, o, ready.pid);
    need(equal(pre.host.builtinPlugins, [...NATIVE.builtinNames].sort()), 'native built-ins differ from #17');
    claim.verify();
    need(equal(fs.readdirSync(o.w), ['input.json']) && sha256(g.bytes(input, 256 * 1024)) === summary.case.inputSha256,
      'workspace changed before the prompt');
    const t = offline.trace(o, pre), start = performance.now();
    io.phase = 'turn'; io.end = start + o.seconds * 1000;
    summary.status = 'started'; summary.promptReleasedAtMs = Math.round(start - spawned);
    await io.send({ type: 'user', session_id: sid, parent_tool_use_id: null, message: { role: 'user', content: kase.prompt } });
    // Observe-only: a rejection is recorded and the turn continues to its result.
    let m;
    do {
      m = await io.next();
      const row = summary.frames.at(-1), diagnostics = {};
      row.afterPromptMs = Math.round(performance.now() - start);
      try { observeWithFlagDetail(t, m, diagnostics, sid); row.guard = 'accepted'; }
      catch (e) {
        const { type, subtype, guard, ...detail } = diagnostics.rejectedFrame ?? {};
        Object.assign(row, detail, { guard: 'rejected', rejectedBy: guard ?? null, reason: e.message, category: e.reason ?? null });
        summary.firstRejection ??= row.index;
      }
    } while (m.type !== 'result');
    summary.result = { subtype: label(m.subtype), isError: m.is_error === true, numTurns: m.num_turns ?? null,
      totalCostUsd: Number.isFinite(m.total_cost_usd) ? m.total_cost_usd : null };
    summary.status = 'completed';
    io.phase = 'after'; io.end = performance.now() + 30000;
    child.stdin.end(); await io.rest();
    failed = false;
  } catch (e) { summary.failure = e.message; }
  finally {
    if (job) summary.shutdown = await shutdown(job, io, failed);
    try { fs.fsyncSync(raw); } finally { fs.closeSync(raw); }
    summary.stageRemoved = false;
    if (claim && (!job || summary.shutdown.jobEmpty)) {
      try { claim.remove(); summary.stageRemoved = true; } catch {}
    }
    summary.rawStdout = { path: p.frames, bytes: fs.statSync(p.frames).size, sha256: sha256(fs.readFileSync(p.frames)) };
    fs.writeFileSync(p.summary, JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  print(summary, p, d.log);
  return summary.status === 'completed' ? 0 : 1;
}
function print(s, p, log) {
  const lines = [`Probe ${s.status}${s.failure ? `: ${s.failure}` : ''}. Case: ${s.case.source} ${s.case.id}.`,
    `Raw stdout (private, includes session metadata): ${s.rawStdout.path} (${s.rawStdout.bytes} bytes, sha256 ${s.rawStdout.sha256})`,
    `Summary: ${p.summary}`, '', 'frame  phase      +ms after prompt  type/subtype                      guard'];
  for (const f of s.frames) {
    let guard = f.guard ?? '-';
    if (f.guard === 'rejected') {
      guard = `REJECTED by ${f.rejectedBy} guard: ${f.reason} [${f.category}] failed=${f.failedChecks?.join(',') || 'none'}`
        + ` flags=${f.setFlagFields?.join(',') || 'none'} present=${f.flagFields?.join(',') || 'none'}`
        + ` messageFlags=${f.messageSetFlagFields?.join(',') || 'none'}`;
    }
    lines.push(`${String(f.index).padStart(5)}  ${f.phase.padEnd(10)} ${String(f.afterPromptMs ?? '').padStart(16)}  `
      + `${`${f.type}/${f.subtype ?? '-'}`.padEnd(32)}  ${guard}`);
  }
  lines.push('', s.firstRejection === null ? 'The guard accepted every turn frame.'
    : `First guard rejection (where #17 stopped): frame ${s.firstRejection}. Later rejections may only follow from it.`);
  if (s.result) lines.push(`Result: ${s.result.subtype}, ${s.result.numTurns} turns, $${s.result.totalCostUsd} API-equivalent estimate.`);
  if (s.shutdown) lines.push(`Shutdown: supervisor clean ${s.shutdown.supervisorExitedCleanly}, job empty ${s.shutdown.jobEmpty}, `
    + `root clean ${s.shutdown.rootExitedCleanly}, stage removed ${s.stageRemoved}.`);
  log(lines.join('\n'));
}

/** Without --authorize-ai-use only the plan is printed; nothing is spawned or written. */
export async function probe(argv, deps = {}) {
  const d = { spawn: spawnProcess, nativeBinary: g.nativeBinary, log: console.log, error: console.error, ...deps };
  try {
    const a = parse(argv), p = plan(outside(a.out, '--out'), a.outputTokens);
    return a.authorized ? await live(a, p, d) : describe(a, p, d);
  } catch (e) {
    d.error(`Probe refused: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await probe(process.argv.slice(2));
}
