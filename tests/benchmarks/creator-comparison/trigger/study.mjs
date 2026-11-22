import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { SKILLS, requestsFor, skillByName } from './skills.mjs';
import { STOCK_ROOT, LAUNCHER, verifyVariant, skillforgeEnv, authorPacket, createArgs, launcherSha256, unsafeLauncherArg, receivedRequestProblem, skillforgeReport } from './candidate-prompt.mjs';
import { TRIAL, DRAFT, MAX_TURN_USD, ARM_REFUSED } from './claude-trigger.mjs';
import { offline } from '../claude-slot.mjs';
import { unknownCapExceeded, unknownSessionLimit } from '../study-stops.mjs';

// Plan, materialisation and study loops for the description-rule trigger study. Everything up to
// a live loop is pure or local file work; live loops need an explicit authorisation and a spend
// ceiling, and take their session runners as parameters so tests can drive them without a model.
export const ARMS = Object.freeze(['current', 'candidate', 'anthropic']);
export const COPILOT_ARMS = Object.freeze(['current', 'candidate']);
export const SIZES = Object.freeze({
  full: Object.freeze({ skills: SKILLS.length, repeats: 3 }),
  prototype: Object.freeze({ skills: 1, repeats: 1 }),
});
// Estimates, not bills, except the reservations, which are worst cases. Skillforge drafts and
// Copilot trials report no dollar cost: their figures are the premium-request price converted at
// the rate the earlier studies used, and are reserved and charged as estimates. A Claude trial or
// Anthropic draft reserves its CLI budget stop plus one maximum model turn, and is charged that
// reservation whenever Claude Code reports no final cost.
export const COST = Object.freeze({
  skillforgeDraftUsd: 0.59,
  // 0.33 premium requests per Haiku 4.5 trigger session (observed in the prototype) × premiumRequestUsd.
  copilotTrialUsd: 0.0132,
  // GitHub's published price for a Copilot premium request beyond the plan allowance.
  premiumRequestUsd: 0.04,
  claudeTrialUsd: Object.freeze([0.01, 0.04]), claudeTrialReserveUsd: TRIAL.reserveUsd,
  anthropicDraftUsd: null, anthropicDraftReserveUsd: DRAFT.reserveUsd, maxTurnUsd: MAX_TURN_USD,
});
export const DEFAULT_SEED = 20261122;
// Fixed before any live run (protocol.md, "Decision rule").
export const DECISION = Object.freeze({
  maxUnscoredShare: 0.1,
  minPositiveGainPoints: 15, minSkillsNotWorse: 4, bootstrapResamples: 10000, bootstrapSeed: 20261122,
  maxNearMissRisePoints: 5, maxSkillExtraFalseLoads: 3,
  maxCopilotSelectionDropPoints: 5, maxCopilotFalsePositiveRisePoints: 5,
});
const SCORED = new Set(['loaded', 'not-loaded']);
const sha = b => createHash('sha256').update(b).digest('hex');
const round = n => Math.round(n * 100) / 100;
const round4 = n => Math.round(n * 10000) / 10000;
const rate = (a, b) => b ? round4(a / b) : null;
const points = (a, b) => a === null || b === null ? null : round4((a - b) * 100);

export function selectSkills(size, only = null) {
  if (only) return [skillByName(only)];
  return SKILLS.slice(0, SIZES[size].skills);
}

// mulberry32: small, seeded and reproducible; it decides order and bootstrap draws, never outcomes.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(items, random) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Every Claude trigger trial, in run order: shuffled within each repeat so arms and skills interleave. */
export function buildSchedule({ size = 'full', seed = DEFAULT_SEED, skill = null } = {}) {
  if (!SIZES[size]) throw Error(`Unknown size ${size}.`);
  if (!Number.isSafeInteger(seed) || seed < 0) throw Error('The seed must be a non-negative whole number.');
  const random = rng(seed), skills = selectSkills(size, skill), rows = [];
  for (let repeat = 1; repeat <= SIZES[size].repeats; repeat++) {
    const block = skills.flatMap(s => ARMS.flatMap(arm => requestsFor(s).map(q =>
      ({ trialId: `${s.name}:${arm}:${q.id}:r${repeat}`, skill: s.name, arm, requestId: q.id, kind: q.kind, repeat }))));
    rows.push(...shuffle(block, random));
  }
  return rows.map((r, i) => Object.freeze({ sequence: i + 1, ...r }));
}

/** Session counts and cost estimates. Pure: builds no folder and starts no process. */
export function planReport({ size = 'full', seed = DEFAULT_SEED, skill = null } = {}) {
  const skills = selectSkills(size, skill), { repeats } = SIZES[size];
  const requests = skills.reduce((n, s) => n + requestsFor(s).length, 0);
  const claudeTrials = requests * ARMS.length * repeats, copilotTrials = requests * COPILOT_ARMS.length * repeats;
  const [low, high] = COST.claudeTrialUsd;
  const skillforgeUsd = skills.length * 2 * COST.skillforgeDraftUsd, copilotUsd = copilotTrials * COST.copilotTrialUsd;
  const schedule = buildSchedule({ size, seed, skill });
  return {
    size, seed, repeats, skills: skills.map(s => s.name), arms: [...ARMS],
    requestsPerSkill: skills.map(s => ({ skill: s.name, positives: s.positives.length, nearMisses: s.nearMisses.length })),
    authoring: {
      skillforgeDrafts: skills.length * 2, skillforgeUsd: round(skillforgeUsd),
      anthropicDrafts: skills.length, anthropicUsd: null, anthropicReserveUsd: COST.anthropicDraftReserveUsd,
      anthropicWorstUsd: round(skills.length * 2 * COST.anthropicDraftReserveUsd),
    },
    claude: { trials: claudeTrials, usdLow: round(claudeTrials * low), usdHigh: round(claudeTrials * high),
      perTrialStopUsd: TRIAL.maxUsd, perTrialReserveUsd: COST.claudeTrialReserveUsd,
      worstIfNoCostReportedUsd: round(claudeTrials * COST.claudeTrialReserveUsd), unknownCap: Math.floor(unknownSessionLimit(claudeTrials)) },
    copilot: { trials: copilotTrials, usd: round(copilotUsd), maxRunsPerSkill: requestsFor(skills[0]).length * COPILOT_ARMS.length * repeats },
    totalKnownUsd: { low: round(skillforgeUsd + claudeTrials * low + copilotUsd), high: round(skillforgeUsd + claudeTrials * high + copilotUsd) },
    firstTrials: schedule.slice(0, 6).map(r => r.trialId),
  };
}

export function formatPlan(p) {
  const s = n => n === 1 ? '' : 's';
  return [
    `Plan: ${p.size} (${p.skills.length} skill${s(p.skills.length)} x ${p.arms.length} arms x 16 requests x ${p.repeats} repeat${s(p.repeats)}), seed ${p.seed}`,
    `Skills: ${p.skills.join(', ')}`,
    `Authoring: ${p.authoring.skillforgeDrafts} Skillforge drafts on Copilot (estimate ~$${p.authoring.skillforgeUsd} at $${COST.skillforgeDraftUsd} each), ` +
      `${p.authoring.anthropicDrafts} Anthropic draft${s(p.authoring.anthropicDrafts)} on Claude (cost unknown; $${p.authoring.anthropicReserveUsd} reserved per attempt, at most one retry)`,
    `Claude trigger trials: ${p.claude.trials} sessions, estimate ~$${p.claude.usdLow}-$${p.claude.usdHigh} ($${COST.claudeTrialUsd[0]}-$${COST.claudeTrialUsd[1]} each); ` +
      `$${p.claude.perTrialReserveUsd} reserved per trial (CLI stop $${p.claude.perTrialStopUsd} + one maximum turn $${COST.maxTurnUsd}), ` +
      `charged in full when no cost is reported (worst case $${p.claude.worstIfNoCostReportedUsd}); stops after ${p.claude.unknownCap} unscored trials`,
    `Copilot regression trials: ${p.copilot.trials} sessions, estimate ~$${p.copilot.usd} ($${COST.copilotTrialUsd} each; --max-runs ${p.copilot.maxRunsPerSkill} per skill, reserved per skill)`,
    `Estimated total: ~$${p.totalKnownUsd.low}-$${p.totalKnownUsd.high} plus the Anthropic drafts`,
    `First trials: ${p.firstTrials.join(', ')}`,
    'Dry run: no folder made, no session started, nothing spent.',
  ].join('\n');
}

// ---- Descriptions ----

/** Reads the frontmatter description of a SKILL.md: plain, quoted, folded or literal YAML scalars. */
export function readDescription(skillMd) {
  const text = skillMd.replaceAll('\r\n', '\n').replace(/^\uFEFF/, '');
  const head = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!head) throw Error('SKILL.md has no frontmatter.');
  const lines = head[1].split('\n'), i = lines.findIndex(l => /^description:/.test(l));
  if (i < 0) throw Error('SKILL.md has no description.');
  const first = lines[i].slice('description:'.length).trim(), more = [];
  for (let j = i + 1; j < lines.length && (/^\s+\S/.test(lines[j]) || lines[j] === ''); j++) more.push(lines[j]);
  while (more.length && more.at(-1) === '') more.pop();
  if (/^[>|][+-]?$/.test(first)) {
    const indent = Math.min(...more.filter(l => l.trim()).map(l => l.match(/^ */)[0].length));
    const body = more.map(l => l.slice(indent));
    return (first[0] === '|' ? body.join('\n') : body.join('\n').replace(/([^\n])\n(?=[^\n])/g, '$1 ')).trim();
  }
  const joined = [first, ...more.map(l => l.trim())].join(' ').trim();
  if (joined.startsWith('"')) {
    try { return JSON.parse(joined); } catch { return joined.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\'); }
  }
  if (joined.startsWith("'")) return joined.slice(1, -1).replaceAll("''", "'");
  return joined;
}

/** The SKILL.md body (everything after the frontmatter). */
export function readBody(skillMd) {
  const text = skillMd.replaceAll('\r\n', '\n').replace(/^\uFEFF/, '');
  const head = /^---\n[\s\S]*?\n---(?:\n|$)/.exec(text);
  if (!head) throw Error('SKILL.md has no frontmatter.');
  return text.slice(head[0].length);
}

const normalize = d => d.replace(/\s+/g, ' ').trim();
/** The problem with a description as it would be rendered, or null. Same limits as Skillforge's validator. */
export function descriptionProblem(description) {
  if (typeof description !== 'string') return 'not text';
  const d = normalize(description);
  if (!d) return 'empty';
  if (d.length > 1024) return `${d.length} characters, over 1024`;
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(d)) return 'control characters';
  return null;
}

/** Re-renders a SKILL.md with only name and description in the frontmatter, so arms differ only there. */
export function renderSkill(name, description, body) {
  const problem = descriptionProblem(description);
  if (problem) throw Error(`Description for ${name}: ${problem}.`);
  return `---\nname: ${name}\ndescription: ${JSON.stringify(normalize(description))}\n---\n${body.startsWith('\n') ? body.slice(1) : body}`;
}

function listFiles(dir, prefix = '', skipEvals = true) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) return skipEvals && e.name === 'evals' ? [] : listFiles(path.join(dir, e.name), rel, skipEvals);
    if (!e.isFile()) throw Error(`${path.join(dir, e.name)} is not a regular file.`);
    return [rel];
  }).sort();
}
/** Hash of every file (path and bytes) under a skill folder. */
export function treeSha(dir) {
  return sha(listFiles(dir, '', false).map(f => `${f}\0${sha(fs.readFileSync(path.join(dir, f)))}\n`).join(''));
}

export const AUTHORING_FILE = 'authoring.json';
/**
 * Replaces each ASCII `$` directly followed by a digit with U+FF04 (＄), so dollar amounts in a
 * shared body are not read as Claude Code's `$N` argument substitution. `${` and `$ARGUMENTS` are untouched.
 */
export function neutralizeDollarDigits(text) {
  let count = 0;
  return { text: text.replace(/\$(?=\d)/g, () => { count++; return '\uFF04'; }), count };
}
/** The refusal message the shared passive-content check gives a staged arm tree, or null when it passes. */
export function passiveRefusal(name, skillMd, extras = []) {
  const files = new Map([['SKILL.md', Buffer.from(skillMd)], ...extras]);
  try { offline.passive(files, name, offline.treeDigest(files)); return null; } catch (e) { return e?.message ?? String(e); }
}
function readAuthoring(draftsDir) {
  const file = path.join(draftsDir, AUTHORING_FILE);
  if (!fs.existsSync(file)) throw Error(`${file} is missing: arms are chosen from the authoring outcomes that "author" records.`);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(doc.rows)) throw Error(`${file} has no rows.`);
  return doc.rows;
}

/**
 * Builds the three arms of each skill. A skill takes part only if the authoring record says all
 * three of its drafts were 'drafted' and every description is valid; everything is checked before
 * anything is written. The body and supporting files come from the CURRENT Skillforge draft; each
 * arm swaps in only its own draft's description. In the shared body and supporting files every `$`
 * followed by a digit becomes ＄ (see neutralizeDollarDigits); descriptions are never changed.
 * Layout in and out: <dir>/<skill>/<arm>/<skill>/SKILL.md.
 */
export function materializeArms(draftsDir, outDir, skills = SKILLS) {
  if (fs.existsSync(outDir)) throw Error(`${outDir} already exists; arms are built once.`);
  const rows = readAuthoring(draftsDir), planned = [], excluded = [];
  for (const s of skills) {
    const mine = ARMS.map(arm => rows.find(r => r.skill === s.name && r.arm === arm) ?? null);
    if (mine.every(r => !r)) continue;
    const missing = ARMS.filter((arm, i) => !mine[i] || mine[i].outcome !== 'drafted');
    if (missing.length) {
      excluded.push({ skill: s.name, reason: missing.map(arm => `${arm}: ${mine[ARMS.indexOf(arm)]?.outcome ?? 'not authored'}`).join('; ') });
      continue;
    }
    const src = arm => path.join(draftsDir, s.name, arm, s.name);
    for (const arm of ARMS) {
      if (!fs.existsSync(path.join(src(arm), 'SKILL.md'))) throw Error(`The ${arm} draft of ${s.name} is recorded as drafted but has no SKILL.md.`);
    }
    const rawBody = readBody(fs.readFileSync(path.join(src('current'), 'SKILL.md'), 'utf8'));
    const descriptions = Object.fromEntries(ARMS.map(arm => [arm, readDescription(fs.readFileSync(path.join(src(arm), 'SKILL.md'), 'utf8'))]));
    const problems = ARMS.map(arm => [arm, descriptionProblem(descriptions[arm])]).filter(([, p]) => p);
    if (problems.length) { excluded.push({ skill: s.name, reason: problems.map(([arm, p]) => `${arm} description: ${p}`).join('; ') }); continue; }
    const extras = listFiles(src('current')).filter(f => f !== 'SKILL.md');
    // Only the shared body and supporting files are neutralized, identically for every arm.
    const neutral = neutralizeDollarDigits(rawBody), body = neutral.text;
    let dollarDigits = neutral.count;
    const extraBytes = extras.map(f => {
      const bytes = fs.readFileSync(path.join(src('current'), f));
      let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return [f, bytes]; }
      const n = neutralizeDollarDigits(text); dollarDigits += n.count;
      return [f, Buffer.from(n.text)];
    });
    const texts = Object.fromEntries(ARMS.map(arm => [arm, renderSkill(s.name, descriptions[arm], body)]));
    // The same passive-content check every trial runs before it starts, so a refusal costs nothing.
    const refused = ARMS.map(arm => [arm, passiveRefusal(s.name, texts[arm], extraBytes)]).filter(([, p]) => p);
    if (refused.length) { excluded.push({ skill: s.name, reason: refused.map(([arm, p]) => `${arm}: ${ARM_REFUSED}: ${p}`).join('; ') }); continue; }
    planned.push({ s, body, extras, extraBytes, texts, descriptions, dollarDigits });
  }
  const manifest = { schema: 2, bodyFrom: 'current', skills: {}, excluded };
  for (const { s, body, extras, extraBytes, texts, descriptions, dollarDigits } of planned) {
    const entry = { body: sha(body), supportingFiles: extras, bodyNeutralized: { dollarDigits }, arms: {} };
    for (const arm of ARMS) {
      const dest = path.join(outDir, s.name, arm, s.name);
      fs.mkdirSync(dest, { recursive: true });
      fs.writeFileSync(path.join(dest, 'SKILL.md'), texts[arm]);
      for (const [f, bytes] of extraBytes) {
        fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
        fs.writeFileSync(path.join(dest, f), bytes);
      }
      entry.arms[arm] = { description: normalize(descriptions[arm]), skillMd: sha(texts[arm]), tree: treeSha(dest) };
    }
    manifest.skills[s.name] = entry;
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'arms.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

/** Re-checks an arm's folder against arms.json; throws on any difference. */
export function verifyArm(armsDir, manifest, skill, arm) {
  const want = manifest.skills?.[skill]?.arms?.[arm];
  if (!want?.skillMd || !want.tree) throw Error(`arms.json has no hashes for ${skill}/${arm}.`);
  const dir = path.join(armsDir, skill, arm, skill);
  if (sha(fs.readFileSync(path.join(dir, 'SKILL.md'))) !== want.skillMd || treeSha(dir) !== want.tree) {
    throw Error(`${skill}/${arm} differs from arms.json; the arms were changed after they were built.`);
  }
}
export function verifyArms(armsDir, manifest) {
  for (const skill of Object.keys(manifest.skills ?? {})) for (const arm of ARMS) verifyArm(armsDir, manifest, skill, arm);
}

// ---- Copilot regression check ----

/** A Skillforge trigger suite with the same 16 requests; each request's files become its fixture folder. */
export function writeCopilotSuite(skill, dir) {
  const suite = { schemaVersion: 1, skillName: skill.name, id: `${skill.name}-trigger`,
    description: 'Description-rule trigger study: the same requests as the Claude Code trials.', cases: [] };
  for (const q of requestsFor(skill)) {
    const c = { id: `${q.kind === 'positive' ? 'positive' : 'near-miss'}-${q.id}`, kind: 'trigger', prompt: q.prompt,
      shouldInvoke: q.kind === 'positive', tags: [q.kind] };
    if (q.files.length) {
      const fixture = path.join(dir, 'fixtures', q.id);
      fs.mkdirSync(fixture, { recursive: true });
      for (const f of q.files) fs.writeFileSync(path.join(fixture, f), skill.fixtures[f]);
      c.fixture = `fixtures/${q.id}`;
    }
    suite.cases.push(c);
  }
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'evals.json');
  fs.writeFileSync(file, JSON.stringify(suite, null, 2) + '\n');
  return file;
}

/** `trigger test` of the candidate-rule draft against the current-rule draft, first-tool rule, same seed. */
export function copilotArgs({ armsDir, suite, skill, repeats, seed, out, sandbox, dryRun = true }) {
  const n = requestsFor(skillByName(skill)).length * COPILOT_ARMS.length * repeats;
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', LAUNCHER, 'trigger', 'test',
    path.join(armsDir, skill, 'candidate', skill), '--baseline', path.join(armsDir, skill, 'current', skill),
    '--suite', suite, '--repeats', String(repeats), '--trigger-rule', 'first-tool', '--seed', String(seed),
    '--max-runs', String(n), '--out', out, '--sandbox-root', sandbox, ...(dryRun ? ['--dry-run'] : []), '--json'];
}

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

const listDirs = dir => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : [];
/**
 * The premium requests one Copilot batch used: the sum over its trials in the one new run's
 * benchmark.json, or null unless exactly one new run exists and every planned trial reported one.
 */
export function copilotBatchPremium(runsDir, before, sessions) {
  const fresh = listDirs(runsDir).filter(d => !before.includes(d));
  if (fresh.length !== 1) return null;
  let trials;
  try { trials = JSON.parse(fs.readFileSync(path.join(runsDir, fresh[0], 'benchmark.json'), 'utf8')).trials; } catch { return null; }
  if (!Array.isArray(trials) || trials.length !== sessions || !trials.every(t => Number.isFinite(t?.premiumRequests) && t.premiumRequests >= 0)) return null;
  return round4(trials.reduce((sum, t) => sum + t.premiumRequests, 0));
}

/**
 * Writes one suite per skill under `copilotDir` and returns the trigger-test commands. With
 * `execute`, runs them: dry-run (no sign-in, no session, no spend) unless `live` is set. A live
 * batch reserves its estimate on `ledger` first and is not started if that could pass the ceiling.
 */
export function copilotPlan({ armsDir, copilotDir, size = 'full', seed = DEFAULT_SEED, skill = null, execute = false, live = false, ledger = null, spawn = spawnSync, launcherDigest = launcherSha256 }) {
  if (live && !ledger) throw Error('A live Copilot check needs a spend ceiling.');
  const { repeats } = SIZES[size], rows = [];
  if (live) verifyArms(armsDir, JSON.parse(fs.readFileSync(path.join(armsDir, 'arms.json'), 'utf8')));
  const launcher = execute ? launcherDigest() : null;
  for (const s of selectSkills(size, skill)) {
    const sessions = requestsFor(s).length * COPILOT_ARMS.length * repeats, estimate = round4(sessions * COST.copilotTrialUsd);
    if (live && !ledger.fits(estimate)) {
      rows.push({ skill: s.name, halted: `spend ceiling: $${ledger.spent} spent, the next batch is estimated at $${estimate}` });
      break;
    }
    if (execute && launcherDigest() !== launcher) {
      rows.push({ skill: s.name, halted: 'the Skillforge launcher changed during the check' });
      break;
    }
    const suiteDir = path.join(copilotDir, s.name, 'suite'), suite = writeCopilotSuite(s, suiteDir);
    const args = copilotArgs({ armsDir, suite, skill: s.name, repeats, seed, out: path.join(copilotDir, s.name, 'runs'),
      sandbox: path.join(copilotDir, s.name, 'sandbox'), dryRun: !live });
    // The requests travel in the suite file; the arguments are paths and numbers only.
    const unsafe = unsafeLauncherArg(args);
    if (unsafe !== null) throw Error(`A trigger-test argument cannot pass through the launcher intact: ${unsafe}`);
    const row = { skill: s.name, suite, sessions, estimateUsd: estimate, launcherSha256: launcher, command: [POWERSHELL, ...args] };
    if (execute) {
      const runsDir = path.join(copilotDir, s.name, 'runs'), before = listDirs(runsDir);
      const r = spawn(POWERSHELL, args, { env: skillforgeEnv(STOCK_ROOT), encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
      if (live) {
        const premium = copilotBatchPremium(runsDir, before, sessions);
        row.premiumRequests = premium;
        row.costUsd = premium === null ? estimate : round4(premium * COST.premiumRequestUsd);
        row.costSource = premium === null ? 'estimate' : 'premium-requests';
        ledger.charge(premium === null ? null : row.costUsd, estimate);
      }
      row.exitCode = r.status;
      try { row.result = JSON.parse(r.stdout); } catch { row.stderr = (r.stderr ?? '').slice(-2000); }
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Reads the Copilot rates from the trigger-test benchmarks (one per skill, under
 * <copilotDir>/<skill>/runs/<run>/benchmark.json), pooled over skills. The candidate is the tested
 * skill; the current description is its version baseline (previous_skill).
 */
export function readCopilotResults(copilotDir, skills) {
  const problems = [], pooled = { current: { TP: 0, FN: 0, FP: 0, TN: 0 }, candidate: { TP: 0, FN: 0, FP: 0, TN: 0 } }, perSkill = {};
  for (const skill of skills) {
    const runs = path.join(copilotDir, skill, 'runs');
    const found = fs.existsSync(runs) ? fs.readdirSync(runs).filter(d => fs.existsSync(path.join(runs, d, 'benchmark.json'))) : [];
    if (found.length !== 1) { problems.push(`${skill}: ${found.length} trigger-test benchmarks, expected 1`); continue; }
    const doc = JSON.parse(fs.readFileSync(path.join(runs, found[0], 'benchmark.json'), 'utf8'));
    const arms = { candidate: doc.trigger, current: doc.trigger?.previous_skill };
    if (doc.status !== 'complete') problems.push(`${skill}: benchmark status ${doc.status}`);
    for (const [arm, t] of Object.entries(arms)) {
      if (!t?.confusion) { problems.push(`${skill}: no ${arm} trigger results`); continue; }
      if (t.rule !== 'first-tool') problems.push(`${skill}: ${arm} trigger rule ${t.rule}`);
      if (t.progress && t.progress.missing !== 0) problems.push(`${skill}: ${arm} has ${t.progress.missing} missing trials`);
      for (const k of ['TP', 'FN', 'FP', 'TN']) pooled[arm][k] += t.confusion[k] ?? 0;
      (perSkill[skill] ??= {})[arm] = { ...t.confusion };
    }
  }
  const rates = c => ({ ...c, selection: rate(c.TP, c.TP + c.FN), falsePositive: rate(c.FP, c.FP + c.TN) });
  return { complete: problems.length === 0, problems, current: rates(pooled.current), candidate: rates(pooled.candidate), perSkill };
}

// ---- Spend ceiling and stops ----

/** Reserves each session's worst case before it starts; halts before the ceiling could be passed. */
export function createLedger(maxUsd) {
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw Error('A positive --max-usd spend ceiling is required.');
  let spent = 0;
  return {
    get spent() { return round4(spent); },
    get maxUsd() { return maxUsd; },
    fits: worst => spent + worst <= maxUsd + 1e-9,
    /** Charges the reported cost, or the worst case when there is none. */
    charge(actual, worst) { spent += Number.isFinite(actual) && actual >= 0 ? actual : worst; return spent; },
  };
}

/** Unknown and invalid trials are recorded and the study goes on, unless they pile up. Breaches stop it. */
export function createStops(planned) {
  let unknown = 0, inRow = 0;
  return {
    get unknown() { return unknown; },
    record(outcome, reason = null) {
      if (outcome === 'breach') return 'integrity breach';
      if (outcome === 'not-started') return String(reason ?? '').startsWith(ARM_REFUSED) ? reason : 'a trial could not start on the pinned host';
      if (outcome === 'unknown' || outcome === 'invalid') {
        unknown++; inRow++;
        if (unknownCapExceeded(unknown, planned)) return `${unknown} unknown or invalid trials exceed the cap of ${Math.floor(unknownSessionLimit(planned))}`;
        if (inRow >= 3) return 'three unknown or invalid trials in a row';
      } else inRow = 0;
      return null;
    },
  };
}

// ---- Results ----

function tally(rows) {
  const c = { trials: rows.length, loaded: 0, notLoaded: 0, unknown: 0, invalid: 0, within4: 0, secondaryScored: 0, costUsd: 0 };
  for (const r of rows) {
    c.costUsd = round4(c.costUsd + (r.costUsd ?? 0));
    if (r.outcome === 'loaded') c.loaded++;
    else if (r.outcome === 'not-loaded') c.notLoaded++;
    else if (r.outcome === 'invalid') c.invalid++;
    else c.unknown++;
    if (r.secondary === 'loaded' || r.secondary === 'not-loaded') { c.secondaryScored++; if (r.secondary === 'loaded') c.within4++; }
  }
  c.scored = c.loaded + c.notLoaded;
  c.loadRate = rate(c.loaded, c.scored);
  c.within4Rate = rate(c.within4, c.secondaryScored);
  return c;
}

/** Per arm and kind, pooled ("arm/kind") and per skill ("skill/arm/kind"). */
export function summarize(results) {
  const groups = {};
  for (const r of results) for (const k of [`${r.arm}/${r.kind}`, `${r.skill}/${r.arm}/${r.kind}`]) (groups[k] ??= []).push(r);
  return Object.fromEntries(Object.entries(groups).map(([k, rows]) => [k, tally(rows)]));
}

/**
 * Paired bootstrap of the pooled positive load-rate difference (candidate - current), in points:
 * request items are resampled with replacement within each skill; both arms keep each item's trials.
 */
export function bootstrapGain(results, { resamples = DECISION.bootstrapResamples, seed = DECISION.bootstrapSeed } = {}) {
  const bySkill = new Map();
  for (const r of results) {
    if (r.kind !== 'positive' || !COPILOT_ARMS.includes(r.arm) || !SCORED.has(r.outcome)) continue;
    const items = bySkill.get(r.skill) ?? new Map(); bySkill.set(r.skill, items);
    const it = items.get(r.requestId) ?? { current: [0, 0], candidate: [0, 0] }; items.set(r.requestId, it);
    it[r.arm][1]++; if (r.outcome === 'loaded') it[r.arm][0]++;
  }
  const groups = [...bySkill.values()].map(m => [...m.values()]);
  if (!groups.length) return { point: null, lower: null, upper: null, resamples: 0 };
  const diff = draw => {
    const s = { current: [0, 0], candidate: [0, 0] };
    for (const g of groups) for (let k = 0; k < g.length; k++) {
      const it = draw(g, k);
      for (const arm of COPILOT_ARMS) { s[arm][0] += it[arm][0]; s[arm][1] += it[arm][1]; }
    }
    return s.current[1] && s.candidate[1] ? s.candidate[0] / s.candidate[1] - s.current[0] / s.current[1] : null;
  };
  const random = rng(seed), stats = [];
  for (let i = 0; i < resamples; i++) {
    const d = diff(g => g[Math.floor(random() * g.length)]);
    if (d !== null) stats.push(d);
  }
  stats.sort((a, b) => a - b);
  const pt = diff((g, k) => g[k]);
  return { point: pt === null ? null : round4(pt * 100), lower: stats.length ? round4(stats[Math.floor(0.025 * stats.length)] * 100) : null,
    upper: stats.length ? round4(stats[Math.ceil(0.975 * stats.length) - 1] * 100) : null, resamples: stats.length };
}

/**
 * The pre-registered rule (protocol.md). Verdict ADOPT only if every check holds; INCONCLUSIVE when
 * the run is incomplete or halted, too many trials are unscored, or the Copilot results are missing
 * or incomplete; otherwise KEEP-CURRENT. The Anthropic arm is reported on every metric, never gated.
 */
export function evaluateDecision({ results, planned, halted, copilot = null }) {
  const table = summarize(results), skills = [...new Set(results.map(r => r.skill))].sort();
  const get = k => table[k] ?? tally([]);
  const arms = Object.fromEntries(ARMS.map(arm => {
    const all = results.filter(r => r.arm === arm), unscored = all.filter(r => !SCORED.has(r.outcome)).length;
    return [arm, { positive: get(`${arm}/positive`), nearMiss: get(`${arm}/near-miss`), trials: all.length, unscoredShare: rate(unscored, all.length) }];
  }));
  const perSkill = Object.fromEntries(skills.map(s => [s, Object.fromEntries(ARMS.map(arm => [arm, {
    positiveLoadRate: get(`${s}/${arm}/positive`).loadRate, within4Rate: get(`${s}/${arm}/positive`).within4Rate,
    nearMissFalseLoads: get(`${s}/${arm}/near-miss`).loaded, nearMissFalseLoadRate: get(`${s}/${arm}/near-miss`).loadRate,
  }]))]));

  const gain = points(arms.candidate.positive.loadRate, arms.current.positive.loadRate);
  const notWorse = skills.filter(s => perSkill[s].candidate.positiveLoadRate !== null && perSkill[s].current.positiveLoadRate !== null &&
    perSkill[s].candidate.positiveLoadRate >= perSkill[s].current.positiveLoadRate).length;
  const bootstrap = bootstrapGain(results);
  const nearRise = points(arms.candidate.nearMiss.loadRate, arms.current.nearMiss.loadRate);
  const extraFalse = Object.fromEntries(skills.map(s => [s, perSkill[s].candidate.nearMissFalseLoads - perSkill[s].current.nearMissFalseLoads]));
  const copilotDelta = copilot ? {
    selectionDropPoints: points(copilot.current.selection, copilot.candidate.selection),
    falsePositiveRisePoints: points(copilot.candidate.falsePositive, copilot.current.falsePositive),
  } : null;

  const checks = {
    completeRun: Number.isSafeInteger(planned) && results.length === planned && (halted ?? null) === null,
    unscoredCurrent: arms.current.trials > 0 && arms.current.unscoredShare <= DECISION.maxUnscoredShare,
    unscoredCandidate: arms.candidate.trials > 0 && arms.candidate.unscoredShare <= DECISION.maxUnscoredShare,
    copilotAvailable: !!copilot && copilot.complete === true,
    positiveGain: gain !== null && gain >= DECISION.minPositiveGainPoints,
    skillsNotWorse: notWorse >= DECISION.minSkillsNotWorse,
    bootstrapLowerAboveZero: bootstrap.lower !== null && bootstrap.lower > 0,
    nearMissRate: nearRise !== null && nearRise <= DECISION.maxNearMissRisePoints,
    nearMissPerSkill: skills.every(s => extraFalse[s] <= DECISION.maxSkillExtraFalseLoads),
    copilotSelection: copilotDelta?.selectionDropPoints != null && copilotDelta.selectionDropPoints <= DECISION.maxCopilotSelectionDropPoints,
    copilotFalsePositives: copilotDelta?.falsePositiveRisePoints != null && copilotDelta.falsePositiveRisePoints <= DECISION.maxCopilotFalsePositiveRisePoints,
  };
  const gate = ['completeRun', 'unscoredCurrent', 'unscoredCandidate', 'copilotAvailable'];
  const verdict = gate.some(k => !checks[k]) ? 'INCONCLUSIVE' : Object.values(checks).every(Boolean) ? 'ADOPT' : 'KEEP-CURRENT';
  return {
    verdict, adopt: verdict === 'ADOPT', failed: Object.keys(checks).filter(k => !checks[k]), checks,
    planned, ran: results.length, halted: halted ?? null,
    gainPoints: gain, skillsNotWorse: notWorse, bootstrap, nearMissRisePoints: nearRise, extraFalseLoadsPerSkill: extraFalse,
    copilot: copilot ? { current: copilot.current, candidate: copilot.candidate, ...copilotDelta, problems: copilot.problems ?? [] } : null,
    arms, perSkill, reference: 'anthropic is reported on every metric and is not part of the decision',
  };
}

// ---- Live loops ----

function requireLive({ authorize, maxUsd, seed }) {
  if (authorize !== true) throw Error('Live model sessions need --authorize-ai-use.');
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw Error('Live model sessions need --max-usd <ceiling>.');
  if (seed !== undefined && (!Number.isSafeInteger(seed) || seed < 0)) throw Error('Live trigger runs need an explicit --seed.');
}
function appendResult(file, row) { fs.appendFileSync(file, JSON.stringify(row) + '\n'); }

/**
 * Runs the Claude trigger trials in schedule order. `runTrial` is runTriggerTrial in live use.
 * Each trial gets its own workspace (exactly the request's files) and record folder under runDir.
 * The decision is made afterwards by `decide`, which also needs the Copilot results.
 */
export async function runClaudeStudy({ armsDir, runDir, size, seed, skill = null, maxUsd, authorize, runTrial }) {
  requireLive({ authorize, maxUsd, seed });
  if (fs.existsSync(runDir)) throw Error(`${runDir} already exists; a run never resumes or replays.`);
  const manifest = JSON.parse(fs.readFileSync(path.join(armsDir, 'arms.json'), 'utf8'));
  verifyArms(armsDir, manifest);
  const schedule = buildSchedule({ size, seed, skill }).filter(r => manifest.skills[r.skill]);
  if (!schedule.length) throw Error('No skill in the schedule has all three arms.');
  fs.mkdirSync(path.join(runDir, 'trials'), { recursive: true });
  const ledger = createLedger(maxUsd), stops = createStops(schedule.length), results = [], file = path.join(runDir, 'results.jsonl');
  fs.writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({ size, seed, skill, maxUsd, planned: schedule.length,
    reservePerTrialUsd: COST.claudeTrialReserveUsd, arms: manifest }, null, 2) + '\n');
  let halted = null;
  for (const row of schedule) {
    if (!ledger.fits(COST.claudeTrialReserveUsd)) { halted = `spend ceiling: $${ledger.spent} spent, next trial reserves $${COST.claudeTrialReserveUsd}`; break; }
    verifyArm(armsDir, manifest, row.skill, row.arm);
    const s = skillByName(row.skill), q = requestsFor(s).find(x => x.id === row.requestId);
    const base = path.join(runDir, 'trials', String(row.sequence).padStart(4, '0'));
    const workspace = path.join(base, 'workspace'), recordDir = path.join(base, 'record');
    fs.mkdirSync(workspace, { recursive: true }); fs.mkdirSync(recordDir);
    for (const f of q.files) fs.writeFileSync(path.join(workspace, f), s.fixtures[f]);
    const receipt = await runTrial({ trialId: row.trialId, workspace, recordDir, skillDir: path.join(armsDir, row.skill, row.arm, row.skill),
      skillName: row.skill, prompt: q.prompt, inputs: [...q.files], maxUsd: TRIAL.maxUsd });
    const spentBefore = ledger.spent;
    ledger.charge(receipt.started === false ? 0 : receipt.costUsd, COST.claudeTrialReserveUsd);
    const result = { ...row, outcome: receipt.outcome, reason: receipt.reason ?? null, firstTool: receipt.firstTool ?? null,
      secondary: receipt.secondary ?? null, loadedAtCall: receipt.loadedAtCall ?? null, secondaryUnknown: receipt.secondaryUnknown ?? null,
      costUsd: receipt.costUsd ?? null, costSource: receipt.costSource ?? null, usageEstimateUsd: receipt.usageEstimateUsd ?? null,
      charged: round4(ledger.spent - spentBefore) };
    results.push(result); appendResult(file, result);
    halted = stops.record(receipt.outcome, receipt.reason);
    if (halted) break;
  }
  const report = { planned: schedule.length, ran: results.length, complete: results.length === schedule.length && !halted,
    spentUsd: ledger.spent, halted, summary: summarize(results) };
  fs.writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

/** Applies the decision rule to a finished run folder; anything but a complete, unhalted full run is INCONCLUSIVE. */
export function decideRun(runDir, copilotDir = null) {
  const run = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
  const resultsFile = path.join(runDir, 'results.jsonl'), summaryFile = path.join(runDir, 'summary.json');
  const results = fs.existsSync(resultsFile) ? fs.readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  // No summary means the run did not finish its loop.
  const halted = fs.existsSync(summaryFile) ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')).halted : 'run did not finish (no summary.json)';
  const scope = run.size === 'full' && !run.skill ? null : `a ${run.size}${run.skill ? ` ${run.skill}` : ''} run is never used to decide`;
  const copilot = copilotDir ? readCopilotResults(copilotDir, Object.keys(run.arms.skills)) : null;
  const d = evaluateDecision({ results, planned: run.planned, halted: halted ?? scope, copilot });
  return scope ? { ...d, verdict: 'INCONCLUSIVE', adopt: false, scope } : d;
}

const RETRIES = 1;
/**
 * Writes the three first drafts per skill: Skillforge with the stock rule (current), Skillforge
 * with the candidate rule through a shadow root (candidate), and Anthropic's skill-creator on
 * Claude Code (anthropic). Every arm's outcome goes to <arm>/outcome.json and <draftsDir>/authoring.json,
 * which `arms` reads. A harness rejection of an Anthropic draft is retried once; a second rejection
 * makes that arm unknown and the skill excluded. `createSkillforge` and `createAnthropic` are injected for tests.
 */
export async function authorDrafts({ draftsDir, shadowRoot, size, skill = null, maxUsd, authorize, createSkillforge = runSkillforgeCreate, createAnthropic, launcherDigest = launcherSha256 }) {
  requireLive({ authorize, maxUsd });
  verifyVariant();
  fs.mkdirSync(draftsDir, { recursive: true });
  const launcher = launcherDigest();
  const ledger = createLedger(maxUsd), rows = [], ledgerFile = path.join(draftsDir, AUTHORING_FILE);
  const kept = fs.existsSync(ledgerFile) ? JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).rows ?? [] : [];
  const publish = () => {
    const mine = new Set(rows.map(r => `${r.skill}/${r.arm}`));
    fs.writeFileSync(ledgerFile, JSON.stringify({ schema: 1, rows: [...kept.filter(r => !mine.has(`${r.skill}/${r.arm}`)), ...rows] }, null, 2) + '\n');
  };
  const finish = halted => { publish(); return { rows, spentUsd: ledger.spent, halted }; };
  for (const s of selectSkills(size, skill)) {
    for (const arm of ARMS) {
      const dir = path.join(draftsDir, s.name, arm), outcomeFile = path.join(dir, 'outcome.json');
      if (fs.existsSync(dir)) {
        rows.push(fs.existsSync(outcomeFile) ? { ...JSON.parse(fs.readFileSync(outcomeFile, 'utf8')), reused: true } :
          { skill: s.name, arm, outcome: 'unknown', reason: 'folder exists without outcome.json' });
        continue;
      }
      fs.mkdirSync(dir, { recursive: true });
      let row;
      if (arm === 'anthropic') {
        const attempts = [];
        for (let n = 1; n <= 1 + RETRIES; n++) {
          if (!ledger.fits(COST.anthropicDraftReserveUsd)) return finish(`spend ceiling: $${ledger.spent} spent, an Anthropic draft reserves $${COST.anthropicDraftReserveUsd}`);
          const at = path.join(dir, `attempt-${n}`), workspace = path.join(at, 'workspace'), recordDir = path.join(at, 'record');
          fs.mkdirSync(path.join(workspace, s.name), { recursive: true }); fs.mkdirSync(recordDir);
          const prompt = `Use the offered skill-creator skill to author the requested skill. Save its files under the precreated ${s.name}/ folder in your working directory.\n\n${authorPacket(s)}`;
          const r = await createAnthropic({ workspace, recordDir, name: s.name, prompt });
          ledger.charge(r.started === false ? 0 : r.costUsd, COST.anthropicDraftReserveUsd);
          attempts.push({ attempt: n, outcome: r.outcome, reason: r.reason ?? null, guardReason: r.guardReason ?? null, costUsd: r.costUsd ?? null });
          if (r.outcome === 'drafted') fs.cpSync(path.join(workspace, s.name), path.join(dir, s.name), { recursive: true });
          if (r.outcome !== 'rejected') break;
        }
        const last = attempts.at(-1);
        const outcome = last.outcome === 'rejected' ? 'unknown' : last.outcome;
        row = { skill: s.name, arm, outcome, reason: outcome === 'unknown' ? `harness rejected the stream ${attempts.length} times` : last.reason, attempts };
      } else {
        if (!ledger.fits(COST.skillforgeDraftUsd)) return finish(`spend ceiling: $${ledger.spent} spent, a Skillforge draft is estimated at $${COST.skillforgeDraftUsd}`);
        if (launcherDigest() !== launcher) { fs.rmSync(dir, { recursive: true }); return finish(`the Skillforge launcher changed during the study (bound ${launcher.slice(0, 12)})`); }
        const packet = authorPacket(s), record = path.join(dir, 'record');
        const r = createSkillforge({ root: arm === 'current' ? STOCK_ROOT : shadowRoot, prompt: packet, out: path.join(dir, s.name),
          record, sandbox: path.join(dir, 'sandbox') });
        const premium = Number.isFinite(r.premiumRequests) ? r.premiumRequests : null;
        const costUsd = r.started === false ? 0 : premium === null ? null : round4(premium * COST.premiumRequestUsd);
        ledger.charge(costUsd, COST.skillforgeDraftUsd);
        let { outcome, reason = null } = r;
        // A request the launcher split or mangled makes the draft unusable, however it turned out.
        const received = r.started === false ? null : receivedRequestProblem(record, packet, r.reportedRecord ?? null);
        if (received && outcome !== 'not-started') { outcome = 'unknown'; reason = received; }
        row = { skill: s.name, arm, outcome, reason, exitCode: r.exitCode ?? null, launcherSha256: launcher,
          premiumRequests: premium, costUsd: costUsd ?? COST.skillforgeDraftUsd, costSource: costUsd === null ? 'estimate' : 'premium-requests' };
      }
      fs.writeFileSync(outcomeFile, JSON.stringify(row, null, 2) + '\n');
      rows.push(row); publish();
      if (['breach', 'not-started'].includes(row.outcome)) return finish(`${s.name}/${arm}: ${row.outcome}: ${row.reason}`);
    }
  }
  return finish(null);
}

function runSkillforgeCreate({ root, prompt, out, record, sandbox }) {
  if (!root) throw Error('The candidate arm needs a shadow root (run.mjs shadow <dir>).');
  const args = createArgs({ prompt, out, record, sandbox });
  // Refuse before any session if PowerShell 5.1 would mangle an argument on the way to node.
  if (unsafeLauncherArg(args) !== null) return { started: false, outcome: 'unknown', reason: 'description-mangled: an argument contains a double quote', exitCode: null };
  const r = spawnSync(POWERSHELL, args,
    { env: skillforgeEnv(root), encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(out), 'stdout.txt'), r.stdout ?? '');
  fs.writeFileSync(path.join(path.dirname(out), 'stderr.txt'), r.stderr ?? '');
  const drafted = r.status === 0 && fs.existsSync(path.join(out, 'SKILL.md'));
  const report = skillforgeReport(r.stdout, r.stderr);
  return { outcome: drafted ? 'drafted' : 'failed', reason: drafted ? null : `exit ${r.status}`, exitCode: r.status,
    reportedRecord: report.record, premiumRequests: report.premiumRequests };
}
