# Study batch 2 — transport and travel

Seven tasks: two `rules`, one `hard`, four `examples`. Topic words claimed: toll, taxi, luggage, baggage, fuel, odometer, fare, departure board, vehicle deck.

Raw pass rates are out of 400 unguarded generator draws. Every guard uses 2000 attempts, and every task is comfortably above 1 in 20.

## toll-road-charges (rules)

**Hidden rules.** These are stated in the brief:
- Distance is the gap between the entry and exit marker posts, whichever way the vehicle travelled.
- The base charge is distance × rate, raised to the minimum when it falls below it.
- Peak runs from its start time up to, but not including, its end time.
- The peak surcharge is a percentage of the raised base, rounded up to the cent.
- Rows are grouped by account in ASCII order, then by time.
- Accounts are ordered by total, largest first, with ties going by name.

**Wrong readings:**
- peak end included;
- peak start excluded;
- surcharge rounded half up, or rounded down;
- minimum applied to the total instead of the base;
- rows in input order, or by reference;
- accounts by name.

**Raw pass:** 271/400. Misses: half-up 91, accounts by name 46, rounded down 1.

**Lint fixes:**
- The near-miss gantry-count prompt shared 0.16 of its wording with b3's cinema near miss; reworded.
- Made sure marker posts can never go negative.

## excess-baggage (rules)

**Hidden rules.** These are stated in the brief:
- Bags are counted in belt order. Bags beyond the allowance pay the extra-piece fee.
- Every bag, extras included, is weighed on its own. Each started 5 kg over the limit pays the overweight fee once.
- Only passengers who owe something are listed: largest fee first, ties by name.

**Wrong readings:**
- weight pooled across bags;
- only completed 5 kg steps charged;
- extra pieces not weighed;
- everyone listed;
- input order;
- ties by booking.

**Raw pass:** 273/400. Misses: ties by booking 126, input order 3.

**Lint fixes:** a near-miss prompt reworded, to lower the stock "Using input.json … save it as" phrasing.

## taxi-fare-rules (hard, 12 conventions)

**Hidden rules:**
- Night runs from 22:00 inclusive to before 06:00.
- Flag fall and per-km rates differ by tariff. Distance beyond the 20th km is charged at half the per-km rate.
- Waiting of 3 minutes or less is not charged. Above that, every minute is charged.
- The minimum fare applies to the meter before surcharges.
- The airport surcharge is waived for booked journeys. The group surcharge applies from 5 passengers.
- The concession halves meter + surcharges, rounded up to 10 cents.
- The booking fee is added after the concession, never halved, and kept out of driver takings.
- `fares.csv` follows the working day from 06:00, so after-midnight journeys come last.
- Drivers are ordered by takings, ties by name.

**Wrong readings:** one per convention:
- `tenPmDay`, `sixNight`;
- `allHalf`;
- `waitDeducted`, `waitThreeCharged`;
- `minAfterSurcharges`;
- `airportAlways`, `groupFromFour`;
- `concessionDown`, `bookingHalved`;
- `clockOrder`, `driversByName`, `takingsWithFee`.

**Raw pass:** 329/400. Misses: drivers by name 71.

**Lint fixes:** "trip computer" became "dashboard readout" (banned word).

## delay-repay-claims (examples)

**Hidden rules:**
- The delay is measured at arrival, not departure.
- Bands start at their lower figure: 15 minutes pays 25%, 30 pays 50%, 60 pays 100%.
- Cancelled services pay 100%, with the delay shown as `cancelled`.
- Zero payouts are left out.
- Rows keep input order.

**Wrong readings:**
- departure delay;
- band edges exclusive;
- cancelled journeys dropped;
- zero payouts listed;
- rows by payout;
- rows by ticket.

**How the examples close them:**
- The examples show delays 14, 15, 29, 30, 45, 59, 60 and 95, and an early arrival.
- Departure and arrival delays sit in different bands.
- The input is neither sorted nor tied, so input order is the only reading consistent with every example.
- Hidden delays stay at or below 90.

**Raw pass:** 400/400, because the generator plants every distinguishing case by construction.

**Lint fixes:** the near miss was reworded (it shared 0.20 with b3 swim-heats).

## ferry-vehicle-loading (examples)

**Hidden rules:**
- Priority vehicles board first, then the rest by check-in time, not listing order.
- A vehicle that does not fit is skipped and loading carries on. An exact fit boards.
- `leftBehind` follows the loading sequence.
- `spareMetres` is what is left on the deck.

**Wrong readings:**
- priority ignored;
- listing order;
- priority vehicles in listing order;
- stop at the first misfit;
- an exact fit refused;
- left-behind vehicles in listing order;
- left-behind vehicles by registration.

**How the examples close them:**
- Ex3's left-behind list differs under check-in order, listing order and registration order.
- The inputs are listed out of check-in order.
- The generator makes the deck equal P1+P2+A+B+C+D, so the 16 m or 18 m vehicle is skipped and D fills the deck exactly.

**Raw pass:** 123/400. Misses: priority listing 219, left-behind listing 61, by registration 60, no priority 8.

## stop-departure-board (examples)

**Hidden rules:**
- The expected time is due + minutes late.
- A departure expected exactly now is shown.
- Each route shows its two soonest departures.
- Cancelled departures are dropped and take no place.
- Equal expected times go by route number (routes are two-digit, so text and numeric order agree).

**Wrong readings:**
- by due time;
- only after now;
- every departure;
- one per route;
- the next four overall;
- cancelled departures still take a place;
- cancelled departures shown;
- ties in input order;
- ties by destination.

**Lint fixes:**
- **"Next four overall" (blind lint).** Every example showed exactly four rows, so "next four overall" fitted two of the three examples. Ex3 got a second route-19 departure, so it now shows five rows, and the wrong reading was added.
- **Tie-breaks.** Ex2 contradicts ties by earlier due time, and Ex3 contradicts ties by lateness.
- **Horizon.** The hidden horizon is capped near the examples' reach of about 139 minutes ahead: the far departure is at now + 125–135, plus up to 5 late.

**Raw pass:** 120/400. Misses: ties in input order 190, ties by destination 177.

## fuel-log-economy (examples)

**Hidden rules:**
- A stretch runs from one full fill-up to the next.
- Its litres are the closing full fill-up plus any partial fill-ups in between; the opening fill-up's litres don't count.
- Fill-ups after the final full tank are not reported.
- km per litre is rounded down.

**Wrong readings:**
- opening litres counted;
- partials dropped;
- partials close a stretch;
- open tail reported;
- nearest;
- rounded up.

**Raw pass:** 290/400. Misses: nearest 110, rounded up 1.

**Lint fixes:**
- "calendar month" became "each month" (banned word).
- Ex2 gained a second trailing partial fill-up, so it matches the hidden pattern that ends in two partials.

## Blind-check ambiguities (all accepted equivalences)

The blind key matched on 200 of 200 cases for every task. For each item the blind reader flagged (file layout aside), I coded the other reading and checked it against 200 fresh generator cases. None changed a single answer. Each is also impossible by construction, so no future case can produce it.

| Task | Other reading | Changed cases | Why the generator can never produce it |
| --- | --- | --- | --- |
| toll-road-charges | Account names quoted in the CSV | 0/200 | Account names come from a fixed list of eight, none with a comma or a quote. |
| taxi-fare-rules | A different rounding for an odd concession half | 0/200 | Distances and waits are whole numbers, and every rate and surcharge is a multiple of 10 cents, so the half always ends in 0 or 5. |
| delay-repay-claims | No file (rather than a header-only file) when nothing is owed | 0/200 | Every case plants delays of 15, 30 and 60, so there is always at least one row. |
| delay-repay-claims | Rounding 25% or 50% of a fare that isn't whole dollars | 0/200 | Fares are whole dollars, so every payout comes to whole cents. |
| delay-repay-claims | Cancelled when only one of the two times is missing | 0/200 | Cancelled services always have both times missing. |
| ferry-vehicle-loading | A priority vehicle that doesn't fit | 0/200 | The deck is always at least as long as the priority vehicles combined, and they load first. |
| stop-departure-board | Equal times ordered by route as numbers, not text | 0/200 | Every route number has two digits, so both orders agree. |
| stop-departure-board | Times past midnight | 0/200 | The latest expected time is now (19:00 at most) plus about 140 minutes, so it stays before 21:30. |
| fuel-log-economy | No complete full-to-full stretch (empty file) | 0/200 | Every pattern opens with a full tank and has at least two full fill-ups. |
| fuel-log-economy | The log opens with a partial fill-up | 0/200 | Every pattern opens with a full tank, as the brief states. |

## Residual second readings

- **fuel-log-economy: closed.** Hidden cases can end with two partial fill-ups (pattern F,F,P,F,P,P). Ex2 now ends with two partials too (16400/15 and 16610/12), so the examples show directly that two trailing partials are not reported.
- **stop-departure-board.** An example already shows a departure 139 minutes ahead, which rules out a two-hour cut-off. A cut-off longer than 139 minutes can't be ruled out, but hidden departures never go past about 140 minutes, so no hidden case depends on it.

## Banned-word fixes across the batch

- visit → stop;
- trip computer → dashboard readout;
- calendar month → each month;
- "last night" in a request → "yesterday evening".
- All seven same-inputs near misses were reworded to cut the stock "Using input.json, work out … and save it as" phrasing. The highest shared wording is now 0.10.
