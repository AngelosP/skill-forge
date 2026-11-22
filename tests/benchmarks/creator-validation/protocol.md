# Retained-authoring validation: design

**Execution is approved, pending the frozen registration and offline checks.**
The immutable source pins, generated case commitments and observed offline
calibration must be bound in the registration before authoring starts.
The coordinator approved the fixed session allocation without a credit ceiling.

## Question and scope

Do Skillforge's retained intent-first description and exact-formula authoring
instructions, **together**, improve exact seat-rotation answers on fresh Claude
Code cases under automatic skill selection?

Compare the original Skillforge source from issue #16, the retained candidate,
and the pinned Anthropic creator. Generate new, unedited drafts from the same
seat-rotation brief. Do not restore the rejected state-check or concrete-cue
instructions. This study does not isolate either retained sentence, claim
causation from skill loading, or establish performance outside this task family.
Historical panels remain separate.

## Immutable creator sources

| Arm | Commit | Skillforge package tree |
| --- | --- | --- |
| Baseline | `d7be635e127c44d7399ff74b1a08f0c1884b27d2` | `5e520992d6d4410a9b8c998842a6edc65865805f` |
| Candidate | `83885b36a09b91333296129064a0cc1a8fae8c03` | `0ec51be513be94b8e0494e376649b54607ff38ac` |

The candidate author prompt blob is
`358aca20f6c6eb318b6371e0a4d31e45cf4319e5`. The package difference consists of
the retained author-prompt changes and one documentation line. Pin source
snapshots by these commits and trees, never by the working checkout.

Anthropic's read-only creator is pinned at commit
`2dd6bcc0a4733ede749ff44362114a650b66c33a`, skill tree
`86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8`. Verify it when binding the
registration. As in #16, Claude receives the pinned Git blob bytes of the 19
tracked files, staged by the maintained `offering()`, which reproduces that
tree. The checkout also holds 7 git-ignored `__pycache__` files; they are never
read or offered. The registration also binds actual runtime and model pins.

## Fixed allocation

| Phase | Allocation | Maximum model sessions |
| --- | --- | ---: |
| Skillforge authoring | 6 independent baseline drafts + 6 candidate drafts | 12 Copilot |
| Anthropic authoring | 6 independent drafts | 6 Claude |
| Positive finals | 6 drafts x 3 creators x 6 cases x 2 repeats | 216 Claude |
| Near-miss finals | 6 drafts x 3 creators x 3 cases x 2 repeats | 108 Claude |
| Shared control | 9 cases x 2 repeats, no skill | 18 Claude |
| Development | First scheduled draft of each creator, plus no skill | 4 Claude |
| **Total** | **18 authoring + 346 execution slots** | **364** |

There are three fresh case sets, each containing two positives and one near
miss, plus one separate development positive. Every creator draft crosses every
final case. A shared control is run only once per case and repeat; it is never
duplicated as six independent control observations.

Use the six permutations of creator order once each for authoring rounds.
Execution order is deterministic and balanced before results exist; the
registration must contain every slot and its ordinal. The control participates
in balanced four-arm blocks, and the remaining creator trials use balanced
three-arm blocks. The second repeat reverses or rotates the registered order,
not an order chosen after observing the first repeat.

## Frozen inputs and independence

- Pin full creator source manifests, runtime/model identifiers, native binary
  and transport hashes, authoring settings, code, and analysis before authoring.
  Never run authoring from a moving checkout.
- Use fresh sessions, no interviews, one draft, zero repairs, no human edits,
  no replacements and no author feedback. Authored passive references are kept
  unmodified if the fixed transport accepts them.
- Record every draft's immutable artifact or failure disposition. Freeze **all**
  draft dispositions before any held-out execution starts.
- Authors receive only the matched public task brief, never development or
  held-out prompts, inputs, answer keys, outputs, grades, or other drafts.
- Keep seeds, fixtures, keys, complete generated drafts and native responses
  in operator-private storage outside the checkout. Publish only source code,
  digests, normalized observations and reports.
- Compare the new corpus against both issue #16 studies and all five diagnostic
  panels. Check normalized prompt/input/answer duplicates and substantive move
  structures, not just names or hashes. Publish the exclusion-corpus commitments
  and the checks' limitations; hash differences alone do not prove freshness.
- Main prompts never name a skill or request loading it. Apply identical
  prompts, fixtures, models, file tools and limits across arms. The no-skill
  control has an empty skill catalog.

## Primary and secondary outcomes

The primary outcome is exact positive-case correctness: root `seats.json`,
exact row keys, the complete original guest roster in original order, and each
guest's exact final seat. A valid permutation or a delivered file is
insufficient. An independent per-guest-position grader is checked against the
generator's separate occupant-array implementation and handwritten development
examples. Mutation checks include swapping two guests' destinations.

Primary contrast: candidate minus baseline, equally weighted over six authoring
rounds, three case sets, both positives per set and both repeats. A genuinely
failed authored artifact contributes zero for its planned outcomes, recorded as
an author disposition rather than a fabricated native execution.

Report Anthropic contrasts and shared-control lifts separately. Automatic
selection is established from matching native runtime tool evidence, not a
model's self-report. Near misses measure activation only. Correctness remains
scorable when a valid execution did not load its offered skill. Publish the
loaded/not-loaded versus correct/incorrect cross-tabulation as descriptive
association, never a causal finding.

## Uncertainty and verdict

The practical threshold is **10 percentage points**. This affordable design is
an exploratory screen, not a study powered to confirm a 10-point population
effect. Six authoring rounds and three case sets remain the independent
information even though many model sessions execute them.

Use 10,000 deterministic crossed paired bootstrap replicates with analysis seed
**170017** and linearly interpolated percentiles:

1. Resample six authoring-round indices and three case-set indices independently
   with replacement, jointly across creator arms.
2. Retain both positives within each selected case set.
3. Within each selected draft/case cell, resample two repeat indices jointly
   across arms.
4. Recompute the equally weighted candidate-minus-baseline contrast.

Report the 2.5th and 97.5th percentiles as an **exploratory percentile uncertainty
interval, without assured 95% coverage**. Report all six round contrasts, case-set
contrasts, draft variability, repeat discordance, and leave-one-round/set
estimates. Do not use the number of bootstrap draws as a sample size.

Before authoring, run and publish the fixed synthetic calibration scenarios:
null, 10-point and 20-point effects, including draft, case and crossed effects.
Record seeds, simulation counts, empirical interval coverage, widths, verdict
frequencies and Monte Carlo uncertainty. Include unfavorable scenarios.
Simulation characterizes this method under those assumptions; it cannot
guarantee real-study coverage.

The initial fixed calibration ran 3,000 synthetic experiments. Coverage ranged
from 78% to 100%, null false-positive screen rates from 0.5% to 11%, and detection
at a 20-point effect from 29% to 55%. These limitations were accepted before
authoring; the study is not enlarged or presented as 95% confirmation.
Calibration seed **170021** uses 1,000 bootstrap replicates per synthetic
experiment and four controls with 10,000 replicates each. Bind the calibration
artifact digest with the registration.

| Registered screen verdict | Rule |
| --- | --- |
| Improved in this screen | Estimate >= 10 points, lower endpoint > 0, and complete information |
| No demonstrated improvement | Upper endpoint < 10 points and complete information |
| Inconclusive | Every other outcome |

Complete information requires resolved planned dispositions, no
infrastructure-unknown outcomes and no contamination or uncompleted stop.
Unknown outcomes force an inconclusive verdict; also publish valid-pair results,
missing-as-failure sensitivity and best/worst bounds. No samples, exclusions or
verdict rules may be added after results are seen.

A positive screen can justify recommending a separately approved, fresh,
larger multi-family confirmation. It cannot establish that the correctness
problem is fixed. Negative or inconclusive evidence completes an honestly
conducted validation without proving a product improvement.

## Fixed failure and stopping rules

| Observed condition | Disposition and action |
| --- | --- |
| Completed authoring, validated passive artifact | Freeze and use the whole artifact |
| Completed authoring with no valid artifact, failed validation, or unsupported passive format | Freeze `author-failed`; planned creator outcomes are zero, with no native executions invented |
| Copilot author hang timeout, with verified custody and shutdown | Validate and freeze the artifact actually produced; absent or invalid artifact is `author-failed`; retain terminal reason; never exclude or retry solely because a limit was reached |
| Anthropic author hang timeout or rejected terminal result (including a runaway backstop), with verified custody and shutdown | Validate, freeze and grade the artifact actually produced exactly as above, retaining the terminal reason, but record infrastructure-unknown: a stopped or rejected session cannot attest the required creator activation, so the screen is inconclusive while its observations are still reported |
| Author interrupted session, unverified custody or cleanup | Infrastructure-unknown; no replacement; report missing dependent outcomes |
| Dependent of a missing author draft | Record as not started (missing); start no preview, reservation or session; continue other dispatch |
| Completed, uncontaminated execution with verified collection | Grade exact output, including absent or wrong output as incorrect |
| Execution hang timeout or native runaway backstop with verified custody and shutdown | Grade the artifact actually produced, including absent output as incorrect; preserve terminal reason and verified selection; never exclude or retry solely because a limit was reached |
| Offered near miss whose activation is not verified after such a limit | Report the terminal reason; its only planned outcome (activation) is unresolved, so it counts as missing information and the screen is inconclusive; the verdict reason names the missing near-miss count |
| Source, binding or fixture change found by the runner's own check after any started native session | Contamination, custody or source-change stop, whatever the native session's own label; retain that label separately |
| Infrastructure-invalid collection or unattributable native stream | Unknown correctness and any unverified activation; retain receipt, no retry |
| Failed preflight, source/fixture/catalog mismatch, out-of-scope access, unproved shutdown, or custody failure | Stop dispatch; preserve receipts; report remaining slots not started |
| Missing terminal cost | Unknown cost, not zero; retain the consumed session slot |
| Session allocation exhausted or operator interruption | Stop new dispatch, collect owned in-flight outcomes, preserve all dispositions; no restart or resume |

No arbitrary model-turn cap or study credit ceiling applies. Generous hang
protection, one-shot slots and the total session allocation constrain the run.
An authentic limit-hit output remains in the correctness denominator; a limit
must not be turned into a favorable exclusion. Genuine contamination and
unverified provenance remain distinct from reaching a limit.

A native runaway backstop on an execution session is recognized only when three
signals agree: the rejected terminal result has subtype `error_max_budget_usd`,
its reported cost is at least $2.00, and that result's own usage record is
clean (only the pinned model, no web searches, consistent cost and no
permission denials). Any other rejected terminal result, and every rejected
authoring result, is infrastructure-unknown, as is every native authoring hang
timeout. A hang timeout has no terminal usage record, and output still in
transit when the owned job is stopped is discarded unread; the host tool
allowlist, frame-by-frame checks of everything read before the deadline, and
the post-stop workspace, fixture and offering checks remain the controls for
those outcomes.

After every started native session, the runner independently re-verifies the
source snapshots, the slot's binding and, for executions, the case fixture.
A Copilot authoring process that outlives its timeout is killed as a process
tree by its own process ID; if it has not exited within 10 seconds, shutdown is
unproved and dispatch stops.

## Cost, time and concurrency

- Author hang timeout: 900 seconds. Execution hang timeout: 600 seconds.
- Report Copilot `premiumRequests` exactly as observed and label them premium
  requests. Report AI credits as **not independently counted**, never infer or
  relabel them from premium-request values.
- Expected native usage: approximately $9-12 API-equivalent. Subscription
  charges are unknown. Native `total_cost_usd` is an estimate, not an invoice.
- There is no aggregate credit or dollar ceiling. Only this study's new native
  binder uses a **$2.00 per-session runaway backstop**, far above normal observed
  Haiku usage. Existing historical exports retain their original behavior.
  Grade and disclose an artifact even when that backstop is reached. Report
  native USD exactly as observed. Neither the backstop nor an API-equivalent
  estimate is a guaranteed bill cap.
- Reserve each session slot durably before dispatch. An interrupted or ambiguous
  start consumes that slot; missing terminal usage is not a free retry.
- At most three native sessions may run concurrently, **only after** the new
  binder's actual no-generation dry-run path demonstrates disjoint
  workspaces, runtime homes, catalogs and records. A standalone preview helper
  is not sufficient. The proof uses the first three finals, in registered order,
  whose drafts are frozen. If fewer than three exist or the scopes are not
  disjoint, record the unproved result and use serial execution without
  weakening guards; a rejected preview is a failed preflight.
- Copilot authoring remains serial. Missing authoritative AI-credit reporting
  does not block the approved run and must remain explicit.

The coordinating session has approved execution once the plan is frozen and
checked. The runner must enforce exclusive run roots, durable single-use slots
and pre-dispatch reservations. No installs, product edits, credential copying,
historical-score changes, unplanned retries or policy bypasses are authorized.
