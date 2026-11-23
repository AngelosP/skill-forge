// PILOT example-driven tasks. They exist only to measure how often each creator writes a flawed draft (and
// possibly to tune Skillforge), so they must NEVER appear in the final study. They live in their own module
// and are not part of tasks.mjs's TASKS. To run them, point the runner at this module:
//   node run.mjs plan --tasks-module tests/benchmarks/creator-comparison/head-to-head/tasks-pilot.mjs --tasks naming-poll,...
// Each brief is a short statement of the goal plus worked examples, and the examples are the only place
// the hidden rules appear. Output files are produced by solve(), so a brief can never drift from its key.
// Every wrong reading must contradict a worked example and change every hidden case (tasks-pilot.test.mjs).
import { makeCase as deliveryMakeCase, promptFor as deliveryPromptFor, outputsFor as deliveryOutputsFor } from '../delivery/tasks.mjs';
import { json, csv, ascii, guarded, wrongReadings } from './tasks-common.mjs';
import { withBrief } from './tasks-examples.mjs';

const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const OUTRO = 'The worked examples below show exactly what the output must contain; produce the same for any input of this shape.';

// ---------------------------------------------------------------- P1. naming-poll
const PLACES = ['Willow Park', 'Ash Court', 'Elm Commons', 'Ridge Green', 'Harbour Walk', 'Fern Close', 'Cedar Row', 'Mill Lane',
  'Quarry Gardens', 'Orchard Rise', 'Beacon Yard', 'Linden Square', 'Poppy Field', 'Heath End'];
const WRITE_INS = ['Kings Yard', 'Station Square', 'Sunny Corner', 'The Patch', 'Green Acre', 'Hilltop Plot'];
const MEMBERS = ['nadia', 'omar', 'pete', 'ruth', 'ann', 'ben', 'cara', 'dev', 'eli', 'fay', 'gus', 'hal', 'ivo', 'jen', 'kit', 'lou', 'mo', 'sol'];

const namingPoll = withBrief({
  id: 'naming-poll',
  family: 'votes & elections',
  style: 'examples',
  split: 'pilot',
  outputs: [{ name: 'poll-results.json', format: 'json' }],
  scenario: 'Count the votes in the community garden naming poll.',
  hint: 'poll-results.json',
  examples: [
    { options: ['Willow Park', 'Ash Court', 'Elm Commons'], ballots: [
      { member: 'nadia', choice: 'Willow Park' }, { member: 'omar', choice: 'Ash Court' }, { member: 'nadia', choice: 'Ash Court' },
      { member: 'pete', choice: 'Elm Commons' }, { member: 'ruth', choice: 'Elm Commons' }] },
    { options: ['Ridge Green', 'Harbour Walk', 'Fern Close', 'Cedar Row'], ballots: [
      { member: 'ann', choice: 'Fern Close' }, { member: 'ben', choice: 'Ridge Green' }, { member: 'dev', choice: 'Fern Close' },
      { member: 'cara', choice: 'Ridge Green' }, { member: 'eli', choice: 'Cedar Row' }] },
    { options: ['Mill Lane', 'Quarry Gardens'], ballots: [
      { member: 'fay', choice: 'Mill Lane' }, { member: 'gus', choice: 'Kings Yard' }, { member: 'fay', choice: 'Station Square' },
      { member: 'gus', choice: 'Quarry Gardens' }, { member: 'hal', choice: 'Mill Lane' }, { member: 'ivo', choice: 'Quarry Gardens' }] },
  ],
  conventions: [
    { id: 'last-ballot-counts', rule: 'A member who hands in several ballots is counted once, by their last ballot.',
      wrongReadings: [{ name: 'first ballot counts', wrong: { repeat: 'first' } }, { name: 'every ballot counts', wrong: { repeat: 'all' } }] },
    { id: 'write-in-spoils', rule: 'A choice that is not one of the options is spoiled; a member whose last ballot is spoiled counts as one spoiled vote, even if an earlier ballot was valid.',
      wrongReadings: [{ name: 'falls back to the last valid ballot', wrong: { fallbackValid: true } }, { name: 'spoiled counts every invalid ballot', wrong: { spoiledBallots: true } }] },
    { id: 'zero-options-listed', rule: 'Every option is listed, with 0 when nobody chose it.',
      wrongReadings: [{ name: 'options without votes left out', wrong: { omitZeros: true } }] },
    { id: 'result-order', rule: 'Most votes first; equal votes keep the order of the options list.',
      wrongReadings: [{ name: 'equal votes in alphabetical order', wrong: { tiesAlpha: true } }, { name: 'equal votes: whichever reached the total first', wrong: { tiesReachedFirst: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the ballots in input.json, list the members who handed in more than one ballot and save them as repeat-voters.json.' },
    { kind: 'topic-question', prompt: 'For a small residents\' group choosing between a handful of names, is a simple show of hands fairer than letting people rank the names?' },
  ],
  make: guarded(function build(r) {
    const options = r.sample(PLACES, 4), voters = r.sample(MEMBERS, r.int(7, 9)), writeIns = r.shuffle(WRITE_INS);
    const popular = () => r.pick([options[0], options[0], options[1], options[1], options[2], options[3]]);
    const ballots = voters.map(member => ({ member, choice: popular() }));
    const later = (member, choice) => {
      const after = ballots.findIndex(b => b.member === member) + 1;
      ballots.splice(r.int(after, ballots.length), 0, { member, choice });
    };
    const [a, b, c] = r.sample(voters, 3);
    later(a, writeIns.pop());                                   // a valid ballot, then a spoiled one
    ballots[ballots.findIndex(x => x.member === b)].choice = writeIns.pop(); later(b, popular()); // spoiled, then valid
    later(c, popular());                                        // changed their mind
    return { options, ballots };
  }, 2000),
  solve(input, w = {}) {
    const valid = c => input.options.includes(c), counted = [];
    const members = [...new Set(input.ballots.map(b => b.member))], ballots = input.ballots.map((b, at) => ({ ...b, at }));
    if (w.repeat === 'all') counted.push(...ballots);
    else for (const m of members) {
      const mine = ballots.filter(b => b.member === m);
      const pick = w.fallbackValid ? mine.filter(b => valid(b.choice)).at(-1) : w.repeat === 'first' ? mine[0] : mine.at(-1);
      counted.push(pick ?? mine.at(-1));
    }
    const spoiled = w.spoiledBallots ? ballots.filter(b => !valid(b.choice)).length : counted.filter(b => !valid(b.choice)).length;
    // reached: when the option got its last counted vote, for the "whoever reached the total first" reading
    const results = input.options.map((option, i) => { const mine = counted.filter(b => b.choice === option);
      return { option, votes: mine.length, i, reached: mine.length ? Math.max(...mine.map(b => b.at)) : Infinity }; })
      .filter(x => x.votes > 0 || !w.omitZeros)
      .sort((x, y) => (y.votes - x.votes) || (w.tiesAlpha ? ascii(x.option, y.option) : w.tiesReachedFirst ? (x.reached - y.reached) || (x.i - y.i) : x.i - y.i));
    return { 'poll-results.json': json({ results: results.map(({ option, votes }) => ({ option, votes })), spoiled }) };
  },
}, 'A residents\' association is choosing a name for its new community garden. Read input.json in the working folder. It has options (the names printed on the ballot paper) and ballots (an array of {member, choice}, listed as they arrived). Members could hand in a fresh ballot at any time before the poll closed, and could write in a name of their own instead of choosing one of the options. Write poll-results.json beside input.json. '
  + OUTRO);

// ---------------------------------------------------------------- P2. car-park-fees
const plate = r => `${String.fromCharCode(65 + r.int(0, 25))}${String.fromCharCode(65 + r.int(0, 25))}-${r.int(100, 999)}`;

const carParkFees = withBrief({
  id: 'car-park-fees',
  family: 'pricing & fees',
  style: 'examples',
  split: 'pilot',
  outputs: [{ name: 'parking-charges.csv', format: 'csv' }],
  scenario: 'Work out what each car owes for its stay in the car park.',
  hint: 'parking-charges.csv',
  examples: [
    { cars: [{ plate: 'AB-101', in: '08:00', out: '08:15' }, { plate: 'AB-202', in: '08:00', out: '08:16' }, { plate: 'AB-303', in: '09:10', out: '10:20' }] },
    { cars: [{ plate: 'CD-637', in: '12:00', out: '14:00' }, { plate: 'CD-410', in: '10:00', out: '11:00' }, { plate: 'CD-522', in: '07:30', out: '13:45' }] },
    { cars: [{ plate: 'EF-904', in: '14:05', out: '14:20' }, { plate: 'EF-915', in: '06:00', out: '09:00' }, { plate: 'EF-926', in: '11:50', out: '16:00' }] },
  ],
  conventions: [
    { id: 'free-limit-inclusive', rule: 'Stays of up to and including 15 minutes are free.',
      wrongReadings: [{ name: 'a 15-minute stay pays', wrong: { graceExclusive: true } }] },
    { id: 'whole-stay-charged', rule: 'A longer stay pays for all of its minutes; the free 15 minutes are not taken off.',
      wrongReadings: [{ name: 'free minutes taken off', wrong: { graceDeducted: true } }] },
    { id: 'started-hours', rule: '$3 for every started hour (61 minutes is two hours).',
      wrongReadings: [{ name: 'completed hours only', wrong: { hours: 'completed' } }, { name: 'nearest hour', wrong: { hours: 'nearest' } }] },
    { id: 'day-cap', rule: 'No stay pays more than $12.',
      wrongReadings: [{ name: 'no cap', wrong: { noCap: true } }] },
    { id: 'input-order', rule: 'One row per car, in the same order as the input.',
      wrongReadings: [{ name: 'rows sorted by plate', wrong: { byPlate: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From input.json, work out how many cars were parked at the busiest moment of the day and save it as peak-occupancy.json.' },
    { kind: 'topic-question', prompt: 'Why do some car parks charge a flat daily rate while others charge by the hour?' },
  ],
  make: guarded(function build(r) {
    const stays = [15, r.int(16, 25), r.int(61, 75), r.int(241, 400), 60 * r.int(1, 3), r.int(26, 230)];
    const cars = r.shuffle(stays).map(m => { const start = 6 * 60 + 5 * r.int(0, 60); return { plate: plate(r), in: hhmm(start), out: hhmm(start + m) }; });
    return { cars };
  }),
  solve(input, w = {}) {
    const rows = input.cars.map(c => {
      const m = toMin(c.out) - toMin(c.in);
      if (w.graceExclusive ? m < 15 : m <= 15) return [c.plate, m, 0];
      const billable = w.graceDeducted ? m - 15 : m;
      const hours = w.hours === 'completed' ? Math.floor(billable / 60) : w.hours === 'nearest' ? Math.floor((billable + 30) / 60) : Math.ceil(billable / 60);
      return [c.plate, m, w.noCap ? 3 * hours : Math.min(12, 3 * hours)];
    });
    if (w.byPlate) rows.sort((a, b) => ascii(a[0], b[0]));
    return { 'parking-charges.csv': csv(['plate', 'minutes', 'charge'], rows) };
  },
}, 'A small car park charges each car for its stay. Read input.json in the working folder. It has cars, an array of {plate, in, out}, where in and out are 24-hour HH:MM times on the same day and out is later than in. Charges are whole dollars. Write parking-charges.csv beside input.json. '
  + OUTRO);

// ---------------------------------------------------------------- P3. plant-watering
const PLANTS = ['Aloe', 'Basil', 'Begonia', 'Cactus', 'Calathea', 'Daisy', 'Fern', 'Ficus', 'Ivy', 'Jade', 'Lily', 'Mint', 'Monstera',
  'Orchid', 'Palm', 'Pothos', 'Rose', 'Sage', 'Thyme', 'Yucca'];

const plantWatering = withBrief({
  id: 'plant-watering',
  family: 'schedules & due dates',
  style: 'examples',
  split: 'pilot',
  outputs: [{ name: 'watering-due.csv', format: 'csv' }],
  scenario: 'Tell me which house plants need watering today.',
  hint: 'watering-due.csv',
  examples: [
    { today: 20, plants: [{ plant: 'Mint', lastWatered: 15, everyDays: 2 }, { plant: 'Basil', lastWatered: 16, everyDays: 3 },
      { plant: 'Cactus', lastWatered: 2, everyDays: 21 }, { plant: 'Fern', lastWatered: 13, everyDays: 7 }] },
    { today: 9, plants: [{ plant: 'Rose', lastWatered: null, everyDays: 10 }, { plant: 'Aloe', lastWatered: 1, everyDays: 14 },
      { plant: 'Begonia', lastWatered: null, everyDays: 5 }, { plant: 'Ivy', lastWatered: 0, everyDays: 4 },
      { plant: 'Orchid', lastWatered: null, everyDays: 2 }, { plant: 'Sage', lastWatered: 5, everyDays: 5 }] },
    { today: 31, plants: [{ plant: 'Thyme', lastWatered: 30, everyDays: 1 }, { plant: 'Palm', lastWatered: 10, everyDays: 10 },
      { plant: 'Lily', lastWatered: 25, everyDays: 7 }, { plant: 'Daisy', lastWatered: 19, everyDays: 1 }] },
  ],
  conventions: [
    { id: 'due-inclusive', rule: 'A plant is due when the days since it was watered are at least everyDays.',
      wrongReadings: [{ name: 'due only after everyDays have passed', wrong: { dueExclusive: true } }] },
    { id: 'overdue-days', rule: 'overdue_days = days since watering minus everyDays (0 when due exactly today).',
      wrongReadings: [{ name: 'days since watering', wrong: { sinceWatered: true } }] },
    { id: 'never-watered', rule: 'A plant never watered is due, with overdue_days empty, and comes before all others.',
      wrongReadings: [{ name: 'never-watered plants left out', wrong: { nullSkipped: true } }, { name: 'never-watered plants last', wrong: { nullLast: true } },
        { name: 'never-watered plants by everyDays, smallest first', wrong: { nullsByEvery: 1 } }, { name: 'never-watered plants by everyDays, largest first', wrong: { nullsByEvery: -1 } }] },
    { id: 'row-order', rule: 'Most overdue first; equal rows by plant name.',
      wrongReadings: [{ name: 'least overdue first', wrong: { ascending: true } }, { name: 'equal rows in input order', wrong: { tiesInputOrder: true } },
        { name: 'plant name order only', wrong: { nameOnly: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using input.json, list every plant with the number of days until its next watering and save it as watering-forecast.csv.' },
    { kind: 'topic-question', prompt: 'How can I tell whether a house plant is getting too much water rather than too little?' },
  ],
  make: guarded(function build(r) {
    const today = r.int(15, 40), names = r.sample(PLANTS, 9), every = () => r.int(1, 9);
    const at = (gap, e) => ({ lastWatered: today - gap, everyDays: e });
    const tie = r.int(1, 4), [e1, e2] = [every(), every()], never = () => ({ lastWatered: null, everyDays: every() });
    const specs = [never(), never(), never(), at(e1, e1), // three never watered, one due exactly today
      at(e1 + tie, e1), at(e2 + tie, e2), at(r.int(0, 3), r.int(5, 9)), at(r.int(2, 12), every()), at(r.int(2, 12), every())];
    return { today, plants: r.shuffle(specs.map((s, i) => ({ plant: names[i], ...s }))) };
  }, 2000),
  solve(input, w = {}) {
    const rows = [];
    input.plants.forEach((p, i) => {
      if (p.lastWatered === null) { if (!w.nullSkipped) rows.push({ plant: p.plant, overdue: null, every: p.everyDays, i }); return; }
      const since = input.today - p.lastWatered;
      if (w.dueExclusive ? since > p.everyDays : since >= p.everyDays) rows.push({ plant: p.plant, overdue: w.sinceWatered ? since : since - p.everyDays, every: p.everyDays, i });
    });
    const tieBreak = (a, b) => (a.overdue === null && w.nullsByEvery ? w.nullsByEvery * (a.every - b.every) : 0) || (w.tiesInputOrder ? a.i - b.i : ascii(a.plant, b.plant));
    const group = x => (x.overdue === null) === !w.nullLast ? 0 : 1;
    rows.sort((a, b) => (group(a) - group(b)) || (a.overdue === null || w.nameOnly ? 0 : w.ascending ? a.overdue - b.overdue : b.overdue - a.overdue) || tieBreak(a, b));
    return { 'watering-due.csv': csv(['plant', 'overdue_days'], rows.map(x => [x.plant, x.overdue ?? ''])) };
  },
}, 'Keep track of which house plants need watering. Read input.json in the working folder. It has today (a whole day number) and plants, an array of {plant, lastWatered, everyDays}: the day number of its previous watering (null if it has not been watered since it arrived) and how many days it should go between waterings. Plant names are unique. Write watering-due.csv beside input.json, listing the plants that need water today. '
  + OUTRO);

// ---------------------------------------------------------------- P4. hashtag-trends
const TAGS = ['harbour', 'waves', 'gulls', 'mural', 'streetart', 'coffee', 'rain', 'sunrise', 'market', 'ferry', 'bagels', 'garden', 'jazz', 'cycling'];
const FILLER = ['what', 'a', 'morning', 'down', 'by', 'the', 'water', 'so', 'good', 'again', 'today', 'with', 'friends', 'quiet', 'busy', 'out', 'early', 'love', 'this'];
const casing = (r, t) => r.pick([t, t, t[0].toUpperCase() + t.slice(1), t.toUpperCase()]);

const hashtagTrends = withBrief({
  id: 'hashtag-trends',
  family: 'text & tags',
  style: 'examples',
  split: 'pilot',
  outputs: [{ name: 'trending-tags.csv', format: 'csv' }],
  scenario: 'Find which hashtags are trending in this batch of posts.',
  hint: 'trending-tags.csv',
  examples: [
    { posts: [{ id: 'p1', text: '#Harbour #harbour fog this morning' }, { id: 'p2', text: 'boats out early #harbour #Waves' },
      { id: 'p3', text: 'gulls everywhere #gulls' }, { id: 'p4', text: '#waves over the wall #Gulls #harbour' }] },
    { posts: [{ id: 'p1', text: 'new work on the old dock #streetart #Mural' }, { id: 'p2', text: '#mural #mural #mural so good' },
      { id: 'p3', text: '#coffee then #StreetArt' }, { id: 'p4', text: 'grey skies #Rain' }] },
    { posts: [{ id: 'p1', text: '#Jazz by the river' }, { id: 'p2', text: '#ferry ride #jazz' }, { id: 'p3', text: 'last #FERRY home #jazz' },
      { id: 'p4', text: '#market stalls #Ferry' }, { id: 'p5', text: '#bagels then #market' }] },
  ],
  conventions: [
    { id: 'once-per-post', rule: 'A tag counts once per post, however often the post repeats it.',
      wrongReadings: [{ name: 'every occurrence counts', wrong: { everyOccurrence: true } }] },
    { id: 'case-merged', rule: 'Tags match ignoring letter case and are shown in lower case without #.',
      wrongReadings: [{ name: 'case-sensitive tags', wrong: { caseSensitive: true } }, { name: 'first spelling shown', wrong: { displayFirstSeen: true } }] },
    { id: 'two-post-minimum', rule: 'Only tags used in at least 2 posts are listed.',
      wrongReadings: [{ name: 'every tag listed', wrong: { min: 1 } }, { name: 'at least 3 posts', wrong: { min: 3 } }] },
    { id: 'row-order', rule: 'Most posts first; equal counts by tag name.',
      wrongReadings: [{ name: 'equal counts in first-seen order', wrong: { tiesFirstSeen: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Which posts in input.json carry no hashtags at all? Write their ids to untagged.json.' },
    { kind: 'topic-question', prompt: 'How many hashtags should a post on a photo app carry to reach more people?' },
  ],
  make: guarded(function build(r) {
    const tags = r.sample(TAGS, 6), n = r.int(5, 6), posts = [];
    const weights = [tags[0], tags[0], tags[0], tags[1], tags[1], tags[2], tags[2], tags[3], tags[4], tags[5]];
    for (let i = 1; i <= n; i++) {
      const mine = [...new Set(Array.from({ length: r.int(1, 3) }, () => r.pick(weights)))].map(t => `#${casing(r, t)}`);
      if (i === 1 || !r.int(0, 3)) mine.push(`#${casing(r, mine[0].slice(1).toLowerCase())}`); // a tag repeated in its own post
      const words = r.sample(FILLER, r.int(2, 4));
      const text = r.shuffle([...words.map((w, k) => ({ w, k })), ...mine.map((w, k) => ({ w, k: 10 + k }))]).map(x => x.w).join(' ');
      posts.push({ id: `p${i}`, text });
    }
    return { posts };
  }, 2000),
  solve(input, w = {}) {
    const seen = new Map();
    for (const p of input.posts) {
      const used = p.text.split(' ').filter(x => x.startsWith('#')).map(x => x.slice(1));
      const norm = t => w.caseSensitive ? t : t.toLowerCase();
      const keys = w.everyOccurrence ? used.map(norm) : [...new Set(used.map(norm))];
      for (const key of keys) {
        if (!seen.has(key)) seen.set(key, { show: w.displayFirstSeen ? used.find(t => norm(t) === key) : key, posts: 0, first: seen.size });
        seen.get(key).posts++;
      }
    }
    const rows = [...seen.values()].filter(x => x.posts >= (w.min ?? 2))
      .sort((a, b) => (b.posts - a.posts) || (w.tiesFirstSeen ? a.first - b.first : ascii(a.show, b.show)));
    return { 'trending-tags.csv': csv(['tag', 'posts'], rows.map(x => [x.show, x.posts])) };
  },
}, 'Spot the trending hashtags in a batch of social media posts. Read input.json in the working folder. It has posts, an array of {id, text}. Words in the text are separated by single spaces, and a hashtag is a word that starts with # followed by letters only. Write trending-tags.csv beside input.json. '
  + OUTRO);

// ---------------------------------------------------------------- P5. room-requests
const ROOMS = ['Aspen', 'Birch', 'Cedar', 'Maple', 'Rowan'];

const roomRequests = withBrief({
  id: 'room-requests',
  family: 'bookings & conflicts',
  style: 'examples',
  split: 'pilot',
  outputs: [{ name: 'room-schedule.csv', format: 'csv' }, { name: 'declined.json', format: 'json' }],
  scenario: 'Decide which meeting room requests we can confirm.',
  hint: 'room-schedule.csv and declined.json',
  examples: [
    { requests: [{ ref: 'Q2', room: 'Birch', start: '13:00', end: '14:00' }, { ref: 'Q4', room: 'Aspen', start: '09:00', end: '10:00' },
      { ref: 'Q7', room: 'Aspen', start: '10:00', end: '11:00' }, { ref: 'Q9', room: 'Aspen', start: '08:30', end: '09:15' }] },
    { requests: [{ ref: 'Q1', room: 'Cedar', start: '09:00', end: '10:00' }, { ref: 'Q3', room: 'Cedar', start: '09:30', end: '11:00' },
      { ref: 'Q5', room: 'Cedar', start: '10:30', end: '11:30' }, { ref: 'Q6', room: 'Aspen', start: '11:00', end: '12:00' },
      { ref: 'Q8', room: 'Aspen', start: '10:00', end: '11:00' }] },
    { requests: [{ ref: 'Q12', room: 'Birch', start: '14:00', end: '15:00' }, { ref: 'Q15', room: 'Birch', start: '14:30', end: '15:30' },
      { ref: 'Q11', room: 'Birch', start: '13:00', end: '14:15' }, { ref: 'Q13', room: 'Birch', start: '15:00', end: '16:00' }] },
  ],
  conventions: [
    { id: 'first-come', rule: 'Requests are decided in the order received; one that clashes with an already confirmed booking of the same room is declined.',
      wrongReadings: [{ name: 'earlier start wins', wrong: { earlierStartWins: true } }] },
    { id: 'back-to-back', rule: 'A booking may start exactly when another ends.',
      wrongReadings: [{ name: 'touching bookings clash', wrong: { touchClashes: true } }] },
    { id: 'declined-do-not-block', rule: 'Only confirmed bookings can cause a clash; declined requests block nothing.',
      wrongReadings: [{ name: 'declined requests still block', wrong: { declinedBlock: true } }] },
    { id: 'schedule-order', rule: 'room-schedule.csv is by room name, then start time.',
      wrongReadings: [{ name: 'schedule in received order', wrong: { scheduleReceived: true } }, { name: 'schedule by start time across rooms', wrong: { scheduleByStart: true } }] },
    { id: 'declined-order', rule: 'declined.json lists refs in the order received.',
      wrongReadings: [{ name: 'declined refs by number', wrong: { declinedByRef: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From input.json, total how many minutes of meetings were requested for each room and save it as room-demand.csv.' },
    { kind: 'topic-question', prompt: 'What is a good way to stop people reserving meeting rooms and then not turning up?' },
  ],
  make: guarded(function build(r) {
    const rooms = r.sample(ROOMS, 2), [x, y] = rooms, refs = r.shuffle(Array.from({ length: 30 }, (_, i) => `Q${i + 1}`));
    const req = (room, start, len) => ({ ref: refs.pop(), room, start: hhmm(start), end: hhmm(start + len) });
    const base = 8 * 60 + 30 * r.int(0, 6), other = 8 * 60 + 30 * r.int(0, 10);
    const a = req(x, base, 60), late = req(x, base - 30, 60);           // received later, starts earlier
    const touch = req(x, base + 60, 60), chainHead = req(y, other, 60);
    const chainMid = req(y, other + 30, 90), chainTail = req(y, other + 90, 60); // overlaps only the declined middle
    const extra = req(r.pick(rooms), 8 * 60 + 30 * r.int(0, 16), 30 * r.int(1, 3));
    const requests = [a, chainHead, ...r.shuffle([late, touch, chainMid, extra])];
    requests.splice(r.int(requests.indexOf(chainMid) + 1, requests.length), 0, chainTail); // decided after the middle one
    return { requests };
  }, 2000),
  solve(input, w = {}) {
    const reqs = input.requests.map((q, i) => ({ ...q, s: toMin(q.start), e: toMin(q.end), i }));
    const turn = w.earlierStartWins ? [...reqs].sort((a, b) => (a.s - b.s) || (a.i - b.i)) : reqs;
    const clash = (a, b) => a.room === b.room && (w.touchClashes ? a.s <= b.e && b.s <= a.e : a.s < b.e && b.s < a.e);
    const ok = [], no = [];
    for (const q of turn) ((w.declinedBlock ? [...ok, ...no] : ok).some(b => clash(q, b)) ? no : ok).push(q);
    const schedule = w.scheduleReceived ? ok.sort((a, b) => a.i - b.i) : w.scheduleByStart ? ok.sort((a, b) => (a.s - b.s) || ascii(a.room, b.room))
      : ok.sort((a, b) => ascii(a.room, b.room) || (a.s - b.s));
    no.sort((a, b) => w.declinedByRef ? Number(a.ref.slice(1)) - Number(b.ref.slice(1)) : a.i - b.i);
    return { 'room-schedule.csv': csv(['room', 'start', 'end', 'ref'], schedule.map(q => [q.room, q.start, q.end, q.ref])), 'declined.json': json(no.map(q => q.ref)) };
  },
}, 'Confirm meeting room bookings for one day. Read input.json in the working folder. It has requests, an array of {ref, room, start, end}, where start and end are 24-hour HH:MM times on that day and end is later than start. The requests are listed as they were received. Write room-schedule.csv (the confirmed bookings) and declined.json (the refs of the requests that could not be confirmed) beside input.json. '
  + OUTRO);

// ---------------------------------------------------------------- P6. weather-stations
const STATIONS = ['Avocet', 'Curlew', 'Finch', 'Gannet', 'Heron', 'Kestrel', 'Plover', 'Teal', 'Wren'];

const weatherStations = withBrief({
  id: 'weather-stations',
  family: 'sensor readings',
  style: 'examples',
  split: 'pilot',
  outputs: [{ name: 'station-summary.csv', format: 'csv' }],
  scenario: 'Summarise the temperatures from our weather stations.',
  hint: 'station-summary.csv',
  examples: [
    { readings: [{ station: 'Kestrel', hour: 6, tempC: 4 }, { station: 'Kestrel', hour: 9, tempC: 11 }, { station: 'Plover', hour: 6, tempC: 7 },
      { station: 'Kestrel', hour: 12, tempC: 15 }, { station: 'Plover', hour: 9, tempC: null }, { station: 'Kestrel', hour: 12, tempC: 12 },
      { station: 'Plover', hour: 12, tempC: 9 }] },
    { readings: [{ station: 'Wren', hour: 6, tempC: -2 }, { station: 'Avocet', hour: 6, tempC: null }, { station: 'Heron', hour: 6, tempC: 3 },
      { station: 'Wren', hour: 12, tempC: 5 }, { station: 'Heron', hour: 12, tempC: 8 }, { station: 'Avocet', hour: 12, tempC: null },
      { station: 'Finch', hour: 9, tempC: 8 }] },
    { readings: [{ station: 'Gannet', hour: 6, tempC: -4 }, { station: 'Teal', hour: 9, tempC: 2 }, { station: 'Gannet', hour: 9, tempC: -1 },
      { station: 'Curlew', hour: 6, tempC: 1 }, { station: 'Gannet', hour: 6, tempC: -3 }, { station: 'Teal', hour: 15, tempC: 6 },
      { station: 'Curlew', hour: 12, tempC: 6 }] },
  ],
  conventions: [
    { id: 'gaps-skipped', rule: 'A null reading is skipped: it is not a temperature and does not count as a reading.',
      wrongReadings: [{ name: 'null read as 0', wrong: { nullAsZero: true } }] },
    { id: 'later-replaces', rule: 'When a station reports the same hour twice, the later one in the list replaces the earlier one.',
      wrongReadings: [{ name: 'first report kept', wrong: { firstKept: true } }, { name: 'both reports kept', wrong: { bothKept: true } }] },
    { id: 'silent-stations', rule: 'A station with no usable reading is still listed, with empty high and low and 0 readings, after all others.',
      wrongReadings: [{ name: 'silent stations left out', wrong: { silentOmitted: true } }] },
    { id: 'row-order', rule: 'Warmest high first; equal highs by station name.',
      wrongReadings: [{ name: 'by station name', wrong: { byName: true } }, { name: 'equal highs in first-seen order', wrong: { tiesFirstSeen: true } },
        { name: 'equal highs by the warmer low', wrong: { tiesByLow: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using input.json, list every station and hour where the sensor sent nothing usable and save it as missing-readings.csv.' },
    { kind: 'topic-question', prompt: 'Why are weather station thermometers kept in a white louvred screen instead of in direct sun?' },
  ],
  make: guarded(function build(r) {
    const names = r.sample(STATIONS, 4), hours = [0, 3, 6, 9, 12, 15, 18, 21], readings = [];
    const [silent, ...live] = names, temp = () => r.int(-5, 22);
    for (const station of live) for (const hour of r.sample(hours, r.int(2, 4)).sort((a, b) => a - b)) readings.push({ station, hour, tempC: temp() });
    readings.push({ station: silent, hour: r.pick(hours), tempC: null });
    const [a, b] = r.sample(live, 2), top = Math.max(...readings.filter(x => x.station === a).map(x => x.tempC));
    readings.push({ station: b, hour: 22, tempC: top });                    // equal highs
    const fix = r.pick(readings.filter(x => x.tempC !== null));
    readings.push({ station: fix.station, hour: fix.hour, tempC: fix.tempC + r.pick([-3, -2, 2, 3]) }); // same hour again, later
    readings.push({ station: r.pick(live), hour: 23, tempC: null });
    const shuffled = r.shuffle(readings.slice(0, -2));
    return { readings: [...shuffled, ...readings.slice(-2)] }; // the repeat and a late gap arrive last
  }, 2000),
  solve(input, w = {}) {
    const st = new Map();
    input.readings.forEach((x, i) => {
      if (!st.has(x.station)) st.set(x.station, { station: x.station, first: i, hours: new Map(), extra: [] });
      const s = st.get(x.station), t = x.tempC === null ? (w.nullAsZero ? 0 : null) : x.tempC;
      if (t === null) return;
      if (s.hours.has(x.hour)) { if (w.bothKept) s.extra.push(t); else if (!w.firstKept) s.hours.set(x.hour, t); }
      else s.hours.set(x.hour, t);
    });
    const rows = [...st.values()].map(s => { const ts = [...s.hours.values(), ...s.extra]; return { ...s, n: ts.length, high: ts.length ? Math.max(...ts) : null, low: ts.length ? Math.min(...ts) : null }; })
      .filter(s => s.n > 0 || !w.silentOmitted)
      .sort((a, b) => w.byName ? ascii(a.station, b.station) : ((a.n === 0) - (b.n === 0)) || ((b.high ?? 0) - (a.high ?? 0)) || (w.tiesByLow ? (b.low ?? 0) - (a.low ?? 0) : 0) || (w.tiesFirstSeen ? a.first - b.first : ascii(a.station, b.station)));
    return { 'station-summary.csv': csv(['station', 'high', 'low', 'readings'], rows.map(s => [s.station, s.high ?? '', s.low ?? '', s.n])) };
  },
}, 'Summarise a day of temperature readings from a network of small weather stations. Read input.json in the working folder. It has readings, an array of {station, hour, tempC}, listed as they arrived. hour is the hour of the day (0 to 23) and tempC is a whole number of degrees Celsius, or null when the sensor sent nothing usable. A station sometimes reports the same hour twice. Write station-summary.csv beside input.json. '
  + OUTRO);

export const PILOT_TASKS = Object.freeze([namingPoll, carParkFees, plantWatering, hashtagTrends, roomRequests, weatherStations]);
// The runner's --tasks-module contract: this module's TASKS is the pilot set and nothing else.
export const TASKS = PILOT_TASKS;
export const TASK_IDS = Object.freeze(PILOT_TASKS.map(t => t.id));
export const task = id => { const t = PILOT_TASKS.find(x => x.id === id); if (!t) throw new Error(`unknown pilot task ${id}`); return t; };
export const outputsFor = deliveryOutputsFor;
export const promptFor = deliveryPromptFor;
export const makeCase = deliveryMakeCase;
export const nearMisses = () => PILOT_TASKS.flatMap(t => t.nearMisses.map(n => ({ taskId: t.id, ...n })));
export { wrongReadings };
