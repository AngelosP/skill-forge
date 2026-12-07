# Quality memory

## Map

- Code patterns and commit style: `docs/CONVENTIONS.md`; before-commit checklist: `CONTRIBUTING.md`.
- Docs must change in the same commit as the code, plus `CHANGELOG.md` under `Unreleased` for user-visible changes (`CONTRIBUTING.md`).
- Files under `tests/benchmarks/creator-comparison/` and `tools/copilot-skill-creator/tests/fixtures/runs/` are byte-exact records: `docs/decisions/0004-byte-exact-benchmark-records.md`.

## Commands

- From `tools/copilot-skill-creator`: `npm run lint` (Biome, configured in `biome.json` there), `npm run typecheck`, `npm run check` (both plus the offline tests).

## Learned

- `.gitattributes` has `tests/benchmarks/creator-comparison/** -text !eol`; it covers new subfolders such as `look-alikes/` (`git check-attr` gives text: unset). `core.autocrlf=true` locally.
- Look-alikes study (`tests/benchmarks/creator-comparison/look-alikes/`): `gate.mjs evaluateGate` was checked against protocol.md's development gate rules 1-4 (2026-12, issue #1). It reuses head-to-head modules by import only.
- Head-to-head `selectRequests` (`requests-select.mjs`) computes `filled` against the final keep counts (8 matching, 12 look-alikes). Callers that slice to smaller counts must recompute `filled` themselves.
- Execute-study `privateRoot` rejects any run root that has a `.git` in an ancestor directory, so it rejects run folders inside any checkout or worktree.
- From f8ec095 to edcf8ba, no `.mjs` under creator-comparison changed (only results docs and JSON), so arm worktrees load identical head-to-head modules.

## Baselines

- 2026-12 (edcf8ba plus the untracked look-alikes folder):
  - `node --test tests/benchmarks/creator-comparison/look-alikes` from the repo root: 251 pass, 0 fail, about 13 s.
  - `npm run check` in tools/copilot-skill-creator: 100 files, 2710 passed, 3 skipped.

- Pinned tool pre-flight (`doctor/gate.ts preflightGate`, identical at f8ec095 and 9f08aed): runner.preflight opens a prompt-less probe session even when the auth or model probe failed. `leftoverOf` reports only runtime `stopped === false` or a workspace that could not be removed; a failed probe-session disconnect or delete is not a leftover line.
- Look-alikes ledger: a reserved but unsettled unit is settled as `interrupted` on resume, never relaunched. `started === false` settles at $0; `costUsd == null` settles at the reservation.
- 2026-12-03: `node --test tests/benchmarks` gave 2715 tests, 2708 pass, 6 skipped, 1 fail. The failure is the known one in the follow-up's packets test. `look-alikes-retry-20261203` alone: 339 pass, 1 skip.
- Look-alikes `seal.mjs` guard errors start with `stopped: ` or are seal failures that `verifySealed` has already written to the study's `stop.json` as custody. They never start with `custody: `, so the dev catch's custody pattern never matches them.

## Chat helper and CLI outputs (verified in src, 2026-12)

- The chat skill (`skills/copilot-skill-creator`) has no CI. Its free check: `npm run skillforge -- validate ..\..\skills\copilot-skill-creator` from tools/copilot-skill-creator gives 0 errors and 1 `EXECUTABLE_BUNDLED` warning.
- Dry-run session fields: create, edit, improve, optimize and eval generate report `maxSessions`. trigger test, eval run and eval certainty report `sessions`.
- Text output clips `create` assumptions and `edit` changes.md at 30 lines (`recordedLines`). JSON has `assumptions` (create) and `changes` plus `notes` (edit).
- `create --out` must be absent or an empty folder. Otherwise it exits 6, even with `--dry-run`. The CLI does not refuse an `--out` inside a skills root.
- install: `--target` cannot be combined with `--scope` or `--project`; `--scope personal` cannot be combined with `--project`. All give a usage error.
  - When the existing skill is identical, it prints "Nothing to install" and exits 0.
  - When it differs, `--apply` without `--replace` exits 6.

## Open proposals
