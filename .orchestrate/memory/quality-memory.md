# Quality memory

## Map

- Code patterns and commit style: `docs/CONVENTIONS.md`; before-commit checklist: `CONTRIBUTING.md`.
- Docs must change in the same commit as the code, plus `CHANGELOG.md` under `Unreleased` for user-visible changes (`CONTRIBUTING.md`).
- Files under `tests/benchmarks/creator-comparison/` and `tools/copilot-skill-creator/tests/fixtures/runs/` are byte-exact records: `docs/decisions/0004-byte-exact-benchmark-records.md`.

## Commands

- From `tools/copilot-skill-creator`: `npm run lint` (Biome, configured in `biome.json` there), `npm run typecheck`, `npm run check` (both plus the offline tests).

## Learned

## Baselines

## Open proposals
