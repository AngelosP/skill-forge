import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// The candidate description rule is an experiment-only copy of Skillforge's author prompt.
// Skillforge has no switch for alternative prompts, and every file in its prompts/ folder ships
// and is pinned by its own unit tests, so the variant lives here instead. It is selected by
// running the unchanged CLI from a "shadow root": a copy of the tool's package.json, src/ and
// prompts/ in which only prompts/author.md is the variant, with node_modules linked to the
// real install. The stock launcher picks that copy through SKILLFORGE_ROOT. Nothing shipped changes.
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '../../../..');
export const STOCK_ROOT = path.join(REPO, 'tools', 'copilot-skill-creator');
export const STOCK_AUTHOR = path.join(STOCK_ROOT, 'prompts', 'author.md');
export const VARIANT_AUTHOR = path.join(HERE, 'author-description-v2.md');
export const LAUNCHER = path.join(REPO, 'skills', 'copilot-skill-creator', 'scripts', 'skillforge.ps1');
const RULE = /^2\. /;

const lines = file => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n').split('\n');

/** The candidate rule text, after checking that the variant differs from stock in that one line only. */
export function verifyVariant(stock = STOCK_AUTHOR, variant = VARIANT_AUTHOR) {
  const a = lines(stock), b = lines(variant);
  const changed = a.map((line, i) => line === b[i] ? null : i).filter(i => i !== null);
  if (a.length !== b.length || changed.length !== 1 || !RULE.test(a[changed[0]]) || !RULE.test(b[changed[0]])) {
    throw Error('The candidate prompt must equal the stock author prompt except for the first line of rule 2.');
  }
  return { line: changed[0] + 1, stock: a[changed[0]], candidate: b[changed[0]] };
}

/**
 * Builds the shadow root in `dest` (which must not exist yet). `dependencies: false` skips the
 * node_modules link; the prompt loader works without it, but `create` needs it.
 */
export function buildShadowRoot(dest, { dependencies = true } = {}) {
  verifyVariant();
  if (fs.existsSync(dest)) throw Error(`Shadow root ${dest} already exists.`);
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(STOCK_ROOT, 'package.json'), path.join(dest, 'package.json'));
  fs.cpSync(path.join(STOCK_ROOT, 'src'), path.join(dest, 'src'), { recursive: true });
  fs.cpSync(path.join(STOCK_ROOT, 'prompts'), path.join(dest, 'prompts'), { recursive: true });
  fs.copyFileSync(VARIANT_AUTHOR, path.join(dest, 'prompts', 'author.md'));
  if (dependencies) fs.symlinkSync(path.join(STOCK_ROOT, 'node_modules'), path.join(dest, 'node_modules'), 'junction');
  return dest;
}

/** Removes a shadow root, unlinking the node_modules junction first so the real install is never touched. */
export function removeShadowRoot(dest) {
  const link = path.join(dest, 'node_modules');
  const s = fs.lstatSync(link, { throwIfNoEntry: false });
  if (s) {
    if (!s.isSymbolicLink()) throw Error(`${link} is not the dependency link this module creates.`);
    fs.unlinkSync(link);
  }
  fs.rmSync(dest, { recursive: true });
}

const PASSED_ENV = ['SystemRoot', 'SystemDrive', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'HOME', 'APPDATA',
  'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP', 'USERNAME', 'OS'];

/** Launcher environment, as in the follow-up operator: the checkout for "current", a shadow root for "candidate". */
export function skillforgeEnv(root, base = process.env) {
  const env = { SKILLFORGE_ROOT: root };
  for (const k of PASSED_ENV) if (base[k]) env[k] = base[k];
  return env;
}

/** The author packet the follow-up study gave both creators, so drafts are comparable. */
export function authorPacket(skill) {
  return `${skill.brief}\n\nDeliver one passive file-only Agent Skill named ${skill.name}. Use SKILL.md and optional passive text references only. Do not include scripts, hooks, tool grants, external resources or evals. One draft only, with no follow-up questions or revisions.`;
}

/**
 * Content SHA-256 of the launcher. The launcher may change under the study (it is being fixed in
 * the working tree), so it is pinned by content when a study binds, not by git state, and
 * re-checked before every Skillforge session or batch.
 */
export function launcherSha256(file = LAUNCHER) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * Windows PowerShell 5.1 does not escape embedded double quotes when the launcher forwards its
 * arguments to node, so such an argument arrives split or mangled. Returns the first user-text
 * argument that cannot be passed safely, or null.
 */
export function unsafeLauncherArg(args) {
  return args.find(a => typeof a !== 'string' || a.includes('"')) ?? null;
}

const REQUEST = /\nWhat the user wants, in their words:\n\n([\s\S]*?)\n\nContext the user supplied/;
/**
 * Checks that the request a Skillforge `create` session actually received equals the intended
 * packet exactly. Skillforge records each run one level below the record folder it is given:
 * <record>/<runId>/sessions/01-draft/prompt.md. Exactly one run folder must exist; when Skillforge
 * reported its record path (stdout `record` or the stderr `Record: <path>` line) it must be that
 * folder. Returns null when the request matches, otherwise a reason starting with `no-record:`
 * (nothing trustworthy to check) or `description-mangled:` (a real mismatch).
 */
export function receivedRequestProblem(record, packet, reported = null) {
  const runs = fs.existsSync(record) ? fs.readdirSync(record, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : [];
  if (runs.length !== 1) return `no-record: expected one run folder in the record folder, found ${runs.length}`;
  const run = path.join(record, runs[0]);
  if (reported && path.resolve(reported).toLowerCase() !== path.resolve(run).toLowerCase())
    return `no-record: Skillforge reported its record at ${reported}, not the run folder ${run}`;
  const sessions = path.join(run, 'sessions');
  const first = fs.existsSync(sessions) ? fs.readdirSync(sessions).sort().find(d => fs.existsSync(path.join(sessions, d, 'prompt.md'))) : null;
  if (!first) return `no-record: no recorded session prompt in ${runs[0]}`;
  const prompt = fs.readFileSync(path.join(sessions, first, 'prompt.md'), 'utf8').replaceAll('\r\n', '\n');
  const m = REQUEST.exec(prompt);
  if (!m) return `description-mangled: ${first}/prompt.md has no request section`;
  return m[1] === packet ? null : `description-mangled: ${first}/prompt.md request differs from the brief (${m[1].length} vs ${packet.length} characters)`;
}

/** The record path and premium requests a `create` run reported (stdout JSON, else the stderr `Record:` line). */
export function skillforgeReport(stdout, stderr) {
  let json = null;
  try { json = JSON.parse(stdout ?? ''); } catch { /* not a JSON report */ }
  const line = /^Record: (.+)$/m.exec(stderr ?? '');
  const premium = json?.usage?.premiumRequests;
  return {
    record: typeof json?.record === 'string' ? json.record : line ? line[1].trim() : null,
    premiumRequests: Number.isFinite(premium) && premium >= 0 && !(json.usage.unreported > 0) ? premium : null,
  };
}

/** The same first-draft `create` arguments the follow-up study used for Skillforge drafts. */
export function createArgs({ prompt, out, record, sandbox, dryRun = false }) {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', LAUNCHER,
    'create', prompt, '--out', out, '--record', record, '--sandbox-root', sandbox, '--model', 'claude-haiku-4.5',
    '--timeout', '300', '--no-interview', '--max-repairs', '0', ...(dryRun ? ['--dry-run'] : []), '--json'];
}
