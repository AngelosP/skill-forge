// Two 'hard' head-to-head tasks: long, handbook-style briefs with 12-14 interacting rules embedded in prose,
// plus plausible but irrelevant detail. Same object shape as the other tasks (see tasks.mjs).
import { json, csv, ascii, roundWith, hundredths, guarded } from './tasks-common.mjs';

// ---------------------------------------------------------------- 4. warranty-claims (validation reports)
const CATEGORIES = ['small-appliances', 'cookware', 'garden-tools', 'lighting', 'audio', 'bedding', 'floor-care'];
const PRODUCT_NAMES = ['Kettle', 'Blender', 'Toaster', 'Hand mixer', 'Skillet', 'Stock pot', 'Hedge trimmer', 'Leaf blower',
  'Desk lamp', 'Soundbar', 'Speaker', 'Duvet', 'Steam mop', 'Hand vacuum', 'Rice cooker', 'Air purifier'];
const REASONS = ['wear', 'expired', 'accident-window', 'below-deductible', 'limit-reached'];

const warrantyClaims = {
  id: 'warranty-claims',
  family: 'validation reports',
  style: 'hard',
  outputs: [{ name: 'claims-report.csv', format: 'csv' }, { name: 'claim-summary.json', format: 'json' }],
  description: 'Decide a batch of warranty claims for a home-goods retailer. Read input.json in the working folder. It has categories (an object mapping each product category to its standard coverage in days, a whole number), products (an array of {sku, name, category, priceCents}) and claims (an array of {claim, sku, serial, purchaseDay, registeredDay, refurbished, filedDay, issue, repairCents}). Days are whole day numbers on the store ledger, so the number of days between two events is the later day number minus the earlier one. registeredDay is null when the owner never registered the unit, and is never earlier than purchaseDay; refurbished is true or false; issue is "defect", "accident" or "wear"; repairCents is the technician\'s repair quote in cents. Claim IDs are unique and case-sensitive, and all claims for one serial number are for the same product.\n\n'
    + 'The claims desk works from a handbook that has grown over many years; what follows is the part that decides claims. Customers can lodge a claim in store, by phone or on the website, and neither the channel nor the store that sold the unit makes any difference. Technicians quote parts and labour before tax, and the desk never adjusts a quote. Product names are only there to help staff recognise the item.\n\n'
    + 'Every unit is covered for its category\'s standard number of days, counted from the purchase day. A refurbished unit is covered for only half of its category\'s standard days; when that half is not a whole number, the extra half day is dropped. An owner who registers a unit no more than 30 days after buying it (registering on day 30 after purchase still counts) earns 180 more days of coverage, except that refurbished units never earn those 180 days. A claim is in time when the days from purchase to filing are no more than the unit\'s coverage, so a claim filed on the last covered day is in time.\n\n'
    + 'Manufacturing defects are covered for the whole coverage period. Wear and tear is never covered. Accidental damage is covered only when the claim is filed no more than 90 days after purchase; for a unit registered within the 30-day registration window that limit is 120 days instead, and this applies to refurbished units too, even though their registration earns them no extra coverage.\n\n'
    + 'For the amount, the desk starts from the repair quote, but a single claim never pays more than the product\'s price, so a quote above the price is first cut down to the price. A claim filed more than 365 days after purchase then carries a deductible of 15% of the product\'s price, rounded to a whole cent with exact half cents rounded up, which is subtracted from the amount after it has been cut down to the price. A claim filed exactly 365 days after purchase carries no deductible. If the deductible is equal to or larger than the amount, the claim is rejected.\n\n'
    + 'Across all claims for the same serial number, the total paid can never exceed the product\'s price. Take each serial\'s claims that have not already been rejected for one of the reasons above in order of filing day, with claims filed on the same day in ascending ASCII order of claim ID. A claim that fits in what is left of the price is approved and paid in full; a claim larger than what is left is paid exactly what is left and is partial; once nothing is left, any later claim for that serial is rejected. Rejected claims use up nothing.\n\n'
    + 'Each rejected claim gets exactly one reason: the first of wear (the issue is wear and tear), expired (filed after its coverage ended), accident-window (accidental damage filed after its accident limit), below-deductible (the deductible used up the whole amount) and limit-reached (nothing left of the unit\'s price) that applies. Approved and partial claims have no reason.\n\n'
    + 'Write claims-report.csv beside input.json with the header claim,decision,reason,payout and one row per claim. decision is approved, partial or rejected; reason is empty unless the claim is rejected; payout is the amount paid in dollars with exactly two decimals (0.00 for a rejected claim). Sort the rows by payout, largest first; rows with the same payout go in ascending ASCII order of claim ID.\n\n'
    + 'Write claim-summary.json beside input.json: an object with exactly the keys approved, partial and rejected (the number of claims with each decision), paid (the total paid over all claims, as a JSON number of dollars, for example 412.5 for 41250 cents) and rejected_by_reason (an object with exactly the five reasons above as keys, in that order, each the number of rejected claims with that reason, zero included).\n\n'
    + 'Example: a refurbished kettle in a category with 365 standard days is covered for 182 days, registered or not. Bought on day 40 and registered on day 70, an accident claim filed on day 150 (110 days after purchase) is inside its 120-day accident limit, so it is paid. A defect claim on the same kettle filed on day 223 (183 days after purchase) is expired.',
  scenario: 'Go through this week\'s warranty claims and tell me what we pay out.',
  hint: 'claims-report.csv and claim-summary.json',
  conventions: [
    { id: 'refurbished-half', rule: 'Refurbished coverage is half the standard days, rounded down.',
      wrongReadings: [{ name: 'refurbished half rounded up', wrong: { refurbRoundUp: true } }] },
    { id: 'registration-window', rule: 'Registering on day 30 after purchase still earns the extension.',
      wrongReadings: [{ name: 'registration window excludes day 30', wrong: { regExclusive: true } }] },
    { id: 'no-extension-refurbished', rule: 'Refurbished units never earn the 180-day extension.',
      wrongReadings: [{ name: 'refurbished units extended too', wrong: { refurbExtended: true } }] },
    { id: 'deadline-inclusive', rule: 'A claim filed on the last covered day is in time.',
      wrongReadings: [{ name: 'last covered day is too late', wrong: { deadlineExclusive: true } }] },
    { id: 'accident-limit-inclusive', rule: 'An accident claim filed exactly at the limit is covered.',
      wrongReadings: [{ name: 'accident limit exclusive', wrong: { accidentExclusive: true } }] },
    { id: 'accident-registered', rule: 'Units registered in time, refurbished or not, get a 120-day accident limit.',
      wrongReadings: [{ name: 'accident limit always 90 days', wrong: { accidentNoRegBonus: true } },
        { name: 'refurbished units keep the 90-day accident limit', wrong: { accidentBonusNotForRefurb: true } }] },
    { id: 'cap-before-deductible', rule: 'The quote is cut to the price before the deductible is subtracted.',
      wrongReadings: [{ name: 'deductible subtracted before the price cap', wrong: { deductibleBeforeCap: true } }] },
    { id: 'deductible-rounding', rule: 'The deductible is 15% of the price rounded to a cent, halves up.',
      wrongReadings: [{ name: 'deductible rounded half to even', wrong: { deductible: 'half-even' } }, { name: 'deductible truncated', wrong: { deductible: 'truncate' } }] },
    { id: 'deductible-threshold', rule: 'The deductible applies only after more than 365 days.',
      wrongReadings: [{ name: 'deductible from day 365', wrong: { deductibleFrom365: true } }] },
    { id: 'below-deductible-rejected', rule: 'A claim with nothing left after the deductible is rejected.',
      wrongReadings: [{ name: 'approved with a zero payout', wrong: { belowDeductibleApproved: true } }] },
    { id: 'serial-order', rule: 'A serial\'s claims are taken by filing day, then claim ID.',
      wrongReadings: [{ name: 'by claim ID only', wrong: { serialById: true } }] },
    { id: 'serial-limit', rule: 'A serial\'s total payout is capped at the price; the claim that crosses it is partial.',
      wrongReadings: [{ name: 'crossing claim rejected instead of partly paid', wrong: { noPartial: true } }, { name: 'no lifetime limit', wrong: { noLifetimeLimit: true } }] },
    { id: 'reason-precedence', rule: 'Reasons in the order wear, expired, accident-window, below-deductible, limit-reached.',
      wrongReadings: [{ name: 'expired before wear', wrong: { expiredFirst: true } }, { name: 'accident-window before expired', wrong: { accidentBeforeExpired: true } }] },
    { id: 'report-order', rule: 'Rows by payout descending, then claim ID ascending ASCII.',
      wrongReadings: [{ name: 'rows by claim ID', wrong: { sortByClaim: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the claims in input.json, work out for each product category how many days after purchase customers typically file, and save the median per category as filing-delays.csv.' },
    { kind: 'topic-question', prompt: 'Is it usual for a retailer to give refurbished electronics a shorter manufacturer warranty than new ones, and what do consumer-protection rules usually require?' },
  ],
  make: guarded(function build(r) {
    const cats = r.sample(CATEGORIES, 3), days = r.shuffle([365, 545 + 2 * r.int(0, 20), 729 + 2 * r.int(0, 40)]);
    const categories = Object.fromEntries(cats.map((c, i) => [c, days[i]]));
    const long = cats.filter(c => categories[c] >= 545), names = r.sample(PRODUCT_NAMES, 7);
    const products = names.slice(0, 6).map((name, i) => ({ sku: `SKU-${r.hex(4).toUpperCase()}`, name, category: cats[i % 3], priceCents: r.int(4000, 90000) }));
    // Price 40m + 30 cents: 15% is exactly q.5 cents with q even, so half-up, half-even and truncation all differ.
    const half = { sku: `SKU-${r.hex(4).toUpperCase()}`, name: names[6], category: r.pick(long), priceCents: 40 * r.int(150, 2200) + 30 };
    products.push(half);
    const pick = pred => r.pick(products.filter(pred));
    const ded = p => Math.floor((2 * p.priceCents * 15 + 100) / 200);
    const quote = p => r.int(Math.ceil(p.priceCents * 0.2), Math.floor(p.priceCents * 0.9));
    const claims = [];
    const add = (p, o) => {
      const purchaseDay = r.int(100, 1500);
      claims.push({ claim: null, sku: p.sku, serial: o.serial ?? `SN${r.hex(6).toUpperCase()}`, purchaseDay,
        registeredDay: o.reg == null ? null : purchaseDay + o.reg, refurbished: Boolean(o.refurb), filedDay: purchaseDay + o.age,
        issue: o.issue ?? 'defect', repairCents: o.repair ?? quote(p) });
      return claims.at(-1);
    };
    const D = p => categories[p.category];
    let p = pick(() => true);
    add(p, { refurb: true, reg: r.pick([null, 45]), age: Math.ceil(D(p) / 2) }); // refurbished half
    p = pick(() => true); add(p, { reg: 30, age: D(p) + r.int(1, 180) }); // registration on day 30
    p = pick(() => true); add(p, { refurb: true, reg: r.int(0, 30), age: Math.floor(D(p) / 2) + r.int(1, 170) }); // no extension
    p = pick(() => true); add(p, { age: D(p) }); // last covered day
    p = pick(() => true); add(p, { issue: 'wear', age: D(p) + r.int(200, 400) }); // wear and expired
    p = pick(() => true); add(p, { issue: 'accident', age: 90 }); // accident limit
    p = pick(() => true); add(p, { issue: 'accident', refurb: true, reg: r.int(0, 30), age: r.int(91, 120) }); // registered refurbished accident
    p = pick(() => true); add(p, { issue: 'accident', age: D(p) + r.int(1, 100) }); // accident and expired
    add(half, { age: r.int(366, D(half)), repair: half.priceCents + ded(half) + r.int(1, 5000) }); // cap then deductible
    p = pick(() => true); add(p, { age: 365 }); // deductible threshold
    p = pick(x => D(x) >= 545); add(p, { age: r.int(366, D(p)), repair: r.int(Math.ceil(ded(p) / 3), ded(p) - 100) }); // below deductible
    // One serial with three claims: the earliest-filed has a middle claim ID, the second-filed the smallest ID.
    p = pick(() => true);
    const serial = `SN${r.hex(6).toUpperCase()}`, a = r.int(Math.ceil(p.priceCents * 0.55), Math.floor(p.priceCents * 0.8));
    let b; do b = r.int(Math.ceil(p.priceCents * 0.5), Math.floor(p.priceCents * 0.75)); while (b === a);
    const first = add(p, { serial, age: r.int(5, 60), repair: a });
    const second = { ...add(p, { serial, age: 0, repair: b }), purchaseDay: first.purchaseDay, filedDay: first.filedDay + r.int(10, 60) };
    claims[claims.length - 1] = second;
    claims.push({ ...second, filedDay: second.filedDay + r.int(5, 60), repairCents: quote(p), claim: null });
    const serialClaims = claims.slice(-3);
    p = pick(() => true); add(p, { age: r.int(10, 300) });
    p = pick(() => true); add(p, { reg: r.int(0, 60), age: r.int(10, 360) });
    const ids = new Set();
    while (ids.size < claims.length) ids.add(`WC-${r.int(1000, 9999)}`);
    const sorted = [...ids].sort(ascii), rest = r.shuffle(sorted.slice(3));
    // Smallest three IDs go to the serial's claims: second-filed gets the smallest, first-filed the middle one.
    [serialClaims[1].claim, serialClaims[0].claim, serialClaims[2].claim] = sorted.slice(0, 3);
    for (const c of claims) if (!c.claim) c.claim = rest.pop();
    return { categories, products: r.shuffle(products), claims: r.shuffle(claims) };
  }),
  solve(input, w = {}) {
    const prod = Object.fromEntries(input.products.map(p => [p.sku, p]));
    const rows = input.claims.map(c => {
      const p = prod[c.sku], base = input.categories[p.category], age = c.filedDay - c.purchaseDay;
      const regDays = c.registeredDay === null ? null : c.registeredDay - c.purchaseDay;
      const regOk = regDays !== null && (w.regExclusive ? regDays < 30 : regDays <= 30);
      let cover = c.refurbished ? (w.refurbRoundUp ? Math.ceil(base / 2) : Math.floor(base / 2)) : base;
      if (regOk && (!c.refurbished || w.refurbExtended)) cover += 180;
      const accLimit = regOk && !w.accidentNoRegBonus && !(c.refurbished && w.accidentBonusNotForRefurb) ? 120 : 90;
      const deductible = (w.deductibleFrom365 ? age >= 365 : age > 365) ? roundWith(w.deductible ?? 'half-up', p.priceCents * 15, 100) : 0;
      const amount = w.deductibleBeforeCap ? Math.min(c.repairCents - deductible, p.priceCents) : Math.min(c.repairCents, p.priceCents) - deductible;
      const applies = {
        wear: c.issue === 'wear',
        expired: w.deadlineExclusive ? age >= cover : age > cover,
        'accident-window': c.issue === 'accident' && (w.accidentExclusive ? age >= accLimit : age > accLimit),
        'below-deductible': amount <= 0 && !w.belowDeductibleApproved,
      };
      const order = w.expiredFirst ? ['expired', 'wear', 'accident-window', 'below-deductible']
        : w.accidentBeforeExpired ? ['wear', 'accident-window', 'expired', 'below-deductible'] : ['wear', 'expired', 'accident-window', 'below-deductible'];
      const reason = order.find(k => applies[k]) ?? null;
      return { claim: c.claim, serial: c.serial, filedDay: c.filedDay, price: p.priceCents, amount: Math.max(amount, 0), reason,
        decision: reason ? 'rejected' : 'approved', payout: 0 };
    });
    const bySerial = new Map();
    for (const x of rows) if (!x.reason) bySerial.set(x.serial, [...(bySerial.get(x.serial) ?? []), x]);
    for (const list of bySerial.values()) {
      list.sort((a, b) => (w.serialById ? 0 : a.filedDay - b.filedDay) || ascii(a.claim, b.claim));
      let left = list[0].price;
      for (const x of list) {
        if (w.noLifetimeLimit || x.amount <= left) { x.payout = x.amount; left -= x.amount; }
        else if (left === 0 || w.noPartial) { x.decision = 'rejected'; x.reason = 'limit-reached'; }
        else { x.payout = left; x.decision = 'partial'; left = 0; }
      }
    }
    rows.sort((a, b) => w.sortByClaim ? ascii(a.claim, b.claim) : (b.payout - a.payout) || ascii(a.claim, b.claim));
    const count = d => rows.filter(x => x.decision === d).length;
    return {
      'claims-report.csv': csv(['claim', 'decision', 'reason', 'payout'], rows.map(x => [x.claim, x.decision, x.reason ?? '', hundredths(x.payout)])),
      'claim-summary.json': json({ approved: count('approved'), partial: count('partial'), rejected: count('rejected'),
        paid: Number(hundredths(rows.reduce((s, x) => s + x.payout, 0))),
        rejected_by_reason: Object.fromEntries(REASONS.map(k => [k, rows.filter(x => x.reason === k).length])) }),
    };
  },
};

// ---------------------------------------------------------------- 5. parcel-lockers (state machines)
const SIZES = ['S', 'M', 'L'];
const fits = (parcel, locker) => SIZES.indexOf(locker) >= SIZES.indexOf(parcel);
const lockerNo = id => Number(id.slice(2));
const TIMES = ['08:30', '09:15', '12:00', '12:40', '17:45', '18:30', '20:05'];

const parcelLockers = {
  id: 'parcel-lockers',
  family: 'state machines',
  style: 'hard',
  outputs: [{ name: 'locker-log.csv', format: 'csv' }, { name: 'locker-summary.json', format: 'json' }],
  description: 'Reconstruct what happened at an apartment building\'s parcel locker bank from the courier terminal\'s log. Read input.json in the working folder. It has holdDays (a whole number), lockers (an array of {locker, size}) and events (an array of {day, time, type, parcel}, where type is "drop" or "pickup"; drop events also carry the parcel\'s size). Locker names are L, a hyphen and a whole number (for example L-7). Sizes are S, M and L for small, medium and large. day is a whole day number and time is a 24-hour HH:MM string. Parcel IDs are case-sensitive and every parcel is dropped off at most once. The log is in the order the terminal uploaded it, which is not time order.\n\n'
    + 'These are the house rules the concierge team works by. The bank was installed in two runs, so the numbering has gaps and the lockers are not grouped by size; door colours, the courier company and the text messages residents receive make no difference to anything below. A parcel fits a locker of its own size or larger: a small parcel fits any locker, a medium parcel fits medium and large lockers, and a large parcel only large ones. A parcel that needs a locker gets the smallest size of free locker it fits, and among free lockers of that size the one with the lowest number (L-9 comes before L-10). If no free locker fits, the parcel waits at the concierge counter. The counter has no limit, and a parcel at the counter is never sent back, however long it waits.\n\n'
    + 'Events with the same day and time are handled together as one moment: first all of that moment\'s pickups, in ascending ASCII order of parcel ID, then any moves from the counter, then that moment\'s drops, also in ascending ASCII order of parcel ID. Moves from the counter happen whenever lockers may have come free: straight after a moment\'s pickups, and at the start of each day straight after that day\'s returns. Waiting parcels are offered a locker oldest first (earliest drop day and time, then ascending ASCII parcel ID). A waiting parcel that fits no free locker stays at the counter and the next one is considered, so a large parcel never holds up a smaller one behind it.\n\n'
    + 'A parcel put into a locker on day d can be collected until the end of day d + holdDays. If it is still there at the start of day d + holdDays + 1, it is returned to the sender before anything else happens that day and its locker is free again. Returns happen on their day whether or not the log has any events that day, and moves from the counter follow straight away. For a parcel that waited at the counter, d is the day it was moved into a locker, not the day it was dropped off.\n\n'
    + 'A pickup of a parcel in a locker empties that locker; a pickup of a parcel at the counter takes it from the counter. A pickup that finds nothing, because the parcel was already returned, already collected, not yet dropped off or never dropped off, is a failed pickup and changes nothing. The history ends at the end of the last day that has an event in the log; returns that would fall due later are not made.\n\n'
    + 'Write locker-log.csv beside input.json with the header parcel,locker,placed_day,outcome,end_day and one row per parcel that was dropped off. locker and placed_day are the locker the parcel was put in and the day it went in, both empty if it never got a locker. outcome is collected (picked up from a locker), counter (picked up from the counter), returned, in-locker (still in a locker when the history ends) or waiting (still at the counter when the history ends). end_day is the day it was collected or returned, and empty for in-locker and waiting. List the rows in the order the parcels were dropped off: by day, then time, then ascending ASCII parcel ID.\n\n'
    + 'Write locker-summary.json beside input.json: an object with exactly the keys returned (the IDs of returned parcels in the order they were returned; parcels returned at the start of the same day in ascending ASCII order of parcel ID), failed_pickups (the parcel IDs of the failed pickups in the order they were handled, repeated if a parcel had several) and counter_peak (the largest number of parcels waiting at the counter at once, checked after each moment has been handled; 0 if none ever waited).\n\n'
    + 'Example: with holdDays 2, a parcel put into a locker on day 5 can be collected until the end of day 7; if nobody collects it, it is returned at the start of day 8, even if nothing else is logged on day 8, and the oldest waiting parcel that fits moves into its locker on day 8.',
  scenario: 'Work out from the courier terminal log what happened to every parcel at the lobby lockers.',
  hint: 'locker-log.csv and locker-summary.json',
  conventions: [
    { id: 'moment-order', rule: 'At one moment: pickups, then moves, then drops in ascending parcel ID.',
      wrongReadings: [{ name: 'drops before pickups', wrong: { dropsFirst: true } }, { name: 'same-moment drops in log order', wrong: { dropsInLogOrder: true } }] },
    { id: 'smallest-fit', rule: 'A parcel gets the smallest size of free locker it fits.',
      wrongReadings: [{ name: 'lowest-numbered fitting locker of any size', wrong: { anyFit: true } }] },
    { id: 'locker-numbering', rule: 'Lowest locker number compared as a number (L-9 before L-10).',
      wrongReadings: [{ name: 'locker names compared as text', wrong: { lockerText: true } }] },
    { id: 'counter-overflow', rule: 'A parcel with no fitting free locker waits at the counter.',
      wrongReadings: [{ name: 'parcel sent back at once', wrong: { overflowReturned: true } }] },
    { id: 'moves-before-drops', rule: 'Waiting parcels take freed lockers before the same moment\'s drops.',
      wrongReadings: [{ name: 'drops before moves', wrong: { movesAfterDrops: true } }] },
    { id: 'oldest-waiting-first', rule: 'Waiting parcels are offered lockers oldest first.',
      wrongReadings: [{ name: 'newest waiting parcel first', wrong: { newestFirst: true } }] },
    { id: 'no-blocking', rule: 'A waiting parcel that fits nothing does not hold up the ones behind it.',
      wrongReadings: [{ name: 'strict queue', wrong: { strictQueue: true } }] },
    { id: 'clock-from-placement', rule: 'The hold period of a moved parcel starts on the day it was moved in.',
      wrongReadings: [{ name: 'hold period from the drop day', wrong: { clockFromDrop: true } }] },
    { id: 'hold-inclusive', rule: 'Collectable through day d + holdDays; returned at the start of the next day.',
      wrongReadings: [{ name: 'returned at the start of day d + holdDays', wrong: { holdExclusive: true } }] },
    { id: 'quiet-day-returns', rule: 'Returns and the moves they allow happen even on days with no events.',
      wrongReadings: [{ name: 'returns only on days with events', wrong: { lazyReturns: true } }] },
    { id: 'counter-never-returned', rule: 'Parcels at the counter are never sent back.',
      wrongReadings: [{ name: 'counter parcels sent back after the hold period', wrong: { counterExpires: true } }] },
    { id: 'row-order', rule: 'Rows in drop order: day, time, then parcel ID.',
      wrongReadings: [{ name: 'rows by parcel ID', wrong: { rowsByParcel: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From the terminal log in input.json, count how many drop-offs and pickups happened in each hour of the day across the whole log and save it as lobby-traffic.csv.' },
    { kind: 'topic-question', prompt: 'How do apartment buildings usually decide how many small, medium and large parcel lockers to install for the number of flats?' },
  ],
  make: guarded(function build(r) {
    const holdDays = r.pick([2, 3, 4]), lastDay = r.int(9, 12), a = r.int(1, lastDay - holdDays - 4), quiet = a + holdDays + 2;
    // Small lockers include a single-digit and a 1x number, so text order differs from number order; one medium
    // and one large locker, the large one numbered 1 so it is the lowest-numbered locker overall.
    const lo = r.int(2, 9), hi = r.int(10, 19);
    let third, med; do { third = r.int(2, 24); med = r.int(2, 24); } while (new Set([lo, hi, third, med]).size < 4);
    const lockers = r.shuffle([{ locker: `L-${lo}`, size: 'S' }, { locker: `L-${hi}`, size: 'S' }, { locker: `L-${third}`, size: 'S' },
      { locker: `L-${med}`, size: 'M' }, { locker: 'L-1', size: 'L' }]);
    const events = [], ids = new Set();
    const newId = () => { let id; do id = `P${r.int(100, 999)}`; while (ids.has(id)); ids.add(id); return id; };
    const ev = (day, time, type, parcel, size) => events.push(type === 'drop' ? { day, time, type, parcel, size } : { day, time, type, parcel });
    // Planted large/medium sequence (only planted parcels are larger than small):
    const [L1, L2, L3, M1, M2] = [newId(), newId(), newId(), newId(), newId()];
    ev(a, '08:30', 'drop', L1, 'L'); ev(a, '08:30', 'drop', M1, 'M');
    ev(a, '09:15', 'drop', L2, 'L'); // waits at the counter
    ev(a, '12:00', 'drop', M2, 'M'); // waits behind L2
    ev(a + 1, '08:30', 'pickup', M1); // frees the medium locker: M2 moves past L2
    ev(a + 1, '12:00', 'pickup', L1); ev(a + 1, '12:00', 'drop', L3, 'L'); // L2 moves in before L3's drop
    ev(a + 2, r.pick(TIMES), 'pickup', M2);
    // L2 is never collected: it is returned on the quiet day, when L3 moves in from the counter.
    ev(r.int(quiet + 1, lastDay), r.pick(TIMES), 'pickup', L3);
    // Same-moment drop and pickup of one parcel, and two same-moment drops listed against ID order.
    const S1 = newId(), dropDay = a + 2, t1 = r.pick(TIMES);
    ev(dropDay, t1, 'drop', S1, 'S'); ev(dropDay, t1, 'pickup', S1);
    const [s2, s3] = [newId(), newId()].sort(ascii), t2 = r.pick(TIMES);
    let pairDay; do pairDay = r.int(1, lastDay - 1); while (pairDay === quiet);
    const n = r.int(7, 10);
    for (let k = 0; k < n; k++) {
      const parcel = newId(), day = r.int(1, lastDay - 2), ti = r.int(0, TIMES.length - 1);
      ev(day, TIMES[ti], 'drop', parcel, 'S');
      if (r.int(0, 9) < 7) {
        const pd = Math.min(lastDay, day + r.int(0, holdDays + 3)), pt = pd === day ? TIMES[r.int(ti, TIMES.length - 1)] : r.pick(TIMES);
        ev(pd, pt, 'pickup', parcel);
      }
    }
    ev(r.int(1, lastDay), r.pick(TIMES), 'pickup', newId());
    ev(lastDay, r.pick(TIMES), 'pickup', newId());
    const log = r.shuffle(events.filter(e => e.day !== quiet && !(e.day === pairDay && e.time === t2)));
    const at = r.int(0, log.length);
    log.splice(at, 0, { day: pairDay, time: t2, type: 'drop', parcel: s3, size: 'S' }, { day: pairDay, time: t2, type: 'drop', parcel: s2, size: 'S' });
    return { holdDays, lockers, events: log };  }, 5000),
  solve(input, w = {}) {
    const H = input.holdDays, lockers = [...input.lockers];
    const order = (a, b) => w.lockerText ? ascii(a.locker, b.locker) : lockerNo(a.locker) - lockerNo(b.locker);
    lockers.sort((a, b) => w.anyFit ? order(a, b) : (SIZES.indexOf(a.size) - SIZES.indexOf(b.size)) || order(a, b));
    const inLocker = new Map(), parcels = new Map(), counter = [], returned = [], failed = [];
    let peak = 0;
    input.events.forEach((e, i) => { if (e.type === 'drop') parcels.set(e.parcel, { ...e, index: i, locker: '', placed: '', outcome: null, end: '' }); });
    const place = (p, day) => {
      const l = lockers.find(x => !inLocker.has(x.locker) && fits(p.size, x.size));
      if (!l) return false;
      inLocker.set(l.locker, p); p.locker = l.locker; p.placed = day; p.outcome = 'in-locker'; return true;
    };
    const age = (a, b) => (a.day - b.day) || ascii(a.time, b.time) || ascii(a.parcel, b.parcel);
    const moves = day => {
      counter.sort((a, b) => w.newestFirst ? age(b, a) : age(a, b));
      for (let k = 0; k < counter.length;) {
        if (place(counter[k], day)) counter.splice(k, 1);
        else if (w.strictQueue) break;
        else k++;
      }
    };
    const startOfDay = day => {
      const due = [...inLocker.values()].filter(p => (w.clockFromDrop ? p.day : p.placed) + H + (w.holdExclusive ? 0 : 1) <= day);
      const stale = w.counterExpires ? counter.filter(p => p.day + H + 1 <= day) : [];
      for (const p of [...due, ...stale].sort((a, b) => ascii(a.parcel, b.parcel))) {
        if (p.locker && inLocker.get(p.locker) === p) inLocker.delete(p.locker); else counter.splice(counter.indexOf(p), 1);
        p.outcome = 'returned'; p.end = day; returned.push(p.parcel);
      }
      moves(day);
    };
    const moments = new Map();
    input.events.forEach((e, i) => { const k = `${String(e.day).padStart(6, '0')} ${e.time}`; moments.set(k, [...(moments.get(k) ?? []), { ...e, index: i }]); });
    const keys = [...moments.keys()].sort(ascii), days = input.events.map(e => e.day);
    const firstDay = Math.min(...days), lastDay = Math.max(...days), eventDays = new Set(days);
    for (let day = firstDay; day <= lastDay; day++) {
      if (!w.lazyReturns || eventDays.has(day)) startOfDay(day);
      for (const k of keys.filter(k => Number(k.slice(0, 6)) === day)) {
        const evs = moments.get(k), pickups = evs.filter(e => e.type === 'pickup').sort((a, b) => ascii(a.parcel, b.parcel));
        const drops = evs.filter(e => e.type === 'drop').sort((a, b) => w.dropsInLogOrder ? a.index - b.index : ascii(a.parcel, b.parcel));
        const doPickups = () => {
          for (const e of pickups) {
            const p = parcels.get(e.parcel);
            if (p?.outcome === 'in-locker') { inLocker.delete(p.locker); p.outcome = 'collected'; p.end = day; }
            else if (p?.outcome === 'waiting') { counter.splice(counter.indexOf(p), 1); p.outcome = 'counter'; p.end = day; }
            else failed.push(e.parcel);
          }
        };
        const doDrops = () => {
          for (const e of drops) {
            const p = parcels.get(e.parcel);
            p.outcome = 'waiting';
            if (!place(p, day)) { if (w.overflowReturned) { p.outcome = 'returned'; p.end = day; returned.push(p.parcel); } else counter.push(p); }
          }
        };
        if (w.dropsFirst) { doDrops(); doPickups(); moves(day); }
        else if (w.movesAfterDrops) { doPickups(); doDrops(); moves(day); }
        else { doPickups(); moves(day); doDrops(); }
        peak = Math.max(peak, counter.length);
      }
    }
    const rows = [...parcels.values()].sort((a, b) => w.rowsByParcel ? ascii(a.parcel, b.parcel) : age(a, b));
    return {
      'locker-log.csv': csv(['parcel', 'locker', 'placed_day', 'outcome', 'end_day'], rows.map(p => [p.parcel, p.locker, p.placed, p.outcome, p.end])),
      'locker-summary.json': json({ returned, failed_pickups: failed, counter_peak: peak }),
    };
  },
};

export const HARD_TASKS = Object.freeze([warrantyClaims, parcelLockers]);
