# Study batch 4: education and office

Seven tasks: two rule-stated, one hard, four example-driven. Everything is in `tasks-study-b4.mjs`; the ideal skills are in `ideal-skills-study/<id>/SKILL.md`.

Topic words claimed: invigilat, enrolment, elective, stationery, supply cupboard, print job, coursework, late-work, training credit, class register, pupil. (`printer` was dropped from the claim because batch 1's coupon-checkout brief already uses it.)

## Raw generator pass rates

How often `make.build` alone produced a case where every wrong reading changes some output (before `guarded` retries).

| Task | Style | Raw pass rate |
|---|---|---|
| enrolment-caps | rules | 0.039 |
| training-credits | rules | 0.165 |
| late-coursework | hard | 0.999 |
| print-quota | examples | 0.635 |
| stationery-issue | examples | 0.286 |
| invigilation-rota | examples | 0.962 |
| class-register | examples | 0.582 |

Measured over 1000 builds each, after the blind-check fixes. The lowest (enrolment-caps, about 1 in 26) still leaves 2000 attempts far from running out.

## enrolment-caps (rules)

Every rule is stated in the brief. Conventions and the wrong readings each guards against:

- **year-priority**: a higher year beats an earlier time. Wrong: priority by time only.
- **same-time-by-id**: same year and time go by student ID. Wrong: input order (the generator lists the planted pair against ID order).
- **waitlist-not-counted**: only enrolled places count toward maxCourses. Wrong: waiting-list places count too; a limit request still joins a full course's waiting list (added after the blind check).
- **duplicates-earliest**: only the earliest repeat counts. Wrong: repeats handled as requests too; the latest repeat counts.
- **row-order**: grouped by course code, then priority. Wrong: by student within a course; plain priority order.

Brief lint: duplicate repeats at the same time cannot happen (the brief says a student never makes two requests at the same time); "a course nobody asked for has 0 and 0" is stated so the fourth course has one reading; the brief's worked example covers the waiting-list/limit interplay.

## training-credits (rules)

- **repeat-once**: wrong: repeats add up.
- **online-limit**: wrong: no limit; an online mandatory course sits outside the limit (added after the blind check).
- **target-inclusive**: wrong: exactly target is short (target is always set to one person's credits).
- **mandatory-first**: wrong: short wins over mandatory-missing; enough credits is met without the mandatory course.
- **everyone-listed**: wrong: people with no completions left out (one person always has none).
- **row-order**: wrong: rows by name only.

Brief lint: stated that the mandatory course's own credits count; stated that exactly target is met; stated that teams with no staff do not appear.

## late-coursework (hard)

Fourteen stated conventions (pass-floor also tests the wrong reading late work whose mark the floor leaves unchanged shown as on time), each planted by one of twelve per-student plans (every pair of student and assignment gets one plan, so every case carries all of them): extensions-largest, extension-cap (7), medical-uncapped, cut-before-largest, deadline-inclusive, latest-on-time-counts, earliest-late-fallback, five-days-accepted, pass-floor, pass-floor-inclusive, zero-floor, rejected-zero, missing-listed, totals-order. The penalty is 5 marks per day late. The handbook paragraph (word counts, moderation, upload method) is the distractor.

Brief lint: "cut each one first, then use the largest" is stated outright because "largest then cut" otherwise reads equally well; "exactly at the passMark keeps it" and "exactly 5 days late is accepted" are spelled out.

## print-quota (examples)

Hidden rules and the plausible wrong reading each one rules out:

| Rule | Wrong reading | Example that contradicts it |
|---|---|---|
| copies multiply pages | copies ignored | Ex1 ravi 15×3 = 45 |
| colour counts double | colour counted once | Ex1 tom 6 colour = 12 |
| failed jobs skipped | failed jobs counted | Ex1 tom's failed 9 pages |
| only pages over the allowance are charged | all pages charged once over | Ex1 ravi 75, not 225 |
| pages descending, ties by user ASCII | input order; by user only; ties by first job; by charge then user | Ex2 ben/kai 30 (kai's job is listed first); Ex3 ash/cora 18 |

Lint list and fixes:
- Ex2 originally had ben's job before kai's, so "ties in order of first job" matched too. Moved kai's colour job ahead of ben's.
- Checked that charge per page and allowance differ across examples so "charge = pages × cents" and "flat fee" cannot fit.

## stationery-issue (examples)

| Rule | Wrong reading | Example that contradicts it |
|---|---|---|
| a person's repeats are combined, served at their earliest request | latest replaces; each served separately; combined but served at the latest | Ex1 amy 4+3 = 7, issued 7 before liv |
| partial fill | all or nothing | Ex1 liv 5 → 3 |
| served in arrival sequence | largest ask first | Ex2 glue sticks: tom 2, dan 2, bea 1; folders eva 3 before cal 4 |
| zero rows kept | rows with 0 dropped | Ex2 bea 1 → 0 |
| rows grouped by item in stock-list order, then serving order | ungrouped; items ASCII; items by first request; people ASCII; most issued first | Ex2 glue sticks before folders although eva's folders came first; Ex1 sticky notes raj 2 before liv 3 |

Lint list and fixes:
- Ex2 reordered (eva folders first, then the glue sticks) to rule out "items in order of earliest request" and "largest ask first".
- Added liv's 3 sticky notes to Ex1 so "within an item, most issued first" is contradicted (raj 2 then liv 3).

## invigilation-rota (examples)

| Rule | Wrong reading | Example that contradicts it |
|---|---|---|
| one invigilator per started 30 candidates | one per full 30 (at least one); one more for every 30 | Ex1 English 30 → 1, Chemistry 31 → 2 |
| exams by start time | input order; by name | Ex1 English 09:00 first |
| same start by exam name ASCII | input order; fewer candidates first; more candidates first | Ex2 Biology(45) before Physics(20); Ex3 French(25) before Music(60) |
| rota continues and wraps | restarts for each exam | Ex1 Art gets Ollie, not Hana; Ex3 Music gets Pablo, then wraps to Lucia |
| every teacher counted, staff-list order | zero-duty dropped; name order | Ex1 Kemi and Bruno with 0 |

Lint list and fixes:
- Ex2 and Ex3 ties were changed so that one tie has the larger exam first by name and the other the smaller, which removes both "by size" readings.
- The generator plants two tie pairs the same way and lists the ASCII-later exam first; staff count is the total needed plus 1–2, so zero-duty teachers always exist.

## class-register (examples)

| Rule | Wrong reading | Example that contradicts it |
|---|---|---|
| L counts as present | only P present | Ex1 Ada LLPAAP → 4 present |
| E is neither present nor absent | E absent; E present | Ex2 Beth PELEP → 3 present, 0 absent |
| E inside a run is transparent | E breaks the run; E adds to it | Ex2 Ivan AEAAP → 3; Ex3 Nell PAAAEP → 3 |
| alert at longest run ≥ 3 | from 4; on 3 absences in total | Ex1 Maya (run 3) alerted, Leo (3 absences, run 1) not; Ex3 Gia (4 absences, run 2) not |
| alerts by run descending, then name | by name; register order; by number of absences | Ex2 Zara before Ivan; Ex3 Nell before Tom (Tom has 5 absences) |

Lint list and fixes:
- Ex3 first had Tom with fewer absences than Nell, so "alerts by absences" matched; changed to Tom AAAPAA (5 absences, run 3) and Nell PAAAEP (3, run 3) and added that wrong reading.
- Gia changed to AEAPAA (4 absences, run 2) to rule out "alert on 4 or more absences".
- The generator now picks from fixed seven-day patterns per role (run 3 with five absences, run 3 through an E, run 4, four absences in short runs, mostly present), with no "EE" anywhere, so the transparent-E reading is the only one that fits.

## Blind-check ambiguities (second pass)

Each reading the blind reader had to choose was coded as a temporary wrong reading and run against 200 hidden cases (`hidden-0..199`) and the worked examples. File layout and CSV quoting were left out, as instructed.

| Task | Other reading | Hidden cases changed | Outcome |
|---|---|---|---|
| enrolment-caps | a `limit` request still joins a full course's waiting list | 56/200 | Closed: brief now says it does not join the waiting list, even when the course is full; kept as a tested wrong reading. |
| training-credits | an online mandatory course is exempt from onlineLimit | 110/200 | Closed: brief now says its credits are online credits under onlineLimit; kept as a tested wrong reading. |
| late-coursework | late work whose mark the pass-mark floor leaves unchanged is shown as on time | 200/200 | Closed: brief now says accepted work after the deadline is always late with its days late; kept as a tested wrong reading. |
| late-coursework | missing work never counts as passed when passMark is 0 | 0/200 | Accepted equivalence: the generator only uses passMark 40, 45 or 50. |
| print-quota | rows by charge, then user | 148/200 | Already contradicted by Ex2 (zoe 50, ben 30 and kai 30 all charge 0, but zoe is listed first); now a tested wrong reading. |
| print-quota | a user whose jobs all failed is left out | 0/200 | Accepted equivalence: the generator gives every user at least one printed job. |
| stationery-issue | items nobody asked for get a row | 0/200 | Already contradicted by Ex3 (scissors); accepted, because the generator always has every stocked item requested. |
| invigilation-rota | the teacher with the fewest duties so far (ties by staff order) instead of in turn down the list | 0/200 | Accepted equivalence: the two are the same rule whenever no one is skipped. |
| invigilation-rota | skip a teacher already busy at the same start time | 0/200 | Accepted equivalence: the generator's staff list is always longer than the total needed, so the rota never wraps and no teacher gets two duties. |
| class-register | equal runs ordered by fewer total absences instead of by name | 0/200 | Accepted equivalence: in the generator the only run-3 tie is between the ASCII-earlier pupil (3 or 4 absences) and the ASCII-later pupil (5 absences), so both orders agree; the run-4 pupil is never tied. |

## Second readings not fully closed

- class-register: an E at the very start or end of a run (e.g. "EAAA") is treated the same as one inside it; no example shows that, and the generator never plants one next to a run's edge, so it never matters for marking.
- The accepted equivalences in the table above.