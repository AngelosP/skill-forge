# Look-alike study protocol (Copilot, first drafts)

Fixed before any development draft is written. This fresh study is `look-alikes-retry-20261203`, the second restart of `look-alikes-followup-20261202`: it retries the halted `look-alikes-restart-20261203`, which restarted the halted follow-up. It does not modify or reuse either study's seals or the abandoned `look-alikes` seal. The [published head-to-head study](../head-to-head/protocol.md) and the nine-task description-guidance pilot motivated this study. Neither's trial results are pooled with it.

## Restart of look-alikes-followup-20261202

The follow-up study's initial paid development run stopped for good on a custody check for draft `inscription-rubbing-match:old:1`, after $0.979537 (about $0.98) of settled charges; 3 of its 8 development tasks had finished by then. The pinned tool shortens its record-folder names to 24 characters, while the pinned draft collector expects the full task ID, so every draft of that 25-character task would have failed the same way. The restart, `look-alikes-restart-20261203`, was decided before any outcome of the stopped run was inspected, and none has been; only its ledger costs and the failing unit's files were examined.

What the restart changed, all kept in this study:

- The study ID, and the private final-request, packet and worktree paths named after it.
- Development task `inscription-rubbing-match` is now `rubbing-catalogue-match`. Its brief differs only in the skill name it asks for; its requests, answer keys and ideal skill are otherwise unchanged. Its fixtures are still generated from the old ID, so its trial fixture, answer keys and blind-key cases are byte-identical. Its seeded task position, starting arm and request order now come from the new ID.
- Both seals, every sealed open (paid development runs and the final stage) and the development dry run refuse any task ID the tool would not keep whole in a record-folder name: only lowercase letters, digits and single hyphens, at most 24 characters.
- The holdout seal refuses, before writing anything, unless the final request files have exactly the IDs and SHA-256 hashes recorded in the follow-up study's committed `holdout.json`. A refusal names only the count and file names of the requests that differ.

Everything else was unchanged: arms, pins, models, seeds, development and final requests, counts, gate, decision rule and caps. The same 32 unpublished final requests are reused, as the holdout seal checks. The stopped run's spend and partial results are reported separately alongside this study's results and are never pooled with them. The follow-up study is halted and stays unchanged.

## Restart of look-alikes-restart-20261203

The restart's initial paid development run stopped for good after $1.479559 of settled charges, with 329 of its 448 units settled: 5 of its 8 development tasks were complete and the sixth was in progress. The stop was a custody check on skill-choice trial `handbell-bench-order:old:1:positive-p04`: `trigger cleanup not proved`. That launch exited with code 1, printed nothing on stdout and left an empty sandbox and no run record. Its stderr was the tool's model pre-flight failure, `skillforge: Model: The model list could not be read: …` (the model catalog request had timed out), followed by that check's hint. With nothing on stdout the runner could not read a cleanup report, so it stopped as for any unproved cleanup; the draft and correctness collectors would have stopped the same way. This retry was decided before any outcome of the stopped run was inspected, and none has been; only its ledger costs and the failing unit's files were examined. The stopped run's spend and partial results are reported separately alongside this study's results and are never pooled with them. The restart is halted and stays unchanged.

**Not-started launches.** A tool launch, whether a draft (`skillforge create`), a correctness trial (`skillforge eval run`) or a skill-choice trial (`skillforge trigger test`), is *not started* only if all of these hold:

- the launcher exited normally with exit code 1;
- stdout is empty;
- stderr is exactly one of the tool's two network pre-flight failures, `skillforge: Model: The model list could not be read: <reason>` or `skillforge: Authentication: The authentication status could not be read: <reason>`, with a one-line reason, then that check's fixed hint line and nothing after it;
- the unit's output folder does not exist (for a draft, neither its authored nor its frozen skill folder), its sandbox is missing or empty, and for a draft no tool record exists.

A not-started launch is launched again within the same ledger unit and reservation after 30 s, and again after 120 s, so at most 3 launches in all. The per-session stop and seal checks run before every launch; the unit's one reservation covers all its launches. The unit receipt records each attempt: its number, whether it was not started and which pre-flight check failed; earlier attempts' stdout and stderr are kept beside the unit's files. If a launch gets past the pre-flight, the unit is scored, or breached, exactly as any other unit. If all 3 launches are not started, the unit is unscored with the reason `not started: pre-flight failed 3 times`, not a custody breach. It settles at its reservation, because no launch reported a cost, and counts towards the unscored stops. A draft that never started makes its task incomplete; it is not a failed draft. A launch that misses any part of the rule keeps the existing handling, including the custody stops. Dry-run previews are unchanged.

**Why no prompt was sent.** The evidence is in the pinned tool, identical at both arm pins, under `tools/copilot-skill-creator/src/`:

- `create` runs the pre-flight (`cli/commands/create.ts:290-295`) before it starts the authoring run that writes the record (`319-323`). `eval run` and `trigger test` run it (`evals/executor.ts:585-591`) before `initializeBenchmark` creates the output folder (`598`). Dry-run previews return before the runtime is even loaded (`create.ts:283-288`, `cli/commands/benchmark.ts:441-461`), so they never run the pre-flight.
- The pre-flight asks the runtime whether sessions can run without sending a prompt (`doctor/gate.ts:79-84`). It removes its temporary workspace either way, then throws on the first failed check as `<check>: <detail>`, the hint, and one more line for each leftover (`gate.ts:105-121`; `runtime/isolation/leftover.ts:94-96`).
- The runtime check may open one probe Copilot session, even after the model list failed, and sends it no prompt (`runtime/copilot/runner.ts:573-595`). It always reaches its cleanup (`runner.ts:611`), which tries to disconnect and delete that probe session and stops the Copilot CLI, force-stopping it if needed (`runner.ts:625-674`). A runtime not confirmed stopped, or a workspace not removed, becomes a leftover line (`leftover.ts:43-66`), which the rule excludes. A probe session that could not be deleted adds no line, so its deletion is attempted but not proved.
- The two messages are at `doctor/checks.ts:137-144` and `174-181`. A probe failed by the Copilot SDK exits with code 1 (`utils/errors.ts:5`, `65`), after the CLI prints `skillforge: <message>` on stderr (`cli/main.ts:139-140`).

So in a not-started launch no prompt reached a model, the tool reported its Copilot CLI stopped and its temporary workspace removed, and nothing was left in the unit's output, record or sandbox folders. A probe session may have been opened and its deletion is not proved, but it was sent no prompt, so no model trial ran. Launching again does not replay a failed model session, because no model trial took place. Everything else is unchanged from the restart: task IDs, arms, pins, models, seeds, development and final requests, counts, gate, decision rule, reservations, caps and both seal checks.

## Question

In GitHub Copilot, do Skillforge's first drafts load **less often for look-alike jobs** than Anthropic skill-creator's first drafts, without materially reducing loads for matching requests or reducing correct output? On a separate development set, does the current description guidance reduce look-alike loads compared with the old guidance?

## Arms and pins

| Phase | Arm | Source |
|---|---|---|
| Development | Old | Skillforge at `f8ec0950b439682e40f1982c241dac3b2c4fc86f`. Both product-folder Git trees match those of the published study at `de736ec9a56a4daac6ec171335a88cfdcb6eb342`; the seal records and verifies both. |
| Development | Candidate | Skillforge at `9f08aed2e3bb95884c20a618fb2a78ad89c0082e`. Only a gate-approved development seal may advance to the final comparison. |
| Final | Skillforge | Three new first drafts per task, authored and executed by the exact candidate commit selected by the development gate. If a revision is selected, both final authoring and execution use that revision commit. |
| Final | Anthropic | The published study's 96 archived Anthropic skill-creator first drafts, verified and re-used as-is. **No Anthropic draft is written or run in Claude Code in this study.** |
| Final, reported only | Calibration | The published study's 96 archived Skillforge first drafts, re-tested on the same new requests. This arm does not enter the verdict. |

- **Authoring:** New Skillforge drafts are written with Copilot `claude-sonnet-5.5` using `skillforge create --no-interview --max-repairs 0` with a 300 s timeout. The old and candidate arms each use their own clean Git worktree outside the checkout. The initial candidate worktree is pinned to the exact commit above; the runner/harness commit is separate. A permitted revision must change `tools/copilot-skill-creator/prompts/author.md` and may also change files under `tools/copilot-skill-creator/tests/`. No other product files or files under `tests/benchmarks/creator-comparison/head-to-head/` may change. The revision has its own pin.
- **The shared brief:** Use the published study's `brief(task)`, including the no-commands sentence. Record the brief's byte digest and verify the bytes sent to each arm against the recorded author prompt. An arm's author template is read from its own worktree. The final Skillforge briefs are identical to the shared brief underlying the archived Anthropic drafts.
- **Execution:** Both phases use one executor per comparison, the candidate's pinned Skillforge, in GitHub Copilot with `claude-haiku-5.5`. Verify the observed model, not just the requested model. No run offers two skills. No re-drafting, repair or description optimization is allowed.
- **Controls:** For final correctness only, test each task once with its frozen ideal skill and once with no skill. There are no development controls or new screening trials.

## Tasks and requests

- **Development:** Eight new tasks unrelated to the 32 published tasks, the unused and excluded study tasks, and earlier prototypes or pilots. Generate fixtures and the correctness answer keys with `look-alikes-dev-20261129`.
- **Final:** The same 32 tasks selected in the published study, in seeded order. Generate the packets and trial fixtures with `look-alikes-20261129`. The tasks are reused; the requests are new.
- **Writing:** Give each writer packets outside the repository containing only the task brief and its sample input. Never give the writer a skill, a description, older requests, or results. The writer makes 10 matching and 15 look-alike candidates per task. Matching requests ask for the same result in varied words, including paraphrases. Look-alikes use the same data but ask for a different result, including neighboring jobs and partial steps. No request names the skill, and a look-alike does not name a required output file.
- **Judging and selection:** A separate judge sees the same packets plus the candidates, never a draft. The judge rejects matching requests that are out of scope and look-alikes that could reasonably be the task. Keep eligible requests in writer order: the first 4 matching and 8 look-alikes for each development task, or 8 and 12 for each final task. Fill any shortfall before sealing, under the same blind procedure; no replacement after sealing.
- **Holdout:** Seal all final request bytes before any development draft. Commit `holdout.json`, which records hashes, not the final request text. Only development requests go in the repository before the final run. The coordinator keeps final requests in a private directory outside the repository and all its worktrees. Give the `author.md` editor only the development gate's evidence and the prompt to revise, in a workspace without the final requests or packets. After the final run, verify the final request bytes against the holdout hashes and publish them with the study record. If the study ends without a final run, report why without publishing the final request text.

## Design

| Item | Development | Final |
|---|---|---|
| Tasks | 8 | 32 |
| First drafts per task | 2 old + 2 candidate, 32 new drafts | 3 new Skillforge + 3 archived Anthropic, 192 drafts in the comparison; 96 archived Skillforge drafts for separate calibration |
| Requests per task | 4 matching + 8 look-alike | 8 matching + 12 look-alike |
| Skill-choice trials | 32 × 12 = 384 | 192 × 20 = 3,840, plus 1,920 reported-only calibration trials |
| Correctness trials | 32, one per draft | 256: 192 comparison drafts plus one ideal-skill and one no-skill control per task |

**Skill choice.** One fresh session per request and draft, with the packet's `input.json` fixture. Use `skillforge trigger test --trigger-rule first-tool`. `loaded` means the first tool call selected that skill; a later load contributes only to the any-time rate.

**Correctness.** One fresh session on the task's own `makeCase(task, seed)` request, not one of the skill-choice paraphrases. Use `skillforge eval run --activation auto`, 180 s. `correct` means the output files match the answer key. `strict` also requires unchanged inputs, no extra files, and no writes outside the workspace.

**Order.** Seed the task order. Within a development task, freeze both drafts per arm before any of their executions. Within each set of drafts or trials, select the starting arm from the seed and task ID, then alternate arms; shuffle the request order with the task seed key and use it across all four drafts. Final candidate drafts are completed before final trial execution. Correctness goes before skill choice. Interleave Skillforge and Anthropic final trials in a seeded order. Run calibration only after the primary comparison. Keep every draft as produced, frozen by digest before it is offered to Copilot.

## Development gate

Apply the first matching rule:

1. **INCONCLUSIVE (incomplete)** unless all 32 drafts are frozen and every draft has all 13 trials scored.
2. **INCONCLUSIVE (floor)** if both arms have at most 2 false loads out of 128 look-alike trials per arm.
3. **ADVANCE** if old minus candidate false loads is at least 6, candidate has strictly fewer false loads on at least 4 of the 8 tasks, the sum of per-task matching-load losses is at most 1, and the sum of per-task correctness losses is at most 1. In each sum take `max(0, old − candidate)` per task before adding; gains cannot cancel losses.
4. **NOT ADVANCED** otherwise. Permit one targeted revision only if on at least 2 tasks at least one look-alike request loaded both candidate drafts. `gate.json` lists the task and request pairs that meet this condition.

An initial ADVANCE or INCONCLUSIVE freezes the current candidate guidance for final. NOT ADVANCED with evidence allows one targeted revision by someone who never sees the final requests, followed by one fresh development run against old, with both arms re-drafted under the same rule and the same development requests. No ADVANCE in the revision run, or NOT ADVANCED without evidence in the initial run, ends the study without a final comparison. Report the reason either way.

## Final measures and decision rule

Use the published [head-to-head analysis](../head-to-head/operator-analysis.mjs)'s `analyse()` unchanged. Pool each creator's scored trials within each task and weight each complete task equally. Use one-sided 95% paired t bounds:

- Primary: Anthropic minus Skillforge false-load rate; lower bound must be above 0 points.
- Matching-load guard: Skillforge minus Anthropic; lower bound must be above −5 points.
- Correctness guard: Skillforge minus Anthropic; lower bound must be above −10 points.

The verdict is **WORSE** if either guard's upper bound is below its margin; otherwise **BETTER** if the primary and both guards pass, **NOT WORSE** if only both guards pass, or **INCONCLUSIVE** otherwise. Below 24 complete tasks only WORSE or INCONCLUSIVE is possible. Below 2 tasks, bounds are undefined.

Report the original failed-draft sensitivity: a lost, invalid, or never-written draft has zero correct outputs, matching loads, and false loads in the primary analysis. Also report the primary result with failed drafts left out; this does not change the verdict. A skipped, interrupted or never-started draft (every launch stopped at the pre-flight) makes its task incomplete. A frozen draft needs scored correctness and at least 7 of 8 matching and 10 of 12 look-alike trials for its task to count. The dev gate instead requires every draft and every trial. Never replay a failed model session to fill a gap.

## Final-stage selection and custody

The final command accepts only an explicitly written development gate whose run binding and seal agree. An initial gate is eligible only when it says **ADVANCE** or **INCONCLUSIVE**; an eligible revision must say **ADVANCE**. A revision that fails to advance, or an initial **NOT ADVANCED** gate, cannot be selected. The selected candidate commit must equal the seal and gate pins. Each final session rechecks the selected gate receipt and seal, the committed holdout, all relevant worktree commits and cleanliness, installed dependency pins, archive integrity and request hashes. The candidate worktree selected from the development seal is used for both authoring and execution.

The final runner reuses the existing draft executor, first-tool trigger collector, correctness collector and `operator-analysis.mjs` `analyse()` unchanged. It adapts the receipts to that analysis format. Each task's ideal-skill correctness session is paired with the no-skill control in the same executor invocation; both outputs are retained as separate controls. The 96 archived Skillforge drafts are tested on trigger requests after the primary comparison and are reported separately, never pooled into `analyse()` or the verdict.

Complete and commit every final-stage source file before making the fresh holdout seal. Complete request selection before that seal, because packet ingest and selection are disabled once it exists. Commit the holdout bytes exactly, then create the development seal from a clean runner worktree. The seal names this study's distinct `STUDY_ID`, hashes its own source and request inputs, and does not include final request text or the private directory name.

## Sealing and custody

- `run.mjs seal --stage holdout --study DIR` writes this fresh folder's `holdout.json`. Commit those exact bytes, then check out that commit in a separate clean runner worktree and run `run.mjs seal --stage dev --study DIR` from there. Use that worktree's runner and its own `look-alikes-retry-20261203` directory for `--study` throughout the run; changes in the main checkout do not affect it. The development seal binds the same inputs and pins. The one eligible revision is sealed and run with `--revision` in a fresh run folder; it still binds the original holdout. Never overwrite a seal or reseal changed inputs.
- Development requests stay in `requests/dev` in the study folder. Final requests are privately bound to `%LOCALAPPDATA%\look-alikes-retry-20261203\final-requests` by default, or `~/.local/share/look-alikes-retry-20261203/final-requests` when `LOCALAPPDATA` is absent (an explicit `--final-requests DIR` may override either path). The directory and request files must be owner-private on POSIX or pass the runner's Windows DACL check; insecure existing paths are rejected rather than repaired. Packet ingest/selection applies the same checks to final packet roots and explicit `--requests` overrides. Each final request file is `<task-id>.json`. Seals record request hashes, not the request text or private directory. Failure messages, stop records and final results redact private request paths. Do not copy or disclose final requests into the checkout.
- The seals record SHA-256 hashes of this protocol, every study module (including development tasks), the imported historical runner and task modules, request files, and the frozen draft inventory. Record both seeds, the worktree commits and product tree hashes, lockfile hashes, and the Copilot CLI and Node versions. Before each session, and before each relaunch of a not-started launch, re-check the relevant seal, archive, worktree SHA and cleanliness, installed dependencies and versions. Any seal drift halts the study permanently. This folder's tests also import sibling modules under `tests/benchmarks/creator-comparison/` (`../execute-study.mjs`, `../claude-native.mjs`, `../delivery/checker.mjs`, modules in `../head-to-head/` and the follow-up study's `tasks-dev.mjs`) and read two committed sibling records (`../head-to-head/study-results.json` and the follow-up study's `holdout.json`). The seals hash the imported modules; the records are frozen. The tests rely on all of them as they stand at the sealed commit.
- The coordinator prepares linked worktrees outside the checkout at `%LOCALAPPDATA%\look-alikes-retry-20261203\worktrees\<arm>-<sha12>` (`--worktrees` overrides the parent directory at seal) and runs `npm ci --ignore-scripts` in each `tools\copilot-skill-creator`. The runner checks but never installs or creates a worktree. Record the exact worktree pin used for each session.
- Records and receipts go in a private run folder outside the repo and the worktrees. The public registration contains digests, not model transcripts or final request text. Use byte-exact copies of archived skills; verify each frozen tree and the skill actually offered for the trial. A checkout change cannot replace the arm from a different SHA.

## Budget and stops

Run `run.mjs dev --study DIR --run DIR --max-usd N --dry-run` first. After an eligible development gate, run `run.mjs final --study DIR --dev-run DIR --run DIR --max-usd 30 --dry-run` to preview the final plan. Neither dry run starts sessions. Any paid run requires explicit approval and `--authorize-ai-use`. The caps remain **$10 per development run** (at most $20 with a revision) and **$30 for final, including calibration**. A full initial development plan has $15.04 in nominal reservations before settlements; final has $142.08 in nominal reservations: $19.20 for 96 candidate drafts, $7.68 for 256 correctness sessions, $76.80 for 3,840 primary trigger sessions and $38.40 for 1,920 calibration sessions.

These reservation sums are not a cost forecast, an upfront charge or a guarantee of maximum actual spend. The ledger reserves sequentially before each paid unit and settles at reported cost (using the full reservation when cost is unreported); settled under-reservations release budget. A launched session can cost more than its reservation, including enough to exceed the remaining cap. The runner records that actual charge and stops before dispatching another unit, but cannot prevent or bound that final overrun. Reports must state actual charges and any cap overrun; never describe these caps as guaranteed maximum spend.

| Session | Reserve |
|---|---|
| Skillforge draft | $0.20 |
| Correctness trial | $0.03 |
| Skill-choice trial | $0.02 |

One cumulative `ledger.jsonl` per run directory reserves before each paid unit and settles at reported cost (or the full reservation if unreported). Do not dispatch a unit whose reservation would take current settled spend over `--max-usd`. An above-reservation charge is recorded; an over-cap settlement stops the run and prevents further dispatch, but the overshoot itself is not preventable. Resume only from the original directory and cap without replaying settled units. A reserved but unsettled unit is charged its reservation and recorded as interrupted, never replayed. A cap-exhausted or no-progress run writes an explicit stopped/incomplete result, never a success-shaped completion. Before removing a stale process lock, establish that the launcher and its children are no longer running, and disclose the interruption.

An unscored trial is a started trial with no attributable score, including infrastructure failure, wrong or unproved model, a host timeout, or 3 launches that were all not started. A never-started draft counts as an unscored trial for these stops. Stop after three unscored trials in a row or, once 100 trials have started, if more than 5% are unscored. Stop immediately for broken custody, unproved cleanup or a `stop.json`; a not-started launch is not treated as unproved cleanup, because no prompt was sent and the tool reported its runtime stopped and its temporary workspace removed before it exited. A stop or seal drift found before a relaunch stops the run as it does before any unit, and the unit settles as interrupted. A run with `stop.json` cannot resume. A `stop.json` in the study folder halts the whole study. `run.mjs gate --run DIR` can still report a partial development run.

## Reporting and limits

Report the development gate and counts, any revision and its dev-only rationale, the final verdict and all bounds, the failed-draft sensitivity, per-task and per-draft results, any-time loads, strict correctness, and control correctness. Show calibration separately, counting never-started calibration trials apart from started ones. Disclose unscored trials, relaunched not-started launches, failed or never-started drafts, incomplete tasks, interruptions, models, spend, and stops. Publish a new record even if it is inconclusive; never modify the earlier study or omit inconvenient results.

This applies to single skills in GitHub Copilot Haiku 5.5, the pinned creators' first drafts, and these tasks and requests, not to other hosts, skill competition, repairs, or overall skill quality. The new requests avoid reusing the measured prompts; the final tasks themselves are not fresh. With 32 tasks, the design can reliably detect a gap of about four points under the earlier study's variability; a smaller improvement may be inconclusive.
