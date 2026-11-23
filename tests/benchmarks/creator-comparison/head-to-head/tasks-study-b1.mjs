// Study batch 1: retail and shopping. Seven tasks: three rule-stated (one of them hard) and four example-driven.
// See BUILDING-TASKS.md. Every task carries split: 'study'.
import { json, csv, ascii, guarded, withBrief, dollars, defineBatch, EXAMPLES_OUTRO } from './tasks-study-kit.mjs';

const uniqueCodes = (r, n, make) => { const s = new Set(); while (s.size < n) s.add(make()); return [...s]; };

// ---------------------------------------------------------------- 1. return-refunds (rules)
const CATEGORIES = ['electronics', 'furniture', 'clothing', 'toys', 'kitchenware', 'books', 'sporting-goods', 'garden'];

const returnRefunds = {
  id: 'return-refunds',
  family: 'returns & refunds',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'refunds.csv', format: 'csv' }, { name: 'refused.json', format: 'json' }],
  description: 'Process the returns desk\'s queue for a department store. Read input.json in the working folder. It has defaultDays (a whole number of days), categoryDays (an object mapping some product categories to their own number of days), restockPercent (a whole number) and returns (an array of {ref, category, priceCents, boughtDay, returnedDay, opened}). boughtDay and returnedDay are whole day numbers, so the number of days the customer kept the item is returnedDay minus boughtDay. priceCents is the price paid in cents, opened is true or false, and refs are unique.\n\n'
    + 'Each item has a return window. A category listed in categoryDays uses that number of days instead of defaultDays, even when it is shorter than defaultDays; any other category uses defaultDays. A return is accepted when the days kept are no more than the window, so a return on the last day of the window is still accepted. Otherwise it is refused.\n\n'
    + 'An accepted unopened item is refunded in full. An accepted opened item is charged a restocking fee of restockPercent percent of its price, rounded down to a whole cent (any fraction of a cent is dropped, never rounded up), and the refund is the price minus that fee.\n\n'
    + 'Write refunds.csv beside input.json with the header ref,refund and one row per accepted return only; refused returns do not appear in it. refund is in dollars with exactly two decimals and no currency sign (for example 42.50). Order the rows by returnedDay, earliest first; returns made on the same day keep the order they have in input.json.\n\n'
    + 'Write refused.json beside input.json: a JSON array of the refs of the refused returns, in the order they appear in input.json (an empty array if none are refused).\n\n'
    + 'Example: defaultDays 30, restockPercent 15 and no entry for clothing. An opened jacket priced 1999 cents, bought on day 100 and returned on day 130, is accepted (30 days kept); the fee is 15% of 1999 = 299.85 cents, which becomes 299, so the refund is 17.00.',
  scenario: 'Work through today\'s queue at the returns desk.',
  hint: 'refunds.csv and refused.json',
  conventions: [
    { id: 'window-inclusive', rule: 'A return on the last day of the window is accepted.',
      wrongReadings: [{ name: 'the last day of the window is refused', wrong: { exclusive: true } }] },
    { id: 'category-replaces-default', rule: 'A listed category\'s days replace defaultDays, even when shorter.',
      wrongReadings: [{ name: 'the longer of the category and default windows', wrong: { longerWindow: true } }] },
    { id: 'fee-rounded-down', rule: 'The restocking fee drops fractions of a cent.',
      wrongReadings: [{ name: 'fee rounded half up', wrong: { feeHalfUp: true } }] },
    { id: 'refused-not-listed', rule: 'Refused returns do not appear in refunds.csv.',
      wrongReadings: [{ name: 'refused returns listed with a refund of 0.00', wrong: { listRefused: true } }] },
    { id: 'refund-order', rule: 'refunds.csv is ordered by returnedDay, same day in input order.',
      wrongReadings: [{ name: 'refunds in input order', wrong: { refundsInput: true } }, { name: 'refunds by ref', wrong: { refundsByRef: true } }] },
    { id: 'refused-order', rule: 'refused.json keeps input order.',
      wrongReadings: [{ name: 'refused refs sorted', wrong: { refusedSorted: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Count how many items in input.json came back for each product category and put the totals in returns-by-category.csv.' },
    { kind: 'topic-question', prompt: 'Why do some shops charge a restocking fee on opened electronics but not on unopened ones?' },
  ],
  make: guarded(function build(r) {
    const defaultDays = r.pick([21, 30]), restockPercent = r.pick([10, 15, 20]);
    const [shortCat, longCat, ...rest] = r.sample(CATEGORIES, 6);
    const categoryDays = { [shortCat]: r.pick([7, 14]), [longCat]: r.pick([45, 60, 90]) };
    const refs = uniqueCodes(r, 8, () => `RT-${r.int(1000, 9999)}`);
    const price = () => r.int(5, 150) * 100 + r.pick([0, 49, 95, 99, r.int(1, 99)]);
    const specs = [
      [r.pick(rest), defaultDays, r.pick([true, false])],          // exactly on the default window
      [shortCat, r.int(categoryDays[shortCat] + 1, defaultDays), false], // refused only because the category window is shorter
      [r.pick(rest), r.int(0, defaultDays - 1), true],              // opened, fee with a fraction of a cent
      [r.pick(rest), r.int(0, defaultDays - 1), true],
      [longCat, r.int(defaultDays + 1, categoryDays[longCat]), r.pick([true, false])],
      [r.pick(rest), r.int(defaultDays + 1, defaultDays + 20), r.pick([true, false])], // late
      [r.pick([...rest, longCat]), r.int(0, 10), false],
      [r.pick(rest), r.int(defaultDays + 1, defaultDays + 40), true],             // late
    ];
    const base = r.int(200, 300);
    const returns = r.shuffle(specs).map(([category, kept, opened], i) => {
      const returnedDay = base + r.int(0, 4);
      return { ref: refs[i], category, priceCents: price(), boughtDay: returnedDay - kept, returnedDay, opened };
    });
    return { defaultDays, categoryDays, restockPercent, returns };
  }, 2000),
  solve(input, w = {}) {
    const accepted = [], refused = [];
    input.returns.forEach((x, i) => {
      const own = input.categoryDays[x.category];
      const window = own === undefined ? input.defaultDays : w.longerWindow ? Math.max(own, input.defaultDays) : own;
      const kept = x.returnedDay - x.boughtDay;
      if (w.exclusive ? kept < window : kept <= window) {
        const raw = x.priceCents * input.restockPercent;
        const fee = x.opened ? (w.feeHalfUp ? Math.floor((raw + 50) / 100) : Math.floor(raw / 100)) : 0;
        accepted.push({ ref: x.ref, refund: x.priceCents - fee, day: x.returnedDay, i });
      } else {
        refused.push(x.ref);
        if (w.listRefused) accepted.push({ ref: x.ref, refund: 0, day: x.returnedDay, i });
      }
    });
    if (w.refundsByRef) accepted.sort((a, b) => ascii(a.ref, b.ref));
    else if (!w.refundsInput) accepted.sort((a, b) => (a.day - b.day) || (a.i - b.i));
    else accepted.sort((a, b) => a.i - b.i);
    return {
      'refunds.csv': csv(['ref', 'refund'], accepted.map(a => [a.ref, dollars(a.refund)])),
      'refused.json': json(w.refusedSorted ? [...refused].sort(ascii) : refused),
    };
  },
};

// ---------------------------------------------------------------- 2. gift-card-ledger (rules)
const giftCardLedger = {
  id: 'gift-card-ledger',
  family: 'stored-value balances',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'card-balances.csv', format: 'csv' }, { name: 'declined.json', format: 'json' }],
  description: 'Replay a day of gift card activity for a chain of homeware shops. Read input.json in the working folder. It has limitCents (the most a card may hold, in cents), cards (an array of {card, balanceCents}: every card that has been issued, with its balance at the start of the day) and events (an array of {seq, card, type, cents}, in the order the tills sent them). card is an 8-digit card number written as a string, seq is a whole number unique to each event, type is "load" (money put on the card) or "spend" (money taken off it) and cents is a positive whole number.\n\n'
    + 'Apply the events one at a time, in the order listed. An event for a card number that is not in cards is declined and changes nothing; no new card is opened.\n\n'
    + 'A load adds its cents to the balance, as long as the new balance is no more than limitCents; a load that brings the balance to exactly limitCents is fine. A load that would take the balance above limitCents is declined as a whole: none of it is added, and the card is not topped up to the limit.\n\n'
    + 'A spend takes its cents off the balance when the balance covers it in full; a spend of exactly the balance leaves 0.00. A spend larger than the balance is declined as a whole: nothing is taken off, and the balance is not used up as part payment.\n\n'
    + 'Write card-balances.csv beside input.json with the header card,balance and one row for every card in cards, with its balance at the end of the day in dollars with exactly two decimals and no currency sign (for example 125.00). Order the rows by card number, smallest first, not in the order cards lists them.\n\n'
    + 'Write declined.json beside input.json: a JSON array of the seq numbers (as numbers) of the declined events, in the order they were applied (an empty array if none).\n\n'
    + 'Example: limitCents 50000 and a card holding 480.00. A load of 2000 cents is accepted (exactly 500.00), a following load of 1 cent is declined, a spend of 60000 cents is declined and the card still ends the day at 500.00.',
  scenario: 'Bring the gift card balances up to date with today\'s till activity.',
  hint: 'card-balances.csv and declined.json',
  conventions: [
    { id: 'limit-inclusive', rule: 'A load that brings the balance to exactly limitCents is accepted.',
      wrongReadings: [{ name: 'reaching the limit exactly is declined', wrong: { limitExclusive: true } }] },
    { id: 'over-limit-declined-whole', rule: 'A load that would pass the limit is declined in full.',
      wrongReadings: [{ name: 'card topped up to the limit', wrong: { topUp: true } }] },
    { id: 'spend-all-or-nothing', rule: 'A spend larger than the balance is declined in full.',
      wrongReadings: [{ name: 'balance used up as part payment', wrong: { partialSpend: true } }] },
    { id: 'unknown-card-declined', rule: 'Events for unknown cards are declined and open no card.',
      wrongReadings: [{ name: 'unknown card opened with a zero balance', wrong: { openUnknown: true } }] },
    { id: 'balance-order', rule: 'card-balances.csv is ordered by card number.',
      wrongReadings: [{ name: 'rows in the order cards lists them', wrong: { inputOrder: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From the till events in input.json, add up how much money was put onto gift cards and how much was taken off them today, and write both totals to card-flows.json.' },
    { kind: 'topic-question', prompt: 'Do unused gift card balances ever expire in most places, or are shops required to honour them forever?' },
  ],
  make: guarded(function build(r) {
    const limitCents = r.pick([20000, 25000, 50000]);
    const nums = uniqueCodes(r, 6, () => String(r.int(10000000, 99999999)));
    const ghost = nums.pop();
    const bal = new Map(nums.map(n => [n, r.int(5, limitCents / 100 - 40) * 100 + r.int(0, 99)]));
    const cards = r.shuffle(nums).map(card => ({ card, balanceCents: bal.get(card) }));
    const events = [];
    const add = (card, type, cents) => events.push({ seq: 0, card, type, cents });
    let stuck = false;
    const some = pred => { const ok = nums.filter(n => pred(bal.get(n))); if (!ok.length) { stuck = true; return nums[0]; } return r.pick(ok); };
    for (const play of r.shuffle(['exact', 'over', 'overspend', 'unknown', 'spend', 'spend', 'load', 'load'])) {
      if (play === 'exact') { const c = some(b => b < limitCents); add(c, 'load', limitCents - bal.get(c)); bal.set(c, limitCents); }
      else if (play === 'over') { const c = some(() => true); add(c, 'load', limitCents - bal.get(c) + r.int(1, 30) * 100); }
      else if (play === 'overspend') { const c = some(b => b > 0); add(c, 'spend', bal.get(c) + r.int(1, 2000)); }
      else if (play === 'unknown') add(ghost, 'load', r.int(10, 50) * 100);
      else if (play === 'spend') { const c = some(b => b > 0); const cents = r.int(1, Math.max(1, bal.get(c))); add(c, 'spend', cents); bal.set(c, bal.get(c) - cents); }
      else { const c = some(b => b < limitCents - 500); const cents = r.int(1, Math.max(1, Math.floor((limitCents - bal.get(c)) / 100) - 1)) * 100; add(c, 'load', cents); bal.set(c, bal.get(c) + cents); }
    }
    if (stuck) return build(r);
    let seq = r.int(1000, 5000);
    for (const e of events) e.seq = (seq += r.int(1, 9));
    return { limitCents, cards, events };
  }, 2000),
  solve(input, w = {}) {
    const L = input.limitCents, bal = new Map(input.cards.map(c => [c.card, c.balanceCents])), declined = [];
    for (const e of input.events) {
      if (!bal.has(e.card)) { if (!w.openUnknown) { declined.push(e.seq); continue; } bal.set(e.card, 0); }
      const b = bal.get(e.card);
      if (e.type === 'load') {
        if (w.limitExclusive ? b + e.cents < L : b + e.cents <= L) bal.set(e.card, b + e.cents);
        else if (w.topUp) bal.set(e.card, L);
        else declined.push(e.seq);
      } else if (e.cents <= b) bal.set(e.card, b - e.cents);
      else if (w.partialSpend) bal.set(e.card, 0);
      else declined.push(e.seq);
    }
    const cards = [...bal.keys()];
    if (!w.inputOrder) cards.sort(ascii);
    return { 'card-balances.csv': csv(['card', 'balance'], cards.map(c => [c, dollars(bal.get(c))])), 'declined.json': json(declined) };
  },
};

// ---------------------------------------------------------------- 3. coupon-checkout (hard)
const DEPTS = ['fresh', 'dairy', 'household', 'snacks', 'drinks', 'frozen', 'deli', 'pet'];
const COUPON_WORDS = ['SPRING', 'SAVE', 'HELLO', 'WEEKEND', 'TREAT', 'FAMILY', 'THANKS', 'BONUS', 'SUNNY', 'CITY', 'LOCAL', 'WELCOME', 'EXTRA', 'HAPPY'];

const couponCheckout = {
  id: 'coupon-checkout',
  family: 'discounts & promotions',
  style: 'hard',
  split: 'study',
  outputs: [{ name: 'receipts.csv', format: 'csv' }, { name: 'rejected-coupons.json', format: 'json' }],
  description: 'Re-run the coupon decisions for one day of baskets at a neighbourhood grocery store, following the store\'s coupon handbook. Read input.json in the working folder. It has day (today\'s whole day number), products (an array of {sku, dept, priceCents}), coupons (an array of coupon records, described below), members (an object mapping each member ID to "gold" or "basic") and baskets (an array of {basket, member, lines, codes}, in the order the baskets were rung up). lines is an array of {sku, qty} with qty a whole number of at least 1, codes is the array of coupon codes the customer handed over in the order they were handed over, and member is a member ID or null. All amounts are whole cents.\n\n'
    + 'From the handbook:\n\n'
    + 'Our coupons come in three kinds, printed by head office and distributed through the weekly flyer, the receipt printer and the members\' newsletter; the source does not matter at the till. Every coupon record has a code, a type and an expiresDay. A coupon can be used on any day up to and including its expiresDay; from the day after, it is expired. A code the till does not find among coupons is unknown. Expired and unknown codes are rejected and do nothing else.\n\n'
    + 'A "bogo" coupon (buy one, get one free) names a sku. On that line, every second unit is free: a line of 5 units gets 2 units free, a line of 4 gets 2 free, a line of 1 gets none. The free units are taken off before anything else, so every other discount sees the line at its reduced amount.\n\n'
    + 'A "percent" coupon names a dept and a percent. Its discount is worked out line by line: for each line in that department, take percent of the line\'s amount (after any free units) and drop any fraction of a cent; the coupon\'s discount is the total of those line discounts. Only one percent coupon can be used per basket. When a customer hands over several valid ones, the till uses the one that gives the largest discount; if two give the same discount, it uses the one whose code comes first in plain ASCII order, whatever order they were handed over in. Every other valid percent coupon in the basket is rejected as not the best.\n\n'
    + 'An "amount" coupon takes amountCents off the basket if the basket reaches minSpendCents. The basket reaches it when its amount after the free units and the percent coupon is at least minSpendCents; exactly minSpendCents is enough. The undiscounted total does not count for this. Each amount coupon code can be redeemed only once in the whole day: once a basket has used it, any later basket that hands it over has it rejected as used. A code that was rejected for falling short of the minimum has not been redeemed, so a later basket can still use it. Percent and bogo coupons can be used by any number of baskets.\n\n'
    + 'Members get a further 5% off the basket\'s amount after all coupons, with any fraction of a cent dropped. That member discount is not given when the basket used an amount coupon, with one exception: gold members get their 5% whether or not an amount coupon was used. Customers with member null get no member discount. (Staff discount is handled at the service desk and never appears in these baskets.)\n\n'
    + 'Some facts about the data: a basket never hands over the same code twice, a basket hands over at most one bogo coupon and at most one amount coupon, a bogo coupon\'s sku is always in the basket, every percent coupon handed over names a department that has at least one line in the basket, and an amount coupon\'s amountCents is never more than its minSpendCents. A coupon record looks like {code, type: "bogo", sku, expiresDay}, {code, type: "percent", dept, percent, expiresDay} or {code, type: "amount", amountCents, minSpendCents, expiresDay}.\n\n'
    + 'Write receipts.csv beside input.json with the header basket,subtotal,discount,total and one row per basket in the order they were rung up. subtotal is the sum of price times qty over the basket\'s lines, total is what the customer pays after everything above, and discount is subtotal minus total. All three are in dollars with exactly two decimals and no currency sign.\n\n'
    + 'Write rejected-coupons.json beside input.json: a JSON array of {basket, code, reason} objects, one for each rejected code, where reason is "unknown", "expired", "not-best", "below-minimum" or "used". List them basket by basket in the order the baskets were rung up, and within a basket in the order the customer handed the codes over (not by code). An empty array if nothing was rejected.\n\n'
    + 'Example: a basic member hands over a percent coupon for 10% off dairy and an amount coupon for 500 off a 3000 minimum. The basket has 2 cheeses at 1595 (3190) and bread for 245, subtotal 3435. The coupon takes 319 off the cheese line, leaving 3116, which reaches 3000, so 500 more comes off: 2616. Because an amount coupon was used, the basic member gets no 5%, so the total is 26.16 and the discount 8.19.',
  scenario: 'Check the coupons on today\'s grocery baskets and redo the receipts.',
  hint: 'receipts.csv and rejected-coupons.json',
  conventions: [
    { id: 'bogo-every-second-unit', rule: 'Every second unit on the bogo line is free.',
      wrongReadings: [{ name: 'only one unit free per line', wrong: { oneFree: true } }] },
    { id: 'bogo-before-percent', rule: 'Percent discounts see the line after its free units.',
      wrongReadings: [{ name: 'percent taken on the full line', wrong: { percentOnFullPrice: true } }] },
    { id: 'percent-rounded-down', rule: 'Each line\'s percent discount drops fractions of a cent.',
      wrongReadings: [{ name: 'line discounts rounded half up', wrong: { pctHalfUp: true } }] },
    { id: 'percent-per-line', rule: 'The percent discount is worked out per line, then added.',
      wrongReadings: [{ name: 'percent taken once on the department total', wrong: { pctOnTotal: true } }] },
    { id: 'best-percent-only', rule: 'Only the valid percent coupon with the largest discount is used.',
      wrongReadings: [{ name: 'the first percent coupon handed over is used', wrong: { firstPercent: true } }] },
    { id: 'percent-tie-by-code', rule: 'Equal percent discounts: the code first in ASCII order is used.',
      wrongReadings: [{ name: 'equal discounts: the one handed over first', wrong: { tieFirstListed: true } }] },
    { id: 'minimum-after-discounts', rule: 'The minimum spend is checked after free units and the percent coupon.',
      wrongReadings: [{ name: 'minimum checked against the subtotal', wrong: { minOnSubtotal: true } }] },
    { id: 'minimum-inclusive', rule: 'Exactly the minimum spend is enough.',
      wrongReadings: [{ name: 'the minimum must be exceeded', wrong: { minExclusive: true } }] },
    { id: 'amount-once-per-day', rule: 'Each amount code is redeemed at most once per day.',
      wrongReadings: [{ name: 'amount codes reusable', wrong: { reusable: true } }] },
    { id: 'redeemed-only-when-used', rule: 'A code rejected below the minimum is not used up.',
      wrongReadings: [{ name: 'any attempt uses the code up', wrong: { usedOnAttempt: true } }] },
    { id: 'expiry-inclusive', rule: 'A coupon still works on its expiresDay.',
      wrongReadings: [{ name: 'expired on its expiresDay', wrong: { expiryExclusive: true } }] },
    { id: 'member-not-with-amount', rule: 'Basic members lose the 5% when an amount coupon was used.',
      wrongReadings: [{ name: 'member discount always given', wrong: { memberAlways: true } }] },
    { id: 'gold-always', rule: 'Gold members keep the 5% even with an amount coupon.',
      wrongReadings: [{ name: 'gold members also lose it', wrong: { goldToo: true } }] },
    { id: 'rejected-order', rule: 'Rejected codes within a basket are in hand-over order.',
      wrongReadings: [{ name: 'rejected codes sorted by code within a basket', wrong: { rejectedSorted: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using input.json, tell me which product skus sold the most units across all of today\'s baskets and save the unit counts as units-sold.csv.' },
    { kind: 'topic-question', prompt: 'Do grocery stores actually make money from printing coupons in their flyers, or is it mostly about bringing people through the door?' },
  ],
  make: guarded(function build(r) {
    const day = r.int(100, 300);
    const [D, D2, D3, D4] = r.sample(DEPTS, 4);
    const skus = new Set(), products = [];
    const product = dept => { let sku; do sku = `${dept.slice(0, 3).toUpperCase()}-${r.int(100, 999)}`; while (skus.has(sku)); skus.add(sku);
      products.push({ sku, dept, priceCents: r.int(1, 9) * 100 + r.int(1, 99) }); return sku; };
    const of = {}; for (const d of [D, D2, D3, D4]) of[d] = [product(d), product(d)];
    const codes = uniqueCodes(r, 11, () => `${r.pick(COUPON_WORDS)}${r.int(10, 99)}`);
    const [bogo, tieX, tieY, small, big, below, today, old, amtA, amtB, unknown] = codes;
    const [tieFirst, tieSecond] = ascii(tieX, tieY) > 0 ? [tieX, tieY] : [tieY, tieX]; // handed over first, but later in ASCII order
    const future = () => day + r.int(1, 20), tiePct = r.pick([10, 15, 20]);
    const line = (sku, lo = 1, hi = 3) => ({ sku, qty: r.int(lo, hi) });
    const memberIds = uniqueCodes(r, 3, () => `M${r.int(100, 999)}`), [gold, basic1, basic2] = memberIds;
    const ids = uniqueCodes(r, 5, () => `T${r.int(1000, 9999)}`);
    const b4 = { member: r.pick([basic1, basic2]), lines: [line(of[D4][0]), line(r.pick(of[D2]))], codes: [amtB] };
    const subtotalOf = ls => ls.reduce((s, l) => s + products.find(p => p.sku === l.sku).priceCents * l.qty, 0);
    const minB = subtotalOf(b4.lines);
    const coupons = [
      { code: bogo, type: 'bogo', sku: of[D][0], expiresDay: future() },
      { code: tieX, type: 'percent', dept: D, percent: tiePct, expiresDay: future() },
      { code: tieY, type: 'percent', dept: D, percent: tiePct, expiresDay: future() },
      { code: small, type: 'percent', dept: D2, percent: 10, expiresDay: future() },
      { code: big, type: 'percent', dept: D2, percent: r.pick([20, 25]), expiresDay: future() },
      { code: below, type: 'percent', dept: D3, percent: r.pick([25, 30]), expiresDay: future() },
      { code: today, type: 'percent', dept: D4, percent: r.pick([10, 15, 20]), expiresDay: day },
      { code: old, type: 'percent', dept: D4, percent: r.pick([10, 15]), expiresDay: day - r.int(1, 5) },
      { code: amtA, type: 'amount', amountCents: r.pick([200, 300, 500]), minSpendCents: r.pick([1000, 1500]), expiresDay: future() },
      { code: amtB, type: 'amount', amountCents: r.pick([200, 300, 500]), minSpendCents: minB, expiresDay: future() },
    ];
    const b1 = { member: gold, lines: r.shuffle([line(of[D][0], 4, 5), line(of[D][1]), line(r.pick(of[D3]))]), codes: r.shuffle([bogo, amtA]) };
    b1.codes.splice(r.int(0, 2), 0, tieFirst, tieSecond);
    const b2 = { member: basic1, lines: r.shuffle([line(of[D2][0]), line(of[D2][1]), line(r.pick(of[D]))]), codes: [amtA, small, big] };
    const b3 = { member: r.pick([basic2, null]), lines: [line(of[D3][0], 1, 4), line(of[D3][1], 1, 4)], codes: [below, amtB] };
    const b5 = { member: null, lines: r.shuffle([line(of[D4][0]), line(of[D4][1]), line(r.pick(of[D2]))]), codes: r.shuffle([old, today, unknown]) };
    // b1 before b2 and b3 before b4; the rest in any order.
    const runs = [[b1, b2], [b3, b4]], baskets = [];
    while (runs.some(q => q.length)) { const open = runs.filter(q => q.length); baskets.push(r.pick(open).shift()); }
    baskets.splice(r.int(0, baskets.length), 0, b5);
    const members = Object.fromEntries(r.shuffle([[gold, 'gold'], [basic1, 'basic'], [basic2, 'basic']]));
    return { day, products: r.shuffle(products), coupons: r.shuffle(coupons), members,
      baskets: baskets.map((b, i) => ({ basket: ids[i], member: b.member, lines: b.lines, codes: b.codes })) };
  }, 4000),
  solve(input, w = {}) {
    const products = new Map(input.products.map(p => [p.sku, p])), coupons = new Map(input.coupons.map(c => [c.code, c]));
    const used = new Set(), rows = [], rejected = [];
    for (const b of input.baskets) {
      const lines = b.lines.map(l => { const p = products.get(l.sku); return { ...l, unit: p.priceCents, dept: p.dept, full: p.priceCents * l.qty, net: p.priceCents * l.qty }; });
      const subtotal = lines.reduce((s, l) => s + l.full, 0), rej = [], valid = [];
      b.codes.forEach((code, i) => {
        const c = coupons.get(code);
        if (!c) rej.push({ i, code, reason: 'unknown' });
        else if (w.expiryExclusive ? input.day >= c.expiresDay : input.day > c.expiresDay) rej.push({ i, code, reason: 'expired' });
        else valid.push({ i, c });
      });
      let total = subtotal;
      for (const { c } of valid.filter(v => v.c.type === 'bogo')) for (const l of lines.filter(x => x.sku === c.sku)) {
        const off = (w.oneFree ? (l.qty >= 2 ? 1 : 0) : Math.floor(l.qty / 2)) * l.unit;
        l.net -= off; total -= off;
      }
      const percentOff = c => {
        const ls = lines.filter(l => l.dept === c.dept), base = l => w.percentOnFullPrice ? l.full : l.net;
        if (w.pctOnTotal) return Math.floor(ls.reduce((s, l) => s + base(l), 0) * c.percent / 100);
        return ls.reduce((s, l) => s + Math.floor((base(l) * c.percent + (w.pctHalfUp ? 50 : 0)) / 100), 0);
      };
      const pcts = valid.filter(v => v.c.type === 'percent').map(v => ({ ...v, off: percentOff(v.c) }));
      const best = !pcts.length ? null : w.firstPercent ? pcts[0]
        : pcts.reduce((a, x) => x.off > a.off || (x.off === a.off && !w.tieFirstListed && ascii(x.c.code, a.c.code) < 0) ? x : a);
      for (const p of pcts) if (p !== best) rej.push({ i: p.i, code: p.c.code, reason: 'not-best' });
      if (best) total -= best.off;
      let amountUsed = false;
      for (const { i, c } of valid.filter(v => v.c.type === 'amount')) {
        if (used.has(c.code) && !w.reusable) { rej.push({ i, code: c.code, reason: 'used' }); continue; }
        const reached = w.minOnSubtotal ? subtotal : total;
        if (w.minExclusive ? reached > c.minSpendCents : reached >= c.minSpendCents) { total -= c.amountCents; used.add(c.code); amountUsed = true; }
        else { rej.push({ i, code: c.code, reason: 'below-minimum' }); if (w.usedOnAttempt) used.add(c.code); }
      }
      const tier = b.member === null ? undefined : input.members[b.member];
      if (tier && (!amountUsed || w.memberAlways || (tier === 'gold' && !w.goldToo))) total -= Math.floor(total * 5 / 100);
      rows.push([b.basket, dollars(subtotal), dollars(subtotal - total), dollars(total)]);
      rej.sort((x, y) => w.rejectedSorted ? ascii(x.code, y.code) : x.i - y.i);
      rejected.push(...rej.map(({ code, reason }) => ({ basket: b.basket, code, reason })));
    }
    return { 'receipts.csv': csv(['basket', 'subtotal', 'discount', 'total'], rows), 'rejected-coupons.json': json(rejected) };
  },
};

// ---------------------------------------------------------------- 4. loyalty-points (examples)
const SHOPPERS = ['Ana', 'Ben', 'Cal', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lea', 'Max', 'Nell', 'Otto', 'Pia'];

const loyaltyPoints = withBrief({
  id: 'loyalty-points',
  family: 'rewards programmes',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'loyalty-points.csv', format: 'csv' }],
  scenario: 'Work out this week\'s loyalty points for our card holders.',
  hint: 'loyalty-points.csv',
  examples: [
    { purchases: [{ member: 'Ana', cents: 1299 }, { member: 'Ben', cents: 5000 }, { member: 'Ana', cents: 4250 }, { member: 'Cal', cents: 899 }, { member: 'Ben', cents: 349 }] },
    { purchases: [{ member: 'Eve', cents: 1050 }, { member: 'Gus', cents: 99 }, { member: 'Dee', cents: 2075 }, { member: 'Fay', cents: 7500 }, { member: 'Eve', cents: 1099 }] },
    { purchases: [{ member: 'Kai', cents: 4999 }, { member: 'Hal', cents: 5099 }, { member: 'Ivy', cents: 12050 }, { member: 'Hal', cents: 450 }] },
  ],
  conventions: [
    { id: 'whole-dollars-per-purchase', rule: 'Each purchase earns one point per whole dollar; its cents are dropped, purchase by purchase.',
      wrongReadings: [{ name: 'rounded to the nearest dollar', wrong: { nearest: true } }, { name: 'dollars of the member\'s weekly total', wrong: { perTotal: true } }] },
    { id: 'double-from-fifty', rule: 'A purchase of 50.00 or more earns double points, doubling the whole dollars.',
      wrongReadings: [{ name: 'only purchases above 50.00 doubled', wrong: { doubleExclusive: true } }, { name: 'cents doubled before dropping', wrong: { doubleBeforeDrop: true } }] },
    { id: 'zero-listed', rule: 'A member who earned 0 points is still listed.',
      wrongReadings: [{ name: 'members with 0 points left out', wrong: { omitZero: true } }] },
    { id: 'row-order', rule: 'Most points first; equal points by member name.',
      wrongReadings: [{ name: 'equal points in first-seen order', wrong: { tiesFirstSeen: true } }, { name: 'by member name only', wrong: { byName: true } },
        { name: 'equal points by higher spend first', wrong: { tiesBySpend: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'How much does each card holder spend each time they shop, on average? Read input.json and write one average per holder to average-basket.csv.' },
    { kind: 'topic-question', prompt: 'Are supermarket reward schemes really worth joining, or do the prices just go up to pay for them?' },
  ],
  make: guarded(function build(r) {
    const [a, b, c, d, e] = r.sample(SHOPPERS, 5);
    const cents = (lo, hi) => r.int(lo, hi) * 100 + r.int(0, 99);
    const tieDollars = r.int(10, 40), s1 = r.int(0, 49), s2 = r.int(0, 49);
    const purchases = [
      { member: a, cents: 5000 },                                  // exactly 50.00
      { member: b, cents: r.int(50, 120) * 100 + r.int(50, 99) },   // doubled, with 50 or more cents
      { member: c, cents: tieDollars * 100 + r.int(0, 99) },        // c and d tie
      { member: d, cents: r.int(1, tieDollars - 1) * 100 + s1 },
      { member: e, cents: r.int(1, 99) },                           // under a dollar
      { member: a, cents: cents(1, 30) }, { member: b, cents: cents(1, 30) },
    ];
    purchases.push({ member: d, cents: (tieDollars - Math.floor(purchases[3].cents / 100)) * 100 + s2 });
    return { purchases: r.shuffle(purchases) };
  }, 2000),
  solve(input, w = {}) {
    const seen = [], pts = new Map(), totals = new Map(), spent = new Map();
    for (const p of input.purchases) {
      if (!pts.has(p.member)) { seen.push(p.member); pts.set(p.member, 0); totals.set(p.member, 0); spent.set(p.member, 0); }
      spent.set(p.member, spent.get(p.member) + p.cents);
      const double = w.doubleExclusive ? p.cents > 5000 : p.cents >= 5000, mult = double ? 2 : 1;
      const earned = w.doubleBeforeDrop ? Math.floor(p.cents * mult / 100) : (w.nearest ? Math.floor((p.cents + 50) / 100) : Math.floor(p.cents / 100)) * mult;
      pts.set(p.member, pts.get(p.member) + earned);
      totals.set(p.member, totals.get(p.member) + p.cents * mult);
    }
    if (w.perTotal) for (const m of seen) pts.set(m, Math.floor(totals.get(m) / 100));
    const rows = seen.map((member, i) => ({ member, points: pts.get(member), i })).filter(x => x.points > 0 || !w.omitZero)
      .sort((x, y) => w.byName ? ascii(x.member, y.member) : (y.points - x.points) || (w.tiesFirstSeen ? x.i - y.i : w.tiesBySpend ? (spent.get(y.member) - spent.get(x.member)) || ascii(x.member, y.member) : ascii(x.member, y.member)));
    return { 'loyalty-points.csv': csv(['member', 'points'], rows.map(x => [x.member, x.points])) };
  },
}, 'A garden centre runs a points card. Read input.json in the working folder. It has purchases, an array of {member, cents}: one entry per purchase this week, giving the card holder\'s name and what they paid in cents. Write loyalty-points.csv beside input.json with the points each card holder earned this week. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 5. price-match (examples)
const RIVALS = ['Northgate Market', 'ValueMart', 'Corner Hardware', 'Big Box Depot', 'Riverside Goods', 'HomeHub', 'PriceRight', 'Station Stores'];
const ITEM_CODES = ['KTL', 'TST', 'FAN', 'MOP', 'IRN', 'LMP', 'BLN', 'VAC', 'RUG', 'PAN', 'CLK', 'HTR'];

const priceMatch = withBrief({
  id: 'price-match',
  family: 'price comparison',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'price-matches.csv', format: 'csv' }],
  scenario: 'Go through this week\'s rival price reports and tell me which of our prices we need to match.',
  hint: 'price-matches.csv',
  examples: [
    { today: 20, products: [{ sku: 'KTL-204', ourCents: 2450 }, { sku: 'BLN-310', ourCents: 899 }, { sku: 'FAN-118', ourCents: 1299 }],
      quotes: [{ sku: 'FAN-118', store: 'Northgate Market', cents: 1049, day: 14 }, { sku: 'BLN-310', store: 'ValueMart', cents: 899, day: 18 },
        { sku: 'KTL-204', store: 'Big Box Depot', cents: 1899, day: 10 }, { sku: 'FAN-118', store: 'ValueMart', cents: 1149, day: 19 },
        { sku: 'KTL-204', store: 'HomeHub', cents: 1999, day: 13 }] },
    { today: 9, products: [{ sku: 'VAC-550', ourCents: 1000 }, { sku: 'MOP-021', ourCents: 1500 }, { sku: 'CLK-777', ourCents: 2500 }],
      quotes: [{ sku: 'VAC-550', store: 'Corner Hardware', cents: 800, day: 4 }, { sku: 'MOP-021', store: 'PriceRight', cents: 1300, day: 8 },
        { sku: 'CLK-777', store: 'HomeHub', cents: 2600, day: 9 }, { sku: 'VAC-550', store: 'Station Stores', cents: 750, day: 1 }] },
    { today: 31, products: [{ sku: 'RUG-402', ourCents: 4799 }, { sku: 'PAN-090', ourCents: 1799 }],
      quotes: [{ sku: 'PAN-090', store: 'Riverside Goods', cents: 1599, day: 30 }, { sku: 'RUG-402', store: 'Big Box Depot', cents: 4599, day: 25 },
        { sku: 'PAN-090', store: 'ValueMart', cents: 1499, day: 26 }, { sku: 'RUG-402', store: 'Northgate Market', cents: 4899, day: 29 }] },
  ],
  conventions: [
    { id: 'lowest-quote', rule: 'Match the lowest usable quote for the item.',
      wrongReadings: [{ name: 'the most recent quote', wrong: { latest: true } }] },
    { id: 'seven-day-age', rule: 'Quotes up to 7 days old (today minus day) are usable; older ones are not.',
      wrongReadings: [{ name: 'a quote exactly 7 days old is too old', wrong: { ageExclusive: true } }, { name: 'quotes of any age', wrong: { noAge: true } }] },
    { id: 'strictly-lower', rule: 'Only a quote below our price is matched; an equal one is not listed.',
      wrongReadings: [{ name: 'equal quotes listed too', wrong: { equalListed: true } }] },
    { id: 'row-order', rule: 'Largest saving first; equal savings by sku.',
      wrongReadings: [{ name: 'by sku only', wrong: { bySku: true } }, { name: 'equal savings in input order', wrong: { tiesInput: true } },
        { name: 'equal savings in the order the matched quotes are listed', wrong: { tiesQuoteOrder: true } },
        { name: 'dearest matched price first', wrong: { byPrice: true } }, { name: 'dearest of our prices first', wrong: { byOurPrice: true } },
        { name: 'largest percent saved first', wrong: { byPercent: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using input.json, list for each rival store how many price reports it appears in and save the counts as reports-per-store.csv.' },
    { kind: 'topic-question', prompt: 'When a shop promises to beat any rival\'s advertised price, how do they stop people abusing it with fake adverts?' },
  ],
  make: guarded(function build(r) {
    const today = r.int(15, 40), codes = r.sample(ITEM_CODES, 6), stores = () => r.sample(RIVALS, 3);
    const skus = codes.map(c => `${c}-${String(r.int(1, 999)).padStart(3, '0')}`);
    const our = () => r.int(8, 80) * 100 + r.pick([0, 49, 95, 99]);
    const products = skus.map(sku => ({ sku, ourCents: our() })), P = Object.fromEntries(products.map(p => [p.sku, p.ourCents]));
    const quotes = [], q = (sku, store, cents, age) => quotes.push({ sku, store, cents, day: today - age });
    const [lo, hi] = [skus[0], skus[1]];
    { const [s1, s2] = stores(); q(lo, s1, P[lo] - r.int(300, 600), r.int(3, 6)); q(lo, s2, P[lo] - r.int(50, 250), r.int(0, 2)); }  // lowest is not the latest
    { const [s1, s2] = stores(); q(hi, s1, P[hi] - r.int(100, 400), 7); q(hi, s2, P[hi] - r.int(500, 800), r.int(8, 12)); }        // exactly 7 days, and a stale lower one
    q(skus[2], r.pick(RIVALS), P[skus[2]], r.int(0, 6));                                        // equal to ours
    const tie = r.int(1, 9) * 50;                                                                // two equal savings
    { const [s1] = stores(); q(skus[3], s1, P[skus[3]] - tie, r.int(0, 6)); }
    { const [s1, s2] = stores(); q(skus[4], s1, P[skus[4]] - tie, r.int(0, 6)); q(skus[4], s2, P[skus[4]] + r.int(50, 300), r.int(0, 6)); }
    q(skus[5], r.pick(RIVALS), P[skus[5]] + r.int(50, 300), r.int(0, 6));                         // dearer than ours
    return { today, products: r.shuffle(products), quotes: r.shuffle(quotes) };
  }, 2000),
  solve(input, w = {}) {
    const rows = [];
    input.products.forEach((p, i) => {
      const usable = input.quotes.filter(q => q.sku === p.sku && (w.noAge || (w.ageExclusive ? input.today - q.day < 7 : input.today - q.day <= 7)));
      if (!usable.length) return;
      const best = usable.reduce((a, q) => (w.latest ? q.day > a.day : q.cents < a.cents) ? q : a);
      if (w.equalListed ? best.cents <= p.ourCents : best.cents < p.ourCents) rows.push({ sku: p.sku, store: best.store, cents: best.cents, our: p.ourCents, saving: p.ourCents - best.cents, i, qi: input.quotes.indexOf(best) });
    });
    const key = (a, b) => w.byPrice ? b.cents - a.cents : w.byOurPrice ? b.our - a.our : w.byPercent ? b.saving * a.our - a.saving * b.our : b.saving - a.saving;
    rows.sort((a, b) => w.bySku ? ascii(a.sku, b.sku) : key(a, b) || (w.tiesInput ? a.i - b.i : w.tiesQuoteOrder ? a.qi - b.qi : ascii(a.sku, b.sku)));
    return { 'price-matches.csv': csv(['sku', 'store', 'price'], rows.map(x => [x.sku, x.store, dollars(x.cents)])) };
  },
}, 'A homeware shop checks its shelf prices against rival stores\' prices that staff report during the week. Read input.json in the working folder. It has today (a whole day number), products (an array of {sku, ourCents}: our price in cents) and quotes (an array of {sku, store, cents, day}: a rival store\'s price for one of our items, seen on that day number). Write price-matches.csv beside input.json with the items whose price we will match, the store we are matching and the price we will charge. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 6. unit-price-labels (examples)
const GOODS = ['OAT', 'RIC', 'JUI', 'MLK', 'SOP', 'TEA', 'COF', 'FLR', 'SGR', 'WTR', 'OIL', 'PST'];

const unitPriceLabels = withBrief({
  id: 'unit-price-labels',
  family: 'shelf labelling',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'shelf-labels.csv', format: 'csv' }],
  scenario: 'Make the comparison prices for the new shelf tickets.',
  hint: 'shelf-labels.csv',
  examples: [
    { items: [{ sku: 'OAT-5', priceCents: 349, count: 1, size: 500, unit: 'g' }, { sku: 'JUI-2', priceCents: 899, count: 6, size: 250, unit: 'ml' },
      { sku: 'RIC-1', priceCents: 455, count: 1, size: 1000, unit: 'g' }] },
    { items: [{ sku: 'TEA-8', priceCents: 301, count: 2, size: 100, unit: 'g' }, { sku: 'MLK-3', priceCents: 189, count: 1, size: 2000, unit: 'ml' },
      { sku: 'COF-4', priceCents: 1299, count: 1, size: 750, unit: 'g' }] },
    { items: [{ sku: 'WTR-9', priceCents: 450, count: 4, size: 330, unit: 'ml' }, { sku: 'FLR-6', priceCents: 237, count: 1, size: 1500, unit: 'g' },
      { sku: 'OIL-7', priceCents: 615, count: 2, size: 500, unit: 'ml' }] },
  ],
  conventions: [
    { id: 'pack-total', rule: 'The amount on the label is count times size.',
      wrongReadings: [{ name: 'size alone, count ignored', wrong: { ignoreCount: true } }] },
    { id: 'kilo-above-1000', rule: 'Up to 1000 g or ml: price per 100; above 1000: price per kg or litre.',
      wrongReadings: [{ name: 'always per 100', wrong: { always100: true } }, { name: 'exactly 1000 priced per kg or litre', wrong: { kiloFrom1000: true } }] },
    { id: 'round-half-up', rule: 'The comparison price is rounded to the nearest cent, halves up.',
      wrongReadings: [{ name: 'fractions of a cent dropped', wrong: { roundDown: true } }] },
    { id: 'input-order', rule: 'Labels are listed in input order.',
      wrongReadings: [{ name: 'labels sorted by sku', wrong: { bySku: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the items in input.json, tell me the total weight in grams of everything sold by weight and save it as stock-weight.json.' },
    { kind: 'topic-question', prompt: 'Why do supermarket comparison prices sometimes switch between per 100 g and per kg on the same shelf?' },
  ],
  make: guarded(function build(r) {
    const skus = r.sample(GOODS, 6).map(g => `${g}-${r.int(1, 9)}`);
    const unit = () => r.pick(['g', 'ml']), price = () => r.int(1, 20) * 100 + r.int(1, 99);
    const odd = () => price() | 1;
    const items = [
      { count: 1, size: 200, priceCents: odd() },                       // per 100 with an exact half cent
      { count: 1, size: 1000, priceCents: odd() },                      // exactly 1000
      { count: r.pick([4, 6]), size: r.pick([250, 330, 500]), priceCents: price() }, // pack over 1000
      { count: 2, size: r.pick([250, 400]), priceCents: price() },     // pack up to 1000
      { count: 1, size: r.pick([1500, 2000]), priceCents: odd() },
      { count: 1, size: r.pick([150, 250, 400, 500, 750]), priceCents: price() },
    ];
    return { items: r.shuffle(items).map((x, i) => ({ sku: skus[i], priceCents: x.priceCents, count: x.count, size: x.size, unit: unit() })) };
  }, 2000),
  solve(input, w = {}) {
    let rows = input.items.map(x => {
      const total = w.ignoreCount ? x.size : x.count * x.size;
      const kilo = !w.always100 && (w.kiloFrom1000 ? total >= 1000 : total > 1000), base = kilo ? 1000 : 100;
      const per = kilo ? (x.unit === 'g' ? '1kg' : '1l') : (x.unit === 'g' ? '100g' : '100ml');
      const num = x.priceCents * base, cents = w.roundDown ? Math.floor(num / total) : Math.floor((2 * num + total) / (2 * total));
      return [x.sku, dollars(cents), per];
    });
    if (w.bySku) rows = rows.sort((a, b) => ascii(a[0], b[0]));
    return { 'shelf-labels.csv': csv(['sku', 'unit_price', 'per'], rows) };
  },
}, 'A grocery shop prints a comparison price on each shelf ticket so shoppers can compare pack sizes. Read input.json in the working folder. It has items, an array of {sku, priceCents, count, size, unit}: the shelf price in cents, how many packs or bottles come in one item, and the size of each in grams (unit "g") or millilitres (unit "ml"). Write shelf-labels.csv beside input.json with each item\'s comparison price and what it is per. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 7. clearance-markdowns (examples)
const STOCK = ['TEE', 'MUG', 'SCF', 'CAP', 'SOX', 'BAG', 'HAT', 'JKT', 'BWL', 'TRY', 'VSE', 'MAT'];

const clearanceMarkdowns = withBrief({
  id: 'clearance-markdowns',
  family: 'stock clearance',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'clearance.csv', format: 'csv' }],
  scenario: 'Price up the slow sellers for this weekend\'s clearance rail.',
  hint: 'clearance.csv',
  examples: [
    { items: [{ sku: 'TEE-31', priceCents: 1998, weeks: 4 }, { sku: 'MUG-07', priceCents: 1200, weeks: 3 }, { sku: 'SCF-12', priceCents: 2400, weeks: 8 }] },
    { items: [{ sku: 'JKT-50', priceCents: 6999, weeks: 9 }, { sku: 'CAP-02', priceCents: 1499, weeks: 6 }, { sku: 'BAG-44', priceCents: 3250, weeks: 1 }] },
    { items: [{ sku: 'VSE-18', priceCents: 2650, weeks: 12 }, { sku: 'BWL-03', priceCents: 899, weeks: 5 }, { sku: 'MAT-77', priceCents: 1310, weeks: 7 }] },
  ],
  conventions: [
    { id: 'week-steps-inclusive', rule: 'From 4 weeks: 25% off; from 8 weeks: 50% off.',
      wrongReadings: [{ name: 'only after 4 and 8 weeks', wrong: { exclusive: true } }] },
    { id: 'off-the-original', rule: 'The 50% is off the original price, not off the 25%-reduced one.',
      wrongReadings: [{ name: 'markdowns compound', wrong: { compound: true } }] },
    { id: 'down-to-five-cents', rule: 'The new price is rounded down to a multiple of 5 cents.',
      wrongReadings: [{ name: 'to the nearest 5 cents', wrong: { nearest5: true } }, { name: 'only fractions of a cent dropped', wrong: { wholeCent: true } }] },
    { id: 'young-stock-left-out', rule: 'Items under 4 weeks are not listed.',
      wrongReadings: [{ name: 'listed at their full price', wrong: { listAll: true } }] },
    { id: 'by-sku', rule: 'Rows are ordered by sku.',
      wrongReadings: [{ name: 'rows in input order', wrong: { inputOrder: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'What is all this stock worth together at its ticket prices? Read input.json and write the grand total to stock-value.json.' },
    { kind: 'topic-question', prompt: 'Is it better for a small shop to cut prices on slow stock gradually or in one big reduction?' },
  ],
  make: guarded(function build(r) {
    const skus = r.sample(STOCK, 7).map(s => `${s}-${String(r.int(1, 99)).padStart(2, '0')}`);
    const price = () => r.int(5, 80) * 100 + r.pick([0, 50, 95, 99, r.int(1, 99)]);
    const weeks = [4, 8, r.int(1, 3), r.int(5, 7), r.int(9, 14), r.int(1, 14), r.int(4, 14)];
    return { items: r.shuffle(weeks).map((wk, i) => ({ sku: skus[i], priceCents: price(), weeks: wk })) };
  }, 2000),
  solve(input, w = {}) {
    let rows = [];
    for (const x of input.items) {
      const off = (w.exclusive ? x.weeks > 8 : x.weeks >= 8) ? 50 : (w.exclusive ? x.weeks > 4 : x.weeks >= 4) ? 25 : 0;
      if (!off) { if (w.listAll) rows.push([x.sku, dollars(x.priceCents), dollars(x.priceCents)]); continue; }
      // the new price as num / den cents
      const [num, den] = w.compound && off === 50 ? [x.priceCents * 3, 8] : [x.priceCents * (100 - off), 100];
      const now = w.wholeCent ? Math.floor(num / den) : w.nearest5 ? Math.floor((2 * num + 5 * den) / (10 * den)) * 5 : Math.floor(num / (5 * den)) * 5;
      rows.push([x.sku, dollars(x.priceCents), dollars(now)]);
    }
    if (!w.inputOrder) rows = rows.sort((a, b) => ascii(a[0], b[0]));
    return { 'clearance.csv': csv(['sku', 'was', 'now'], rows) };
  },
}, 'A gift shop moves slow-selling stock to a clearance rail. Read input.json in the working folder. It has items, an array of {sku, priceCents, weeks}: the ticket price in cents and how many whole weeks the item has been in stock. Write clearance.csv beside input.json with the clearance prices. '
  + EXAMPLES_OUTRO);

const B = defineBatch({
  batch: 1,
  tasks: [returnRefunds, giftCardLedger, couponCheckout, loyaltyPoints, priceMatch, unitPriceLabels, clearanceMarkdowns],
  topicWords: ['returns desk', 'restocking', 'gift card', 'coupon', 'loyalty', 'points card', 'price match', 'rival store', 'unit price',
    'comparison price', 'shelf ticket', 'clearance', 'markdown'],
});
export const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, task, outputsFor, promptFor, makeCase, nearMisses, wrongReadings } = B;
