import { randomBytes, randomInt } from 'node:crypto';
import { oracle } from '../cases.mjs';
import { sealedPack } from '../confirmation/pack.mjs';
export { grade } from '../cases.mjs'; // Artifact correctness only; automatic selection needs host evidence.
export { assertFresh } from '../confirmation/pack.mjs';

const version = 'seat-routing-description-v1';
// S and D share one body byte-for-byte; only the frontmatter description differs.
const arms = { S: 'skillforge-description', D: 'anthropic-description', A: 'anthropic-frozen' };
// Each move is [signed steps, ...circle in directed order]. Seat labels are dealt at seal time.
const plans = {
  p1: ['SDA', "TAG's poker night moved people around between hands. Can you sort out where everybody is sitting at the end?",
    [[1, 4, 8, 2], [-1, 6, 1, 5, 3], [2, 2, 7, 4, 6]]],
  p2: ['DAS', "I'm labelling the cushions after TAG's board game marathon. Who ended up in which chair once all the turns were played?",
    [[-2, 3, 5, 8, 1, 7], [1, 6, 2, 4]]],
  p3: ['ASD', "TAG's dinner party had a couple of musical-chairs rounds. Could you turn the log into a final seating list?",
    [[3, 8, 2, 6, 4, 1], [-1, 5, 7, 3], [1, 1, 6, 8]]],
  p4: ['ADS', "Our team offsite had people rotating seats around TAG's table every session. I need the closing seat for each person.",
    [[-5, 2, 3, 6, 7], [2, 8, 1, 4, 5, 2], [-1, 7, 6, 1]]],
  p5: ['SAD', "TAG's mahjong group shuffled seats at each wind change. Please work out the last seat for each player.",
    [[1, 5, 4, 3, 2, 1], [1, 8, 7, 6], [-2, 3, 8, 5, 1]]],
  p6: ['DSA', "We're writing up the minutes for TAG's committee meeting and need to record where everyone was seated when it closed.",
    [[-1, 1, 3, 5, 7], [4, 2, 4, 6, 8, 1], [1, 7, 2]]],
  p7: ['ASD', "TAG's escape-room team swapped stations a few times. Can you produce the final station-by-chair list for the debrief?",
    [[9, 6, 2, 8, 3], [-3, 1, 4, 7, 5, 6], [1, 3, 2]]],
  p8: ['SDA', "The banquet hall wants TAG's table plan as it stood at the end of the evening, after the seat swaps.",
    [[-1, 8, 4, 2], [2, 5, 1, 7, 3, 6], [-6, 2, 6, 4, 8, 1]]],
  dev1: ['', "TAG noted every seat move during the practice round. What's the final seating?",
    [[1, 6, 3, 1], [-1, 2, 4, 5], [2, 1, 5, 6, 3]]],
  n1: ['SD', "Before we start TAG's game, which guests are never part of any move circle in input.json? Put their tags in unmoved.json in roster order.",
    [[1, 2, 5, 7], [-1, 7, 4, 2]]],
  n2: ['DS', "For TAG's planning sheet, write the size of each move's seat circle from input.json to sizes.json, in log order.",
    [[2, 3, 6, 8, 1], [-1, 4, 5], [1, 7, 2, 6, 3]]],
};
const outputs = { n1: 'unmoved.json', n2: 'sizes.json' };
const contract = 'In the workspace-root input.json, guests gives starting chairs from 1 up. Take moves in log order. For each, everyone on its seats circle shifts together by steps in the listed order, wrapping around (negative goes backward); other chairs stay put. Save seats.json next to input.json as an array in the original guests order, including anyone who stayed put. Each entry has just guest (the exact tag) and seat (the final chair number).';

export function schedule() {
  return Object.entries(plans).map(([id, [order]]) => ({
    id, kind: id === 'dev1' ? 'dev-positive' : id.startsWith('n') ? 'negative' : 'positive',
    output: outputs[id] ?? 'seats.json', order: [...order].map(c => arms[c]),
  }));
}

const chairs = id => Array.from({ length: id === 'dev1' ? 6 : 8 }, (_, i) => i + 1);
const json = value => JSON.stringify(value) + '\n';
function parts({ id, kind }, guests, labels) {
  const [, request, circles] = plans[id], scored = kind !== 'negative';
  const moves = circles.map(([steps, ...ring]) => ({ seats: ring.map(s => labels[s - 1]), steps }));
  const input = { guests, moves };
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

// Public text check without a private draw: a dummy roster and identity chair numbering.
export const designPrompts = () => schedule().map(row => {
  const labels = chairs(row.id);
  return parts(row, labels.map(s => `G${s}`), labels)[0];
});
