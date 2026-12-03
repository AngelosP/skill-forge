# Contributing

Skillforge has one maintainer, [@AngelosP](https://github.com/AngelosP). The repository is private.

## Branches and pull requests

- Work lands on `main`. The history is linear, and `main` is the only branch.
- CI runs the offline checks on pushes to `main` and on pull requests, but only when they touch `tools/copilot-skill-creator/` or the [workflow file](.github/workflows/copilot-skill-creator.yml). Changes to the chat skill, the installer or the benchmarks get no CI, so check them yourself.

## Before you commit

1. From `tools/copilot-skill-creator`, run what CI runs: `npm ci --ignore-scripts`, `npm run check`, `npm run build`, then `node dist/cli/index.js --version`.
2. If you changed anything under `tests/benchmarks/`, run `node --test tests/benchmarks` from the repository root. One failure is expected; see [the known failure](docs/BENCHMARKS.md#offline-checks-free).
3. Run a live test only when the change needs one, such as a prompt change that affects what the AI does. Live tests spend premium requests, so ask the maintainer first. See [RUN.md](docs/RUN.md#test).
4. Update the docs in the same commit:
   - the doc that describes what you changed;
   - [CHANGELOG.md](CHANGELOG.md) under `Unreleased`, for anything users would notice;
   - the docs table in [README.md](README.md), if you add or remove a doc.

Commit message style: [CONVENTIONS.md](docs/CONVENTIONS.md#commits).

## Benchmarks

- Never edit a recorded study. Put new evidence in a new study folder.
- Don't change the tool or a study's inputs while a sealed study runs.
- Ask the maintainer before starting a study that spends money.

The details: [BENCHMARKS.md](docs/BENCHMARKS.md#records-and-integrity).

## Security problems

Report them privately to the maintainer, not in an issue: [Reporting a problem](tools/copilot-skill-creator/docs/security.md#reporting-a-problem).
