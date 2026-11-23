# Head-to-head study results: NOT WORSE

**Skillforge's first drafts were not worse than Anthropic's skill-creator first drafts in Copilot, but they were not better either.** The study's main question was whether Skillforge's skills load less often for look-alike jobs. They did not: on average they loaded slightly *more* often, and the difference is within noise. Both safety checks passed, so the preregistered verdict is **NOT WORSE**.

The rules are in [protocol.md](protocol.md), fixed and sealed before any draft was written. The machine-written report is [study-report.md](study-report.md), with the data behind it in [study-results.json](study-results.json).

## Verdict

All 32 tasks were complete. No draft failed, and no trial went unscored.

| Test (Skillforge vs Anthropic) | Mean difference | 95% bounds | Needed | Passes |
|---|---:|---:|---|---|
| **Main question:** fewer false triggers | −1.7 points | −4.7 to +1.3 | lower bound > 0 | **no** |
| Recall guard: still loads for matching requests | −0.1 points | −1.5 to +1.3 | lower bound > −5 | yes |
| Correctness guard: still produces correct output | −4.2 points | −8.4 to 0.0 | lower bound > −10 | yes |

A negative difference means Skillforge did worse on that measure. The bounds are one-sided 95% t-bounds over the 32 tasks, each task weighted equally. They were recomputed independently from the per-task table and match.

## Pooled numbers (reported, not tested)

| | Skillforge | Anthropic |
|---|---:|---:|
| False triggers: loaded for a look-alike job | 157 / 1,152 (13.6%) | 137 / 1,152 (11.9%) |
| Recall: loaded first for a matching request | 758 / 768 (98.7%) | 759 / 768 (98.8%) |
| Recall: loaded at any point | 767 / 768 | 765 / 768 |
| Correct output | 91 / 96 | 95 / 96 |
| Strictly correct (no stray files, inputs untouched) | 91 / 96 | 94 / 96 |
| Mean authoring cost per draft | $0.046 | $0.071 |
| Mean authoring time per draft | 18 s | 21 s |

The tasks did their job as a test. The hand-written ideal skill was correct on 31 of 32 tasks, and with no skill at all Copilot was correct on 0 of 32.

## Where the creators differed

On false triggers, Anthropic did better on 18 tasks, Skillforge on 10, and 4 were ties. The gaps go both ways and are large on a few tasks:

| Skillforge worse | SF | A | | Skillforge better | SF | A |
|---|---:|---:|---|---|---:|---:|
| regatta-series | 14/36 | 4/36 | | allotment-offers | 6/36 | 12/36 |
| chore-points | 8/36 | 1/36 | | fuel-log-economy | 2/36 | 8/36 |
| fridge-shelf-check | 9/36 | 3/36 | | cinema-showtimes | 10/36 | 15/36 |
| price-match | 8/36 | 3/36 | | clearance-markdowns | 2/36 | 6/36 |
| cert-renewals | 4/36 | 0/36 | | swim-heats | 0/36 | 4/36 |

Most of the correctness gap comes from one task. Skillforge's three coupon-checkout drafts were all wrong, against two of three for Anthropic. Skillforge also lost one draft each on regatta-series and golf-stableford.

## What this means

- **The prototype's advantage did not hold up.** The small step-4 prototype showed Skillforge with far fewer false triggers (2/48 against 9/48). At 24 times the size, that advantage is gone. The prototype result was most likely chance.
- **Skillforge is cheaper and a little faster to author with:** about 35% less per draft in this setup. That is reported, not tested.
- **The claim this study supports** is narrow: in Copilot with Haiku 5.5, on these 32 tasks, Skillforge's single-shot first drafts are about as good as Anthropic's skill-creator's on skill choice and correctness. Nothing here is about Claude Code, improvement loops, or choosing between several installed skills (see "What is not claimed" in the protocol).

## Why, and what to try next (exploratory)

[diagnosis.md](diagnosis.md) looks back over the finished drafts. It was not planned in advance, so treat it as ideas for the next study, not findings.

- **Descriptions.** Skillforge describes a whole situation and often lists every part of the job ("race scores, codes, a discard, tie-breaks, a ranking…"). Each listed part gave a look-alike request something to match. Anthropic's best descriptions name the one result and the file it writes. Anthropic lost when its descriptions added "use whenever the task mentions X, Y, Z" keyword lists.
- **Exclusions aimed at the wrong neighbours.** Most of Skillforge's "Not for…" lines exclude a different topic. The look-alikes that actually loaded used the same data for a different job: plan it, summarise it, reformat it, check it.
- **Correctness.** Every miss had the right rule written in the skill, and the agent using the skill didn't follow it. The Anthropic drafts that passed coupon-checkout added a final self-check, and 76 of 96 Anthropic skills have one, against 28 of 96 for Skillforge.

## Spend

The study ledger charged **$18.80** of the $30 ceiling, all at reported cost:

| Item | Cost |
|---|---:|
| Drafts (192) | $11.23 |
| Skill-choice trials (3,840) | $6.71 |
| Correctness trials (256) | $0.54 |
| Screening (32 tasks) | $0.31 |

A false start (below) cost another $0.32 outside this ledger.

## Deviations and disclosures

Everything below happened before the study was sealed, except the false start, which wrote no creator data.

- **False start (runner fault, no creator data).** The first sealed run (`h2h-study-20261208`) screened 32 tasks for $0.32 and then stopped before the first draft. The budget hold-back counted every screened task as "started" and reserved all 32 tasks at once ($132.48 against the $30 ceiling). The protocol counts only tasks whose drafting, correctness or skill-choice work has begun. The runner was fixed in commit `f8ec095`, with a focused test and a simulated whole run under $30. A fresh folder (`h2h-study-20261208b`) was then sealed and screened again. The one restart the protocol allows was not used.
- **road-race-results dropped.** The judge rated only 10 of its 15 look-alike candidates as clearly different from the task, and the protocol needs 12. It was dropped as "requests not filled", as the protocol requires. Screening then went through the other 41 tasks in the seeded order and kept the first 32; every screened task passed.
- **Batch 4 text repair.** The batch 4 request files had replacement characters where a PowerShell write had lost non-ASCII text. They were repaired mechanically before sealing:
  - a spaced replacement character became an em dash;
  - one before a digit became £;
  - one between digits became an en dash.

  One time range ("09:00–11:00") was first repaired wrongly as a pound sign and then corrected, also before sealing.
- **One selection check removed.** The request picker originally refused look-alike requests that mentioned the task's id. The request writer never saw the ids, and a task's output file name often equals its id, so that check would have refused fair requests. It was removed before any selection was kept. The check for look-alikes that name an output file stays.
- **Task wording tightened after the blind check.** Blind readers flagged places where they had to choose between two readings. Every flagged reading was coded and run against 200 hidden cases:
  - readings that changed any case were closed by changing an example or the brief, and kept as tested wrong readings;
  - the rest were recorded as accepted equivalences, after checking that the generators never produce a case where the readings differ.

  The blind keys were then re-checked against the new generators: all 42 tasks agreed on 200 of 200 cases.
- **Skillforge product code.** The protocol pins Skillforge's code as of `de736ec`. The seal records commit `f8ec095`, and the product folders (`tools`, `skills`, `src`, `package.json`) are byte-identical between the two.

## Record

- Seed `h2h-study-20261123`; manifest SHA-256 `a14b111187578035d25c2c6cb5cd926bc85c04595676b902eec6e7f5ce771fff`.
- The run went from 2026-11-23 03:29 to 11:02 UTC: screening, then one uninterrupted run-all.
- Drafts were written by Sonnet 5.5, and Anthropic's skill-creator was pinned at `anthropics/skills` `2dd6bcc0…`, tree `86a90c5f…`, in Claude Code 2.1.326.
- The study folder with every draft, transcript and receipt stays local and is not committed.
