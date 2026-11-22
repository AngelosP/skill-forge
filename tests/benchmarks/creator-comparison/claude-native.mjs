import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { isDeepStrictEqual as equal } from 'node:util';
import { performance } from 'node:perf_hooks';

// Preview only. Supply quiescent, empty, operator-private workspace and recordDir.
// No prompt, fixture, candidate, author output, collection or spending authority.
// authoring:true selects the public pinned creator; otherwise use the synthetic
// cup-filing SKILL.md from the test, or no skill. /context is a built-in local
// command, not model generation. It can use the provider's token-count API.
const MODEL = 'claude-haiku-4-5-20251001', VERSION = '2.1.326';
const EXE = '44e85ac6d3e36b924a0d631d3f69c13a6907491115d71e97c8eb6160c82b2aed';
const CREATOR_REV = '2dd6bcc0a4733ede749ff44362114a650b66c33a';
const CREATOR_TREE = '86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8';
const CREATOR_SKILL = 'dcd4803e61e913e6fc27294184cd3a71f09f5e924ff20c8a9a20173e7b3c2bcf';
const CREATOR_FILES = ['LICENSE.txt', 'SKILL.md', 'agents/analyzer.md', 'agents/comparator.md', 'agents/grader.md',
  'assets/eval_review.html', 'eval-viewer/generate_review.py', 'eval-viewer/viewer.html', 'references/schemas.md',
  'scripts/__init__.py', 'scripts/aggregate_benchmark.py', 'scripts/generate_report.py', 'scripts/improve_description.py',
  'scripts/package_skill.py', 'scripts/quick_validate.py', 'scripts/run_eval.py', 'scripts/run_loop.py',
  'scripts/utils.py', 'tests/test_run_eval.py'];
const CALIBRATION = '---\nname: cup-filing\ndescription: File synthetic cups.\n---\nGroup cups by size.\n';
const PLUGIN = 'cc16-catalog', FILE_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit'];
// Platform metadata for EXE, not staged plugins or grants of their capabilities.
const BUILTIN_PLUGINS = ['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring'];
const OFF = ['doctor', 'design', 'plugin-authoring', 'security-review', 'init'];
const BLOCKED = ['whole-command-spending-bound', 'collection-provenance'];
const sha = (bytes, alg = 'sha256') => createHash(alg).update(bytes).digest('hex');
const empty = v => Array.isArray(v) && !v.length;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (a, b) => Array.isArray(a) && a.every(t => typeof t === 'string') && equal([...a].sort(), [...b].sort());
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && path.isAbsolute(a) && path.isAbsolute(b) && path.relative(a, b) === '';
const inside = (a, b) => { const r = path.relative(a, b); return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep); };
class Stop extends Error {}
function need(ok, fact) { if (!ok) throw new Stop(fact); }
const fact = e => e instanceof Stop ? e.message : 'local I/O failed (details withheld)';
const make = d => fs.mkdirSync(d, { mode: 0o700 });
const stat = p => fs.lstatSync(p, { bigint: true });
const sameID = (a, b) => a.ino !== 0n && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
function directory(dir) {
  need(typeof dir === 'string' && dir.length <= 2048 &&
    (process.platform === 'win32' ? /^[a-z]:[\\/]/i : /^\/(?!\/)/).test(dir), 'absolute local directory required');
  let d = path.parse(dir).root;
  for (const p of dir.slice(d.length).split(process.platform === 'win32' ? /[\\/]/ : '/')) {
    need(p && p !== '.' && p !== '..' && !/[\\/:*?"<>|\x00-\x1f]|[ .]$/.test(p) &&
      !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\.|$)/i.test(p), 'ambiguous directory spelling');
    d = path.join(d, p); need(stat(d).isDirectory(), 'linked or non-directory ancestor');
  }
  need(samePath(d, fs.realpathSync.native(d)), 'redirected directory');
  return d;
}
function privateLocation(d) {
  for (let p = d; p !== path.dirname(p); p = path.dirname(p)) {
    need(!fs.lstatSync(path.join(p, '.git'), { throwIfNoEntry: false }), 'checkout is not a private preview location');
    if (!samePath(p, process.env.USERPROFILE) && !samePath(p, process.env.HOME)) {
      need(!fs.lstatSync(path.join(p, '.claude'), { throwIfNoEntry: false }), 'ambient project customization directory');
    }
  }
}

// Read-only DACL inspection, including inherit-only ACEs. No attempt to fix
// ACLs, take ownership, read credentials, or infer Windows privacy from chmod.
const ACL = String.raw`
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
try {
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  foreach ($p in $env:PREVIEW_PATHS.Split('|')) {
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($p))
    if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -notin 'NTFS','ReFS') { exit 1 }
    for ($a = $p; $a; $a = [IO.Path]::GetDirectoryName($a)) {
      if ([IO.File]::GetAttributes($a) -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
    }
    $sections = [Security.AccessControl.AccessControlSections]'Owner, Access'
    $dir = [IO.Directory]::Exists($p)
    if ($dir) { $acl = [IO.Directory]::GetAccessControl($p, $sections) }
    else { $acl = [IO.File]::GetAccessControl($p, $sections) }
    $sd = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
    if (!$user -or $sd.Owner.Value -ne $user -or $null -eq $sd.DiscretionaryAcl -or
        !($sd.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclPresent)) { exit 1 }
    $inherits = $false
    foreach ($ace in $sd.DiscretionaryAcl) {
      if ($ace.AceType -eq 'AccessDenied') { continue }
      if ($ace.AceType -ne 'AccessAllowed' -or $ace.SecurityIdentifier.Value -notin $user,'S-1-5-18','S-1-5-32-544') { exit 1 }
      if ($ace.AccessMask -ne 0 -and ([int]$ace.AceFlags -band 7) -eq 3) { $inherits = $true }
    }
    if ($dir -and !$inherits) { exit 1 }
  }
  exit 0
} catch { exit 1 }`;
function requirePrivate(...paths) {
  const win = 'C:\\Windows', sys = path.join(win, 'System32');
  need(process.platform === 'win32' && samePath(win, process.env.SystemRoot), 'no pinned native Windows host');
  const p = spawnSync(path.join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ACL], { cwd: sys, stdio: 'ignore', windowsHide: true,
      timeout: 8000, env: { SystemRoot: win, WINDIR: win, PREVIEW_PATHS: paths.join('|') } });
  need(!p.error && p.status === 0, 'private operator owner, inheritable DACL or local disk not verified');
}
function claimStage(recordDir) {
  const parent = directory(recordDir), root = path.join(parent, 'private-host'), parentID = stat(parent);
  make(root); // Exclusive. If this fails there is no handle and nothing to remove.
  const id = stat(directory(root));
  const verify = () => need(sameID(parentID, stat(directory(parent))) && sameID(id, stat(directory(root))),
    'claimed stage or record directory was replaced');
  verify();
  return { root, verify, remove() {
    verify();
    // Do not delete through the original, predictable name. Check what actually
    // moved, under the same private parent, before any recursive removal.
    const retired = path.join(parent, `retired-${randomUUID()}`);
    fs.renameSync(root, retired);
    need(sameID(parentID, stat(directory(parent))) && sameID(id, stat(directory(retired))), 'retired stage identity changed');
    fs.rmSync(retired, { recursive: true });
  } };
}
function bytes(file, max) {
  directory(path.dirname(file)); const before = stat(file);
  need(before.isFile() && before.nlink === 1n && before.size <= BigInt(max), 'unsafe or oversized skill file');
  const stable = s => sameID(before, s) && s.isFile() && s.nlink === 1n && s.size === before.size &&
    s.mtimeNs === before.mtimeNs && s.ctimeNs === before.ctimeNs;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    need(stable(fs.fstatSync(fd, { bigint: true })), 'file changed before read');
    const b = Buffer.alloc(Number(before.size));
    for (let i = 0; i < b.length;) {
      const n = fs.readSync(fd, b, i, b.length - i, i); need(n > 0, 'file shortened during read'); i += n;
    }
    need(stable(fs.fstatSync(fd, { bigint: true })) && stable(stat(file)), 'file changed during read');
    return b;
  } finally { fs.closeSync(fd); }
}
const gitObject = (kind, b) => sha(Buffer.concat([Buffer.from(`${kind} ${b.length}\0`), b]), 'sha1');
function gitTree(files, prefix = '') {
  const rows = new Map(), executable = /^scripts\/(?:aggregate_benchmark|generate_report|improve_description|package_skill|quick_validate|run_eval|run_loop)\.py$/;
  for (const [k, b] of files) {
    if (!k.startsWith(prefix)) continue;
    const [leaf, ...tail] = k.slice(prefix.length).split('/'), key = leaf + (tail.length ? '/' : '');
    if (rows.has(key)) continue;
    const mode = tail.length ? '40000' : executable.test(k) ? '100755' : '100644';
    const id = tail.length ? gitTree(files, prefix + key) : gitObject('blob', b);
    rows.set(key, Buffer.concat([Buffer.from(`${mode} ${leaf}\0`), Buffer.from(id, 'hex')]));
  }
  return gitObject('tree', Buffer.concat([...rows.keys()].sort().map(k => rows.get(k))));
}
function offering(dir, name) {
  if (name === 'cup-filing') {
    need(equal(fs.readdirSync(directory(dir)), ['SKILL.md']), 'only the single-file synthetic calibration is accepted');
    const b = bytes(path.join(dir, 'SKILL.md'), 4096);
    need(b.equals(Buffer.from(CALIBRATION)) || b.equals(Buffer.from(CALIBRATION.replaceAll('\n', '\r\n'))),
      'not the passive synthetic calibration; study drafts are not preview inputs');
    return new Map([['SKILL.md', b]]);
  }
  need(name === 'skill-creator', 'unsupported preview offering');
  let files = new Map(CREATOR_FILES.map(k => [k, bytes(path.join(dir, k), 1024 * 1024)]));
  if (gitTree(files) !== CREATOR_TREE) {
    files = new Map([...files].map(([k, b]) => [k, Buffer.from(b.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')]));
  }
  need(gitTree(files) === CREATOR_TREE && sha(files.get('SKILL.md')) === CREATOR_SKILL, 'official creator Git tree or SKILL.md pin mismatch');
  return files;
}
function stagePlugin(root, name, files) {
  const plugin = path.join(root, PLUGIN), meta = path.join(plugin, '.claude-plugin'), skill = path.join(plugin, 'skills', name);
  for (const d of [plugin, meta, path.dirname(skill), skill]) make(d);
  const put = (f, b) => { fs.writeFileSync(f, b, { flag: 'wx', mode: 0o400 }); fs.chmodSync(f, 0o400); };
  put(path.join(meta, 'plugin.json'), JSON.stringify({ name: PLUGIN }));
  for (const [k, b] of files) {
    const file = path.join(skill, k);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    put(file, b); need(bytes(file, b.length).equals(b), 'staged bytes differ');
  }
  return { plugin, entry: path.join(skill, 'SKILL.md') };
}
function options(o) {
  need(o && Object.keys(o).every(k => ['workspace', 'recordDir', 'skillDir', 'skillName', 'model', 'timeoutSeconds',
    'maxUsd', 'dryRun', 'prompt', 'authoring'].includes(k)), 'unsupported preview option');
  need(o.prompt == null && (o.dryRun === undefined || o.dryRun === true), 'no caller prompt or command accepted');
  need(o.model === MODEL, 'model differs from study pin');
  need(o.authoring === undefined || typeof o.authoring === 'boolean', 'invalid creator selector');
  need(Number.isSafeInteger(o.timeoutSeconds) && o.timeoutSeconds >= 1 && o.timeoutSeconds <= (o.authoring ? 300 : 180), 'invalid deadline');
  need(Number.isFinite(o.maxUsd) && o.maxUsd > 0 && o.maxUsd <= 12, 'invalid supplemental CLI stop');
  const name = o.skillName === 'none' ? null : o.skillName ?? null;
  need(o.skillDir == null ? name === null && !o.authoring : name === (o.authoring ? 'skill-creator' : 'cup-filing'),
    'only none, the public creator or the named synthetic calibration is accepted');
  const w = directory(o.workspace), r = directory(o.recordDir), d = o.skillDir == null ? null : directory(o.skillDir);
  need(!inside(w, r) && !inside(r, w) && (!d || [w, r].every(p => !inside(d, p) && !inside(p, d))), 'overlapping preview directories');
  privateLocation(w); privateLocation(r); requirePrivate(w, r);
  need(empty(fs.readdirSync(w)) && empty(fs.readdirSync(r)), 'workspace and private record directory must both be empty');
  return { w, r, d, name, tools: [...FILE_TOOLS, ...(name ? ['Skill'] : [])], sid: randomUUID(),
    timeoutSeconds: o.timeoutSeconds, maxUsd: o.maxUsd };
}
function nativeBinary() {
  const exe = (process.env.PATH ?? '').split(';').filter(p => /^[a-z]:[\\/]/i.test(p)).map(p => path.join(p, 'claude.exe'))
    .find(f => fs.lstatSync(f, { throwIfNoEntry: false })?.isFile());
  need(exe, 'pinned native binary unavailable');
  const fd = fs.openSync(exe, 'r'), h = createHash('sha256');
  try {
    const b = Buffer.alloc(1024 * 1024);
    let n; while ((n = fs.readSync(fd, b)) > 0) h.update(b.subarray(0, n));
  } finally { fs.closeSync(fd); }
  need(h.digest('hex') === EXE, 'native exe SHA-256 mismatch');
  return exe;
}
function settingsFor(o) {
  need(!/[()[\]{}!#]/.test(o.r), 'record path cannot be expressed as a literal file rule');
  const priv = o.r.replaceAll('\\', '/') + '/**';
  return {
    disableAllHooks: true, disableBundledSkills: true, disableSkillShellExecution: true, syncClaudeAiSkills: false,
    syncClaudeAiPlugins: false, autoMemoryEnabled: false, omitClaudeMd: true, skillOverrides: Object.fromEntries(OFF.map(k => [k, 'off'])),
    permissions: { defaultMode: 'dontAsk', denyInsteadOfPrompting: true, disableBypassPermissionsMode: 'disable',
      blockFileToolReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true,
      additionalDirectories: [], workingDirectoriesAsGiven: [o.w],
      // Edit(path) is the native grant for both Edit and Write.
      allow: ['Read(./**)', 'Glob', 'Grep', 'Edit(./**)', ...(o.name ? [`Skill(${PLUGIN}:${o.name})`, `Skill(${o.name})`] : [])],
      deny: [`Read(${priv})`, `Edit(${priv})`] },
  };
}
function launch(exe, o, base) {
  const home = path.join(base, 'home'), config = path.join(base, 'config'), tmp = path.join(base, 'scratch');
  for (const d of [home, config, tmp]) make(d);
  // Keep the installed native identity; never read/copy credentials or inherit
  // caller model/provider/command overrides. No shell, tool networking or MCP.
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'ProgramFiles', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'PATHEXT']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  need(env.SystemRoot && env.ProgramFiles && env.APPDATA && env.LOCALAPPDATA, 'native Windows environment unavailable');
  Object.assign(env, { PATH: [path.join(env.SystemRoot, 'System32'), path.join(env.ProgramFiles, 'Git', 'cmd')].join(';'),
    HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: config, TMP: tmp, TEMP: tmp, CLAUDE_CODE_TMPDIR: tmp,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0',
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTO_COMPACT: '1', DISABLE_COMPACT: '1',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0', CLAUDE_CODE_MAX_RETRIES: '0',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192' });
  const args = ['--print', '--restricted', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--session-id', o.sid, '--no-session-persistence', '--model', MODEL, '--max-budget-usd', String(o.maxUsd),
    '--prompt-suggestions', 'false', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--strict-mcp-config',
    '--mcp-config', '{"mcpServers":{}}', '--tools', o.tools.join(','), '--settings', JSON.stringify(o.settings)];
  if (o.plugin) args.push('--plugin-dir', o.plugin);
  return spawn(exe, args, { cwd: o.w, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
}
function grants(settings, live, hooks, o) {
  const v = o.settings.permissions, p = settings?.applied, s = live?.state;
  need(!settings?.withheld && empty(settings?.errors ?? []) && equal(settings?.effective, o.settings) &&
    settings.sources?.length === 1 && settings.sources[0]?.source === 'flagSettings' && equal(settings.sources[0].settings, o.settings),
  'effective settings are missing, changed or contaminated');
  need(p?.model === MODEL && p.outsideFileToolReadsBlocked === true && p.outsideFileToolWritesBlocked === true &&
    p.outsideBlocksCountLaunchFoldersOnly === true, 'applied model or file-tool boundary not attested');
  need(s && !s.withheld && s.managedOnly === false && empty(s.errors ?? []) && samePath(s.originalCwd, o.w) &&
    empty(s.workspaceDirectories) && Array.isArray(s.rules), 'live rules or sole working directory not attested');
  const rules = (behavior, source) => s.rules.filter(r => r?.behavior === behavior && r.source === source).map(r => r.rule);
  const deny = rules('deny', 'toolsNarrowing');
  need(exact(rules('allow', 'flagSettings'), v.allow) && exact(rules('deny', 'flagSettings'), v.deny) &&
    s.rules.length === v.allow.length + v.deny.length + deny.length &&
    deny.every(n => typeof n === 'string' && /^[a-zA-Z0-9_-]+$/.test(n) && !o.tools.includes(n)) &&
    ['Agent', 'Bash', 'WebFetch', 'WebSearch', 'NotebookEdit', ...(!o.name ? ['Skill'] : [])].every(n => deny.includes(n)),
  'live permission rules missing or contradicting scoped grants');
  need(empty(hooks?.hooks) && empty(hooks.events) && hooks.policy?.allDisabled === true && hooks.policy.policyHookCount === 0,
    'empty disabled native hooks not attested');
  return { mode: 'dontAsk', outsideReadsBlocked: true, outsideWritesBlocked: true, extraDirectories: 0, hooks: 0 };
}
function catalog(c, o) {
  need(c?.model === MODEL && empty(c.memoryFiles) && empty(c.agents) && c.isAutoCompactEnabled === false &&
    empty(c.mcpTools) && empty(c.mcpInstructions ?? []) && empty(c.deferredBuiltinTools ?? []), 'unexpected context, MCP, memory, agents or compaction');
  const s = c.skills;
  if (!o.name) {
    need(s === undefined || (s?.totalSkills === 0 && s.includedSkills === 0 && empty(s.skillFrontmatter)), 'control catalog not empty');
    return [];
  }
  const i = s?.skillFrontmatter?.[0];
  need(s?.totalSkills === 1 && s.includedSkills === 1 && Array.isArray(s.skillFrontmatter) && s.skillFrontmatter.length === 1 &&
    i?.source === 'plugin' && [o.name, `${PLUGIN}:${o.name}`].includes(i.name) &&
    (i.pluginName === undefined || i.pluginName === PLUGIN) && samePath(i.path, o.entry), 'singleton identity or staged SKILL.md mismatch');
  return [{ name: i.name, source: 'plugin', path: i.path }];
}
function pluginInventory(plugins, o, pinnedHost) {
  need(Array.isArray(plugins), 'system:init did not report a plugin inventory');
  const builtinPlugins = [], inline = [];
  for (const p of plugins) {
    need(object(p), 'malformed system:init plugin');
    if (BUILTIN_PLUGINS.includes(p.name)) {
      need(equal(p, { name: p.name, source: `${p.name}@builtin`, path: 'builtin' }), 'system:init builtin plugin provenance mismatch');
      builtinPlugins.push(p.name);
    } else {
      need(o.name && p.name === PLUGIN, 'system:init advertised an unexpected plugin set');
      const source = `${PLUGIN}@inline`;
      need(samePath(p.path, o.plugin) && (equal(p, { name: PLUGIN, path: p.path, source }) ||
        (!pinnedHost && equal(p, { name: PLUGIN, path: p.path }))), 'system:init plugin path or inline source mismatch');
      inline.push(p.name);
    }
  }
  need(exact(builtinPlugins, BUILTIN_PLUGINS) || (!pinnedHost && empty(builtinPlugins)), 'system:init builtin plugin set mismatch');
  need(exact(inline, o.name ? [PLUGIN] : []), 'system:init inline plugin set mismatch');
  return { builtinPlugins: builtinPlugins.sort(), plugins: inline };
}
function systemInit(m, o, observed, pinnedHost) {
  need(m.type === 'system' && m.subtype === 'init' && m.session_id === o.sid && samePath(m.cwd, o.w) &&
    m.claude_code_version === VERSION && m.model === MODEL && m.permissionMode === 'dontAsk', 'missing or incorrect native system:init');
  need(exact(m.skills, observed.map(i => i.name)) && empty(m.mcp_servers), 'system:init skill or MCP inventory mismatch');
  need((m.original_cwd === undefined || samePath(m.original_cwd, o.w)) && empty(m.additional_directories ?? []) &&
    empty(m.plugin_errors ?? []) && empty(m.plugin_warnings ?? []) && empty(m.mcp_server_errors ?? []),
  'system:init contradicts the scoped grants or clean plugin/MCP inventory');
  const inventory = pluginInventory(m.plugins, o, pinnedHost);
  need(Array.isArray(m.tools), 'missing actual tool inventory in system:init');
  const lifecycle = m.tools.filter(n => n === 'EndConversation');
  need(lifecycle.length <= 1 && exact(m.tools, [...o.tools, ...lifecycle]), 'actual system:init tool inventory mismatch');
  return { ...inventory, mcpServers: m.mcp_servers, preTools: { fileAndSkill: m.tools.filter(n => n !== 'EndConversation'), lifecycle } };
}
function localOutput(m, sid) {
  // Claude transports this LOCAL report in a synthetic assistant frame. Text
  // alone (or an ordinary assistant message) is not evidence that /context ran.
  const run = m.local_command_run;
  need(m.type === 'assistant' && m.session_id === sid && m.parent_tool_use_id === null && object(m.context_usage) &&
    typeof m.local_command_source === 'string' && run?.command === 'context' && run.args === '' && run.plugin === undefined &&
    m.message?.role === 'assistant' && Array.isArray(m.message.content) && m.message.content.every(b => b.type === 'text') &&
    !m.local_command_outcome, 'missing local /context report or unexpected model/tool response');
}
function localResult(m, sid) {
  need(m.type === 'result' && m.session_id === sid && m.subtype === 'success' && m.is_error === false &&
    m.num_turns === 0 && m.total_cost_usd === 0 && object(m.modelUsage) && !Object.keys(m.modelUsage).length,
  'missing successful zero-turn, zero-estimate, empty-modelUsage /context result');
  return { command: '/context', numTurns: m.num_turns, totalCostUsd: m.total_cost_usd, modelUsage: {}, tokenCountNetworkPossible: true };
}
async function* frames(stream) {
  let buf = Buffer.alloc(0), total = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const chunk of stream) {
    total += chunk.length; need(total <= 8 * 1024 * 1024, 'native stream byte limit');
    buf = Buffer.concat([buf, chunk]); let end;
    while ((end = buf.indexOf(10)) >= 0) {
      need(end <= 2 * 1024 * 1024, 'oversized native frame');
      let msg; try { msg = JSON.parse(decoder.decode(buf.subarray(0, end))); } catch { throw new Stop('invalid native JSON frame'); }
      buf = buf.subarray(end + 1); need(object(msg), 'invalid native frame'); yield msg;
    }
    need(buf.length <= 2 * 1024 * 1024, 'oversized native frame');
  }
  need(!buf.length, 'truncated native frame');
}
function until(p, deadline) {
  const ms = deadline - performance.now();
  if (ms <= 0) { p.catch(() => {}); throw new Stop('native preview deadline'); }
  let timer;
  return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Stop('native preview deadline')), ms); })])
    .finally(() => clearTimeout(timer));
}
async function preview(child, o, r, deadline, pinnedHost = true) {
  const input = frames(child.stdout);
  const write = m => until(new Promise((ok, no) => child.stdin.write(JSON.stringify(m) + '\n', e => e ? no(e) : ok())), deadline);
  async function next() {
    const { done, value } = await until(input.next(), deadline); need(!done, 'native stream ended before attestation'); return value;
  }
  async function control(subtype, fields = {}) {
    const id = randomUUID();
    await write({ type: 'control_request', request_id: id, request: { subtype, ...fields } });
    const m = await next();
    need(m.type === 'control_response' && m.response?.request_id === id && m.response.subtype === 'success' &&
      object(m.response.response), `missing native ${subtype} response`);
    return m.response.response; // Never log raw initialize, settings, grants or hooks.
  }
  const init = await control('initialize', { promptSuggestions: false, agentProgressSummaries: false });
  need(init.claude_code_version === VERSION && init.pid === child.pid && init.current_permission_mode === 'dontAsk' &&
    init.session_state === 'idle', 'fresh idle pinned dontAsk process not attested');
  const c = await control('get_context_usage', { detail: 'summary' }); // Local estimate; no token-count calls in THIS probe.
  const observed = catalog(c, o);
  r.catalog = observed;
  need(empty((await control('mcp_status')).mcpServers), 'empty native MCP status not attested');
  r.prePermissions = grants(await control('get_settings'), await control('list_permission_rules'), await control('get_hooks_listing'), o);
  // The only non-control frame. Literal built-in command, no interpolation, no
  // exposed send function or further input. The local result must attest zero model turns.
  await write({ type: 'user', session_id: o.sid, parent_tool_use_id: null, message: { role: 'user', content: '/context' } });
  child.stdin.end();
  const native = await next();
  // Preserve the advertised names separately even on a mismatch. Project no
  // account, settings, descriptions, source URLs, command text or raw events.
  const names = values => Array.isArray(values) && values.length <= 256 ? values.map(n =>
    typeof n === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/.test(n) ? n : '(withheld)') : null;
  if (native.type === 'system' && native.subtype === 'init' && native.session_id === o.sid) {
    r.advertised = { tools: names(native.tools), skills: names(native.skills),
      plugins: names(Array.isArray(native.plugins) ? native.plugins.map(p => p?.name) : null),
      mcpServers: names(Array.isArray(native.mcp_servers) ? native.mcp_servers.map(s => s?.name) : null) };
  }
  // This local command already owns EOF. Collect its terminal observation,
  // rather than killing a well-formed zero-turn probe at the first discrepancy.
  let initError;
  try { Object.assign(r, systemInit(native, o, observed, pinnedHost)); } catch (e) { initError = e; }
  localOutput(await next(), o.sid);
  r.localCommand = localResult(await next(), o.sid);
  r.estimatedUsd = r.localCommand.totalCostUsd;
  need((await until(input.next(), deadline)).done, 'unexpected additional native output after /context');
  if (initError) throw initError;
  r.catalogOK = true;
  r.observedModels = { context: c.model, init: native.model };
}

export async function runClaude(input = {}) {
  const r = { status: 'not-started', reason: 'preflight-failed', missingFact: null, blocked: [...BLOCKED],
    sent: false, selection: null, cost: null, estimatedUsd: null, elapsedMs: null, catalog: null, catalogOK: false,
    preflightOK: false, localCommand: null, observedModels: null,
    cleanup: { processStarted: false, rootExitedCleanly: null, descendantsAbsent: null, privateStageRemoved: null } };
  if (input?.dryRun === false) return { ...r, reason: 'preview-only', missingFact: 'no verified whole-command spending bound or collection provenance' };
  let o, claim, child, exited, fd, evidence, evidenceID, completed = false;
  const start = performance.now();
  try {
    o = options(input);
    const exe = nativeBinary(), files = o.d ? offering(o.d, o.name) : null;
    claim = claimStage(o.r); r.cleanup.privateStageRemoved = false;
    evidence = path.join(o.r, 'native.ndjson');
    fd = fs.openSync(evidence, 'wx', 0o600); evidenceID = fs.fstatSync(fd, { bigint: true });
    requirePrivate(claim.root, evidence); claim.verify();
    if (files) Object.assign(o, stagePlugin(claim.root, o.name, files));
    r.offeredDigest = files ? sha([...files.keys()].sort().map(k => `${k}\0${sha(files.get(k))}\n`).join('')) : null;
    r.creatorRevision = o.name === 'skill-creator' ? CREATOR_REV : null;
    o.settings = settingsFor(o);
    claim.verify();
    const deadline = performance.now() + Math.min(o.timeoutSeconds, 60) * 1000;
    child = launch(exe, o, claim.root);
    child.stdin.on('error', () => {}); child.on('error', () => {});
    exited = new Promise(resolve => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
      child.once('error', () => resolve({ code: null, signal: null }));
    });
    r.cleanup.processStarted = !!child.pid;
    await preview(child, o, r, deadline);
    const exit = await until(exited, deadline);
    r.cleanup.rootExitedCleanly = exit.code === 0 && exit.signal === null;
    need(r.cleanup.rootExitedCleanly, 'native root did not exit cleanly');
    need(empty(fs.readdirSync(directory(o.w))), 'preview workspace changed');
    completed = true;
  } catch (e) { r.missingFact = fact(e); }
  finally {
    if (child && r.cleanup.rootExitedCleanly === null) {
      child.stdin.destroy(); child.stdout.destroy();
      const interrupted = child.exitCode === null && child.signalCode === null && !!child.pid;
      if (interrupted) child.kill(); // This ChildProcess only; never assert tree-wide shutdown.
      try {
        const exit = await until(exited, performance.now() + 3000);
        r.cleanup.rootExitedCleanly = !interrupted && exit.code === 0 && exit.signal === null;
      } catch { /* unknown; leave stage */ }
    }
    try {
      if (fd !== undefined && evidenceID && sameID(evidenceID, stat(evidence)) && stat(evidence).nlink === 1n) {
        requirePrivate(directory(o.r), evidence);
        if (completed) {
          claim.remove(); r.cleanup.privateStageRemoved = true; r.preflightOK = true;
          r.status = 'dry-run'; r.reason = null;
        }
        r.previewElapsedMs = Math.ceil(performance.now() - start);
        fs.writeFileSync(fd, JSON.stringify(r) + '\n'); fs.fsyncSync(fd);
      } else if (fd !== undefined) throw new Stop('private record identity changed');
    } catch (e) { r.preflightOK = false; r.status = 'not-started'; r.reason = 'preflight-failed'; r.missingFact = fact(e); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return r;
}

// Test seams for local, synthetic observations only. No alternative executable or live dispatch.
export const offline = Object.freeze({ preview: (child, o, r, deadline) => preview(child, o, r, deadline, false),
  settingsFor, offering, claimStage, requirePrivate });

// Shared native checks. Trust the platform inventory only after nativeBinary();
// the synthetic empty-platform exception is not part of this interface.
export const nativeGuards = Object.freeze({ directory, privateLocation, requirePrivate, claimStage, bytes, offering, stagePlugin,
  nativeBinary, settingsFor, grants, catalog, systemInit: (m, o, observed) => systemInit(m, o, observed, true),
  localOutput, localResult, frames, fact });
