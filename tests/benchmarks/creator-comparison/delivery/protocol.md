# Delivery rerun: does Skillforge now deliver the files?

## Question

The complete-skill pilot found that on Copilot, tasks run with a Skillforge-written skill delivered every required output file in **33 of 39** trials. Claude Code with an Anthropic skill-creator skill delivered **39 of 39**. The cause was that Skillforge's Copilot runtime did not tell the model which folder it was working in. That is now fixed: `tools/copilot-skill-creator/src/runtime/copilot/sdk-port.ts` keeps the runtime's `environment_context` section.

This study asks one thing. **On fresh tasks, does Copilot with a first-draft Skillforge skill now deliver every required file?** Correctness is graded and reported alongside.

## What it is compared with

The comparison point is the pilot's **historical** Anthropic result, 39/39 delivered (100%). That result came from different tasks and an earlier time, and was measured on Claude Code. This study does **not** rerun Anthropic or Claude Code, so it is **not a same-task head-to-head**. It answers "is Skillforge now in the range Anthropic showed?", not "which product is better on these tasks?".

## Arms (all on Copilot)

| Arm | What runs |
|---|---|
| Skillforge | Executor with the frozen first draft that Skillforge `create` wrote for the task (`with_skill`) |
| Control | The same executor, same prompt, no skill (`without_skill`) |

- **Skillforge build:** based on commit `af219bb308eb975e907910674e71e563116add2c` (`tools/copilot-skill-creator` tree `b019ce499c45bc0afd2bb1392db57aaf2ed6d073`) plus any uncommitted working-tree changes, version 0.2.0, SDK 1.0.34, run from source (`src/cli/index.ts`) through the checkout launcher `skills/copilot-skill-creator/scripts/skillforge.ps1`.
  - Skillforge is pinned **by content**, not by git, because fixes may be uncommitted (for example the launcher fix for Windows PowerShell 5.1 mangling descriptions that contain double quotes). When the run starts it records:
    - a digest of the tool folder as it is on disk: every file git would track there (tracked or new, not ignored), sorted by path, with the SHA-256 of its bytes. Ignored folders (`node_modules`, `dist`, `.skillforge`, `release`, `coverage`) are left out; the CLI runs from source, and the SDK it loads from `node_modules` is pinned by version;
    - the launcher's content SHA-256.
  - The operator refuses to start unless the version and SDK match and the working-folder fix is present.
  - It rechecks all of these before and after every block; any change halts the study as a source-pin change.
  - The repository HEAD commit is recorded in the binding as information only and is never compared, so committing during the study neither stops it nor blocks a resume (committing does not change file contents).
- **Models:** the author is `claude-sonnet-5.5` (`skillforge create`) and the executor is `claude-haiku-5.5` (`skillforge eval run`).
  - These are the pilot's models, not the followup's (Haiku 4.5 everywhere). The gap being retested and its baseline both come from the pilot's Sonnet-author / Haiku-executor setup.
- **Authoring:** one `create` per task. That means no interview, no repairs (`--max-repairs 0`), one session and a 300-second limit. The prompt is the task's public brief only.
  - The draft is used exactly as produced, with no human edits.
  - An **author failure** is only when the authoring session completed and Skillforge itself rejected the draft (marked unusable, failed validation, exit code 3), or the draft has no `SKILL.md`.
  - An authoring session that ended in an SDK error, was cancelled, or crashed without leaving a draft folder is **unknown** (`session-error`), not an author failure.
  - After each authoring session, the description Skillforge actually received (embedded verbatim in the recorded `prompt.md`) must equal the planned description exactly. Otherwise that task's authoring is **unknown** (`description-mangled`) and the draft is never frozen.
  - All drafts are frozen (copied and hashed) and then **locked** before any execution starts.
- **Execution:** one `eval run` per task, with automatic skill activation, both arms, 2 repeats, one at a time, and a 180-second limit per trial. Skillforge's native sandbox and records are used.
  - If a task has no usable draft, neither arm is run for it, because Skillforge cannot run a control on its own.

## Tasks

There are 12 fresh tasks, not reused from any earlier study.
- Each one reads a single `input.json` and must write named JSON, CSV or structured-Markdown files beside it.
- Each case is generated from a secret seed by `tasks.mjs`, which also computes the exact expected files (the oracle).
- The case prompt names the files and their columns or keys. The full rules (rounding, ordering, edge cases) appear only in the brief the skill author sees.

| Task | Required files |
|---|---|
| shift-payroll | payroll.csv, payroll-totals.json |
| reorder-plan | reorder.json, reorder-summary.md |
| course-grades | grades.csv, grade-distribution.json |
| league-table | standings.csv |
| loan-schedules | schedule-&lt;id&gt;.csv per loan, loans-summary.json |
| config-drift | drift.json, drift-summary.csv |
| visit-sessions | sessions.csv, users.json |
| pantry-units | pantry.csv, categories.json |
| build-order | build-order.json, levels.csv |
| action-items | actions.csv, owners.md |
| trip-settle | balances.json, settlements.csv |
| contact-merge | contacts.csv, merge-log.json |

## Custody

The custody rules are the same as in `../followup/pack.mjs`.
- `node pack.mjs prepare <private dir>` writes the cases and keys under a fresh private folder outside every checkout, writes `commitment.json` last, and prints its SHA-256.
- Only that digest is published. The seed is never stored.
- The operator verifies the pack against the digest before each execution block.
- The run root holds a hash-chained ledger: `binding.json`, then per block `preview.json → claim.json → closed.json → receipt.json`, plus `lock.json` after the drafts.
- A claimed block is never replayed. If a run is interrupted after a claim, those sessions are recorded as unknown.
- The plan digest covers only this folder's files. The shared helpers in `../execute-study.mjs`, `../claude-native.mjs` and `../study-stops.mjs` are still being edited by other work, so the run instead binds a fingerprint of the source text of the **exact top-level declarations it depends on**: the functions it calls and the module-level helpers and constants those call, plus the unknown-session cap's values. Unrelated edits to those files do not block a resume; a change to anything used does.

## Size and cost

| | Sessions | Estimate | Max |
|---|---|---|---|
| Authoring (Copilot) | 12 | 12 × $0.06 = $0.72 | $2.40 |
| Executions (Copilot) | 48 (24 Skillforge + 24 control) | 48 × $0.003 = $0.14 | $0.43 |
| **Total** | **60** (Claude Code: 0) | **$0.86** | **$2.83** |

- The per-session estimates were **measured** in the one-task live prototype of 2026-11-22: about 6 credits ($0.06) per first-draft `create` and about 0.3 credits per execution (1 credit = $0.01).
- The maxima are deliberately conservative: $0.20 per authoring session, and $0.009 per execution (the pilot's worst case, `per-session-bounds-v3-path-fix.json`).
- `node operator.mjs plan [--tasks N]` prints this schedule without starting anything.

**Prototype.** `run --tasks 1` runs only the first task end to end on both arms: 1 authoring + 4 executions, about $0.07 (max $0.24). It measures real cost. It is **not a study observation**, and it must use its own pack and run root.

**Live runs** need `--authorize-ai-use` and `--max-usd <ceiling>`. Before each block, the operator halts if spend so far plus that block's **planned maximum** would exceed the ceiling. Spend so far counts sessions with an unknown cost at their maximum.

The ceiling is checked **only before each block**, against planned maxima. Skillforge `create` and `eval run` have no per-session spend cap, only session-count and time caps (`--max-repairs 0`, `--max-runs 4`, `--timeout`), which the operator passes. So a single block whose real cost is above its planned maximum can push spend past the ceiling.

## Grading (independent of Skillforge's own grader)

`checker.mjs` grades each execution trial's final workspace, rebuilt from the trial's own hashed output list.

| Check | Rule |
|---|---|
| **Delivered** | Every required file exists at the workspace root with its exact, case-sensitive name |
| **Correct** | Delivered, and every file matches the oracle. JSON is compared as values (key order free, array order fixed; integers and strings exactly, other numbers within 5e-7 to absorb float print noise such as 2476.0199999999995). CSV must have the exact header and row order; cells are trimmed and numbers compared by value. Markdown is compared line by line, ignoring blank lines and table padding |
| **Inputs unchanged** | `input.json` is byte-identical |
| **No extra files** | Nothing else was written in the workspace |
| **No outside writes** | No file tool wrote into the runtime's session folder or ran outside the allowed folders |

**Strict pass** means all five checks pass.

## Success (decided in advance)

> **"Delivery gap closed"** means that Skillforge trials delivering every required file are **at least 90%** of Skillforge trials with a known outcome. At full size that is **≥ 22 of 24**.

- An author failure counts as non-delivery for those trials, because the product produced no usable skill.
- If fewer than 80% of the scheduled Skillforge trials have a known outcome, the result is **inconclusive**.
- If the run stops for **any** reason (integrity breach, too many unknowns, or the spend ceiling), or any scheduled block is left unrun, the result is **inconclusive**, whatever the 80% rule says.
- Reported alongside:
  - correctness and strict-pass rates for both arms
  - the control's delivery rate
  - author failures
  - delivery with unknowns counted as failures
  - whether the skill was invoked
  - actual spend

## Stop rules

**Per-session problems** make only that session **unknown**, and the study continues. These are timeouts, runtime or model mismatches, a blocked start, session errors, prompt-hash mismatches, and records that cannot be collected.

**The whole study stops** only for these reasons:
- an integrity breach:
  - an **escape**: a file-tool call that ran outside the allowed folders without the permission check
  - **unproved cleanup**: a session, sandbox or record that is not shown to be shut down and removed
  - a **source-pin change**: Skillforge source, launcher, SDK or the fix
  - a **custody** break: pack, staged case, frozen draft or ledger chain changed
- **too many unknowns**: more than the shared cap in `../study-stops.mjs`, which is max(2, 10% of planned sessions). That is 6 of 60.

`stop-rules.mjs` maps Copilot evidence onto these rules and uses the shared cap. A write into the runtime's session folder is **not** a study stop. It is the failure mode being measured: the file is simply not delivered, and "no outside writes" fails.

## What is NOT claimed

- That Skillforge matches or beats Anthropic's skill-creator. There is no same-task comparison, and Claude Code is not run.
- Anything about skill quality beyond these 12 tasks, these models and a single first draft. There is no create-test-revise loop.
- That correctness is closed. Correctness is reported, not a pass/fail criterion.
- That a skill caused a difference versus the control. 2 repeats per task is a delivery check, not an effect-size study.
- Real billing. Costs are Copilot AI-credit accounting from session records.
