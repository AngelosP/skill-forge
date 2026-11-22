import { randomBytes, randomInt } from 'node:crypto';
import { oracle } from '../cases.mjs';
import { publicPin, sealedPack } from '../confirmation/pack.mjs';
export { grade } from '../cases.mjs';
export { assertFresh } from '../confirmation/pack.mjs';

const version = 'seat-routing-exact-rule-v1';
const arms = { I: 'intent-first', E: 'exact-rule', A: 'anthropic-frozen' };
// Each move is [signed steps, ...circle in directed order]. Seat labels are dealt at seal time.
// Every scored case has a negative step whose sign changes the result; some exceed the circle size.
const plans = {
  p1: ['IEA', "TAG's quiz night just wrapped up. Could you work out where everybody ended up so the scorer can match answer sheets to chairs?",
    [[1, 2, 5, 7], [-1, 3, 8, 6, 1, 4], [2, 7, 1, 5]]],
  p2: ['EAI', "The caterer wants to bring dessert to the right chairs at TAG's table. What's the final seating after tonight's shuffles?",
    [[-2, 1, 6, 3, 8, 5], [1, 4, 2, 7], [-1, 6, 5, 2]]],
  p3: ['AIE', "TAG's book club swapped chairs a few times during the discussion. Please write up where each member is sitting now.",
    [[3, 5, 1, 8, 4], [-1, 2, 7, 3], [1, 8, 6, 2, 5]]],
  p4: ['AEI', "We're printing name cards for the second half of TAG's dinner. I need the seat everyone finished the first half in.",
    [[-7, 4, 1, 6, 2, 8], [2, 3, 5, 7]]],
  p5: ['IAE', "TAG's chess club rotated boards all evening. Can you give me each player's last chair so I can collect the clocks?",
    [[1, 1, 2, 3, 4, 5, 6, 7, 8], [-3, 2, 4, 6, 8], [5, 1, 3, 5, 7]]],
  p6: ['EIA', "The photographer at TAG's reunion needs a seating map for the group photo. Where did everyone land after the moves?",
    [[-1, 7, 3, 5], [1, 5, 2], [-2, 8, 4, 1, 6, 2]]],
  p7: ['AEI', "TAG's workshop table changed places between exercises. Please put together the final chair list for the facilitator.",
    [[-11, 3, 6, 1, 7], [4, 2, 8, 5, 4, 6, 1], [-1, 1, 2]]],
  p8: ['IEA', "We're resetting the room after TAG's tasting session. I need to know who is in which chair now so the glasses go back correctly.",
    [[2, 6, 3, 8, 1], [-3, 4, 7, 2, 5, 1], [-1, 8, 6, 3]]],
  dev1: ['', "TAG kept the turn log from our warm-up round. Could you produce the closing chair list?",
    [[-1, 2, 5, 3], [2, 4, 6, 1, 3], [1, 1, 2]]],
};
const contract = 'In the workspace-root input.json, guests gives starting chairs from 1 up. Take moves in log order. For each, everyone on its seats circle shifts together by steps in the listed order, wrapping around (negative goes backward); other chairs stay put. Save seats.json next to input.json as an array in the original guests order, including anyone who stayed put. Each entry has just guest (the exact tag) and seat (the final chair number).';
// The same explicit request in every arm takes automatic selection out of this comparison.
const invoke = 'Use the seat-rotation skill.';

export function schedule() {
  return Object.entries(plans).map(([id, [order]]) => ({
    id, kind: id === 'dev1' ? 'dev-positive' : 'positive', output: 'seats.json', order: [...order].map(c => arms[c]),
  }));
}

export const movesOf = id => plans[id][2].map(([steps, ...seats]) => ({ seats, steps }));
const chairs = id => Array.from({ length: id === 'dev1' ? 6 : 8 }, (_, i) => i + 1);
const json = value => JSON.stringify(value) + '\n';
function parts({ id }, guests, labels, editMoves = moves => moves) {
  const moves = movesOf(id).map(({ seats, steps }) => ({ seats: seats.map(s => labels[s - 1]), steps }));
  const input = { guests, moves: editMoves(moves, guests.length) };
  return [`${plans[id][1].replace('TAG', guests[0])} ${invoke}\n\n${contract}\n`, json(input), json(oracle(input))];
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
