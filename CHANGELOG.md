# Changelog

Notable user-visible changes to Skillforge. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Changed

- Built and sealed a fresh look-alike comparison. Its first paid development run stopped after $0.98 of charges, because the pinned tool shortens record-folder names to 24 characters and one development task ID had 25. That study is halted. It restarts as `look-alikes-restart-20261203`, with that task renamed and a seal-time check on task IDs. No results yet. See the [protocol](tests/benchmarks/creator-comparison/look-alikes-restart-20261203/protocol.md).
- Final request and packet paths enforce private directory/file permissions or Windows ACLs, refuse insecure existing paths, and redact private paths from failure and result records.
- New skills get tighter descriptions. A first draft's description is now anchored on the requested result and the output file. Its exclusions target nearby jobs that use the same data. In a 9-task pilot, a skill was still chosen for 9/9 of the requests it was meant for. Look-alike requests that chose it fell from 1/18 to 0/18. See [BENCHMARKS.md](docs/BENCHMARKS.md#description-guidance-pilot).
- Skillforge moved from `AngelosP/my-copilot-config` to this repository. Point `SKILLFORGE_ROOT` at the new checkout and reinstall the chat skill: [Upgrading from my-copilot-config](docs/DEPLOY.md#upgrading-from-my-copilot-config).

### Fixed

- Under Windows PowerShell 5.1, the chat skill's launcher passes arguments that contain double quotes, backslashes, blank lines or empty strings to the CLI unchanged. If the launcher falls back to a `skillforge.cmd` on `PATH`, line breaks and `%VAR%` in arguments are still not safe: see [PowerShell](tools/copilot-skill-creator/docs/windows.md#powershell).
