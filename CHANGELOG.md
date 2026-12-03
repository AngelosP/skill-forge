# Changelog

Notable user-visible changes to Skillforge. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Changed

- Built and sealed a fresh look-alike comparison. Its first paid development run stopped after $0.98 of charges, because the pinned tool shortens record-folder names to 24 characters and one development task ID had 25. It restarted as `look-alikes-restart-20261203`, with that task renamed and a seal-time check on task IDs. That run stopped after $1.48 of charges, when a network blip failed the tool's pre-flight check before any prompt was sent. Both studies are halted. It restarts again as `look-alikes-retry-20261203`, which relaunches a launch that provably stopped at that check up to 3 times, and otherwise counts it as unscored rather than stopping. No results yet. See the [protocol](tests/benchmarks/creator-comparison/look-alikes-retry-20261203/protocol.md).
- Final request and packet paths enforce private directory/file permissions or Windows ACLs, refuse insecure existing paths, and redact private paths from failure and result records.
- New skills get tighter descriptions. A first draft's description is now anchored on the requested result and the output file. Its exclusions target nearby jobs that use the same data. In a 9-task pilot, a skill was still chosen for 9/9 of the requests it was meant for. Look-alike requests that chose it fell from 1/18 to 0/18. See [BENCHMARKS.md](docs/BENCHMARKS.md#description-guidance-pilot).
- Skillforge moved from `AngelosP/my-copilot-config` to this repository. Point `SKILLFORGE_ROOT` at the new checkout and reinstall the chat skill: [Upgrading from my-copilot-config](docs/DEPLOY.md#upgrading-from-my-copilot-config).

### Fixed

- Under Windows PowerShell 5.1, the chat skill's launcher passes arguments that contain double quotes, backslashes, blank lines or empty strings to the CLI unchanged. If the launcher falls back to a `skillforge.cmd` on `PATH`, line breaks and `%VAR%` in arguments are still not safe: see [PowerShell](tools/copilot-skill-creator/docs/windows.md#powershell).
