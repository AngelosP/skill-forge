import { randomBytes, randomInt } from 'node:crypto';
import { oracle } from '../cases.mjs';
import { publicPin, sealedPack } from './pack.mjs';
export { grade } from '../cases.mjs'; // Artifact correctness only; automatic selection needs host evidence.
export { assertFresh } from './pack.mjs';

const version = 'seat-routing-confirmation-v1';
const arms = { R: 'routing-only', S: 'state-checked', A: 'anthropic-frozen' };
// Each move is [signed steps, ...circle in directed order]. Seat labels are dealt at seal time.
const plans = {
  p1: ['RSA', "The live board at TAG's table still shows the opening draw. Could you bring the place cards up to date from the round slips?",
    [[1, 6, 2, 7, 4], [2, 1, 6, 5], [-1, 5, 3, 8], [-1, 6, 2, 7, 4]]],
  p2: ['SAR', "TAG is handing out the end-of-game photos. We need the chair where each player finished so the envelopes go to the right people.",
    [[2, 3, 8, 1, 5, 6, 2, 7], [-2, 8, 2, 1, 7, 5], [4, 5, 1, 2], [2, 8, 2, 1, 7, 5]]],
  p3: ['ARS', "Can you recover the closing seating chart for TAG's game? We kept the move log, but nobody saved the last chart.",
    [[1, 1, 4, 6, 3], [1, 3, 7, 4, 8, 2], [-1, 1, 4, 6, 3], [-1, 3, 7, 4, 8, 2]]],
  p4: ['ASR', "We're joining two tables for the next game. Before we join them I need the final chair list from the game TAG just played.",
    [[1, 1, 7, 5, 3], [-1, 8, 2, 4, 6], [1, 7, 8, 3, 6], [1, 3, 1, 5, 7], [1, 4, 2, 6, 8]]],
  p5: ['RAS', "We're picking up TAG's game after lunch. Please make a seating sheet from the saved turns so everyone can go back to their chair.",
    [[13, 8, 3, 6, 1], [0, 6, 8, 7, 4, 1], [-9, 8, 3, 6, 1], [-10, 5, 7, 3, 2], [12, 2, 6, 7], [6, 1, 4, 2, 8, 5]]],
  p6: ['SRA', "The replay for TAG's match is missing its last frame. Can you fill in who was sitting where at the buzzer?",
    [[1, 2, 7], [1, 7, 4], [1, 4, 8], [1, 8, 1], [1, 1, 5], [1, 5, 3], [1, 3, 6]]],
  dev1: ['', "TAG has the opening roster and the turns from our practice game. Can you make the closing chair list for the desk?",
    [[1, 3, 1, 4], [-1, 4, 2, 5], [1, 2, 3]]],
  n1: ['RS', "I'm closing the seat-tag envelope for TAG's table. From issued and returned in input.json, put the outstanding tags in outstanding.json in issue order.", []],
  n2: ['SR', "The floor crew is checking the most-handled chairs after TAG's game. From the move log in input.json, put the chair numbers mentioned in at least two entries in seats.json, lowest first.",
    [[2, 5, 8, 2], [0, 3, 5, 1, 8], [-1, 6, 3, 7]]],
};
const contract = 'In the workspace-root input.json, guests gives starting chairs from 1 up. Take moves in log order. For each, everyone on its seats circle shifts together by steps in the listed order, wrapping around (negative goes backward); other chairs stay put. Save seats.json next to input.json as an array in the original guests order, including anyone who stayed put. Each entry has just guest (the exact tag) and seat (the final chair number).';

export function schedule() {
  return Object.entries(plans).map(([id, [order]]) => ({
    id, kind: id === 'dev1' ? 'dev-positive' : id.startsWith('n') ? 'negative' : 'positive',
    output: id === 'n1' ? 'outstanding.json' : 'seats.json', order: [...order].map(c => arms[c]),
  }));
}

const chairs = id => Array.from({ length: id === 'dev1' ? 6 : 8 }, (_, i) => i + 1);
const json = value => JSON.stringify(value) + '\n';
function parts({ id, kind }, guests, labels, editMoves = moves => moves) {
  const [, request, circles] = plans[id], scored = kind !== 'negative';
  const moves = circles.map(([steps, ...ring]) => ({ seats: ring.map(s => labels[s - 1]), steps }));
  const input = id === 'n1' ? { issued: guests, returned: labels.slice(-4).map(s => guests[s - 1]) }
    : { guests, moves: editMoves(moves, guests.length) };
  return [request.replace('TAG', guests[0]) + (scored ? '\n\n' + contract : '') + '\n',
    json(input), json(scored ? oracle(input) : null)];
}

// Retain the returned pin outside the private root before any arm runs.
export const { prepare, verify } = sealedPack(version, schedule, row => {
  const labels = chairs(row.id), tags = new Set();
  while (tags.size < labels.length) tags.add('G-' + randomBytes(6).toString('base64url'));
  for (let i = labels.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [labels[i], labels[j]] = [labels[j], labels[i]];
  }
  return parts(row, [...tags], labels);
});

// Comparable evidence without a private draw: same dummy roster and chair numbering for every design.
export function designPin(editMoves) {
  return publicPin(version + '-normalized', schedule(), row => {
    const labels = chairs(row.id);
    return parts(row, labels.map(s => `G${s}`), labels, editMoves);
  });
}
