# Native operator card: previewed, not cleared for live use

**No study prompt was sent.** Skillforge can schedule three arms in two native commands per case; it needs no replacement runner. No safe, authenticated singleton-skill harness for Claude or hard spending bound for either host was established here. A login, fresh working directory and successful dry run do not clear those gates.

## What was checked locally

| Component | Pin and evidence |
|---|---|
| Skillforge | `0.2.0`; source revision `d7be635e127c44d7399ff74b1a08f0c1884b27d2`, `tools/copilot-skill-creator` Git tree `5e520992d6d4410a9b8c998842a6edc65865805f`. Checkout launcher `--version`, `create --help`, `eval run --help`; Node `26.13.1`. |
| Copilot | Installed `@github/copilot-sdk` and `@github/copilot-sdk-win32-x64` both `1.0.34`; SDK `dist/cliVersion.d.ts` declares `1.0.112`. Windows `runtime.node` SHA-256 `29b87c03b2a8c0342c5c72d3a2c25414012945d4092d8a32bfb27f05597e8d1c`. Request `claude-haiku-4.5`. Foreground `copilot --version` also reported `1.0.112`; that is **not** a handshake with the SDK child. Require actual runtime `1.0.112`, protocol `3`. |
| Anthropic creator | Sibling `..\skill-creator-comparison\anthropic-skills`, `anthropics/skills` revision `2dd6bcc0a4733ede749ff44362114a650b66c33a`, `skills/skill-creator` Git tree `86a90c5f5bf01e9ac0adbbda3f32df8bf18808d8`. Compared its 19 tracked blobs: 1 exact, 18 differed only by checkout CRLF. Canonical `SKILL.md` SHA-256 `dcd4803e61e913e6fc27294184cd3a71f09f5e924ff20c8a9a20173e7b3c2bcf`. Expose the **pinned blob bytes** read-only for Claude authoring only, not the checkout's parent. Never install, vendor or redistribute the official creator here. |
| Claude Code | `claude --version`: `2.1.326`; Windows `claude.exe` SHA-256 `44e85ac6d3e36b924a0d631d3f69c13a6907491115d71e97c8eb6160c82b2aed`. Request `claude-haiku-4-5-20251001`. Local `--help` is flag evidence, not proof of the served model or effective permissions. |

Recheck the two Git trees (`git --no-replace-objects rev-parse <revision>:<subtree>` in each checkout), clean source/launcher, package versions and binary hashes (`Get-FileHash -Algorithm SHA256`) on the actual host. Stop on drift. No fetch, account inspection, doctor, pilot state or remote sample was needed for the checks above.

**Native auth is a separate prerequisite.** In the coordinator's prompt-free `claude auth status` check, changing only `CLAUDE_CONFIG_DIR` still reported a login. With `HOME`, `USERPROFILE`, `CLAUDE_CONFIG_DIR`, `APPDATA` and `LOCALAPPDATA` all pointing to new empty trial locations, it returned `loggedIn=false` (exit 1). The existing login is not independent trial auth. The operator must provision ordinary native sign-in in a dedicated environment, not copy auth material or reuse the shared profile. This observation establishes neither isolation nor readiness.

## Before the first author

1. Archive the **bound** [study schedule](study.mjs) and analysis with the custodian's verified pack commitment, not the private pack. Authors get only the same public brief, name and passive-output rules. No held-out prompts, keys, graders, other drafts, clarifications, human edits, repairs, optimization or retries. Skillforge `create` is its native author; on Claude explicitly load only the official creator in the one author session. Never run its scripts or a generated asset.
2. Require an exclusive, disposable host boundary with native sign-in, not the shared login store as a fixture. Require a fresh process, empty history, new workspace, only that slot's inputs and one read-only skill (or none). Verify workspace-only grants; the SDK callback alone does not confine the process and may not see file calls in its private session-state folder. Keep the parent repo, other slots, private records, user profile and scoring material out of reach. Allow only the host's provider connection, not tool networking. Prove allowed reads/writes and denial outside with **synthetic canaries**, not real secrets. No permission bypass, ambient hooks/plugins/agents, shell, MCP, resume, or copying/redirecting/writing back credentials. Do not run/import legacy pilot helpers.
3. Before **each** command reserve a proved upper bound for the **whole** command against the remaining provider balance, or require an operator-attested, exclusive provider-side hard stop at or below the study ceiling. Include in-flight and hidden work. If neither is available, **do not send**, even the first author. On **both** hosts first show a no-send preview of the exact command, ordered slot IDs, effective inputs/constraints, time and spend reservation; get explicit approval **after** preview for **that command only**. A changed command needs a new preview and yes. Serialize; enforce 300 s/draft and 180 s/final prompt, record startup/cleanup separately, terminate the owned process tree on deadline and prove shutdown before proceeding.

| Budget for 3 drafts + 18 finals **per provider** | What the pinned tools actually enforce |
|---|---|
| **1,500 Copilot AI credits** | `--max-repairs 0` and `--max-runs` bound *sessions*, not tokens or credits. Standalone `copilot help limits` explicitly describes `--max-ai-credits` as **post-response/soft**: minimum 30, may overshoot, compaction counts. It is not a Skillforge flag. SDK workflow `maxAiCredits` is also post-paid and for workflow descendants. No documented hard credit maximum for native `create`/`eval run` was found. Do not substitute the standalone CLI or convert the historical 0.33 premium requests into credits. |
| **$12 Claude** | `claude --help`: `--max-budget-usd <amount>` is per `--print` invocation. Use it as an additional stop, **not** a reservation: the last API call can overshoot. No documented upper bound on that overshoot here. Dividing $12 by 21, polling usage or a time limit does not prove a maximum. |

These are **6 authors + 36 evaluations**, not 42 per host. No tuning or trigger-only sessions. Reconcile all started slots, including interrupted ones, before releasing a reservation. Missing or partial billing is unknown, not zero; stop if remaining spend cannot be bounded.

## Exact free Skillforge previews (PowerShell, repo root)

This runnable rehearsal uses **only the local example**; both candidate variables intentionally point to the same toy. The output path must remain absent. Never promote these toy commands to live commands.

```powershell
$env:SKILLFORGE_ROOT = (Resolve-Path '.\tools\copilot-skill-creator').Path
$sf = (Resolve-Path '.\skills\copilot-skill-creator\scripts\skillforge.ps1').Path
$m = 'claude-haiku-4.5'
$root = Join-Path (Get-Location) 'tests\benchmarks\creator-comparison\native-preview-only'
if (Test-Path -LiteralPath $root) { throw 'Preview path occupied' }
$scratch = Join-Path $root 'sandboxes'
$name = 'stock-level-report'
$request = 'Write a passive skill for a toy stock report.'
$paired = Join-Path $env:SKILLFORGE_ROOT 'examples\stock-level-report\skills\stock-level-report'
$solo = $paired
$suite = Join-Path $paired 'evals\evals.json'
$id = 'execution-low-stock-report'
$seed = 0

& $sf create $request --out (Join-Path $root "S\$name") --record (Join-Path $root 'records') `
  --sandbox-root $scratch --model $m --timeout 300 --no-interview --max-repairs 0 --dry-run --json
if ($LASTEXITCODE -ne 0) { throw 'Author preview failed' }
$common = @('--suite',$suite,'--case',$id,'--model',$m,'--activation','auto',
  '--repeats','1','--concurrency','1','--timeout','180','--sandbox-root',$scratch,'--out',(Join-Path $root 'runs'))
& $sf eval run $paired @common --baseline none --seed $seed --max-runs 2 --dry-run --json
if ($LASTEXITCODE -ne 0) { throw 'Pair preview failed' }
& $sf eval run $solo @common --skip-baseline --seed 0 --max-runs 1 --dry-run --json
if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath $root)) { throw 'Solo preview or no-write check failed' }
```

Observed toy JSON: author `maxSessions: 1`; pair `with_skill, without_skill`, `sessions: 2`; solo `with_skill`, `sessions: 1`. Both evals: `graderSessions: 0`, `comparisonSessions: 0`, `activationMode: auto`. No output root appeared. This verifies planning, **not** isolation, cost, activation or quality.

For study previews:

* **Draft:** use private run-owned paths and the one public `briefs.json` description plus identical written rules/name on both hosts. Use distinct parent folders for `S` and `A`.
* **Final:** after lock, bind `$paired`, `$solo` (if eligible), `$id` and `$seed` to the chosen plan branch below. Use a private, external schema-v1 suite with matching `skillName`, an `execution` case, the exact committed `prompt.txt` string and a fixture directory containing **only** the byte-identical `input.json`. Check the **file bytes** against the public case's `fixtureSha256`; independently check the before/after native **fixture tree** digest (paths and file hashes). They are not interchangeable. `expectedArtifacts` names `recipe.json`, `conflicts.json` or `bibliography.json` at the **workspace root beside `input.json`**. No directory creation required from the model. The suite transports the case; it is not the correctness grader. No keys in the workspace; no `eval generate`, `--baseline <other-skill>` (replaces the control), or forced activation.
* **Live gate, operator only:** through the pinned launcher, `doctor --model claude-haiku-4.5 --sandbox-root <private-root> --json` precedes the first model session. It uses native auth/model services, so is **not** an offline check; preview and obtain approval separately. Require exact pins, model, empty catalog, clean tool/MCP surface and cleanup. For each Copilot author/eval command (at most 3 authors and 12 eval commands), show the actual dry-run result and obtain the command-specific approval above. No live loop or blanket approval.

## Freeze, then run in order

Lock the **first and only** candidate or failure per brief/creator: six dispositions. Before discovery verify native validity and passivity: regular UTF-8 `SKILL.md` and any passive supporting text only. No executable payloads, hooks, command interpolation, tool grants, links/reparse points or external resources. Disallow `evals/` in the agreed deliverable: Skillforge omits it from the offered snapshot. Reject rather than strip, rename or rewrite. Bind SHA-256 of each file and the whole offered tree to creator pin, author slot and plan digest. Seal all six dispositions and `lockDigest` **before** final access; rehash on both hosts.

`S` = Skillforge's locked skill, `A` = Anthropic's locked skill, `N` = empty catalog. Parentheses = **one** Copilot native pair command on the named candidate; outside parentheses = the other candidate's `--skip-baseline` command. Run left to right, serially. Claude uses one fresh native process per letter, conditional on its gates below.

| Public final ID | First host | Copilot blocks | Pair `--seed` | Claude slots |
|---|---|---|---:|---|
| `recipe-scale-a` | Copilot | `S` then `(A N)` | 2 | `S N A` |
| `recipe-scale-b` | Claude | `A` then `(N S)` | 2 | `N A S` |
| `calendar-conflicts-a` | Copilot | `(N S)` then `A` | 1 | `A S N` |
| `calendar-conflicts-b` | Claude | `(S N)` then `A` | 2 | `S A N` |
| `bibliography-index-a` | Copilot | `(N A)` then `S` | 0 | `A N S` |
| `bibliography-index-b` | Claude | `A` then `(S N)` | 2 | `N S A` |

Always pairing `S` with `N` would make `S A N` and `N A S` impossible. Seeds come from the pinned [native planner](../../../tools/copilot-skill-creator/src/evals/plan.ts): repeat 1 is skill-first iff the first eight hex digits of SHA-256(`decimal seed` + NUL + `case ID`, UTF-8) form an even number. Dry-run `arms` is **not** chronology; verify `plan` in `manifest.json` and actual trial starts. Join by case/host/fixture across commands; use the same control for both lifts. There is no native control-only flag: never substitute a dummy skill or add a control run to fill a missing slot.

**Pre-dispatch fallback.** Inspect compatibility **before either command** for the case/host. Drop only the unavailable offering (`not-started:no-candidate` for an unfrozen draft, `incompatible` with reason for a verified format/tool failure). Filter it out of the three slots without changing the others' order. The bound plan's `design.copilotPreviews` lists mutually exclusive `both`, `skillforgeOnly`, `anthropicOnly` and `neither` branches, **not additional trials**. Each block gives the candidate, seed and ordered public slot IDs. Two IDs mean one native pair (`--baseline none`, `--max-runs 2`); one means the solo (`--skip-baseline`, `--max-runs 1`). With just one eligible skill, run only its pair with `N`, using the branch's parity seed (smallest matching nonnegative seed). E.g. on `recipe-scale-b`, dropping `S` changes `A (N S)` to `(A N)`, seed **0**, not 2. Preview and approve the changed command first. If neither candidate is eligible on Copilot, the branch is empty; record its infeasible control `not-started:preflight-failed`. On Claude omit only the unavailable offering(s) from the planned one-slot invocations if the remaining host gates hold. Once any slot starts, never re-pair, append, reorder or replay it to recover a missing result.

## Claude: guarded native path, not a launch command

* On **2.1.326**, `--restricted` limits file tools and ignores user/project/local settings; managed settings still apply. It **may also hide project skills**. A file under `.claude/skills` is not proof it will be offered, and an empty catalog in restricted mode does not establish a working candidate arm. No verified flag combination here yields the required singleton plus a matched empty control. Do not weaken restrictions, grant broad `--add-dir` access, copy auth or use permission bypass to make a catalog appear. `--tools` limits the offered set, not actual permission. The required surface is `Read,Glob,Grep,Write,Edit` plus only `Skill` where needed; verify narrow workspace writes, noninteractive denial, empty MCP and no extra hooks, plugins or background prompts under the same policy.
* `--plugin-dir` adds a source, not an exclusive catalog. `--safe-mode` and `--disable-slash-commands` turn skills off; managed hooks can survive safe mode. `--bare` does not use Claude OAuth/keychain. None is a demonstrated singleton switch. `--print` skips workspace trust and can silently ignore invalid settings. `--no-session-persistence` does not isolate a profile.
* **Missing prerequisite:** an operator-verified dedicated native host that attests catalog, tools, effective grants and managed customizations **before releasing a prompt**, with ordinary native login and outside-file denial. Require singleton and genuinely empty inventories, including built-ins. An `init` record inspected after dispatch is not a guard. Until proven, record a host/preflight stop rather than proposing a route. Even if proven, preview **each** author or final print invocation (exact arguments, guard evidence, slot, deadline and reserved upper charge) **without sending** and obtain a fresh explicit yes for that one invocation. `--print` itself is not a preview. No fallback/resume. The official `scripts/run_eval.py` tests a synthetic command and mirrors project entries, not the locked skill. The [repository's dedicated runner](../skill-behavior/lib/README.md) is Copilot-only, for another case with agents and a soft cap. Neither supplies the missing Claude guard; do not run legacy helpers or try a paid probe.

## Accept evidence, not settings alone

* **Copilot:** the native SDK uses fresh stdio/empty-mode runtime and private home, disables discovery and built-in GitHub MCP, checks catalog **before send**, and records tools/MCP after the turn. This is a permission callback, **not an OS sandbox**. Require exact `view,glob,grep,create,edit` (plus `skill` for offered arms), singleton enabled snapshot at its locked path or `[]`, no active MCP, no out-of-scope access, unchanged source fixture/snapshot and clean teardown. Reject incomplete or subset-only surface evidence even if the native report scored the trial.
* **Both:** compare requested versus **observed** models on every call (`assistant.usage.data.model` on Copilot; Claude init, assistant message model and result `modelUsage`), same settings, fixture hash and file-tool capabilities within host. Record differences across hosts; no silent substitutions. Copilot automatic selection requires `skill.invoked` with `agent-invoked` and the matching snapshot path. On Claude require a host-reported assistant `Skill` tool use with the exact catalog identity and its matching successful tool result. Correlate IDs to this process/turn and frozen digest. Catalog listing, `Read`, output text and model self-report are not activation. Forced, foreign or control activation invalidates; absence needs a complete stream; missing evidence is unknown. A valid non-invoking offered arm still gets graded.
* **Post-shutdown collection:** use the existing private, verified collection for this final slot, outside the checkout and disjoint from the pack. Its **basename is the full slot ID with each `:` replaced by `_`**. Preserve workspace-relative paths, exact spelling and bytes: the required output is at root; do not promote a nested file. Reconcile the completed trial's workspace inventory, saved paths and hashes. Skillforge `saveOutputs` copies created/changed files, not unchanged fixture files; a failed copy can leave a warning and no saved file even when the native trial was scored. Resolve every `saveOutputs` warning against the inventory and hashes before grading. No new empty directory or inference of missing delivery from a **blank collection**. Stop on unconfirmed shutdown or unverified collection; normalize an unresolved collection failure as `infra-invalid:collection` with unknown delivery/grade.
* **Custodian only:** `node pack.mjs grade PRIVATE_PACK COMMITMENT_SHA256 SLOT_ID COLLECTION_DIR`. Independently archive SHA-256 of the **file bytes** of the verified private pack's last-written marker, `PRIVATE_PACK/commitment.json`. Publish only those canonical manifest bytes or their digest; never use console JSON, `planDigest`, or `lockDigest` for `COMMITMENT_SHA256`. Keep the pack locator and per-slot grade record private. Match the returned `slotId`, `commitmentDigest`, `fixtureSha256` (the `input.json` file, not native tree) and, for delivered files, `artifactSha256` to verified evidence. `grader-error` is not a missing or incorrect answer. Never execute collected files. `missing`/`unsafe` can be normalized only for a completed session with verified collection; an interrupted/invalid session cannot certify negative delivery.
* Keep original manifest, events, grants, timings, hashes and outputs **private**. For Copilot use a complete attributable session charge (`totalNanoAiu / 1,000,000,000` credits); do not add cumulative checkpoints or use premium requests. Stored Skillforge events omit per-call `copilotUsage`. For Claude check result usage and `total_cost_usd` against its billing basis; an API-equivalent estimate is not an actual charge. Missing/partial totals stay unknown.
* Send the reporter **only** the allowlisted [receipt fields](README.md#nativeoperator-receipt-contract-schema-1). Use `node study.mjs report [--commitment HEX] --receipts-root LOCAL_DIR BASENAME.json ...` with an absolute, operator-controlled local receipts root, **not** the collection or pack. Retain version/model/guard attestations and source-event digests with the private slot record, not as extra receipt properties. No raw paths, identities, session IDs, login data, transcripts, private inputs or upstream assets. A missing candidate or verified incompatibility gets its prescribed disposition, not a port or retry. No receipts from previews.

The [comparison methodology](../../../tools/copilot-skill-creator/docs/evaluation-methodology.md#comparing-skill-creators-on-fresh-tasks) distinguishes native within-host lifts from creator differences on the same host. The [final offline suite](README.md#reading-the-report) covers both `pack.test.mjs` and `study.test.mjs`. Leave unrun slots visible; no readiness check is a comparison result.
