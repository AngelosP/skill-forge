# Deploy

Last verified: 2026-11-29

Skillforge runs on your own Windows machine; there is no server. Two pieces can be delivered:

| Piece | How | Lands in |
| --- | --- | --- |
| The chat skill, `copilot-skill-creator` | `install.ps1` copies it | `<Copilot home>\skills\copilot-skill-creator` |
| The CLI, `skillforge` | `npm run release` builds a package file | `tools/copilot-skill-creator/release/`, then wherever you install it with npm |

The chat skill runs the CLI through its launcher, so a chat install still needs a set-up checkout ([RUN.md](RUN.md#set-up)) or a `skillforge` command on `PATH`.

## Install the chat skill

1. Set up the tool: [RUN.md](RUN.md#set-up).
2. From `tools/copilot-skill-creator`, tell the launcher where the tool is:

   ```powershell
   [Environment]::SetEnvironmentVariable('SKILLFORGE_ROOT', (Get-Location).Path, 'User')
   ```

3. From the repository root, preview the copy, then make it:

   ```powershell
   .\install.ps1 -WhatIf
   .\install.ps1
   ```

4. Restart VS Code or the Copilot CLI terminal, so they pick up the variable.

`install.ps1` copies `skills/copilot-skill-creator` into the `skills` folder of your Copilot home. That is `COPILOT_HOME` if set, otherwise `$HOME\.copilot`; `-CopilotHomePath` overrides both.

- It overwrites files with the same names.
- It deletes nothing.
- It doesn't change any environment variable.

Rerun it after updating the skill. Other ways to set it up: [Use it from Copilot chat](../tools/copilot-skill-creator/docs/windows.md#use-it-from-copilot-chat).

### Verify

- The skill file exists: `Test-Path "$HOME\.copilot\skills\copilot-skill-creator\SKILL.md"`. Use your own Copilot home if it is elsewhere.
- In Copilot chat, ask it to create a skill. Copilot should load `copilot-skill-creator`. Before any command that spends premium requests, the skill should show a preview and ask you.

### Roll back or remove

There is no uninstall script.

- **To remove the skill,** delete the `copilot-skill-creator` folder from your Copilot home's `skills` folder.
- **To go back to an earlier version,** check that version out and delete the installed folder. Then run `install.ps1` again.
- Installing over the folder isn't a clean rollback: files that only the newer version had would stay behind.

### Upgrading from my-copilot-config

Skillforge used to live in `AngelosP/my-copilot-config` ([decision 0003](decisions/0003-own-repository-keeping-the-layout.md)).

1. Point `SKILLFORGE_ROOT` at this checkout's `tools/copilot-skill-creator`, as in step 2 above. The old value points at the previous checkout.
2. Reinstall from this repository.

That repository's setup no longer updates the skill. It does not remove copies already installed.

## Release the CLI

The package is private and ships as an npm package file. In `tools/copilot-skill-creator`:

1. Set the new version in both `package.json` and `package-lock.json`: `npm version <x.y.z> --no-git-tag-version`. The release script refuses to run if the two disagree.
2. If the Copilot SDK changed, update the verified SDK pair, as [Making a release](../tools/copilot-skill-creator/docs/development.md#making-a-release) describes.
3. Run `npm run check`.
4. Run `npm run release`. It checks the lock file, builds `dist`, and packs `release/copilot-skill-creator-<version>.tgz` with a shrinkwrap copied from `package-lock.json`. `release/` is git-ignored.
5. In [CHANGELOG.md](../CHANGELOG.md), move the `Unreleased` entries under the new version and date.

The tracked `release/copilot-skill-creator-0.1.0.tgz` is historical. Keep it, and don't replace it.

No release has been tagged in this repository.

A normal `npm install` of the package file may ignore its shrinkwrap and pick newer dependency versions. To install exactly the locked versions, follow the extract-and-`npm ci` steps in [Making a release](../tools/copilot-skill-creator/docs/development.md#making-a-release).
