# Changelog

Notable user-visible changes to Skillforge. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- `create --examples` learns style from labelled examples and saves validated user data after authoring. `edit` automatically uses stored examples, with a one-edit override that never changes the store. Both enforce prompt-size budgets and warn about possible 12-word copying in the chosen skill, without extra model sessions.
- Per-output pending/approved/rejected decisions in current review pages, with separate `verdicts.json` download/import controls. Offline `review load` validates run, snapshot, skill and complete recorded-answer bindings; `examples add` imports a full examples store or only explicitly selected saved decisions, deduplicating by content without changing automatic grades or existing case feedback.
- An optional `evals/examples.json` file for labelled examples and a style note, checked by `validate`. `package` and `install` leave it out by default and warn when it is included. This build defines the `taste` check, the per-run choice of an AI or human judge, and the `verdicts.json` and `certainty.json` record formats.
- Enabled explicit AI/human taste evaluation and validation, saved-verdict reconciliation, and `eval certainty` with held-aside checks and session caps. Pending/unverified taste stays outside pass/fail rates; saved AI evidence is bound to its trial and answer, and example-copy protection rechecks inputs immediately before use.
- Taste results in reports (judge, certainty, per-check counts, caveats, a separate taste-judge cost and an honest total) and in `compare` (taste regressions vs unknown changes, withheld across different judges); Anthropic export leaves taste checks out with a warning. Runs with taste checks need Skillforge 1.1.0 or later.
- `improve` works with taste checks (`--taste-judge ai|human`): it holds cases aside that the rewriting sessions never see, never promotes a version that loses a liked output or does worse on the held-aside cases, warns about passages copied from saved examples, requires a current certainty check for an AI judge, and with a human judge pauses for verdicts and continues with `--resume` without rerunning finished sessions.

### Changed

- Lead the landing page with both benchmark wins: fewer mistaken activations and more matching-request activations, alongside a short introduction to Skillforge.

## 1.0.0 - 2026-12-05

### Added

- First official GitHub release, with a CLI tarball, checksum verification and an explicit strict-lock installation path. The npm package remains private and is not published to the npm registry.
- A dependency-free GitHub Pages landing page and source-ZIP onboarding for Copilot chat, with the CLI tarball documented as an optional CLI-only setup.
- Separate offline site checks and public-`main` Pages deployment, plus a private vulnerability reporting policy.

### Changed

- Published the sealed Copilot look-alike follow-up: **BETTER over 31 complete tasks**, with 3/1,116 false loads for Skillforge against 68/1,115 for archived Anthropic drafts, and 90/93 correct outputs for each. Execution remains `incomplete` because one interrupted correctness trial excluded the 32nd task; the original decision rule permits a verdict from 24 complete tasks. The report preserves the interruptions, unscored trials, separate calibration and final charge of $13.884346. See the [results](tests/benchmarks/creator-comparison/look-alikes-results-20261205/RESULTS.md).
- Built and sealed the comparison harness, including task-ID length checks and narrow retries of launches that provably stop at the tool's pre-flight check before sending a prompt. The two halted development runs remain unchanged, with their $0.979537 and $1.479559 charges and partial results reported separately from the successful $1.901922 development gate.
- Final request and packet paths enforce private directory/file permissions or Windows ACLs, refuse insecure existing paths, and redact private paths from failure and result records.
- New skills get tighter descriptions. A first draft's description is now anchored on the requested result and the output file. Its exclusions target nearby jobs that use the same data. In a 9-task pilot, a skill was still chosen for 9/9 of the requests it was meant for. Look-alike requests that chose it fell from 1/18 to 0/18. See [BENCHMARKS.md](docs/BENCHMARKS.md#description-guidance-pilot).
- Skillforge moved from `AngelosP/my-copilot-config` to this repository. Point `SKILLFORGE_ROOT` at the new checkout and reinstall the chat skill: [Upgrading from my-copilot-config](docs/DEPLOY.md#upgrading-from-my-copilot-config).

### Fixed

- Under Windows PowerShell 5.1, the chat skill's launcher passes arguments that contain double quotes, backslashes, blank lines or empty strings to the CLI unchanged. If the launcher falls back to a `skillforge.cmd` on `PATH`, line breaks and `%VAR%` in arguments are still not safe: see [PowerShell](tools/copilot-skill-creator/docs/windows.md#powershell).
