# Description-rule trigger study (Claude Code, first drafts)

## Question

Does a different first-draft description rule make Claude Code (2.1.326, Haiku 4.5) load Skillforge-written skills more often, without making Copilot pick them less often?

Earlier panels (`seat-routing/RESULTS.md`, `followup/RESULTS.md`) found that the same skill body was loaded 10/10 with Anthropic's one-line description but 4/8 with Skillforge's. Anthropic's description named what the user provides and the files the request mentions; Skillforge's named only the goal. Those panels were small (8 full tasks), and the same description bytes ranged from 4/8 to 6/8, so they could only detect very large effects. This study measures the trigger decision alone, with many more short sessions.

## Arms

All three arms of a skill use the **same body and supporting files**: the ones from the current Skillforge first draft. Only the `description` in the frontmatter differs. Each arm's description is taken from its own first draft, and the frontmatter is re-rendered as `name` plus a JSON-quoted `description`, so formatting is identical across arms.

| Arm | Where the description comes from |
| --- | --- |
| `current` | `skillforge create` with the shipped `author.md` (rule 2: start with "Use this skill when…", state the user's goal). |
| `candidate` | `skillforge create` with `author-description-v2.md`, which differs from the shipped prompt only in the first line of rule 2. |
| `anthropic` | Anthropic's pinned official skill-creator (rev `2dd6bcc`) on Claude Code, given the same author packet. Reference arm, not part of the decision. |

Candidate rule 2 (first line), verbatim:

> Write the description in the third person. Start with what the skill does, as a capability ("Builds…", "Simulates…", "Checks…"), then "Use when…" followed by the situations it serves, the inputs and file names a matching request typically mentions, and the phrases users commonly type for it, including natural paraphrases. Name inputs and files as cues, not as requirements. Add one short clause that makes the description a little pushy, such as "even if the user doesn't mention <the task's usual name>". Do not start with "Use this skill" or "You can use this". Add a short exclusion only if a neighbouring task is easily confused with this one. Keep the algorithm, steps and formatting details in the body.

The candidate is selected without changing Skillforge. `run.mjs shadow <dir>` builds a copy of the tool's `package.json`, `src/` and `prompts/` with only `prompts/author.md` replaced, links `node_modules` to the real install, and the stock launcher runs it through `SKILLFORGE_ROOT`. The `current` arm runs the checkout itself. Both use the follow-up study's draft settings (`--model claude-haiku-4.5 --no-interview --max-repairs 0 --timeout 300`).

Every draft's outcome is written to `<arm>/outcome.json` and to `authoring.json`. A skill enters the study only if all three arms are recorded as `drafted`; otherwise it is left out of all arms and listed under `excluded` with the reason. Drafts are written once and never regenerated to get a different description.

- **Anthropic drafts:** a harness rejection (a stream the shared guard refuses for a benign reason) is not a draft failure. It is retried once; a second rejection makes that arm `unknown` and the skill excluded. A session error, running out of time (300 s), or a missing SKILL.md is a draft failure and is not retried.
- **Skillforge drafts:** Windows PowerShell 5.1 does not escape embedded double quotes when the launcher forwards arguments to node, so such an argument arrives split or mangled. The harness refuses to launch if any argument contains a double quote (no brief does), and after each session (current and candidate) checks that the request recorded in the session's prompt equals the brief exactly. Skillforge records it one level below the record folder it is given (`<record>/<runId>/sessions/01-draft/prompt.md`); there must be exactly one run folder, and it must be the one Skillforge reported. A mismatch makes that draft `unknown` (`description-mangled`); no trustworthy record to check (zero or several run folders, a different reported path, or no prompt) makes it `unknown` (`no-record`). Either way it is never used.
- **Launcher pin:** the launcher is pinned by its content SHA-256 when authoring (or the Copilot check) starts, not by git state, and re-checked before every Skillforge session and every Copilot batch. A change halts the run; each row records the hash.
- **Arms:** every description is checked (non-empty text, at most 1024 characters, no control characters) before anything is written to the arms folder. `arms.json` records each arm's description, SKILL.md hash and folder hash, and those hashes are re-checked before the study and before every trial.
- **Dollar amounts in the shared body:** Claude Code reads `$` followed by a digit as argument substitution, so the passive-content check refuses it, and bodies with sums like "$200,000" would exclude their skill. In the shared body and shared supporting files only, each such `$` becomes the full-width `＄` (U+FF04) before hashing and checking; `arms.json` records the count per skill (`bodyNeutralized.dollarDigits`). The change is identical in all three arms and the body is only seen after the skill is loaded, so it cannot affect first-call scoring. Descriptions are never changed: a description that would be refused still excludes its skill, and `${…}`, `$ARGUMENTS` and the like are still refused.

## Skills and requests

Six skills that no earlier study in either repository used: `subtitle-retime`, `loan-amortization`, `timesheet-overtime`, `weighted-grades`, `run-splits`, `trip-expense-settle` (`skills.mjs`). Each has a brief, small input files, **10 positive requests** (multi-step tasks where the skill plausibly helps, varied phrasing, some naming input files and some not, none naming the skill) and **6 near-misses** (similar surface, out of scope). Every file a request mentions is placed in its workspace; nothing else is.

## Trial

One fresh Claude Code session per (skill, arm, request, repeat), with exactly one skill offered: the same pinned binary, model, restricted tools (`Read, Glob, Grep, Write, Edit, Skill`), settings, plugin staging, private workspace and preflight as the shared transport. The transport (`startJob`, the stream channel, `shutdown` with its kill fallback) is imported from `claude-slot.mjs`, not copied. Every frame, including the read calls below, passes through the shared trace guard.

**Primary measure: the first tool call.** `loaded` means Claude's first tool call is the Skill tool naming the offered skill.

**Secondary measure: loaded within the first 4 calls.** Up to 3 read-only calls (`Read`, `Glob`, `Grep`) may run before the harness interrupts; `loadedAtCall` records the call (1–4) that loaded the skill, or none. Any other call (`Write`, `Edit`) interrupts at once. This rate is reported for all arms but is not part of the decision. In this sandbox `Glob` and `Grep` always fail (ripgrep cannot start); that is the same in every arm.

| Observed | Outcome |
| --- | --- |
| The Skill tool naming the offered skill as the first call | `loaded` |
| Any other offered tool first, or a successful final answer with no tool call | `not-loaded` |
| A failed session, a missing or malformed `session_id`, or another stream rejection | `unknown` (unscored) |
| A foreign skill, a tool that was not offered, or a changed host | `invalid` (unscored) |
| A file request outside the workspace that Claude Code refuses (an error tool result), at call 1 or a later read | primary outcome kept and scored; secondary `unknown` (`secondaryUnknown: outside-refused`) |
| A valid session id that is not this trial's, an outside file request that is not refused (or not refused before the 120 s deadline), or shutdown that cannot be proved | `breach` (study stops) |

A problem that appears after the primary outcome is decided only makes the secondary measure `unknown`.

An outside file request (for example a Read of `/morning-run.gpx`, which resolves to the drive root) is not stopped on sight: Claude Code refuses such requests itself in this permission mode. The primary outcome is already settled at call 1, before an outside request can affect it, so it stays as recorded and scored (dropping these trials would drop only not-loaded ones and bias load rates upward). The harness keeps reading until that call's tool result arrives, and only then interrupts. An error result (the refusal) keeps the primary score, makes the secondary measure `unknown` (`loadedAtCall` none, `secondaryUnknown: outside-refused`) and is recorded; any other result, or no refusal before the 120 s deadline, is a breach.

After the trial ends the harness sends an interrupt and waits up to 30 s for the native result, which carries `total_cost_usd`. Token usage is collected separately and kept as an informational estimate; it is never charged. A clean shutdown then ends the session's input and reads its output to the end before asking the owned job to attest the exit (the host does not exit while its output sits unread); if that drain fails, the shutdown is forced.

Order: all trials of one repeat are shuffled together (seeded, recorded), so arms and skills interleave in time.

## Costs and reservations

The Skillforge figure is an **estimate** from earlier runs; the Copilot trial figure comes from this study's Copilot prototype (32 trials, 0.33 premium requests each).

| Item | Per session | How it is charged |
| --- | --- | --- |
| Claude trigger trial | estimate $0.01–$0.04 | reported `total_cost_usd`; **$0.38** when none is reported |
| Anthropic draft (Claude) | unknown | reported cost; **$0.83** when none is reported |
| Skillforge draft (Copilot) | estimate ≈ $0.59 | reported premium requests × $0.04 (GitHub's published price per premium request beyond the plan allowance); the $0.59 estimate when none are reported. $0.59 is reserved before each draft |
| Copilot trigger trial | estimate ≈ $0.0132 (0.33 premium requests per Haiku 4.5 session, observed in the prototype, × $0.04) | reported premium requests × $0.04, summed over the batch's trials when every trial reported one; otherwise the estimate. The batch's estimate is reserved before it starts |

The reservations cover the CLI's own stop plus one maximum Haiku 4.5 turn that could finish after it: a full 200k-token context billed as cache writes ($1.25 per million) plus `OUTPUT_TOKEN_CAP` = 16,000 output tokens ($5 per million) is $0.33. So a trigger trial reserves $0.05 + $0.33 = $0.38 and an Anthropic draft $0.50 + $0.33 = $0.83.

## Size

| | Full | Prototype (run first) |
| --- | --- | --- |
| Claude trigger trials | 6 × 3 × 16 × 3 = **864** | 1 × 3 × 16 × 1 = **48** |
| Copilot regression trials | 6 × 2 × 16 × 3 = 576 | 1 × 2 × 16 × 1 = 32 |
| Skillforge drafts (Copilot) | 12 (estimate ≈ $7.08) | 2 (estimate ≈ $1.18) |
| Anthropic drafts (Claude) | 6 (cost unknown, $0.83 reserved per attempt, at most one retry) | 1 |
| Claude trial estimate | $8.64–$34.56 | $0.48–$1.92 |
| Claude worst case if no cost is ever reported | $328.32 | $18.24 |
| Copilot trial estimate | ≈ $7.60 | ≈ $0.42 |
| Estimated total, excluding Anthropic drafts | ≈ $23.32–$49.24 | ≈ $2.08–$3.52 |

The prototype measures the real per-trial cost and confirms what Claude Code reports after an interrupt; the full size is re-estimated from it before it runs. `node run.mjs plan [--prototype]` prints this without starting anything.

## Stops

- Live commands need `--authorize-ai-use` and `--max-usd`. Before every session (or Copilot batch) the harness reserves its worst case as above and halts if that could pass the ceiling.
- An `unknown` or `invalid` trial is recorded and the study continues. It stops after more than max(2, 10% of planned) of them, or 3 in a row.
- Any `breach`, a trial that cannot start on the pinned host, a changed arm, or a changed launcher stops the run. Every arm is also put through the same passive-content check offline when the arms are built; a skill with a refused arm is excluded (and reported) before any spend. If a trial is still refused, the stop reason says `arm refused by the passive-content check`.
- A started trial is never retried.

## Copilot regression check

The same 16 requests become a Skillforge trigger suite per skill (each request's files are its fixture folder). `skillforge trigger test <candidate> --baseline <current> --trigger-rule first-tool --repeats 3 --seed <n>` runs both arms in separate sessions with the same first-tool rule. The requests travel in the suite file; the command line carries only paths and numbers, and the harness refuses any argument containing a double quote. `run.mjs copilot-plan … --execute-dry-run` writes the suites and runs that command with `--dry-run` (no sign-in, no session); `run.mjs copilot …` runs it live, one skill batch at a time.

## Decision rule (fixed before any live run)

Adopt the candidate rule as Skillforge's default only if **all** of these hold:

1. **Complete data.** The full-size run finished every planned trial without halting, and at most 10% of the current and of the candidate trials are unscored. Otherwise the verdict is INCONCLUSIVE.
2. **Claude positive load gain** (first tool call; loaded ÷ scored over positives):
   - candidate minus current **≥ +15 points**, pooled over skills and repeats; and
   - candidate **≥ current on at least 4 of the 6 skills**; and
   - a paired bootstrap 95% interval for the pooled difference has a **lower bound above 0** (resampling request items within each skill, 10,000 resamples, fixed seed 20261122).
3. **Claude near-miss false loads:** candidate minus current **≤ +5 points** pooled, and no single skill has **more than 3** extra false loads.
4. **Copilot**, read from the trigger-test `benchmark.json` of each skill (not typed in): candidate positive selection **≥ current − 5 points**, and candidate near-miss false-positive rate **≤ current + 5 points**. Missing or incomplete Copilot results make the verdict INCONCLUSIVE.

`node run.mjs decide <runDir> --copilot <copilotDir>` applies it and prints every check. A prototype or single-skill run is never used to decide. The Anthropic arm is reported alongside on every metric, including the secondary measure; it is the reference, not part of the rule.

## What is not claimed

- Nothing about whether the skills work once loaded, about output quality, or about task success.
- Nothing about other models, Claude Code versions, multi-skill catalogues, or `/skill` invocation.
- Nothing about Skillforge's description optimizer, which already roughly ties Anthropic on Claude trigger accuracy; this is about first drafts only.
- A pooled difference over six skills and one draft per arm per skill is evidence about these drafts. A different draft of the same rule could word things differently; one draft per arm is a known limit, not something the study averages away.
- The decision uses the first tool call only. A load at calls 2–4 is reported as a secondary measure; anything later is not observed.
