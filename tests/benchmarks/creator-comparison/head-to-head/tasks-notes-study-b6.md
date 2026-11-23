# Study batch 6: science and tech operations

Builder notes for `tasks-study-b6.mjs` (see BUILDING-TASKS.md).

## Tasks

| id | style | family | rules | outputs |
|---|---|---|---|---|
| backup-retention | rules | retention policies | 5 | retention-plan.csv, retention-summary.json |
| cert-renewals | rules | expiry renewals | 5 | renewals.csv, renewal-counts.json |
| specimen-runs | hard | lab queues | 11 | specimen-log.csv, run-summary.json |
| flaky-tests | examples | build pipeline results | 3 | flaky-tests.csv |
| disk-alerts | examples | capacity alerts | 4 | disk-alerts.csv |
| pager-rota | examples | escalation rotas | 4 | pages.csv, page-load.json |
| telescope-slots | examples | instrument scheduling | 5 | observing-plan.csv, not-scheduled.json |

## Rules and their wrong readings

- **backup-retention:**
  - exactly keepDays old is recent (wrong: exclusive);
  - a weekly copy exactly 7 × keepWeeks old is kept (wrong: exclusive);
  - only older snapshots compete for a week's place (wrong: a recent snapshot in the week takes it);
  - same newest day in a week, the later-listed wins (wrong: the first-listed);
  - rows newest first, same day later-listed first (wrong: oldest first; same day in listed order).
- **cert-renewals:**
  - only the largest expiresDay per domain counts (wrong: every certificate counted; the later-listed counts). The generator always lists the newer certificate before the older one;
  - 0 days left is expired (wrong: renew);
  - 30 days left still needs renewing (wrong: exclusive);
  - auto-renewing certificates are listed only when expired (wrong: never listed; listed like the rest);
  - rows by days_left, ties by domain (wrong: by domain; ties in listed order).
- **specimen-runs** has 11 conventions. Each one's wrong reading:
  - exactly the minimum volume is low;
  - stat specimens need the full minimum;
  - exactly the stability limit is unstable;
  - chilling ignored / chilling doubles haematology too;
  - a duplicate only if the earlier entry was accepted;
  - unstable checked before low-volume / duplicate checked last;
  - queue by arrival only (stat not first);
  - same minute in logged order;
  - one run numbering across both analysers;
  - short final runs always go ahead / always held;
  - log rows by specimen ID.
- **flaky-tests** (hidden rules):
  - flaky means a pass and a fail on the *same* commit (wrong: a pass and a fail anywhere; an always-failing test counted as flaky on every commit it failed on);
  - failures counts every failed run on every commit (wrong: only on flaky commits; the number of commits with a failure);
  - most failures first, ties by test name (wrong: most flaky commits first; ties by flaky commits; ties in first-seen order; by name only).
- **disk-alerts** (hidden rules):
  - judged by the host's most recent reading (wrong: its highest; its earliest);
  - 80 and 90 inclusive (wrong: exclusive);
  - hosts below 80 not listed (wrong: listed as ok);
  - fullest first, ties by host (wrong: by host; ties in first-seen order; ties most recently reported first).
- **pager-rota** (hidden rules):
  - one rotation shared by all services (wrong: one per service);
  - an alert ≤ 10 minutes after the same service's previous alert joins that page and does not move the rota (wrong: exactly 10 is new; measured from the page's opening alert; another service in between breaks it; a joined alert still uses a turn);
  - page-load counts pages (wrong: alerts);
  - page-load has every rota engineer, 0 included (wrong: zeros left out).
- **telescope-slots** (hidden rules):
  - priority 1 first (wrong: 3 first);
  - equal priority in submitted order (wrong: shortest first; by name);
  - a misfit is skipped and later requests still tried (wrong: stop at the first misfit);
  - ending exactly at nightMinutes fits (wrong: must end before);
  - not-scheduled.json in submitted order (wrong: in tried order, which is the same as highest priority first; lowest priority first).

## Brief lint: readings found and fixed

1. **pager-rota, page-load key order:** "engineers by name" was a wrong reading, but page-load.json is compared as an object, so key order never failed a case. Dropped it as a convention. The ideal skill still says rota order.
2. **disk-alerts, ties:** example 3 tied gpu-01 and nfs-02 such that "most recently reported first" also fitted. Fix: nfs-02 now reports last (minute 60) at 91, tying gpu-01's 91, and gpu-01 still comes first. "Ties most recently reported first" is now a tested wrong reading. 90-as-critical stays pinned by mail-01 in example 2.
3. **flaky-tests:** example 1's db_migrate (fail, then pass on a later commit) is left out, which rules out "a pass and a fail anywhere". ui_render's failure on the second commit is counted, which rules out "flaky commits only". queue_drain's two failures on one commit rule out "commits with a failure". alpha_sync before net_retry at 2 failures rules out flaky-count and first-seen tie orders.
7. **flaky-tests, always-failing tests:** hidden cases contain an always-failing test that no example showed. Fix: example 2 now has export_csv failing on both commits and not listed. Counting it as flaky is a tested wrong reading, and the generator now always plants one always-passing and one always-failing test.
4. **telescope-slots:** example 2 (Deneb 120 before Altair 60, both priority 1) rules out shortest-first and by-name ties, and shows an exact fit at 240. Example 3 shows skip-and-continue (Arcturus, Spica and Mizar skipped, Polaris fits exactly at 200).
5. **Request wording:** the introductions and requests were checked against the rule-word lists. "priorities" and "properties" are avoided because they contain "tie".
6. **Freshness rewording:**
   - cert-renewals' request shared 0.33 with b1 price-match ("tell me which of our"), so I reworded it.
   - The near misses of flaky-tests, pager-rota and specimen-runs shared 0.21–0.31 with b2 and b3 near misses ("count how many … and save the counts as", "work out the average … and save it as"), so I reworded them.

8. **telescope-slots, not-scheduled order (found by the blind check):** with only two skipped requests, "lowest priority first" also fitted every example. Fix: example 3 now skips Arcturus (2), Mizar (3) and Spica (2), submitted in that order. Tried order (Arcturus, Spica, Mizar) and lowest priority first (Mizar, Arcturus, Spica) both contradict the key (Arcturus, Mizar, Spica). Lowest priority first is now a tested wrong reading. Highest priority first is the same as tried order, which was already tested.

## Raw generator pass rates

These are the share of raw draws where every convention bites, over 400 seeds; `guarded` retries up to 2000 times.

| task | raw pass |
|---|---|
| backup-retention | 361/400 (90%) |
| cert-renewals | 207/400 (52%) |
| specimen-runs | 400/400 (100%) |
| flaky-tests | 181/400 (45%) |
| disk-alerts | 97/400 (24%) |
| pager-rota | 400/400 (100%) |
| telescope-slots | 36/400 (9%) |

## Checks

- Batch tests: 127/127 pass.
- Freshness (`--batch 6`): duplicates passed, 0 fingerprint clashes, no topic hits, nothing claimed elsewhere. The highest shared phrasing is 0.121, between disk-alerts' brief and pilot weather-stations' brief.

## Remaining risk

- **disk-alerts:** "the reading with the largest minute" and "the last listed reading" are the same, because readings arrive in time order. Both give the same answer on every case.
- **telescope-slots:** a reverse-name tie order is ruled out only by example 3 (Capella before Sirius), since example 2's Deneb before Altair also fits it.
- **telescope-slots** (accepted): one example that settles the tie order is enough.
