# Head-to-head study: why Skillforge's skills false-triggered more (exploratory diagnosis)

Study: `h2h-study-20261208b`, 32 tasks, 3 drafts per creator, executor claude-haiku-5.5. Everything below is **exploratory**: it was found by looking at the finished data, not tested in advance, and per-draft counts are small (12 look-alike requests per draft, 1 correctness run per draft). Treat it as hypotheses for the next study.

## 1. False triggers

### The two creators write descriptions in different shapes

| | Skillforge (96 drafts) | Anthropic (96 drafts) |
|---|---|---|
| Opening | always "Use this skill when the user wants …" (a situation/goal) | always a verb + deliverable: "Score a … regatta series … writing series.csv" |
| Names input and output files | input 73/96, output 70/96 | 96/96 both |
| "Not for …" clause | 83/96 | 0/96 |
| Lists sub-jobs after a colon | 47/96 | 0/96 |
| "Use whenever the task mentions/involves X, Y, Z" keyword list | 0/96 | 35/96 |
| Mean length | 52 words | 50 words |
| Drafts with zero false triggers | 27 | **39** |
| Mean false triggers per draft | 1.64 | 1.43 |

The gap is mostly that Anthropic more often produced a "tight" draft with no false triggers at all.

### What invited look-alikes (simple feature splits, false triggers per draft)

| Feature | With | Without |
|---|---|---|
| Anthropic: "mentions/involves …" keyword list | **2.40** (n=35) | **0.87** (n=61) |
| Skillforge: colon list of sub-jobs | 1.81 (n=47) | 1.47 (n=49) |
| Skillforge: "Not for …" clause | 1.54 (n=83) | 2.23 (n=13) |
| Skillforge: names input.json | 1.48 (n=73) | 2.13 (n=23) |
| Skillforge: names the output file | 1.50 (n=70) | 2.00 (n=26) |
| Skillforge: quoted example phrases | 1.09 (n=22) | 1.80 (n=74) |

Length had no relationship to false triggers (rank correlation 0.02). The common thread on both sides: **listing topic words or component activities widens the net; anchoring on the specific computation and its output file narrows it.**

### Big Skillforge losses: what happened

- **regatta-series (SF 14 vs A 4).** Skillforge: *"…scored from race officer sheets: low-point race scores, finishing places, DNF/OCS/DNS/DSQ/SCP codes, a discard, tie-breaks, a final series ranking, and race winners. Not for handicap/rating-corrected racing or non-sailing league tables."* Each sub-item became a hook: "Make the entry list for next season's series from the boats" (SF 3, A 0), "Should our club use two discards next year?" (SF 3, A 0), "Draft a protest form for the DSQ in race 3" (SF 1). The exclusion names a *different kind of racing*, not the actual neighbours (same sheet, different job). Anthropic: *"Score a one-design dinghy regatta series … from input.json, writing series.csv and race-winners.json."*
- **chore-points (8 vs 1).** Skillforge: *"…totalling points per housemate…, ranking housemates…"* loaded on "Count how many chores each housemate logged, ignoring points" and "Convert the chore log into a weekly grid". Exclusion: *"Not for splitting bills or scheduling/assigning chores"* — again far from the real look-alikes. Anthropic's short *"Score a shared house's weekly chore chart… write chore-points.csv"* loaded once.
- **fridge-shelf-check (9 vs 3).** *"Use this skill for the daily community fridge check…"* frames a whole *situation*, so "Summarise today's fridge contents for our social media post" (SF 3, A 0) and "Which items will go out of date in the next three days?" (SF 3, A 1) fit it.
- **price-match (8 vs 3)**, **cert-renewals (4 vs 0)**: same pattern, e.g. "Set up a calendar of certificate expiry dates" (SF 2, A 0).

### Skillforge wins: same mechanism in reverse

- **allotment-offers (6 vs 12):** one Anthropic draft scored 9/12 with *"Use whenever a task mentions input.json with plots and applicants, allotment lettings, waiting lists…"*; the other two scored 0 and 3. Every look-alike used the same input.json, so "mentions input.json with …" matched all of them.
- **fuel-log-economy (2 vs 8), clearance-markdowns (2 vs 6), cinema-showtimes (10 vs 15):** the losing Anthropic drafts all had keyword lists ("mentions a fuel log, fill-ups, pump stops, mileage…"); they caught "Convert my fuel log into a CSV" and "Write a short note to my fleet manager".
- **swim-heats (0 vs 4):** Skillforge's exclusion *"Not for scoring results, relays, or multi-event programmes"* named the real neighbours, and blocked "Plan the whole gala's order of events" (A 2) and kept all drafts at 0.

### Repeat offenders

The look-alikes that loaded are "same data, different job": plan next time ("Plan tomorrow's showtimes…", 6/6 drafts), write prose about it ("Write a one-paragraph summary for the area manager…", 6/6), reformat it, check it, or compute another statistic. Skillforge loaded more on prose/explain (33 vs 22) and data-check requests (13 vs 9); Anthropic more on reformat/list (36 vs 27). Only **16 of 83** Skillforge exclusions even loosely touch such neighbours; most exclude another domain ("general food-safety advice or recipes").

Draft-to-draft variation is large (allotment Anthropic: 0, 9, 3), so single-task gaps are fragile, and the prototype's 2/48 vs 9/48 fits within this noise.

## 2. Correctness misses

All misses were one run per draft, and in every case **the skill stated the right rule**; the executor did not follow it.

| Task / draft | What went wrong | Rule in the skill? |
|---|---|---|
| coupon-checkout SF-1, 2, 3 (and A-3) | Basket T7449 reused amount coupon EXTRA30, already redeemed by T1528; should be rejected `used` (total 15.14, they wrote 10.93) | Yes, all three: "if its code is in `redeemed` -> reject `used`" |
| coupon-checkout SF-2, SF-3 | Also 25% household discount floored on the department total (3.25) instead of per line (3.24) | Yes: "floor … per line" |
| regatta-series SF-2 | Arithmetic slip: Thistle net 23−7 written as 8, so ranked 4th instead of 5th | Yes |
| golf-stableford SF-3 | Three players on 15 points ordered by name only; countback on holes 7–9 skipped | Yes, with a tie example |

The Anthropic drafts that passed coupon-checkout (A-1, A-2) differ in **layout, not rules**: a separate "Setup" step at the top that says the redeemed set *"starts empty, persists across baskets"*, an instruction to note working per basket "especially the redeemed set", and a final checklist ("Confirm … the redeemed set was updated only by successful amount coupons"). Across all drafts, **76/96 Anthropic skills have a verification/accuracy section vs 28/96 Skillforge**. No draft's worked example (nor the ideal's) exercises a cross-basket "used" case. With 5 vs 1 misses, this is suggestive only.

## 3. Improvement ideas for Skillforge's author prompt

The rules live in `tools\copilot-skill-creator\prompts\author.md` (rule 2) and, for later tuning, `propose-description.md`. Rule 2 currently says *"state the user's goal, not a list of file operations"*, *"mention inputs or filenames only when they help"*, and *"add a short exclusion only if a neighbouring task is easily confused"*.

| Priority | Idea | Evidence | How to test |
|---|---|---|---|
| 1 | **Anchor on the one computation and its deliverable.** After "Use this skill when…", name the specific result (and output file when there is one); do not list sub-steps or topic words. | Sub-job colon lists 1.81 vs 1.47; keyword lists 2.40 vs 0.87 (Anthropic); regatta/chore cases | Fresh tasks; author with old vs new rule 2 (same seed set, 3+ drafts each); compare look-alike loads, guard recall |
| 2 | **Aim exclusions at same-data, different-job neighbours**: "Not for reformatting, summarising, checking or planning with the same data." | Real offenders are plan/summarise/reformat/check; 67 of 83 SF exclusions name other domains; swim-heats shows the right kind works | A/B the exclusion wording only; count loads on those four request types |
| 3 | **Change the silent self-check** from "a similar request just outside scope" to "the same input file, asked for a summary, a reformat, a check, or a plan". | Same as 2; the current check produces far-domain exclusions | Same study as 2, or fold into 1 |
| 4 | **Name the input/output files when the task writes files.** | SF names input 1.48 vs 2.13; output 1.50 vs 2.00 | Include in arm for idea 1; check it doesn't hurt recall on requests that don't name files |
| 5 | **Body: require a short "Before writing, check" list that re-tests the riskiest rules** (state carried between items, rounding place, tie-breaks), and a worked example that exercises a carried-state or tie case. | Coupon/golf misses with correct rules; verification section 76/96 vs 28/96 | Correctness needs repeats: 5+ executor runs per draft on the rule-heavy tasks (coupon, golf, regatta) to see past single-run noise |

Keep ideas 1–4 to description rules only, so a future study can tell whether descriptions alone close the false-trigger gap; test idea 5 separately on correctness.
