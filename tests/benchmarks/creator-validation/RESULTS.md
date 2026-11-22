# Retained-authoring validation results

**Verdict: inconclusive.** The registered study stopped on a native-stream
contamination classification after its first three final sessions. It does not
establish improvement, equivalence, or deterioration from the retained
intent-first and exact-formula authoring changes.

The verdict follows from the registered stop and complete-information rules,
including the unresolved Anthropic author, not from a measured performance
difference or the practical-effect threshold.

This is the result of the one registered attempt, not a completed comparison.
No session, draft, case or run was retried, replaced, repaired or restarted.

## Registration and reproducibility

- Pre-registration commit: `42bbcf1c78628a69c2e75b71b90f1826eeb2b2c8`.
- Registration digest:
  `831e1ec009aa6d4be3a8fe7d5ebf70732e36e5909f1d07578817ae2bf8a989b7`.
- Study date: 2026-11-22. Elapsed runner time: 1,023 seconds.
- [Registered design](./protocol.md), [registration](./registration.json),
  [case commitments](./commitment.json) and
  [source snapshots](./source-snapshots.json).
- [Published receipts and analysis](./results/report.json): all 364 planned
  dispositions, including sessions not started.
- [Actual concurrency proof](./results/concurrency-proof.json):
  all five checks passed; effective limit and observed concurrency were 3.
- [Zero-generation rehearsal](./rehearsal-proof.json): ready, no reservations,
  zero generation commands, and all 19 pinned Anthropic files matched.

Export succeeded with 364 receipts. Independent public replay passed with
analysis digest
`35fae555942e426176596fa31202242a6c3ff1a9deb35f08cb16ed285fcf4237`.
From the repository root, replay without model calls:

```powershell
node .\tests\benchmarks\creator-validation\publish.mjs replay
```

Private cases, keys, generated drafts, native records and responses remain
outside the checkout. The public evidence contains digests and normalized
observations, not those private payloads. Replay verifies the published
dispositions and recomputes their analysis; it cannot independently inspect
withheld payloads.

## What ran

| Phase | Planned slots | Sessions started | Outcome |
| --- | ---: | ---: | --- |
| Authoring | 18 | 18 | 16 frozen drafts; 1 author-failed; 1 infrastructure-unknown |
| Development, excluded from primary analysis | 4 | 3 | 3 correct executions; 1 failed-author disposition without a session |
| Creator finals | 324 | 2 | First baseline and candidate positive both correct |
| Shared control finals | 18 | 1 | First control rejected as infrastructure-invalid; dispatch stopped |
| **Total** | **364** | **24** | **All 364 dispositions retained; 340 sessions not started** |

All 18 author dispositions were locked before development or final case
exposure. Baseline and candidate each supplied six frozen drafts; Anthropic
supplied four. The real zero-generation previews proved disjoint workspaces,
records and runtime homes, with attested catalogs, before concurrent finals.
The first three finals were the shared control, baseline draft 1 and candidate
draft 1, on `s1-p1`, repeat 1. The two in-flight creator sessions were collected
after the stop; no further final was dispatched.

### Recorded exceptions and stop

1. **`author-1-anthropic`: author-failed.** The native session completed and
   produced a skill file, but the unchanged passive validator rejected its
   frontmatter: `candidate frontmatter is not passive name and description
   only`. A read-only recheck of the retained artifact reproduced that
   rejection. Its planned positive outcomes therefore contribute zero under
   the registered author-failure rule, without inventing native executions.
2. **`author-6-anthropic`: infrastructure-unknown.** The terminal result had
   subtype `success` and clean usage, but the native tracker could not attest
   the required creator activation: `pinned authoring creator never
   successfully activated`. Its terminal reason remains `compatibility`.
   No draft was substituted. This alone prevents complete-information
   eligibility under the all-arm rule.
3. **`final-s1-p1-1-none-0`: registered contamination stop.** The native tracker
   rejected a user frame as `foreign, replayed or synthetic study event`.
   The retained fixed diagnostics report message, parent and flag fields
   present. This is the transport's rejection category, not evidence
   identifying a malicious actor, a particular offending flag, a source-file
   change, or a causal effect of the authoring changes. No eligible control
   output or terminal cost was collected; the retained workspace contains only
   the input fixture. Elapsed native time was 33,982 milliseconds, with no
   terminal turn count. Owned-process cleanup was verified;
   the native root did not exit cleanly, but its job was empty and private
   staging was removed.

The latter two diagnostic explanations were inspected in the private native
records; their public receipts retain the categorical reasons. The study
applied its predeclared rules without weakening the tracker or changing the
analysis. There were **no timeout or $2 backstop hits** among started sessions.

### Registered frame-classification policy

The transport rejects a frame with a listed `FRAME_FLAGS` value other than
null or false as `contamination`, except for the one validated skill supplement.
The runner maps that label to stopping dispatch, rather than the protocol's
separate "unattributable native stream" disposition of unknown without retry.
The relevant table has both an unknown-stream row and a stop row covering
out-of-scope access and other integrity failures. The registered code selected
the stop behavior here; that choice is binding, not a post-hoc reinterpretation
or proof that an out-of-scope file access occurred.

**No native stream was retained**, as intended by the privacy design. Which
`FRAME_FLAGS` key was set, its value, and why it appeared cannot be determined.
The `hasFlags` diagnostic records presence, not values; the rejecting guard
also checks session identity and an error field. The records cannot isolate
which part failed. No inference about a specific synthetic flag, sidechain,
hook or compaction is justified.

This same guard passed all three actual development sessions and both
completed creator finals. The development control had six turns and a clean
root exit and job proof. Thus the observed stop must not be described as every
no-skill session failing.

## Correctness and missing-information bounds

These are **positive final** outcomes, not development scores. No arm has a
complete-information pass rate. Bounds assign every unresolved outcome either
failure or success; they are not confidence intervals.

| Arm | Assigned positives | Resolved outcomes | Unresolved | Observed resolved rate | Missing-information bounds |
| --- | ---: | --- | ---: | --- | --- |
| Baseline | 72 | 1 correct execution | 71 | 1/1, descriptive only | 1.39%-100% |
| Candidate | 72 | 1 correct execution | 71 | 1/1, descriptive only | 1.39%-100% |
| Anthropic reference | 72 | 12 fixed author-failure zeros; no executions | 60 | 0/12 fixed outcomes, not an execution rate | 0%-83.33% |
| Control: **no skill offered** | 12 | None | 12 | Not estimable | 0%-100% |

The primary candidate-minus-baseline contrast has **one observed pair**, a
tie, and 71 unresolved pairs. Its observed-pair difference is 0 percentage
points; the registered full contrast is not estimable. Its best/worst bounds
are **-98.61 to +98.61 percentage points**.

Missing-as-failure sensitivity gives baseline and candidate 1/72 (1.39%)
each, Anthropic 0/72, and control 0/12: a candidate-minus-baseline difference
of 0 points. This is a sensitivity calculation, not a claim that unstarted
sessions produced wrong answers.

No crossed-bootstrap interval can be computed under the registered missing
data rule. Round, case-set, leave-one-out, draft-variability and repeat
estimates are unavailable; their missing-information bounds remain in the
public analysis. There are no comparable repeated-execution cells. The
10-point practical threshold cannot be assessed from this attempt.

The exact replayed verdict reason is:

> Not eligible: stopped; contamination or infrastructure-unknown; missing
> finals 322 (positive 214, near-miss 108); missing authors 1.

The failed Anthropic draft resolves 12 positive and 6 near-miss planned
dispositions under the author-failure rule; these are not 18 observed
executions. This explains why the number of unresolved final outcomes differs
from the number of unstarted final sessions.

## Selection is separate

Only two final creator executions were eligible for this descriptive table:

| Offered creator arm | Loaded and correct | Not loaded and correct | Incorrect eligible executions |
| --- | ---: | ---: | ---: |
| Baseline | 0 | 1 | 0 |
| Candidate | 1 | 0 | 0 |
| Anthropic reference | 0 | 0 | 0 |

The control is excluded: **no skill offered**, not a selection miss. Its first
final execution was invalid. All three actual development executions were
correct; neither offered development skill was loaded. Development remains
excluded from the primary analysis.

**No near-miss session ran.** Baseline and candidate each have 36 unresolved
near-miss outcomes; Anthropic has 30 unresolved and 6 failed-author
dispositions; the control has 6 unresolved. There are no native near-miss
activation observations and no estimable false-activation rate. Failed or
unknown authoring is not verified non-selection.

These sparse observations cannot establish that loading caused correctness,
that either retained instruction helped, or that the underlying correctness
problem was fixed. Nothing is inferred beyond this seat-rotation screen.

## Usage

| Runtime | Started sessions | Reported usage | Missing usage among started sessions |
| --- | ---: | --- | ---: |
| Copilot authoring | 12 | 3.96 premium requests (0.33 each) | 0 |
| Native Claude | 12 | $0.4103717 API-equivalent across 11 reports | 1 |

The unreported native amount belongs to the rejected control final. It is
unknown, not zero; $0.4103717 is therefore the **known subtotal**, not the full
study cost or an invoice. Subscription charges are unknown. AI credits were
**not independently counted**. The raw floating-point premium-request sum is
`3.9600000000000004`, displayed above as 3.96.

The public analysis counts 341 native-applicable rows without usage: 340
unstarted slots plus that one started session without terminal usage. It does
not mean 341 native sessions ran without cost records. No arbitrary turn cap,
study credit ceiling, retry or result exclusion was introduced.

## Operational disclosures and limits

- The first zero-generation rehearsal root was refused because its long name
  produced a 114-character Copilot sandbox path, exceeding the doctor's
  100-character limit. It made no reservation and sent no generation prompt.
  A private driver constraint then limited run-root names to **10 characters**;
  the successful short rehearsal and the registered live run fit the limit
  (longest author sandbox: 97 characters). No registered source, case or
  analysis rule changed to address this.
- The affordable design was always an exploratory screen, not confirmation
  powered for a 10-point population effect. Its pre-authoring
  [calibration](./calibration-results.json) had unfavorable coverage and
  detection scenarios, disclosed in the protocol. The stopped run supplies
  far less information than that planned design.
- Copilot CLI cleanup has no kill-on-close Windows job. A descendant escaping
  process-tree termination can outlive it; unproved shutdown stops dispatch.
  No such shutdown failure was recorded in this run.
- Binding and fixture checks run before and after native sessions, not
  continuously. A same-user swap-and-restore inside that interval could evade
  them; cached guarded reads also do not repeat their initial ACL check.
- Public proof validation does not independently cross-check proof slot IDs
  against the first eligible finals. Here the retained proof identifies the
  actual first control/baseline/candidate slots.
- The publication guard can wrongly refuse very short user or host names
  appearing in ordinary fields; it fails closed. Export succeeded here.
- The combined runner/export test can time out under heavy contention
  (previously 116 seconds within a 300-second parent timeout). The final
  pre-run combined check passed: 257 tests, 2 explicit opt-in skips, 0 failures.
  Maximum recorded live native event-loop stall was 1,069 milliseconds.
- Fixed rejection diagnostics deliberately do not expose native frame
  payloads. They do not establish which underlying stream condition caused
  this stop. Further transport investigation, changes, or a new study would
  be separate work; none was performed to rescue this attempt.

**Conclusion:** the registered attempt and its stopped outcome are preserved
and replayable. Fresh multi-draft, repeated-execution evidence sufficient to
judge the retained changes was **not obtained**. No product-improvement claim
is justified.

**Recommendation:** this evidence does not justify a fresh-holdout rerun of
the original multi-task comparison. Do not rerun this registration or reuse its
holdout. Any new screen needs a new registration, fresh cases and separate
approval.
Before that registration, use a separately approved, zero-stakes no-skill
rehearsal with disposable non-study inputs to observe real Claude Code 2.1.x
frame shapes, and decide explicitly which policy row flagged frames belong
to. "Zero-stakes" here means no study outcome is at risk, not that model usage
would be free. None of that future work was performed in this attempt.
