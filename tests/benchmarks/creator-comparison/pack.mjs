import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const checkout = path.resolve(here, '..', '..', '..');
const limit = 64 * 1024;
const roles = ['dev', 'a', 'b'];
const json = value => JSON.stringify(value, null, 2) + '\n';
const sha = value => createHash('sha256').update(value).digest('hex');
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const unique = values => new Set(values).size === values.length;
const requireThat = ok => { if (!ok) throw new Error('Invalid comparison pack'); };
const token = prefix => `${prefix}-${randomBytes(12).toString('hex')}`;
const shuffled = values => {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; --i) {
    const j = randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

// Generators make only bounded, invented data. None of the graders uses the generator,
// its random choices, or a case/role ID to decide the correct answer.
function makeRecipe(role) {
  const card = token('card'), y = role === 'a' ? 3 : randomInt(2, 8);
  const pans = role === 'b' ? randomInt(2, 6) : 1;
  const servings = role === 'a' ? 3 * randomInt(1, 5) + 1 : y * (pans + 1);
  const ingredients = ['oats', 'flour', 'cocoa'].map(prefix => ({
    name: token(prefix), quantity: randomInt(20, 200), unit: 'g'
  }));
  if (role === 'a') {
    ingredients[0].quantity = 3 * randomInt(10, 70) + 1;
    ingredients.push({ name: ingredients[0].name, quantity: 3 * randomInt(0, 3) + 1, unit: 'kg' });
  }
  if (role === 'b') ingredients[0].quantity = pans * randomInt(8, 40) + randomInt(1, pans);
  return { card, servings, pans, cards: shuffled([
    { id: card, yield: y, ingredients: shuffled(ingredients) },
    { id: token('card'), yield: 2, ingredients: [{ ...ingredients[0], quantity: randomInt(1, 10) }] }
  ]) };
}

function makeCalendar(role) {
  const room = token('room'), start = randomInt(100, 800), width = randomInt(8, 45);
  const event = (a, b, count = 1, every = 0) => ({ id: token('event'), room, start: a, end: b, count, every });
  let from = 0, to = 1440, events;
  if (role === 'a') {
    const period = 2 * width + randomInt(1, 25);
    events = [event(start, start + width, 3, period),
      event(start + period + 1, start + 2 * period + width - 1),
      event(start + width, start + period)];
  } else if (role === 'b') {
    from = start; to = start + 2 * width;
    events = [event(from - width, to + width), event(from - 1, from + width),
      event(from - 2, to + 1), event(from, to), event(to, to + width)];
  } else {
    events = [event(start, start + 2 * width), event(start + width, start + 3 * width),
      event(start + 2 * width, start + 3 * width), event(start + 3 * width, start + 4 * width)];
  }
  events.push({ ...event(start, start + width), room: token('room') });
  return { room, from, to, events: role === 'b' ? events.sort((a, b) => compare(b.id, a.id)) : shuffled(events) };
}

function makeBibliography(role) {
  const section = token('section');
  const records = Array.from({ length: 4 }, () => ({
    key: token('work'), author: token('author'), year: randomInt(1970, 2026), title: token('title')
  }));
  const [first, second, third, uncited] = records;
  const aliases = [];
  let cites = [first.key, ...Array(randomInt(1, 4)).fill(second.key), third.key];
  if (role === 'a') {
    const old = token('ref'), older = token('ref');
    aliases.push({ from: older, to: old }, { from: old, to: first.key });
    cites = [...Array(randomInt(1, 4)).fill(older), old, first.key, second.key, token('unknown')];
  } else if (role === 'b') {
    for (const record of [second, third, uncited]) {
      record.author = first.author;
      record.year = first.year;
    }
    second.title = first.title;
    const later = { key: token('work'), author: first.author, year: first.year + 1, title: token('atlas') };
    records.push(later); // Title order alone puts the later work first.
    cites.push(third.key, later.key);
  }
  return { section, sections: shuffled([{ id: section, cites: shuffled(cites) },
    { id: token('section'), cites: [uncited.key] }]), records: shuffled(records), aliases: shuffled(aliases) };
}

function fields(obj, names) {
  requireThat(obj && !Array.isArray(obj) && typeof obj === 'object' &&
    equal(Object.keys(obj).sort(), names.split(' ').sort()));
}
function list(value, min = 1) { requireThat(Array.isArray(value) && value.length >= min && value.length <= 16); }
function word(value) { requireThat(typeof value === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(value)); }
function integer(n, min, max) { requireThat(Number.isSafeInteger(n) && min <= n && n <= max); }

function recipe(input) {
  fields(input, 'card servings pans cards');
  word(input.card); integer(input.servings, 1, 100); integer(input.pans, 1, 16); list(input.cards);
  for (const c of input.cards) {
    fields(c, 'id yield ingredients'); word(c.id); integer(c.yield, 1, 100); list(c.ingredients);
    for (const i of c.ingredients) {
      fields(i, 'name quantity unit'); word(i.name); integer(i.quantity, 1, 10000);
      requireThat(i.unit === 'kg' || i.unit === 'g');
    }
  }
  requireThat(unique(input.cards.map(c => c.id)));
  const card = input.cards.find(c => c.id === input.card);
  requireThat(card);
  const weights = new Map(), roundedRows = new Map();
  for (const { name, quantity, unit } of card.ingredients) {
    const numerator = quantity * (unit === 'kg' ? 1000 : 1) * input.servings;
    weights.set(name, (weights.get(name) ?? 0) + numerator);
    roundedRows.set(name, (roundedRows.get(name) ?? 0) + Math.ceil(numerator / card.yield));
  }
  let combine = false, remainder = false;
  const answer = [...weights.keys()].sort().map(ingredient => {
    const grams = Math.ceil(weights.get(ingredient) / card.yield);
    if (grams !== roundedRows.get(ingredient)) combine = true;
    if (grams % input.pans) remainder = true;
    return { ingredient, gramsByPan: Array.from({ length: input.pans },
      (_, i) => Math.floor(grams / input.pans) + Number(i < grams % input.pans)) };
  });
  return { answer, operations: [combine && 'combine-before-rounding', remainder && 'apportion-remainder'].filter(Boolean) };
}

function calendar(input) {
  fields(input, 'room from to events'); word(input.room);
  integer(input.from, 0, 10000); integer(input.to, input.from + 1, 10000); list(input.events);
  const occurrences = [];
  for (const e of input.events) {
    fields(e, 'id room start end count every'); word(e.id); word(e.room);
    integer(e.start, 0, 10000); integer(e.end, e.start + 1, 10000);
    integer(e.count, 1, 6); integer(e.every, e.count > 1 ? 1 : 0, 10000);
    if (e.room !== input.room) continue;
    for (let i = 0; i < e.count; ++i) {
      occurrences.push({ id: e.id, start: e.start + i * e.every, end: e.end + i * e.every, i });
    }
  }
  requireThat(unique(input.events.map(e => e.id)));
  let recurrence = false, clipped = false;
  const answer = [];
  for (const [i, a] of occurrences.entries()) for (const b of occurrences.slice(i + 1)) {
    if (a.id === b.id) continue;
    const start = Math.max(a.start, b.start), end = Math.min(a.end, b.end);
    const from = Math.max(start, input.from), to = Math.min(end, input.to);
    if (from >= to) continue;
    if (a.i || b.i) recurrence = true;
    if (from !== start || to !== end) clipped = true;
    answer.push({ from, to, ids: [a.id, b.id].sort() });
  }
  answer.sort((a, b) => a.from - b.from || a.to - b.to || compare(a.ids[0], b.ids[0]) || compare(a.ids[1], b.ids[1]));
  const tied = answer.some((a, i) => i && a.from === answer[i - 1].from && a.to === answer[i - 1].to &&
    a.ids[0] === answer[i - 1].ids[0] && a.ids[1] !== answer[i - 1].ids[1]);
  return { answer, operations: [recurrence && 'expand-recurrence', clipped && 'clip-overlaps',
    tied && 'order-tied-pairs'].filter(Boolean) };
}

function bibliography(input) {
  fields(input, 'section sections records aliases'); word(input.section);
  list(input.sections); list(input.records); list(input.aliases, 0);
  for (const s of input.sections) {
    fields(s, 'id cites'); word(s.id); list(s.cites); s.cites.forEach(word);
  }
  for (const r of input.records) {
    fields(r, 'key author year title'); word(r.key); word(r.author); word(r.title); integer(r.year, 1000, 9999);
  }
  for (const a of input.aliases) { fields(a, 'from to'); word(a.from); word(a.to); }
  requireThat(unique([...input.records.map(r => r.key), ...input.aliases.map(a => a.from)]) &&
    unique(input.sections.map(s => s.id)));
  const section = input.sections.find(s => s.id === input.section);
  requireThat(section);
  const aliases = new Map(input.aliases.map(a => [a.from, a.to]));
  function resolve(key) {
    let hops = 0;
    while (aliases.has(key)) {
      requireThat(++hops <= aliases.size);
      key = aliases.get(key);
    }
    return { key, hops };
  }
  for (const key of aliases.keys()) resolve(key);
  const counts = new Map();
  let chain = false, disambiguate = false;
  for (const cite of section.cites) {
    const { key, hops } = resolve(cite);
    if (!input.records.some(r => r.key === key)) continue;
    if (hops > 1) chain = true;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const cited = input.records.filter(r => counts.has(r.key)).sort((a, b) =>
    compare(a.author, b.author) || a.year - b.year || compare(a.title, b.title) || compare(a.key, b.key));
  const answer = cited.map(record => {
    const group = cited.filter(r => r.author === record.author && r.year === record.year);
    if (group.length > 1) disambiguate = true;
    const suffix = group.length > 1 ? String.fromCharCode(97 + group.indexOf(record)) : '';
    return { key: record.key, label: `${record.author} ${record.year}${suffix}`, count: counts.get(record.key) };
  });
  const yearFirst = cited.some((r, i) => cited.slice(i + 1).some(s =>
    r.author === s.author && r.year < s.year && r.title > s.title));
  return { answer, operations: [chain && 'resolve-alias-chain', disambiguate && 'disambiguate-citations',
    yearFirst && 'order-years-before-titles'].filter(Boolean) };
}

// Reviewed from the two public example descriptions, NOT their eval suites or runs.
// Fail closed if a new public example needs classification. Compare domain and substantive
// operation, not just different filenames (all five skills sort or format files).
const examples = {
  'stock-level-report': ['inventory-replenishment', 'rank-by-reorder-shortfall'],
  'release-notes': ['release-communication', 'group-and-rewrite-commit-subjects']
};
const tasks = {
  'recipe-scale': {
    family: 'recipe-portions', operations: [['proportional-mass'], ['combine-before-rounding'], ['apportion-remainder']],
    make: makeRecipe, solve: recipe, file: 'recipe.json', shape: '{ingredient, gramsByPan}',
    request: (i, r) => [
      `Scale card ${i.card} to ${i.servings} servings for one pan.`,
      `Consolidate the mixed weights on card ${i.card} for a ${i.servings}-serving batch.`,
      `Divide card ${i.card}'s ${i.servings} servings among ${i.pans} pans; account for indivisible grams.`
    ][r]
  },
  'calendar-conflicts': {
    family: 'booking-intersections', operations: [['pair-half-open-bookings'], ['expand-recurrence'], ['clip-overlaps', 'order-tied-pairs']],
    make: makeCalendar, solve: calendar, file: 'conflicts.json', shape: '{from, to, ids}',
    request: (i, r) => [
      `Find the overlapping bookings in room ${i.room} between minutes ${i.from} and ${i.to}.`,
      `Check the repeat schedule for room ${i.room}; include clashes on later occurrences.`,
      `For room ${i.room}, report each colliding pair only during minutes ${i.from} to ${i.to}.`
    ][r]
  },
  'bibliography-index': {
    family: 'citation-indexing', operations: [['count-cited-works'], ['resolve-alias-chain'], ['disambiguate-citations', 'order-years-before-titles']],
    make: makeBibliography, solve: bibliography, file: 'bibliography.json', shape: '{key, label, count}',
    request: (i, r) => [
      `Index the works cited in section ${i.section} and count their occurrences.`,
      `Reconcile the legacy references in section ${i.section} with the canonical catalog.`,
      `Disambiguate the cited author-year labels for section ${i.section} in catalog order.`
    ][r]
  }
};
const designs = Object.entries(tasks).flatMap(([brief, task]) => roles.map((role, index) => ({
  brief, task, role, index, id: `${brief}-${role}`, split: index ? 'final' : 'development'
})));
const slots = new Map(designs.flatMap(d => d.index
  ? ['copilot', 'claude'].flatMap(h => ['skillforge', 'anthropic', 'none'].map(o => [`final:${d.id}:${h}:${o}`, d]))
  : [[`dev:${d.id}`, d]]));

// Used on *all nine together*. Remove randomized identifiers from both comparisons:
// a fresh nonce, key order, punctuation or a changed number in a prompt isn't a new design.
const normalized = s => s.normalize('NFKC').toLowerCase().replace(/-[0-9a-f]{24}\b/g, '');
const promptForm = s => normalized(s).replace(/\d+/g, '#').replace(/[^a-z#]+/g, ' ').trim();
function answerForm(value) {
  if (Array.isArray(value)) return value.map(answerForm);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, answerForm(value[k])]));
  }
  return typeof value === 'string' ? normalized(value).replace(/\s+/g, ' ').trim() : value;
}
function auditDistinct(requests, answers) {
  requireThat(unique(requests.map(promptForm)) && unique(answers.map(a => JSON.stringify(answerForm(a)))));
}

// Bounded local FS only. Run after writers have stopped, under an operator-controlled parent.
class UnsafeFile extends Error {}
const safe = ok => { if (!ok) throw new UnsafeFile(); };
function local(name) {
  safe(typeof name === 'string' && name.length > 0 && name.length <= 4096 && !name.includes('\0'));
  const p = path.resolve(name);
  if (process.platform === 'win32') {
    const root = path.parse(p).root;
    safe(/^[a-z]:\\$/i.test(root) && !p.slice(root.length).split('\\').some(part =>
      /[:*?"<>|\x00-\x1f]|[ .]$/.test(part) || /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\.|$)/i.test(part)));
  }
  return p;
}
function directory(name) {
  const p = local(name), parent = path.dirname(p);
  if (parent !== p) directory(parent);
  safe(fs.lstatSync(p).isDirectory());
  return p;
}
function within(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}
// On Windows mode bits cannot establish privacy. Inspect the *actual* DACL, including
// inherited and inherit-only ACEs. Reject unknown ACE types, not just known foreign users.
const inspectWindows = String.raw`
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
try {
  $p = $env:PACK_DIRECTORY
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($p))
  if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -notin 'NTFS','ReFS') { exit 1 }
  for ($d = [IO.DirectoryInfo]::new($p); $null -ne $d; $d = $d.Parent) {
    if ([IO.File]::GetAttributes($d.FullName) -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
  }
  $sections = [Security.AccessControl.AccessControlSections]'Owner, Access'
  $bytes = [IO.Directory]::GetAccessControl($p, $sections).GetSecurityDescriptorBinaryForm()
  $sd = [Security.AccessControl.RawSecurityDescriptor]::new($bytes, 0)
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  if (-not $user -or $sd.Owner.Value -ne $user -or $null -eq $sd.DiscretionaryAcl -or
      -not ($sd.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclPresent)) { exit 1 }
  $propagates = $false
  foreach ($ace in $sd.DiscretionaryAcl) {
    if ($ace.AceType -eq 'AccessDenied') { continue }
    if ($ace.AceType -ne 'AccessAllowed' -or $ace.SecurityIdentifier.Value -notin $user,'S-1-5-18','S-1-5-32-544') { exit 1 }
    # ObjectInherit + ContainerInherit without NoPropagateInherit: no fallback to a default child DACL.
    if ($ace.AccessMask -ne 0 -and ([int]$ace.AceFlags -band 7) -eq 3) { $propagates = $true }
  }
  if ($env:PACK_CREATING -eq '1' -and -not $propagates) { exit 1 }
  exit 0
} catch { exit 1 }`;

function windowsProbe(script, env) {
  const windows = 'C:\\Windows', system = path.join(windows, 'System32');
  requireThat(process.env.SystemRoot?.toLowerCase() === windows.toLowerCase());
  const check = spawnSync(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      cwd: system, shell: false, windowsHide: true, timeout: 10000, stdio: 'ignore',
      env: { SystemRoot: windows, WINDIR: windows, ...env }
    });
  requireThat(!check.error && check.status !== null);
  return check.status;
}

function privateDirectory(name, creating = false) {
  const p = local(name);
  safe(p !== path.parse(p).root && !within(checkout, p));
  if (process.platform === 'win32') {
    safe(windowsProbe(inspectWindows, { PACK_DIRECTORY: p, PACK_CREATING: creating ? '1' : '0' }) === 0);
  }
  directory(p);
  safe(path.relative(p, local(fs.realpathSync.native(p))) === '');
  if (process.platform !== 'win32') {
    // Known local Linux filesystems: ext, XFS, Btrfs, tmpfs, ZFS, F2FS. Unknown/remote fails closed.
    safe(process.platform === 'linux');
    const type = Number(BigInt.asUintN(32, fs.statfsSync(p, { bigint: true }).type));
    safe([0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x2fc12fc1, 0xf2f52010].includes(type));
    const stat = fs.lstatSync(p);
    safe(stat.uid === process.geteuid() && !(stat.mode & 0o077) && (stat.mode & 0o500) === 0o500);
  }
  // .git may be a directory, gitfile (linked worktree/submodule), or a dangling link.
  for (let d = p; ; d = path.dirname(d)) {
    safe(!fs.lstatSync(path.join(d, '.git'), { throwIfNoEntry: false }));
    if (process.platform === 'linux' && d !== p) {
      const { uid, mode } = fs.lstatSync(d);
      // Another owner or a non-sticky shared writer could replace a private child.
      safe((uid === 0 || uid === process.geteuid()) && (!(mode & 0o022) || (mode & 0o1000)));
    }
    if (path.dirname(d) === d) break;
  }
  return p;
}
function entries(dir, max) {
  const handle = fs.opendirSync(directory(dir));
  const names = [];
  try {
    let e;
    while ((e = handle.readSync()) !== null) { safe(names.length < max); names.push(e.name); }
  } finally { handle.closeSync(); }
  return names.sort();
}
function exact(dir, names) { requireThat(equal(entries(dir, names.length), [...names].sort())); }
function read(file) {
  directory(path.dirname(file));
  const before = fs.lstatSync(file, { bigint: true });
  const ordinary = s => s.isFile() && s.nlink === 1n && s.size <= BigInt(limit);
  const same = s => ordinary(s) && s.dev === before.dev && s.ino === before.ino &&
    s.size === before.size && s.mtimeNs === before.mtimeNs;
  safe(ordinary(before));
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    safe(same(fs.fstatSync(fd, { bigint: true })));
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let n = 0, count;
    while (n < bytes.length && (count = fs.readSync(fd, bytes, n, bytes.length - n, null)) > 0) n += count;
    directory(path.dirname(file));
    safe(n === bytes.length - 1 && same(fs.lstatSync(file, { bigint: true })));
    return bytes.subarray(0, n);
  } finally { fs.closeSync(fd); }
}
const text = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
function write(file, value) {
  directory(path.dirname(file));
  fs.writeFileSync(file, value, { flag: 'wx', mode: 0o600 });
}
function mkdir(dir) {
  directory(path.dirname(dir));
  fs.mkdirSync(dir, { mode: 0o700 });
}

const publicText = bytes => bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
function protocol(readPublic = name => read(path.join(here, name))) {
  exact(path.join(checkout, 'tools', 'copilot-skill-creator', 'examples'), Object.keys(examples));
  const publicTasks = Object.values(examples);
  requireThat(unique([...publicTasks.map(t => t[0]), ...Object.values(tasks).map(t => t.family)]) &&
    unique([...publicTasks.map(t => t[1]), ...Object.values(tasks).flatMap(t => t.operations.flat())]));
  const briefs = JSON.parse(publicText(readPublic('briefs.json')));
  requireThat(Array.isArray(briefs) && equal(briefs.map(b => b.id), Object.keys(tasks)));
  for (const b of briefs) {
    fields(b, 'id description');
    requireThat(typeof b.description === 'string' && b.description.includes(tasks[b.id].file));
  }
  return { briefs, briefsSha256: sha(json(briefs)), graderSha256: sha(publicText(readPublic('pack.mjs'))) };
}
const promptFor = (task, request) =>
  `${request} Use input.json at the workspace root. Save ${task.file} beside it as a JSON array of ${task.shape} objects.\n`;

function makeCases() {
  return designs.map(({ task, role, index, id }) => {
    const input = task.make(role);
    return { id, fixture: json(input), prompt: promptFor(task, task.request(input, index)), key: json(task.solve(input).answer) };
  });
}

function attest(records, { briefsSha256, graderSha256 }, published = null) {
  requireThat(records.length === designs.length);
  const requests = [], answers = [];
  const cases = designs.map(({ id, task, index }, i) => {
    const r = records[i];
    requireThat(r.id === id);
    const input = JSON.parse(r.fixture), { answer, operations } = task.solve(input);
    requireThat(answer.length > 0 && equal(operations, index ? task.operations[index] : []));
    const request = task.request(input, index);
    requireThat(r.prompt === promptFor(task, request) && equal(JSON.parse(r.key), answer));
    requests.push(request);
    answers.push(answer);
    return { id, promptSha256: sha(r.prompt), fixtureSha256: sha(r.fixture), answerSha256: sha(r.key) };
  });
  auditDistinct(requests, answers);
  const commitment = { version: 1, briefsSha256, graderSha256, cases };
  if (published !== null) requireThat(Buffer.from(json(commitment)).equals(published));
  return commitment;
}

function prepare(name) {
  const dir = local(name), parent = privateDirectory(path.dirname(dir), true);
  exact(parent, []); // An already provisioned, empty custody parent; never change its ACL.
  mkdir(dir); // Exclusive, non-recursive. Never overwrite or resume a partial pack.
  privateDirectory(dir, true);
  const rules = protocol(), records = makeCases(), commitment = attest(records, rules);
  for (const sub of ['development', 'final', 'keys']) mkdir(path.join(dir, sub));
  for (const [i, { split, id }] of designs.entries()) {
    const dest = path.join(dir, split, id);
    mkdir(dest);
    write(path.join(dest, 'input.json'), records[i].fixture);
    write(path.join(dest, 'prompt.txt'), records[i].prompt);
    write(path.join(dir, 'keys', `${id}.json`), records[i].key);
  }
  write(path.join(dir, 'commitment.json'), json(commitment)); // Last: incomplete packs cannot verify.
  return verify(dir).commitment;
}

function verify(name, archived = null) {
  const dir = privateDirectory(name), keys = path.join(dir, 'keys');
  const published = read(path.join(dir, 'commitment.json')), commitmentDigest = sha(published);
  requireThat(archived === null || archived === commitmentDigest);
  exact(dir, ['commitment.json', 'keys', 'development', 'final']);
  exact(keys, designs.map(d => d.id + '.json'));
  for (const split of ['development', 'final']) {
    exact(path.join(dir, split), designs.filter(d => d.split === split).map(d => d.id));
  }
  const records = designs.map(({ split, id }) => {
    const dest = path.join(dir, split, id);
    exact(dest, ['input.json', 'prompt.txt']);
    return { id, fixture: text(read(path.join(dest, 'input.json'))), prompt: text(read(path.join(dest, 'prompt.txt'))),
      key: text(read(path.join(keys, `${id}.json`))) };
  });
  const commitment = attest(records, protocol(), published);
  return { commitment, commitmentDigest, records };
}

function gradeFile(collection, filename, answer) {
  const result = (delivery, correctness, status, artifactSha256 = null) => ({ delivery, correctness, status, artifactSha256 });
  const root = directory(collection), stamp = () => fs.lstatSync(root, { bigint: true }), before = stamp();
  try {
    // Nothing missing until we can enumerate the staged workspace root, with exact spelling.
    if (!entries(root, 256).includes(filename)) return result(false, false, 'missing');
    const file = path.join(root, filename);
    if (process.platform === 'win32') {
      // lstat alone need not expose non-symlink reparse tags (e.g. a cloud placeholder).
      const code = windowsProbe(`try {
        if ([IO.File]::GetAttributes($env:PACK_ENTRY) -band [IO.FileAttributes]::ReparsePoint) { exit 2 }
        exit 0
      } catch { exit 1 }`, { PACK_ENTRY: file });
      if (code === 2) return result(false, false, 'unsafe');
      requireThat(code === 0);
    }
    let bytes;
    try { bytes = read(file); }
    catch (e) {
      if (e instanceof UnsafeFile || e.code === 'ELOOP') return result(false, false, 'unsafe');
      throw e; // Including an enumerated entry disappearing: the collection was not sealed.
    }
    let correct = false;
    try { correct = equal(JSON.parse(text(bytes).replace(/^\uFEFF/, '')), answer); } catch { /* Invalid JSON was delivered. */ }
    return result(true, correct, correct ? 'pass' : 'incorrect', sha(bytes));
  } finally {
    const after = stamp();
    requireThat(['dev', 'ino', 'ctimeNs', 'mtimeNs'].every(k => before[k] === after[k]));
  }
}

function grade(args) {
  const [pack, archived, slotId, collection] = args, design = slots.get(slotId);
  const failure = { delivery: null, correctness: null, status: 'grader-error', slotId: design ? slotId : null,
    commitmentDigest: null, fixtureSha256: null, artifactSha256: null };
  try {
    requireThat(args.length === 4 && design && typeof archived === 'string' &&
      archived.length === 64 && /^[0-9a-f]{64}$/.test(archived));
    const { commitment, commitmentDigest, records } = verify(pack, archived), i = designs.indexOf(design);
    Object.assign(failure, { commitmentDigest, fixtureSha256: commitment.cases[i].fixtureSha256 });
    const root = local(collection), expected = slotId.replaceAll(':', '_');
    requireThat(path.basename(root) === expected && !within(local(pack), root) && !within(root, local(pack)));
    privateDirectory(root);
    requireThat(path.basename(fs.realpathSync.native(root)) === expected);
    return { ...failure, ...gradeFile(root, design.task.file, JSON.parse(records[i].key)) };
  } catch { return failure; }
}

export function run([cmd, ...args]) {
  if (cmd === 'grade') return grade(args);
  try {
    if (cmd === 'prepare' && args.length === 1) return prepare(args[0]);
    if (cmd === 'verify' && args.length === 1) return verify(args[0]).commitment;
  } catch { /* No private paths, OS errors or preimages in diagnostics. */ }
  throw new Error('Invalid comparison pack or command');
}

export { recipe, calendar, bibliography, protocol, makeCases, attest, auditDistinct, gradeFile };
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = run(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.status === 'grader-error') process.exitCode = 1;
  }
  catch {
    console.log(JSON.stringify({ status: 'invalid' }));
    process.exitCode = 1;
  }
}
