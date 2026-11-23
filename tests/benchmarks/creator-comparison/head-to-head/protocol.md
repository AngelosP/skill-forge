# Head-to-head study protocol (Copilot, first drafts)

Fixed before any study draft is written. The prototype history is in `protocol-proto.md`; nothing measured there is part of this study.

## Question

In GitHub Copilot, are skills from Skillforge's first draft loaded **less often for look-alike jobs** than skills from Anthropic's skill-creator first draft, **without** being loaded less often for matching requests and **without** producing correct output less often?

Prototypes found correctness at the ceiling for both creators (1 flawed draft in about 60), so correctness can only show "not worse". Skill choice did separate them: false triggers 2/48 for Skillforge and 9/48 for Anthropic, with recall 94/96 and 93/96.

## Arms and pins

| | Skillforge | Anthropic skill-creator |
|---|---|---|
| Creator | Skillforge's product code as of commit `de736ec` (unchanged since; the seal records the exact commit that carries this protocol and runner, plus fingerprints of Skillforge's product folders), its own CLI: `skillforge create --no-interview --max-repairs 0`, 300 s | `anthropics/skills` revision `2dd6bcc0a4733ede749ff44362114a650b66c33a`, `skills/skill-creator` Git tree `86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8`, in Claude Code 2.1.326; 300 s, CLI budget $0.15 |
| Activation | Skillforge's own author template | the `/skill-creator ` prefix, attested as in `protocol-proto.md` |
| Authoring model | `claude-sonnet-5.5` | `claude-sonnet-5-5` (Claude Code's id for Sonnet 5.5); any other observed model fails the draft |
| Input | the shared brief, byte-identical for both, including the no-commands sentence | same brief, plus the save-folder sentence |

- **The shared brief** is `brief(task)` as in `protocol-proto.md`: the task description, then the authoring request, including this sentence:

  > The agent that will use this skill can read and write files in its working folder but cannot run commands, scripts or programs, so the skill must work through instructions alone.

- **Execution.** Every skill is used in Copilot by `claude-haiku-5.5`, each skill offered alone.
- **Controls** (correctness only):
  - *no skill*;
  - *ideal skill*: a hand-written skill per task, frozen by digest, with no authoring session.
- **Drafts are never repaired, edited or regenerated.** Each draft is frozen and hashed before any of its trials run.

## Design

| Item | Size |
|---|---|
| Tasks | 32 |
| Drafts | 3 per creator per task (192 in all) |
| Requests per task | 8 matching, 12 look-alike |
| Skill-choice trials | 1 repeat per draft × request: 32 × 6 × 20 = **3,840** |
| Correctness trials | 1 per draft, plus ideal ×1 and control ×1 per task: 192 + 64 = **256** |

**Skill-choice trial.** One fresh Copilot session, using `skillforge trigger test --trigger-rule first-tool` as in `run-trigger.mjs`. Exactly one skill is offered, and the task's sample input is the fixture.

- `loaded`: Copilot's first tool call loads the offered skill.
- A later load counts only toward the reported any-time rate.

**Correctness trial.** One fresh session, `skillforge eval run --activation auto`, 180 s.

- `correct`: the output files match the answer key exactly.
- `strict`: correct, and in addition the inputs are unchanged, there are no extra files and nothing is written outside the workspace.

**Order.** Tasks run in the seeded study order. Within a task:

1. the 6 drafts, alternating creators;
2. the correctness trials;
3. the skill-choice trials, draft by draft in an order seeded from the study seed and the task id, with the request order shuffled within each draft. Each trial offers a single skill, so trials are not mixed across drafts.

## Measures and decision rule

For each task *t* and creator *c*:

| Rate | Definition |
|---|---|
| `FT(c,t)` | look-alike loads ÷ scored look-alike trials, pooled over the creator's 3 drafts |
| `REC(c,t)` | matching loads ÷ scored matching trials, pooled the same way |
| `COR(c,t)` | correct ÷ scored correctness trials over the 3 drafts |

**Per-task differences:**

- primary: `A − SF` for `FT`;
- guards: `SF − A` for `REC` and for `COR`.

Each difference is averaged with every complete task weighted equally. For *n* complete tasks, mean *m* and sample standard deviation *s*:

- lower bound = *m* − *t*₀.₉₅,ₙ₋₁ · *s* / √*n*;
- upper bound = *m* + *t*₀.₉₅,ₙ₋₁ · *s* / √*n*.

These are one-sided 95% bounds. If *s* = 0, both bounds equal *m*. No other test, transformation or exclusion is used.

| Test | Passes when |
|---|---|
| Primary: fewer false triggers | lower bound of `FT(A) − FT(SF)` **> 0** |
| Recall guard | lower bound of `REC(SF) − REC(A)` **> −5 points** |
| Correctness guard | lower bound of `COR(SF) − COR(A)` **> −10 points** |

The first matching verdict applies:

1. **WORSE:** the upper bound of either guard is below its margin (−5 recall, −10 correctness).
2. **BETTER:** the primary and both guards pass.
3. **NOT WORSE:** both guards pass, but the primary does not.
4. **INCONCLUSIVE:** everything else.

**Reported, not tested:**

- strict correctness;
- any-time load rate;
- ideal-skill and control correctness;
- per-task and per-draft tables;
- authoring cost and duration per creator;
- the observed upper bound of the primary.

## Draft failures

| Draft outcome | Recall | Correctness | False triggers |
|---|---|---|---|
| Lost: timeout, session error, wrong model, no `SKILL.md`, creator not activated, guard stop, budget stop | 0 (all 8 counted as misses) | 0 | 0 loads; the draft is listed by name |
| Invalid: refused by `skillforge validate` or by the eval/trigger preview | 0 | 0 | 0 loads; listed |
| Never written: the session ended without a draft folder | 0 | 0 | 0 loads; listed |

- **Retries.** Only harness-side rejections are retried, once, as in `protocol-proto.md`. A second rejection is a loss.
- **Sensitivity check.** Because counting a lost draft as 0 loads helps its creator on the primary, the primary is also reported with lost, invalid and never-written drafts left out. That figure is shown next to the verdict but does not change it.
- **Skipped by the budget hold-back.** A skipped draft is **not a loss**. It makes its task incomplete (see Budget and stops). The hold-back works task by task, so a skip happens only if a reservation settles far above its estimate.

**Unscored trials.** A session error, an infrastructure failure, an unattributable model or a timeout of the host itself makes a trial unscored. Unscored trials are left out of the denominators. A task is **complete** only if:

- all 6 drafts have a recorded outcome (frozen, lost, invalid or never written; not skipped);
- every frozen draft has at least 7 of 8 matching and 10 of 12 look-alike trials scored;
- every frozen draft has its correctness trial scored.

The study stops if, once at least 100 trials have started, more than 5% of them are unscored, or if 3 in a row are unscored.

## Tasks

- **Building.** About 42 tasks are built fresh by 6 parallel builders following `BUILDING-TASKS.md`. Each builder delivers one batch of 7 tasks: 3 rule-stated (one of them hard) and 4 example-driven.
- **Exclusions.** No prototype or pilot task is eligible: none of the tasks in `tasks.mjs`, `tasks-hard.mjs`, `tasks-examples.mjs` or `tasks-pilot.mjs`, nor the delivery study's 12. Every new task must pass `tasks-freshness.mjs`.
- **Blind key.** A separate agent that sees only the brief and the sample input writes an independent answer key. It must agree with the builder's key on **200 seeded cases**. A task that still disagrees after one builder fix, made before sealing, is dropped.
- **Screening.** Runs after sealing and before any draft. Each task gets the control ×2 and the ideal skill ×3, as correctness trials on the study executor. A task is kept only if:
  - the control is correct on **at most 1 of 2**; and
  - the ideal skill is correct on **at least 2 of 3**; and
  - its request files were filled (see Requests).

  An unscored screening trial counts as not correct, and it also counts toward the unscored-trial stop.

  At a 5% executor slip, a task whose ideal skill is truly right is wrongly dropped 0.7% of the time (2.8% at a 10% slip). A task the model already solves without a skill (control ≥ 95%) is kept at most 10% of the time.
- **Study set.** Before screening, all eligible tasks are put in an order fixed by SHA-256 of (`seed`, NUL, task id), using the study seed **`h2h-study-20261123`**. The first 32 tasks in that order that pass screening form the study. Screening may stop as soon as 32 have passed. If fewer than 32 pass, the study runs on those that did, and the shortfall is reported.

## Requests

- **Writing.** For each task, before any draft exists, a request writer sees only the brief and the sample input; it never sees a skill. It writes, in order:
  - **10 matching** candidates: the task's job in varied words, some naming the input file, none naming a skill;
  - **15 look-alike** candidates: the same files but a different job.
- **Judging.** A separate judge sees the same material plus the candidates. It marks each look-alike *clearly a different job* or *arguably the same job*, and each matching candidate *in scope* or *not in scope*.
- **Selection.** Flagged candidates are dropped and the writer's order is kept. The first 8 matching and first 12 look-alike candidates are used. A task that cannot fill both lists is dropped at screening.
- **Fixtures.** Each request runs with the task's sample input, generated from the study seed, as its only file.

## Sealing

`manifest.json` records SHA-256 hashes of:

- this protocol;
- every task module and the ideal skills;
- every request file and judge record;
- the Skillforge commit (`de736ec`) and launcher;
- the Anthropic creator revision, tree and `SKILL.md`;
- the Claude Code version;
- the study seed.

Its own hash is archived before the first screening session. No draft is written before sealing. Every session re-checks the hashes, and any change halts the run.

## Budget and stops

**Ledger.** One cumulative ledger (`ledger.jsonl`) covers screening, drafting, correctness and skill choice, with a **$30 hard stop** (`--max-usd 30`).

**Reservations.** Every session reserves before it starts and settles at its reported cost, or at the full reservation if none is reported. Amounts are as in `protocol-proto.md` and `run-trigger.mjs`:

| Session | Reserved |
|---|---|
| Skillforge draft | $0.20 |
| Anthropic draft | $0.30 |
| Correctness trial | $0.03 |
| Skill-choice trial | $0.02 |

**Hold-back.** Spending is held back by whole units:

- the screening of one task;
- one study task (6 drafts, 8 correctness trials and 120 skill-choice trials; about $4.14 reserved).

A unit starts only if the amount spent, plus the remaining reservation of tasks already started, plus that unit's full reservation stays within $30. Otherwise the run stops cleanly before the unit.

**Expected spend:**

| Item | Estimate |
|---|---|
| Drafts | ≈ $10.3 |
| Skill choice | ≈ $6.1 |
| Correctness | ≈ $0.8 |
| Screening | ≈ $0.6 |
| **Total** | **≈ $18** |

**Early stop.** The verdict uses **complete tasks only**, and the results state how many of the 32 were complete and why the run stopped.

- With **24 or more** complete tasks, the rule above applies unchanged.
- With **fewer than 24**, only WORSE or INCONCLUSIVE can be reported. With fewer than 2, no bound can be computed and the verdict is INCONCLUSIVE.

Incomplete tasks are listed with their partial data and never pooled.

## Deviations

- Every deviation from this protocol is written into the results with its reason and the data it touched. This includes any change of tool version, model id, reservation, unscored-trial handling or task drop.
- **At most one disclosed restart.** After a harness fault, the run may resume once from the sealed manifest and the ledger. Units already closed are kept and never rerun. A started but unclosed unit is charged its reservation, and its task becomes incomplete. A second fault ends the run as an early stop.
- The protocol, tasks and requests are never changed after sealing. A change means a new study with new tasks.

## What is not claimed

- Nothing about Claude Code or any executor other than Copilot with Haiku 5.5.
- Nothing about improvement loops: Skillforge's repair, evaluation and description-optimizing steps are off, and Anthropic's creator gets one shot.
- Nothing about choosing between several installed skills: each skill is offered alone.
- Nothing about correct output for requests that leave the job under-specified. Correctness is measured only on the task's own request.
- Results apply to these 32 tasks, drafts from Sonnet 5.5 and the pinned creator versions. A BETTER verdict says Skillforge's first drafts trigger falsely less often here; it does not say they are better skills in every respect.
