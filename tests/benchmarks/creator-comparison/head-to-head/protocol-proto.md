# Head-to-head prototype protocol

This protocol compares two skill creators on GitHub Copilot: **Skillforge** and **Anthropic's skill-creator** (the pinned copy used by the trigger study). Each creator writes first drafts from the same brief. Every frozen draft is then used in Copilot, and the delivery checker grades the files it produces.

## Design

| Step | Skillforge | Anthropic skill-creator |
|---|---|---|
| Authoring host | Copilot, `skillforge create --no-interview --max-repairs 0` (exactly as in the delivery study) | Claude Code (its home host), pinned binary and pinned creator, one shot |
| Authoring model | `claude-sonnet-5.5` | `claude-sonnet-5-5` (Claude Code's id for Sonnet 5.5); any other observed model fails the draft |
| Limit | 300 s | 300 s, CLI budget $0.15 |
| Drafts | N per task (prototype N = 2), each frozen and hashed before any execution | same |
| Execution | Copilot, `claude-haiku-5.5`, `skillforge eval run`, R repeats per draft | same |
| Control | no skill, R repeats per task | (shared) |
| Ideal skill (optional) | a supplied, hand-written skill per task, frozen by digest, no authoring session, R repeats | (shared) |

- **Primary outcome:** *correct*, meaning the output files match the answer key exactly. *Strict pass* is reported as well.
- **Drafts are not repaired.** No draft is changed in any way. Copilot acceptance is recorded with `skillforge validate`; an eval preview that refuses a draft is recorded as `copilot-rejected`.
- **No normalisation step exists.** None was needed: extra frontmatter fields and extra folders are recorded as they are.

## The brief and the host wrappers

Both creators get `brief(task)`: the task description, then the delivery study's authoring request with one added sentence, identical for both creators and part of the brief (not a wrapper):

> The agent that will use this skill can read and write files in its working folder but cannot run commands, scripts or programs, so the skill must work through instructions alone.

It was added for the screening run, after the first prototype's drafts leaned on scripts that the executor cannot run. It sits just before "One draft only, with no follow-up questions or revisions." The brief therefore no longer equals delivery's `authorPrompt`, and every brief hash changed (`briefSha256` in `plan.json`; first 16 hex digits shown):

| Task | Before (prototype run) | After (screening run onward) |
|---|---|---|
| league-table | b65312f6349f052f | 64955a1a3d54c9a2 |
| reorder-plan | 766eb0363cabfe8a | 165f42ab64083a5e |
| config-drift | 1efb9d17e713fedd | da477188cae6cb53 |
| api-throttle-audit | e7a7840787050d1f | e0aa339a5f683fc1 |
| bakeoff-scores | ff3ea993964330fe | dfbd31e0bb730fa6 |
| tile-order | cbcd8e4e942a85f7 | 5b1eadfa78f94550 |

The only wrapper differs by host:

- **Skillforge:** the brief exactly as written. Skillforge's own author template wraps it, as in the delivery study, and `--out` names the folder.
- **Anthropic:** `/skill-creator ` + brief + `\n\nSave the skill's files under the precreated <task>/ folder in your working directory.`
  - The slash command makes sure the creator loads.
  - The folder sentence is needed because nothing else tells Claude Code where to save the skill. The workspace holds only that empty folder.

## Attesting that the creator was activated

A slash command leaves no tool call. Claude Code puts the skill's text directly into the user turn. Activation is therefore attested from the session's context-usage report, taken before and after the turn:

- The user-message tokens grew by at least 6,000 more than the prompt itself can explain. The measured injection was 8,430 tokens.
- Alternatively, the model called the Skill tool for the creator.

If the report is missing, the attempt is a retryable harness rejection. If there is evidence but no activation, the draft fails as `creator-not-activated`.

## Draft losses and retries

The following count as losses for that creator and are never retried:

- timeout
- session error
- wrong model
- no `SKILL.md`
- creator not activated
- the context guard tripping

Only harness-side rejections are retried, once. For Skillforge these are `harness`, `description-mangled`, `preflight-failed` and `collection`; for Anthropic, missing activation evidence or a host rejection. A breach of the file boundary stops the run.

When the guard stops an Anthropic session, the shared harness must prove the Claude process tree has shut down. It allows 6 s for that proof; two Haiku-authored drafts in the lever round missed it after real traffic and turned a draft loss into a run-halting breach. Head-to-head authoring now waits 20 s for that proof (the shared default stays 6 s, so the trigger and delivery studies are unchanged). The hard-task run had no guard stops, so the longer window is not yet exercised live.

## Spend control

`--authorize-ai-use` and `--max-usd` are required for a live run. `dry-run` starts no model session.

Before each session, the runner reserves money against the ceiling. When the session ends, the reservation is settled at the reported cost, and everything is recorded in `ledger.jsonl`:

| Session | Reserved | Settled at |
|---|---|---|
| Skillforge draft | $0.20 (delivery maximum) | Copilot-reported AI credits × $0.01 |
| Anthropic draft | $0.30 | Claude's `total_cost_usd` |
| Execution | $0.03 per session | reported credits × $0.01 |
| Ideal skill | nothing (no session) | — |

- **Unreported cost.** A session with no reported cost is charged its full reservation.
- **Interrupted units.** A unit that was claimed but never closed is charged its reservation and is not replayed.
- **Pause after the first Anthropic draft.** If it costs more than $0.60, or reports no cost, the run pauses (`pause.json`). It goes on only with `--continue-after-pause`.

**Why $0.30 for an Anthropic draft.** In the first prototype the six Anthropic drafts cost $0.066–$0.070 each and their largest context was about 20k tokens. The settings are sized from that:

- **CLI budget $0.15**, about 2× the most expensive draft seen. A draft that hits it ends with `error_max_budget_usd` and counts as a loss (`budget-stop`).
- **Context guard 60k tokens**, about 3× the largest context seen. The runner interrupts a draft that passes it.
- **One overrun turn, about $0.15.** Claude Code checks its budget only between turns, so one turn can run past it. That turn is estimated at the guarded 60k context read from cache ($0.006), 25k fresh tokens written to cache ($0.06) and half the 16k output cap ($0.08).

$0.15 + $0.15 = $0.30. The overrun turn is an **estimate, not a hard bound**. If a draft settles above its reservation, the ledger records the true cost and flags the difference as `overrunUsd`. Every later reservation is checked against that true spend, so the ceiling can be exceeded by at most that one overrun.
## Execution

- **Frozen drafts only.** Every frozen draft runs with `skillforge eval run`: `--activation auto --repeats R --timeout 180 --seed <derived> --concurrency C`.
- **Control.** The control runs once per task, as `--baseline none`, alongside the first frozen skill of that task (the ideal skill when there is one). Later skills use `--skip-baseline`.
- **Ideal skill arm.** With `--ideal-skills <dir>`, the folder `<dir>/<task>/` is that task's ideal skill. Its tree digest is bound into the plan; the runner copies it into `drafts/<task>/ideal-1/frozen/`, checks the digest, runs `skillforge validate`, and executes it exactly like a creator draft. No authoring session runs and nothing is charged. A changed ideal skill no longer matches the plan, and the run refuses.
- **Concurrency.** If any trial cannot be scored while running at concurrency above 1, the runner drops to concurrency 1 for the rest of the run.

**Finding: skill scripts never run in this setup.** `skillforge validate` reports `SCRIPTS_BUNDLED`: "Evaluations expose no shell tool, so these are never run by skillforge". Scripts inside either creator's drafts are recorded, but the executor in `skillforge eval` cannot run them. A draft that depends on its scripts is judged on what the model does without them.

## Diagnostic levers (not part of the design)

These options exist to test whether a different model separates the creators. The defaults leave the design unchanged: Sonnet 5.5 authors, Haiku 5.5 executes.

- **`--executor-model <copilot id>`.** The model that uses the skills. It is bound into the plan, passed to `skillforge eval run --model`, and every check that used to expect Haiku 5.5 now expects it instead: the eval preview, the manifest, and each trial's model and token-usage models. Copilot's model list was read through the SDK (`listModels`). The two cheapest small models outside the Claude family, priced like Haiku 5.5, were **gpt-6-luna** and **mai-code-2-flash**. Neither can be used: in Copilot both offer a search tool named `rg` instead of `grep`, and `skillforge eval` refuses any session whose tools fall outside its allowed set (`skillforge doctor --model <id>` shows this for free). Every GPT model checked (gpt-6-luna, gpt-5.6-luna) does the same. **mai-code-1.1-flash** (twice the price of Haiku 5.5) passes and was used. The next options that pass (claude-haiku-4.5, gemini-4-hydrogen, grok-4.6) cost 10 to 20 times as much as Haiku 5.5 per token.
- **`--author-model sonnet|haiku`.** Both creators author on the chosen model: Skillforge in Copilot (`claude-haiku-5.5`), Anthropic's creator in Claude Code (`claude-haiku-5-5`). The Claude Code id was checked with a one-word probe: the start, reply and result messages all named `claude-haiku-5-5`. Anthropic drafts are attested exactly as for Sonnet: any other observed model fails the draft. **Finding:** on Haiku, Claude Code's Glob tool fails in the sandboxed host (`EUNKNOWN uv_spawn`); Haiku then reaches for Bash or for the staged creator folder, the guard stops the session, and the forced shutdown misses its 6-second proof window. Each such draft is recorded as a breach (a loss), and the run stops until an operator reviews it (`stop-reviewed-<n>.json`). Skillforge's run reuses the delivery study's checks, which expect Sonnet 5.5. A small adapter swaps the model in the command line and, only when every model record of the session names the requested model, presents those records to the checks as the pinned one. A session that ran on any other model still fails. The brief and the budgets do not change.
- **`--reuse-drafts <earlier base>`.** Re-executes the frozen skills of an earlier run, including its ideal skills, with no authoring session. The earlier run's plan digest and lock are checked. Each re-used skill must have been frozen there, and its digest is bound into the new plan. The copy is checked against that digest before validation, and the original authoring cost, model and activation are kept on the receipt under `original`.

## Pilot options

- **`--control-repeats K`.** The control runs K times instead of R (K < R). `skillforge eval run` gives both arms the same number of repeats, so the unit that carries the control runs K paired trials, then R−K skill-only trials in `runs-2/`. Rows carry `runs` and `trial`; repeats stay numbered 1..R. K is bound into the plan only when it differs from R, so earlier plans keep their digest.
- **`--hold-back-usd X`.** A new draft starts only if spent + its reservation + X stays within `--max-usd`. Otherwise every remaining draft is recorded as `skipped` (not a loss), and the frozen drafts are still executed. The summary lists skipped drafts separately from failures.

**Pilot finding (dev set, seed 20261206, never part of the study).** Six example-driven tasks, 3 drafts per creator per task. Every one of the 36 drafts states every hidden rule correctly. Skillforge 36/36 correct, Anthropic 35/36, ideal 10/12, control 0/6. The three misses were all executor slips on correct skills. Spend $2.06, all settled at reported cost.



## Records

| File | Contents |
|---|---|
| `plan.json` | The planned run |
| `lock.json` | Every draft's outcome and digest, written before any execution |
| `drafts/<task>/<creator>-<n>/receipt.json` | Creator, observed model, cost, duration, activation, files, frontmatter fields, scripts, Copilot validate result, attempts |
| `exec/<task>/<creator>-<n>/receipt.json` | One row per trial: draft, repeat, delivered / correct / strict, skill loaded, cost, duration |

`node run.mjs summary --base <dir>` prints, for each task:

- creator × draft × repeat, plus the control;
- agreement on *correct* between repeats of one draft, compared with agreement between different drafts;
- costs.
