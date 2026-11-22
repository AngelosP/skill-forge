import { randomBytes, randomInt } from 'node:crypto';
import { oracle } from '../cases.mjs';
import { sealedPack } from '../confirmation/pack.mjs';
export { grade } from '../cases.mjs'; // Artifact correctness only; automatic selection needs host evidence.
export { assertFresh } from '../confirmation/pack.mjs';

const version = 'seat-routing-cues-v1';
// All three arms share one body byte-for-byte; only the frontmatter description differs.
const arms = { S: 'skillforge-description', C: 'cue-description', D: 'anthropic-description' };
// Near misses run first, and S runs last in each case, so an S halt cannot hide another arm's result.
// Each move is [signed steps, ...circle in directed order]. Seat labels are dealt at seal time.
const plans = {
  dev1: ['', "TAG kept a log of the seat changes at last night's quiz. Who is sitting where now?",
    [[-1, 4, 2, 6], [2, 1, 3, 5, 6]]],
  n1: ['CDS', "TAG wants to know which move in input.json involves the most chairs. Write its position in the log (counting from 1) to largest.json as a single number.",
    [[1, 3, 7, 2], [-2, 5, 1, 8, 4, 6], [1, 2, 4]]],
  n2: ['DCS', "Check input.json for TAG: list every chair number that appears in more than one move, ascending, in repeats.json.",
    [[2, 1, 6, 3, 8], [-1, 6, 2, 5], [1, 4, 3, 7]]],
  p1: ['CDS', "TAG's bridge club changes partners between rubbers. Could you work out where everyone ends up sitting?",
    [[1, 2, 6, 3], [-2, 7, 4, 1, 5, 8], [1, 5, 3, 6]]],
  p2: ['DCS', "After TAG's charity gala the volunteers swapped tables several times. I need each volunteer's final chair.",
    [[-1, 8, 1, 6, 2], [3, 3, 4, 7, 5], [1, 2, 8]]],
  p3: ['CDS', "TAG ran a speed-networking evening where people rotated after every round. Give me the final positions.",
    [[2, 5, 6, 1, 7, 3], [-3, 4, 8, 2], [1, 1, 4, 6]]],
  p4: ['DCS', "Our book club rotates seats each chapter so TAG can hear everyone. Where is each member sitting at the end?",
    [[-2, 6, 5, 8], [1, 3, 1, 2, 7], [4, 4, 6, 3]]],
  p5: ['CDS', "TAG's chess simul shifted players around the boards. Please list the board each player finished at.",
    [[1, 7, 2, 4, 6, 5], [-1, 8, 3, 1], [-3, 5, 2, 6, 8]]],
  p6: ['DCS', "The wedding planner reshuffled TAG's head table during the toasts. Can you tell me the final arrangement?",
    [[2, 1, 4, 8, 6], [-1, 3, 7, 5], [1, 6, 2, 1]]],
  p7: ['CDS', "TAG's study group swaps desks every hour. Produce the desk each student is at by the end of the day.",
    [[-4, 2, 8, 7, 4, 1], [1, 5, 6, 3], [2, 7, 1, 6]]],
  p8: ['DCS', "TAG hosted a tasting dinner where diners moved one seat along between courses. What's the closing seat for each diner?",
    [[1, 4, 5, 2, 3], [-2, 8, 6, 7], [1, 1, 3, 8, 5, 6]]],
};
const outputs = { n1: 'largest.json', n2: 'repeats.json' };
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
