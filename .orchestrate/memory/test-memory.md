# Test memory

## Map

- Test commands and what CI runs: `docs/RUN.md#test`, `CONTRIBUTING.md#before-you-commit`, `.github/workflows/copilot-skill-creator.yml`.
- Live tests and their cost: `tools/copilot-skill-creator/docs/development.md`.
- CI covers only `tools/copilot-skill-creator/` and the workflow file. The chat skill, `install.ps1` and `tests/benchmarks/` have no CI.

## Commands

- cwd `tools/copilot-skill-creator`: `npm run check` (type check, Biome lint, Vitest offline tests); one file: `npx vitest run tests/unit/<name>.test.ts`.
- cwd repository root: `node --test tests/benchmarks` when anything under `tests/benchmarks/` changed (takes a few minutes).
- `npm run test:live` and any command that starts AI sessions spend premium requests: ask the maintainer first.

## Learned

## Baselines

- 2026-11-30, `main` before issue #1: `npm run check` passed with 2710 tests passed and 3 skipped across 100 test files.

## Open proposals
