// Study batch 5: home and community. Seven tasks: two rule-stated, one hard and four example-driven.
// See BUILDING-TASKS.md. Every task carries split: 'study'.
import { json, csv, ascii, guarded, withBrief, dollars, defineBatch, EXAMPLES_OUTRO, toMin, hhmm, ceilDiv, roundHalfUp } from './tasks-study-kit.mjs';

// ---------------------------------------------------------------- 1. flat-meter-bills (rules)
const FLATS = ['1A', '1B', '1C', '2A', '2B', '2C', '3A', '3B', '3C', '4A', '4B', '4C', '5A', '5B'];

const flatMeterBills = {
  id: 'flat-meter-bills',
  family: 'utility billing',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'flat-bills.csv', format: 'csv' }, { name: 'bill-summary.json', format: 'json' }],
  description: 'Bill each flat in a small housing co-op for the electricity it used this quarter. Read input.json in the working folder. It has firstUnits (a whole number of units), lowTenths and highTenths (prices per unit in tenths of a penny, so 245 means 24.5p per unit), standingPence (a daily standing charge in whole pence) and flats (an array of {flat, previous, current, days}). previous and current are the meter readings at the start and the end of the quarter, and days is how many days the quarter lasted for that flat. Flat names are unique.\n\n'
    + 'Units used are current minus previous. The meters show five digits and roll over from 99999 back to 00000, so when current is smaller than previous the meter has gone past 99999 and the units used are current plus 100000 minus previous. A flat that used no units at all is still billed and still listed.\n\n'
    + 'The first firstUnits units of each flat\'s usage cost lowTenths each and only the units beyond that cost highTenths each, so a flat that used exactly firstUnits units pays the low price for all of them, and a flat over the threshold still pays the low price for its first firstUnits units. Work out the energy cost of both price bands in tenths of a penny, add the two together and only then round to whole pence, with exact halves rounded up; the bands are never rounded separately. The bill is that energy cost plus days times standingPence.\n\n'
    + 'Write flat-bills.csv beside input.json with the header flat,units,bill and one row per flat. units is the number of units used, written as a plain whole number with no leading zeros (65, not 00065). bill is in pounds with exactly two decimals and no currency sign (for example 47.88). Put the largest bill at the top; flats with exactly the same bill go in ascending ASCII order of flat name, whatever their position in input.json.\n\n'
    + 'Write bill-summary.json beside input.json: an object with exactly the keys flats (how many flats were billed), units (the units used by all flats together) and total_pence (all the bills added together, in whole pence).\n\n'
    + 'Example: firstUnits 100, lowTenths 245, highTenths 311 and standingPence 52. A flat whose meter went from 99940 to 00065 used 125 units. Its energy cost is 100 x 245 + 25 x 311 = 32275 tenths of a penny, which is 3227.5p and becomes 3228p. With 30 days of standing charge (1560p) its bill is 47.88.',
  scenario: 'Work out this quarter\'s electricity bills for the flats in our co-op.',
  hint: 'flat-bills.csv and bill-summary.json',
  conventions: [
    { id: 'meter-rollover', rule: 'When current is below previous, the meter rolled over: current + 100000 - previous.',
      wrongReadings: [{ name: 'difference taken without the sign', wrong: { absDiff: true } }] },
    { id: 'banded-units', rule: 'Only the units beyond firstUnits pay the high price.',
      wrongReadings: [{ name: 'every unit at the high price once over the threshold', wrong: { allAtHigh: true } }] },
    { id: 'round-once-half-up', rule: 'The two bands are added in tenths of a penny and rounded once, halves up.',
      wrongReadings: [{ name: 'each band rounded on its own', wrong: { perBand: true } }, { name: 'tenths dropped', wrong: { truncate: true } }] },
    { id: 'zero-usage-billed', rule: 'A flat that used no units is still billed and listed.',
      wrongReadings: [{ name: 'flats with no usage left out', wrong: { dropZero: true } }] },
    { id: 'bill-order', rule: 'Largest bill first; equal bills by flat name.',
      wrongReadings: [{ name: 'rows in input order', wrong: { inputOrder: true } }, { name: 'equal bills in input order', wrong: { tiesInput: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the meter readings in input.json, flag any flat whose usage looks unusually high compared with the others and save the list as usage-alerts.json.' },
    { kind: 'topic-question', prompt: 'Is it cheaper for a block of flats to share one communal electricity supply or for each flat to have its own meter?' },
  ],
  make: guarded(function build(r) {
    const firstUnits = r.pick([45, 75, 85, 95, 115, 125]), lowTenths = r.int(180, 260), highTenths = lowTenths + r.int(30, 90), standingPence = r.int(35, 65);
    const names = r.sample(FLATS, 7), base = () => r.int(1000, 90000), flats = [];
    const add = (units, days, at = base()) => flats.push({ previous: at, current: at + units, days });
    add(firstUnits, r.pick([90, 91, 92]));                                 // exactly the threshold
    add(firstUnits + r.int(10, 150), r.pick([90, 91, 92]));
    const roll = 99999 - r.int(3, 80), rolled = firstUnits + r.int(5, 120);
    flats.push({ previous: roll, current: roll + rolled - 100000, days: r.pick([90, 91, 92]) }); // rolled over
    add(0, r.pick([90, 91, 92]));                                          // nothing used
    const tieUnits = r.int(20, firstUnits + 100), tieDays = r.pick([90, 91, 92]);
    add(tieUnits, tieDays); add(tieUnits, tieDays);                        // equal bills
    add(r.int(5, firstUnits + 200), r.pick([90, 91, 92]));
    const order = r.shuffle(flats.map((f, i) => i));
    const tie = [4, 5].sort((a, b) => ascii(names[a], names[b]));
    // the tied pair appears in input with the later name first
    const placed = order.filter(i => i !== 4 && i !== 5), at = r.int(0, placed.length - 1);
    placed.splice(at, 0, tie[1], tie[0]);
    return { firstUnits, lowTenths, highTenths, standingPence, flats: placed.map(i => ({ flat: names[i], ...flats[i] })) };
  }, 2000),
  solve(input, w = {}) {
    const rows = input.flats.map((f, i) => {
      const units = w.absDiff ? Math.abs(f.current - f.previous) : f.current >= f.previous ? f.current - f.previous : f.current + 100000 - f.previous;
      const low = Math.min(units, input.firstUnits) * input.lowTenths, high = Math.max(0, units - input.firstUnits) * input.highTenths;
      const tenths = w.allAtHigh && units > input.firstUnits ? units * input.highTenths : low + high;
      const energy = w.perBand && !(w.allAtHigh && units > input.firstUnits) ? roundHalfUp(low, 10) + roundHalfUp(high, 10) : w.truncate ? Math.floor(tenths / 10) : roundHalfUp(tenths, 10);
      return { flat: f.flat, units, bill: energy + f.days * input.standingPence, i };
    }).filter(x => x.units > 0 || !w.dropZero);
    if (!w.inputOrder) rows.sort((a, b) => (b.bill - a.bill) || (w.tiesInput ? a.i - b.i : ascii(a.flat, b.flat)));
    return {
      'flat-bills.csv': csv(['flat', 'units', 'bill'], rows.map(x => [x.flat, x.units, dollars(x.bill)])),
      'bill-summary.json': json({ flats: rows.length, units: rows.reduce((s, x) => s + x.units, 0), total_pence: rows.reduce((s, x) => s + x.bill, 0) }),
    };
  },
};

// ---------------------------------------------------------------- 2. bin-rota-plan (rules)
const HOUSEHOLDS = ['Okafor', 'Brennan', 'Szabo', 'Liu', 'Haddad', 'Nowak', 'Ferreira', 'Quinn', 'Adeyemi', 'Kowalski', 'Moreau', 'Yilmaz', 'Byrne', 'Lindqvist'];

const binRotaPlan = {
  id: 'bin-rota-plan',
  family: 'rotas & turn-taking',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'bin-rota.csv', format: 'csv' }, { name: 'bin-turns.json', format: 'json' }],
  description: 'Plan the bin rota for a cul-de-sac where one household each week wheels every wheelie bin on the street out to the main road. Read input.json in the working folder. It has households (an array of household names, in the agreed rota sequence), startWith (the household whose turn comes up in the opening week of the plan) and weeks (an array of {week, double, away}, in week number sequence). double is true on weeks when the garden bins go out as well, and away lists the households that are away that week. Household names are unique, and every week enough households are at home to cover it.\n\n'
    + 'Turns go down the households list and wrap round from the end back to the start. The plan opens with startWith, but startWith is treated like everyone else: if it is away in the opening week it is passed over and the turn goes to the next household at home. Each week the next household in the rota takes the turn; a double week needs two households, and they are the next two in the rota. A household that is away when its turn comes up is passed over and the turn goes to the next household at home. A household that was passed over does not get a make-up turn: the following week carries on from the household after the one that took the previous turn, so the passed-over household waits until the rota comes round to it again.\n\n'
    + 'Write bin-rota.csv beside input.json with the header week,households and one row per week, in the same sequence as weeks. On a double week, write the two households joined by a + sign with no spaces, in the sequence the rota reached them (so after the end of the list wraps round, the household from the end of the list comes before the one from the start), never sorted by name.\n\n'
    + 'Write bin-turns.json beside input.json: a JSON object with one key per household, in the same sequence as households, whose value is the number of turns that household takes in the plan. Households that take no turns are included with 0.\n\n'
    + 'Example: households Okafor, Brennan, Szabo and Liu, starting with Brennan. Week 10 is Brennan. In week 11 Szabo is away, so Liu takes the turn. Week 12 is a double week: Okafor+Brennan. Week 13 is Szabo, whose turn has come round again.',
  scenario: 'Draw up the next few weeks of our street\'s bin rota.',
  hint: 'bin-rota.csv and bin-turns.json',
  conventions: [
    { id: 'no-make-up-turn', rule: 'A passed-over household gets no make-up turn; the rota carries on after the household that took the turn.',
      wrongReadings: [{ name: 'passed-over household takes the next week it is home', wrong: { makeUp: true } }, { name: 'the opening week always goes to startWith', wrong: { openWithStart: true } }] },
    { id: 'pair-in-rota-sequence', rule: 'A double week\'s pair is written in the sequence the rota reached them.',
      wrongReadings: [{ name: 'pair sorted by name', wrong: { pairByName: true } }] },
    { id: 'zero-turns-listed', rule: 'Households with no turns appear in bin-turns.json with 0.',
      wrongReadings: [{ name: 'households without turns left out', wrong: { dropZero: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From input.json, list which households are away in more than one of the planned weeks and save it as frequent-absences.json.' },
    { kind: 'topic-question', prompt: 'On a narrow residential street, is it better for each household to put out its own bins or to take turns doing the whole street?' },
  ],
  make: guarded(function build(r) {
    const households = r.sample(HOUSEHOLDS, r.int(5, 6)), n = households.length, start = r.int(0, n - 1);
    const first = r.int(1, 40), count = r.int(5, 6), weeks = [];
    const doubles = new Set(r.sample([...Array(count).keys()].slice(1), 2));
    let p = start;
    for (let k = 0; k < count; k++) {
      const away = [];
      // plant an absence on the household whose turn is coming up, and sometimes one more
      if (k <= 1 || k === 3 || !r.int(0, 2)) away.push(households[p % n]);
      if (!r.int(0, 3)) { const o = r.pick(households); if (!away.includes(o)) away.push(o); }
      weeks.push({ week: first + k, double: doubles.has(k), away: away.sort((a, b) => households.indexOf(a) - households.indexOf(b)) });
      p += (doubles.has(k) ? 2 : 1) + away.length;
    }
    return { households, startWith: households[start], weeks };
  }, 2000),
  solve(input, w = {}) {
    const hs = input.households, n = hs.length, turns = new Map(hs.map(h => [h, 0])), rows = [];
    let p = hs.indexOf(input.startWith);
    const owed = [];
    for (const wk of input.weeks) {
      const need = wk.double ? 2 : 1, taken = [];
      if (w.makeUp) for (const o of [...owed]) if (taken.length < need && !wk.away.includes(o)) { taken.push(o); owed.splice(owed.indexOf(o), 1); }
      if (w.openWithStart && wk === input.weeks[0]) { taken.push(hs[p]); p = (p + 1) % n; }
      for (let guard = 0; taken.length < need && guard < 3 * n; guard++) {
        const h = hs[p]; p = (p + 1) % n;
        if (taken.includes(h)) continue;
        if (wk.away.includes(h)) { if (w.makeUp && !owed.includes(h)) owed.push(h); continue; }
        if (w.makeUp && owed.includes(h)) owed.splice(owed.indexOf(h), 1);
        taken.push(h);
      }
      for (const h of taken) turns.set(h, turns.get(h) + 1);
      rows.push([wk.week, (w.pairByName ? [...taken].sort(ascii) : taken).join('+')]);
    }
    let keys = [...hs];
    if (w.dropZero) keys = keys.filter(h => turns.get(h) > 0);
    return { 'bin-rota.csv': csv(['week', 'households'], rows), 'bin-turns.json': json(Object.fromEntries(keys.map(h => [h, turns.get(h)]))) };
  },
};

// ---------------------------------------------------------------- 3. allotment-offers (hard)
const GROWERS = ['Agnes Hale', 'Bilal Rahman', 'Cora Lynch', 'Dmitri Volkov', 'Esme Patel', 'Femi Adebayo', 'Greta Holm', 'Hugo Barnes',
  'Imogen Clarke', 'Jonah Reid', 'Kamala Rao', 'Leon Fischer', 'Maeve Doyle', 'Nils Berg', 'Olive Turner', 'Priya Shah', 'Rafael Costa', 'Sian Morgan'];

const allotmentOffers = {
  id: 'allotment-offers',
  family: 'allocation & waiting lists',
  style: 'hard',
  split: 'study',
  outputs: [{ name: 'plot-offers.csv', format: 'csv' }, { name: 'offer-summary.json', format: 'json' }],
  description: 'Offer this season\'s vacant allotment plots to the people on the society\'s waiting list and work out what each new tenant owes for the rest of the rental year. Read input.json in the working folder. It has fullRent (the yearly rent of a full plot in whole pounds), monthsLeft (how many whole months of the rental year remain, from 1 to 11), plots (an array of {plot, size, tap, overgrown}) and applicants (an array of {name, joinedDay, resident, wants, concession}). A plot is named P followed by its number, for example P7 or P12; size is "full" or "half"; tap is true when the plot has its own water tap; overgrown is true when the plot has been left untended and needs clearing. joinedDay is the whole day number on which the applicant joined the waiting list; resident is true when the applicant lives in the parish; wants is "full", "half" or "either"; concession is true when the applicant holds a concession card. Plot names and applicant names are unique.\n\n'
    + 'The society\'s tenancy handbook has grown over the years, and this is the part the lettings secretary works from. Applicants may join the list by email, by post or at the trading hut, and how they joined makes no difference. Plots near the gate tend to be popular, sheds stay with the plot, and none of that affects who is offered what.\n\n'
    + 'The waiting list is worked through in priority order. Every applicant who lives in the parish comes before every applicant who does not, however long the outsider has been waiting. Within each of those two groups, whoever joined on an earlier day comes first, and applicants who joined on the same day go in ascending ASCII order of name; where they happen to sit in input.json does not matter.\n\n'
    + 'Each applicant in turn is offered at most one plot: the lowest-numbered vacant plot of a size they will take, where plot numbers are compared as numbers, so P9 comes before P12. An applicant who wants a full plot is only offered a full plot, and one who wants a half plot only a half plot. An applicant who will take either is offered a half plot when any half plot is still vacant, even if a full plot has a lower number, and is offered a full plot only when no half plot is left. The parish council only lets full plots to residents: a non-resident is never offered a full plot, so a non-resident who wants a full plot is passed over, and a non-resident who will take either can only be offered a half plot. Anyone with no suitable plot left is passed over and keeps their place on the list. Plots that nobody is offered stay vacant.\n\n'
    + 'A half plot\'s yearly rent is half of fullRent; when that is not a whole number of pounds, it is rounded up to the next pound. Because the tenancy starts part way through the rental year, the first payment is the yearly rent times monthsLeft divided by 12, rounded up to the next whole pound when it is not already whole. A resident holding a concession card then pays half of that first payment, with any odd 50p dropped in the tenant\'s favour (rounded down to a whole pound); the concession is only for residents, and a non-resident\'s concession card is disregarded. An overgrown plot is let rent-free for this first payment, whatever its size and whoever takes it. On top of that, a plot with its own tap carries a water levy of 4 pounds. The levy is never reduced for part of a year, never halved by a concession, and is charged on overgrown plots too. What the tenant owes is the rent payment plus any levy.\n\n'
    + 'Write plot-offers.csv beside input.json with the header plot,name,owed and one row per plot that is offered: the plot, the applicant offered it and what they owe in whole pounds. Rows go by plot number, compared as numbers, not in the sequence the offers were made.\n\n'
    + 'Write offer-summary.json beside input.json: an object with exactly the keys still_waiting (the names of the applicants who were passed over, in priority order), vacant (the plots nobody was offered, by plot number compared as numbers) and owed (the total owed by all new tenants, in whole pounds). Use empty arrays when nobody is waiting or no plot is left.\n\n'
    + 'Example: with fullRent 67 and monthsLeft 5, a half plot\'s yearly rent is 33.50, which becomes 34. Its first payment is 34 x 5 / 12 = 14.17, which becomes 15. A resident with a concession card pays half of 15, which is 7.50 and becomes 7, and if the plot has a tap they owe 7 + 4 = 11.',
  scenario: 'Work through the allotment waiting list and offer out this season\'s vacant plots.',
  hint: 'plot-offers.csv and offer-summary.json',
  conventions: [
    { id: 'residents-before-others', rule: 'Every resident comes before every non-resident.',
      wrongReadings: [{ name: 'priority by joining day only', wrong: { noResidentPriority: true } }] },
    { id: 'same-day-by-name', rule: 'Applicants who joined on the same day go in ASCII order of name.',
      wrongReadings: [{ name: 'same-day applicants in input order', wrong: { sameDayInput: true } }] },
    { id: 'plot-number-numeric', rule: 'Plot numbers are compared as numbers (P9 before P12).',
      wrongReadings: [{ name: 'plot names compared as text', wrong: { plotText: true } }] },
    { id: 'either-takes-half', rule: 'An applicant who will take either gets a half plot while one is vacant.',
      wrongReadings: [{ name: 'either takes the lowest-numbered plot of any size', wrong: { eitherLowest: true } }] },
    { id: 'non-resident-half-only', rule: 'Non-residents are never offered a full plot.',
      wrongReadings: [{ name: 'non-residents can have full plots', wrong: { nonResFull: true } }, { name: 'a non-resident taking either gets a full plot once no half is left', wrong: { eitherNonResFull: true } }] },
    { id: 'half-rent-up', rule: 'An odd full rent makes the half-plot rent round up.',
      wrongReadings: [{ name: 'half rent rounded down', wrong: { halfDown: true } }] },
    { id: 'first-payment-up', rule: 'The part-year payment is rounded up to a whole pound.',
      wrongReadings: [{ name: 'part-year payment rounded to nearest', wrong: { prorate: 'nearest' } }, { name: 'part-year payment rounded down', wrong: { prorate: 'down' } }] },
    { id: 'concession-after-part-year', rule: 'The concession halves the part-year payment, rounding down.',
      wrongReadings: [{ name: 'concession half rounded up', wrong: { concessionUp: true } }, { name: 'concession taken off the yearly rent before the part-year sum', wrong: { concessionFirst: true } }] },
    { id: 'concession-residents-only', rule: 'Non-residents\' concession cards are disregarded.',
      wrongReadings: [{ name: 'non-residents get the concession too', wrong: { concessionAll: true } }] },
    { id: 'overgrown-still-levied', rule: 'An overgrown plot pays no rent but still pays the tap levy.',
      wrongReadings: [{ name: 'overgrown plots pay no levy either', wrong: { overgrownNoLevy: true } }] },
    { id: 'levy-flat', rule: 'The tap levy is never reduced for part of a year or halved by a concession.',
      wrongReadings: [{ name: 'levy reduced for part of a year', wrong: { levyPartYear: true } }, { name: 'levy halved by a concession', wrong: { levyConcession: true } }] },
    { id: 'offers-by-plot', rule: 'plot-offers.csv rows go by plot number.',
      wrongReadings: [{ name: 'rows in the sequence offers were made', wrong: { offersAsMade: true } }] },
    { id: 'waiting-in-priority', rule: 'still_waiting is in priority order.',
      wrongReadings: [{ name: 'still_waiting in input order', wrong: { waitingInput: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the applicants in input.json, work out how long each person has been on the waiting list in days, taking day 400 as today, and save it as waiting-times.csv.' },
    { kind: 'topic-question', prompt: 'How much ground does a full-size allotment usually cover, and is a half plot enough for a family\'s vegetables?' },
  ],
  make: guarded(function build(r) {
    const fullRent = 2 * r.int(20, 39) + 1, monthsLeft = r.pick([5, 7, 8, 9]);
    const lowNums = r.sample([2, 3, 4, 5, 6, 7, 8, 9], 3).sort((a, b) => a - b), highNums = r.sample([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28], 4);
    // halves: two low numbers and two high ones; fulls: the lowest number of all and two high ones, so text and number comparisons disagree
    const half = n => ({ plot: `P${n}`, size: 'half', tap: r.int(0, 1) === 1, overgrown: false });
    const full = n => ({ plot: `P${n}`, size: 'full', tap: r.int(0, 1) === 1, overgrown: false });
    const lowFull = { ...full(lowNums[0]), tap: true, overgrown: true };
    const plots = [lowFull, { ...half(lowNums[1]), tap: true }, half(lowNums[2]), half(highNums[0]), half(highNums[1]), full(highNums[2]), full(highNums[3])];
    const names = r.sample(GROWERS, 9), same = r.int(10, 40), pair = [names[0], names[1]].sort(ascii), later = () => r.int(60, 300);
    const applicants = [
      { name: pair[1], joinedDay: same, resident: true, wants: 'half', concession: true },                    // same-day pair, both half
      { name: pair[0], joinedDay: same, resident: true, wants: 'half', concession: r.int(0, 1) === 1 },
      { name: names[2], joinedDay: r.int(1, 9), resident: false, wants: 'half', concession: true },          // waited longest, outsider
      { name: names[3], joinedDay: same + r.int(1, 15), resident: true, wants: 'either', concession: true },  // either, while a full has the lowest number
      { name: names[4], joinedDay: later(), resident: false, wants: 'full', concession: false },
      { name: names[5], joinedDay: later(), resident: false, wants: 'either', concession: r.int(0, 1) === 1 },
      { name: names[6], joinedDay: later(), resident: true, wants: 'full', concession: true },
      { name: names[7], joinedDay: later(), resident: false, wants: r.pick(['half', 'full', 'either']), concession: r.int(0, 1) === 1 },
      { name: names[8], joinedDay: later(), resident: true, wants: 'full', concession: true },
    ];
    // keep the same-day pair in input with the later name first, the rest shuffled around them
    const rest = r.shuffle(applicants.slice(2)), at = r.int(0, rest.length);
    rest.splice(at, 0, applicants[0], applicants[1]);
    const input = { fullRent, monthsLeft, plots: r.shuffle(plots), applicants: rest };
    // the rent arithmetic readings only bite for some rents and months, so search for a pair where they all do
    const out = x => JSON.stringify(allotmentOffers.solve(x));
    const arithmetic = [{ halfDown: true }, { prorate: 'nearest' }, { concessionUp: true }, { concessionFirst: true }];
    for (let tries = 0; tries < 60; tries++) {
      const trial = { ...input, fullRent: 2 * r.int(20, 39) + 1, monthsLeft: r.pick([5, 7, 8, 9]) };
      const right = out(trial);
      if (arithmetic.every(w => JSON.stringify(allotmentOffers.solve(trial, w)) !== right)) return trial;
    }
    return input;
  }, 2000),
  solve(input, w = {}) {
    const num = p => Number(p.slice(1));
    const plotCmp = (a, b) => w.plotText ? ascii(a, b) : num(a) - num(b);
    const free = [...input.plots].sort((a, b) => plotCmp(a.plot, b.plot));
    const queue = input.applicants.map((a, i) => ({ ...a, i }))
      .sort((a, b) => (w.noResidentPriority ? 0 : (b.resident - a.resident)) || (a.joinedDay - b.joinedDay) || (w.sameDayInput ? a.i - b.i : ascii(a.name, b.name)));
    const m = input.monthsLeft, part = y => w.prorate === 'nearest' ? roundHalfUp(y * m, 12) : w.prorate === 'down' ? Math.floor(y * m / 12) : ceilDiv(y * m, 12);
    const owedFor = (p, a) => {
      const yearly = p.size === 'full' ? input.fullRent : w.halfDown ? Math.floor(input.fullRent / 2) : ceilDiv(input.fullRent, 2);
      const conc = a.concession && (a.resident || w.concessionAll);
      let rent = conc && w.concessionFirst ? part(Math.floor(yearly / 2)) : part(yearly);
      if (conc && !w.concessionFirst) rent = w.concessionUp ? ceilDiv(rent, 2) : Math.floor(rent / 2);
      if (p.overgrown) rent = 0;
      let levy = p.tap ? 4 : 0;
      if (levy && w.levyPartYear) levy = ceilDiv(4 * m, 12);
      if (levy && w.levyConcession && conc) levy = 2;
      if (p.overgrown && w.overgrownNoLevy) levy = 0;
      return rent + levy;
    };
    const offers = [], waiting = [];
    for (const a of queue) {
      const fullOk = a.resident || w.nonResFull, of = size => free.find(p => p.size === size);
      let pick;
      if (a.wants === 'half') pick = of('half');
      else if (a.wants === 'full') pick = fullOk ? of('full') : undefined;
      else if (w.eitherLowest) pick = free.find(p => p.size === 'half' || fullOk);
      else pick = of('half') ?? (fullOk || w.eitherNonResFull ? of('full') : undefined);
      if (!pick) { waiting.push(a); continue; }
      free.splice(free.indexOf(pick), 1);
      offers.push({ plot: pick.plot, name: a.name, owed: owedFor(pick, a) });
    }
    const rows = w.offersAsMade ? offers : [...offers].sort((a, b) => plotCmp(a.plot, b.plot));
    if (w.waitingInput) waiting.sort((a, b) => a.i - b.i);
    return {
      'plot-offers.csv': csv(['plot', 'name', 'owed'], rows.map(o => [o.plot, o.name, o.owed])),
      'offer-summary.json': json({ still_waiting: waiting.map(a => a.name), vacant: free.map(p => p.plot), owed: offers.reduce((s, o) => s + o.owed, 0) }),
    };
  },
};

// ---------------------------------------------------------------- 4. fridge-shelf-check (examples)
const FOODS = ['Yoghurt', 'Milk', 'Bananas', 'Lettuce', 'Cheese', 'Soup', 'Apples', 'Hummus', 'Pears', 'Bread', 'Carrots', 'Rice salad',
  'Plums', 'Kale', 'Juice', 'Eggs', 'Tomatoes', 'Butter', 'Coleslaw', 'Grapes', 'Spinach', 'Pasta salad', 'Oranges', 'Ham'];

const fridgeShelfCheck = withBrief({
  id: 'fridge-shelf-check',
  family: 'food safety checks',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'fridge-check.json', format: 'json' }],
  scenario: 'Go through the community fridge and tell me what has to come out today.',
  hint: 'fridge-check.json',
  examples: [
    { today: 12, items: [
      { item: 'Yoghurt', donor: 'corner shop', addedDay: 10, useBy: 12 }, { item: 'Milk', donor: 'Joan', addedDay: 9, useBy: 11 },
      { item: 'Bananas', donor: 'Ravi', addedDay: 10, useBy: null }, { item: 'Lettuce', donor: 'Joan', addedDay: 9, useBy: null },
      { item: 'Cheese', donor: 'deli', addedDay: 5, useBy: 20 }] },
    { today: 30, items: [
      { item: 'Soup', donor: 'cafe', addedDay: 24, useBy: 29 }, { item: 'Apples', donor: 'Mel', addedDay: 28, useBy: null },
      { item: 'Hummus', donor: 'deli', addedDay: 30, useBy: 30 }, { item: 'Pears', donor: 'Mel', addedDay: 26, useBy: null },
      { item: 'Bread', donor: 'cafe', addedDay: 25, useBy: 28 }, { item: 'Carrots', donor: 'Tom', addedDay: 30, useBy: null }] },
    { today: 7, items: [
      { item: 'Rice salad', donor: 'cafe', addedDay: 1, useBy: 9 }, { item: 'Plums', donor: 'Ravi', addedDay: 5, useBy: null },
      { item: 'Kale', donor: 'Tom', addedDay: 4, useBy: null }, { item: 'Juice', donor: 'corner shop', addedDay: 6, useBy: 7 },
      { item: 'Eggs', donor: 'Joan', addedDay: 4, useBy: 6 }] },
  ],
  conventions: [
    { id: 'use-by-day-kept', rule: 'An item is kept on its use-by day and removed after it.',
      wrongReadings: [{ name: 'removed on its use-by day', wrong: { useByExclusive: true } }] },
    { id: 'undated-two-days', rule: 'An item with no use-by date is kept for two days after it was added and removed from the third day.',
      wrongReadings: [{ name: 'undated items always kept', wrong: { undatedDays: Infinity } }, { name: 'undated items removed from the second day', wrong: { undatedDays: 1 } },
        { name: 'undated items kept for three days', wrong: { undatedDays: 3 } }] },
    { id: 'dated-ignore-age', rule: 'A dated item goes by its use-by day only, however long it has been in the fridge.',
      wrongReadings: [{ name: 'dated items also removed after two days', wrong: { datedAged: true } }] },
    { id: 'remove-order', rule: 'remove lists the oldest additions first; items added on the same day by name.',
      wrongReadings: [{ name: 'remove in input order', wrong: { removeInput: true } }, { name: 'remove by name only', wrong: { removeByName: true } },
        { name: 'same-day removals in input order', wrong: { removeTiesInput: true } },
        { name: 'dated removals before undated', wrong: { datedFirst: true } }, { name: 'undated removals before dated', wrong: { undatedFirst: true } }] },
    { id: 'keep-input-order', rule: 'keep lists items in input order.',
      wrongReadings: [{ name: 'keep by name', wrong: { keepByName: true } }, { name: 'keep by day added', wrong: { keepByAdded: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Which of our regular donors gave the fridge the most food? Rank them from input.json and put the list in donor-ranking.md.' },
    { kind: 'topic-question', prompt: 'What foods are usually not accepted by community fridges, and why are home-cooked meals often refused?' },
  ],
  make: guarded(function build(r) {
    const today = r.int(8, 60), names = r.sample(FOODS, 9), donors = ['Joan', 'Ravi', 'Mel', 'Tom', 'cafe', 'deli', 'corner shop', 'market stall'];
    const dated = (added, useBy) => ({ addedDay: today - added, useBy: today + useBy });
    const undated = age => ({ addedDay: today - age, useBy: null });
    const tieDay = r.int(3, 6);
    const specs = [
      dated(r.int(0, 2), 0),                 // use-by today
      dated(tieDay, -r.int(1, 2)),           // expired, part of a same-day pair
      undated(2), undated(3),                // the two-day boundary
      undated(tieDay > 3 ? tieDay : r.int(4, 6)),
      dated(r.int(3, 6), r.int(1, 6)),       // in for a while, still dated fine
      undated(r.int(0, 1)),
      dated(r.int(0, 6), r.int(-3, 5)),
      dated(tieDay, -r.int(1, 3)),           // expired on the same day added as the pair
    ];
    const items = specs.map((s, i) => ({ item: names[i], donor: r.pick(donors), ...s }))
      .filter(x => x.useBy === null || x.useBy >= x.addedDay);
    // put the same-day expired pair in input with the later name first
    const pair = [items.find((_, i) => i === 1), items.at(-1)].filter(x => x.addedDay === today - tieDay).sort((a, b) => ascii(a.item, b.item));
    const others = r.shuffle(items.filter(x => !pair.includes(x))), at = r.int(0, others.length);
    others.splice(at, 0, ...pair.reverse());
    return { today, items: others };
  }, 2000),
  solve(input, w = {}) {
    const limit = w.undatedDays ?? 2, remove = [], keep = [];
    input.items.forEach((x, i) => {
      const age = input.today - x.addedDay;
      const out = x.useBy === null ? age > limit : (w.useByExclusive ? x.useBy <= input.today : x.useBy < input.today) || (w.datedAged && age > 2);
      (out ? remove : keep).push({ ...x, i });
    });
    if (!w.removeInput) remove.sort((a, b) => w.removeByName ? ascii(a.item, b.item) : (w.datedFirst ? (a.useBy === null) - (b.useBy === null) : 0) || (w.undatedFirst ? (b.useBy === null) - (a.useBy === null) : 0)
      || (a.addedDay - b.addedDay) || (w.removeTiesInput ? a.i - b.i : ascii(a.item, b.item)));
    if (w.keepByName) keep.sort((a, b) => ascii(a.item, b.item));
    if (w.keepByAdded) keep.sort((a, b) => (a.addedDay - b.addedDay) || (a.i - b.i));
    return { 'fridge-check.json': json({ remove: remove.map(x => x.item), keep: keep.map(x => x.item) }) };
  },
}, 'A volunteer checks the community fridge every morning and takes out anything that should no longer be given away. Read input.json in the working folder. It has today (a whole day number) and items, an array of {item, donor, addedDay, useBy}: the day number the item was put in the fridge, and the use-by day printed on it, or null for loose fruit and vegetables that carry no date. Item names are unique and no item went in after its use-by day. Write fridge-check.json beside input.json, saying which items come out and which stay. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 5. sitter-tokens (examples)
const FAMILIES = ['Rhys', 'Ada', 'Mona', 'Kurt', 'Bea', 'Tariq', 'Noor', 'Gwen', 'Iker', 'Lotte', 'Pavel', 'Sunita', 'Owen', 'Elif', 'Dario', 'Hana'];

const sitterTokens = withBrief({
  id: 'sitter-tokens',
  family: 'credit balances',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'token-balances.csv', format: 'csv' }],
  scenario: 'Update everyone\'s token balance in our babysitting co-op after this week\'s evenings.',
  hint: 'token-balances.csv',
  examples: [
    { members: [{ name: 'Rhys', balance: 4 }, { name: 'Ada', balance: 8 }, { name: 'Mona', balance: 3 }, { name: 'Kurt', balance: 5 }],
      sits: [{ sitter: 'Ada', family: 'Kurt', start: '18:00', end: '19:10' }, { sitter: 'Rhys', family: 'Mona', start: '20:30', end: '22:10' },
        { sitter: 'Mona', family: 'Ada', start: '17:00', end: '20:00' }] },
    { members: [{ name: 'Tariq', balance: 2 }, { name: 'Bea', balance: 7 }, { name: 'Noor', balance: 5 }, { name: 'Gwen', balance: 4 }],
      sits: [{ sitter: 'Tariq', family: 'Bea', start: '19:20', end: '21:00' }, { sitter: 'Noor', family: 'Gwen', start: '21:00', end: '22:00' },
        { sitter: 'Gwen', family: 'Noor', start: '22:00', end: '22:30' }] },
    { members: [{ name: 'Pavel', balance: 3 }, { name: 'Lotte', balance: 3 }, { name: 'Iker', balance: 8 }, { name: 'Elif', balance: 0 }, { name: 'Dario', balance: 6 }],
      sits: [{ sitter: 'Elif', family: 'Iker', start: '18:30', end: '20:10' }, { sitter: 'Pavel', family: 'Dario', start: '19:00', end: '19:30' },
        { sitter: 'Lotte', family: 'Iker', start: '21:40', end: '23:00' }] },
  ],
  conventions: [
    { id: 'started-half-hours', rule: 'A sit earns one token for every started half hour.',
      wrongReadings: [{ name: 'completed half hours only', wrong: { tokens: 'completed' } }, { name: 'nearest half hour', wrong: { tokens: 'nearest' } },
        { name: 'two tokens per started hour', wrong: { tokens: 'hours' } }] },
    { id: 'late-bonus-after-ten', rule: 'A sit ending after 22:00 earns the sitter one extra token; ending at 22:00 exactly earns none.',
      wrongReadings: [{ name: 'a sit ending at 22:00 earns the extra token', wrong: { bonusInclusive: true } }] },
    { id: 'bonus-from-co-op', rule: 'The extra token comes from the co-op, so the family is charged only the sit\'s own tokens.',
      wrongReadings: [{ name: 'family pays the extra token too', wrong: { familyPaysBonus: true } }] },
    { id: 'row-order', rule: 'Highest balance first; equal balances keep the members list order.',
      wrongReadings: [{ name: 'equal balances by name', wrong: { tiesByName: true } }, { name: 'members list order only', wrong: { listOrder: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the sits in input.json, work out which member did the most sitting this week by total time and save the result as busiest-sitter.json.' },
    { kind: 'topic-question', prompt: 'How do babysitting co-ops usually stop one family from using far more sitting than it gives back?' },
  ],
  make: guarded(function build(r) {
    const names = r.sample(FAMILIES, 5), members = names.map(name => ({ name, balance: r.int(0, 8) }));
    const sit = (startMin, len) => { const [sitter, family] = r.sample(names, 2); return { sitter, family, start: hhmm(startMin), end: hhmm(startMin + len) }; };
    const odd = () => r.pick([70, 100, 130, 160]);
    const sits = [
      sit(17 * 60 + 10 * r.int(0, 12), odd()),            // early, uneven length
      sit(22 * 60 - 10 * r.int(3, 12), 0),                 // placeholder fixed below: ends at 22:00
      sit(0, 0),                                           // fixed below: runs past 22:00, ends by 23:00
      sit(17 * 60 + 10 * r.int(0, 12), 30 * r.int(1, 4)),
      sit(18 * 60 + 10 * r.int(0, 12), 10 * r.int(4, 15)),
    ];
    const s2 = toMin(sits[1].start); sits[1].end = hhmm(22 * 60); sits[1].start = hhmm(Math.min(s2, 22 * 60 - 30));
    const lateEnd = 22 * 60 + 10 * r.int(1, 6); sits[2].end = hhmm(lateEnd); sits[2].start = hhmm(lateEnd - odd());
    return { members, sits: r.shuffle(sits) };
  }, 2000),
  solve(input, w = {}) {
    const rows = input.members.map((m, i) => ({ name: m.name, b: m.balance, i })), by = n => rows.find(x => x.name === n);
    for (const s of input.sits) {
      const mins = toMin(s.end) - toMin(s.start), end = toMin(s.end);
      const base = w.tokens === 'completed' ? Math.floor(mins / 30) : w.tokens === 'nearest' ? Math.floor((mins + 15) / 30) : w.tokens === 'hours' ? 2 * ceilDiv(mins, 60) : ceilDiv(mins, 30);
      const bonus = (w.bonusInclusive ? end >= 22 * 60 : end > 22 * 60) ? 1 : 0;
      by(s.sitter).b += base + bonus;
      by(s.family).b -= base + (w.familyPaysBonus ? bonus : 0);
    }
    if (!w.listOrder) rows.sort((a, b) => (b.b - a.b) || (w.tiesByName ? ascii(a.name, b.name) : a.i - b.i));
    return { 'token-balances.csv': csv(['member', 'balance'], rows.map(x => [x.name, x.b])) };
  },
}, 'In a babysitting co-op, member families look after each other\'s children and pay in tokens instead of money. Read input.json in the working folder. It has members, an array of {name, balance} giving each member family and the tokens it holds before this week, and sits, an array of {sitter, family, start, end}: the member who did the sitting, the member whose children were looked after, and 24-hour HH:MM times on the same evening, with end later than start. Write token-balances.csv beside input.json with every member\'s balance after this week. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 6. tool-return-fees (examples)
const TOOLS = ['hedge trimmer', 'drill', 'ladder', 'pressure washer', 'jigsaw', 'sander', 'lawn mower', 'wallpaper steamer', 'grout float',
  'strimmer', 'carpet cleaner', 'mitre saw', 'stud finder', 'socket set', 'wheelbarrow', 'leaf blower'];
const BORROWERS = ['Abel', 'Brigid', 'Chidi', 'Dana', 'Eamon', 'Farah', 'Gil', 'Hattie', 'Ines', 'Jules', 'Kemal', 'Lorna', 'Marek', 'Nell'];

const toolReturnFees = withBrief({
  id: 'tool-return-fees',
  family: 'late fees',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'late-fees.csv', format: 'csv' }],
  scenario: 'Work out what members owe the tool library for tools that came back late.',
  hint: 'late-fees.csv',
  examples: [
    { returns: [{ tool: 'drill', member: 'Gil', outDay: 3, dueDays: 7, backDay: 10 }, { tool: 'ladder', member: 'Dana', outDay: 1, dueDays: 7, backDay: 16 },
      { tool: 'sander', member: 'Gil', outDay: 4, dueDays: 3, backDay: 9 }, { tool: 'jigsaw', member: 'Abel', outDay: 2, dueDays: 7, backDay: 12 }] },
    { returns: [{ tool: 'strimmer', member: 'Kemal', outDay: 20, dueDays: 3, backDay: 26 }, { tool: 'lawn mower', member: 'Farah', outDay: 18, dueDays: 3, backDay: 30 },
      { tool: 'socket set', member: 'Kemal', outDay: 19, dueDays: 7, backDay: 30 }, { tool: 'drill', member: 'Hattie', outDay: 21, dueDays: 7, backDay: 26 },
      { tool: 'ladder', member: 'Brigid', outDay: 15, dueDays: 7, backDay: 25 }, { tool: 'wallpaper steamer', member: 'Brigid', outDay: 16, dueDays: 7, backDay: 25 }] },
    { returns: [{ tool: 'pressure washer', member: 'Jules', outDay: 6, dueDays: 3, backDay: 10 }, { tool: 'stud finder', member: 'Ines', outDay: 2, dueDays: 3, backDay: 8 },
      { tool: 'sander', member: 'Eamon', outDay: 5, dueDays: 7, backDay: 14 }, { tool: 'mitre saw', member: 'Jules', outDay: 7, dueDays: 3, backDay: 11 },
      { tool: 'wheelbarrow', member: 'Ines', outDay: 4, dueDays: 7, backDay: 11 }] },
  ],
  conventions: [
    { id: 'due-day-on-time', rule: 'A tool back on day outDay + dueDays is on time; each day after that is a late day.',
      wrongReadings: [{ name: 'the due day itself counts as late', wrong: { dueDayLate: true } }] },
    { id: 'cap-per-tool', rule: 'Each late tool costs 1 per late day, up to 5 per tool; a member\'s tools are added with no overall limit.',
      wrongReadings: [{ name: 'no limit per tool', wrong: { noCap: true } }, { name: 'limit on the member\'s total', wrong: { capPerMember: true } }] },
    { id: 'on-time-left-out', rule: 'Members with no late tool are not listed.',
      wrongReadings: [{ name: 'members with nothing late listed with 0', wrong: { listAll: true } }] },
    { id: 'row-order', rule: 'Largest fee first; equal fees by member name.',
      wrongReadings: [{ name: 'equal fees in first-seen order', wrong: { tiesFirstSeen: true } }, { name: 'by member name only', wrong: { byName: true } },
        { name: 'equal fees by more late tools', wrong: { tiesByTools: true } }, { name: 'most late days first', wrong: { byDays: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From input.json, find which tools were borrowed for the longest stretch in total and save a list of tools with their days out as tool-usage.csv.' },
    { kind: 'topic-question', prompt: 'How do neighbourhood tool libraries decide which tools are worth buying for members to borrow?' },
  ],
  make: guarded(function build(r) {
    const people = r.sample(BORROWERS, 6), tools = r.shuffle(TOOLS), returns = [];
    const add = (member, late) => { const outDay = r.int(1, 30), dueDays = r.pick([3, 7, 14]); returns.push({ tool: tools.pop(), member, outDay, dueDays, backDay: outDay + dueDays + late }); };
    const [a, b, c, d] = people, [y, x] = people.slice(4).sort(ascii);
    add(a, r.int(6, 10));                         // over the per-tool limit
    add(b, r.int(3, 4)); add(b, r.int(3, 4));     // two tools, together over 5
    add(c, 0); add(c, r.int(-2, -1));             // nothing late
    add(d, 5); add(d, 0);                         // exactly 5 late, one on the due day
    const l1 = r.int(1, 2), l2 = r.int(1, 2);
    add(x, l1); add(x, l2); add(y, l1 + l2);      // equal fees: two tools against one, the one-tool member named earlier
    const xs = returns.filter(q => q.member === x), ys = returns.filter(q => q.member === y);
    const rest = r.shuffle(returns.filter(q => q.member !== x && q.member !== y)), at = r.int(0, rest.length);
    rest.splice(at, 0, xs[0], ...r.shuffle([xs[1], ys[0]]));  // x is seen before y
    return { returns: rest };
  }, 2000),
  solve(input, w = {}) {
    const by = new Map();
    input.returns.forEach(x => {
      if (!by.has(x.member)) by.set(x.member, { member: x.member, first: by.size, tools: 0, days: 0, fee: 0 });
      const late = x.backDay - (x.outDay + x.dueDays) + (w.dueDayLate ? 1 : 0), m = by.get(x.member);
      if (late <= 0) return;
      m.tools++; m.days += late; m.fee += w.noCap || w.capPerMember ? late : Math.min(late, 5);
    });
    const rows = [...by.values()].map(m => ({ ...m, fee: w.capPerMember ? Math.min(m.fee, 5) : m.fee })).filter(m => m.tools > 0 || w.listAll)
      .sort((a, b) => w.byName ? ascii(a.member, b.member) : w.byDays ? (b.days - a.days) || ascii(a.member, b.member)
        : (b.fee - a.fee) || (w.tiesByTools ? b.tools - a.tools : 0) || (w.tiesFirstSeen ? a.first - b.first : ascii(a.member, b.member)));
    return { 'late-fees.csv': csv(['member', 'late_tools', 'fee'], rows.map(m => [m.member, m.tools, m.fee])) };
  },
}, 'A neighbourhood tool library lends out tools for a set number of days and charges members a small fee, in whole pounds, when a tool comes back late. Read input.json in the working folder. It has returns, an array of {tool, member, outDay, dueDays, backDay}: the day number the tool went out, how many days the member could keep it, and the day number it came back. Write late-fees.csv beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 7. chore-points (examples)
const HOUSEMATES = ['Zara', 'Milo', 'Iris', 'Ben', 'Cass', 'Dev', 'Ewan', 'Fern', 'Gabi', 'Hari', 'Jo', 'Kit', 'Luca', 'Nina', 'Oli', 'Pia'];
const CHORES = ['hoovering', 'bathroom', 'kitchen floor', 'recycling', 'dishes', 'fridge clean', 'stairs', 'windows', 'laundry', 'hallway'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const chorePoints = withBrief({
  id: 'chore-points',
  family: 'points scoring',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'chore-points.csv', format: 'csv' }],
  scenario: 'Score this week\'s chore chart for our shared house.',
  hint: 'chore-points.csv',
  examples: [
    { housemates: ['Zara', 'Milo', 'Iris'], chores: { hoovering: 3, bathroom: 4, recycling: 1 }, log: [
      { day: 'Mon', who: 'Milo', chore: 'hoovering' }, { day: 'Tue', who: 'Zara', chore: 'recycling' }, { day: 'Tue', who: 'Iris', chore: 'recycling' },
      { day: 'Fri', who: 'Iris', chore: 'bathroom' }, { day: 'Sat', who: 'Zara', chore: 'hoovering' }] },
    { housemates: ['Dev', 'Cass', 'Ben', 'Ewan'], chores: { dishes: 2, stairs: 2, windows: 5 }, log: [
      { day: 'Mon', who: 'Ewan', chore: 'windows' }, { day: 'Tue', who: 'Cass', chore: 'dishes' }, { day: 'Thu', who: 'Dev', chore: 'dishes' },
      { day: 'Sat', who: 'Dev', chore: 'stairs' }, { day: 'Sun', who: 'Ben', chore: 'stairs' }, { day: 'Sun', who: 'Dev', chore: 'stairs' },
      { day: 'Sun', who: 'Ben', chore: 'dishes' }] },
    { housemates: ['Nina', 'Kit', 'Hari', 'Gabi'], chores: { laundry: 2, hallway: 1, 'fridge clean': 3 }, log: [
      { day: 'Mon', who: 'Gabi', chore: 'laundry' }, { day: 'Mon', who: 'Gabi', chore: 'laundry' }, { day: 'Wed', who: 'Hari', chore: 'fridge clean' },
      { day: 'Fri', who: 'Kit', chore: 'hallway' }, { day: 'Sat', who: 'Kit', chore: 'laundry' }, { day: 'Sun', who: 'Gabi', chore: 'hallway' }] },
  ],
  conventions: [
    { id: 'once-per-day', rule: 'A chore logged again on the same day scores nothing; the earliest log entry that day scores.',
      wrongReadings: [{ name: 'every entry scores', wrong: { allScore: true } }, { name: 'the later entry scores', wrong: { laterScores: true } },
        { name: 'only the same person repeating is ignored', wrong: { samePersonOnly: true } }] },
    { id: 'weekend-plus-one', rule: 'A chore done on Sat or Sun scores one point more than its chart value.',
      wrongReadings: [{ name: 'weekend points doubled', wrong: { weekendDouble: true } }, { name: 'only Sunday counts as weekend', wrong: { weekend: ['Sun'] } },
        { name: 'Friday counts as weekend too', wrong: { weekend: ['Fri', 'Sat', 'Sun'] } }] },
    { id: 'zero-listed', rule: 'Every housemate is listed, with 0 if they scored nothing.',
      wrongReadings: [{ name: 'housemates with no points left out', wrong: { dropZero: true } }] },
    { id: 'row-order', rule: 'Most points first; equal points keep the housemates list order.',
      wrongReadings: [{ name: 'equal points by name', wrong: { tiesByName: true } }, { name: 'equal points by who logged a chore earlier', wrong: { tiesFirstLogged: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Which jobs on our chart went undone all week? Check input.json and write them into neglected-jobs.json.' },
    { kind: 'topic-question', prompt: 'In a shared house, does a points-based chore chart work better than simply taking turns with each job?' },
  ],
  make: guarded(function build(r) {
    const housemates = r.sample(HOUSEMATES, 5), names = r.sample(CHORES, 4), chores = {};
    names.forEach(c => { chores[c] = r.int(1, 5); });
    chores[names[0]] = r.int(2, 5);
    const entry = (day, who, chore) => ({ day, who, chore }), log = [];
    const doer = () => r.pick(housemates.slice(0, 4));
    log.push(entry('Mon', doer(), r.pick(names)));
    const twice = r.pick(names), [p, q] = r.sample(housemates.slice(0, 4), 2), dupDay = r.pick(['Tue', 'Wed', 'Thu']);
    log.push(entry(dupDay, p, twice), entry(dupDay, q, twice));     // two people, same chore, same day
    log.push(entry('Fri', doer(), r.pick(names)));
    log.push(entry('Sat', doer(), names[0]), entry('Sun', doer(), r.pick(names)));
    for (let k = 0; k < 2; k++) log.push(entry(r.pick(DAYS), doer(), r.pick(names)));
    const sorted = log.map((e, i) => ({ e, i })).sort((a, b) => (DAYS.indexOf(a.e.day) - DAYS.indexOf(b.e.day)) || (a.i - b.i)).map(x => x.e);
    return { housemates, chores, log: sorted };
  }, 2000),
  solve(input, w = {}) {
    const rows = input.housemates.map((name, i) => ({ name, pts: 0, i, firstLog: Infinity }));
    const weekend = w.weekend ?? ['Sat', 'Sun'], counted = new Map();
    input.log.forEach((e, i) => {
      const key = w.samePersonOnly ? `${e.day}\0${e.chore}\0${e.who}` : `${e.day}\0${e.chore}`;
      if (w.allScore) counted.set(`${i}`, i);
      else if (w.laterScores || !counted.has(key)) counted.set(key, i);
    });
    for (const i of counted.values()) {
      const e = input.log[i], base = input.chores[e.chore], row = rows.find(x => x.name === e.who);
      row.pts += weekend.includes(e.day) ? (w.weekendDouble ? 2 * base : base + 1) : base;
    }
    input.log.forEach((e, i) => { const row = rows.find(x => x.name === e.who); row.firstLog = Math.min(row.firstLog, i); });
    const out = rows.filter(x => x.pts > 0 || !w.dropZero)
      .sort((a, b) => (b.pts - a.pts) || (w.tiesByName ? ascii(a.name, b.name) : w.tiesFirstLogged ? (a.firstLog - b.firstLog) || (a.i - b.i) : a.i - b.i));
    return { 'chore-points.csv': csv(['housemate', 'points'], out.map(x => [x.name, x.pts])) };
  },
}, 'A shared house keeps a weekly chore chart: each chore on the chart is worth some points, and housemates log the chores they do. Read input.json in the working folder. It has housemates (the names on the chart), chores (an object mapping each chore to its points) and log, an array of {day, who, chore} in the sequence the entries were written down through the week, where day is Mon, Tue, Wed, Thu, Fri, Sat or Sun. Every logged chore is on the chart and every name in the log is a housemate. Write chore-points.csv beside input.json with the week\'s scores. '
  + EXAMPLES_OUTRO);

const B = defineBatch({ batch: 5, tasks: [flatMeterBills, binRotaPlan, allotmentOffers, fridgeShelfCheck, sitterTokens, toolReturnFees, chorePoints],
  topicWords: ['allotment', 'babysit', 'community fridge', 'tool library', 'chore', 'bin rota', 'wheelie bin', 'meter reading', 'housing co-op'] });
export const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, task, outputsFor, promptFor, makeCase, nearMisses, wrongReadings } = B;
