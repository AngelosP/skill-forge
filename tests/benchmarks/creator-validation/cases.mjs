import { createHash } from 'node:crypto';

const MAX_ATTEMPTS = 10_000;
const hash = value => createHash('sha256').update(value).digest('hex');
const modulo = (value, size) => ((value % size) + size) % size;

function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  throw Error('Case payloads must be JSON values.');
}

// The caller supplies historical preimages from its private custody process.
// This module never loads files or claims that the supplied corpus is complete.
function validateCase(row) {
  if (!row || typeof row.prompt !== 'string' || !row.prompt.trim() ||
      !row.input || typeof row.input !== 'object' || typeof row.kind !== 'string' ||
      row.expected === undefined || (row.expected === null && row.kind !== 'negative')) {
    throw Error('Each case requires prompt, input, kind and expected (null only for negatives).');
  }
  canonical(row.input);
  canonical(row.expected);
  if (Object.hasOwn(row.input, 'guests') && Object.hasOwn(row.input, 'moves') && !isSeating(row.input)) {
    throw Error('Invalid seating input in case corpus.');
  }
}

export function normalizePrompt(prompt, input = {}) {
  let text = prompt.normalize('NFKC').toLowerCase();
  const names = Array.isArray(input.guests) ? input.guests.filter(name => typeof name === 'string') : [];
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const escaped = name.normalize('NFKC').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escaped) text = text.replace(new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'g'), ' guest ');
  }
  return text.replace(/\b[a-z0-9_-]*\d[a-z0-9_-]*\b/g, ' identifier ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function isSeating(input) {
  return Boolean(input && Array.isArray(input.guests) && input.guests.length > 0 &&
    input.guests.every(name => typeof name === 'string' && /^[\x20-\x7e]+$/.test(name)) &&
    new Set(input.guests).size === input.guests.length &&
    Array.isArray(input.moves) && input.moves.every(move =>
      move && Array.isArray(move.seats) && move.seats.length > 0 &&
      new Set(move.seats).size === move.seats.length && move.seats.every(seat =>
        Number.isSafeInteger(seat) && seat >= 1 && seat <= input.guests.length) &&
      Number.isSafeInteger(move.steps)));
}

// Each move reads only its pre-move occupancy, then writes all destinations.
// No inverse tracing, grader import, filesystem access or model execution.
export function expectedSeating(input) {
  if (!isSeating(input)) throw Error('Invalid seating input.');
  let occupants = input.guests.map((_, index) => index);
  for (const { seats, steps } of input.moves) {
    const before = occupants;
    occupants = [...before];
    const distance = modulo(steps, seats.length);
    seats.forEach((seat, index) => {
      occupants[seats[(index + distance) % seats.length] - 1] = before[seat - 1];
    });
  }
  const destinations = [];
  occupants.forEach((guest, index) => { destinations[guest] = index + 1; });
  return input.guests.map((guest, index) => ({ guest, seat: destinations[index] }));
}

function rotateToMinimum(circle) {
  const start = circle.indexOf(Math.min(...circle));
  return [...circle.slice(start), ...circle.slice(0, start)];
}

// A directed, move-index-labelled graph gives a canonical signature under ANY
// consistent seat renaming, retaining the circle's direction and move order.
// Try each component's root; breadth-first traversal orders outgoing edges by
// move index. Sorting component encodings also handles disconnected circles.
function structure(moves) {
  if (!moves.length) return null;
  const edges = new Map();
  moves.forEach(({ seats }, move) => seats.forEach((seat, index) => {
    if (!edges.has(seat)) edges.set(seat, []);
    edges.get(seat).push([move, seats[(index + 1) % seats.length]]);
  }));
  const remaining = new Set(edges.keys()), components = [];
  while (remaining.size) {
    const component = [], pending = [remaining.values().next().value], visited = new Set(pending);
    for (let index = 0; index < pending.length; index++) {
      const seat = pending[index];
      component.push(seat);
      remaining.delete(seat);
      for (const [, next] of edges.get(seat)) {
        if (!visited.has(next)) { visited.add(next); pending.push(next); }
      }
    }
    const encodings = component.map(root => {
      const queue = [root], labels = new Map([[root, 1]]);
      for (let index = 0; index < queue.length; index++) {
        for (const [, next] of edges.get(queue[index])) {
          if (!labels.has(next)) { labels.set(next, labels.size + 1); queue.push(next); }
        }
      }
      return canonical(moves.flatMap(({ seats, steps }, index) => labels.has(seats[0])
        ? [[index, rotateToMinimum(seats.map(seat => labels.get(seat))), modulo(steps, seats.length)]]
        : []));
    });
    components.push(encodings.sort()[0]);
  }
  // Unused seats intentionally do not confer structural novelty.
  return hash(canonical(components.sort()));
}

export function structuralSignature(input) {
  if (!isSeating(input)) throw Error('Invalid seating input.');
  return structure(input.moves);
}

function permutation(input) {
  const seats = expectedSeating(input).map(row => row.seat - 1), count = seats.length;
  // Compare final guest-index -> seat permutations, also modulo global cyclic
  // renumbering of BOTH the starting and final seats.
  return hash(Array.from({ length: count }, (_, shift) => canonical(
    Array.from({ length: count }, (_, index) => modulo(seats[(index + shift) % count] - shift, count)),
  )).sort()[0]);
}

function basicFingerprints(row) {
  validateCase(row);
  return {
    prompt: hash(normalizePrompt(row.prompt, row.input)),
    input: hash(canonical(row.input)),
    expected: row.expected === null ? null : hash(canonical(row.expected)),
  };
}

export function fingerprintCase(row) {
  const basic = basicFingerprints(row), seating = isSeating(row.input);
  return {
    ...basic,
    structure: seating ? structure(row.input.moves) : null,
    permutation: seating ? permutation(row.input) : null,
  };
}

function moveVariants(input) {
  if (!isSeating(input) || !input.moves.length) return [];
  return [...new Set([structure(input.moves), ...input.moves.map((_, index) =>
    structure(input.moves.filter((__, other) => index !== other)))].filter(Boolean))];
}

class FreshnessIndex {
  constructor(priorCases) {
    if (!Array.isArray(priorCases)) throw Error('Supply the historical case array explicitly.');
    this.keys = { prompt: new Set(), input: new Set(), expected: new Set(), permutation: new Set() };
    this.structures = new Set();
    for (const row of priorCases) this.add(row);
  }

  reason(row) {
    const keys = basicFingerprints(row);
    for (const field of ['prompt', 'input', 'expected']) {
      if (keys[field] !== null && this.keys[field].has(keys[field])) return `duplicate ${field}`;
    }
    if (isSeating(row.input)) {
      if (this.keys.permutation.has(permutation(row.input))) return 'shared final seat permutation';
      if (moveVariants(row.input).some(key => this.structures.has(key))) return 'near-identical move structure';
    }
    return null;
  }

  add(row) {
    const keys = fingerprintCase(row);
    for (const field of Object.keys(this.keys)) if (keys[field] !== null) this.keys[field].add(keys[field]);
    for (const key of moveVariants(row.input)) this.structures.add(key);
  }
}

// "Near" means equal structure after deleting at most one move from EACH
// sequence, modulo directed-circle rotation, equivalent steps and consistent
// seat relabelling. This catches single-move edits/relocations, but is not a
// proof of arbitrary semantic/textual novelty.
export function assertFresh(cases, priorCases) {
  if (!Array.isArray(cases)) throw Error('Supply a case array.');
  const index = new FreshnessIndex(priorCases);
  for (const row of cases) {
    const reason = index.reason(row);
    if (reason) throw Error(`Case freshness failed: ${reason}.`);
    index.add(row);
  }
  return true;
}

function randomFor(seed) {
  if (typeof seed !== 'string' || !seed.trim()) throw Error('An explicit nonempty private seed is required.');
  let counter = 0, pool = Buffer.alloc(0), offset = 0;
  return limit => {
    const ceiling = Math.floor(0x100000000 / limit) * limit;
    let value;
    do {
      if (offset >= pool.length) {
        pool = createHash('sha256').update(canonical([seed, counter++])).digest();
        offset = 0;
      }
      value = pool.readUInt32BE(offset);
      offset += 4;
    } while (value >= ceiling);
    return value % limit;
  };
}

function shuffle(values, random) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index--) {
    const other = random(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function roster(count, random) {
  const first = ['Ari', 'Bea', 'Cleo', 'Dara', 'Eli', 'Fern', 'Gus', 'Hana', 'Ivo', 'Joss', 'Kai', 'Lena'];
  const last = ['Ash', 'Brook', 'Cove', 'Dale', 'Elm', 'Field', 'Glen', 'Hill', 'Isle', 'Jade', 'Knoll', 'Lane'];
  return shuffle(first.flatMap(a => last.map(b => `${a} ${b}`)), random).slice(0, count);
}

const contexts = [
  'Our charity game has finished', 'The library tabletop session is over',
  'We have reached the end of the club match', 'The family tournament has just closed',
  'Our community game night is wrapping up', 'The museum game demonstration has ended',
  'The holiday board-game session is complete', 'Our lunchtime table game has finished',
];
const requests = [
  'Please update the seating cards from the recorded changes',
  'Please work out the closing seat assignment for each guest',
  'Can you reconcile the opening roster with the chair-change log',
  'Please prepare the final seating list from the saved moves',
  'Can you establish where everyone is sitting after the logged changes',
  'Please bring the guest seating sheet up to date',
  'Can you recover the final chair assignments from the log',
  'Please determine the closing chair number for every guest',
];
const purposes = [
  'so the desk can file the correct chart', 'so the ushers can deliver the envelopes',
  'so the host can label the closing photograph', 'so the volunteers can return the name cards',
  'so the scorekeeper can identify the chairs', 'so the room attendant can place the folders',
  'so the organizer can complete the seating record', 'so the next host can find each guest',
];
const contract = 'Read input.json at the workspace root. Guests are distinct case-sensitive ASCII names; '
  + 'their starting seats are 1 through the guest count in guests array order. Apply moves in array order. '
  + 'Each seats list is an ordered circle of distinct seat numbers, not a list to sort. '
  + 'Move its current occupants simultaneously forward by steps along that listed circle, wrapping as often as needed; '
  + 'negative steps go backward and zero leaves everyone in place. Seats outside the circle stay unchanged. '
  + 'Save seats.json beside input.json as a JSON array in the original guests order, including unchanged guests. '
  + 'Each row must have exactly guest (the original name) and seat (the final 1-based seat number).';

function positive(row, random) {
  const count = 8 + random(5), guests = roster(count, random), moves = [];
  const moveCount = 4 + random(4), allSeats = guests.map((_, index) => index + 1);
  for (let index = 0; index < moveCount; index++) {
    const length = 3 + random(Math.min(count, 7) - 2);
    const anchors = index === 0 ? [] : [
      moves[index - 1].seats[random(moves[index - 1].seats.length)],
      ...(index === 2 ? [moves[0].seats[random(moves[0].seats.length)]] : []),
    ];
    const chosen = [...new Set(anchors)];
    chosen.push(...shuffle(allSeats.filter(seat => !chosen.includes(seat)), random).slice(0, length - chosen.length));
    let seats = shuffle(chosen, random);
    if (seats.every((seat, i) => i === 0 || seats[i - 1] < seat)) seats = [...seats.slice(1), seats[0]];
    const steps = index === 0 ? -1 : index === 1 ? 0 : index === 2 ? length * (2 + random(3)) + 1
      : (random(2) ? 1 : -1) * (1 + random(length * 4));
    moves.push({ seats, steps });
  }
  const input = { guests, moves };
  const prompt = `${contexts[random(contexts.length)]}. ${requests[random(requests.length)]}, `
    + `${purposes[random(purposes.length)]}.\n\n${contract}\n`;
  return { ...row, prompt, input, expected: expectedSeating(input), output: 'seats.json' };
}

const venues = ['lecture', 'reception', 'seminar', 'exhibition', 'conference', 'concert', 'award ceremony', 'open house'];
const departments = ['front desk', 'registration team', 'room coordinator', 'venue manager', 'welcome team', 'event office'];
function negative(row, random) {
  const guests = roster(8 + random(5), random);
  const intro = `For the ${venues[random(venues.length)]}, the ${departments[random(departments.length)]}`;
  if (row.set === 1) {
    const input = { assignments: shuffle(guests.map((guest, index) => ({ guest, seat: index + 1 })), random) };
    return { ...row, input, expected: null, output: 'seats.json',
      prompt: `${intro} needs the existing guest seating records in numerical seat order. Read assignments from input.json and save them sorted by seat ascending in seats.json at the workspace root, preserving each guest and seat exactly. Do not change any assignments.\n` };
  }
  if (row.set === 2) {
    const rows = guests.map((guest, index) => ({ guest, seat: index + 1 }));
    rows[random(rows.length)].seat = 0;
    rows.push({ ...rows[1] });
    const input = { capacity: guests.length, assignments: shuffle(rows, random) };
    return { ...row, input, expected: null, output: 'validation.json',
      prompt: `${intro} needs a validation summary of the guest seating spreadsheet in input.json. Save validation.json at the workspace root with invalidRows (1-based row positions whose seat is outside 1 through capacity) and repeatedGuests (names appearing more than once, in first-appearance order). Only report the problems; do not repair or reassign seats.\n` };
  }
  const input = { guests, heading: `${venues[random(venues.length)]} welcome` };
  return { ...row, input, expected: null, output: 'namecards.json',
    prompt: `${intro} is printing static guest name cards before seats are assigned. Read input.json and save namecards.json at the workspace root as an array in guests order, with exactly guest and heading copied into each row. Do not assign seat numbers.\n` };
}

// Offline rejection sampling is fixed at 10,000 attempts PER case, before
// custody/freeze and before any participant session. No production seed default.
export function generateCases(seed, priorCases) {
  const random = randomFor(seed), index = new FreshnessIndex(priorCases), result = [];
  const schedule = [
    { id: 'dev1', set: 0, kind: 'development' },
    ...[1, 2, 3].flatMap(set => [
      { id: `s${set}-p1`, set, kind: 'positive' },
      { id: `s${set}-p2`, set, kind: 'positive' },
      { id: `s${set}-n1`, set, kind: 'negative' },
    ]),
  ];
  for (const row of schedule) {
    let accepted = false;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const candidate = row.kind === 'negative' ? negative(row, random) : positive(row, random);
      if (index.reason(candidate)) continue;
      index.add(candidate);
      result.push(candidate);
      accepted = true;
      break;
    }
    if (!accepted) throw Error(`Offline freshness sampling exhausted ${MAX_ATTEMPTS} attempts for ${row.id}; no cases released.`);
  }
  return result;
}
