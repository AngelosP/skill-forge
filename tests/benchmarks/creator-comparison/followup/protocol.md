# Follow-up creator comparison

Does offering the first Skillforge draft instead of the first official Anthropic draft change strict correctness **within a host**? A difference of 10 percentage points matters in practice. Skill selection and file delivery are separate outcomes, not grades. This is a new registration, not a rerun or amendment of the old six tasks.

## Custody and registration — before the first author

1. The coordinator must verify **both** native creators on separate development canaries before commissioning the independent pack or starting a study command. Keep the two distinct passing evidence digests. Canaries are not study observations. Do not copy previous cases, inspect final preimages, tune on final results, or retry a failed pack. A custodian prepares and verifies one new private pack; only the bytes of its last-written `commitment.json` (IDs and hashes) go beside this file. Archive that file's SHA-256 independently. Never use a digest of console output.
2. From this directory, `node operator.mjs plan` displays the public schedule, settings, concrete Copilot seeds and all mutually exclusive fallback branches. `PRELIMINARY` cannot launch. With all code, the named Claude transport and the marker in place, run `node operator.mjs prepare --commitment HEX` to write the bound public `preregistration.json` **once**; `node operator.mjs check` checks it again without writing. `prepare` here archives a plan, **not** a new pack. Never regenerate a holdout, overwrite the archive, switch run roots, or change source, settings, checker, cases or schedule after launch.
3. `planDigest = SHA256(UTF8(JSON.stringify({schema,inputs,design,rows})))`, in that field order. `inputs` hashes the exact source file bytes (including this protocol, public briefs, independent grader and both native transports and their local helpers) and the exact marker bytes. The marker additionally commits canonical briefs, checker and nine `dev,a,b` preimages. The new transport's `amendmentSha256` is **this same new plan digest**, not a v1 hash.

## Design and routes

- Six fresh authoring sessions first: `signal-debounce`, `seat-rotation`, `folder-rollup` × two native creators. Same public packet, first and only output, 300 s, no follow-up, repairs, optimization, human edits or alternate candidates. Skillforge's own prompt template and Claude's official-creator activation instructions are host-specific wrappers. Preserve every failed/unavailable draft. Freeze all six dispositions and the full passive candidate trees **before any final access**.
- Then 36 final positions: two committed cases per brief × two hosts × `skillforge`, `anthropic`, `none`; one fresh session per position, 180 s. All six arm orders appear once per host; the first host alternates by case. Only the scheduled unmodified skill or no skill; automatic activation, no tool networking, shell, ambient skills, model judges or extra runs. File tools write `signals.json`, `seats.json`, or `folders.json` **beside `input.json` at the workspace root**. No forced activation on finals.
- Copilot: installed `skills/copilot-skill-creator/scripts/skillforge.ps1`, byte-compared with the verified checkout launcher; `SKILLFORGE_ROOT` pins the unchanged 0.2.0 tool. `create ... --no-interview --max-repairs 0`; `eval run ... --activation auto --repeats 1 --concurrency 1` with **one** adjacent candidate/control pair (`--baseline none --max-runs 2`) plus the other candidate alone (`--skip-baseline --max-runs 1`). Pair seed is the smallest nonnegative decimal seed giving the required first-arm parity in SHA-256(`seed + NUL + caseId`). Never synthesize a control-only command. Require SDK 1.0.34 / runtime 1.0.112 / protocol 3 and observed `claude-haiku-4.5`.
- Claude: `../claude-slot.mjs#runFollowupClaudeSlot`, pinned official `anthropics/skills` creator and Claude Code 2.1.326, `claude-haiku-4-5-20251001`, restricted, `dontAsk`, no fallback or subagents. Fixed file-tool surface plus `Skill` only when offered; verify exact catalog, host baseline and successful official creator activation. Native login only; never copy credentials. Code trees, binaries, built-ins and budgets are in the bound plan. Neither directory layout nor a permission callback provides an OS sandbox: the coordinator must establish the private isolated host boundary independently.

## Run card — private operator process, one block per explicit call

Run the public commands above first. Use one preprovisioned, private, owner-controlled local `runRoot` outside all checkouts. Pack and `runRoot/operator` must be disjoint; no links, shared writers, or participant access to either. Keep source code in this checkout. Only once:

```js
import { stage, openStudy } from './operator.mjs';
stage({ runRoot, pack, commitmentDigest, canaries: {
  skillforge: { passed: true, evidenceSha256: stockCanaryDigest },
  anthropic: { passed: true, evidenceSha256: officialCanaryDigest },
} });
```

In the coordinator's private process:

```js
const op = openStudy({ runRoot });               // also how to resume, never stage again
const status = op.status();                      // public IDs, next block and budget monitor
const info = await op.previewNext();             // exact native no-send check, private cwd
// Inspect info privately. Release ONLY this previewed command with the actual current guard:
await op.executeNext(info.previewDigest, guard);
```

`guard` is `{isolated:true,doctorOK:true}` on Copilot (require the pinned native doctor before the first turn), or `{isolated:true,claudeRemainingUsd}` on Claude. Use the smaller of the tracked and independently available allowances. This code never starts a batch. Both routes require their real no-send preview; there is no shell string, caller-supplied executable, model selector or injectable transport. After six terminal draft receipts, call `op.lockDrafts()` or pass `{[finalSlotId]:'skill-format'|'tool-surface'}` for verified incompatibilities **before opening cases**. Both native authors must have actually attempted authoring before any final dispatch. `op.planned()` exposes the locked block order. The single-candidate branch retains the remaining pair in its original relative order, including a new parity seed when appropriate. Do not edit an incompatible skill. Use the surviving Claude slots even if Copilot has no feasible native pair.

`op.skipNext(reason)` records a definite **unclaimed**, unsent block (`budget`, `host-unavailable`, `no-authorization`, `preflight-failed` or `stopped`); for planned `skip` blocks this preserves the registered reason. No prompt or case access is needed to skip. An exclusive `claim.json` precedes each live call; from then on neither sending again nor declaring it unstarted is permitted. After verified closure `closed.json` allows `await op.collectNext()` on restart. If dispatch or shutdown is uncertain and no authoritative closure exists, **stop and retain the claim**. A claim alone proves neither receipt by the model nor zero cost. Never delete ledger files to get past a stop. A single bound root, immutable evidence files and predecessor digests serialize progress; they are not protection against the trusted coordinator deliberately falsifying a study.

Separate monitored budgets: **1,500 Copilot AI credits**; **US$12 on Claude**. Stop before a command if its host is out of allowance. Claude reserves `.15` at claim and passes `--max-budget-usd .15`. A verified complete provider terminal result replaces the reserve by its actual charge if measured, otherwise its **API-equivalent estimate**, to monitor remaining allowance; carry unresolved `.15` holds on incomplete starts. Never report estimates or reservations as billed spend; these are soft monitors, not hard upper bounds. Copilot uses the final attributable cumulative `totalNanoAiu / 1e9`; a checkpoint is only a subtotal, not a second charge. Unknown, incomplete, unstarted and observed zero are distinct. No premium-request conversion.

## Collect, score and replay

After shutdown check actual session count/order, model, tools/catalog, activation, isolation, fixture, full offered tree and cleanup. Reconcile saved relative paths, hashes and collection warnings; missing evidence is `infra-invalid`, not a wrong answer. Preserve raw records and units privately. For a verified collection only, call the independent `pack.mjs` grader, bound to the exact marker/slot/fixture/artifact. A strict content/order pass is not the native file-exists assertion. A completed verified missing or unsafe output is an eligible failure; a timeout, invalid record, uncertain collection, checker error or unstarted slot has no grade. Missing selection evidence stays unknown; no negative prompts or specificity inference.

`op.receipts()` returns only normalized outcomes/digests; `op.report()` returns the aggregate and sanitized per-slot pass/delivery/selection/validity/spend. The coordinator may archive the former as public `receipts.json`; `node operator.mjs report` replays it without host or private access. **Never publish native previews, raw records, candidates, local paths, private collection evidence, prompts, fixtures, answers, or transcripts.**

Pair scored slots on exactly the same host and case. Report Skillforge minus Anthropic, and each minus the **same** no-skill control; difference of native lifts requires all four matched outcomes. Equal-weight contributing brief means and show their min/max. Only for all three valid-only brief means give the two-sided conditional 95% Hoeffding interval, `mean ± (U−L)√(ln 40 / 6)` clipped to `[L,U]`: ±100 pp for paired contrasts, ±200 pp for the difference of lifts. The observed range is not an interval. Separately describe started-missing-as-fail; never impute unstarted/incompatible/absent rows or use this scenario for inference. No support means **no estimate**, not a zero or winner. Three chosen briefs, one draft each, possible dependent missingness and different native hosts limit every comparison. The ±10 pp threshold does not establish superiority or equivalence.
