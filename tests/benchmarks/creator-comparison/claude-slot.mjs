import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { nativeGuards as g } from './claude-native.mjs';
import { loadPanel } from './seat-routing/panels.mjs';
import { nativeRequest } from '../creator-validation/storage.mjs';
import { validationNativeOptions, recoveryReason, validationCollectionResult, validationCollectionFailure } from '../creator-validation/protocol.mjs';
import { flagDiagnostics } from './frame-diagnostics.mjs';
import { UNATTRIBUTABLE, OUTSIDE_ACCESS } from './study-stops.mjs';

// One private, operator-owned slot. The operator owns the whole-study ledger,
// lock, ordering and grading. Neither a CLI stop nor an API estimate is a bill.
const PUBLIC = path.dirname(fileURLToPath(import.meta.url));
const CREATOR = path.resolve(PUBLIC, '../../../../skill-creator-comparison/anthropic-skills/skills/skill-creator');
const PLAN = '9b25f7e932ed4d947579d7b0ebf6b4faf9ab44299cb92a9f9a20372fc7fa16dc';
const AMEND = '4fa596004d8618da07e267f67c5578b15ee97c6f370a15a1b971c0952c381b76';
const AUTHOR_HASHES = Object.freeze({
  'recipe-scale': '2c655478872c4e5ac1da0cb712f91c6158c2217877971624afa667df4a66c384',
  'calendar-conflicts': 'a060b90c2978bcb529bbf031fc530c1af87ab102249002dfb69bd22f108faabc',
  'bibliography-index': '4a33cd523b9b158799d96103c192cfb9614b5eab17322f2d5c87723802419fd8',
});
const MODEL = 'claude-haiku-4-5-20251001', PLUGIN = 'cc16-catalog';
// A caller-owned session may pin another model (o.model); every registered study keeps the default.
const modelOf = o => o?.model ?? MODEL;
const TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit'], MAX_USD = 0.15;
// Per-response output cap this harness gives Claude Code (CLAUDE_CODE_MAX_OUTPUT_TOKENS).
// Studies registered before this constant existed (#17, follow-up, seat-routing panels) ran with 4096.
export const OUTPUT_TOKEN_CAP = 16000;
// Claude Code 2.1.326 sends exactly this synthetic user frame when a response hits that cap.
export const OUTPUT_LIMIT_RECOVERY = 'Output token limit hit. Resume directly — no apology, no recap of what you were doing. ' +
  'Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.';
const PREVIEW = 'claude-preview.json', SEAL = 'claude-start.json', RESULT = 'claude-result.json';
const sha = b => createHash('sha256').update(b).digest('hex');
const digest = value => sha(JSON.stringify(value));
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s) && s.length === 64;
const object = s => s !== null && typeof s === 'object' && !Array.isArray(s);
const exactFields = (m, keys) => object(m) && Object.keys(m).length === keys.length && keys.every(k => Object.hasOwn(m, k));
const uuid = s => typeof s === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s);
const samePath = (a, b) => path.relative(a, b) === '';
const inside = (a, b) => { const p = path.relative(a, b); return !path.isAbsolute(p) && p !== '..' && !p.startsWith('..' + path.sep); };
const disjoint = (a, b) => !inside(a, b) && !inside(b, a);
class Refused extends Error {
  constructor(fact, reason) { super(fact); this.reason = reason; }
}
function check(ok, fact, reason = 'harness') { if (!ok) throw new Refused(fact, reason); }
const treeDigest = files => sha([...files.keys()].sort().map(k => `${k}\0${sha(files.get(k))}\n`).join(''));
const pub = name => g.bytes(path.join(PUBLIC, name), 64 * 1024);
const ordered = dir => fs.readdirSync(dir).sort();
const fixed = (dir, entries) => equal(ordered(dir), [...entries].sort());

function slotInput(input) {
  const keys = ['workspace', 'recordDir', 'skillDir', 'skillName', 'prompt', 'authoring', 'planDigest',
    'amendmentSha256', 'slotId', 'candidateDigest', 'fixtureSha256', 'maxUsd', 'dryRun'];
  check(object(input) && [null, Object.prototype].includes(Object.getPrototypeOf(input)) &&
    Reflect.ownKeys(input).every(k => keys.includes(k) && 'value' in Object.getOwnPropertyDescriptor(input, k)),
  'only documented slot data fields are accepted');
  const o = { ...input, dryRun: input.dryRun === undefined ? true : input.dryRun,
    maxUsd: input.maxUsd === undefined ? MAX_USD : input.maxUsd };
  check(typeof o.dryRun === 'boolean' && typeof o.authoring === 'boolean', 'invalid slot mode');
  check(typeof o.maxUsd === 'number' && Number.isFinite(o.maxUsd) && o.maxUsd >= .001 && o.maxUsd <= MAX_USD,
    'per-command USD stop must be between 0.001 and 0.15', 'budget');
  return o;
}
function scheduledSlot(o, rows) {
  const row = rows.find(s => s.slotId === o.slotId);
  check(row?.host === 'claude' && o.authoring === (row.phase === 'draft'), 'slot is not a matching scheduled Claude command');
  const name = o.authoring ? 'skill-creator' : row.offering === 'none' ? null : row.briefId;
  check((o.skillName === 'none' ? null : o.skillName) === name &&
    (name ? typeof o.skillDir === 'string' : o.skillDir === null), 'slot offering mismatch');
  check(typeof o.prompt === 'string' && o.prompt.length > 0 && o.prompt.length <= 16000, 'expected one bound UTF-8 prompt');
  return { ...o, name, row, tools: [...TOOLS, ...(name ? ['Skill'] : [])], promptSha256: sha(o.prompt),
    candidateDigest: o.candidateDigest ?? null, fixtureSha256: o.fixtureSha256 ?? null, seconds: o.authoring ? 300 : 180 };
}
function draftPins(o, matches) {
  check(o.candidateDigest == null && o.fixtureSha256 == null && matches, 'author request does not match the fixed public author packet');
}
function finalPins(o, c) {
  check(c?.promptSha256 === o.promptSha256 && o.fixtureSha256 === c.fixtureSha256,
    'prompt or fixture does not match the scheduled case commitment', 'fixture');
  check(o.name ? hex(o.candidateDigest) : o.candidateDigest == null, 'candidate digest does not match the scheduled arm', 'snapshot');
}
function options(input) {
  const raw = slotInput(input);
  check(raw.planDigest === PLAN && raw.amendmentSha256 === AMEND, 'unrecognized study binding');
  const { schema, inputs, design, rows, binding, planDigest } = JSON.parse(pub('preregistration.json'));
  const amendment = JSON.parse(pub('execution-amendment.json'));
  check(binding === 'BOUND' && planDigest === PLAN && digest({ schema, inputs, design, rows }) === PLAN &&
    digest(amendment) === AMEND && amendment.basePlanDigest === PLAN, 'frozen plan or amendment changed');
  const o = scheduledSlot(raw, rows);
  if (o.authoring) {
    draftPins(o, o.promptSha256 === AUTHOR_HASHES[o.row.briefId]);
  } else {
    const manifest = pub('commitment.json');
    check(sha(manifest) === inputs.commitmentDigest && inputs.commitmentDigest === amendment.holdoutCommitment,
      'public holdout commitment changed');
    finalPins(o, JSON.parse(manifest).cases.find(c => c.id === o.row.caseId));
  }
  return { ...o, amendment, hostBaseline: amendment.hostBaseline };
}

const FOLLOWUP_OUTPUTS = { 'signal-debounce': 'signals.json', 'seat-rotation': 'seats.json', 'folder-rollup': 'folders.json' };
const FOLLOWUP_IDS = Object.keys(FOLLOWUP_OUTPUTS);
const FOLLOWUP_SOURCES = ['operator.mjs', 'protocol.md', 'pack.mjs', 'briefs.json', '../pack.mjs', '../study.mjs',
  '../execute-study.mjs', '../claude-slot.mjs', '../claude-native.mjs'];
const FOLLOWUP_CLAUDE = { claudeCode: '2.1.326', requestedModel: MODEL,
  binarySha256: '44e85ac6d3e36b924a0d631d3f69c13a6907491115d71e97c8eb6160c82b2aed',
  transport: '../claude-slot.mjs#runFollowupClaudeSlot', tools: TOOLS, restricted: true, permissionMode: 'dontAsk',
  maxUsd: MAX_USD, builtinNames: ['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring'] };
const OFFICIAL_CREATOR = { repo: 'anthropics/skills', rev: '2dd6bcc0a4733ede749ff44362114a650b66c33a',
  tree: '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8' };
const canonical = v => Buffer.from(JSON.stringify(v, null, 2) + '\n');
const utf8 = b => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);

function followupRows(rows) {
  const keys = ['sequence', 'slotId', 'phase', 'briefId', 'host', 'offering'];
  return Array.isArray(rows) && rows.length === 42 && rows.every((r, i) => {
    if (r?.sequence !== i + 1 || !FOLLOWUP_IDS.includes(r.briefId) || !['claude', 'copilot'].includes(r.host)) return false;
    const draftId = `draft:${r.briefId}:${r.offering}`;
    if (i < 6) return exactFields(r, keys) && r.phase === 'draft' && r.slotId === draftId &&
      r.offering === (r.host === 'claude' ? 'anthropic' : 'skillforge');
    return exactFields(r, [...keys, 'caseId', 'draftSlot']) && r.phase === 'final' &&
      ['anthropic', 'skillforge', 'none'].includes(r.offering) && [`${r.briefId}-a`, `${r.briefId}-b`].includes(r.caseId) &&
      r.slotId === `final:${r.caseId}:${r.host}:${r.offering}` && r.draftSlot === (r.offering === 'none' ? null : draftId);
  }) && new Set(rows.map(r => r.slotId)).size === rows.length;
}
function followupMarker(inputs, briefs, graderSha256) {
  const bytes = pub('followup/commitment.json');
  check(sha(bytes) === inputs.commitmentDigest, 'follow-up commitment changed');
  const m = JSON.parse(utf8(bytes)), ids = FOLLOWUP_IDS.flatMap(id => ['dev', 'a', 'b'].map(s => `${id}-${s}`));
  const pins = ['promptSha256', 'fixtureSha256', 'answerSha256'];
  check(Array.isArray(m.cases) && m.cases.length === ids.length && m.cases.every((c, i) => c?.id === ids[i] &&
    pins.every(k => hex(c[k]))) && pins.every(k => new Set(m.cases.map(c => c[k])).size === ids.length), 'wrong follow-up case commitments');
  const cases = m.cases.map(({ id, promptSha256, fixtureSha256, answerSha256 }) => ({ id, promptSha256, fixtureSha256, answerSha256 }));
  check(bytes.equals(canonical({ version: 1, briefsSha256: sha(canonical(briefs)), graderSha256, cases })),
    'follow-up marker does not match the canonical briefs, checker or case pins');
  return cases;
}
function verifyFollowupPlan(p, expectedDigest) {
  check(exactFields(p, ['schema', 'inputs', 'design', 'rows', 'binding', 'planDigest']), 'unexpected follow-up plan fields');
  const { schema, inputs, design, rows, binding, planDigest } = p;
  check(schema === 1 && binding === 'BOUND' && hex(expectedDigest) && planDigest === expectedDigest &&
    digest({ schema, inputs, design, rows }) === planDigest && design?.id === 'cc16-followup', 'not the bound follow-up plan');
  // The plan digest covers the legacy maxTurns field; it is not an execution setting.
  const { maxTurns: _legacyMaxTurns, ...hostBaseline } = design.hosts?.claude ?? {};
  check(equal(hostBaseline, FOLLOWUP_CLAUDE) && equal(design.creators?.anthropic, OFFICIAL_CREATOR) &&
    equal(design.maxSeconds, { draft: 300, final: 180 }) && design.activation === 'auto' && design.concurrency === 1 && design.repeats === 1 &&
    design.budgets?.claude?.reservePerCommand === MAX_USD, 'follow-up native settings or official creator differ from the pins');
  check(equal(design.outputs, FOLLOWUP_OUTPUTS) && followupRows(rows), 'wrong follow-up families or scheduled slots');
  check(exactFields(inputs, [...FOLLOWUP_SOURCES, 'commitmentDigest']) && hex(inputs.commitmentDigest), 'unexpected follow-up source manifest');
  let briefs, graderSha256;
  // Use only these fixed paths. Parse the same bytes whose digest was verified.
  for (const f of FOLLOWUP_SOURCES) {
    const b = g.bytes(path.join(PUBLIC, 'followup', f), 1024 * 1024);
    check(sha(b) === inputs[f], 'follow-up public source changed');
    if (f === 'briefs.json') briefs = JSON.parse(utf8(b));
    if (f === 'pack.mjs') graderSha256 = sha(utf8(b).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'));
  }
  check(Array.isArray(briefs) && briefs.length === FOLLOWUP_IDS.length && briefs.every((b, i) =>
    exactFields(b, ['id', 'description']) && b.id === FOLLOWUP_IDS[i] && typeof b.description === 'string' &&
    b.description.length < 12000 && b.description.includes(FOLLOWUP_OUTPUTS[b.id])), 'wrong bound follow-up author briefs');
  return { briefs, cases: followupMarker(inputs, briefs, graderSha256), hostBaseline };
}
function followupOptions(input) {
  const raw = slotInput(input);
  check(hex(raw.planDigest) && raw.planDigest === raw.amendmentSha256, 'unrecognized follow-up binding');
  check(raw.maxUsd === MAX_USD, 'follow-up command must use the registered USD stop', 'budget');
  check(fs.existsSync(path.join(PUBLIC, 'followup', 'preregistration.json')), 'no archived bound follow-up plan');
  const p = JSON.parse(pub('followup/preregistration.json'));
  const { briefs, cases, hostBaseline } = verifyFollowupPlan(p, raw.planDigest), o = scheduledSlot(raw, p.rows);
  if (o.authoring) {
    const { id, description } = briefs.find(b => b.id === o.row.briefId);
    const packet = `${description}\n\nDeliver one passive file-only Agent Skill named ${id}. Use SKILL.md and optional passive text references only. Do not include scripts, hooks, tool grants, external resources or evals. One draft only, with no follow-up questions or revisions.`;
    draftPins(o, o.prompt === `Use the offered skill-creator skill to author the requested skill. Save its files under the precreated ${id}/ folder in your working directory.\n\n${packet}`);
  } else finalPins(o, cases.find(c => c.id === o.row.caseId));
  return { ...o, hostBaseline };
}

const stat = p => fs.lstatSync(p, { bigint: true });
const identity = p => { const s = stat(p); check(s.ino !== 0n, 'missing file identity'); return `${s.dev}:${s.ino}:${s.birthtimeNs}`; };
function privateDir(d) {
  d = g.directory(d); g.privateLocation(d);
  check(!d.split(path.sep).some(p => p.startsWith('.') || /^(?:Credentials|MicrosoftAccount)$/i.test(p)),
    'unexpected hidden or account directory');
  return d;
}
const segment = s => /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(s) &&
  !/[.]$/.test(s) && !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)\d)(?:\.|$)/i.test(s);
function inventory(dir, kind) {
  const files = new Map(), paths = [dir]; let total = 0;
  function visit(base, prefix, depth) {
    check(depth < 5, 'slot tree exceeds the depth limit', kind);
    for (const n of ordered(g.directory(base))) {
      check(segment(n) && !/^credentials(?:\.|$)/i.test(n) && paths.length < 64, 'unsafe name or oversized slot tree', kind);
      const file = path.join(base, n), rel = prefix + n, s = stat(file); paths.push(file);
      if (s.isDirectory()) {
        check(kind !== 'snapshot' || !/^(?:evals|scripts|hooks|agents|commands|plugins|skills)$/i.test(n), 'non-passive candidate directory', kind);
        visit(file, rel + '/', depth + 1);
      } else {
        check(s.isFile() && s.nlink === 1n && s.size <= 256n * 1024n &&
          (kind !== 'snapshot' || /\.(md|txt|json|csv|tsv)$/i.test(n)), 'unsafe slot file type or size', kind);
        total += Number(s.size); check(total <= 1024 * 1024, 'slot tree exceeds the byte limit', kind);
        files.set(rel, null);
      }
    }
  }
  visit(dir, '', 0);
  // Check all reparse attributes, owners and DACLs before opening any payload.
  g.requirePrivate(...paths);
  for (const k of files.keys()) files.set(k, g.bytes(path.join(dir, k), 256 * 1024));
  return files;
}

function passive(files, name, expected) {
  check(treeDigest(files) === expected && files.has('SKILL.md'), 'frozen candidate hash or SKILL.md mismatch', 'snapshot');
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let main;
  for (const [k, b] of files) {
    let s; try { s = decoder.decode(b); } catch { throw new Refused('candidate is not UTF-8 text', 'snapshot'); }
    check(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufeff]|![ \t]*(?:`|\[)|^#!|\$\{|\$ARGUMENTS|\$\d|(?:https?|file|ftp):\/\/|<script\b/im.test(s),
      'candidate contains non-passive text or an external resource', 'snapshot');
    if (k === 'SKILL.md') main = s.replaceAll('\r\n', '\n');
  }
  // No executable/frontmatter extensions, YAML anchors, includes or tool grants.
  const head = /^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(main);
  const lines = head?.[1].split('\n') ?? [];
  const names = lines.filter(l => l.startsWith('name:')), descriptions = lines.filter(l => l.startsWith('description:'));
  check(names.length === 1 && new RegExp(`^name: +(?:${name}|"${name}"|'${name}') *$`).test(names[0]) &&
    descriptions.length === 1 && /^description: +[^!&*[{].*/.test(descriptions[0]) &&
    lines.every(l => names.includes(l) || descriptions.includes(l) || /^ +\S/.test(l) || l === ''),
  'candidate frontmatter is not passive name and description only', 'snapshot');
}

function locations(o) {
  o.w = privateDir(o.workspace); o.r = privateDir(o.recordDir);
  check(disjoint(o.w, o.r), 'workspace overlaps slot record');
  if (o.name) {
    o.d = o.authoring ? g.directory(o.skillDir) : privateDir(o.skillDir);
    check([o.w, o.r].every(p => disjoint(p, o.d)), 'skill overlaps slot workspace or record');
    if (o.authoring) check(samePath(o.d, CREATOR), 'only the pinned public creator location is eligible');
    else check(path.basename(o.d) === o.name, 'frozen candidate folder differs from the scheduled skill name', 'snapshot');
  }
  g.requirePrivate(o.w, o.r);
  o.wid = identity(o.w); o.rid = identity(o.r);
}
function preWorkspace(o) {
  check(identity(g.directory(o.w)) === o.wid && fixed(o.w, [o.authoring ? o.row.briefId : 'input.json']),
    'workspace must contain exactly the empty author folder or the committed input.json', 'fixture');
  const f = path.join(o.w, o.authoring ? o.row.briefId : 'input.json');
  g.requirePrivate(f);
  if (o.authoring) check(fixed(g.directory(f), []), 'author output directory is not empty');
  else check(sha(g.bytes(f, 256 * 1024)) === o.fixtureSha256, 'input.json differs from its file commitment', 'fixture');
}
function candidate(o) {
  if (!o.name) return null;
  if (o.authoring) return g.offering(o.d, o.name);
  const files = inventory(o.d, 'snapshot'); passive(files, o.name, o.candidateDigest); return files;
}

// The supervisor joins an unnamed non-breakaway, kill-on-close Windows job
// *before* starting Claude. Two active processes = supervisor + pinned native
// root: no shell or unvetted descendant can run, even briefly then disappear.
// The terminal accounting is from that job handle, never from a PID scan.
const JOB = String.raw`
using System;
using System.Runtime.InteropServices;
public static class SlotJob {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long p,j; public uint flags; public UIntPtr min,max; public uint active;
    public UIntPtr affinity; public uint priority,scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Limits {
    public Basic basic; public ulong a,b,c,d,e,f; public UIntPtr pm,jm,peakp,peakj;
  }
  [StructLayout(LayoutKind.Sequential)] struct Accounting {
    public long a,b,c,d; public uint faults,total,active,terminated;
  }
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr sa, string name);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr j,int k,ref Limits v,uint n);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr j,IntPtr p);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr j,int k,out Accounting v,uint n,IntPtr returned);
  static IntPtr job;
  public static void Bind() {
    job=CreateJobObject(IntPtr.Zero,null); var l=new Limits(); l.basic.flags=0x2008; l.basic.active=2;
    if(job==IntPtr.Zero || !SetInformationJobObject(job,9,ref l,(uint)Marshal.SizeOf(typeof(Limits))) ||
       !AssignProcessToJobObject(job,GetCurrentProcess())) throw new InvalidOperationException();
  }
  public static uint Active() {
    Accounting v;
    if(!QueryInformationJobObject(job,1,out v,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero)) throw new InvalidOperationException();
    return v.active;
  }
}`;

const BROKER = String.raw`
$ErrorActionPreference='Stop'
$p=ConvertFrom-Json $env:CC16_JOB
[Environment]::SetEnvironmentVariable('CC16_JOB',$null)
$step='supervisor'
try {
  Add-Type -TypeDefinition @'
${JOB}
'@
  $parent=[Diagnostics.Process]::GetProcessById($p.parent)
  $null=$parent.Handle
  if ($parent.HasExited) {exit 5}
  $step='native-login-environment'
  if ($env:APPDATA -ne [Environment]::GetFolderPath('ApplicationData') -or
      $env:LOCALAPPDATA -ne [Environment]::GetFolderPath('LocalApplicationData')) {throw 'login'}
  $env:USERPROFILE=$env:HOME
  $step='pinned-image'
  $image=[IO.File]::Open($p.exe,'Open','Read','Read')
  $hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($image)).Replace('-','').ToLowerInvariant()
  if ($hash -cne $p.pin) {throw 'pin'}
  $locks=@()
  foreach($f in $p.locks) { $locks+=,[IO.File]::Open($f,'Open','Read','Read') }
  $step='wrapper-lock'
  $me=[Security.Principal.WindowsIdentity]::GetCurrent().User
  $rule=[Security.AccessControl.FileSystemAccessRule]::new($me, [Security.AccessControl.FileSystemRights]'Write,Delete,DeleteSubdirectoriesAndFiles', 'Deny')
  foreach ($d in $p.dirs) {
    $acl=[IO.Directory]::GetAccessControl($d)
    $acl.AddAccessRule($rule); [IO.Directory]::SetAccessControl($d,$acl)
  }
  $step='windows-job'
  [SlotJob]::Bind()
  $start=[Diagnostics.ProcessStartInfo]::new($p.exe,$p.args)
  $start.UseShellExecute=$false; $start.WorkingDirectory=$p.cwd
  $proc=[Diagnostics.Process]::Start($start)
  if ([SlotJob]::Active() -ne 2) {throw 'job'}
  [Console]::WriteLine('{"job":"ready","pid":'+$proc.Id+'}')
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $killed=$false
  while (!$proc.WaitForExit(50)) {
    if ($parent.HasExited -or $clock.ElapsedMilliseconds -gt $p.horizon -or [IO.File]::Exists($p.stop)) {
      $proc.Kill(); $killed=$true; break
    }
  }
  if (!$proc.WaitForExit(3000) -or [SlotJob]::Active() -ne 1) {throw 'job'}
  foreach ($lock in $locks) {$lock.Dispose()}; $image.Dispose()
  foreach ($d in $p.dirs) {
    $acl=[IO.Directory]::GetAccessControl($d)
    $acl.RemoveAccessRuleSpecific($rule); [IO.Directory]::SetAccessControl($d,$acl)
  }
  $ok=if (!$killed -and $proc.ExitCode -eq 0) {'true'} else {'false'}
  [IO.File]::WriteAllText($p.done, '{"empty":true,"clean":'+$ok+'}')
  exit 0
} catch { [Console]::WriteLine('{"job":"refused","step":"'+$step+'"}'); exit 5 }
`;

const quoteArg = s => '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/g, '$&$&') + '"';
function command(o, sid) {
  return ['--print', '--restricted', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--session-id', sid, '--no-session-persistence', '--model', modelOf(o), '--max-budget-usd', String(o.maxUsd),
    '--prompt-suggestions', 'false', '--permission-mode', 'dontAsk',
    '--permission-prompts', 'none', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--tools', o.tools.join(','), '--settings', JSON.stringify(o.settings), ...(o.plugin ? ['--plugin-dir', o.plugin] : [])];
}
// `inputs` are the workspace files locked for the session: the slot fixture by default.
function startJob(o, root, exe, files, inputs = o.authoring ? [] : ['input.json']) {
  const win = 'C:\\Windows', sys = path.join(win, 'System32'), ps = path.join(sys, 'WindowsPowerShell', 'v1.0');
  const home = path.join(root, 'home'), config = path.join(root, 'config'), tmp = path.join(root, 'scratch');
  for (const d of [home, config, tmp]) fs.mkdirSync(d);
  const stop = path.join(root, 'stop'), done = path.join(root, 'done'), dirs = [], locks = [];
  if (files) {
    dirs.push(o.plugin, path.join(o.plugin, '.claude-plugin'), path.join(o.plugin, 'skills'), path.dirname(o.entry));
    locks.push(path.join(o.plugin, '.claude-plugin', 'plugin.json'));
    for (const key of files.keys()) {
      const f = path.join(path.dirname(o.entry), key); locks.push(f);
      for (let d = path.dirname(f); !dirs.includes(d); d = path.dirname(d)) dirs.push(d);
    }
  }
  for (const f of inputs) locks.push(path.join(o.w, f));
  g.requirePrivate(root, home, config, tmp, ...dirs, ...locks);
  const env = {
    SystemRoot: win, WINDIR: win, ProgramFiles: process.env.ProgramFiles, ComSpec: path.join(sys, 'cmd.exe'),
    APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
    PATH: [sys, path.join(process.env.ProgramFiles, 'Git', 'cmd')].join(';'), PSModulePath: path.join(ps, 'Modules'), PATHEXT: '.EXE;.COM',
    HOME: home, USERPROFILE: process.env.USERPROFILE, CLAUDE_CONFIG_DIR: config, TMP: tmp, TEMP: tmp, CLAUDE_CODE_TMPDIR: tmp,
    PSModuleAnalysisCachePath: path.join(tmp, 'ModuleAnalysisCache'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0',
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTO_COMPACT: '1', DISABLE_COMPACT: '1', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0', CLAUDE_CODE_MAX_RETRIES: '0', ANTHROPIC_MAX_RETRIES: '0', CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(OUTPUT_TOKEN_CAP),
    CC16_JOB: JSON.stringify({ parent: process.pid, exe, args: command(o, o.sid).map(quoteArg).join(' '),
      pin: o.hostBaseline.binarySha256, cwd: o.w, locks, dirs, stop, done, horizon: (o.seconds + 100) * 1000 }),
  };
  const child = spawn(path.join(ps, 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', BROKER],
    { cwd: sys, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => {});
  const closed = new Promise(ok => {
    child.once('error', () => ok(false));
    child.once('close', (code, signal) => ok(code === 0 && !signal));
  });
  return { child, closed, stop, done };
}

async function before(p, end) {
  let t;
  try {
    return await Promise.race([p, new Promise((_, no) => {
      t = setTimeout(() => no(new Refused('native protocol deadline', 'timeout')), Math.max(0, end - performance.now()));
    })]);
  } finally { clearTimeout(t); }
}
function channel(child) {
  const stream = g.frames(child.stdout);
  const io = { end: performance.now() + 60000,
    async next() {
      const { value, done } = await before(stream.next(), io.end);
      check(!done, 'native stream ended before required attestation', 'runtime'); return value;
    },
    eof: async () => check((await before(stream.next(), io.end)).done, 'unexpected extra native output', 'contamination'),
    send: m => before(new Promise((ok, no) => child.stdin.write(JSON.stringify(m) + '\n', e => e ? no(e) : ok())), io.end),
    async control(subtype, fields = {}) {
      const id = randomUUID();
      await io.send({ type: 'control_request', request_id: id, request: { subtype, ...fields } });
      const m = await io.next();
      check(m.type === 'control_response' && m.response?.request_id === id && m.response.subtype === 'success' &&
        object(m.response.response), `native ${subtype} attestation unavailable`, 'runtime');
      return m.response.response;
    },
  };
  return io;
}
const userFrame = (o, content) => ({ type: 'user', session_id: o.sid, parent_tool_use_id: null, message: { role: 'user', content } });
// The native guards attest the default model only. For a caller-pinned model, the exact pinned model is checked here and
// the guards receive a copy that differs from the report in that one field, so every other native check still applies.
function asDefaultModel(v, o) {
  if (modelOf(o) === MODEL || !object(v)) return v;
  check(v.model === o.model, 'unattested or unexpected model', 'runtime');
  return { ...v, model: MODEL };
}
const nativeCatalog = (c, o) => g.catalog(asDefaultModel(c, o), o);
const nativeInit = (m, o, observed) => g.systemInit(asDefaultModel(m, o), o, observed);
const nativeGrants = (settings, live, hooks, o) =>
  g.grants(object(settings) ? { ...settings, applied: asDefaultModel(settings.applied, o) } : settings, live, hooks, o);
async function surfaces(io, o) {
  const observed = nativeCatalog(await io.control('get_context_usage', { detail: 'summary' }), o);
  check(equal((await io.control('mcp_status')).mcpServers, []), 'nonempty or missing MCP status', 'tools');
  nativeGrants(await io.control('get_settings'), await io.control('list_permission_rules'), await io.control('get_hooks_listing'), o);
  return observed;
}
async function localContext(io, o, observed, paid = null) {
  await io.send(userFrame(o, '/context'));
  const native = await io.next();
  const attestation = nativeInit(native, o, observed);
  const m = await io.next(); g.localOutput(m, o.sid);
  const c = m.context_usage;
  // /context presents display rows; only the separate summary RPC attests
  // absolute skill paths, blocked memory/MCP and disabled compaction.
  const skills = c.skills === undefined ? [] : c.skills;
  check(c.model === modelOf(o) && Array.isArray(skills) && skills.length === observed.length &&
    skills.every((s, i) => s?.name === observed[i].name && s.source === observed[i].source &&
      s.plugin_name === PLUGIN && Number.isSafeInteger(s.tokens) && s.tokens >= 0 &&
      Object.keys(s).every(k => ['name', 'source', 'plugin_name', 'tokens'].includes(k))) &&
    ['memoryFiles', 'agents', 'mcpTools', 'mcpInstructions', 'deferredBuiltinTools'].every(k => !Object.hasOwn(c, k) || equal(c[k], [])) &&
    (!Object.hasOwn(c, 'isAutoCompactEnabled') || c.isAutoCompactEnabled === false),
  'local context contradicts the attested catalog or model', 'catalog');
  const result = await io.next();
  // Some native cumulative counters survive a local command. Never count them
  // twice; only accept the exact previous paid totals or a wholly free result.
  const cumulative = paid && paid.total_cost_usd === result.total_cost_usd && equal(paid.modelUsage, result.modelUsage);
  const localCommand = g.localResult(cumulative ? { ...result, total_cost_usd: 0, modelUsage: {} } : result, o.sid);
  return { host: attestation, localCommand };
}
async function preflight(io, o, pid) {
  const i = await io.control('initialize', { promptSuggestions: false, agentProgressSummaries: false });
  check(i.claude_code_version === '2.1.326' && i.pid === pid && i.current_permission_mode === 'dontAsk' &&
    i.session_state === 'idle', 'not the fresh idle pinned root in the owned job', 'runtime');
  const observed = await surfaces(io, o), { host, localCommand } = await localContext(io, o, observed);
  // A matched round trip after the terminal local result is the release
  // barrier. A second result, pending model event, EOF, or a one-shot /context
  // process must fail here, not after writing the study prompt.
  check(equal(nativeCatalog(await io.control('get_context_usage', { detail: 'summary' }), o), observed),
    'catalog changed following the free local command', 'catalog');
  return { observed, host, localCommand };
}
const FRAME_FLAGS = ['isSynthetic', 'is_synthetic', 'synthetic', 'isReplay', 'is_replay', 'isSidechain',
  'isMeta', 'is_meta', 'replayed', 'local_command_run', 'local_command_source', 'local_command_outcome', 'context_usage'];
const cleanFrame = m => !FRAME_FLAGS.some(k => m[k] != null && m[k] !== false);
function nativeTimestamp(s) {
  if (typeof s !== 'string' || (s.length !== 20 && s.length !== 24)) return false;
  const iso = new Date(s).toJSON();
  return iso !== null && (s === iso || s === iso.replace('.000Z', 'Z'));
}
function skillSupplement(m) {
  const msg = m.message, block = msg?.content?.[0];
  return m.type === 'user' && m.isSynthetic === true &&
    exactFields(m, ['type', 'isSynthetic', 'parent_tool_use_id', 'uuid', 'session_id', 'timestamp', 'message']) &&
    m.parent_tool_use_id === null && nativeTimestamp(m.timestamp) &&
    exactFields(msg, ['role', 'content']) && msg.role === 'user' && Array.isArray(msg.content) && msg.content.length === 1 &&
    exactFields(block, ['type', 'text']) && block.type === 'text' && typeof block.text === 'string' &&
    block.text.length > 0 && Buffer.byteLength(block.text) <= 64 * 1024;
}
// The same synthetic frame shape, but only with the exact native recovery text.
const outputLimitRecovery = (m, sid) => m.session_id === sid && skillSupplement(m) && m.message.content[0].text === OUTPUT_LIMIT_RECOVERY;
// A search pattern may be relative, or absolute only when its literal directory prefix (up to the
// last separator before the first glob metacharacter) is the scoped workspace or inside it. Any '..'
// is refused outright, since brace alternatives such as {..,x} can hide a parent step.
function scopedPattern(o, pattern) {
  if (pattern === undefined) return true;
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length >= 2048 ||
    pattern.includes('..')) return false;
  if (!/^[\\/]|[:\x00]/.test(pattern)) return true;
  if (!/^[a-z]:[\\/]/i.test(pattern)) return false;
  const meta = pattern.search(/[*?[{]/), end = meta < 0 ? pattern.length : meta;
  const cut = Math.max(pattern.lastIndexOf('\\', end - 1), pattern.lastIndexOf('/', end - 1));
  const dir = pattern.slice(0, cut + 1), rest = pattern.slice(cut + 1);
  if (/[:*?"<>|\x00-\x1f]/.test(dir.slice(3)) || /[:\x00]/.test(rest) || !inside(o.w, path.resolve(dir))) return false;
  const parts = path.relative(o.w, path.resolve(dir)).split(path.sep).filter(Boolean);
  return plainNames(meta < 0 && rest ? [...parts, rest] : parts);
}
const plainNames = parts => parts.every(n => segment(n) && !/^(?:agents|claude)\.md$/i.test(n));
function scopedTool(o, name, input) {
  const f = ['Read', 'Write', 'Edit'].includes(name) ? input.file_path : input.path ?? '.';
  check(typeof f === 'string' && f.length > 0 && f.length < 2048 &&
    !/^(?:~|\$|[\\/]{2}|[A-Za-z]:(?![\\/]))/.test(f) && !/[:*?"<>|\x00-\x1f]/.test(f.replace(/^[a-z]:[\\/]/i, '')) &&
    !f.split(/[\\/]/).some(s => s === '..') && inside(o.w, path.resolve(o.w, f)),
  'native file request outside scoped workspace', OUTSIDE_ACCESS);
  // Name and pattern failures are not outside access: they make only the session unattributable.
  const parts = path.relative(o.w, path.resolve(o.w, f)).split(path.sep).filter(Boolean);
  check(plainNames(parts), 'ambiguous or customization file request', 'contamination');
  if (name === 'Glob' || name === 'Grep') {
    check(scopedPattern(o, name === 'Glob' ? input.pattern : input.glob), 'out-of-scope search pattern', 'contamination');
  }
}
// A file request outside the scoped workspace is OUTSIDE_ACCESS on sight, unless o.refusedOutside:
// then Claude Code must refuse it (error result) and list it in permission_denials; anything less is OUTSIDE_ACCESS.
function trace(o, pre) {
  const target = pre.observed[0]?.name, pending = new Map(), used = new Set(), ids = new Set(), outside = new Map();
  let selected = false, maySupplement = false, afterAssistant = false, actual = null, calls = 0, outputLimitHits = 0, refused = 0;
  return {
    get model() { return actual; },
    get selected() { return selected; },
    get outputLimitHits() { return outputLimitHits; },
    get outsideRequestRefused() { return refused; },
    get outsideUnresolved() { return outside.size > refused; },
    observe(m) {
      // Only the very next frame after an attested Skill result can carry its text.
      const supplement = maySupplement && skillSupplement(m);
      // The native output-limit recovery prompt can only directly follow an assistant frame.
      const recovery = afterAssistant && outputLimitRecovery(m, o.sid);
      maySupplement = afterAssistant = false;
      check(m.session_id === o.sid && (cleanFrame(m) || supplement || recovery) && !m.error, 'foreign, replayed or synthetic study event', 'contamination');
      if (m.type === 'system' && m.subtype === 'init') {
        check(calls === 0 && equal(nativeInit(m, o, pre.observed), pre.host), 'study init differs from local preflight', 'tools');
        return;
      }
      check(uuid(m.uuid) && !ids.has(m.uuid.toLowerCase()), 'missing or repeated native event identity', 'runtime'); ids.add(m.uuid.toLowerCase());
      if (supplement) return; // Neither a user task nor evidence of activation or output.
      if (recovery) { outputLimitHits++; return; }
      if (m.type === 'system' && m.subtype === 'thinking_tokens') {
        check(exactFields(m, ['type', 'subtype', 'uuid', 'session_id', 'estimated_tokens', 'estimated_tokens_delta']) &&
          Number.isSafeInteger(m.estimated_tokens) && m.estimated_tokens >= 0 &&
          Number.isSafeInteger(m.estimated_tokens_delta) && m.estimated_tokens_delta >= 0,
        'invalid native thinking progress', 'contamination');
        return;
      }
      if (m.type === 'rate_limit_event') {
        check(object(m.rate_limit_info) && ['allowed', 'allowed_warning'].includes(m.rate_limit_info.status) &&
          !m.message && !m.request && !m.tool_use_result, 'native rate limit or unexpected side data', 'session-error');
        return; // Informational only: neither a model turn nor an activation.
      }
      if (m.type === 'result') {
        const u = m.modelUsage?.[modelOf(o)], denials = m.permission_denials ?? [];
        if (outside.size) {
          // Every outside request needs its error result and exactly one matching native denial record.
          check([...outside.values()].every(r => r.errored) && Array.isArray(denials) && denials.length === outside.size &&
            new Set(denials.map(d => d?.tool_use_id)).size === outside.size &&
            denials.every(d => object(d) && outside.get(d.tool_use_id)?.name === d.tool_name),
          'native file request outside scoped workspace without a matching refusal record', OUTSIDE_ACCESS);
          refused = outside.size;
        }
        check(actual === modelOf(o) && m.subtype === 'success' && m.is_error === false &&
          Number.isSafeInteger(m.num_turns) && m.num_turns >= 1 &&
          object(m.modelUsage) && equal(Object.keys(m.modelUsage), [modelOf(o)]) &&
          Number.isSafeInteger(u?.outputTokens) && u.outputTokens > 0 && (u.webSearchRequests ?? 0) === 0 &&
          Number.isFinite(m.total_cost_usd) && m.total_cost_usd >= 0 && Number.isFinite(u.costUSD) && u.costUSD >= 0 &&
          Math.abs(u.costUSD - m.total_cost_usd) < .000001 && !pending.size &&
          (outside.size > 0 || equal(denials, [])), 'incomplete or unsuccessful model, usage or tool result', 'session-error');
        check(!o.authoring || selected, 'pinned authoring creator never successfully activated', 'compatibility');
        return m;
      }
      const msg = m.message;
      check(m.parent_tool_use_id === null && Array.isArray(msg?.content) && cleanFrame(msg), 'linked or synthetic message', 'contamination');
      if (m.type === 'assistant') {
        check(msg.role === 'assistant' && msg.type === 'message' && msg.model === modelOf(o) && /^msg_[A-Za-z0-9_-]+$/.test(msg.id) &&
          !m.subtype && msg.content.length > 0, 'unattested or unexpected assistant model', 'runtime');
        actual = msg.model; calls++;
        for (const b of msg.content) {
          if (['text', 'thinking', 'redacted_thinking'].includes(b.type)) continue;
          check(b.type === 'tool_use' && [...o.tools, ...pre.host.preTools.lifecycle].includes(b.name) && object(b.input) &&
            /^toolu_[A-Za-z0-9_-]+$/.test(b.id) && !used.has(b.id), 'unexpected, foreign or duplicated tool use', 'tools');
          if (b.name === 'Skill') check(target && b.input.skill === target, 'foreign skill activation', 'contamination');
          else if (TOOLS.includes(b.name)) {
            try { scopedTool(o, b.name, b.input); }
            catch (e) {
              if (!(e instanceof Refused) || e.reason !== OUTSIDE_ACCESS || o.refusedOutside !== true) throw e;
              outside.set(b.id, { name: b.name, errored: false });
            }
          }
          pending.set(b.id, b.name); used.add(b.id);
        }
        afterAssistant = true;
      } else {
        check(m.type === 'user' && msg.role === 'user' && msg.content.length > 0, 'unexpected non-native study event', 'contamination');
        for (const b of msg.content) {
          check(b.type === 'tool_result' && pending.has(b.tool_use_id) && (b.is_error === undefined || typeof b.is_error === 'boolean'),
            'unattributed, repeated or missing tool result', 'contamination');
          if (outside.has(b.tool_use_id)) {
            check(b.is_error === true, 'native file request outside scoped workspace was not refused', OUTSIDE_ACCESS);
            outside.get(b.tool_use_id).errored = true;
          }
          if (pending.get(b.tool_use_id) === 'Skill' && b.is_error !== true) {
            check(msg.content.length === 1 && m.tool_use_result?.success === true && m.tool_use_result.commandName === target,
              'successful native activation of the catalog identity not attested', 'catalog');
            selected = true;
            maySupplement = true;
          }
          pending.delete(b.tool_use_id);
        }
      }
    },
  };
}

function observeStudyFrame(t, m, report) {
  try { return t.observe(m); }
  catch (e) {
    // Unknown labels can themselves contain private data. Record only enum values and field presence.
    const frame = object(m) ? m : {}, has = k => Object.hasOwn(frame, k);
    const label = (key, known) => known.includes(frame[key]) ? frame[key] : 'other';
    report.rejectedFrame = {
      type: label('type', ['system', 'assistant', 'user', 'result', 'rate_limit_event', 'stream_event', 'control_request', 'control_response']),
      subtype: has('subtype') ? label('subtype', ['init', 'thinking_tokens', 'success', 'error_max_budget_usd']) : 'none',
      hasMessage: has('message'), hasParent: has('parent_tool_use_id'), hasFlags: FRAME_FLAGS.some(has),
      usageClean: frame.type !== 'result' ? null : (() => {
        try {
          const u = frame.modelUsage?.[MODEL];
          return object(frame.modelUsage) && equal(Object.keys(frame.modelUsage), [MODEL]) &&
            (u.webSearchRequests ?? 0) === 0 && Number.isFinite(frame.total_cost_usd) && frame.total_cost_usd >= 0 &&
            Number.isFinite(u.costUSD) && u.costUSD >= 0 && Math.abs(u.costUSD - frame.total_cost_usd) < .000001 &&
            equal(frame.permission_denials ?? [], []);
        } catch { return false; }
      })(),
    };
    throw e;
  }
}

function staged(o, files) {
  if (!files) return;
  const skill = path.dirname(o.entry), meta = path.join(o.plugin, '.claude-plugin');
  check(fixed(o.plugin, ['skills', '.claude-plugin']) && fixed(meta, ['plugin.json']) && fixed(path.dirname(skill), [o.name]) &&
    g.bytes(path.join(meta, 'plugin.json'), 128).equals(Buffer.from(JSON.stringify({ name: PLUGIN }))),
  'unexpected staged plugin metadata', 'snapshot');
  const listing = new Map([['', new Set()]]);
  for (const [k, b] of files) {
    const pieces = k.split('/'); let parent = '';
    for (const p of pieces) {
      if (!listing.has(parent)) listing.set(parent, new Set());
      listing.get(parent).add(p); parent = parent ? `${parent}/${p}` : p;
    }
    check(g.bytes(path.join(skill, k), b.length).equals(b), 'staged offering bytes changed', 'snapshot');
  }
  for (const [d, names] of listing) check(fixed(g.directory(path.join(skill, d)), [...names]), 'staged offering inventory changed', 'snapshot');
}
function record(o, basename) {
  check(identity(g.directory(o.r)) === o.rid, 'slot record identity changed');
  const file = path.join(o.r, basename), fd = fs.openSync(file, 'wx', 0o600);
  try {
    const id = identity(file); g.requirePrivate(file);
    return { put(data) {
      check(identity(o.r) === o.rid && identity(file) === id && stat(file).nlink === 1n, 'private record was replaced');
      fs.writeFileSync(fd, JSON.stringify(data) + '\n'); fs.fsyncSync(fd);
    }, close() { fs.closeSync(fd); } };
  } catch (e) { fs.closeSync(fd); throw e; }
}
function binding(o, sid, files, exe) {
  return { schema: 1, slotId: o.slotId, planDigest: o.planDigest, amendmentSha256: o.amendmentSha256, promptSha256: o.promptSha256,
    candidateDigest: o.candidateDigest, fixtureSha256: o.fixtureSha256, fixtureTreeSha256: o.fixtureSha256 ? sha(`input.json\0${o.fixtureSha256}\n`) : null,
    offeredDigest: files && treeDigest(files), commandDigest: digest({ exe, pin: o.hostBaseline.binarySha256,
      cwd: o.w, args: command(o, sid), appData: process.env.APPDATA, localAppData: process.env.LOCALAPPDATA,
      programFiles: process.env.ProgramFiles, transport: sha(pub('claude-slot.mjs')), guards: sha(pub('claude-native.mjs')) }),
    workspaceIdentity: o.wid, recordIdentity: o.rid,
    sid, model: modelOf(o), maxUsd: o.maxUsd, seconds: o.seconds };
}
async function shutdown(job, failed, proofMs = 6000) {
  if (failed) {
    // No OS-wide lookup, signal-by-PID or recursive taskkill. Only the holder
    // of this private job handle may attest that collection is safe.
    fs.writeFileSync(job.stop, '', { flag: 'wx' });
    job.child.stdout.resume();
  }
  job.child.stdin.end();
  try {
    check(await before(job.closed, performance.now() + proofMs), 'owned job supervisor did not attest shutdown', 'collection');
    const proof = JSON.parse(g.bytes(job.done, 128));
    check(proof.empty === true && typeof proof.clean === 'boolean', 'owned job accounting missing', 'collection');
    return proof;
  } catch (e) {
    if (job.child.exitCode === null && job.child.signalCode === null) job.child.kill();
    await before(job.closed, performance.now() + 2000).catch(() => {});
    throw e;
  }
}

/** dryRun:true first, then false with the identical options, workspace and recordDir.
 * The private no-send preview reserves no money. A live call consumes its private
 * start seal even on failure. Never retry a released prompt, including after a crash. */
export async function runClaudeSlot(input) { return dispatchSlot(input, options); }
export async function runFollowupClaudeSlot(input) { return dispatchSlot(input, followupOptions); }

/** The new study has its own fixed registration; it cannot reuse legacy plans.
 * Recovery collects only from this invocation's attested workspace identity.
 * Budget classification requires subtype, cost and the result's own clean usage. */
export async function runCreatorValidationSlot(input) {
  let captured;
  const bind = value => {
    const o = validationNativeOptions(nativeRequest(value));
    locations(o); preWorkspace(o);
    const files = candidate(o);
    captured = { o, offeredDigest: files ? treeDigest(files) : null };
    return o;
  };
  const result = await dispatchSlot(input, bind);
  const terminalReason = recoveryReason(result);
  if (!captured || (!terminalReason && result.status !== 'completed')) return result;
  const { o, offeredDigest } = captured;
  try {
    // Rebind public sources, private registration, author lock and request.
    const fresh = nativeRequest(input);
    check(equal(fresh.options, {
      workspace: o.workspace, recordDir: o.recordDir, skillDir: o.skillDir, skillName: o.skillName,
      prompt: o.prompt, authoring: o.authoring, planDigest: o.planDigest, amendmentSha256: o.amendmentSha256,
      slotId: o.slotId, candidateDigest: o.candidateDigest, fixtureSha256: o.fixtureSha256,
      maxUsd: o.maxUsd, dryRun: o.dryRun,
    }), 'validation binding changed after native stop', 'contamination');
    check(identity(g.directory(o.w)) === o.wid && identity(g.directory(o.r)) === o.rid,
      'validation workspace or record was replaced', 'collection');
    const files = candidate(o);
    check((files ? treeDigest(files) : null) === offeredDigest, 'validation offering changed after stop', 'snapshot');
    const saved = inventory(o.w, 'collection');
    if (!o.authoring) check(saved.has('input.json') && sha(saved.get('input.json')) === o.fixtureSha256,
      'validation fixture changed after stop', 'fixture');
    const recovered = validationCollectionResult(result,
      [...saved].map(([p, b]) => ({ path: p, sha256: sha(b), bytes: b.length })), o.maxUsd, Boolean(o.name && !o.authoring));
    if (result.status === 'completed') return recovered;
    const receipt = record(o, 'validation-collection.json');
    try { receipt.put(recovered); } finally { receipt.close(); }
    return recovered;
  } catch (error) {
    const why = error instanceof Refused ? error.reason : 'collection';
    return validationCollectionFailure(result, why, Boolean(o.name && !o.authoring));
  }
}

export async function runSeatRoutingSlot(panelName, input) {
  return dispatchSlot(input, value => {
    const panel = loadPanel(panelName);
    const raw = slotInput(value);
    check(raw.planDigest === panel.protocolSha256 && raw.amendmentSha256 === panel.draftLockSha256 &&
      !raw.authoring && raw.maxUsd === MAX_USD && raw.maxUsd === panel.protocol.stops.nativePerCommandEstimatedStopUsd,
    'not a registered seat-rotation trial');
    const o = scheduledSlot(raw, panel.slots);
    check(o.seconds === panel.protocol.stops.trialSeconds && o.candidateDigest === panel.lock.digests[o.row.offering],
      'seat-rotation trial settings or draft differ from the lock', 'snapshot');
    finalPins(o, { promptSha256: o.row.case.promptSha256, fixtureSha256: o.row.case.inputSha256 });
    return { ...o, hostBaseline: FOLLOWUP_CLAUDE, refusedOutside: true };
  });
}

// A guard rejection that is not an integrity breach makes only this session unattributable.
function observeOrUnattributable(t, m, r, sid) {
  try { return observeStudyFrame(t, m, r); }
  catch (e) {
    if (!(e instanceof Refused) || e.reason !== 'contamination') throw e;
    r.unattributable = { check: e.message, ...flagDiagnostics(m, sid) };
    throw new Refused(e.message, UNATTRIBUTABLE);
  }
}

async function dispatchSlot(input, boundOptions) {
  const r = { status: 'not-started', reason: 'preflight-failed', missingFact: null, started: false, elapsedMs: null,
    cost: null, estimatedUsd: null, observedModel: null, selection: null, preflightOK: false, catalogOK: false, localCommand: null,
    toolsOK: false, uncontaminated: false, inventory: null, saveWarnings: null, observations: null, unattributable: null,
    cleanup: { processStarted: false, rootExitedCleanly: null, descendantsAbsent: null, privateStageRemoved: null } };
  let o, claim, job, start, proof, files, preview, output, startSeal, bound, error, t, done = false, paidFinished = false;
  try {
    o = boundOptions(input);
    for (const k of ['slotId', 'planDigest', 'amendmentSha256', 'candidateDigest', 'fixtureSha256', 'promptSha256']) r[k] = o[k];
    locations(o); preWorkspace(o);
    check(fixed(o.r, o.dryRun ? [] : [PREVIEW]), o.dryRun ? 'preview record directory is not empty' :
      'live slot requires its sole completed private preview (no replay)');
    if (!o.dryRun) {
      const f = path.join(o.r, PREVIEW); g.requirePrivate(f); preview = JSON.parse(g.bytes(f, 8192));
      check(preview.ready === true && uuid(preview.binding?.sid), 'no successful matching private preview');
    }
    files = candidate(o);
    const exe = g.nativeBinary(); claim = g.claimStage(o.r); r.cleanup.privateStageRemoved = false;
    g.requirePrivate(claim.root);
    if (files) Object.assign(o, g.stagePlugin(claim.root, o.name, files));
    o.settings = g.settingsFor(o); o.sid = o.dryRun ? randomUUID() : preview.binding.sid;
    bound = binding(o, o.dryRun ? randomUUID() : o.sid, files, exe);
    if (!o.dryRun) check(equal(preview.binding, bound), 'command, workspace or offering differs from slot preview');
    output = record(o, o.dryRun ? PREVIEW : RESULT);
    if (!o.dryRun) startSeal = record(o, SEAL); // Exclusive, sealed before any material can be sent.
    staged(o, files); claim.verify(); job = startJob(o, claim.root, exe, files);
    const io = channel(job.child), ready = await io.next();
    if (ready.job === 'refused' && ['supervisor', 'native-login-environment', 'pinned-image', 'wrapper-lock', 'windows-job'].includes(ready.step)) {
      throw new Refused(`native supervisor refused: ${ready.step}`, 'runtime');
    }
    check(ready.job === 'ready' && Number.isSafeInteger(ready.pid) && ready.pid > 0, 'owned native job not established', 'runtime');
    r.cleanup.processStarted = true;
    const pre = await preflight(io, o, ready.pid);
    check(equal(pre.host.builtinPlugins, [...o.hostBaseline.builtinNames].sort()), 'native built-ins differ from the bound host', 'catalog');
    r.localCommand = pre.localCommand;
    claim.verify(); preWorkspace(o); staged(o, files);
    if (files) check(treeDigest(candidate(o)) === bound.offeredDigest, 'source changed before dispatch', 'snapshot');
    r.preflightOK = true;
    r.command = { commandDigest: bound.commandDigest, model: modelOf(o), maxUsd: o.maxUsd, seconds: o.seconds,
      tools: o.tools, restricted: true, permissionMode: 'dontAsk', localCommand: '/context' };
    if (!o.dryRun) {
      t = trace(o, pre);
      startSeal.put({ binding: bound, releaseAuthorized: true }); // Durable before attempting the write; ambiguity consumes the slot.
      start = performance.now(); r.started = true; r.selection = o.name && !o.authoring ? 'unknown' : null;
      io.end = start + o.seconds * 1000;
      await io.send(userFrame(o, o.prompt));
      let paid;
      while (!paid) {
        const m = await io.next();
        if (m.type === 'result' && m.session_id === o.sid && cleanFrame(m) && Number.isFinite(m.total_cost_usd) && m.total_cost_usd >= 0) {
          r.estimatedUsd = m.total_cost_usd;
        }
        paid = observeOrUnattributable(t, m, r, o.sid); r.observedModel = t.model;
        if (t.selected && o.name && !o.authoring) r.selection = 'selected';
      }
      r.numTurns = paid.num_turns;
      r.elapsedMs = Math.ceil(performance.now() - start);
      check(r.elapsedMs <= o.seconds * 1000, 'model turn exceeded the registered slot deadline', 'timeout');
      paidFinished = true;
      io.end = performance.now() + 30000;
      const after = await surfaces(io, o);
      check(equal(after, pre.observed) && equal((await localContext(io, o, after, paid)).host, pre.host),
        'catalog or tool inventory changed after model turn', 'catalog');
      if (o.name && !o.authoring) r.selection = t.selected ? 'selected' : 'absent';
    }
    job.child.stdin.end(); await io.eof();
    proof = await shutdown(job, false);
    check(proof.clean, 'native root did not exit cleanly', 'collection');
    claim.verify(); staged(o, files);
    if (files) check(treeDigest(candidate(o)) === bound.offeredDigest, 'frozen offering changed during slot', 'snapshot');
    if (o.dryRun) preWorkspace(o);
    else {
      check(identity(g.directory(o.w)) === o.wid, 'workspace replaced before collection', 'collection');
      const saved = inventory(o.w, 'collection');
      if (!o.authoring) check(saved.has('input.json') && sha(saved.get('input.json')) === o.fixtureSha256, 'fixture changed during slot', 'fixture');
      r.inventory = [...saved].map(([p, b]) => ({ path: p, sha256: sha(b), bytes: b.length }));
      r.saveWarnings = []; // No copying/flattening by the transport. Inventory is of the retained workspace itself.
    }
    done = true;
  } catch (e) { error = e; if (r.started) r.elapsedMs ??= Math.ceil(performance.now() - start); }
  finally {
    if (job && !proof) {
      try { proof = await shutdown(job, true); } catch (e) { error ??= e; }
    }
    if (proof) {
      r.cleanup.rootExitedCleanly = proof.clean; r.cleanup.descendantsAbsent = true;
      r.cleanup.jobProof = { empty: proof.empty, clean: proof.clean };
    }
    if (claim && (!job || proof)) {
      try { claim.remove(); r.cleanup.privateStageRemoved = true; } catch (e) { done = false; error ??= e; }
    }
    if (r.started) r.elapsedMs ??= Math.ceil(performance.now() - start);
    if (t) r.observations = { outputLimitHits: t.outputLimitHits, outsideRequestRefused: t.outsideRequestRefused };
    if (done) {
      r.catalogOK = r.toolsOK = r.uncontaminated = true; r.reason = null;
      r.status = o.dryRun ? 'dry-run' : 'completed';
    } else {
      r.missingFact = error instanceof Refused ? error.message : g.fact(error);
      let why = error instanceof Refused ? error.reason : 'harness';
      if (why === 'timeout' && paidFinished) why = 'runtime';
      // An outside request still awaiting its refusal when the session ended is never benign.
      if (t?.outsideUnresolved) why = OUTSIDE_ACCESS;
      if (why !== UNATTRIBUTABLE) r.unattributable = null;
      r.status = r.started ? (why === 'timeout' ? 'timeout' : 'infra-invalid') : 'not-started';
      r.reason = r.started ? (why === 'timeout' ? null : why) : (why === 'budget' ? 'budget' : 'preflight-failed');
      if (r.started && o.name && !o.authoring && !(r.selection === 'selected' && ['timeout', 'session-error'].includes(why))) r.selection = 'unknown';
      r.inventory = r.saveWarnings = null;
    }
    try { if (output) output.put(o.dryRun ? { ready: done, binding: bound } : r); }
    catch {
      r.status = r.started ? 'infra-invalid' : 'not-started'; r.reason = r.started ? 'collection' : 'preflight-failed';
      r.missingFact = 'could not persist the verified private slot record'; r.uncontaminated = false;
      r.inventory = r.saveWarnings = null;
      if (r.started && o.name && !o.authoring) r.selection = 'unknown';
    } finally { startSeal?.close(); output?.close(); }
  }
  return r;
}

// Pure, synthetic protocol checks only. The live callback has no injectable
// executable, settings, event source, guard, approval callback or transcript.
export const offline = Object.freeze({ options, verifyFollowupPlan, passive, treeDigest, trace, observeStudyFrame, observeOrUnattributable,
  preflight, localContext, brokerSource: BROKER, quoteArg });

// The owned-job launch, control channel and shutdown, for studies that end a session early
// (trigger/claude-trigger.mjs). Same broker, environment, locks and shutdown attestation as the slots.
export const transport = Object.freeze({ command, startJob, channel, shutdown, before });
