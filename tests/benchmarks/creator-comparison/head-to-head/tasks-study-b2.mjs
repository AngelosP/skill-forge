// Study batch 2: transport and travel. Seven tasks: two rule-stated, one hard and four example-driven.
// See BUILDING-TASKS.md. Every task carries split: 'study'.
import { json, csv, ascii, guarded, withBrief, dollars, defineBatch, ceilDiv, toMin, hhmm, EXAMPLES_OUTRO } from './tasks-study-kit.mjs';

const uniqueCodes = (r, n, make) => { const s = new Set(); while (s.size < n) s.add(make()); return [...s]; };
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
const letter = r => LETTERS[r.int(0, LETTERS.length - 1)];

// ---------------------------------------------------------------- 1. toll-road-charges (rules)
const ACCOUNTS = ['Alder Haulage', 'Brookside Removals', 'Cobalt Logistics', 'Dunmore Farms', 'Eastfield Builders', 'Fenwick Coaches',
  'Granger Plant Hire', 'Holloway Produce'];
const VEHICLES = ['car', 'van', 'lorry'];

const tollRoadCharges = {
  id: 'toll-road-charges',
  family: 'road tolls',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'tolls.csv', format: 'csv' }, { name: 'accounts.json', format: 'json' }],
  description: 'Bill the business accounts that use a motorway toll road. Read input.json in the working folder. It has ratePerKmCents (an object giving the whole-cent rate per kilometre for each vehicle class: car, van and lorry), minimumCents, peak (an object {from, to} of 24-hour HH:MM times), peakPercent (a whole number) and journeys (an array of {ref, account, vehicle, enteredKm, exitedKm, time}). enteredKm and exitedKm are the whole-kilometre marker posts where the vehicle joined and left the road, and time is the HH:MM time it passed the entry gantry. Refs are unique, and no account has two journeys at the same time.\n\n'
    + 'Vehicles travel in both directions, so the distance of a journey is the larger of its two marker posts minus the smaller. The base toll is the distance times the rate for the vehicle\'s class. A journey whose base toll comes to less than minimumCents is charged minimumCents instead; this minimum applies to the base toll only.\n\n'
    + 'A journey is in the peak when its time is at or after peak.from and before peak.to, so a vehicle passing the gantry at exactly peak.to is off-peak. A peak journey pays a surcharge of peakPercent percent of its base toll (after the minimum has been applied), rounded up to the next whole cent whenever there is any fraction of a cent. The charge is the base toll plus any surcharge.\n\n'
    + 'Write tolls.csv beside input.json with the header ref,account,km,charge and one row per journey. charge is in dollars with exactly two decimals and no currency sign. Order the rows by account name in ascending ASCII order, and an account\'s journeys by time, earliest first.\n\n'
    + 'Write accounts.json beside input.json: a JSON array with one object {account, journeys, totalCents} per account that appears in the journeys, where journeys is the number of its journeys and totalCents the sum of their charges in cents. Order it by totalCents, largest first; accounts with equal totals go in ascending ASCII order of name.\n\n'
    + 'Example: with a van rate of 14 cents, a 30 percent peak and a minimum of 150 cents, a van entering at post 61 and leaving at post 38 at 08:12, inside a 07:00 to 09:30 peak, travels 23 km. Its base toll is 322 cents, the surcharge is 96.6 cents, which becomes 97, so the charge is 4.19. A car at 9 cents a kilometre travelling 12 km at the same time has a base toll of 108 cents, raised to 150, plus a surcharge of 45, so it pays 1.95.',
  scenario: 'Prepare this month\'s statements for the business accounts on the toll road.',
  hint: 'tolls.csv and accounts.json',
  conventions: [
    { id: 'peak-window', rule: 'Peak is from peak.from (included) to peak.to (excluded).',
      wrongReadings: [{ name: 'peak.to is still peak', wrong: { endInclusive: true } }, { name: 'peak.from is still off-peak', wrong: { startExclusive: true } }] },
    { id: 'surcharge-rounded-up', rule: 'The surcharge rounds any fraction of a cent up.',
      wrongReadings: [{ name: 'surcharge rounded half up', wrong: { surcharge: 'half-up' } }, { name: 'surcharge rounded down', wrong: { surcharge: 'down' } }] },
    { id: 'minimum-before-surcharge', rule: 'The minimum raises the base toll, and the surcharge is worked out on the raised base.',
      wrongReadings: [{ name: 'minimum applied to the whole charge', wrong: { minimumOnTotal: true } }] },
    { id: 'journey-order', rule: 'tolls.csv is ordered by account name, then time.',
      wrongReadings: [{ name: 'rows in input order', wrong: { rowsInput: true } }, { name: 'rows by ref', wrong: { rowsByRef: true } }] },
    { id: 'account-order', rule: 'accounts.json is ordered by total, largest first.',
      wrongReadings: [{ name: 'accounts by name', wrong: { accountsByName: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Count the vehicles of each class that passed the entry gantry in every hour, taking the journeys listed in input.json, and write the counts to gantry-traffic.csv.' },
    { kind: 'topic-question', prompt: 'Why do some motorways charge lorries several times more than cars per kilometre, and does it reflect the wear they cause to the road surface?' },
  ],
  make: guarded(function build(r) {
    const accounts = r.sample(ACCOUNTS, 3), peakPercent = r.pick([15, 20, 30, 35]), minimumCents = r.pick([120, 150, 180]);
    const ratePerKmCents = { car: r.pick([7, 9, 11]), van: r.pick([13, 14, 17]), lorry: r.pick([21, 23, 26]) };
    const from = r.pick([7 * 60, 7 * 60 + 30]), to = r.pick([9 * 60, 9 * 60 + 30]);
    const used = new Set([from, to]);
    const freeTime = (lo, hi) => { for (;;) { const t = r.int(lo, hi); if (!used.has(t)) { used.add(t); return t; } } };
    const specs = [
      [from, r.pick(VEHICLES), r.int(15, 60)],                 // exactly at the start of the peak
      [to, r.pick(VEHICLES), r.int(15, 60)],                   // exactly at the end of the peak
      [freeTime(from + 1, to - 1), 'car', r.int(1, 3)],        // short peak journey below the minimum
      [freeTime(from + 1, to - 1), r.pick(VEHICLES), r.int(8, 70)],
      [freeTime(from + 1, to - 1), r.pick(VEHICLES), r.int(8, 70)],
      [freeTime(6 * 60, from - 1), r.pick(VEHICLES), r.int(2, 70)],
      [freeTime(to + 1, 11 * 60), r.pick(VEHICLES), r.int(2, 70)],
      [freeTime(to + 1, 11 * 60), r.pick(VEHICLES), r.int(5, 70)],
    ];
    const refs = uniqueCodes(r, specs.length, () => `TJ-${r.int(1000, 9999)}`);
    const journeys = r.shuffle(specs).map(([time, vehicle, km], i) => {
      const lo = r.int(0, 130 - km), [enteredKm, exitedKm] = r.int(0, 1) ? [lo, lo + km] : [lo + km, lo];
      return { ref: refs[i], account: accounts[i % 3], vehicle, enteredKm, exitedKm, time: hhmm(time) };
    });
    return { ratePerKmCents, minimumCents, peak: { from: hhmm(from), to: hhmm(to) }, peakPercent, journeys: r.shuffle(journeys) };
  }, 2000),
  solve(input, w = {}) {
    const from = toMin(input.peak.from), to = toMin(input.peak.to), p = input.peakPercent;
    const sur = base => w.surcharge === 'half-up' ? Math.floor((base * p + 50) / 100) : w.surcharge === 'down' ? Math.floor(base * p / 100) : ceilDiv(base * p, 100);
    const rows = input.journeys.map((j, i) => {
      const km = Math.abs(j.exitedKm - j.enteredKm), t = toMin(j.time), raw = km * input.ratePerKmCents[j.vehicle];
      const peak = (w.startExclusive ? t > from : t >= from) && (w.endInclusive ? t <= to : t < to);
      const charge = w.minimumOnTotal ? Math.max(raw + (peak ? sur(raw) : 0), input.minimumCents)
        : (b => b + (peak ? sur(b) : 0))(Math.max(raw, input.minimumCents));
      return { ref: j.ref, account: j.account, km, charge, t, i };
    });
    if (w.rowsByRef) rows.sort((a, b) => ascii(a.ref, b.ref));
    else if (!w.rowsInput) rows.sort((a, b) => ascii(a.account, b.account) || (a.t - b.t));
    const totals = [];
    for (const x of rows) {
      let a = totals.find(y => y.account === x.account);
      if (!a) totals.push(a = { account: x.account, journeys: 0, totalCents: 0 });
      a.journeys++; a.totalCents += x.charge;
    }
    totals.sort((a, b) => w.accountsByName ? ascii(a.account, b.account) : (b.totalCents - a.totalCents) || ascii(a.account, b.account));
    return {
      'tolls.csv': csv(['ref', 'account', 'km', 'charge'], rows.map(x => [x.ref, x.account, x.km, dollars(x.charge)])),
      'accounts.json': json(totals),
    };
  },
};

// ---------------------------------------------------------------- 2. excess-baggage (rules)
const TRAVELLERS = ['Ines Duarte', 'Tomas Berg', 'Aiko Mori', 'Rafael Soto', 'Grace Obi', 'Henrik Lund', 'Leila Haddad', 'Marco Bianchi',
  'Nina Petrova', 'Owen Price', 'Priya Shah', 'Sven Ek', 'Wanda Kowal', 'Yusuf Demir', 'Clara Jensen', 'Bruno Alves'];

const excessBaggage = {
  id: 'excess-baggage',
  family: 'check-in baggage fees',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'excess-baggage.csv', format: 'csv' }],
  description: 'Work out the excess baggage fees at an airline check-in desk. Read input.json in the working folder. It has allowances (an object mapping each cabin, such as economy or business, to {pieces, kg}: how many checked bags the ticket includes and the weight limit for each bag), extraPieceCents, overweightCents and passengers (an array of {booking, name, cabin, bags}, where bags lists the weight of each checked bag in whole kilograms, in the order the bags were put on the belt). Names are unique.\n\n'
    + 'The included pieces are the bags put on the belt earliest: if a cabin includes 2 pieces, the passenger\'s 3rd and later bags are extra pieces, and each extra piece costs extraPieceCents.\n\n'
    + 'Every bag, extra pieces included, is weighed on its own against the cabin\'s kg limit; the limit is per bag and unused weight on one bag never helps another. A bag at or under the limit costs nothing for weight. A heavier bag pays overweightCents for every started 5 kg over the limit: 1 to 5 kg over is one step, 6 to 10 kg over is two steps, and so on. A passenger\'s fee is the total of their extra-piece and overweight charges.\n\n'
    + 'Write excess-baggage.csv beside input.json with the header booking,name,bags,fee. List only passengers whose fee is more than zero. bags is the number of bags they checked and fee is in dollars with exactly two decimals and no currency sign. Order the rows by fee, largest first; passengers with equal fees go in ascending ASCII order of name. When nobody owes anything, the file holds just the header.\n\n'
    + 'Example: economy includes 1 piece of up to 23 kg, an extra piece costs 6500 cents and each overweight step 2000 cents. A passenger with bags of 29 kg and 12 kg pays 4000 for the 29 kg bag (6 kg over, two steps) and 6500 for the 12 kg bag (an extra piece within the weight limit), so their fee is 105.00.',
  scenario: 'Work out what the passengers at the check-in desk owe for their bags.',
  hint: 'excess-baggage.csv',
  conventions: [
    { id: 'per-bag-limit', rule: 'Each bag is weighed against the limit on its own; nothing is pooled.',
      wrongReadings: [{ name: 'weight pooled over all the bags', wrong: { pooled: true } }] },
    { id: 'started-steps', rule: 'Every started 5 kg over the limit is a step.',
      wrongReadings: [{ name: 'completed 5 kg steps only', wrong: { completedSteps: true } }] },
    { id: 'extra-pieces-weighed', rule: 'Extra pieces are weighed too.',
      wrongReadings: [{ name: 'extra pieces pay only the piece fee', wrong: { extraNotWeighed: true } }] },
    { id: 'owing-only', rule: 'Only passengers with a fee above zero are listed.',
      wrongReadings: [{ name: 'every passenger listed', wrong: { listAll: true } }] },
    { id: 'fee-order', rule: 'Rows by fee, largest first, equal fees by name.',
      wrongReadings: [{ name: 'rows in input order', wrong: { rowsInput: true } }, { name: 'equal fees by booking', wrong: { tiesByBooking: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Total the checked bag weight per cabin from input.json so the loaders know what is going into the hold; put it in hold-load.json.' },
    { kind: 'topic-question', prompt: 'Why do airlines limit each checked bag to around 23 or 32 kilograms instead of only limiting the total weight per passenger?' },
  ],
  make: guarded(function build(r) {
    const allowances = { economy: { pieces: 1, kg: 23 }, premium: { pieces: 2, kg: 23 }, business: { pieces: 2, kg: r.pick([28, 32]) } };
    const extraPieceCents = r.pick([5500, 6000, 6500, 7500]), overweightCents = r.pick([1500, 2000, 2500]);
    const kg = c => allowances[c].kg;
    const specs = [
      ['economy', [23]],                                            // exactly at the limit: owes nothing
      ['premium', [kg('premium') + r.int(1, 4), r.int(8, 18)]],     // part of a step over, the other bag light
      ['economy', [r.int(12, 22), kg('economy') + r.int(2, 9)]],    // an overweight extra piece
      ['economy', [r.int(14, 23), r.int(6, 20)]],                   // an extra piece within the limit
      ['business', [r.int(15, 28), r.int(10, 28), r.int(5, 15)]],   // the same fee: one extra piece
      ['premium', [r.int(10, 23), kg('premium') + r.int(1, 12)]],
      [r.pick(['economy', 'premium', 'business']), [r.int(10, 33)]],
    ];
    const names = r.sample(TRAVELLERS, specs.length);
    const bookings = uniqueCodes(r, specs.length, () => Array.from({ length: 6 }, () => r.pick([letter(r), String(r.int(2, 9))])).join(''));
    const passengers = r.shuffle(specs).map(([cabin, bags], i) => ({ booking: bookings[i], name: names[i], cabin, bags }));
    return { allowances, extraPieceCents, overweightCents, passengers };
  }, 2000),
  solve(input, w = {}) {
    const steps = over => over <= 0 ? 0 : w.completedSteps ? Math.floor(over / 5) : ceilDiv(over, 5);
    const rows = input.passengers.map((p, i) => {
      const a = input.allowances[p.cabin], extra = Math.max(0, p.bags.length - a.pieces);
      const weighed = w.extraNotWeighed ? p.bags.slice(0, a.pieces) : p.bags;
      const n = w.pooled ? steps(weighed.reduce((s, b) => s + b, 0) - a.kg * weighed.length) : weighed.reduce((s, b) => s + steps(b - a.kg), 0);
      return { ...p, fee: extra * input.extraPieceCents + n * input.overweightCents, i };
    }).filter(x => w.listAll || x.fee > 0);
    if (!w.rowsInput) rows.sort((a, b) => (b.fee - a.fee) || (w.tiesByBooking ? ascii(a.booking, b.booking) : ascii(a.name, b.name)));
    return { 'excess-baggage.csv': csv(['booking', 'name', 'bags', 'fee'], rows.map(x => [x.booking, x.name, x.bags.length, dollars(x.fee)])) };
  },
};

// ---------------------------------------------------------------- 3. taxi-fare-rules (hard)
const DRIVERS = ['Abel', 'Bridget', 'Chidi', 'Dorota', 'Emre', 'Fiona', 'Goran', 'Hana', 'Imran', 'Jolene'];
const T = { flag: { day: 400, night: 550 }, km: { day: 200, night: 260 }, min: { day: 1000, night: 1400 }, wait: 60, airport: 500, group: 700, booking: 300 };

const taxiFareRules = {
  id: 'taxi-fare-rules',
  family: 'metered fares',
  style: 'hard',
  split: 'study',
  outputs: [{ name: 'fares.csv', format: 'csv' }, { name: 'drivers.json', format: 'json' }],
  description: 'Price a night\'s work for a city taxi co-operative. Read input.json in the working folder. It has journeys, an array of {ref, driver, start, km, waitMinutes, passengers, airport, booked, concession}. start is the 24-hour HH:MM time the meter started; km and waitMinutes are whole numbers; passengers is how many people rode; airport is true for a pick-up at the airport rank; booked is true when the journey was ordered through the co-operative\'s dispatch line rather than hailed in the street; concession is true when the passenger showed a council concession card. Refs are unique and no two journeys start at the same time. All amounts below are in cents.\n\n'
    + 'The co-operative\'s fare card, as printed on the inside of every cab door, is the only thing that decides a fare. Cab colour, the payment method (cash, card or account) and whether the driver owns the vehicle make no difference, and tips are handled separately.\n\n'
    + 'Tariff. The night tariff applies to a journey whose meter starts at 22:00 or later, or before 06:00; a journey starting at exactly 06:00 is on the day tariff, and one starting at exactly 22:00 is on the night tariff. Only the start time matters, even if the journey runs into the other tariff\'s hours.\n\n'
    + 'Meter. The meter is the flag fall (400 by day, 550 by night) plus the distance charge plus the waiting charge. The distance charge is 200 per km by day and 260 per km by night for the first 20 km; every km beyond the 20th is charged at half that rate (100 by day, 130 by night), while the first 20 km stay at the full rate. Waiting is free for waits of up to and including 3 minutes; a longer wait is charged 60 for every minute of it, the first 3 minutes included.\n\n'
    + 'Minimum. When the meter comes to less than the minimum fare (1000 by day, 1400 by night), the meter is raised to the minimum. The minimum is checked against the meter alone, before any surcharge is added.\n\n'
    + 'Surcharges are then added to the meter. An airport pick-up adds 500, except that the airport surcharge is waived for booked journeys. A party of 5 or more passengers needs a larger vehicle and adds 700; 4 passengers ride in a normal cab and add nothing.\n\n'
    + 'Concessions. For a concession card holder the meter plus surcharges is halved, and when the half ends in 5 cents it is rounded up to the next 10 cents, so the fare stays a whole number of 10 cents.\n\n'
    + 'Booking fee. A booked journey then adds a booking fee of 300. The booking fee is never halved, and it belongs to the dispatch line, not the driver. The fare the passenger pays is the result of all the steps above.\n\n'
    + 'Write fares.csv beside input.json with the header ref,tariff,fare and one row per journey. tariff is day or night, and fare is in dollars with exactly two decimals and no currency sign. The co-operative\'s working day runs from 06:00 to 05:59 the next morning, so order the rows by start time within that working day: journeys from 06:00 to 23:59 come first, in time order, and then journeys from 00:00 to 05:59, in time order.\n\n'
    + 'Write drivers.json beside input.json: a JSON array with one object {driver, journeys, takings} per driver, where journeys is the number of their journeys and takings is the total of their fares without the booking fees, in dollars as a string with exactly two decimals (for example "64.30"). Order it by takings, largest first; drivers with equal takings go in ascending ASCII order of name.\n\n'
    + 'Example: a booked journey starting at 21:40 for 24 km with a 5-minute wait, 2 passengers and a concession card has a meter of 400 + 20 × 200 + 4 × 100 + 5 × 60 = 5100, above the 1000 minimum. There are no surcharges, half of 5100 is 2550, and with the booking fee the fare is 2850, shown as 28.50. Its driver\'s takings include 25.50 from it.',
  scenario: 'Price up the taxi co-operative\'s journeys from yesterday evening.',
  hint: 'fares.csv and drivers.json',
  conventions: [
    { id: 'night-from-ten', rule: 'A journey starting at exactly 22:00 is on the night tariff.',
      wrongReadings: [{ name: 'a 22:00 start is on the day tariff', wrong: { tenPmDay: true } }] },
    { id: 'day-from-six', rule: 'A journey starting at exactly 06:00 is on the day tariff.',
      wrongReadings: [{ name: 'a 06:00 start is on the night tariff', wrong: { sixNight: true } }] },
    { id: 'half-rate-beyond-twenty', rule: 'Only the km beyond the 20th are charged at half rate.',
      wrongReadings: [{ name: 'the whole distance at half rate once over 20 km', wrong: { allHalf: true } }] },
    { id: 'waiting', rule: 'Waits up to 3 minutes are free; a longer wait pays for every minute.',
      wrongReadings: [{ name: 'the 3 free minutes taken off a longer wait', wrong: { waitDeducted: true } }, { name: 'a 3-minute wait is charged', wrong: { waitThreeCharged: true } }] },
    { id: 'minimum-on-meter', rule: 'The minimum is checked against the meter before surcharges.',
      wrongReadings: [{ name: 'minimum checked after surcharges', wrong: { minAfterSurcharges: true } }] },
    { id: 'airport-waived-when-booked', rule: 'Booked journeys pay no airport surcharge.',
      wrongReadings: [{ name: 'airport surcharge on booked journeys too', wrong: { airportAlways: true } }] },
    { id: 'large-party', rule: 'The larger-vehicle surcharge starts at 5 passengers.',
      wrongReadings: [{ name: 'surcharge from 4 passengers', wrong: { groupFromFour: true } }] },
    { id: 'concession-rounds-up', rule: 'A concession half ending in 5 cents rounds up to the next 10 cents.',
      wrongReadings: [{ name: 'concession half rounded down', wrong: { concessionDown: true } }] },
    { id: 'booking-fee-not-halved', rule: 'The booking fee is added after the concession and never halved.',
      wrongReadings: [{ name: 'booking fee halved too', wrong: { bookingHalved: true } }] },
    { id: 'working-day-order', rule: 'fares.csv follows the working day from 06:00, so after-midnight journeys come last.',
      wrongReadings: [{ name: 'plain clock order', wrong: { clockOrder: true } }] },
    { id: 'driver-order', rule: 'drivers.json is ordered by takings, largest first.',
      wrongReadings: [{ name: 'drivers by name', wrong: { driversByName: true } }] },
    { id: 'takings-without-booking-fee', rule: 'Takings leave out booking fees.',
      wrongReadings: [{ name: 'takings include booking fees', wrong: { takingsWithFee: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Tell me how many kilometres each driver drove and how long each spent waiting, going by the journeys in input.json; store the result in driver-distances.csv.' },
    { kind: 'topic-question', prompt: 'Is it common for taxi fare cards to charge more at night, and how do cities usually decide when the night tariff begins?' },
  ],
  make: guarded(function build(r) {
    const drivers = r.sample(DRIVERS, 3), used = new Set([22 * 60, 6 * 60]);
    const at = (lo, hi) => { for (;;) { const t = 5 * r.int(lo / 5, hi / 5); if (!used.has(t)) { used.add(t); return t; } } };
    const j = (start, o) => ({ start, km: r.int(3, 15), waitMinutes: r.int(0, 2), passengers: r.int(1, 3), airport: false, booked: false, concession: false, ...o });
    const day = () => at(6 * 60 + 5, 21 * 60 + 55), any = () => at(0, 23 * 60 + 55);
    const specs = [
      j(22 * 60, { km: r.int(4, 15), booked: true, concession: true }),
      j(6 * 60, { km: r.int(21, 30), passengers: 4 }),
      j(at(10, 5 * 60 + 50), { km: r.int(3, 12), passengers: 5, waitMinutes: r.int(4, 9) }),
      j(day(), { km: r.int(1, 2), airport: true }),
      j(day(), { km: r.int(8, 15), waitMinutes: 3 }),
      j(any(), { km: r.int(10, 25), airport: true, booked: true }),
      j(any(), { km: r.int(5, 15), concession: true, waitMinutes: r.pick([0, 1, 2, 4, 5]) }),
      j(any(), { km: r.int(2, 20) }),
    ];
    const refs = uniqueCodes(r, specs.length, () => `CAB-${r.int(100, 999)}`);
    const order = r.shuffle(specs.map((_, i) => i));
    const journeys = order.map((k, i) => {
      const s = specs[k];
      return { ref: refs[i], driver: drivers[i < 3 ? i : r.int(0, 2)], start: hhmm(s.start), km: s.km, waitMinutes: s.waitMinutes,
        passengers: s.passengers, airport: s.airport, booked: s.booked, concession: s.concession };
    });
    return { journeys };
  }, 2000),
  solve(input, w = {}) {
    const rows = input.journeys.map((x, i) => {
      const t = toMin(x.start);
      const night = (w.tenPmDay ? t > 22 * 60 : t >= 22 * 60) || (w.sixNight ? t <= 6 * 60 : t < 6 * 60);
      const tariff = night ? 'night' : 'day', rate = T.km[tariff];
      const distance = w.allHalf && x.km > 20 ? x.km * rate / 2 : Math.min(x.km, 20) * rate + Math.max(0, x.km - 20) * rate / 2;
      const waited = w.waitThreeCharged ? x.waitMinutes >= 3 : x.waitMinutes > 3;
      const waiting = waited ? (w.waitDeducted ? x.waitMinutes - 3 : x.waitMinutes) * T.wait : 0;
      const meter = T.flag[tariff] + distance + waiting;
      const surcharges = (x.airport && (w.airportAlways || !x.booked) ? T.airport : 0) + (x.passengers >= (w.groupFromFour ? 4 : 5) ? T.group : 0);
      let fare = w.minAfterSurcharges ? Math.max(meter + surcharges, T.min[tariff]) : Math.max(meter, T.min[tariff]) + surcharges;
      const fee = x.booked ? T.booking : 0;
      if (x.concession) {
        const half = (fare + (w.bookingHalved ? fee : 0)) / 2;
        fare = w.concessionDown ? Math.floor(half / 10) * 10 : Math.ceil(half / 10) * 10;
        if (!w.bookingHalved) fare += fee;
      } else fare += fee;
      return { ref: x.ref, driver: x.driver, tariff, fare, fee, key: w.clockOrder || t >= 6 * 60 ? t : t + 24 * 60, i };
    });
    rows.sort((a, b) => a.key - b.key);
    const drivers = [];
    for (const x of input.journeys.map((_, i) => rows.find(y => y.i === i))) {
      let d = drivers.find(y => y.driver === x.driver);
      if (!d) drivers.push(d = { driver: x.driver, journeys: 0, cents: 0 });
      d.journeys++; d.cents += x.fare - (w.takingsWithFee ? 0 : x.fee);
    }
    drivers.sort((a, b) => w.driversByName ? ascii(a.driver, b.driver) : (b.cents - a.cents) || ascii(a.driver, b.driver));
    return {
      'fares.csv': csv(['ref', 'tariff', 'fare'], rows.map(x => [x.ref, x.tariff, dollars(x.fare)])),
      'drivers.json': json(drivers.map(d => ({ driver: d.driver, journeys: d.journeys, takings: dollars(d.cents) }))),
    };
  },
};

// ---------------------------------------------------------------- 4. delay-repay-claims (examples)
const delayRepayClaims = withBrief({
  id: 'delay-repay-claims',
  family: 'delay compensation',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'delay-payouts.csv', format: 'csv' }],
  scenario: 'Work out the delay compensation owed to our rail passengers for yesterday.',
  hint: 'delay-payouts.csv',
  examples: [
    { journeys: [
      { ticket: 'RT-5310', fare: 24, departDue: '07:40', departed: '07:58', arriveDue: '08:35', arrived: '08:49' },
      { ticket: 'RT-2207', fare: 36, departDue: '09:15', departed: '09:20', arriveDue: '10:05', arrived: '10:35' },
      { ticket: 'RT-4718', fare: 20, departDue: '11:00', departed: '11:02', arriveDue: '11:50', arrived: '12:05' },
      { ticket: 'RT-1096', fare: 13, departDue: '12:30', departed: null, arriveDue: '13:45', arrived: null }] },
    { journeys: [
      { ticket: 'RT-8841', fare: 30, departDue: '06:30', departed: '06:30', arriveDue: '07:45', arrived: '08:44' },
      { ticket: 'RT-3325', fare: 16, departDue: '12:10', departed: '12:40', arriveDue: '13:00', arrived: '13:29' },
      { ticket: 'RT-6604', fare: 22, departDue: '14:00', departed: '14:05', arriveDue: '15:20', arrived: '15:15' },
      { ticket: 'RT-7150', fare: 28, departDue: '16:45', departed: '17:50', arriveDue: '18:30', arrived: '19:30' }] },
    { journeys: [
      { ticket: 'RT-9012', fare: 12, departDue: '08:00', departed: '08:10', arriveDue: '09:00', arrived: '10:35' },
      { ticket: 'RT-0458', fare: 40, departDue: '09:25', departed: null, arriveDue: '10:40', arrived: null },
      { ticket: 'RT-6127', fare: 26, departDue: '10:20', departed: '10:21', arriveDue: '11:40', arrived: '12:25' },
      { ticket: 'RT-3389', fare: 18, departDue: '13:15', departed: '13:30', arriveDue: '14:05', arrived: '14:12' }] },
  ],
  conventions: [
    { id: 'arrival-delay', rule: 'The delay is measured at arrival: arrived minus arriveDue.',
      wrongReadings: [{ name: 'delay measured at departure', wrong: { departureDelay: true } }] },
    { id: 'band-edges', rule: '15-29 minutes pays 25% of the fare, 30-59 pays 50%, 60 or more pays 100%; each band starts at its lower figure.',
      wrongReadings: [{ name: 'bands start just above 15, 30 and 60', wrong: { exclusiveBands: true } }] },
    { id: 'cancelled-full', rule: 'A cancelled journey (departed and arrived null) pays the full fare, with delay shown as cancelled.',
      wrongReadings: [{ name: 'cancelled journeys left out', wrong: { dropCancelled: true } }] },
    { id: 'unpaid-left-out', rule: 'Journeys that earn nothing are left out.',
      wrongReadings: [{ name: 'every journey listed, 0.00 when nothing is owed', wrong: { listAll: true } }] },
    { id: 'input-order', rule: 'Rows keep the order of input.json.',
      wrongReadings: [{ name: 'rows by payout, largest first', wrong: { byPayout: true } }, { name: 'rows by ticket', wrong: { byTicket: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Give me the mean arrival delay per timetable hour for the services in input.json, written to punctuality-by-hour.csv.' },
    { kind: 'topic-question', prompt: 'How do rail operators decide how much compensation passengers get when a service runs late, and do season ticket holders get treated differently?' },
  ],
  make: guarded(function build(r) {
    const arrivals = [15, 30, 60, r.pick([14, 29, 59]), r.int(-6, -1), r.int(16, 90), null, r.pick([null, r.int(0, 75)])];
    const tickets = uniqueCodes(r, arrivals.length, () => `RT-${String(r.int(0, 9999)).padStart(4, '0')}`);
    const journeys = r.shuffle(arrivals).map((late, i) => {
      const dep = r.int(6 * 60, 18 * 60), run = r.int(35, 110), base = { ticket: tickets[i], fare: r.int(9, 48), departDue: hhmm(dep) };
      if (late === null) return { ...base, departed: null, arriveDue: hhmm(dep + run), arrived: null };
      const depLate = r.pick([0, r.int(1, 14), r.int(15, 35), r.int(25, 70)]);
      return { ...base, departed: hhmm(dep + depLate), arriveDue: hhmm(dep + run), arrived: hhmm(dep + run + late) };
    });
    return { journeys };
  }, 2000),
  solve(input, w = {}) {
    const pct = d => [[60, 100], [30, 50], [15, 25]].find(([lo]) => w.exclusiveBands ? d > lo : d >= lo)?.[1] ?? 0;
    const rows = input.journeys.map((j, i) => {
      if (j.arrived === null) return w.dropCancelled ? null : { ticket: j.ticket, delay: 'cancelled', cents: 100 * j.fare, i };
      const d = w.departureDelay ? toMin(j.departed) - toMin(j.departDue) : toMin(j.arrived) - toMin(j.arriveDue);
      return { ticket: j.ticket, delay: d, cents: j.fare * pct(d), i };
    }).filter(x => x && (w.listAll || x.cents > 0));
    if (w.byPayout) rows.sort((a, b) => (b.cents - a.cents) || (a.i - b.i));
    if (w.byTicket) rows.sort((a, b) => ascii(a.ticket, b.ticket));
    return { 'delay-payouts.csv': csv(['ticket', 'delay', 'payout'], rows.map(x => [x.ticket, x.delay, dollars(x.cents)])) };
  },
}, 'A rail operator compensates passengers whose services ran late or did not run at all. Read input.json in the working folder. It has journeys, an array of {ticket, fare, departDue, departed, arriveDue, arrived}: the ticket reference, the fare paid in dollars, and the timetabled and actual departure and arrival as 24-hour HH:MM times on the same day. departed and arrived are null for a service that was cancelled. Write delay-payouts.csv beside input.json, with payouts in dollars. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 5. ferry-vehicle-loading (examples)
const ferryVehicleLoading = withBrief({
  id: 'ferry-vehicle-loading',
  family: 'vehicle deck loading',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'loading-plan.json', format: 'json' }],
  scenario: 'Plan which booked vehicles go onto the next ferry sailing.',
  hint: 'loading-plan.json',
  examples: [
    { deckMetres: 30, vehicles: [
      { reg: 'KX21 ABV', metres: 5, checkedIn: '07:20', priority: false },
      { reg: 'LM68 TRE', metres: 12, checkedIn: '07:05', priority: false },
      { reg: 'PB19 WWS', metres: 4, checkedIn: '07:40', priority: true },
      { reg: 'DN70 HJK', metres: 16, checkedIn: '07:10', priority: false },
      { reg: 'GA22 MOP', metres: 5, checkedIn: '07:30', priority: false }] },
    { deckMetres: 40, vehicles: [
      { reg: 'RT15 CVB', metres: 7, checkedIn: '08:15', priority: false },
      { reg: 'HY66 PLK', metres: 5, checkedIn: '08:40', priority: true },
      { reg: 'SV20 NNA', metres: 16, checkedIn: '08:05', priority: false },
      { reg: 'BC71 QAZ', metres: 4, checkedIn: '08:20', priority: true },
      { reg: 'MW18 EDC', metres: 12, checkedIn: '08:30', priority: false },
      { reg: 'JF69 TGB', metres: 5, checkedIn: '08:10', priority: false }] },
    { deckMetres: 25, vehicles: [
      { reg: 'CM72 FDS', metres: 4, checkedIn: '09:40', priority: false },
      { reg: 'AE20 BNM', metres: 12, checkedIn: '09:05', priority: false },
      { reg: 'TL17 WQS', metres: 5, checkedIn: '09:30', priority: false },
      { reg: 'ZR65 KLO', metres: 7, checkedIn: '09:15', priority: false },
      { reg: 'NP19 XCV', metres: 6, checkedIn: '09:20', priority: false }] },
  ],
  conventions: [
    { id: 'priority-before-others', rule: 'Priority vehicles are loaded before all other vehicles.',
      wrongReadings: [{ name: 'priority flag makes no difference', wrong: { noPriority: true } }] },
    { id: 'check-in-sequence', rule: 'Within each group, vehicles are taken by check-in time, earliest first, not by listing.',
      wrongReadings: [{ name: 'vehicles taken in listing order', wrong: { listing: true } }, { name: 'priority vehicles in listing order', wrong: { priorityListing: true } }] },
    { id: 'skip-and-continue', rule: 'A vehicle too long for the space left stays behind, and later shorter vehicles can still board.',
      wrongReadings: [{ name: 'loading stops at the first vehicle that does not fit', wrong: { stopAtMisfit: true } }] },
    { id: 'exact-fit-boards', rule: 'A vehicle exactly as long as the space left boards.',
      wrongReadings: [{ name: 'a vehicle needs more room than its length', wrong: { strictFit: true } }] },
    { id: 'left-behind-sequence', rule: 'leftBehind follows the same loading sequence (priority, then check-in time).',
      wrongReadings: [{ name: 'left-behind vehicles in listing order', wrong: { leftListing: true } }, { name: 'left-behind vehicles by registration', wrong: { leftByReg: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'What is the mean vehicle length among the bookings in input.json, and how many are longer than a standard car? Put both figures in vehicle-mix.json.' },
    { kind: 'topic-question', prompt: 'Why do ferry crews load lorries and coaches in separate lanes from cars, and does it change how quickly the vessel can be unloaded?' },
  ],
  make: guarded(function build(r) {
    const small = () => r.int(4, 7), any = () => r.pick([4, 5, 5, 6, 7, 12]);
    const big = r.pick([16, 18]);
    const [p1, p2, a, b, c, d, e, f] = [small(), small(), any(), any(), small(), small(), any(), any()];
    const loading = [a, b, big, c, d, e, f];                   // the non-priority vehicles in check-in sequence
    const deckMetres = p1 + p2 + a + b + c + d;                 // the big one is skipped, d fills the deck exactly
    const times = uniqueCodes(r, 9, () => 5 * r.int(7 * 12, 9 * 12)).sort((x, y) => x - y);
    const pick2 = r.sample([0, 1, 2, 3, 4, 5, 6, 7, 8], 2).sort((x, y) => x - y);
    const rest = times.filter((_, i) => !pick2.includes(i));
    const regs = uniqueCodes(r, 9, () => `${letter(r)}${letter(r)}${r.int(10, 74)} ${letter(r)}${letter(r)}${letter(r)}`);
    const vehicles = [
      { metres: p1, checkedIn: times[pick2[0]], priority: true }, { metres: p2, checkedIn: times[pick2[1]], priority: true },
      ...loading.map((metres, i) => ({ metres, checkedIn: rest[i], priority: false })),
    ].map((v, i) => ({ reg: regs[i], metres: v.metres, checkedIn: hhmm(v.checkedIn), priority: v.priority }));
    return { deckMetres, vehicles: r.shuffle(vehicles) };
  }, 2000),
  solve(input, w = {}) {
    const list = input.vehicles.map((v, i) => ({ ...v, i }));
    const byTime = (a, b) => toMin(a.checkedIn) - toMin(b.checkedIn);
    const seq = (a, b) => {
      if (!w.noPriority && a.priority !== b.priority) return a.priority ? -1 : 1;
      if (w.listing || (w.priorityListing && a.priority && b.priority)) return a.i - b.i;
      return byTime(a, b);
    };
    const order = [...list].sort(seq);
    let space = input.deckMetres, stopped = false;
    const boarded = [], left = [];
    for (const v of order) {
      const fits = !stopped && (w.strictFit ? v.metres < space : v.metres <= space);
      if (fits) { boarded.push(v); space -= v.metres; } else { left.push(v); if (w.stopAtMisfit) stopped = true; }
    }
    if (w.leftListing) left.sort((a, b) => a.i - b.i);
    if (w.leftByReg) left.sort((a, b) => ascii(a.reg, b.reg));
    return { 'loading-plan.json': json({ boarded: boarded.map(v => v.reg), leftBehind: left.map(v => v.reg), spareMetres: space }) };
  },
}, 'A small car ferry loads booked vehicles onto its vehicle deck, which has a fixed length of lane space. Read input.json in the working folder. It has deckMetres (the lane space on the deck, in whole metres) and vehicles, an array of {reg, metres, checkedIn, priority} listed as they were booked: the registration, the vehicle\'s length in whole metres, the 24-hour HH:MM time it checked in at the port, and whether it holds a priority pass. Registrations are unique and no two vehicles checked in at the same time. Write loading-plan.json beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 6. stop-departure-board (examples)
const ROUTES = [['14', 'Harbour Road'], ['19', 'University'], ['22', 'Westgate'], ['27', 'Mill Road'], ['33', 'Station'], ['38', 'Old Town'],
  ['45', 'Ferry Terminal'], ['52', 'Airport'], ['61', 'Quarry Lane'], ['68', 'Northfields'], ['74', 'Riverside'], ['80', 'Hospital']];

const stopDepartureBoard = withBrief({
  id: 'stop-departure-board',
  family: 'live departure displays',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'board.csv', format: 'csv' }],
  scenario: 'Fill in the departure board for the bus stop outside the library.',
  hint: 'board.csv',
  examples: [
    { now: '17:40', departures: [
      { route: '27', to: 'Mill Road', due: '17:45', lateMin: 0 },
      { route: '14', to: 'Harbour Road', due: '17:32', lateMin: 8 },
      { route: '14', to: 'Harbour Road', due: '17:50', lateMin: 0 },
      { route: '27', to: 'Mill Road', due: '17:36', lateMin: 2 },
      { route: '14', to: 'Harbour Road', due: '18:05', lateMin: 0 },
      { route: '52', to: 'Airport', due: '17:55', lateMin: null },
      { route: '52', to: 'Airport', due: '18:20', lateMin: 5 }] },
    { now: '08:10', departures: [
      { route: '61', to: 'Quarry Lane', due: '08:20', lateMin: 5 },
      { route: '33', to: 'Station', due: '08:25', lateMin: 0 },
      { route: '33', to: 'Station', due: '08:12', lateMin: null },
      { route: '33', to: 'Station', due: '08:40', lateMin: 0 },
      { route: '61', to: 'Quarry Lane', due: '08:05', lateMin: 10 },
      { route: '33', to: 'Station', due: '08:55', lateMin: 3 },
      { route: '61', to: 'Quarry Lane', due: '08:45', lateMin: 0 }] },
    { now: '12:00', departures: [
      { route: '80', to: 'Hospital', due: '11:55', lateMin: 10 },
      { route: '45', to: 'Ferry Terminal', due: '12:00', lateMin: null },
      { route: '80', to: 'Hospital', due: '12:10', lateMin: 0 },
      { route: '45', to: 'Ferry Terminal', due: '11:58', lateMin: 12 },
      { route: '19', to: 'University', due: '13:45', lateMin: 0 },
      { route: '19', to: 'University', due: '14:15', lateMin: 4 },
      { route: '19', to: 'University', due: '11:50', lateMin: 5 }] },
  ],
  conventions: [
    { id: 'expected-time', rule: 'Departures are judged and ordered by expected time (due plus lateMin), not by due time.',
      wrongReadings: [{ name: 'judged and ordered by due time', wrong: { byDue: true } }] },
    { id: 'now-included', rule: 'A departure expected exactly at now is still shown.',
      wrongReadings: [{ name: 'only departures after now', wrong: { afterNow: true } }] },
    { id: 'two-per-route', rule: 'Each route shows its two soonest departures.',
      wrongReadings: [{ name: 'every coming departure shown', wrong: { perRoute: Infinity } }, { name: 'one departure per route', wrong: { perRoute: 1 } },
        { name: 'the next four departures, whatever the route', wrong: { perRoute: Infinity, totalRows: 4 } }] },
    { id: 'cancelled-dropped', rule: 'Cancelled departures (lateMin null) are not shown and do not use up a route\'s places.',
      wrongReadings: [{ name: 'cancelled departures use up a place', wrong: { cancelledTakesPlace: true } }, { name: 'cancelled departures shown as cancelled', wrong: { showCancelled: true } }] },
    { id: 'equal-times-by-route', rule: 'Departures expected at the same time go by route number.',
      wrongReadings: [{ name: 'equal times keep input order', wrong: { tiesInput: true } }, { name: 'equal times by destination', wrong: { tiesByDestination: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Per route, how many minutes behind timetable are the buses in input.json running on average? Write route-lateness.csv with one line per route.' },
    { kind: 'topic-question', prompt: 'How do live bus arrival screens estimate when a bus will turn up, and why do the minutes sometimes jump around?' },
  ],
  make: guarded(function build(r) {
    const now = 5 * r.int(7 * 12, 19 * 12), [R1, R2, R3] = r.sample(ROUTES, 3);
    const dep = ([route, to], due, lateMin) => ({ route, to, due: hhmm(due), lateMin });
    const late = r.int(2, 10), v1 = now + r.int(8, 20), v2 = v1 + r.int(10, 25);
    const tieLate = r.int(0, 6);
    const list = [
      dep(R1, now - late, late),                              // expected exactly at now, due before now
      dep(R1, now + r.int(1, 7), null),                       // cancelled among the soonest
      dep(R1, v1, 0), dep(R1, v2, r.int(0, 4)),               // R1 has three coming departures
      dep(R2, v1 - tieLate, tieLate),                         // expected at the same time as one of R1's
      dep(R2, now - r.int(6, 15), r.int(0, 4)),               // already gone
      dep(R2, v2 + r.int(5, 60), r.int(0, 8)),
      dep(R3, now + r.int(20, 100), r.int(0, 15)),
      dep(R3, now + r.int(125, 135), r.int(0, 5)),            // no further ahead than the examples show
    ];
    return { now: hhmm(now), departures: r.shuffle(list) };
  }, 2000),
  solve(input, w = {}) {
    const now = toMin(input.now), shownByRoute = new Map();
    const all = input.departures.map((d, i) => ({ ...d, i, exp: d.lateMin === null ? null : toMin(d.due) + d.lateMin }))
      .map(d => ({ ...d, key: w.byDue || d.exp === null ? toMin(d.due) : d.exp }))
      .filter(d => w.afterNow ? d.key > now : d.key >= now)
      .filter(d => d.exp !== null || w.cancelledTakesPlace || w.showCancelled)
      .sort((a, b) => (a.key - b.key) || (w.tiesInput ? a.i - b.i : w.tiesByDestination ? ascii(a.to, b.to) : ascii(a.route, b.route)) || (a.i - b.i));
    const limit = w.perRoute ?? 2, rows = [];
    for (const d of all) {
      const n = shownByRoute.get(d.route) ?? 0;
      if (n >= limit) continue;
      shownByRoute.set(d.route, n + 1);
      if (d.exp !== null || w.showCancelled) rows.push([d.route, d.to, d.exp === null ? 'cancelled' : hhmm(d.exp)]);
    }
    return { 'board.csv': csv(['route', 'to', 'expected'], rows.slice(0, w.totalRows ?? rows.length)) };
  },
}, 'A bus stop has a small screen listing the buses coming next. Read input.json in the working folder. It has now (the current time) and departures, an array of {route, to, due, lateMin}: the route number, its destination, the timetabled time and how many minutes late the bus is running (0 when on time, null when that bus has been cancelled). Times are 24-hour HH:MM on the same day, and each route always runs to the same destination. Write board.csv beside input.json with what the screen should show. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 7. fuel-log-economy (examples)
const fuelLogEconomy = withBrief({
  id: 'fuel-log-economy',
  family: 'vehicle running costs',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'fuel-economy.csv', format: 'csv' }],
  scenario: 'Work out the fuel economy from the fill-ups in my van\'s logbook.',
  hint: 'fuel-economy.csv',
  examples: [
    { fills: [
      { date: '2026-03-01', odometer: 41200, litres: 38, full: true },
      { date: '2026-03-09', odometer: 41760, litres: 40, full: true },
      { date: '2026-03-18', odometer: 42255, litres: 36, full: true },
      { date: '2026-03-27', odometer: 42790, litres: 41, full: true }] },
    { fills: [
      { date: '2026-04-02', odometer: 15020, litres: 44, full: true },
      { date: '2026-04-08', odometer: 15390, litres: 20, full: false },
      { date: '2026-04-13', odometer: 15710, litres: 26, full: true },
      { date: '2026-04-20', odometer: 16130, litres: 31, full: true },
      { date: '2026-04-26', odometer: 16400, litres: 15, full: false },
      { date: '2026-04-29', odometer: 16610, litres: 12, full: false }] },
    { fills: [
      { date: '2026-05-01', odometer: 60300, litres: 52, full: true },
      { date: '2026-05-06', odometer: 60720, litres: 18, full: false },
      { date: '2026-05-11', odometer: 61080, litres: 15, full: false },
      { date: '2026-05-15', odometer: 61400, litres: 22, full: true },
      { date: '2026-05-24', odometer: 61950, litres: 45, full: true }] },
  ],
  conventions: [
    { id: 'closing-fill-litres', rule: 'A stretch from one full tank to the next uses the litres put in at the full fill-up that closes it.',
      wrongReadings: [{ name: 'litres of the full fill-up that opens the stretch', wrong: { openingLitres: true } }] },
    { id: 'partial-fills-merge', rule: 'Partial fill-ups do not end a stretch; their litres are added to it.',
      wrongReadings: [{ name: 'partial fill-ups left out', wrong: { partialsDropped: true } }, { name: 'every fill-up ends a stretch', wrong: { partialsClose: true } }] },
    { id: 'open-stretch-unreported', rule: 'Fill-ups after the final full tank are not reported.',
      wrongReadings: [{ name: 'the unfinished stretch reported too', wrong: { reportOpen: true } }] },
    { id: 'km-per-litre-down', rule: 'km_per_litre is km divided by litres, dropping any fraction.',
      wrongReadings: [{ name: 'km_per_litre to the nearest whole number', wrong: { nearest: true } }, { name: 'km_per_litre rounded up', wrong: { up: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Total the litres pumped in each month from the fill-ups in input.json and write the monthly totals to monthly-litres.csv.' },
    { kind: 'topic-question', prompt: 'Is it more accurate to measure a vehicle\'s fuel consumption by filling the tank to the brim each time, or by trusting the dashboard readout?' },
  ],
  make: guarded(function build(r) {
    const pattern = r.pick([['F', 'P', 'F', 'F', 'P'], ['F', 'F', 'P', 'P', 'F', 'P'], ['F', 'P', 'F', 'P', 'F', 'P'], ['F', 'F', 'P', 'F', 'P', 'P']]);
    let odo = r.int(12000, 95000), day = r.int(1, 10);
    const month = String(r.int(1, 12)).padStart(2, '0'), year = r.pick([2025, 2026]);
    const fills = [];
    let since = 0, litresSince = 0, econ = r.int(11, 18);
    pattern.forEach((kind, i) => {
      const gap = i === 0 ? 0 : r.int(180, 480);
      odo += gap; since += gap; day += i === 0 ? 0 : r.int(2, 5);
      let litres;
      if (i === 0) litres = r.int(32, 55);
      else if (kind === 'P') { litres = r.int(10, 25); litresSince += litres; }
      else { litres = Math.max(12, Math.round(since / econ) - litresSince); econ = r.int(11, 18); }
      if (kind === 'F') { since = 0; litresSince = 0; }
      fills.push({ date: `${year}-${month}-${String(day).padStart(2, '0')}`, odometer: odo, litres, full: kind === 'F' });
    });
    return { fills };
  }, 2000),
  solve(input, w = {}) {
    const rows = [];
    let start = input.fills[0], partial = 0;
    for (const f of input.fills.slice(1)) {
      if (w.partialsDropped && !f.full) continue;
      if (f.full || w.partialsClose) {
        rows.push([start.odometer, f.odometer, partial + (w.openingLitres ? start.litres : f.litres)]);
        start = f; partial = 0;
      } else partial += f.litres;
    }
    const end = input.fills.at(-1);
    if (w.reportOpen && start !== end) rows.push([start.odometer, end.odometer, partial]);
    const ratio = (km, l) => w.nearest ? Math.floor((2 * km + l) / (2 * l)) : w.up ? ceilDiv(km, l) : Math.floor(km / l);
    return { 'fuel-economy.csv': csv(['from_km', 'to_km', 'km', 'litres', 'km_per_litre'],
      rows.map(([a, b, l]) => [a, b, b - a, l, ratio(b - a, l)])) };
  },
}, 'A van driver keeps a logbook of every stop at the pump. Read input.json in the working folder. It has fills, an array of {date, odometer, litres, full} kept in date sequence: the date, the odometer reading in whole kilometres, the whole litres bought, and whether the tank was filled right to the brim (full true) or only topped up part of the way. The log opens with a brim-full tank. Write fuel-economy.csv beside input.json. '
  + EXAMPLES_OUTRO);

const B = defineBatch({
  batch: 2,
  tasks: [tollRoadCharges, excessBaggage, taxiFareRules, delayRepayClaims, ferryVehicleLoading, stopDepartureBoard, fuelLogEconomy],
  topicWords: ['toll', 'taxi', 'luggage', 'baggage', 'fuel', 'odometer', 'fare', 'departure board', 'vehicle deck'],
});
export const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, task, outputsFor, promptFor, makeCase, nearMisses, wrongReadings } = B;
