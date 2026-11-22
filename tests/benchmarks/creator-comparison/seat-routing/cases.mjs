import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { nativeGuards as guard } from '../claude-native.mjs';

// One fresh, automatic-routing session per listed offering, no retries. Stage ONLY
// prompt.txt and input.json, identically across arms. Never stage a case directory.
// Tuple: ID, offering order, guest count, [signed steps, ...circle]s, request.
const designs = [
  ['p1', 'ONA', 8, [[1, 1, 5, 3, 7], [-5, 2, 8, 4, 6]],
    'The ushers have the original place cards for dinner booking @. Where should they put each card now that the guests have changed chairs?'],
  ['p2', 'NAO', 7, [[2, 1, 6, 3], [1, 7, 2], [-2, 1, 6, 3]],
    'We tracked the actors’ chair changes during recording @. The sound editor needs to know whose voice ended up at which numbered mic for the last take.'],
  ['p3', 'AON', 6, [[12, 2, 6, 4, 1], [-6, 5, 2, 3], [0, 6, 2]],
    'I’m closing out auction @. Can you reconcile the bidders’ starting places with the change slips so I can file their closing seat assignments?'],
  ['p4', 'ANO', 9, [[1, 2, 8, 4], [1, 8, 5, 6, 9], [-1, 5, 7, 1, 3]],
    'At workshop @ our panelists switched stools between demos. Give the camera crew the final stool number for each panelist before we photograph the group.'],
  ['p5', 'NOA', 11, [[-13, 1, 10, 4, 11, 2, 9, 6, 3, 8, 5, 7], [1, 11, 1, 10]],
    'For rehearsal @, the librarian has to put each player’s music folder on the chair they’ll occupy after the seating changes. Make her delivery list.'],
  ['p6', 'OAN', 10, [[-3, 10], [3, 2, 10, 5, 3], [1, 2, 9]],
    'The café is sending out the last course for tasting @. Where should the servers take each taster’s dessert after the seating changes?'],
  ['n1', 'ON', 5, [],
    'The place-card printer for booking @ received a guest list with repeats in input.json. Save the repeated names as a JSON array of strings, once each in first-appearance order, in reprints.json at the workspace root.'],
  ['n2', 'NO', 9, [[1, 8, 4, 2], [-3, 1, 4, 6, 8]],
    'For setup ticket @ I need numbered stickers for the chairs mentioned on the change slips in input.json. Save just those seat numbers, once each in ascending order, as a JSON array in seats.json at the workspace root.'],
  ['dev1', '', 5, [[1, 4, 1, 5, 2], [1, 1, 2]],
    'The director wants the closing tableau for scene @ reconstructed from the chair-change log. Which numbered chair should each performer be in when the lights go down?'],
];
const arms = { O: 'skillforge-old', N: 'skillforge-new', A: 'anthropic-frozen' };
const contract = ' The starting roster and moves are in input.json at the workspace root. Write seats.json beside it: a JSON array in original guest-list order, including everyone, with exactly "guest" (name) and "seat" (final 1-based number) per entry.';
const files = ['prompt.txt', 'input.json', 'expected.json'];
const sha = data => createHash('sha256').update(data).digest('hex');
const json = value => JSON.stringify(value) + '\n';
const negative = id => id.startsWith('n');

// Trace each final chair backwards to its source. No forward occupancy simulation.
export function oracle({ guests, moves }) {
  const result = [];
  for (let seat = 1; seat <= guests.length; seat++) {
    const source = moves.reduceRight((s, { seats, steps }) => {
      const i = seats.indexOf(s), n = seats.length;
      return i < 0 ? s : seats[(i + n - steps % n) % n];
    }, seat);
    result[source - 1] = { guest: guests[source - 1], seat };
  }
  return result;
}

function render([id, , count, rings, goal]) {
  const first = 'Ravi Esme June Omar Kira Ada Luz Milo Teo Noor Pia Anya Hugo Kit Vera'.split(' ');
  const last = 'Yu Vale Lind Bell Oaks Moss Park Reed Lake Shah Ford Li Clay Finch'.split(' ');
  const guests = Array.from({ length: count }, () => first.splice(randomInt(first.length), 1)[0] + ' ' + last[randomInt(last.length)]);
  if (id === 'p5') guests[8] = guests[2].toLowerCase(); // distinct roster entries, even under a case-only difference
  const offset = randomInt(count), sign = randomInt(2) ? 1 : -1;
  const moves = rings.map(([steps, ...ring]) => ({ steps, seats: ring.map(s => 1 + (count + offset + sign * (s - 1)) % count) }));
  const input = id === 'n1' ? { guests: [...guests, guests[2], guests[0]] } : { guests, moves };
  const prompt = goal.replace('@', randomBytes(8).toString('hex')) + (negative(id) ? '' : contract);
  return [prompt + '\n', json(input), json(negative(id) ? null : oracle(input))];
}

export function schedule() {
  return designs.map(([id, order]) => ({
    id, kind: negative(id) ? 'negative' : id === 'dev1' ? 'dev-positive' : 'positive',
    output: id === 'n1' ? 'reprints.json' : 'seats.json', order: [...order].map(c => arms[c]),
  }));
}

function manifest(load) {
  return { version: 'seat-routing-v1', cases: schedule().map((row, i) => {
    const [prompt, input, key] = load(designs[i]);
    return { ...row, promptSha256: sha(prompt), inputSha256: sha(input), keySha256: sha(key) };
  }) };
}

function privateDir(root) {
  const d = guard.directory(root);
  guard.privateLocation(d);
  if (process.platform === 'win32') guard.requirePrivate(d);
  else {
    const s = fs.lstatSync(d);
    if (s.uid !== process.getuid() || (s.mode & 0o077)) throw Error('operator-private directory required');
  }
  return d;
}

// Accept an empty private ROOT or exclusively create it under an existing private parent.
// Pin stdout outside ROOT before authoring. Never resume or delete a partial pack.
export function prepare(root) {
  try { guard.directory(root); } catch (e) {
    if (e.code !== 'ENOENT' || path.basename(root).startsWith('.')) throw e;
    privateDir(path.dirname(root));
    fs.mkdirSync(root, { mode: 0o700 });
  }
  const d = privateDir(root);
  if (fs.readdirSync(d).length) throw Error('empty private root required');
  const pin = manifest(spec => {
    const dir = path.join(d, spec[0]);
    fs.mkdirSync(dir, { mode: 0o700 });
    const data = render(spec);
    files.forEach((name, i) => fs.writeFileSync(path.join(dir, name), data[i], { flag: 'wx', mode: 0o600 }));
    return data;
  });
  verify(d, pin);
  return pin;
}

export function verify(root, pin) {
  const d = privateDir(root);
  const names = (dir, wanted) => {
    if (!equal(fs.readdirSync(dir).sort(), [...wanted].sort())) throw Error('unexpected pack entries');
  };
  names(d, designs.map(([id]) => id));
  const actual = manifest(([id]) => {
    const dir = guard.directory(path.join(d, id));
    names(dir, files);
    return files.map(name => guard.bytes(path.join(dir, name), 65536));
  });
  if (!equal(actual, pin)) throw Error('sealed manifest mismatch');
  return true;
}

// After verify: pass the pinned row, raw expected.json, and raw workspace-root output
// (null if absent). Selection comes from the host, never from the artifact or key.
export function grade(row, key, output) {
  if (sha(key) !== row.keySha256) throw Error('sealed key mismatch');
  if (row.kind === 'negative') return null;
  let expected;
  try { expected = JSON.parse(key); } catch { throw Error('invalid sealed key'); }
  if (!Array.isArray(expected)) throw Error('invalid positive key');
  if (!(typeof output === 'string' || Buffer.isBuffer(output))) return false;
  try { return equal(expected, JSON.parse(output.toString().replace(/^\uFEFF/, ''))); } catch { return false; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== 'prepare') throw Error();
    console.log(JSON.stringify(prepare(process.argv[3])));
  } catch {
    console.error('Not prepared. Usage: node cases.mjs prepare NEW_PRIVATE_ROOT (absolute, empty, operator-private, outside git).');
    process.exitCode = 1;
  }
}
