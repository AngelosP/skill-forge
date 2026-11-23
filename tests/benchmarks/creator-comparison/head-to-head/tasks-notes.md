# Head-to-head task bank — prototype notes

Three fresh tasks built to prove the method before writing the full ~60. Everything here is offline: no model sessions were run.

| Task | Family | Output files | Conventions that matter |
| --- | --- | --- | --- |
| `api-throttle-audit` | logs & event streams | `throttle-report.csv`, `refused.json` | same-second order (log order, not ID); window boundary (exactly `windowSeconds` earlier has dropped out); refused requests don't count; unlisted clients use `defaultPlan`; percent rounded half up; rows by refused desc then client |
| `bakeoff-scores` | scoring & ranking | `scoreboard.csv`, `podium.json` | trim only one copy of top/bottom; average rounded once, half up; rank on rounded score; competition ranking (1, 2, 2, 4); ties listed by entry name; late entries unranked and last |
| `tile-order` | geometry & units | `tiles-by-room.csv`, `tile-order.json` | waste added before rounding; tiles rounded per room; boxes rounded once for the job; area to 2 decimals half up; rows by exact area desc then name |

## How "every convention matters in every case" is guaranteed

Each case generator plants one edge case per convention (for example, two same-second requests whose log order is the reverse of their ID order, an average ending in exactly .5 with an even whole part, two rooms with the same rounded area but different exact areas). As a safety net, the generator only releases a case once every wrong reading changes at least one output file. In 200 draws per task, the planted cases needed no retry for the throttle and bake-off tasks and one retry in about 1% of draws for the tile task.

## Brief lint

Every place a careful reader could take two readings, and how the brief settles it.

### api-throttle-audit

| Two readings | Fix in the brief |
| --- | --- |
| Is the window `[t − W, t]` or `(t − W, t]`? | "strictly greater than t minus windowSeconds", plus "a request exactly windowSeconds before t no longer counts" and a worked example at exactly 60 s. |
| Do earlier requests in the *same* second count? | "Requests replayed earlier at the same second t count." |
| Same-second order: log order or ID order? | "replayed in the order they appear in the log; do not sort them by ID". (First draft said "do not reorder", which also tripped the topic-word check for an excluded study.) |
| Do refused requests use up the limit? | "Refused requests never count toward later decisions", repeated in the example. |
| Clients missing from `clients`: unlimited, skipped or default? | "A client that is not listed in clients is on defaultPlan." |
| Is "limit" the maximum accepted, or the point where refusals start? | "If the count is below the client's limit the request is accepted, otherwise it is refused." |
| Which plan name to report for an unlisted client? | "plan is the plan the client was on." |
| Percent: half up, half even, truncated? Written as `13` or `13%`? | "rounded to a whole number, with exact halves rounded up (12.5 becomes 13, 37.5 becomes 38), written as a plain number without a % sign." |
| Report clients that are listed but sent nothing? | "one row per client that has at least one request (clients listed in clients without requests are left out)". |
| Order of IDs in `refused.json`; empty case | "in replay order (an empty array if none)". |

### bakeoff-scores

| Two readings | Fix in the brief |
| --- | --- |
| With two equal top scores, drop one or both? | "set aside only one of them", plus an example with two 91s. |
| Round half up or half to even; round once or at several steps? | "exact halves rounded up (80.5 becomes 81, 80.25 becomes 80). This is the only rounding." |
| Rank on the rounded or unrounded score? | "Entries with the same rounded score share a rank even if their unrounded averages differ." |
| After a tie: 1, 2, 2, 3 or 1, 2, 2, 4? | "the next rank skips the shared places (… ranks 1, 2, 2, 4)". |
| Listing order within a tie | "entries sharing a rank go in ascending ASCII order of entry name". |
| Late entries: dropped, penalised, or ranked? | "still get a score, but they are not ranked and win no podium place", listed last with an empty rank cell. |
| Podium when ranks are shared | Keys are fixed; "An array is empty when no entry holds that rank (for example, bronze is empty when two entries share rank 2)." |
| What goes in the baker and score columns | Added: "baker is copied from the entry and score is its rounded score". |

### tile-order

| Two readings | Fix in the brief |
| --- | --- |
| Count tiles by area, or by laying out rows and columns of tiles? | Added: "count by area only; ignore tile orientation and how tiles would be laid out". |
| Add waste to the area or to the rounded tile count? | "The waste allowance is applied to the area before dividing, not to the tile count afterwards", plus a worked example. |
| Round per room or from the total area? | "Each room is tiled on its own, because offcuts are never carried into another room". |
| Round boxes per room or once? | "Boxes are bought for the whole job at once: add up the tiles of all rooms, then round up". |
| Does a whole result still round up? | "a result that is already a whole number stays as it is". |
| Area rounding mode | "exact halves rounded up (8,005,000 mm² is 8.01)". |
| Sort on exact or displayed area? | "Sort the rows by exact area in mm²; rooms with exactly the same area go in ascending ASCII order". |
| What the tiles column and the JSON keys mean; cost units | "tiles is that room's tile count"; spare_tiles and cost defined, with "412.5 for 41250 cents". |

## Requests and near misses

The case request names only `input.json` and the two output files; a test checks that it contains no digits or rule words (round, sort, half, percent, window, rank, waste, box). Each task stores two near misses as data: one that uses the same `input.json` for a different job, and one general question about the topic.

## Freshness

`tasks-freshness.mjs` compares the new briefs, requests, near misses and cases against every earlier study it can rebuild offline: the 12 delivery tasks (brief plus 4 cases each), the creator-comparison and follow-up briefs, all trigger-study briefs and requests, and the creator-validation seating cases (178 prior rows). Result: the creator-validation duplicate check passes, no input or answer fingerprint clashes across 50 cases per task, the most wording any new text shares with any earlier one is under 4% of its 4-word phrases, and no excluded-topic words appear.

## Reusing the delivery harness

- Case maker, prompt template and checker are reused unchanged.
- The delivery pack is hard-wired to the delivery task list, so `tasks-pack.mjs` repeats its record and attestation steps for these tasks. Writing the private pack folder is left to the runner. For the full study it would be cleaner to make the delivery pack take a task list as a parameter.

## Round 2: harder and example-driven tasks

Round 1 tasks worked as tasks, but both creators' first drafts also scored 6/6, because a listed rule can simply be copied into a skill. Round 2 adds four tasks where creator quality should matter more. `TASKS` now holds all seven, in the order rules, hard, examples. `RULE_TASKS`, `HARD_TASKS` and `EXAMPLE_TASKS` are also exported, and each task has a `style` field (`rules`, `hard` or `examples`). The using agent cannot run commands, so every ideal skill is now instructions-only: it gives hand-calculation steps and tells the agent not to leave scratch files.

| Task | Style | Family | Output files | Rules | Wrong readings tested |
| --- | --- | --- | --- | --- | --- |
| `warranty-claims` | hard | validation reports | `claims-report.csv`, `claim-summary.json` | 14 | 18 |
| `parcel-lockers` | hard | state machines | `locker-log.csv`, `locker-summary.json` | 12 | 14 |
| `org-outline` | examples | trees & dependency graphs | `org-outline.csv`, `org-summary.json` | 6 (unstated) | 9 |
| `bird-tally` | examples | record merge & dedupe | `site-species.csv`, `site-totals.json` | 6 (unstated) | 9 |

### How the hard rules interact

- **warranty-claims**:
  - Refurbished units get half coverage, rounded down, and never earn the 180-day registration bonus. They do still earn the longer accident limit, which is an exception to that exception.
  - The deductible applies only after day 365. It is taken from the amount after the price cap, and its result decides "below-deductible".
  - Only claims that survive the earlier checks enter the per-serial lifetime limit. Their order depends on filing day, then claim ID, and the crossing claim is paid partially.
  - Each rejected claim gets the first applicable reason from a fixed priority list.
  - Rows are sorted by the computed payout.
- **parcel-lockers**:
  - Allocation (smallest fitting size, then lowest number compared as a number) feeds the counter queue.
  - The queue is oldest-first, but a parcel that can't fit is skipped instead of blocking the ones behind it.
  - A moved parcel's hold clock restarts on the day it is moved.
  - Returns happen at the start of a day even when no events are logged and are followed by counter moves.
  - Within one moment: pickups, then moves, then drops, each group in ID order.
  - The history ends at the last event day.

### Brief lint (hard tasks)

| Task | Two readings | Fix in the brief |
| --- | --- | --- |
| warranty-claims | Halving odd coverage: round up or down? | "the extra half day is dropped" |
| | Is registration on day 30 in time? | "registering on day 30 after purchase still counts" |
| | Do refurbished units get the 180 days? Does their registration change the accident limit? | Both answered separately and explicitly. |
| | Is a claim on the last covered day, or on the accident-limit day, in time? | "no more than", plus "a claim filed on the last covered day is in time" |
| | Deductible before or after the price cap? On the quote or on the price? | "15% of the product's price ... subtracted from the amount after it has been cut down to the price" |
| | Deductible at exactly 365 days? | "A claim filed exactly 365 days after purchase carries no deductible." |
| | Deductible rounding | "rounded to a whole cent with exact half cents rounded up" |
| | Deductible equal to the amount: approve 0 or reject? | "equal to or larger than ... rejected" |
| | Lifetime limit order: file order, claim ID or filing day? | "in order of filing day, with claims filed on the same day in ascending ASCII order of claim ID" |
| | Does a rejected claim use up the limit? Is the crossing claim paid partially or rejected? | "Rejected claims use up nothing"; the crossing claim "is paid exactly what is left and is partial" |
| | Several reasons apply | "exactly one reason: the first of ... that applies" |
| | Payout and paid formats; summary key order | Two decimals in the CSV, a JSON number of dollars with an example, and the five reason keys "in that order, zero included". |
| parcel-lockers | "Smallest locker": by size or by number? Number compared as text or as a number? | "smallest size of free locker it fits, and among free lockers of that size the one with the lowest number (L-9 comes before L-10)" |
| | Same-moment order of pickups and drops, and within each group | "first all of that moment's pickups, in ascending ASCII order of parcel ID, then any moves from the counter, then that moment's drops" |
| | Does a large waiting parcel block smaller ones? | "stays at the counter and the next one is considered, so a large parcel never holds up a smaller one" |
| | Hold window: inclusive or exclusive? Returned when? | "can be collected until the end of day d + holdDays ... returned at the start of day d + holdDays + 1", plus a worked example |
| | Returns on days with no events | "Returns happen on their day whether or not the log has any events that day" |
| | A moved parcel's clock | "d is the day it was moved into a locker, not the day it was dropped off" |
| | Is the counter ever returned? | "a parcel at the counter is never sent back, however long it waits" |
| | When does history stop? | "ends at the end of the last day that has an event in the log; returns that would fall due later are not made" |
| | Row order; returned order on the same day; counter_peak timing | Each stated; counter_peak is "checked after each moment has been handled". |
| | Log order vs time order | "The log is in the order the terminal uploaded it, which is not time order." |

### Example-driven tasks: coverage

The brief gives a short domain description and three worked examples, and does not state the rules. The examples' outputs are produced by the task's own answer key, so the brief cannot drift from the key. A test proves that every wrong reading changes at least one example's output, and another test checks that the description shows every example's exact files and that the intro uses no rule words.

| Task | Wrong reading | Contradicted by example |
| --- | --- | --- |
| org-outline | level by level instead of depth-first | 1, 2 |
| | siblings in input order / by ID / ignoring case | 1-3 / 2-3 / 3 (LeAnn before Leah) |
| | levels from 0 | 1-3 |
| | all_reports includes the person | 1-3 |
| | person with an unknown manager dropped | 2 |
| | widest: only the first / sorted by name | 1-2 / 2 |
| bird-tally | case-sensitive matching / inner spaces not collapsed | 1-3 / 1 |
| | first spelling shown | 1-3 |
| | highest line on one sheet instead of the sum | 1 |
| | sheets added together instead of the highest | 1, 3 |
| | zero rows kept | 1, 3 |
| | species alphabetical / ties in first-seen order / sites in input order | 1-3 / 2 / 2 |

### Answer-key ambiguity worries (example-driven tasks)

- The examples only rule out the wrong readings I thought of. An agent could find a third reading that fits all three examples but differs on hidden cases. One example: depth-first versus "managers first, then individual contributors", which no example separates if every top person has a team.
- Hidden cases go beyond the examples:
  - They go deeper (level 4) and use other mixed-case name pairs (DeShawn/Deb, JoAnne/Joan, McKay/Mcbride). The examples show only LeAnn/Leah.
  - In bird-tally, hidden spellings are limited to the variants the examples show: lower case, upper case, a doubled inner space and a trailing space.
- In bird-tally, it is unclear whether "highest" is per sheet or per observer. I avoided this by stating that no volunteer hands in two sheets for the same site.
- In org-outline, the brief says names are "case-sensitive", which is a mild hint towards ASCII order. I kept it because without it the uniqueness of names is unclear.
- Recommendation: before using these, repeat the blind independent answer-key check from round 1, with the writer seeing only the brief.

### Probing and freshness

- Raw hit rates (a generated case on which every wrong reading changes the answer) before the guard retries: warranty-claims 300/300, parcel-lockers about 25%, org-outline about 48%, bird-tally about 46%.
- Every wrong reading fails all 50 mutation seeds for all seven tasks.
- One case of each hard task was checked by hand.
- Freshness covers all seven tasks against 178 prior rows. Results:
  - The duplicate check passes.
  - No fingerprint clashes in 350 cases.
  - The most wording any new text shares with an earlier one is under 4%.
  - No excluded topic words appear. The round-1 topic words (throttling, bake-off, tiles) are also banned from the new briefs.
- The pack pin now also covers `tasks-common.mjs`, `tasks-hard.mjs` and `tasks-examples.mjs`.

## Round 3: pilot example-driven tasks (never in the final study)

Six example-driven tasks for measuring how often a creator writes a flawed draft. They live in `tasks-pilot.mjs`, which exports `PILOT_TASKS` (also exported as `TASKS`), and every task is marked `split: 'pilot'` and `style: 'examples'`. `tasks.mjs` still exports only the 7 main tasks, so the pilots cannot leak into the study. To run them, point the runner at the pilot module, for example `--tasks-module tests/benchmarks/creator-comparison/head-to-head/tasks-pilot.mjs --tasks naming-poll,car-park-fees` with `--ideal-skills tests/benchmarks/creator-comparison/head-to-head/ideal-skills-pilot`.

Each brief is a short goal followed by three worked examples. The examples are the only place the rules appear, and the arithmetic is deliberately small.

| Task (family) | Hidden rules | Wrong readings that are tested |
| --- | --- | --- |
| naming-poll (votes) | a member's last ballot counts; a write-in last ballot is one spoiled vote; every option is listed, zeros included; most votes first, with ties in options-list order | first ballot; every ballot; fall back to an earlier valid ballot; count spoiled ballots; omit zeros; alphabetical ties; ties by which option reached the count first |
| car-park-fees (pricing) | up to 15 minutes is free (15 included); longer stays pay for every minute; $3 per started hour; a $12 cap | free stays under 15 only; deduct the free 15; completed hours; nearest hour; no cap |
| plant-watering (due dates) | due when days since watering are at least the interval; overdue = since − interval; never-watered plants come first by name with an empty cell; most overdue first, ties by name | strictly more than; overdue = days since; skip never-watered plants; put them last; order them by interval in either direction; ascending; ties in input order |
| hashtag-trends (text tags) | once per post; case-insensitive, shown in lower case; listed only if in at least 2 posts; most posts first, ties alphabetical | every mention; case-sensitive; first-seen spelling; threshold 1; threshold 3; ties first-seen |
| room-requests (bookings) | first received wins; back-to-back is fine; declined requests block nothing; schedule by room then start; declined refs in received order | earlier start wins; touching clashes; declined requests block; schedule in received order; schedule by start time; declined refs by number |
| weather-stations (sensors) | nulls are skipped; a later report of the same hour replaces the earlier one; silent stations are listed last with empty values and 0; highest high first, ties by name | nulls as 0; keep the first report; keep both; omit silent stations; order by name; ties first-seen; ties by low |

### Lint findings and fixes

- **naming-poll ties:** "ties in list order" could also be read as "the option that reached the count first". In Example 2, Fern now reaches 2 votes first while Ridge is listed first, which separates the two readings. Example 1 has a tie that also rules out alphabetical order.
- **plant-watering never-watered order:** with only one never-watered plant, ordering by interval was indistinguishable from ordering by name. Example 2 now has three never-watered plants (Rose every 10 days, Begonia every 5, Orchid every 2), which rules out ordering by interval in both directions.
- **weather-stations ties:** an earlier Example 3 could not tell "ties by name" from "ties by lower low". Curlew (6/1) and Teal (6/2) now settle it.
- **room-requests schedule:** with a single room, "room then start" and "start across all rooms" looked the same. The examples now interleave rooms.
- **Field names:** `lastWatered` contains the word "last". The intro rule-word lint ignores camelCase input keys, and the brief wording was changed to "the day number of its previous watering".

### Checks

- **Mutation:** every wrong reading contradicts at least one worked example and fails all 50 test seeds (`tasks-pilot.test.mjs`). The generators retry until every wrong reading changes the answer, with up to 2000 attempts.
- **Self-tests:** the task's own answer passes; a one-digit change fails; a missing or extra file fails; the request names no rules.
- **Freshness:** checked against every earlier study plus the 7 main tasks. No duplicates, no fingerprint clashes in 300 cases, and no reused topics. The first run caught a "bakery" example tag (matching the banned word "bake"), now "bagels". Shared wording peaked at 0.221 against bird-tally because of common boilerplate. After rewording, and treating the shared "worked examples" closing sentence as template text, the highest overlap is 0.056.
- **Ideal skills:** in `ideal-skills-pilot/<id>/SKILL.md`. They are instructions only and state each rule outright.

### Remaining ambiguity risks

- naming-poll: a reader might fuzzy-match a write-in to an option. The generated write-ins are unrelated place names, so this should not arise.
- car-park-fees: the cap could be read as "at most 4 hours charged". It gives the same answers.
- weather-stations: hidden cases never contain a null that repeats an hour that already has a reading, so the question of whether such a null erases the value never arises.
- hashtag-trends: hidden cases use only the case variants and repeat patterns shown in the examples. Punctuation attached to tags is never generated.

### Round 3 follow-up: open readings flagged by the blind key

- **car-park-fees row order:** every example listed the cars in plate order, so "keep input order" and "sort by plate" both fit. Example 2 now lists CD-637, CD-410, CD-522, and the output keeps that order. A fifth convention, `input-order`, adds a mutation check for "rows sorted by plate".
- **plant-watering row order:** "sort by plant name" fitted every example. In Example 1, Mint is now 3 days overdue and Basil 1, so the output (Mint, Basil, Fern) is not in name order. The tie case moves to Example 3 (Daisy and Palm, both 11). A new mutation check covers "plant name order only".
- **Not changed, because the hidden cases never exercise them:**
  - naming-poll: every choice is either an exact option or an unrelated write-in. No option ever differs only in capitals or spacing.
  - hashtag-trends: tags come from a fixed lower-case a–z list. Only the capitalisation is varied.
  - weather-stations: blank readings go only to the silent station, or to hour 23 of a live station, which has no other report for that hour. A blank never follows a real reading for the same hour.
