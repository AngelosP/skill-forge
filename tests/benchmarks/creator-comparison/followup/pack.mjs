import { createHash, randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { nativeGuards as g } from '../claude-native.mjs';
import { auditDistinct, gradeFile } from '../pack.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), checkout = path.resolve(here, '../../../..');
const json = value => JSON.stringify(value, null, 2) + '\n';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const need = ok => { if (!ok) throw new Error('Invalid follow-up pack'); };
const read = file => g.bytes(file, 64 * 1024);
const decode = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const unique = xs => new Set(xs).size === xs.length;
const token = prefix => prefix + '-' + randomBytes(12).toString('hex');
function shuffle(xs) {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
const fields = (o, keys) => need(o && typeof o === 'object' && !Array.isArray(o) &&
  equal(Object.keys(o).sort(), keys.split(' ').sort()));
const list = (v, min = 1, max = 32) => need(Array.isArray(v) && v.length >= min && v.length <= max);
const int = (v, lo, hi) => need(Number.isSafeInteger(v) && lo <= v && v <= hi);
const word = v => need(typeof v === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(v));

// Each oracle takes ONLY the fixture. Witnesses establish what the data actually exercise.
function signals(input) {
  fields(input, 'threshold samples');
  int(input.threshold, 1, 16); list(input.samples, 1, 128);
  const lamps = new Map(), answer = [], witnesses = new Set();
  for (const [i, sample] of input.samples.entries()) {
    fields(sample, 'lamp lit');
    const { lamp, lit } = sample;
    word(lamp); need(typeof lit === 'boolean');
    const s = lamps.get(lamp) ?? { stable: false, pending: 0, first: 0 };
    if (lit === s.stable) {
      if (s.pending) witnesses.add('cancelled burst');
      s.pending = 0;
    } else {
      if (!s.pending) s.first = i;
      if (++s.pending === input.threshold) {
        if (i - s.first + 1 > input.threshold) witnesses.add('interleaved confirmation');
        s.stable = lit; s.pending = 0;
        answer.push({ step: i + 1, lamp, lit });
      }
    }
    lamps.set(lamp, s);
  }
  return { answer, witnesses };
}
function makeSignals(role) {
  const threshold = randomInt(2, 6), lamp = token('lamp'), samples = [];
  const burst = (id, lit, n) => { for (let i = 0; i < n; i++) samples.push({ lamp: id, lit }); };
  burst(lamp, false, randomInt(1, 4));
  if (role === 'b') {
    const peer = token('lamp');
    for (let i = 0; i < threshold; i++) { burst(lamp, true, 1); burst(peer, true, 1); }
    burst(randomInt(2) ? lamp : peer, false, threshold + randomInt(3));
  } else {
    if (role === 'a') { burst(lamp, true, randomInt(1, threshold)); burst(lamp, false, randomInt(1, 4)); }
    burst(lamp, true, threshold + randomInt(3));
    if (role === 'a') burst(lamp, false, threshold + randomInt(3));
  }
  return { threshold, samples };
}

function seats(input) {
  fields(input, 'guests moves');
  const { guests, moves } = input;
  list(guests, 2); guests.forEach(word); need(unique(guests)); list(moves);
  const witnesses = new Set();
  for (const move of moves) {
    fields(move, 'seats steps'); list(move.seats, 2, guests.length);
    move.seats.forEach(s => int(s, 1, guests.length)); need(unique(move.seats)); int(move.steps, -1024, 1024);
    if (move.steps < -move.seats.length && move.steps % move.seats.length) witnesses.add('backward laps');
  }
  function assign(sequence) {
    const at = [...guests];
    for (const { seats: ring, steps } of sequence) {
      const before = ring.map(s => at[s - 1]), n = ring.length;
      before.forEach((guest, i) => { at[ring[((i + steps) % n + n) % n] - 1] = guest; });
    }
    return guests.map(guest => ({ guest, seat: at.indexOf(guest) + 1 }));
  }
  const answer = assign(moves);
  if (moves.length > 1 && !equal(answer, assign([...moves].reverse()))) witnesses.add('order-sensitive circles');
  return { answer, witnesses };
}
function makeSeats(role) {
  const n = role === 'dev' ? 3 : randomInt(5, 9);
  const guests = Array.from({ length: n }, () => token('guest'));
  const order = shuffle(guests.map((_, i) => i + 1)), ring = order.slice(0, 3);
  const moves = [{ seats: ring, steps: role === 'a' ? -(3 * randomInt(1, 5) + randomInt(1, 3)) : randomInt(1, 3) }];
  if (role === 'b') moves.push({ seats: order.slice(2, 5), steps: randomInt(1, 3) });
  return { guests, moves };
}

function folders(input) {
  fields(input, 'folders'); list(input.folders);
  const children = new Map(), ids = new Set(), witnesses = new Set(), totals = new Map();
  for (const f of input.folders) {
    fields(f, 'id parent slips separate'); word(f.id); if (f.parent !== null) word(f.parent);
    int(f.slips, 0, 10000); need(typeof f.separate === 'boolean' && !ids.has(f.id)); ids.add(f.id);
    if (!children.has(f.parent)) children.set(f.parent, []);
    children.get(f.parent).push(f);
  }
  function sum(f) {
    let total = f.slips;
    for (const child of children.get(f.id) ?? []) {
      const value = sum(child);
      if (child.separate) witnesses.add(value > child.slips ? 'separate subtree' : 'separate leaf');
      else {
        if (value > child.slips) witnesses.add('grandchild contribution');
        total += value;
      }
    }
    totals.set(f.id, total); return total;
  }
  const roots = children.get(null);
  need(roots?.length === 1); sum(roots[0]);
  need(totals.size === ids.size); // A cycle or orphan cannot be reached from the root.
  return { answer: [...ids].sort().map(folder => ({ folder, total: totals.get(folder) })), witnesses };
}
function makeFolders(role) {
  const parents = role === 'dev' ? [null, 0, 0] : role === 'a' ? [null, 0, 1, 0, randomInt(3)] : [null, 0, 1, 0];
  const ids = parents.map(() => token('folio'));
  return { folders: shuffle(parents.map((p, i) => ({
    id: ids[i], parent: p === null ? null : ids[p], slips: randomInt(1, 31), separate: role === 'b' && i === 1
  }))) };
}

const tasks = {
  'signal-debounce': {
    make: makeSignals, solve: signals, file: 'signals.json', shape: '{step,lamp,lit} in confirmation order',
    names: i => i.samples.map(s => s.lamp), namePattern: /^lamp-[0-9a-f]{24}$/,
    context: i => `The log starts with ${i.samples[0].lamp}. Lamps start off; require threshold successive matching readings per lamp. Number all samples from 1.`,
    scenarios: [[null, 'List the stable changes in this display run.'], ['cancelled burst', 'Discard the interrupted burst before recording switches.'],
      ['interleaved confirmation', 'Follow each lamp through the interleaved readings.']]
  },
  'seat-rotation': {
    make: makeSeats, solve: seats, file: 'seats.json', shape: '{guest,seat} in original guest order',
    names: i => i.guests, namePattern: /^guest-[0-9a-f]{24}$/,
    context: i => `Seat 1 starts with ${i.guests[0]}. Apply moves in order; shift current occupants simultaneously by signed steps in each listed circle.`,
    scenarios: [[null, 'Update the seating cards after one forward move.'], ['backward laps', 'Find the seats after the backward circuit wraps around.'],
      ['order-sensitive circles', 'Trace the guests through the overlapping circles.']]
  },
  'folder-rollup': {
    make: makeFolders, solve: folders, file: 'folders.json', shape: '{folder,total} in ascending ASCII folder ID order',
    names: i => i.folders.map(f => f.id), namePattern: /^folio-[0-9a-f]{24}$/,
    context: i => `The root folder is ${i.folders.find(f => f.parent === null).id}. Count local slips plus child totals, omitting separate children from their parents only.`,
    scenarios: [[null, 'Total the slips in the small filing tree.'], ['grandchild contribution', 'Carry the nested folder counts up through their ancestors.'],
      ['separate subtree', 'Report the independent branch without charging its slips to its parent.']]
  }
};
const designs = Object.entries(tasks).flatMap(([brief, task]) => ['dev', 'a', 'b'].map((role, i) => ({
  brief, task, role, id: `${brief}-${role}`, split: i ? 'final' : 'development', scenario: task.scenarios[i]
})));
const slots = new Map(designs.filter(d => d.split === 'final').flatMap(d => ['copilot', 'claude'].flatMap(h =>
  ['skillforge', 'anthropic', 'none'].map(o => [`final:${d.id}:${h}:${o}`, d]))));
const promptFor = ({ task, scenario }, input) =>
  `${scenario[1]} ${task.context(input)} Read input.json at the workspace root. Write ${task.file} beside it as a JSON array of ${task.shape}.\n`;

// The public grader pin also seals the imported comparison routines, not just this wrapper.
const shared = {
  '../pack.mjs': '599db60e4335eaefa683dbbba7e3cc70973d4440c21d74a5ad78d2e9aab4b55c',
  '../claude-native.mjs': '267ad32983f7dd1fec1d799651ddfa645547a83db5476e2b3321df30e60f63d8'
};
export function protocol(reader = name => read(path.join(here, name))) {
  const publicText = name => decode(reader(name)).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  for (const [name, digest] of Object.entries(shared)) need(sha(publicText(name)) === digest);
  const briefs = JSON.parse(publicText('briefs.json'));
  need(Array.isArray(briefs) && equal(briefs.map(b => b.id), Object.keys(tasks)));
  for (const b of briefs) {
    fields(b, 'id description'); need(typeof b.description === 'string' && b.description.includes(tasks[b.id].file));
  }
  // Release compatibility: the adjacent public record pins this entire live file, including the adapter.
  const source = publicText('pack.mjs'), live = { briefsSha256: sha(json(briefs)), graderSha256: sha(source) };
  need(equal(JSON.parse(publicText('pack-versions.json')), {
    published: frozen,
    uncapped: { graderSha256: live.graderSha256, nativeSha256: shared['../claude-native.mjs'] },
    sharedPackSha256: shared['../pack.mjs'], briefsSha256: live.briefsSha256
  }));
  // Independently recover the original normalized source as data, never executable code.
  // Its published SHA authenticates every oracle, custody check and scoring byte, not just selected functions.
  const original = source.replace(/^  \/\/ Release compatibility:[\s\S]*?(?=^export function makeCases)/m,
    "  return { briefsSha256: sha(json(briefs)), graderSha256: sha(publicText('pack.mjs')) };\n}\n")
    .replace(shared['../claude-native.mjs'], frozen.nativeSha256)
    .replace('markerProtocol(commitmentDigest)', 'protocol()');
  need(sha(original) === frozen.graderSha256);
  return live;
}
const frozen = {
  markerSha256: '7a3424ce82d9fd47206d92cf3723b85f7f48374c80ff8c34e868af19ed6d5d46',
  graderSha256: 'afb47462a6e9c5cce3c837abdf5c11210890c7895c5daeeb6c222130cd4ac81f',
  nativeSha256: 'f5c29c682b50b3d1eec678eb249e1d857e6e0d1f115a06834f50323be76897b6'
};
export function markerProtocol(commitmentDigest, reader) {
  const live = protocol(reader);
  // Only for rebuilding these exact historic marker bytes, not for measuring or sealing a new pack.
  return commitmentDigest === frozen.markerSha256 ? { ...live, graderSha256: frozen.graderSha256 } : live;
}

export function makeCases() {
  return designs.map(d => {
    const input = d.task.make(d.role);
    return { id: d.id, fixture: json(input), prompt: promptFor(d, input), key: json(d.task.solve(input).answer) };
  });
}
export function checkKey(brief, input, key) {
  const solved = tasks[brief].solve(input);
  need(key === json(solved.answer));
  return solved;
}
export function attest(records, { briefsSha256, graderSha256 }, published = null) {
  need(records.length === designs.length);
  const answers = [];
  const cases = designs.map((d, i) => {
    const { id, fixture, prompt, key } = records[i], input = JSON.parse(fixture);
    need(id === d.id && fixture === json(input));
    const { answer, witnesses } = checkKey(d.brief, input, key);
    need(answer.length && d.task.names(input).every(n => d.task.namePattern.test(n)) &&
      equal([...witnesses], d.scenario[0] ? [d.scenario[0]] : []) && prompt === promptFor(d, input));
    answers.push(answer);
    return { id, promptSha256: sha(prompt), fixtureSha256: sha(fixture), answerSha256: sha(key) };
  });
  auditDistinct(records.map(r => r.prompt), answers); // Strips nonce suffixes, cosmetic prompt edits and object-key order.
  const commitment = { version: 1, briefsSha256, graderSha256, cases };
  if (published !== null) need(Buffer.from(json(commitment)).equals(published));
  return commitment;
}

const inside = (a, b) => { const r = path.relative(a, b); return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep); };
const disjoint = (a, b) => !inside(a, b) && !inside(b, a);
function privateRoot(name) {
  const d = g.directory(path.resolve(name));
  need(disjoint(checkout, d)); g.privateLocation(d);
  if (process.platform === 'win32') g.requirePrivate(d);
  else {
    need(process.platform === 'linux');
    const uid = process.geteuid(), st = fs.statSync(d);
    const type = Number(BigInt.asUintN(32, fs.statfsSync(d, { bigint: true }).type));
    need([0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x2fc12fc1, 0xf2f52010].includes(type) &&
      st.uid === uid && !(st.mode & 0o077) && (st.mode & 0o500) === 0o500);
    for (let a = path.dirname(d); ; a = path.dirname(a)) {
      const s = fs.statSync(a);
      need((s.uid === 0 || s.uid === uid) && (!(s.mode & 0o022) || (s.mode & 0o1000)));
      if (a === path.dirname(a)) break;
    }
  }
  return d;
}
function exact(dir, expected) {
  const names = new Set(expected), handle = fs.opendirSync(g.directory(dir));
  try { let e; while ((e = handle.readSync())) need(names.delete(e.name)); } finally { handle.closeSync(); }
  need(!names.size);
}
const mkdir = dir => fs.mkdirSync(dir, { mode: 0o700 });
const write = (file, value) => fs.writeFileSync(file, value, { flag: 'wx', mode: 0o600 });
const casePath = (root, d) => path.join(root, d.split, d.id);
const keyPath = (root, d) => path.join(root, 'keys', d.id + '.json');
function prepare(name) {
  const root = path.resolve(name), parent = privateRoot(path.dirname(root)), leaf = path.basename(root);
  need(/^[a-z0-9][a-z0-9._ -]{0,99}$/i.test(leaf) && !/[ .]$/.test(leaf) &&
    !/^(?:con|prn|aux|nul|(?:com|lpt)\d)(?:\.|$)/i.test(leaf));
  exact(parent, []);
  const rules = protocol(), records = makeCases(), marker = attest(records, rules);
  mkdir(root); privateRoot(root);
  for (const sub of ['development', 'final', 'keys']) mkdir(path.join(root, sub));
  for (const [i, d] of designs.entries()) {
    const dest = casePath(root, d); mkdir(dest);
    write(path.join(dest, 'input.json'), records[i].fixture); write(path.join(dest, 'prompt.txt'), records[i].prompt);
    write(keyPath(root, d), records[i].key);
  }
  write(path.join(root, 'commitment.json'), json(marker)); // Last; never resume a partial pack.
  return verify(root).commitment;
}
function verify(name, archived = null) {
  const root = privateRoot(name), manifest = path.join(root, 'commitment.json');
  exact(root, ['commitment.json', 'keys', 'development', 'final']);
  exact(path.join(root, 'keys'), designs.map(d => d.id + '.json'));
  const paths = [manifest, path.join(root, 'keys')];
  for (const split of ['development', 'final']) {
    const dir = path.join(root, split); paths.push(dir); exact(dir, designs.filter(d => d.split === split).map(d => d.id));
  }
  for (const d of designs) {
    const dest = casePath(root, d); exact(dest, ['input.json', 'prompt.txt']);
    paths.push(dest, path.join(dest, 'input.json'), path.join(dest, 'prompt.txt'), keyPath(root, d));
  }
  if (process.platform === 'win32') g.requirePrivate(...paths);
  const published = read(manifest), commitmentDigest = sha(published);
  need(archived === null || archived === commitmentDigest);
  const records = designs.map(d => ({
    id: d.id, fixture: decode(read(path.join(casePath(root, d), 'input.json'))),
    prompt: decode(read(path.join(casePath(root, d), 'prompt.txt'))), key: decode(read(keyPath(root, d)))
  }));
  return { commitment: attest(records, markerProtocol(commitmentDigest), published), commitmentDigest, records };
}
function grade(args) {
  const [pack, pin, slotId, collection] = args, d = slots.get(slotId);
  const failure = { delivery: null, correctness: null, status: 'grader-error', slotId: d ? slotId : null,
    commitmentDigest: null, fixtureSha256: null, artifactSha256: null };
  try {
    need(args.length === 4 && d && typeof pin === 'string' && pin.length === 64 && /^[0-9a-f]+$/.test(pin));
    const { commitment, commitmentDigest, records } = verify(pack, pin), i = designs.indexOf(d);
    Object.assign(failure, { commitmentDigest, fixtureSha256: commitment.cases[i].fixtureSha256 });
    const expected = slotId.replaceAll(':', '_'), root = path.resolve(collection);
    need(path.basename(root) === expected && disjoint(path.resolve(pack), root));
    privateRoot(root); need(path.basename(fs.realpathSync.native(root)) === expected);
    const stagedInput = path.join(root, 'input.json');
    if (fs.lstatSync(stagedInput, { throwIfNoEntry: false })) {
      if (process.platform === 'win32') g.requirePrivate(stagedInput);
      need(sha(read(stagedInput)) === failure.fixtureSha256);
    }
    return { ...failure, ...gradeFile(root, d.task.file, JSON.parse(records[i].key)) };
  } catch { return failure; }
}
export function run([cmd, ...args]) {
  if (cmd === 'grade') return grade(args);
  try {
    if (args.length === 1 && cmd === 'prepare') return prepare(args[0]);
    if (args.length === 1 && cmd === 'verify') return verify(args[0]).commitment;
  } catch { /* Do not disclose private contents, paths or OS diagnostics. */ }
  throw new Error('Invalid follow-up pack or command');
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = run(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.status === 'grader-error') process.exitCode = 1;
  } catch { console.log(JSON.stringify({ status: 'invalid' })); process.exitCode = 1; }
}
