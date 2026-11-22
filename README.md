# Skillforge

Skillforge creates, tests, and improves GitHub Copilot skills. The
[tool README](tools/copilot-skill-creator/README.md) covers prerequisites,
commands, safety, and examples.

The CLI, its Copilot skill, and its tests are maintained in this repository.
The existing directory layout is retained so the historical benchmark records
and their relative paths remain usable.

## Setup on Windows

From the repository root, install the CLI dependencies and check the tool:

```powershell
Set-Location .\tools\copilot-skill-creator
npm ci
npm run check
npm run skillforge -- doctor
```

To use the `copilot-skill-creator` skill in Copilot chat, set the tool location,
return to the repository root, and install the skill:

```powershell
[Environment]::SetEnvironmentVariable('SKILLFORGE_ROOT', (Get-Location).Path, 'User')
Set-Location ..\..
.\install.ps1 -WhatIf
.\install.ps1
```

Setup copies the skill into Copilot home and overwrites matching files; it
does not delete other files or change the environment variable. Restart VS Code
or the Copilot CLI terminal to pick up the variable. Rerun setup after updating
the skill. For other installation options, see the
[Windows guide](tools/copilot-skill-creator/docs/windows.md).

If upgrading from `my-copilot-config`, update `SKILLFORGE_ROOT` as above: the
old value points at the previous checkout. That repository's setup no longer
updates the skill; existing installed copies are not removed automatically.

## Historical studies

The [creator comparison](tests/benchmarks/creator-comparison/README.md) and
[retained-authoring validation](tests/benchmarks/creator-validation/RESULTS.md)
include their reports, inputs, and tooling. Their immutable registrations refer
to commits and paths in the original `AngelosP/my-copilot-config` repository.
This repository starts with fresh history: use the original repository when a
historical tool needs those exact commits. Do not rewrite the recorded pins.
