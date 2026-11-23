// Head-to-head prototype task bank. This file holds the three 'rules' tasks (the brief lists every rule) and
// exports all seven: TASKS = rules tasks, then HARD_TASKS (tasks-hard.mjs), then EXAMPLE_TASKS (tasks-examples.mjs).
// Same object shape as ../delivery/tasks.mjs (id, outputs, description, scenario, hint, make, solve), so the
// delivery case maker and checker are reused unchanged. Extra fields:
//   family       - the task family
//   conventions  - the rules where reasonable people would choose differently; each lists wrong readings
//                  as flags that solve(input, wrong) understands (used by the mutation tests)
//   nearMisses   - two requests that should NOT use the skill
// make() plants an edge case for every convention and only returns an input on which every wrong reading
// changes at least one output file, so each hidden case forces every convention to matter.
import { generator, makeCase as deliveryMakeCase, promptFor as deliveryPromptFor, outputsFor as deliveryOutputsFor } from '../delivery/tasks.mjs';
import { json, csv, ascii, ceilDiv, roundWith, roundHalfUp, hundredths, guarded, wrongReadings, everyConventionBites, MAX_ATTEMPTS } from './tasks-common.mjs';
import { HARD_TASKS } from './tasks-hard.mjs';
import { EXAMPLE_TASKS } from './tasks-examples.mjs';

export { wrongReadings, everyConventionBites, MAX_ATTEMPTS };

const APPS = ['harbor', 'juniper', 'lantern', 'meadow', 'nimbus', 'orchid', 'pylon', 'quartz', 'raven', 'sierra', 'tundra', 'vertex'];
const BAKES = ['lemon-tart', 'rye-loaf', 'plum-galette', 'fig-scone', 'olive-focaccia', 'pear-crumble', 'date-brownie',
  'chai-babka', 'mango-pavlova', 'apricot-strudel', 'walnut-torte', 'cherry-clafoutis'];
const BAKERS = ['avery', 'blake', 'casey', 'devon', 'emery', 'finley', 'harper', 'jordan', 'kendall', 'logan', 'morgan', 'parker'];
const JUDGES = ['ines', 'marek', 'odile', 'pavel', 'rosa', 'tomas', 'ulla', 'viktor', 'wanda', 'yusuf'];
const ROOMS = ['hallway', 'kitchen', 'pantry', 'study', 'mudroom', 'den', 'laundry', 'guest-bath', 'nook', 'office', 'landing', 'sunroom'];

// ---------------------------------------------------------------- 1. api-throttle-audit (logs & event streams)
const throttleAudit = {
  id: 'api-throttle-audit',
  family: 'logs & event streams',
  style: 'rules',
  outputs: [{ name: 'throttle-report.csv', format: 'csv' }, { name: 'refused.json', format: 'json' }],
  description: 'Audit an API gateway\'s rate limiting by replaying its request log. Read input.json in the working folder. It has windowSeconds (a whole number of seconds), plans (an object mapping each plan name to its request limit), defaultPlan (a plan name), clients (an object mapping client IDs to plan names) and requests (an array of {id, client, at}). at is a whole number of seconds since the log began. Request IDs are unique strings and client IDs are case-sensitive. The log is not in time order.\n\n'
    + 'Replay the requests in ascending order of at. Requests that share the same at are replayed in the order they appear in the log; do not sort them by ID.\n\n'
    + 'A client that is not listed in clients is on defaultPlan. A client\'s limit is the number its plan maps to in plans.\n\n'
    + 'When a request from a client is replayed at second t, count that client\'s already-replayed accepted requests whose at is strictly greater than t minus windowSeconds. Requests replayed earlier at the same second t count; a request exactly windowSeconds before t no longer counts. If the count is below the client\'s limit the request is accepted, otherwise it is refused. Refused requests never count toward later decisions.\n\n'
    + 'Write throttle-report.csv beside input.json with the header client,plan,accepted,refused,refused_percent and one row per client that has at least one request (clients listed in clients without requests are left out). plan is the plan the client was on. refused_percent is refused x 100 / (accepted + refused) rounded to a whole number, with exact halves rounded up (12.5 becomes 13, 37.5 becomes 38), written as a plain number without a % sign. Sort the rows by refused, highest first; clients with the same refused count go in ascending ASCII order of client ID.\n\n'
    + 'Write refused.json beside input.json: a JSON array of the IDs of the refused requests, as strings, in replay order (an empty array if none).\n\n'
    + 'Example: windowSeconds 60 and a limit of 2. One client sends requests at 0, 10, 30 and 60. The requests at 0 and 10 are accepted; 30 is refused because two accepted requests are in the window; 60 is accepted because the request at 0 has dropped out and the refused request at 30 does not count, leaving only 10.',
  scenario: 'Check last night\'s API gateway log against our clients\' rate limits.',
  hint: 'throttle-report.csv and refused.json',
  conventions: [
    { id: 'same-second-order', rule: 'Requests at the same second are replayed in log order, not by ID.',
      wrongReadings: [{ name: 'same-second requests ordered by ID', wrong: { tieById: true } }] },
    { id: 'window-boundary', rule: 'A request exactly windowSeconds earlier has dropped out of the window.',
      wrongReadings: [{ name: 'window includes the request exactly windowSeconds earlier', wrong: { inclusiveBoundary: true } }] },
    { id: 'refused-do-not-count', rule: 'Refused requests never count toward the limit.',
      wrongReadings: [{ name: 'refused requests count toward the limit', wrong: { countRefused: true } }] },
    { id: 'default-plan', rule: 'Clients missing from clients are on defaultPlan.',
      wrongReadings: [{ name: 'unlisted clients are unlimited', wrong: { unlistedUnlimited: true } }] },
    { id: 'percent-rounding', rule: 'refused_percent is rounded to a whole number with halves up.',
      wrongReadings: [{ name: 'percent truncated', wrong: { percent: 'truncate' } }, { name: 'percent rounded half to even', wrong: { percent: 'half-even' } }] },
    { id: 'report-order', rule: 'Rows sorted by refused descending, then client ID ascending ASCII.',
      wrongReadings: [{ name: 'rows sorted by client ID only', wrong: { sortByClient: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the request log in input.json, find each client\'s busiest minute of the clock (the minute with the most requests, whatever the limits say) and save it as peaks.csv next to the log.' },
    { kind: 'topic-question', prompt: 'What is the practical difference between a fixed-window and a sliding-window rate limiter, and which one copes better with a burst right at the edge of a window?' },
  ],
  make: guarded(function build(r) {
    const windowSeconds = r.pick([60, 90, 120, 300]);
    const plans = { starter: r.int(2, 4), team: r.int(5, 6), scale: r.int(7, 9) };
    const defaultPlan = r.pick(['starter', 'team']);
    const names = r.sample(APPS, 6).map(a => `${a}-${r.hex(3)}`).sort(ascii);
    const unlisted = names[5]; // most refusals and last in ASCII order, so sorting by client alone is visibly wrong
    const [tie, boundary, refusedCount, rounding, quiet] = r.shuffle(names.slice(0, 5));
    const clients = {}, reqs = [];
    const add = (client, times, mark) => times.forEach(at => reqs.push({ client, at, mark }));
    const start = () => r.int(0, 3600);
    // Same second: limit - 1 requests, then two in one second; only the first of the two fits.
    clients[tie] = r.pick(['team', 'scale']);
    let s = start(), lim = plans[clients[tie]];
    add(tie, Array.from({ length: lim - 1 }, (_, i) => s + i));
    add(tie, [s + lim - 1, s + lim - 1], 'tie');
    // Boundary: a full window, then one request exactly windowSeconds after the first.
    clients[boundary] = r.pick(['starter', 'team', 'scale']);
    s = start(); lim = plans[clients[boundary]];
    add(boundary, [...Array.from({ length: lim }, (_, i) => s + i), s + windowSeconds]);
    // Refused requests: a full window plus one refusal, then a request that only fits if the refusal is ignored.
    clients[refusedCount] = 'starter';
    s = start(); lim = plans.starter;
    add(refusedCount, [...Array.from({ length: lim + 1 }, (_, i) => s + i), s + windowSeconds]);
    // Rounding: 8 requests with exactly 1 refused (12.5%).
    clients[rounding] = r.pick(['starter', 'team']);
    s = start(); lim = plans[clients[rounding]];
    add(rounding, [...Array.from({ length: lim + 1 }, (_, i) => s + i),
      ...Array.from({ length: 7 - lim }, (_, i) => s + lim + windowSeconds + i * (windowSeconds + 1 + r.int(0, 30)))]);
    clients[quiet] = 'scale';
    s = start();
    add(quiet, Array.from({ length: r.int(2, 4) }, (_, i) => s + i * (windowSeconds + r.int(1, 200))));
    s = start();
    add(unlisted, Array.from({ length: plans[defaultPlan] + 2 }, (_, i) => s + 2 * i));
    const ids = new Set();
    while (ids.size < reqs.length) ids.add(`req-${r.hex(6)}`);
    const shuffled = r.shuffle(reqs), idList = [...ids];
    const requests = shuffled.map((q, i) => ({ id: idList[i], client: q.client, at: q.at }));
    // Of the two same-second requests, the one earlier in the log gets the larger ID.
    const [i, j] = shuffled.flatMap((q, k) => q.mark === 'tie' ? [k] : []);
    const [lo, hi] = [requests[i].id, requests[j].id].sort(ascii);
    requests[i].id = hi; requests[j].id = lo;
    return { windowSeconds, plans, defaultPlan, clients: Object.fromEntries(r.shuffle(Object.entries(clients))), requests };
  }),
  solve(input, wrong = {}) {
    const W = input.windowSeconds;
    const order = input.requests.map((q, i) => ({ q, i }))
      .sort((a, b) => (a.q.at - b.q.at) || (wrong.tieById ? ascii(a.q.id, b.q.id) : a.i - b.i));
    const history = new Map(), stats = new Map(), refused = [];
    for (const { q } of order) {
      const listed = Object.hasOwn(input.clients, q.client), plan = listed ? input.clients[q.client] : input.defaultPlan;
      const limit = !listed && wrong.unlistedUnlimited ? Infinity : input.plans[plan];
      const past = history.get(q.client) ?? [];
      const inWindow = past.filter(h => (wrong.inclusiveBoundary ? h.at >= q.at - W : h.at > q.at - W) && (h.ok || wrong.countRefused)).length;
      const ok = inWindow < limit;
      past.push({ at: q.at, ok }); history.set(q.client, past);
      const st = stats.get(q.client) ?? { client: q.client, plan, accepted: 0, refused: 0 };
      if (ok) st.accepted++; else { st.refused++; refused.push(q.id); }
      stats.set(q.client, st);
    }
    const rows = [...stats.values()].sort((a, b) => wrong.sortByClient ? ascii(a.client, b.client) : (b.refused - a.refused) || ascii(a.client, b.client));
    return {
      'throttle-report.csv': csv(['client', 'plan', 'accepted', 'refused', 'refused_percent'], rows.map(x =>
        [x.client, x.plan, x.accepted, x.refused, roundWith(wrong.percent ?? 'half-up', x.refused * 100, x.accepted + x.refused)])),
      'refused.json': json(refused),
    };
  },
};

// ---------------------------------------------------------------- 2. bakeoff-scores (scoring & ranking)
const bakeoffScores = {
  id: 'bakeoff-scores',
  family: 'scoring & ranking',
  style: 'rules',
  outputs: [{ name: 'scoreboard.csv', format: 'csv' }, { name: 'podium.json', format: 'json' }],
  description: 'Turn a baking contest\'s judge score sheets into a scoreboard. Read input.json in the working folder. It has entries (an array of {entry, baker, late}) and scores (an array of {judge, entry, points}). There are six judges and every judge scores every entry exactly once, with a whole number of points from 0 to 100. Entry names are unique and case-sensitive; late is true or false.\n\n'
    + 'An entry\'s score: take its six scores, set aside one highest and one lowest score, and average the remaining four. If two or more judges gave the same highest score (or the same lowest score), set aside only one of them. Round the average to a whole number of points, with exact halves rounded up (80.5 becomes 81, 80.25 becomes 80). This is the only rounding.\n\n'
    + 'Late entries still get a score, but they are not ranked and win no podium place. Rank the other entries by their rounded score, highest first. Entries with the same rounded score share a rank even if their unrounded averages differ, and the next rank skips the shared places (rounded scores 90, 85, 85, 80 get ranks 1, 2, 2, 4).\n\n'
    + 'Write scoreboard.csv beside input.json with the header rank,entry,baker,score, where baker is copied from the entry and score is its rounded score. List the ranked entries first, in rank order; entries sharing a rank go in ascending ASCII order of entry name. Then list the late entries in ascending ASCII order of entry name, with an empty rank cell.\n\n'
    + 'Write podium.json beside input.json: an object with exactly the keys gold, silver and bronze, each an array of the names of the entries ranked 1, 2 and 3 respectively, in scoreboard order. An array is empty when no entry holds that rank (for example, bronze is empty when two entries share rank 2).\n\n'
    + 'Example: an entry scored 88, 91, 74, 91, 80 and 62 sets aside one 91 and the 62, leaving 88, 74, 91 and 80, which average 83.25, so its score is 83.',
  scenario: 'Tally the judges\' sheets from Saturday\'s bake-off.',
  hint: 'scoreboard.csv and podium.json',
  conventions: [
    { id: 'trim-one-copy', rule: 'Set aside exactly one highest and one lowest score, even when tied.',
      wrongReadings: [{ name: 'every copy of the highest and lowest score set aside', wrong: { trimAllCopies: true } }] },
    { id: 'score-rounding', rule: 'Average rounded once to a whole point, halves up.',
      wrongReadings: [{ name: 'average rounded half to even', wrong: { rounding: 'half-even' } }, { name: 'average truncated', wrong: { rounding: 'truncate' } }] },
    { id: 'rank-on-rounded', rule: 'Ranks compare rounded scores, so equal rounded scores tie.',
      wrongReadings: [{ name: 'ranked on unrounded averages', wrong: { rankExact: true } }] },
    { id: 'competition-ranking', rule: 'Shared ranks skip the following places (1, 2, 2, 4).',
      wrongReadings: [{ name: 'dense ranking (1, 2, 2, 3)', wrong: { denseRanks: true } }] },
    { id: 'tie-listing-order', rule: 'Entries sharing a rank are listed by entry name in ASCII order.',
      wrongReadings: [{ name: 'tied entries kept in input order', wrong: { tieInputOrder: true } }] },
    { id: 'late-unranked', rule: 'Late entries are scored but unranked, listed last, and off the podium.',
      wrongReadings: [{ name: 'late entries ranked like the others', wrong: { rankLate: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From the score sheets in input.json, work out which judge marked most generously on average across all the bakes and save the ranking of judges as judge-leniency.json.' },
    { kind: 'topic-question', prompt: 'Why do some competitions throw out each entry\'s highest and lowest judge score, and does that really stop one biased judge from deciding the winner?' },
  ],
  make: guarded(function build(r) {
    const judges = r.sample(JUDGES, 6), bakes = r.sample(BAKES, 8).map(b => `${b}-${r.hex(2)}`), bakers = r.sample(BAKERS, 8);
    // Six distinct even targets; the four highest are shuffled among the planted roles, the two lowest sit below the tie.
    const targets = r.sample(Array.from({ length: 16 }, (_, i) => 60 + 2 * i), 6).sort((a, b) => b - a);
    const [tTop, tHalf, tTie, tTrim] = r.shuffle(targets.slice(0, 4)), [tLow, tOther] = targets.slice(4);
    const spread = (sum, n) => {
      const v = Array.from({ length: n }, (_, i) => Math.floor(sum / n) + (i < sum % n ? 1 : 0));
      for (let k = 0; k < 2; k++) { const d = r.int(0, 3), a = r.int(0, n - 1), b = (a + 1 + r.int(0, n - 2)) % n; v[a] += d; v[b] -= d; }
      return v;
    };
    const sheet = (mid, dupTop) => {
      const hi = Math.max(...mid), lo = Math.min(...mid);
      return [...mid, dupTop ? hi : Math.min(100, hi + r.int(1, 5)), Math.max(0, lo - r.int(1, 8))];
    };
    const tieShift = r.int(0, 1), lateTarget = targets[0] + r.int(1, 3);
    const plan = [
      { mid: spread(4 * tTop + r.int(-1, 1), 4) },
      { mid: spread(4 * tHalf + 2, 4) }, // average tHalf + 0.5, with tHalf even
      { mid: spread(4 * tTie + tieShift, 4), tie: true }, // same rounded score, different averages
      { mid: spread(4 * tTie + 1 - tieShift, 4), tie: true },
      { mid: (() => { const top = tTrim + r.int(5, 7); return [top, ...spread(4 * tTrim - top, 3)]; })(), dupTop: true },
      { mid: spread(4 * tLow + r.int(-1, 1), 4) },
      { mid: spread(4 * tOther + r.int(-1, 1), 4) },
      { mid: spread(4 * lateTarget, 4), late: true },
    ];
    const entries = r.shuffle(plan.map((p, i) => ({ entry: bakes[i], baker: bakers[i], late: Boolean(p.late), tie: p.tie, points: sheet(p.mid, p.dupTop) })));
    // The tied pair appears in the input in reverse ASCII order.
    const [i, j] = entries.flatMap((e, k) => e.tie ? [k] : []);
    if (ascii(entries[i].entry, entries[j].entry) < 0) [entries[i].entry, entries[j].entry] = [entries[j].entry, entries[i].entry];
    const scores = r.shuffle(entries.flatMap(e => r.shuffle(e.points).map((points, k) => ({ judge: judges[k], entry: e.entry, points }))));
    return { entries: entries.map(e => ({ entry: e.entry, baker: e.baker, late: e.late })), scores };
  }),
  solve(input, wrong = {}) {
    const scored = input.entries.map((e, index) => {
      const pts = input.scores.filter(s => s.entry === e.entry).map(s => s.points).sort((a, b) => a - b);
      const hi = pts.at(-1), lo = pts[0];
      const kept = wrong.trimAllCopies ? pts.filter(p => p !== hi && p !== lo) : pts.slice(1, -1);
      const sum = kept.reduce((a, b) => a + b, 0), n = kept.length;
      return { ...e, index, sum, n, score: roundWith(wrong.rounding ?? 'half-up', sum, n) };
    });
    const isRanked = e => wrong.rankLate || !e.late;
    const ranked = scored.filter(isRanked), late = scored.filter(e => !isRanked(e)).sort((a, b) => ascii(a.entry, b.entry));
    const key = (a, b) => wrong.rankExact ? b.sum * a.n - a.sum * b.n : b.score - a.score;
    ranked.sort((a, b) => key(a, b) || (wrong.tieInputOrder ? a.index - b.index : ascii(a.entry, b.entry)));
    let rank = 0, distinct = 0;
    ranked.forEach((e, k) => {
      if (k === 0 || key(ranked[k - 1], e) !== 0) { distinct++; rank = wrong.denseRanks ? distinct : k + 1; }
      e.rank = rank;
    });
    const podium = { gold: [], silver: [], bronze: [] };
    for (const e of ranked) if (e.rank <= 3) podium[['gold', 'silver', 'bronze'][e.rank - 1]].push(e.entry);
    return {
      'scoreboard.csv': csv(['rank', 'entry', 'baker', 'score'], [...ranked.map(e => [e.rank, e.entry, e.baker, e.score]),
        ...late.map(e => ['', e.entry, e.baker, e.score])]),
      'podium.json': json(podium),
    };
  },
};

// ---------------------------------------------------------------- 3. tile-order (geometry & units)
const tileOrder = {
  id: 'tile-order',
  family: 'geometry & units',
  style: 'rules',
  outputs: [{ name: 'tiles-by-room.csv', format: 'csv' }, { name: 'tile-order.json', format: 'json' }],
  description: 'Work out a floor-tile order for a renovation. Read input.json in the working folder. It has tile ({widthMm, lengthMm, tilesPerBox, boxPriceCents}), wastePercent and rooms (an array of {room, parts}); parts is an array of {widthMm, lengthMm} rectangles that together make up the room\'s floor without overlapping. All numbers are whole numbers; room names are unique and case-sensitive.\n\n'
    + 'A room\'s area is the sum of its parts\' areas in square millimetres. Each room is tiled on its own, because offcuts are never carried into another room, so tiles are counted room by room: increase the room\'s area by wastePercent, divide by the area of one tile (count by area only; ignore tile orientation and how tiles would be laid out), and round up to a whole tile (a result that is already a whole number stays as it is). The waste allowance is applied to the area before dividing, not to the tile count afterwards. For example, a 1,000,000 mm² room with 10% waste and 300 x 600 mm tiles (180,000 mm² each) needs 1,100,000 / 180,000 = 6.11..., so 7 tiles.\n\n'
    + 'Boxes are bought for the whole job at once: add up the tiles of all rooms, then round up to whole boxes.\n\n'
    + 'Write tiles-by-room.csv beside input.json with the header room,area_m2,tiles and one row per room; tiles is that room\'s tile count. area_m2 is the area in square metres (1 m² = 1,000,000 mm²) with exactly two decimals, with exact halves rounded up (8,005,000 mm² is 8.01). Sort the rows by exact area in mm², largest first; rooms with exactly the same area go in ascending ASCII order of room name.\n\n'
    + 'Write tile-order.json beside input.json: an object with exactly the keys tiles (the total over all rooms), boxes, spare_tiles (tiles in the bought boxes beyond that total) and cost (boxes x boxPriceCents, as a JSON number of dollars, for example 412.5 for 41250 cents).',
  scenario: 'Work out how many tiles we need to order for the flooring job.',
  hint: 'tiles-by-room.csv and tile-order.json',
  conventions: [
    { id: 'waste-before-rounding', rule: 'Waste is added to the area before dividing and rounding up.',
      wrongReadings: [{ name: 'waste added to the rounded tile count', wrong: { wasteAfter: true } }] },
    { id: 'round-per-room', rule: 'Tiles are rounded up room by room, not from the pooled area.',
      wrongReadings: [{ name: 'tiles from the pooled area of all rooms', wrong: { poolRooms: true } }] },
    { id: 'boxes-for-job', rule: 'Boxes are rounded up once for the whole job.',
      wrongReadings: [{ name: 'boxes rounded up per room', wrong: { boxesPerRoom: true } }] },
    { id: 'area-rounding', rule: 'area_m2 has two decimals, halves up.',
      wrongReadings: [{ name: 'area rounded half to even', wrong: { area: 'half-even' } }, { name: 'area truncated', wrong: { area: 'truncate' } }] },
    { id: 'room-order', rule: 'Rows by exact area descending, then room name ascending ASCII.',
      wrongReadings: [{ name: 'rows by room name', wrong: { sortByName: true } }, { name: 'ties judged on rounded area', wrong: { sortRounded: true } },
        { name: 'equal areas kept in input order', wrong: { tieInputOrder: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the room measurements in input.json, list each room\'s floor area in square feet so I can compare quotes from a US supplier; save it as room-areas.csv.' },
    { kind: 'topic-question', prompt: 'For porcelain floor tiles, how much extra should I usually allow for cuts and breakage with a straight lay versus a diagonal or herringbone pattern?' },
  ],
  make: guarded(function build(r) {
    const [tw, tl] = r.pick([[300, 600], [450, 450], [200, 1200], [600, 600], [300, 300]]);
    const tile = { widthMm: tw, lengthMm: tl, tilesPerBox: r.int(4, 10), boxPriceCents: r.int(180, 640) * 25 };
    const wastePercent = r.pick([5, 8, 10, 12, 15]), t = tw * tl;
    const names = r.sample(ROOMS, 7), dim = (lo, hi) => r.int(lo / 10, hi / 10) * 10, rooms = [];
    // Half: 2500 x (8j + 2) mm ends in exactly half a hundredth of a m², with an even hundredth below it.
    rooms.push({ room: names[0], parts: [{ widthMm: 2500, lengthMm: 8 * r.int(188, 560) + 2 }] });
    // Exact tie: one rectangle and the same rectangle cut in two strips; the input lists the ASCII-later name first.
    const w = dim(2000, 4000), l = dim(2000, 4500), cut = dim(800, l - 800), [tieA, tieB] = [names[1], names[2]].sort(ascii);
    const tiePair = [{ room: tieB, parts: [{ widthMm: w, lengthMm: cut }, { widthMm: w, lengthMm: l - cut }] }, { room: tieA, parts: [{ widthMm: w, lengthMm: l }] }];
    // Near tie: areas that round to the same hundredth of a m²; the larger one has the later name.
    const nw = r.int(20, 40) * 100, nl = r.int(20, 45) * 100, [nearA, nearB] = [names[3], names[4]].sort(ascii);
    rooms.push({ room: nearA, parts: [{ widthMm: nw, lengthMm: nl }] }, { room: nearB, parts: [{ widthMm: nw, lengthMm: nl + 1 }] });
    // Waste timing: a narrow room just over a whole number of tiles.
    for (;;) {
      const hall = { widthMm: tw * r.int(2, 5), lengthMm: tl * r.int(4, 10) + r.int(1, 9) }, a = hall.widthMm * hall.lengthMm;
      if (ceilDiv(ceilDiv(a, t) * (100 + wastePercent), 100) > ceilDiv(a * (100 + wastePercent), 100 * t)) { rooms.push({ room: names[5], parts: [hall] }); break; }
    }
    rooms.push({ room: names[6], parts: Array.from({ length: r.int(1, 3) }, () => ({ widthMm: dim(900, 3500), lengthMm: dim(900, 3500) })) });
    const order = r.shuffle(rooms);
    order.splice(r.int(0, order.length), 0, ...tiePair);
    return { tile, wastePercent, rooms: order };
  }),
  solve(input, wrong = {}) {
    const { tile, wastePercent: w } = input, t = tile.widthMm * tile.lengthMm;
    const rooms = input.rooms.map((x, index) => {
      const area = x.parts.reduce((s, p) => s + p.widthMm * p.lengthMm, 0);
      const tiles = wrong.wasteAfter ? ceilDiv(ceilDiv(area, t) * (100 + w), 100) : ceilDiv(area * (100 + w), 100 * t);
      return { room: x.room, index, area, tiles, rounded: roundWith(wrong.area ?? 'half-up', area, 10000) };
    });
    const totalArea = rooms.reduce((s, x) => s + x.area, 0);
    const tiles = wrong.poolRooms ? ceilDiv(totalArea * (100 + w), 100 * t) : rooms.reduce((s, x) => s + x.tiles, 0);
    const boxes = wrong.boxesPerRoom ? rooms.reduce((s, x) => s + ceilDiv(x.tiles, tile.tilesPerBox), 0) : ceilDiv(tiles, tile.tilesPerBox);
    const byArea = (a, b) => wrong.sortRounded ? roundHalfUp(b.area, 10000) - roundHalfUp(a.area, 10000) : b.area - a.area;
    rooms.sort((a, b) => wrong.sortByName ? ascii(a.room, b.room) : byArea(a, b) || (wrong.tieInputOrder ? a.index - b.index : ascii(a.room, b.room)));
    return {
      'tiles-by-room.csv': csv(['room', 'area_m2', 'tiles'], rooms.map(x => [x.room, hundredths(x.rounded), x.tiles])),
      'tile-order.json': json({ tiles, boxes, spare_tiles: boxes * tile.tilesPerBox - tiles, cost: Number(hundredths(boxes * tile.boxPriceCents)) }),
    };
  },
};

export const RULE_TASKS = Object.freeze([throttleAudit, bakeoffScores, tileOrder]);
export { HARD_TASKS, EXAMPLE_TASKS };
export const TASKS = Object.freeze([...RULE_TASKS, ...HARD_TASKS, ...EXAMPLE_TASKS]);
export const TASK_IDS = Object.freeze(TASKS.map(t => t.id));
export const task = id => { const t = TASKS.find(x => x.id === id); if (!t) throw new Error(`unknown task ${id}`); return t; };
export const outputsFor = deliveryOutputsFor;
export const promptFor = deliveryPromptFor;
export const makeCase = deliveryMakeCase;
export { generator };
/** The public brief the skill author receives. */
export const briefs = () => TASKS.map(t => ({ id: t.id, description: t.description }));
/** Near-miss requests (should not use the skill), as data. */
export const nearMisses = () => TASKS.flatMap(t => t.nearMisses.map(n => ({ taskId: t.id, ...n })));
