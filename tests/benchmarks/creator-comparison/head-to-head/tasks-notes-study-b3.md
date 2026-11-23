# Study batch 3: sports and leisure

Builder notes for `tasks-study-b3.mjs` (see BUILDING-TASKS.md).

## Tasks

| id | style | family | rules | outputs |
|---|---|---|---|---|
| golf-stableford | rules | handicap points | 4 | stableford.csv |
| cinema-showtimes | rules | timetables & listings | 4 | listings.csv, clashes.json |
| regatta-series | hard | series scoring | 12 | series.csv, race-winners.json |
| bouldering-scorecard | examples | attempt logs | 4 | standings.csv |
| swim-heats | examples | seeding & draws | 5 | heats.csv |
| angling-match | examples | weigh-ins | 5 | match-results.csv |
| road-race-results | examples | race timing | 5 | race-results.csv |

Claimed topic words: golf, stableford, regatta, dinghy, boulder, swimm, angler, angling, road race, wave start, cinema, showtime. I left out `marathon` because it already appears in an earlier trigger request.

## Rules and their wrong readings

- **golf-stableford:**
  - a hole whose index equals the handicap gets the stroke (wrong: only indexes below);
  - a handicap above 9 gets a second stroke on index ≤ handicap − 9 (wrong: never more than one stroke);
  - a hole never scores below 0 (wrong: negative points);
  - equal totals go to holes 7–9, then hole 9, then name (wrong: name only; countback on holes 1–3 and hole 1).
- **cinema-showtimes:**
  - the end time rounds up to a multiple of 5, and exact multiples stay as they are (wrong: nearest 5; always bump to the next one; no rounding);
  - a start exactly cleanMinutes after the previous end is fine (wrong: it clashes);
  - a clashing show is removed and does not block the next one (wrong: it still blocks);
  - rows go by start, then screen as a number (wrong: screen as text; by screen, then start).
  - I dropped a "gap measured from the unrounded end" reading: with starts on multiples of 5 it can never change an output.
- **regatta-series** has 12 conventions. Each one's wrong reading:
  - no move-up behind a DSQ;
  - starters are only the finishers, or DSQ boats are not starters;
  - DNF/OCS score entries + 1;
  - DNS or absent boats scored like DNF;
  - DSQ scores starters + 1;
  - the SCP penalty is not capped;
  - the discard only comes after more than four races;
  - a DSQ can be discarded;
  - the earlier of two equal worst scores is discarded;
  - equal nets go straight to the race-by-race check;
  - the race-by-race check runs from race 1 forwards;
  - the race winner is the first boat across the line.
  - The brief also carries distractor paragraphs (one design, entry deadline, protest hearings).
- **bouldering-scorecard** (examples):
  - a problem topped twice counts once (wrong: every top counts; contradicted by Ex 1, Lena's Roof);
  - attempts = tries up to and including the first top, on topped problems only:
    - every logged try: contradicted by Ex 1–3;
    - tries after the top as well: Ex 1, 3;
    - falls only: Ex 1–3;
  - climbers without a top are listed as 0,0 (wrong: left out; Ex 1, 3);
  - order: tops desc, attempts asc, then name:
    - name only: Ex 3;
    - first-seen order: Ex 1, 3;
    - who topped sooner: Ex 1;
    - fewer tries on the first problem topped: Ex 1 (added after the blind check).
- **swim-heats** (examples):
  - lanes centre-out, right first (3, 4, 2, 5, 1, 6):
    - lane 1 upward: Ex 1–3;
    - left first: Ex 1–3;
    - mirrored: Ex 1–3;
  - the fastest fill the final heat and heat 1 is short:
    - fastest in heat 1: Ex 1–3;
    - fill from the slowest so the final heat is short: Ex 1–3;
  - NT swimmers are seeded slowest (wrong: left out; Ex 2, 3);
  - equal times and NT swimmers go by full name:
    - input order: Ex 2, 3;
    - reverse input order: Ex 3;
    - surname: Ex 2, 3;
  - rows go by heat, then lane (wrong: heat, then seed; Ex 1–3).
- **angling-match** (examples):
  - a fish exactly at minLength counts (wrong: exclusive; Ex 1–3);
  - the weight is the three heaviest legal fish:
    - all legal fish: Ex 1, 3;
    - the earliest three: Ex 3;
    - the three longest: Ex 1 (added after the blind check);
  - the fish column counts only fish that made the weight (wrong: all legal fish; Ex 1, 3);
  - anglers with nothing legal are left out (wrong: listed with zero; Ex 1, 3);
  - heaviest weight first, whatever the fish count (wrong: more fish first, then weight; Ex 3, added after the blind check);
  - equal weights go to the bigger single fish, then name:
    - name: Ex 2;
    - weigh-in order: Ex 2.
- **road-race-results** (examples):
  - minutes run from the runner's own wave start (wrong: from the earliest wave; Ex 1–3);
  - rows go by minutes (wrong: by finish clock; Ex 1–3);
  - competition places 1, 1, 1, 4:
    - dense 1, 1, 1, 2: Ex 2, 3;
    - never shared: Ex 2, 3;
  - ties and DNFs go by bib number:
    - input order: Ex 2, 3;
    - name: Ex 2, 3;
  - DNFs are listed last with blank minutes (wrong: left out; Ex 1, 2).
  - Ex 2 also orders bibs 64, 88, 105, which rules out comparing bibs as text.

## Brief lint (example tasks) and fixes

- **swim-heats:**
  - In Ex 3, the tied 37s and the NT swimmers were already in name order in the input. I reordered them so input order, reverse order and name order all differ, and added the reverse-input wrong reading.
  - A swimmer named "Baker" hit the `bake` topic word. I renamed him Boyd.
  - The examples only show short heats of 3 or 4. A model that knows the real-gala rule "never fewer than 3 in a heat" would move a swimmer across when only 2 are left over. So hidden cases now leave 3 to lanes − 1 swimmers for heat 1, and that rule never bites.
- **angling-match:** at first no example had equal weights, so neither tie reading was contradicted. Ex 2 now has Nell Sutton and Glen Rudd level on 1600. Nell has the bigger fish but comes later by name, and Glen was weighed first, so both wrong orders fail.
- **bouldering-scorecard:**
  - checked that every tie group is out of input order (Ex 1: Tomas is seen before Bea; Ex 3: Ines before Felix);
  - checked that "fewer attempts" is shown against name order (Ex 3: Ruben 1 beats Mira 2, against alphabetical order).
- **road-race-results:**
  - checked that no example lists runners in final order;
  - the DNFs in Ex 2 are listed against bib order (71 before 15).
- **Intro words:** all four intros avoid `INTRO_RULE_WORDS`, which the batch test checks.

## Freshness

`tasks-freshness.mjs --batch 3`:
- duplicateCheck passed and fingerprintClashes is 0;
- topicHits and ownTopicElsewhere are empty;
- the highest sharedPhrases are 0.136 (swim near miss), 0.125 (road-race near miss), 0.107 (golf near miss) and 0.100 (bouldering near miss).

The cinema near miss first scored 0.263 against b4's print-quota near miss ("Using the … in input.json, count how many … and save the counts as …"). I reworded it.

## Raw generator pass rates

These are the share of raw draws in which every wrong reading changes an output (400 draws each). All cases are wrapped in `guarded`, and all 50 mutation seeds pass.

| task | raw | main misses |
|---|---|---|
| golf-stableford | 94/400 (24%) | countback on holes 1–3, name-only ties |
| cinema-showtimes | 186/400 (47%) | always-bump and nearest-5 rounding |
| regatta-series | 128/400 (32%) | equal nets straight to final race |
| bouldering-scorecard | 35/400 (9%) | tie orders (a planted tie now carries them) |
| swim-heats | 335/400 (84%) | tie readings |
| angling-match | 106/400 (27%) | tie readings |
| road-race-results | 213/400 (53%) | tie order, dense places |

## Second readings not fully closed

- **angling-match:** equal weights with an equal biggest fish go by name. No example shows this, and hidden cases rarely hit it, because the built-in tie always has different biggest fish.
- **bouldering-scorecard:** "who topped sooner" and "fewer tries on the first problem topped" are each ruled out only by Ex 1.

## Blind check follow-up

The blind reader matched the key on 200 of 200 cases for every task. For each flagged choice, I coded the other reading as a temporary wrong reading and ran it against 200 hidden cases.

| task | flagged reading | hidden cases changed | outcome |
|---|---|---|---|
| angling-match | the three **longest** fish count | 200/200 | Closed. In Ex 1, Josie's 30 cm fish is now 560 g, so her three heaviest (1780) differ from her three longest (1700). Kept as a tested wrong reading. The generator gives one angler a fourth fish that is the longest but the lightest. |
| angling-match | rank by **number of fish** first, then weight | 200/200 | Closed. In Ex 3, Ian's 25 cm fish is now 640 g, so Ian (2 fish, 820 g) beats Pat (3 fish, 780 g). Kept as a tested wrong reading. The generator plants a two-fish angler who outweighs the tied pair. |
| bouldering-scorecard | equal rows by fewer tries on the **first problem topped** (instead of name) | 43/200 | Closed. Ex 1 was reordered so Bea's first top takes 2 tries and Lena's takes 1, yet Bea still comes first by name. Kept as a tested wrong reading. The generator now plants a tie where name order disagrees with first-seen, topped-sooner and first-top tries. That raised the raw rate from 0.5% to 9%. |
| bouldering-scorecard | case-sensitive ASCII vs locale order for names | not coded | Accepted equivalence. Every climber name is a single capitalised ASCII word, so the two orders agree. |
| regatta-series | race winner when the 1st-placed boat took a scoring penalty (nobody scores 1) | 0/200 | Accepted equivalence. The generator always puts the SCP on the last of at least 4 finishers, so the 1st-placed boat always scores 1 point. |
| swim-heats | slowest heat of 1–2 swimmers (gala rule "at least 3 in a heat") | 0/200 | Accepted equivalence. The generator leaves 3 to lanes − 1 swimmers for heat 1, so that case never arises. |

After the changes:
- **Batch tests:** all 137 pass.
- **Freshness:** passes unchanged (highest sharedPhrases 0.136).
