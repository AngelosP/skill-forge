# Test memory

## Map

- Test commands and what CI runs: `docs/RUN.md#test`, `CONTRIBUTING.md#before-you-commit`, `.github/workflows/copilot-skill-creator.yml`.
- Live tests and their cost: `tools/copilot-skill-creator/docs/development.md`.
- CI covers only `tools/copilot-skill-creator/` and the workflow file. The chat skill, `install.ps1` and `tests/benchmarks/` have no CI.

## Commands

- cwd `tools/copilot-skill-creator`: `npm run check` (type check, Biome lint, Vitest offline tests); one file: `npx vitest run tests/unit/<name>.test.ts`.
- cwd repository root: `node --test tests/benchmarks` when anything under `tests/benchmarks/` changed (takes a few minutes).
- `npm run test:live` and any command that starts AI sessions spend premium requests: ask the maintainer first.
- cwd repository root: `node --test tests/benchmarks/creator-comparison/look-alikes` runs only the look-alikes harness tests (offline, fake launchers, about 13 s). Do not run `look-alikes/run.mjs seal|dev|gate` or `packets.mjs` in a review: `dev` launches Copilot sessions, and seal and packets read the private final requests under `%LOCALAPPDATA%`.

## Learned

- look-alikes: `blind-key-check.test.mjs` runs all eight committed blind keys (200 cases each), alongside fake data-URL keys.
- look-alikes: `import.test.mjs` verifies the committed `frozen/` archive and pins the sha of `inventory.json`. Seal tests still stub `verifyFrozen`.
- look-alikes: `packets.test.mjs` writes scratch folders `requests/.packets-test-*` inside the checkout. Other tests use `.look-alikes-*` in the cwd. All are removed afterwards.

## Baselines

- 2026-11-30, `main` before issue #1: `npm run check` passed with 2710 tests passed and 3 skipped across 100 test files.
- Issue #1, untracked look-alikes folder: `node --test tests/benchmarks/creator-comparison/look-alikes` gave 251 tests, 251 passed, 0 failed, 0 skipped (Node v26.13.1, 13.3 s).
- 2026-11-29, after the issue #1 review fixes: the same command gave 277 tests, 277 passed, 0 failed, 0 skipped (23.3 s). The real blind keys, the committed `frozen/` archive and the committed dev selections are now checked by tests.

## Open proposals
