# Look-alike study protocol (Copilot, first drafts)

Fixed before any development draft is written. The [published head-to-head study](../head-to-head/protocol.md) and the nine-task description-guidance pilot motivated this study. Neither's trial results are pooled with it.

## Question

In GitHub Copilot, do Skillforge's first drafts load **less often for look-alike jobs** than Anthropic skill-creator's first drafts, without materially reducing loads for matching requests or reducing correct output? On a separate development set, does the current description guidance reduce look-alike loads compared with the old guidance?

## Arms and pins

| Phase | Arm | Source |
|---|---|---|
| Development | Old | Skillforge at `f8ec0950b439682e40f1982c241dac3b2c4fc86f`. Both product-folder Git trees match those of the published study at `de736ec9a56a4daac6ec171335a88cfdcb6eb342`; the seal records and verifies both. |
| Development | Candidate | Skillforge at the candidate commit (default: HEAD when the holdout is sealed). Only the guidance selected by the development gate may advance to the final comparison. |
| Final | Skillforge | New first drafts from the frozen candidate. |
| Final | Anthropic | The published study's 96 archived Anthropic skill-creator first drafts, verified and re-used as-is. **No Anthropic draft is written or run in Claude Code in this study.** |
| Final, reported only | Calibration | The published study's 96 archived Skillforge first drafts, re-tested on the same new requests. This arm does not enter the verdict. |

- **Authoring:** New Skillforge drafts are written with Copilot `claude-sonnet-5.5` using `skillforge create --no-interview --max-repairs 0` with a 300 s timeout. The old and candidate arms each use their own clean Git worktree outside the checkout. The starting candidate's worktree is pinned at the holdout seal. A permitted revision must change `tools/copilot-skill-creator/prompts/author.md` and may also change files under `tools/copilot-skill-creator/tests/`. No other product files or files under `tests/benchmarks/creator-comparison/head-to-head/` may change. The revision has its own pin.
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
| First drafts per task | 2 old + 2 candidate, 32 new drafts | 3 new Skillforge + 3 archived Anthropic, 192 drafts in the comparison |
| Requests per task | 4 matching + 8 look-alike | 8 matching + 12 look-alike |
| Skill-choice trials | 32 × 12 = 384 | 192 × 20 = 3,840, plus 1,920 reported-only calibration trials |
| Correctness trials | 32, one per draft | 256, one per draft and one each for the ideal and no-skill controls per task |

**Skill choice.** One fresh session per request and draft, with the packet's `input.json` fixture. Use `skillforge trigger test --trigger-rule first-tool`. `loaded` means the first tool call selected that skill; a later load contributes only to the any-time rate.

**Correctness.** One fresh session on the task's own `makeCase(task, seed)` request, not one of the skill-choice paraphrases. Use `skillforge eval run --activation auto`, 180 s. `correct` means the output files match the answer key. `strict` also requires unchanged inputs, no extra files, and no writes outside the workspace.

**Order.** Seed the task order. Within a development task, freeze both drafts per arm before any of their executions. Within each set of drafts or trials, select the starting arm from the seed and task ID, then alternate arms; shuffle the request order with the task seed key and use it across all four drafts. Correctness goes before skill choice. In the final comparison, also interleave arms in a seeded order and run calibration after the primary comparison. Keep every draft as produced, frozen by digest before it is offered to Copilot.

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

Report the original failed-draft sensitivity: a lost, invalid, or never-written draft has zero correct outputs, matching loads, and false loads in the primary analysis. Also report the primary result with failed drafts left out; this does not change the verdict. A skipped or interrupted draft makes its task incomplete. A frozen draft needs scored correctness and at least 7 of 8 matching and 10 of 12 look-alike trials for its task to count. The dev gate instead requires every draft and every trial. Never replay a failed model session to fill a gap.

## Sealing and custody

- `run.mjs seal --stage holdout --study DIR` writes `holdout.json`. Commit those exact bytes, then check out that commit in a separate clean runner worktree and run `run.mjs seal --stage dev --study DIR` from there. Use that worktree's `run.mjs` and its own `look-alikes` directory for `--study` throughout the run; changes in the main checkout do not affect it. The development seal binds the same inputs and pins. The one eligible revision is sealed and run with `--revision` in a fresh run folder; it still binds the original holdout. Never overwrite a seal or reseal changed inputs.
- Development requests stay in `requests/dev` in the study folder. The runner reads final requests from `%LOCALAPPDATA%\look-alikes\final-requests` by default, or from the directory supplied by `--final-requests DIR` on the seal or run command. Each file is named `<task-id>.json`. Seals record their hashes without copying the files or recording the private directory.
- The seals record SHA-256 hashes of this protocol, every study module (including development tasks), the imported historical runner and task modules, request files, and the frozen draft inventory. Record both seeds, the worktree commits and product tree hashes, lockfile hashes, and the Copilot CLI and Node versions. Before each session, re-check the relevant seal, archive, worktree SHA and cleanliness, installed dependencies and versions. Any seal drift halts the study permanently.
- The coordinator prepares linked worktrees outside the checkout at `%LOCALAPPDATA%\look-alikes\worktrees\<arm>-<sha12>` (`--worktrees` overrides the parent directory at seal) and runs `npm ci --ignore-scripts` in each `tools\copilot-skill-creator`. The runner checks but never installs or creates a worktree. Record the exact worktree pin used for each session.
- Records and receipts go in a private run folder outside the repo and the worktrees. The public registration contains digests, not model transcripts or final request text. Use byte-exact copies of archived skills; verify each frozen tree and the skill actually offered for the trial. A checkout change cannot replace the arm from a different SHA.

## Budget and stops

Run `run.mjs dev --study DIR --run DIR --max-usd N --dry-run` first. It prints the counts and reservation costs without launching anything. Any paid run requires explicit approval and `--authorize-ai-use`. The caps are **$10 per development run** (at most $20 with a revision) and **$30 for the final run**, including calibration. A full development run reserves $15.04 in total before settlements; the final comparison reserves $103.68, plus $38.40 for calibration. These are sums of conservative per-session reservations, not cost forecasts or sums to pay upfront.

| Session | Reserve |
|---|---|
| Skillforge draft | $0.20 |
| Correctness trial | $0.03 |
| Skill-choice trial | $0.02 |

One cumulative `ledger.jsonl` per run directory reserves before each launch and settles at reported cost (or the full reservation if unreported). Do not start a session whose reservation would take spending over `--max-usd`. An above-reservation charge is recorded; reaching the cap prevents further spending. Resume from the original directory and cap without replaying settled units. A reserved but unsettled unit is charged its reservation and recorded as interrupted, never replayed. Before removing a stale process lock, establish that the launcher and its children are no longer running, and disclose the interruption.

An unscored trial is a started trial with no attributable score, including infrastructure failure, wrong or unproved model, or a host timeout. Stop after three unscored trials in a row or, once 100 trials have started, if more than 5% are unscored. Stop immediately for broken custody, unproved cleanup or a `stop.json`. A run with `stop.json` cannot resume. A `stop.json` in the study folder halts the whole study. `run.mjs gate --run DIR` can still report a partial development run.

## Reporting and limits

Report the development gate and counts, any revision and its dev-only rationale, the final verdict and all bounds, the failed-draft sensitivity, per-task and per-draft results, any-time loads, strict correctness, and control correctness. Show calibration separately. Disclose unscored trials, failed or never-started drafts, incomplete tasks, interruptions, models, spend, and stops. Publish a new record even if it is inconclusive; never modify the earlier study or omit inconvenient results.

This applies to single skills in GitHub Copilot Haiku 5.5, the pinned creators' first drafts, and these tasks and requests, not to other hosts, skill competition, repairs, or overall skill quality. The new requests avoid reusing the measured prompts; the final tasks themselves are not fresh. With 32 tasks, the design can reliably detect a gap of about four points under the earlier study's variability; a smaller improvement may be inconclusive.
