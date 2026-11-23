// Study batch 3: sports and leisure. Seven tasks: two rule-stated, one hard and four example-driven.
// See BUILDING-TASKS.md. Every task carries split: 'study'.
import { json, csv, ascii, guarded, withBrief, defineBatch, EXAMPLES_OUTRO, toMin, hhmm } from './tasks-study-kit.mjs';

const sum = xs => xs.reduce((s, x) => s + x, 0);
const uniqueInts = (r, n, lo, hi) => { const s = new Set(); while (s.size < n) s.add(r.int(lo, hi)); return [...s]; };

// ---------------------------------------------------------------- 1. golf-stableford (rules)
const GOLFERS = ['Aileen Burke', 'Callum Reid', 'Dana Price', 'Eoin Walsh', 'Freya Lund', 'Gareth Pugh', 'Holly Shaw', 'Isla Murray',
  'Jamie Cole', 'Kirsty Dunn', 'Lewis Hart', 'Morag Bell', 'Niall Byrne', 'Orla Quinn', 'Rory Fraser', 'Sian Lloyd'];

function holePoints(hole, handicap, strokes, w) {
  if (strokes === null) return 0;
  const within = limit => w.indexExclusive ? hole.index < limit : hole.index <= limit;
  const received = (within(handicap) ? 1 : 0) + (!w.noSecondStroke && handicap > 9 && within(handicap - 9) ? 1 : 0);
  const points = 2 + hole.par - (strokes - received);
  return w.negativePoints ? points : Math.max(0, points);
}

const golfStableford = {
  id: 'golf-stableford',
  family: 'handicap points',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'stableford.csv', format: 'csv' }],
  description: 'Score a nine-hole Stableford competition at a golf club. Read input.json in the working folder. It has holes (an array of nine {hole, par, index} in playing order, hole 1 to hole 9; index is the hole\'s stroke index, a whole number from 1 to 9 that is different on every hole, 1 being the hardest) and players (an array of {name, handicap, strokes}). handicap is a whole number from 0 to 18. strokes is an array of nine entries in hole order: the number of strokes the player took on that hole, or null when they picked up their ball without holing out. Names are unique.\n\n'
    + 'Players receive their handicap hole by hole. A player receives one stroke on every hole whose index is less than or equal to their handicap, so a handicap of 6 receives a stroke on the holes with index 1 to 6, index 6 included. A handicap above 9 also receives a second stroke on every hole whose index is less than or equal to the handicap minus 9. The net score on a hole is the strokes taken there minus the strokes received there.\n\n'
    + 'A hole is worth 2 plus its par minus the net score, but never less than 0 points: a net par earns 2, a net one over par earns 1, and anything worse earns 0, never a negative number. A picked-up hole earns 0. A player\'s points are the total over all nine holes.\n\n'
    + 'Write stableford.csv beside input.json with the header place,name,points and one row per player, highest points first. Players with equal points are separated by countback: the one with more points on holes 7, 8 and 9 together goes higher; if those are equal too, the one with more points on hole 9 alone; if still equal, ascending ASCII order of name. place is 1, 2, 3 and so on down the rows, and is never shared.\n\n'
    + 'Example: a player with handicap 11 receives two strokes on the holes with index 1 and 2 and one stroke on each of the other seven. On a par-4 hole with index 2, a 6 is a net 4 and earns 2 points, while a 9 is a net 7 and earns 0 points (not -1).',
  scenario: 'Work out the points table for this morning\'s Stableford competition.',
  hint: 'stableford.csv',
  conventions: [
    { id: 'index-inclusive', rule: 'A hole whose index equals the handicap (or handicap minus 9) receives the stroke.',
      wrongReadings: [{ name: 'only indexes below the handicap receive a stroke', wrong: { indexExclusive: true } }] },
    { id: 'second-stroke', rule: 'Handicaps above 9 receive a second stroke on holes with index up to handicap minus 9.',
      wrongReadings: [{ name: 'never more than one stroke a hole', wrong: { noSecondStroke: true } }] },
    { id: 'no-negative-points', rule: 'A hole never earns fewer than 0 points.',
      wrongReadings: [{ name: 'bad holes earn negative points', wrong: { negativePoints: true } }] },
    { id: 'countback', rule: 'Equal totals: more points on holes 7-9, then on hole 9, then name.',
      wrongReadings: [{ name: 'equal totals by name only', wrong: { countbackName: true } }, { name: 'countback on holes 1-3 and hole 1', wrong: { frontCountback: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From the cards in input.json, work out which hole played hardest against par across all players and save the average strokes over par for each hole as hole-difficulty.csv.' },
    { kind: 'topic-question', prompt: 'How does the Stableford format change course strategy for a high-handicap golfer compared with ordinary stroke play?' },
  ],
  make: guarded(function build(r) {
    const index = r.shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const holes = index.map((ix, k) => ({ hole: k + 1, par: r.pick([3, 4, 4, 4, 5]), index: ix }));
    const handicaps = r.shuffle([r.int(10, 14), r.int(10, 16), r.int(1, 9), r.int(1, 9), r.int(2, 9), r.int(3, 9)]);
    const players = r.sample(GOLFERS, 6).map((name, i) => ({ name, handicap: handicaps[i],
      strokes: holes.map(h => h.par + r.pick([-1, 0, 0, 1, 1, 1, 2, 2, 3])) }));
    const blowUp = r.pick(players), k = r.int(0, 8);
    blowUp.strokes[k] = holes[k].par + r.int(5, 6); // worth less than nothing before the floor
    const pickedUp = r.pick(players.filter(p => p !== blowUp));
    pickedUp.strokes[r.int(0, 8)] = null;
    return { holes, players };
  }, 2000),
  solve(input, w = {}) {
    const rows = input.players.map(p => {
      const pts = input.holes.map((h, k) => holePoints(h, p.handicap, p.strokes[k], w));
      const back = w.frontCountback ? pts[0] + pts[1] + pts[2] : pts[6] + pts[7] + pts[8];
      return { name: p.name, total: sum(pts), back, final: w.frontCountback ? pts[0] : pts[8] };
    });
    rows.sort((a, b) => (b.total - a.total) || (w.countbackName ? 0 : (b.back - a.back) || (b.final - a.final)) || ascii(a.name, b.name));
    return { 'stableford.csv': csv(['place', 'name', 'points'], rows.map((x, i) => [i + 1, x.name, x.total])) };
  },
};

// ---------------------------------------------------------------- 2. cinema-showtimes (rules)
const FILMS = ['Harbour Lights', 'Paper Moons', 'The Glass Orchard', 'Northern Echo', 'Small Hours', 'Copper Sky', 'A Quiet Riot',
  'Velvet Static', 'The Long Thaw', 'Ember Road', 'Saltwater Kings', 'Night Ferry', 'Foxglove', 'The Cartographer'];
const ceil5 = m => Math.ceil(m / 5) * 5;

const cinemaShowtimes = {
  id: 'cinema-showtimes',
  family: 'timetables & listings',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'listings.csv', format: 'csv' }, { name: 'clashes.json', format: 'json' }],
  description: 'Build one day\'s showtime listings for a multiplex cinema. Read input.json in the working folder. It has advertMinutes and cleanMinutes (whole numbers of minutes), films (an array of {title, minutes}, each film\'s running time) and shows (an array of {screen, title, start}, in no particular order). screen is a whole screen number, start is a 24-hour HH:MM time on a multiple of 5 minutes, every show\'s title is in films, and no screen has two shows with the same start. Every show begins and ends on the same day.\n\n'
    + 'Each show opens with advertMinutes of adverts and trailers before the film itself. A show\'s end time is its start plus advertMinutes plus the film\'s minutes, rounded up to the next time on a multiple of 5 minutes; an end time that already falls on a multiple of 5 minutes stays as it is.\n\n'
    + 'Cleaners need cleanMinutes between shows on the same screen. Check each screen\'s shows from its earliest start to its latest. A show clashes when it starts less than cleanMinutes after the end time of the previous show on that screen that is still on the listing; a show starting exactly cleanMinutes after that end time is fine. A clashing show is taken off the listing, and the show after it is checked against the previous show that stayed on, never against the clashing one. A screen\'s earliest show never clashes.\n\n'
    + 'Write listings.csv beside input.json with the header start,end,screen,title and one row per show that stays on, with start and end as HH:MM. Order the rows by start time; shows starting at the same time go in ascending order of screen number, compared as numbers (screen 9 comes before screen 12).\n\n'
    + 'Write clashes.json beside input.json: a JSON array with one {screen, title, start} object per clashing show, ordered the same way as the listing (by start, then by screen number), or an empty array when nothing clashes.\n\n'
    + 'Example: with advertMinutes 20 and cleanMinutes 15, a 103-minute film starting at 18:00 on screen 4 ends at 20:05 (18:00 plus 123 minutes is 20:03). The next show on screen 4 may start at 20:20 or later; one starting at 20:15 clashes, and the show after that is checked against the 20:05 end.',
  scenario: 'Put together today\'s showtime listings for the cinema.',
  hint: 'listings.csv and clashes.json',
  conventions: [
    { id: 'end-rounded-up', rule: 'End time = start + adverts + film, rounded up to a multiple of 5; exact multiples stay.',
      wrongReadings: [{ name: 'rounded to the nearest 5 minutes', wrong: { endNearest: true } }, { name: 'always moved to the next multiple of 5', wrong: { endBump: true } },
        { name: 'end time not rounded', wrong: { endRaw: true } }] },
    { id: 'gap-inclusive', rule: 'A show starting exactly cleanMinutes after the previous end is fine.',
      wrongReadings: [{ name: 'exactly cleanMinutes clashes', wrong: { gapExclusive: true } }] },
    { id: 'clash-does-not-block', rule: 'A clashing show is taken off and does not block the next show.',
      wrongReadings: [{ name: 'clashing shows still block', wrong: { clashBlocks: true } }] },
    { id: 'listing-order', rule: 'Rows by start time, then screen number as a number.',
      wrongReadings: [{ name: 'screen numbers compared as text', wrong: { screenText: true } }, { name: 'rows by screen, then start', wrong: { byScreen: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Look through today\'s programme in input.json and tell me, film by film, how many screenings are scheduled; put that in film-counts.csv.' },
    { kind: 'topic-question', prompt: 'Why does a cinema show adverts and trailers before the main feature, and do audiences really mind arriving late for them?' },
  ],
  make: guarded(function build(r) {
    const advertMinutes = r.pick([15, 20, 25]), cleanMinutes = r.pick([10, 15, 20]);
    const films = r.sample(FILMS, 5).map(title => ({ title, minutes: r.int(84, 150) }));
    const screens = [r.int(2, 9), r.int(10, 12)];
    let third; do third = r.int(1, 12); while (screens.includes(third));
    screens.push(third);
    const end = (start, f) => { const raw = start + advertMinutes + f.minutes; return { raw, end: ceil5(raw) }; };
    const shows = [];
    const add = (screen, f, start) => { shows.push({ screen, title: f.title, start: hhmm(start) }); return end(start, f); };
    const common = 5 * r.int(132, 144); // two screens open at the same time
    // screen A: kept, clash, then a show that fits after the kept one but not after the clash
    let f = r.pick(films), e = add(screens[0], f, common);
    const clashStart = e.end + cleanMinutes - 5 * r.int(1, 2);
    add(screens[0], r.pick(films), clashStart);
    e = add(screens[0], r.pick(films), e.end + cleanMinutes + 5 * r.int(0, 3));
    // screen B: back-to-back exactly cleanMinutes apart, then an ordinary gap
    f = r.pick(films); e = add(screens[1], f, common);
    e = add(screens[1], r.pick(films), e.end + cleanMinutes);
    add(screens[1], r.pick(films), e.end + cleanMinutes + 5 * r.int(1, 6));
    // screen C: two ordinary shows
    e = add(screens[2], r.pick(films), 5 * r.int(126, 150));
    add(screens[2], r.pick(films), e.end + cleanMinutes + 5 * r.int(-1, 5));
    return { advertMinutes, cleanMinutes, films, shows: r.shuffle(shows) };
  }, 2000),
  solve(input, w = {}) {
    const runtime = Object.fromEntries(input.films.map(f => [f.title, f.minutes]));
    const shows = input.shows.map(s => {
      const raw = toMin(s.start) + input.advertMinutes + runtime[s.title];
      const end = w.endRaw ? raw : w.endBump ? Math.floor(raw / 5) * 5 + 5 : w.endNearest ? Math.floor((raw + 2) / 5) * 5 : ceil5(raw);
      return { ...s, s: toMin(s.start), end };
    });
    const kept = [], clashes = [];
    for (const screen of [...new Set(shows.map(s => s.screen))]) {
      let prevEnd = null;
      for (const s of shows.filter(x => x.screen === screen).sort((a, b) => a.s - b.s)) {
        const ok = prevEnd === null || (w.gapExclusive ? s.s - prevEnd > input.cleanMinutes : s.s - prevEnd >= input.cleanMinutes);
        (ok ? kept : clashes).push(s);
        if (ok || w.clashBlocks) prevEnd = s.end;
      }
    }
    const screenCmp = (a, b) => w.screenText ? ascii(String(a.screen), String(b.screen)) : a.screen - b.screen;
    const order = (a, b) => w.byScreen ? screenCmp(a, b) || (a.s - b.s) : (a.s - b.s) || screenCmp(a, b);
    kept.sort(order); clashes.sort(order);
    return {
      'listings.csv': csv(['start', 'end', 'screen', 'title'], kept.map(s => [s.start, hhmm(s.end), s.screen, s.title])),
      'clashes.json': json(clashes.map(s => ({ screen: s.screen, title: s.title, start: s.start }))),
    };
  },
};

// ---------------------------------------------------------------- 3. regatta-series (hard)
const BOAT_NAMES = ['Selkie', 'Kelpie', 'Halyard', 'Bluefin', 'Corrie', 'Saltire', 'Moonraker', 'Jib Jab', 'Sea Holly', 'Thistle',
  'Wee Dram', 'Firth Flyer', 'Tidewater', 'Black Isle'];
const STARTER_CODES = ['DNF', 'OCS'];

function regattaScores(input, w = {}) {
  const entries = input.boats.length;
  const scores = new Map(input.boats.map(b => [b.sail, []]));
  const winners = [];
  for (const race of input.races) {
    const code = new Map(race.codes.map(c => [c.sail, c.code]));
    const dsq = s => code.get(s) === 'DSQ';
    const starters = (w.startersFinishersOnly ? 0 : race.codes.filter(c => STARTER_CODES.includes(c.code)).length)
      + race.finishers.filter(s => !(w.startersExcludeDsq && dsq(s))).length;
    const placed = w.dsqNoMoveUp ? race.finishers : race.finishers.filter(s => !dsq(s));
    winners.push({ race: race.race, sail: w.winnerFirstListed ? race.finishers[0] : placed[0] });
    for (const b of input.boats) {
      const c = code.get(b.sail);
      let pts, kind = 'place';
      if (c === 'DSQ') { pts = w.dsqStarters ? starters + 1 : entries + 1; kind = 'DSQ'; }
      else if (STARTER_CODES.includes(c)) pts = w.dnfEntries ? entries + 1 : starters + 1;
      else if (c === 'DNS') pts = w.dnsAsDnf ? starters + 1 : entries + 1;
      else if (!race.finishers.includes(b.sail)) pts = w.dncAsDnf ? starters + 1 : entries + 1;
      else {
        pts = placed.indexOf(b.sail) + 1;
        if (c === 'SCP') pts = w.penaltyNoCap ? pts + 3 : Math.min(pts + 3, starters + 1);
      }
      scores.get(b.sail).push({ pts, kind });
    }
  }
  return { scores, winners };
}

const regattaSeries = {
  id: 'regatta-series',
  family: 'series scoring',
  style: 'hard',
  split: 'study',
  outputs: [{ name: 'series.csv', format: 'csv' }, { name: 'race-winners.json', format: 'json' }],
  description: 'Score the club\'s autumn dinghy regatta series from the race officer\'s sheets. Read input.json in the working folder. It has boats (an array of {sail, name}, every boat entered in the series; sail numbers are unique whole numbers) and races (an array of {race, finishers, codes} in the order the races were sailed). finishers lists the sail numbers that crossed the finishing line, in crossing order. codes is an array of {sail, code}, where code is one of DNF (started but did not finish), OCS (over the line early at the start and did not restart), DNS (came out but did not start), DSQ (disqualified after a protest) or SCP (took a scoring penalty). A boat with DSQ or SCP is also in finishers; a boat with DNF, OCS or DNS is not. A boat that is neither in finishers nor in codes did not come to the starting area at all.\n\n'
    + 'The sailing instructions run to several pages; the parts that decide the results are these. The fleet is one design, so there is no handicap or rating correction, and wind, course and the time each race took make no difference. Boats count only if entered before the first warning signal, which every boat in boats was. Protest hearings are held after racing each day and their decisions are already in codes.\n\n'
    + 'Scoring is low point: in each race a boat scores points, and fewer is better. A finisher scores its finishing place, 1 point for first, 2 for second and so on. A disqualified boat is taken out of the finishing order, and every boat that crossed the line behind it moves up one place. The number of starters in a race is the number of boats in finishers (disqualified boats included) plus the boats coded DNF or OCS. A DNF or OCS boat scores the number of starters in that race plus 1. A DNS boat, a boat that did not come to the starting area, and a disqualified boat all score the number of boats entered in the series plus 1. A boat with a scoring penalty scores its finishing place plus 3, but never more than the number of starters plus 1; the penalty does not move any other boat.\n\n'
    + 'Once four or more races have been sailed, each boat discards its single worst race score; the series is never longer than five races, so there is never a second discard. A disqualification can never be discarded, so a disqualified boat discards its worst score from the other races. When a boat\'s worst discardable score appears in two races, the discard is the later of those races. A boat\'s total is the sum of all its race scores, and its net is the total minus the discard.\n\n'
    + 'The series is decided on net points, lowest first. If two boats have equal net points, list each boat\'s race scores from best to worst, leaving out the discard, and compare them one by one; the boat with the better (lower) score at the first difference goes ahead. If that does not separate them, the boat with the better score in the final race goes ahead, then in the race before that, and so on back to race 1, counting discarded scores this time. Boats that are still level go in ascending order of sail number. Ranks run 1, 2, 3 and so on and are never shared.\n\n'
    + 'Write series.csv beside input.json with the header rank,sail,boat, then r1, r2 and so on (one column per race), then total,net. There is one row per boat in rank order. Each race cell holds that race\'s points as a plain number, except that the discarded score is written in brackets, for example (8).\n\n'
    + 'Write race-winners.json beside input.json: a JSON array with one {race, sail} object per race, in race order, naming the boat that scored 1 point in that race.\n\n'
    + 'Example: with 8 boats entered, a race with 5 boats in finishers and one DNF has 6 starters. If the boat that crossed the line second is disqualified, it scores 9, the third boat across scores 2, and the DNF boat scores 7, as does a boat in that race that took a scoring penalty after crossing the line in fifth (4th place once the disqualified boat is taken out, plus 3 is 7).',
  scenario: 'Work out the standings for the club\'s autumn regatta series from the race sheets.',
  hint: 'series.csv and race-winners.json',
  conventions: [
    { id: 'dsq-moves-up', rule: 'Boats behind a disqualified boat move up one place.',
      wrongReadings: [{ name: 'places stay as crossed', wrong: { dsqNoMoveUp: true } }] },
    { id: 'starters-count', rule: 'Starters = finishers including DSQ, plus DNF and OCS boats.',
      wrongReadings: [{ name: 'starters are only the finishers', wrong: { startersFinishersOnly: true } }, { name: 'disqualified boats are not starters', wrong: { startersExcludeDsq: true } }] },
    { id: 'dnf-ocs-starters', rule: 'DNF and OCS score starters + 1.',
      wrongReadings: [{ name: 'DNF and OCS score entries + 1', wrong: { dnfEntries: true } }] },
    { id: 'non-starters-entries', rule: 'DNS and boats that did not come score entries + 1.',
      wrongReadings: [{ name: 'DNS scored like DNF', wrong: { dnsAsDnf: true } }, { name: 'absent boats scored like DNF', wrong: { dncAsDnf: true } }] },
    { id: 'dsq-entries', rule: 'A disqualified boat scores entries + 1.',
      wrongReadings: [{ name: 'DSQ scores starters + 1', wrong: { dsqStarters: true } }] },
    { id: 'penalty-capped', rule: 'A scoring penalty adds 3 places but never exceeds starters + 1.',
      wrongReadings: [{ name: 'penalty not capped', wrong: { penaltyNoCap: true } }] },
    { id: 'discard-from-four', rule: 'Four races sailed already earns a discard.',
      wrongReadings: [{ name: 'discard only after more than four races', wrong: { discardFromFive: true } }] },
    { id: 'dsq-not-discarded', rule: 'A disqualification is never discarded.',
      wrongReadings: [{ name: 'disqualification discarded like any score', wrong: { dsqDiscardable: true } }] },
    { id: 'discard-later-race', rule: 'When the worst score appears twice, the later race is the discard.',
      wrongReadings: [{ name: 'earlier race discarded', wrong: { discardEarlier: true } }] },
    { id: 'tie-best-scores', rule: 'Equal nets are first compared on kept scores, best to worst.',
      wrongReadings: [{ name: 'equal nets go straight to the final race', wrong: { tieSkipScores: true } }] },
    { id: 'tie-final-race', rule: 'Still equal: the final race, then backwards.',
      wrongReadings: [{ name: 'from race 1 forwards', wrong: { tieFirstRace: true } }] },
    { id: 'race-winner', rule: 'A race winner is the boat scoring 1 point.',
      wrongReadings: [{ name: 'first boat across the line', wrong: { winnerFirstListed: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From the race sheets in input.json, list every boat that was protested and disqualified or penalised, with the race number, and save it as protest-log.csv.' },
    { kind: 'topic-question', prompt: 'Why do most dinghy regattas use low-point scoring with discards rather than adding up finishing times?' },
  ],
  make: guarded(function build(r) {
    const sails = uniqueInts(r, 7, 1000, 9999);
    const names = r.sample(BOAT_NAMES, 7);
    const boats = sails.map((sail, i) => ({ sail, name: names[i] }));
    const [X, Y, W, Z, O, F, S] = r.shuffle(sails);
    const order = r.shuffle([0, 1, 2, 3]), dsqRace = order[0], dnfRace = order[1], absentRaces = [dsqRace, r.pick(order.slice(1))];
    // X and Y swap places in races 1-2 and 3-4, so they tie on every kept score and race 4 decides them, against race 1.
    const a = r.int(1, 2), c = r.int(1, 2), xy = [[a, a + 1], [a + 1, a], [c, c + 1], [c + 1, c]];
    const races = [0, 1, 2, 3].map(k => {
      const codes = [];
      const out = new Set();
      if (absentRaces.includes(k)) out.add(Z);
      if (k === dsqRace) { codes.push({ sail: O, code: 'OCS' }); out.add(O); out.add(W); }
      if (k === dnfRace) { codes.push({ sail: F, code: 'DNF' }, { sail: S, code: 'DNS' }); out.add(F); out.add(S); }
      const others = r.shuffle(sails.filter(s => s !== X && s !== Y && !out.has(s)));
      const n = others.length + 2;
      const placed = Array(n).fill(null);
      const [px, py] = xy[k];
      placed[px - 1] = X; placed[py - 1] = Y;
      let penalised = null;
      if (k === dnfRace) { penalised = others.pop(); placed[n - 1] = penalised; codes.push({ sail: penalised, code: 'SCP' }); }
      for (let i = 0; i < n; i++) if (placed[i] === null) placed[i] = others.pop();
      const finishers = k === dsqRace ? [W, ...placed] : placed;
      if (k === dsqRace) codes.push({ sail: W, code: 'DSQ' });
      return { race: k + 1, finishers, codes: r.shuffle(codes) };
    });
    return { boats: r.shuffle(boats), races };
  }, 4000),
  solve(input, w = {}) {
    const { scores, winners } = regattaScores(input, w);
    const nRaces = input.races.length;
    const rows = input.boats.map(b => {
      const list = scores.get(b.sail);
      let discard = -1;
      if (nRaces >= (w.discardFromFive ? 5 : 4)) {
        list.forEach((x, k) => {
          if (x.kind === 'DSQ' && !w.dsqDiscardable) return;
          if (discard < 0 || x.pts > list[discard].pts || (x.pts === list[discard].pts && !w.discardEarlier)) discard = k;
        });
      }
      const total = sum(list.map(x => x.pts));
      const net = total - (discard >= 0 ? list[discard].pts : 0);
      const kept = list.filter((_, k) => k !== discard).map(x => x.pts).sort((p, q) => p - q);
      return { sail: b.sail, name: b.name, list, discard, total, net, kept };
    });
    const byKept = (a, b) => { for (let i = 0; i < a.kept.length; i++) if (a.kept[i] !== b.kept[i]) return a.kept[i] - b.kept[i]; return 0; };
    const byRaces = (a, b) => {
      const ks = [...Array(nRaces).keys()];
      for (const k of w.tieFirstRace ? ks : ks.reverse()) if (a.list[k].pts !== b.list[k].pts) return a.list[k].pts - b.list[k].pts;
      return 0;
    };
    rows.sort((a, b) => (a.net - b.net) || (w.tieSkipScores ? 0 : byKept(a, b)) || byRaces(a, b) || (a.sail - b.sail));
    const header = ['rank', 'sail', 'boat', ...input.races.map((_, k) => `r${k + 1}`), 'total', 'net'];
    return {
      'series.csv': csv(header, rows.map((x, i) => [i + 1, x.sail, x.name, ...x.list.map((s, k) => k === x.discard ? `(${s.pts})` : s.pts), x.total, x.net])),
      'race-winners.json': json(winners),
    };
  },
};

// ---------------------------------------------------------------- 4. bouldering-scorecard (examples)
const CLIMBERS = ['Ines', 'Tomas', 'Bea', 'Kai', 'Lena', 'Ruben', 'Yara', 'Otto', 'Mira', 'Jonas', 'Ada', 'Felix', 'Noor', 'Sami', 'Greta', 'Hugo'];
const PROBLEMS = ['Slab', 'Roof', 'Arete', 'Crimp', 'Dyno', 'Pinch', 'Mantel', 'Sloper', 'Corner', 'Traverse'];

const boulderingScorecard = withBrief({
  id: 'bouldering-scorecard',
  family: 'attempt logs',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'standings.csv', format: 'csv' }],
  scenario: 'Turn the wall\'s attempt log into the standings for tonight\'s bouldering competition.',
  hint: 'standings.csv',
  examples: [
    { attempts: [
      { climber: 'Tomas', problem: 'Slab', result: 'fall' }, { climber: 'Bea', problem: 'Roof', result: 'fall' },
      { climber: 'Tomas', problem: 'Slab', result: 'top' }, { climber: 'Kai', problem: 'Slab', result: 'fall' },
      { climber: 'Bea', problem: 'Roof', result: 'top' }, { climber: 'Tomas', problem: 'Arete', result: 'top' },
      { climber: 'Lena', problem: 'Roof', result: 'top' }, { climber: 'Bea', problem: 'Slab', result: 'top' },
      { climber: 'Kai', problem: 'Roof', result: 'fall' }, { climber: 'Lena', problem: 'Roof', result: 'top' },
      { climber: 'Lena', problem: 'Arete', result: 'fall' }, { climber: 'Lena', problem: 'Arete', result: 'top' }] },
    { attempts: [
      { climber: 'Yara', problem: 'Crimp', result: 'fall' }, { climber: 'Ada', problem: 'Crimp', result: 'top' },
      { climber: 'Yara', problem: 'Crimp', result: 'fall' }, { climber: 'Otto', problem: 'Crimp', result: 'top' },
      { climber: 'Yara', problem: 'Crimp', result: 'top' }, { climber: 'Ada', problem: 'Dyno', result: 'fall' },
      { climber: 'Otto', problem: 'Dyno', result: 'fall' }, { climber: 'Ada', problem: 'Dyno', result: 'fall' },
      { climber: 'Otto', problem: 'Dyno', result: 'top' }, { climber: 'Yara', problem: 'Dyno', result: 'top' },
      { climber: 'Ada', problem: 'Dyno', result: 'fall' }] },
    { attempts: [
      { climber: 'Ruben', problem: 'Pinch', result: 'top' }, { climber: 'Mira', problem: 'Pinch', result: 'fall' },
      { climber: 'Ruben', problem: 'Pinch', result: 'fall' }, { climber: 'Ines', problem: 'Pinch', result: 'fall' },
      { climber: 'Mira', problem: 'Pinch', result: 'top' }, { climber: 'Ruben', problem: 'Mantel', result: 'fall' },
      { climber: 'Ines', problem: 'Mantel', result: 'fall' }, { climber: 'Mira', problem: 'Mantel', result: 'fall' },
      { climber: 'Felix', problem: 'Mantel', result: 'fall' }] },
  ],
  conventions: [
    { id: 'top-once', rule: 'A problem topped more than once counts as one top.',
      wrongReadings: [{ name: 'every top counts', wrong: { everyTop: true } }] },
    { id: 'attempts-to-top', rule: 'attempts adds, for each topped problem only, the tries up to and including its first top.',
      wrongReadings: [{ name: 'every logged try counts', wrong: { allAttempts: true } }, { name: 'every try on a topped problem, after the top too', wrong: { afterTop: true } },
        { name: 'only the falls before each top', wrong: { fallsOnly: true } }] },
    { id: 'no-top-listed', rule: 'Climbers without a top are listed with 0 and 0.',
      wrongReadings: [{ name: 'climbers without a top left out', wrong: { omitZero: true } }] },
    { id: 'standings-order', rule: 'More tops first; equal tops by fewer attempts; then by name.',
      wrongReadings: [{ name: 'equal tops by name only', wrong: { tiesName: true } }, { name: 'equal rows in first-seen order', wrong: { tiesFirstSeen: true } },
        { name: 'equal rows by who reached their tops sooner', wrong: { tiesReachedFirst: true } },
        { name: 'equal rows by fewer tries on the first problem topped', wrong: { tiesFirstTopTries: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From the attempt log in input.json, work out which problem was topped by the fewest climbers and save every problem with its count of climbers who topped it as problem-difficulty.csv.' },
    { kind: 'topic-question', prompt: 'In bouldering competitions, why do the rules reward reaching a zone hold as well as the top?' },
  ],
  make: guarded(function build(r) {
    const climbers = r.sample(CLIMBERS, 5), problems = r.sample(PROBLEMS, 3), seqs = [];
    const run = (climber, problem, results) => seqs.push(results.map(result => ({ climber, problem, result })));
    const tryProblem = (climber, problem) => {
      const shape = r.pick(['top', 'ft', 'fft', 'ff', 'f', 'tt', 'tf', 'ftt', 'fft', 'ft']);
      run(climber, problem, [...shape].map(ch => ch === 't' ? 'top' : 'fall'));
    };
    const [zero, ...rest] = climbers;
    for (const p of r.sample(problems, 2)) run(zero, p, Array(r.int(1, 2)).fill('fall'));
    // a and b tie on tops and attempts; b is seen first, tops first and needs fewer tries on its first top, but a comes first by name.
    const [a, b] = rest.splice(0, 2).sort(ascii), [p1, p2] = r.sample(problems, 2);
    run(b, p2, ['fall', 'top']); run(a, p1, ['fall', 'top']); run(a, p2, ['top']);
    for (const c of rest) for (const p of r.sample(problems, r.int(2, 3))) tryProblem(c, p);
    const merged = [{ climber: b, problem: p1, result: 'top' }];
    while (seqs.some(s => s.length)) merged.push(r.pick(seqs.filter(s => s.length)).shift());
    return { attempts: merged };
  }, 2000),
  solve(input, w = {}) {
    const people = new Map();
    input.attempts.forEach((a, i) => {
      if (!people.has(a.climber)) people.set(a.climber, { name: a.climber, first: i, problems: new Map(), reached: -1, firstTopTries: 0 });
      const c = people.get(a.climber), p = c.problems.get(a.problem) ?? { n: 0, firstTop: 0, tops: 0 };
      p.n++;
      if (a.result === 'top') { p.tops++; if (!p.firstTop) { p.firstTop = p.n; c.reached = i; c.firstTopTries ||= p.n; } else if (w.everyTop) c.reached = i; }
      c.problems.set(a.problem, p);
    });
    const rows = [...people.values()].map(c => {
      const ps = [...c.problems.values()];
      const tops = sum(ps.map(p => w.everyTop ? p.tops : p.firstTop ? 1 : 0));
      const attempts = sum(ps.map(p => w.allAttempts ? p.n : !p.firstTop ? 0 : w.afterTop ? p.n : w.fallsOnly ? p.firstTop - 1 : p.firstTop));
      return { name: c.name, first: c.first, reached: c.reached, firstTopTries: c.firstTopTries, tops, attempts };
    }).filter(x => x.tops > 0 || !w.omitZero);
    rows.sort((a, b) => (b.tops - a.tops) || (w.tiesName ? 0 : a.attempts - b.attempts)
      || (w.tiesFirstSeen ? a.first - b.first : w.tiesReachedFirst ? a.reached - b.reached : w.tiesFirstTopTries ? a.firstTopTries - b.firstTopTries : 0)
      || ascii(a.name, b.name));
    return { 'standings.csv': csv(['climber', 'tops', 'attempts'], rows.map(x => [x.name, x.tops, x.attempts])) };
  },
}, 'Score a bouldering competition from the wall\'s attempt log. Read input.json in the working folder. It has attempts, an array of {climber, problem, result} listed as they happened on the wall, where result is "top" when the climber reached the top hold and "fall" when they came off. Climber and problem names are always written the same way. Write standings.csv beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 5. swim-heats (examples)
const SWIMMERS = ['Abby Young', 'Ben Carter', 'Cara Doyle', 'Dev Anand', 'Ella Brooks', 'Finn Avery', 'Gina Moss', 'Hana Ito', 'Ivan Petrov',
  'Jade Wells', 'Kyle Ross', 'Lara Diaz', 'Milo Grant', 'Nora Eads', 'Owen Fisher', 'Pia Clark', 'Quinn Boyd', 'Rosa Hale', 'Theo Adams', 'Zoe Banks'];
const surname = n => n.split(' ')[1];

function laneOrder(n, w) {
  if (w.lanesInOrder) return Array.from({ length: n }, (_, i) => i + 1);
  const centre = w.mirrorLanes ? Math.floor(n / 2) + 1 : Math.ceil(n / 2), out = [centre];
  const leftFirst = w.leftFirst || w.mirrorLanes;
  for (let d = 1; out.length < n; d++) for (const lane of leftFirst ? [centre - d, centre + d] : [centre + d, centre - d])
    if (lane >= 1 && lane <= n && out.length < n) out.push(lane);
  return out;
}

const swimHeats = withBrief({
  id: 'swim-heats',
  family: 'seeding & draws',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'heats.csv', format: 'csv' }],
  scenario: 'Seed this event into heats and lanes for the club swimming gala.',
  hint: 'heats.csv',
  examples: [
    { lanes: 6, swimmers: [
      { name: 'Rosa Hale', entry: 38 }, { name: 'Ben Carter', entry: 33 }, { name: 'Milo Grant', entry: 41 }, { name: 'Ella Brooks', entry: 35 },
      { name: 'Kyle Ross', entry: 36 }, { name: 'Abby Young', entry: 31 }, { name: 'Theo Adams', entry: 44 }, { name: 'Jade Wells', entry: 34 },
      { name: 'Finn Avery', entry: 39 }] },
    { lanes: 5, swimmers: [
      { name: 'Owen Fisher', entry: 29 }, { name: 'Lara Diaz', entry: null }, { name: 'Hana Ito', entry: 32 }, { name: 'Zoe Banks', entry: 30 },
      { name: 'Dev Anand', entry: 32 }, { name: 'Pia Clark', entry: 34 }, { name: 'Gina Moss', entry: null }, { name: 'Cara Doyle', entry: 31 }] },
    { lanes: 6, swimmers: [
      { name: 'Quinn Boyd', entry: 40 }, { name: 'Ivan Petrov', entry: 37 }, { name: 'Rosa Hale', entry: null }, { name: 'Nora Eads', entry: 37 },
      { name: 'Abby Young', entry: 42 }, { name: 'Milo Grant', entry: 36 }, { name: 'Theo Adams', entry: null }, { name: 'Finn Avery', entry: 37 },
      { name: 'Ella Brooks', entry: 39 }, { name: 'Ben Carter', entry: null }] },
  ],
  conventions: [
    { id: 'centre-out-lanes', rule: 'Within a heat the fastest swims the centre lane (lane 3 of 5 or 6), then lane 4, 2, 5, 1, 6.',
      wrongReadings: [{ name: 'lanes filled from lane 1', wrong: { lanesInOrder: true } }, { name: 'centre out, left side first', wrong: { leftFirst: true } },
        { name: 'right-of-centre lane first, then left first', wrong: { mirrorLanes: true } }] },
    { id: 'fastest-last-heat', rule: 'The fastest swimmers fill the final heat; heat 1 holds the slowest leftovers and is the short heat.',
      wrongReadings: [{ name: 'fastest swimmers in heat 1', wrong: { fastestFirstHeat: true } }, { name: 'heats filled from the slowest, final heat short', wrong: { slowestFill: true } }] },
    { id: 'no-time-slowest', rule: 'Swimmers without an entry time are seeded as the slowest and shown as NT.',
      wrongReadings: [{ name: 'swimmers without a time left out', wrong: { omitNoTime: true } }] },
    { id: 'equal-by-name', rule: 'Equal entry times, and swimmers without times, go in full-name order.',
      wrongReadings: [{ name: 'equal times in input order', wrong: { tiesInput: true } }, { name: 'equal times in reverse input order', wrong: { tiesReverse: true } },
        { name: 'equal times by surname', wrong: { tiesSurname: true } }] },
    { id: 'rows-by-lane', rule: 'Rows by heat, then lane number.',
      wrongReadings: [{ name: 'rows by heat, then seed', wrong: { rowsBySeed: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the entries in input.json, work out the average entry time of the swimmers who have one and save it as entry-average.json.' },
    { kind: 'topic-question', prompt: 'Why do swimming galas put the fastest swimmers in the middle lanes of the pool?' },
  ],
  make: guarded(function build(r) {
    const lanes = r.pick([5, 6]), count = lanes + r.int(3, lanes - 1), names = r.sample(SWIMMERS, count);
    const tie = r.int(30, 40), swimmers = names.map(name => ({ name, entry: r.int(28, 46) }));
    swimmers[0].entry = tie; swimmers[1].entry = tie; swimmers[2].entry = r.pick([tie, r.int(28, 46)]);
    swimmers[count - 1].entry = null; swimmers[count - 2].entry = null;
    if (r.int(0, 1)) swimmers[count - 3].entry = null;
    return { lanes, swimmers: r.shuffle(swimmers) };
  }, 2000),
  solve(input, w = {}) {
    const tieBreak = (a, b) => w.tiesInput ? a.i - b.i : w.tiesReverse ? b.i - a.i : w.tiesSurname ? ascii(surname(a.name), surname(b.name)) || ascii(a.name, b.name) : ascii(a.name, b.name);
    const all = input.swimmers.map((s, i) => ({ ...s, i }));
    const seeded = [...all.filter(s => s.entry !== null).sort((a, b) => (a.entry - b.entry) || tieBreak(a, b)),
      ...(w.omitNoTime ? [] : all.filter(s => s.entry === null).sort(tieBreak))];
    const L = input.lanes, heats = Math.ceil(seeded.length / L), pattern = laneOrder(L, w), rows = [];
    const chunks = [];
    if (w.slowestFill) { const slow = [...seeded].reverse(); for (let h = 0; h < heats; h++) chunks.push({ heat: h + 1, swimmers: slow.slice(h * L, h * L + L).reverse() }); }
    else for (let j = 0; j < heats; j++) chunks.push({ heat: w.fastestFirstHeat ? j + 1 : heats - j, swimmers: seeded.slice(j * L, j * L + L) });
    for (const c of chunks) c.swimmers.forEach((s, k) => rows.push({ heat: c.heat, lane: pattern[k], seed: k, s }));
    rows.sort((a, b) => (a.heat - b.heat) || (w.rowsBySeed ? a.seed - b.seed : a.lane - b.lane));
    return { 'heats.csv': csv(['heat', 'lane', 'swimmer', 'entry'], rows.map(x => [x.heat, x.lane, x.s.name, x.s.entry ?? 'NT'])) };
  },
}, 'Seed the swimmers entered in one event at a club swimming gala into heats and lanes. Read input.json in the working folder. It has lanes (how many lanes the pool has) and swimmers, an array of {name, entry}, where entry is the swimmer\'s entry time in whole seconds, or null when they have no recorded time. Names are unique. Write heats.csv beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 6. angling-match (examples)
const ANGLERS = ['Bill Hogg', 'Carol Pike', 'Des Tanner', 'Effie Marsh', 'Glen Rudd', 'Hattie Crane', 'Ian Bream', 'Josie Weir', 'Ken Lomax',
  'Lorna Fyfe', 'Mick Arden', 'Nell Sutton', 'Pat Gorman', 'Ray Sillitoe'];

const anglingMatch = withBrief({
  id: 'angling-match',
  family: 'weigh-ins',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'match-results.csv', format: 'csv' }],
  scenario: 'Work out the results of Sunday\'s club angling match from the weigh-in sheet.',
  hint: 'match-results.csv',
  examples: [
    { minLength: 30, catches: [
      { angler: 'Josie Weir', lengthCm: 34, grams: 520 }, { angler: 'Bill Hogg', lengthCm: 41, grams: 900 },
      { angler: 'Josie Weir', lengthCm: 30, grams: 560 }, { angler: 'Bill Hogg', lengthCm: 29, grams: 610 },
      { angler: 'Josie Weir', lengthCm: 38, grams: 700 }, { angler: 'Ken Lomax', lengthCm: 26, grams: 400 },
      { angler: 'Josie Weir', lengthCm: 33, grams: 480 }, { angler: 'Bill Hogg', lengthCm: 36, grams: 650 }] },
    { minLength: 25, catches: [
      { angler: 'Glen Rudd', lengthCm: 28, grams: 300 }, { angler: 'Nell Sutton', lengthCm: 31, grams: 900 },
      { angler: 'Carol Pike', lengthCm: 40, grams: 1000 }, { angler: 'Nell Sutton', lengthCm: 27, grams: 400 },
      { angler: 'Glen Rudd', lengthCm: 35, grams: 800 }, { angler: 'Carol Pike', lengthCm: 25, grams: 300 },
      { angler: 'Glen Rudd', lengthCm: 30, grams: 500 }, { angler: 'Nell Sutton', lengthCm: 24, grams: 350 },
      { angler: 'Carol Pike', lengthCm: 26, grams: 250 }, { angler: 'Nell Sutton', lengthCm: 29, grams: 300 }] },
    { minLength: 20, catches: [
      { angler: 'Pat Gorman', lengthCm: 22, grams: 200 }, { angler: 'Effie Marsh', lengthCm: 19, grams: 150 },
      { angler: 'Ian Bream', lengthCm: 21, grams: 180 }, { angler: 'Pat Gorman', lengthCm: 24, grams: 260 },
      { angler: 'Ian Bream', lengthCm: 25, grams: 640 }, { angler: 'Lorna Fyfe', lengthCm: 20, grams: 170 },
      { angler: 'Pat Gorman', lengthCm: 20, grams: 140 }, { angler: 'Lorna Fyfe', lengthCm: 23, grams: 240 },
      { angler: 'Pat Gorman', lengthCm: 26, grams: 320 }, { angler: 'Ian Bream', lengthCm: 18, grams: 120 }] },
  ],
  conventions: [
    { id: 'size-limit-inclusive', rule: 'A fish exactly minLength long counts; shorter fish do not.',
      wrongReadings: [{ name: 'fish at exactly the limit do not count', wrong: { limitExclusive: true } }] },
    { id: 'heaviest-three', rule: 'Each angler\'s weight is their three heaviest legal fish.',
      wrongReadings: [{ name: 'every legal fish added', wrong: { allFish: true } }, { name: 'the three legal fish weighed earliest', wrong: { earliestThree: true } },
        { name: 'the three longest legal fish', wrong: { longestThree: true } }] },
    { id: 'fish-counted', rule: 'The fish column counts only the fish that made the weight (at most three).',
      wrongReadings: [{ name: 'every legal fish counted in the fish column', wrong: { fishAllLegal: true } }] },
    { id: 'blank-anglers-dropped', rule: 'Anglers with no legal fish are left out.',
      wrongReadings: [{ name: 'listed with zero', wrong: { listBlank: true } }] },
    { id: 'results-order', rule: 'Heaviest weight first, whatever the number of fish; equal weights by the bigger single fish, then name.',
      wrongReadings: [{ name: 'more fish first, then weight', wrong: { countFirst: true } }, { name: 'equal weights by name', wrong: { tiesName: true } },
        { name: 'equal weights in weigh-in order', wrong: { tiesWeighIn: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the weigh-in sheet in input.json, list every fish that was under the club\'s size limit with who caught it, and save the list as undersized.csv.' },
    { kind: 'topic-question', prompt: 'Why do coarse angling clubs set a minimum size for fish that count in a match?' },
  ],
  make: guarded(function build(r) {
    const minLength = r.pick([20, 25, 30]), names = r.sample(ANGLERS, 6), catches = [];
    const fish = (angler, legal, grams) => catches.push({ angler, lengthCm: typeof legal === 'number' ? legal : legal === 'at' ? minLength : legal ? minLength + r.int(1, 14) : minLength - r.int(1, 5), grams });
    const g = () => 10 * r.int(12, 95);
    const [x, y, blank, pair, ...rest] = names;
    // x and y finish level on weight; y's biggest fish is smaller.
    const y3 = [10 * r.int(60, 90), 10 * r.int(35, 55), 10 * r.int(15, 30)], d = 10 * r.int(2, 10);
    const x3 = [y3[0] + d, y3[1], y3[2] - d];
    fish(y, true, y3[0]); fish(y, true, y3[1]); fish(y, 'at', y3[2]); fish(y, false, g());
    // x's fourth fish is the longest but the lightest, so it never makes the weight.
    fish(x, true, x3[1]); fish(x, minLength + 15, Math.max(10, x3[2] - 10 * r.int(1, 4))); fish(x, true, x3[0]); fish(x, true, x3[2]);
    // pair has only two fish but outweighs x and y.
    const p1 = 10 * r.int(50, 90); fish(pair, true, p1); fish(pair, true, sum(y3) - p1 + 10 * r.int(1, 15));
    fish(blank, false, g()); if (r.int(0, 1)) fish(blank, false, g());
    for (const a of rest) for (let k = r.int(2, 5); k > 0; k--) fish(a, r.pick([true, true, true, false, 'at']), g());
    // weigh-in order: shuffle catches but keep each angler's fish in the order generated
    const queues = names.map(n => catches.filter(c => c.angler === n)), out = [];
    while (queues.some(q => q.length)) out.push(r.pick(queues.filter(q => q.length)).shift());
    return { minLength, catches: out };
  }, 2000),
  solve(input, w = {}) {
    const anglers = new Map();
    input.catches.forEach((c, i) => {
      if (!anglers.has(c.angler)) anglers.set(c.angler, { name: c.angler, first: i, legal: [] });
      if (w.limitExclusive ? c.lengthCm > input.minLength : c.lengthCm >= input.minLength) anglers.get(c.angler).legal.push(c);
    });
    const rows = [...anglers.values()].map(a => {
      const byLen = [...a.legal].sort((p, q) => q.lengthCm - p.lengthCm || q.grams - p.grams);
      const counted = (w.allFish ? a.legal : w.earliestThree ? a.legal.slice(0, 3) : w.longestThree ? byLen.slice(0, 3)
        : [...a.legal].sort((p, q) => q.grams - p.grams).slice(0, 3)).map(f => f.grams);
      return { ...a, fish: w.fishAllLegal ? a.legal.length : counted.length, weight: sum(counted), big: counted.length ? Math.max(...counted) : 0 };
    }).filter(a => a.legal.length > 0 || w.listBlank);
    rows.sort((a, b) => (w.countFirst ? b.fish - a.fish : 0) || (b.weight - a.weight)
      || (w.tiesName ? 0 : w.tiesWeighIn ? a.first - b.first : b.big - a.big) || ascii(a.name, b.name));
    return { 'match-results.csv': csv(['angler', 'fish', 'grams'], rows.map(a => [a.name, a.fish, a.weight])) };
  },
}, 'Work out the result of a club angling match from the weigh-in sheet. Read input.json in the working folder. It has minLength (the club\'s size limit, in centimetres) and catches, an array of {angler, lengthCm, grams} with one entry per fish, listed as the fish were weighed. Write match-results.csv beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 7. road-race-results (examples)
const RUNNERS = ['Aoife Kane', 'Brian Toal', 'Ciara Nolan', 'Declan Roe', 'Emer Long', 'Fergal Daly', 'Grainne Hurst', 'Hugh Moran',
  'Iris Kelleher', 'Jack Furlong', 'Kate Mallon', 'Liam Sheedy', 'Maeve Corr', 'Niamh Lacey', 'Oisin Barr', 'Paddy Crowe'];

const roadRaceResults = withBrief({
  id: 'road-race-results',
  family: 'race timing',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'race-results.csv', format: 'csv' }],
  scenario: 'Produce the results sheet for this morning\'s club road race.',
  hint: 'race-results.csv',
  examples: [
    { waves: [{ wave: 'A', start: '09:00' }, { wave: 'B', start: '09:10' }], runners: [
      { bib: 12, name: 'Maeve Corr', wave: 'A', finish: '09:44' }, { bib: 7, name: 'Hugh Moran', wave: 'B', finish: '09:52' },
      { bib: 31, name: 'Aoife Kane', wave: 'A', finish: '09:47' }, { bib: 4, name: 'Liam Sheedy', wave: 'B', finish: '09:51' },
      { bib: 26, name: 'Emer Long', wave: 'A', finish: null }, { bib: 18, name: 'Jack Furlong', wave: 'B', finish: '10:05' }] },
    { waves: [{ wave: 'A', start: '10:00' }, { wave: 'B', start: '10:15' }, { wave: 'C', start: '10:30' }], runners: [
      { bib: 105, name: 'Brian Toal', wave: 'C', finish: '11:16' }, { bib: 9, name: 'Niamh Lacey', wave: 'A', finish: '10:51' },
      { bib: 64, name: 'Declan Roe', wave: 'B', finish: '11:01' }, { bib: 88, name: 'Ciara Nolan', wave: 'A', finish: '10:46' },
      { bib: 23, name: 'Kate Mallon', wave: 'C', finish: '11:21' }, { bib: 71, name: 'Grainne Hurst', wave: 'B', finish: null },
      { bib: 40, name: 'Oisin Barr', wave: 'A', finish: '10:58' }, { bib: 15, name: 'Paddy Crowe', wave: 'B', finish: null }] },
    { waves: [{ wave: 'A', start: '08:30' }, { wave: 'B', start: '08:40' }], runners: [
      { bib: 52, name: 'Fergal Daly', wave: 'A', finish: '09:20' }, { bib: 33, name: 'Iris Kelleher', wave: 'B', finish: '09:30' },
      { bib: 61, name: 'Emer Long', wave: 'B', finish: '09:30' }, { bib: 8, name: 'Hugh Moran', wave: 'A', finish: '09:25' },
      { bib: 19, name: 'Aoife Kane', wave: 'A', finish: '09:33' }] },
  ],
  conventions: [
    { id: 'own-wave-time', rule: 'A runner\'s minutes run from their own wave\'s start.',
      wrongReadings: [{ name: 'minutes from the earliest wave', wrong: { gunTime: true } }] },
    { id: 'order-by-minutes', rule: 'Rows by minutes, quickest first, not by finishing clock time.',
      wrongReadings: [{ name: 'rows by clock time at the finish', wrong: { byClock: true } }] },
    { id: 'shared-place-skips', rule: 'Equal minutes share a place and the next place is skipped (1, 2, 2, 4).',
      wrongReadings: [{ name: 'next place not skipped (1, 2, 2, 3)', wrong: { dense: true } }, { name: 'places never shared', wrong: { distinct: true } }] },
    { id: 'bib-tiebreak', rule: 'Equal minutes, and non-finishers, are listed by bib number.',
      wrongReadings: [{ name: 'in input order', wrong: { tiesInput: true } }, { name: 'by name', wrong: { tiesName: true } }] },
    { id: 'dnf-listed', rule: 'Non-finishers are listed after everyone else as DNF with blank minutes.',
      wrongReadings: [{ name: 'non-finishers left out', wrong: { omitDnf: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using input.json, count how many runners set off in each wave and how many of them crossed the line, and save it as wave-turnout.csv.' },
    { kind: 'topic-question', prompt: 'Why do big road races send runners off in waves instead of all at once?' },
  ],
  make: guarded(function build(r) {
    const base = 8 * 60 + 15 * r.int(0, 8), gaps = [0, 5 * r.int(1, 3), 5 * r.int(4, 6)].slice(0, r.int(2, 3));
    const waves = gaps.map((g, i) => ({ wave: 'ABC'[i], start: hhmm(base + g) }));
    const names = r.sample(RUNNERS, 8), bibs = uniqueInts(r, 8, 1, 120);
    const runners = names.map((name, i) => {
      const k = i === 0 ? 0 : i === 1 ? waves.length - 1 : r.int(0, waves.length - 1);
      return { bib: bibs[i], name, wave: waves[k].wave, net: r.int(36, 64), k };
    });
    runners[1].net = runners[0].net; // same minutes from different waves
    if (r.int(0, 1)) runners[2].net = runners[0].net;
    runners[6].net = null; runners[7].net = r.pick([null, runners[7].net]);
    return { waves, runners: r.shuffle(runners).map(x => ({ bib: x.bib, name: x.name, wave: x.wave, finish: x.net === null ? null : hhmm(base + gaps[x.k] + x.net) })) };
  }, 2000),
  solve(input, w = {}) {
    const start = Object.fromEntries(input.waves.map(x => [x.wave, toMin(x.start)])), gun = Math.min(...Object.values(start));
    const tie = (a, b) => w.tiesInput ? a.i - b.i : w.tiesName ? ascii(a.name, b.name) : a.bib - b.bib;
    const all = input.runners.map((x, i) => ({ ...x, i }));
    const done = all.filter(x => x.finish !== null).map(x => ({ ...x, clock: toMin(x.finish), mins: toMin(x.finish) - (w.gunTime ? gun : start[x.wave]) }))
      .sort((a, b) => (w.byClock ? a.clock - b.clock : a.mins - b.mins) || tie(a, b));
    let place = 0;
    const rows = done.map((x, i) => {
      if (w.distinct || i === 0 || x.mins !== done[i - 1].mins) place = w.dense ? place + 1 : i + 1;
      return [place, x.bib, x.name, x.mins];
    });
    if (!w.omitDnf) for (const x of all.filter(y => y.finish === null).sort(tie)) rows.push(['DNF', x.bib, x.name, '']);
    return { 'race-results.csv': csv(['place', 'bib', 'name', 'minutes'], rows) };
  },
}, 'Produce the results of a club road race whose runners set off in waves. Read input.json in the working folder. It has waves, an array of {wave, start} giving each wave\'s start as a 24-hour HH:MM time, and runners, an array of {bib, name, wave, finish}, where finish is the HH:MM clock time at which the runner crossed the line, or null when they did not finish. Bibs are unique whole numbers. Write race-results.csv beside input.json. '
  + EXAMPLES_OUTRO);

const B = defineBatch({ batch: 3, tasks: [golfStableford, cinemaShowtimes, regattaSeries, boulderingScorecard, swimHeats, anglingMatch, roadRaceResults],
  topicWords: ['golf', 'stableford', 'regatta', 'dinghy', 'boulder', 'swimm', 'angler', 'angling', 'road race', 'wave start', 'cinema', 'showtime'] });
export const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, task, outputsFor, promptFor, makeCase, nearMisses, wrongReadings } = B;
