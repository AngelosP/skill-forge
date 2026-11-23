SCAFFOLD READY

# Study batch 1: retail and shopping

Builder notes for `tasks-study-b1.mjs` (see BUILDING-TASKS.md).

## Tasks

| id | style | family | rules | outputs |
|---|---|---|---|---|
| return-refunds | rules | returns & refunds | 6 | refunds.csv, refused.json |
| gift-card-ledger | rules | stored-value balances | 5 | card-balances.csv, declined.json |
| coupon-checkout | hard | discounts & promotions | 14 | receipts.csv, rejected-coupons.json |
| loyalty-points | examples | points cards | 4 | loyalty-points.csv |
| price-match | examples | competitor pricing | 4 | price-matches.csv |
| unit-price-labels | examples | shelf labelling | 4 | shelf-labels.csv |
| clearance-markdowns | examples | stock clearance | 5 | clearance.csv |

## Rules and their wrong readings

- **return-refunds:**
  - the last day of the window is accepted (wrong: exclusive);
  - a category window replaces the default even when shorter (wrong: take the longer);
  - the restocking fee drops fractions of a cent (wrong: half up);
  - refused returns are not in refunds.csv (wrong: listed at 0.00);
  - refunds are ordered by returnedDay, same day in input order (wrong: input order, or by ref);
  - refused.json is in input order (wrong: sorted).
- **gift-card-ledger:**
  - a load to exactly the limit is fine (wrong: exclusive);
  - an over-limit load is declined whole (wrong: top up to the limit);
  - a spend over the balance is declined whole (wrong: part payment);
  - an unknown card is declined (wrong: open a new card);
  - rows are by card number (wrong: input order).
- **coupon-checkout** has 14 conventions. Each one's wrong reading:
  - one free per bogo line;
  - percent taken on the full price;
  - percent rounded half up;
  - percent taken once on the department total;
  - the first-listed percent coupon wins;
  - a tie goes to the first handed over;
  - the minimum checked on the subtotal;
  - the minimum must be exceeded;
  - amount codes reusable;
  - any attempt uses the code up;
  - an expiry day that is exclusive;
  - the member discount always given;
  - gold members also lose it;
  - rejected codes sorted by code.
- **loyalty-points** (hidden rules):
  - points per purchase, dropping cents (wrong: nearest dollar; per member total);
  - double from 5000 inclusive (wrong: over 5000);
  - double after dropping cents (wrong: double before dropping);
  - members with 0 points listed (wrong: omitted);
  - points highest first, ties by name (wrong: ties in first-seen order; by name only).
- **price-match** (hidden rules):
  - the lowest usable quote (wrong: the latest);
  - up to 7 days old inclusive (wrong: exclusive; any age);
  - strictly below our price (wrong: equal listed);
  - biggest saving first, ties by sku. Wrong readings: by sku; ties in input order; dearest matched price first; dearest of our prices first; biggest percent saved first.
- **unit-price-labels** (hidden rules):
  - total = count × size (wrong: size alone);
  - per 1kg/1l only above 1000 (wrong: always per 100; from 1000 inclusive);
  - nearest cent with half up (wrong: round down);
  - input order (wrong: by sku).
- **clearance-markdowns** (hidden rules):
  - 25% from 4 weeks, 50% from 8, both inclusive (wrong: exclusive);
  - 50% taken off the original price (wrong: compounded 25% + 25%);
  - rounded down to 5 cents (wrong: nearest 5 cents; only fractions of a cent dropped);
  - under 4 weeks not listed (wrong: listed unchanged);
  - by sku (wrong: input order).

## Brief lint: two readings found and fixed

1. **price-match, order:** "biggest saving first" also fitted "dearest matched price first", "dearest of our prices first" and (in example 3) "biggest percent saved". Fix: example 3's RUG-402 price dropped to 47.99, so the smaller-priced PAN-090 now saves more and comes first. All three alternatives are now wrong readings, and the tests prove each one contradicts an example.
2. **unit-price-labels, threshold:** every 1kg/1l example totalled 1500 or more, so any cut-off between 1001 and 1500 fitted. The generator can make 4 × 330 = 1320. Fix: WTR-9 is now 4 × 330 ml (→ 3.41 per 1l). Cut-offs between 1001 and 1320 still fit the examples, but the generator never makes a total in that range, so every hidden case gives the same answer.
3. **coupon-checkout, prose example:** removed a stray "(319.0)" that suggested a fractional cent.
4. **loyalty-points, tie:** Eve (seen first) and Dee tie at 20, and Dee is listed first, so name order beats first-seen order. Doubling threshold: 4999 is not doubled and 5000 is.
5. **clearance-markdowns:** the examples show exactly 4 and exactly 8 weeks, an exact half-cent (1498.5 → 1495) and a quarter cent (1124.25 → 1120). The 1120 case rules out "nearest 5".
6. **return-refunds, near miss:** reworded because it shared 0.12 of its phrasing with a main task's near miss.

Generator fix: coupon-checkout's basket order is now a random merge that keeps b1 before b2 and b3 before b4. The old splice code could misplace baskets. gift-card-ledger's generator now restarts when no card fits an edge case, instead of crashing.

## Checks

- Batch tests: 121/121 pass. Every wrong reading fails on all 50 seeds and contradicts at least one example (example tasks).
- Freshness (`node tasks-freshness.mjs --batch 1`): duplicates passed, 0 fingerprint clashes, no topic hits, nothing claimed elsewhere. The highest shared phrasing is 0.125, between price-match's case and warranty-claims's case; the limit is 0.15.

## Remaining risk

- unit-price-labels: the cut-off between 1001 and 1320 is not pinned by the examples. It is harmless, because the hidden cases never fall in that range.
- clearance-markdowns: the examples go up to 12 weeks at 50%. A reader might imagine a further step beyond that, but nothing in the examples suggests one.
## Blind check follow-up

The blind key matched on 200/200 cases for every task. It flagged two tie-breaks that the examples left open; both are now fixed.

1. **loyalty-points:** "equal points, higher spend first" fitted the examples, because Eve and Dee had both spent 20.75. Fix: Eve's second purchase in example 2 is now 1099. She still earns 20 points but has spent 21.49, so "Dee before Eve" only fits name order. Added the wrong reading `tiesBySpend`.
2. **price-match:** "equal savings in the order the matched quotes are listed" fitted, because MOP's quote came before VAC's in example 2. Fix: example 2's quotes now list VAC-550's matched quote first, while the output still has MOP-021 first. Added the wrong reading `tiesQuoteOrder`.
3. **unit-price-labels:** the examples put the switch to 1kg/1l above 1000 and at or below 1320. The generator's possible totals are:
   - count 4 or 6 × size 250/330/500: 1000, 1320, 1500, 1980, 2000, 3000;
   - 2 × 250 or 400: 500, 800;
   - single sizes 150–750, 1000, 1500 or 2000.

   None falls strictly between 1000 and 1320, so the gap never changes a hidden answer.
4. **coupon-checkout:** each case draws 11 distinct codes. Only one amount code is reused, and only across two different baskets, so no basket hands over the same code twice. To settle it anyway, the brief's "facts about the data" now says so.

After the fixes: batch tests 128/128 pass; freshness `--batch 1` passed with no topic hits and highest shared phrasing 0.125. The loyalty-points and price-match ideal skills now name the rejected tie readings.