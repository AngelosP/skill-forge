# Security memory

## Map

- Threat model, token handling and reporting: `tools/copilot-skill-creator/docs/security.md`.
- Token and environment variables: `docs/RUN.md#settings`; the Copilot runtime receives only an allow-listed environment.

## Commands

- Look-alikes harness tests (repo root, offline, AI launches stubbed, scratch dirs in cwd are cleaned up): `node --test tests/benchmarks/creator-comparison/look-alikes`.

## Learned

- Benchmark path guards differ: `look-alikes/packets.mjs` `outsideCheckout` uses `fs.realpathSync.native` (expands 8.3 and subst names) and guards the final packet root, each final packet folder and the final requests (it is the only writer of final requests). `seal.mjs` and `dev.mjs` use the shared `run-config.mjs` `realPathAllowMissing`, which stops at the drive root but uses JS `fs.realpathSync` (links only). `execute-study.mjs` `privateRoot` (native-realpath equality, no `.git` ancestor, private DACL) is the strong run-folder guard.
- `look-alikes/packets.mjs` caps `candidates.json` and `judge.json` at 1 MiB and deletes a stale `<id>.json` before ingest or select. `seal.mjs` accepts the archive only if `verifyFrozen(...).ok === true`.
- `look-alikes/worktrees.mjs` `checkRevision` limits product diffs to `prompts/author.md` (required) plus `tools/copilot-skill-creator/tests/`. Each arm's `head-to-head/authoring.mjs` and `operator.mjs` load from its own worktree, and no pin hashes them.
- `look-alikes` tests create scratch folders in the cwd (`.look-alikes-*`) and in `requests/.packets-*`, and remove them afterwards. Folders seen during a concurrent run are in-flight, not leaks.
- `look-alikes/worktrees.mjs` `git()` strips `GIT_*`, sets `core.fsmonitor=false`, and uses `--end-of-options` and hex-checked SHAs. Arm launches get an allow-listed environment with no tokens and no `NODE_OPTIONS`.

## Baselines

- 2026-11-29, Node v26.13.1, git 2.56: look-alikes harness tests 251/251 pass. After fixes: 277/277 pass, 0 skipped (including the unused-drive termination test), no scratch folders left behind.

## Open proposals
