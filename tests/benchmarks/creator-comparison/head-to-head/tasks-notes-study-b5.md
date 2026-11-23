# Study batch 5: home and community — notes

Seven tasks: two rule-stated, one hard and four example-driven. Topic words claimed: allotment, babysit, community fridge, tool library, chore, bin rota, wheelie bin, meter reading, housing co-op.

## Raw generator pass rates

How often the raw builder (`make.build`) gives a case where every wrong reading changes an output, over 400 seeds.

| Task | Style | Raw pass rate |
|---|---|---|
| flat-meter-bills | rules | 149/400 |
| bin-rota-plan | rules | 128/400 |
| allotment-offers | hard | 307/400 |
| fridge-shelf-check | examples | 209/400 |
| sitter-tokens | examples | 70/400 |
| tool-return-fees | examples | 327/400 |
| chore-points | examples | 35/400 |

First-draft rates were 0/400 for flat-meter-bills, allotment-offers and tool-return-fees; see each task's fixes below.

## 1. flat-meter-bills (rules)

Conventions and wrong readings:

- meter-rollover: plain difference without the sign.
- banded-units: every unit at the high price once over the threshold.
- round-once-half-up: each band rounded on its own; tenths dropped.
- zero-usage-billed: flats with no usage left out.
- bill-order: rows in input order; equal bills in input order.

Lint list and fixes:

- "unit prices" hit batch 1's banned phrase "unit price" → "prices per unit".
- "each band rounded on its own" never bit (0/400 raw) because band totals rarely both ended in 5 → `firstUnits` now picked from 45, 75, 85, 95, 115, 125 so the low band is often an odd multiple of 5 tenths.
- The tied pair is planted in input with the later name first.

## 2. bin-rota-plan (rules)

Conventions and wrong readings:

- no-make-up-turn: a passed-over household takes the next week it is home.
- pair-in-rota-sequence: pair sorted by name.
- zero-turns-listed: households without turns left out.

Lint list and fixes:

- A fourth convention (bin-turns.json keys in households order) was dropped: the grader compares JSON objects regardless of key order, so the "keys sorted by name" mutation could never fail a case. The brief still asks for list order, which is harmless.
- The generator plants an absence on the household whose turn is next in weeks 2 and 4, and two double weeks.

## 3. allotment-offers (hard, 13 conventions)

Conventions and wrong readings:

- residents-before-others: priority by joining day only.
- same-day-by-name: same-day applicants in input order.
- plot-number-numeric: plot names compared as text.
- either-takes-half: "either" takes the lowest-numbered plot of any size.
- non-resident-half-only: non-residents can have full plots.
- half-rent-up: half rent rounded down.
- first-payment-up: part-year payment rounded to nearest; rounded down.
- concession-after-part-year: concession half rounded up; concession taken off the yearly rent before the part-year sum.
- concession-residents-only: non-residents get the concession too.
- overgrown-still-levied: overgrown plots pay no levy either.
- levy-flat: levy reduced for part of a year; levy halved by a concession.
- offers-by-plot: rows in the sequence offers were made.
- waiting-in-priority: still_waiting in input order.

Lint list and fixes:

- Raw 0/400 with independent random applicants → rewritten to plant each edge directly: a same-day resident pair (later name first in input), a resident "either" while the lowest-numbered vacant plot is full, residents wanting full, a long-waiting non-resident with a concession card, non-residents wanting full/either who must wait, an overgrown full plot with a tap, a half plot with a tap held by a concession resident, and plot numbers mixing one-digit and two-digit values.
- The rent arithmetic readings only bite for some rent/month pairs, so the builder searches up to 60 (fullRent, monthsLeft) pairs for one where all four arithmetic readings change the output. Raw rate is now 307/400.
- Handbook filler (how people join, gate plots, sheds) is deliberately irrelevant, per the hard style.

## 4. fridge-shelf-check (examples)

Hidden rules and wrong readings:

| Hidden rule | Wrong readings | Examples that rule them out |
|---|---|---|
| A dated item is kept on its use-by day | removed on its use-by day | 1, 2, 3 |
| An undated item is kept for ages 0–2 and removed from age 3 | always kept; removed from age 2; kept for three days | 1–3; 1–3; 1, 3 |
| A dated item ignores how long it has been in | also removed after two days | 1, 3 |
| remove: oldest addition first, same day by name | input order; name only; same-day in input order | 1–3; 2; 1, 3 |
| keep: input order | by name; by day added | 1–3; 1 |

Lint list and fixes: "bakery van" donor → "market stall" (banned "bake"). Examples read blind: Example 1's same-day removal pair (Lettuce, Milk) sits in input as Milk first, so only "by name" fits.

## 5. sitter-tokens (examples)

Hidden rules and wrong readings:

| Hidden rule | Wrong readings | Examples that rule them out |
|---|---|---|
| One token per started half hour | completed half hours only; nearest half hour; two per started hour | 1, 2, 3 |
| One extra token for a sit ending after 22:00 (not at 22:00) | a sit ending at 22:00 earns it | 2 |
| The extra token comes from the co-op, not the family | family pays it too | 1, 2, 3 |
| Highest balance first, ties in members-list order | ties by name; list order only | 2, 3 |

Lint list and fixes:

- Example 1 tie was resolvable by reverse-alphabetical as well → Ada's opening balance set to 8 so Ada and Mona tie at 5 with Ada first in the list; Example 3's Pavel/Elif tie rules out name order.
- Accepted equivalence: all times sit on a 10-minute grid and every sit ends by 23:00, so "one extra token per started hour after 22:00" gives the same answers as the hidden rule. The generator keeps late sits ending in 22:10–23:00 so the two never diverge.

## 6. tool-return-fees (examples)

Hidden rules and wrong readings:

| Hidden rule | Wrong readings | Examples that rule them out |
|---|---|---|
| Back on the due day is on time | the due day counts as late | 1, 2, 3 |
| 1 per late day, at most 5 per tool, member totals uncapped | no per-tool limit; limit on the member total | 1, 2; 2 |
| Members with nothing late left out | listed with 0 | 2 |
| Largest fee first, ties by name | first-seen order; name only; more late tools first; most late days first | 2, 3; 1–3; 3; 2 |

Lint list and fixes:

- "tile cutter" → "grout float" (banned "tile").
- No example had a member total over 5, so "cap the member's total" fitted → Example 2 Kemal now has 3 + 4 = 7.
- Example 2 adds Brigid (two tools, 3 + 2 = 5) tied with Farah (one tool, 9 late → 5), with Farah seen first: rules out first-seen order and "most late days".
- Example 3 has Jules (two tools, 1 + 1 = 2) tied with Eamon (one tool, 2): rules out "more late tools first".
- Generator plants a fee tie between a two-tool member and a one-tool member whose name is earlier, with the two-tool member seen first.

## 7. chore-points (examples)

Hidden rules and wrong readings:

| Hidden rule | Wrong readings | Examples that rule them out |
|---|---|---|
| The same chore on the same day scores once, for the earliest entry | every entry scores; the later entry scores | 1–3; 1, 2 |
| Sat and Sun score one point more | doubled; only Sunday; Friday too | 1–3; 1–3; 1, 3 |
| Housemates with 0 are listed | left out | 3 |
| Ties keep the housemates list order | by name; by who logged first | 3; 2, 3 |

Lint list and fixes:

- "Pasta bake" → "Pasta salad" (banned "bake").
- Example 2's original tie also fitted "reached the total first" and "fewer entries" → log rewritten so Dev (two scoring entries, reached 5 on Sat) ties Ewan (one entry, 5 on Mon) with Dev first in the list: rules out reverse-alphabetical, reached-first, fewer-entries and first-logged.
- The near-miss originally shared 0.143 of its wording with a pilot near-miss → reworded.

## Other lint traps avoided across the batch

- Intro rule words are substring matches: avoided "around", "parties", "border", "freezer", "plastic", "almost".
- Near-misses reworded twice for freshness: fridge (0.25 shared with batch 2's toll-road near-miss, then the banned word "league").

## Second readings not fully closed

- sitter-tokens: "one extra token per started hour after 22:00" is indistinguishable from the hidden rule because no sit runs past 23:00. Accepted.

## Blind check follow-up

The blind reader's keys matched on 200 of 200 cases for every task. For each place it had to choose, I coded the other reading as a temporary wrong reading and ran it over the same 200 hidden cases (`makeCase(task, 'hidden-<n>')`).

| Task | Other reading | Hidden cases changed | Outcome |
|---|---|---|---|
| flat-meter-bills | units written as five-digit meter values (00065) | 200/200 on the raw text, but the checker compares CSV cells numerically, so it never fails a case | Brief now says units have no leading zeros. Accepted equivalence: a grader-level one, so no tested wrong reading is possible. |
| bin-rota-plan | the opening week always goes to startWith, even when away | 74/200 | Closed. The brief now says startWith is passed over like anyone else when away in the opening week. Kept as tested wrong reading "the opening week always goes to startWith". The generator now always plants startWith as away in week 1. |
| allotment-offers | a non-resident taking "either" gets a full plot once no half is left | 200/200 | The brief already ruled it out ("can only be offered a half plot"). Kept as tested wrong reading. |
| allotment-offers | overgrown plot with a concession | 0, by definition (rent is 0 either way) | No real choice; nothing to close. |
| fridge-shelf-check | dated removals before undated | 158/200 | Example 1 already rules it out. Kept as tested wrong reading. |
| fridge-shelf-check | undated removals before dated | 190/200 | Examples 2 and 3 already rule it out. Kept as tested wrong reading. |
| fridge-shelf-check | same-day name order case-insensitive rather than ASCII | 0/200 | Accepted equivalence. Every item name is a capital followed by lower case, so the two orders agree. Checked over 2000 generated cases. |
| sitter-tokens | late-bonus cut-off anywhere from 22:01 to 22:09 | 0/200 (tried 22:01, 22:05, 22:09) | Accepted equivalence. Every generated time is on a 10-minute grid and no sit ends after 23:00. Over 2000 cases the late ends seen were only 22:00, 22:10, 22:20 ? 23:00. |
| tool-return-fees | member name order case-insensitive rather than ASCII | 0/200 | Accepted equivalence. Every member name is one capitalised word, so the two orders agree. Checked over 2000 cases. |
| chore-points | only the same person repeating a chore that day is ignored | 200/200 | Examples 1 and 2 already rule it out. Kept as tested wrong reading. |

The file-layout point (trailing newline, JSON indentation) was left alone as instructed.
