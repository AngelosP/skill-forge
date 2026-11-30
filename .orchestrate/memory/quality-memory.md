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

## Open proposals
