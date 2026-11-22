# Windows

skillforge was built and tested on Windows 11 with Windows PowerShell 5.1 and Node 26.13.1; the offline tests also pass on Node 22.23.5 and 24.22.3. Other platforms are untested. This page covers setting it up on Windows and the Windows behavior worth knowing. The commands themselves are in [cli.md](cli.md).

## Set it up

1. **Install Node.js** 22.18 or later, for example with `winget install OpenJS.NodeJS.LTS`. The accepted range is `^22.18.0 || ^24.0.0 || >=26.0.0`; those versions run the TypeScript source directly. The live runs used Node 26; Node 22 and 24 passed the offline tests.
2. **Sign in to GitHub** with Copilot access. Install the GitHub CLI (`winget install GitHub.cli`) and run `gh auth login`, or set a token in one of the variables listed in [cli.md](cli.md#environment-variables). The runtime finds `gh.exe` in its default install folders by itself. If yours is somewhere else, add its folder to `SKILLFORGE_EXTRA_PATH`.
3. **Install the tool's dependencies** in a new terminal, so that it sees the new `PATH`:

   ```powershell
   cd <your checkout>\tools\copilot-skill-creator
   npm ci
   npm run check
   npm run skillforge -- doctor
   ```

   With npm 11, `npm ci` ends with a warning that `koffi`'s install script was not run. That is expected: skillforge never loads `koffi` ([details](sdk-compatibility.md#35-environment)). `npm run check` needs no sign-in. `doctor` checks Node, the SDK, your sign-in, the model and the folders skillforge writes to, and sends no prompt.

## Use it from Copilot chat

The [copilot-skill-creator skill](../../../skills/copilot-skill-creator/SKILL.md) runs skillforge through a PowerShell [launcher](../../../skills/copilot-skill-creator/scripts/skillforge.ps1). The repository's [install.ps1](../../../install.ps1) copies the skill into your Copilot home, and that copy finds the tool through `SKILLFORGE_ROOT` or a `skillforge` command on `PATH`. Set the variable once, from the tool's folder:

```powershell
[Environment]::SetEnvironmentVariable('SKILLFORGE_ROOT', (Get-Location).Path, 'User')
```

Programs see a new user variable only when they start, so restart VS Code, or the terminal that runs the Copilot CLI, afterwards. Rerun `install.ps1` from the repository root after updating the skill, because it copies files rather than linking them.

The launcher exits 4 when it cannot run the tool, and says why: `SKILLFORGE_ROOT` names a folder that is not the tool, Node is missing or too old, or `npm ci` has not run.

If PowerShell says that running scripts is disabled on this system, its execution policy blocks the launcher. Check your organization's policy before you change it. `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` lets your own local scripts run.

## PowerShell

- **Double quotes inside arguments.** Windows PowerShell 5.1 passes double quotes inside an argument to a program such as Node incorrectly: `node … create 'say "hi there"'` reaches Node as different arguments. The skill's launcher, `skillforge.ps1`, corrects for this when it runs Node itself or a `skillforge` program (`.exe`) found on `PATH`, so arguments given to it, including double quotes, blank lines and empty strings, reach skillforge unchanged. A `skillforge.cmd` found on `PATH` still goes through the Windows command prompt, which cuts an argument at a line break, expands `%VAR%` and may act on `&` and `|`. When you run Node or `npm run skillforge` yourself, or an npm-installed `skillforge` command, use single quotes, keep double quotes out of the text, and put long text in a file, as with `create --context <file>`.
- **Separate npm's arguments.** `npm run skillforge -- <command>` needs the `--`, or npm takes the options as its own.
- **Read the exit code** from `$LASTEXITCODE`. The codes are in [cli.md](cli.md#exit-codes).
- **Capture output as UTF-8.** skillforge writes UTF-8. A console window shows it correctly, but when PowerShell 5.1 captures a program's output, for example `$result = skillforge … --json | ConvertFrom-Json`, it decodes it with the console's code page. With the default code page 437, `café …` becomes `caf├⌐ ΓÇª`. Run this first in that session:

  ```powershell
  [Console]::OutputEncoding = [Text.Encoding]::UTF8
  ```

## Where files go

| What | Where |
| --- | --- |
| Results, records and snapshots | `.skillforge\` under the current folder. It is git-ignored only in this repository: elsewhere, add `.skillforge/` to `.gitignore`, because the records hold absolute paths. |
| Temporary trial workspaces | `%TEMP%\skillforge\`, deleted after each trial. `--sandbox-root` moves them. The empty `skillforge` folder is left behind. |
| Installed skills | `<project>\.github\skills\<name>` with `install --scope project`, and `%USERPROFILE%\.copilot\skills\<name>` with `--scope personal`. |

The sandbox root must be on a local disk. A network share, a device path, a drive root, and your home folder or any folder above it are refused (exit 6); a folder inside your home folder, such as the default, is fine. A path that starts with two slashes or backslashes counts as a share, except the `\\?\C:\…` spelling of a drive path. The model sees the workspace's path, which holds your user name unless you choose a sandbox root without it.

## Windows file names

- **Letter case** is ignored only for the letters A to Z when skillforge compares paths. Two names that differ only in the case of another letter count as different.
- **Names Windows reserves** are refused wherever a suite, a manifest or an archive names a path, on every platform: device names such as `con`, `nul`, `com1` and `lpt1` (with or without an extension), a name that ends with a dot or a space, and the characters `< > " | ? *` and `:`. A skill that holds such a file could not be checked out on Windows.
- **Links and junctions** inside a skill, a fixture or a benchmark folder are refused, not followed. The folder you name may itself be one; it is resolved first. See [security.md](security.md#paths-links-and-existing-files).
- **Long paths** over 260 characters were not tried. Keep the project folder and `--sandbox-root` short if a command reports a path it cannot reach.

## Stopping a command

| Action | What happens | Exit code |
| --- | --- | --- |
| Ctrl-C or Ctrl-Break | Stops cleanly: cancels the running sessions, keeps what was recorded, stops the runtimes and deletes the workspaces. | 5 for a run that stopped this way |
| A second Ctrl-C or Ctrl-Break | Quits at once, after deleting the workspaces it can. Writes no report. | 130 after Ctrl-C, 149 after Ctrl-Break |
| Stopping takes more than 30 s | Quits at once, the same way. | That of the first key: 130 or 149 |
| Closing the terminal | Stops cleanly, but quits at once if that takes more than 8 s, because Windows ends the process about 10 s after its console closes. | 129 when it quits at once |

After a quit, `skillforge report <run-dir>` builds the report from the trials on disk. Details are in [cli.md](cli.md#stopping-a-command).

Windows refuses to delete a folder while a program holds a file in it open, and a runtime may fail to stop. Either is reported as a leftover, with exit 5 and the folder's path. Check Task Manager for a `copilot-runtime` process and end it, then delete the folder. See [Cleanup that did not finish](cli.md#cleanup-that-did-not-finish).

## The review page

`review.html` is a file in the benchmark folder that loads nothing from the network. Open it in a browser, or run `skillforge report <run-dir> --open`, which hands it to `explorer.exe` and so to your default browser; `compare --out <dir> --open` does the same for `compare.html`. `--open` was not tried on a real desktop. If it fails, the command prints a warning and the path, and still succeeds.

"Download feedback.json" saves the file wherever your browser saves downloads, usually `%USERPROFILE%\Downloads`. Move it into the benchmark folder, next to `review.html`, before you run `report` or `improve --feedback`.

VS Code's integrated browser opened the page only from a folder in a trusted workspace, and there the page worked. Its download was not observed.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `node` is not recognized | Install Node.js and open a new terminal. |
| `running scripts is disabled on this system` | See the execution policy note in [Use it from Copilot chat](#use-it-from-copilot-chat). |
| The launcher exits 4 | Read its message. Set `SKILLFORGE_ROOT` to the `tools\copilot-skill-creator` folder, run `npm ci` there, and restart VS Code. |
| `doctor` reports no sign-in | Run `gh auth login`, or set a token variable. If `gh` is not in its default folder, add its folder to `SKILLFORGE_EXTRA_PATH`. |
| Garbled characters in captured output | Set `[Console]::OutputEncoding = [Text.Encoding]::UTF8` before capturing. |
| Exit 6 naming `--sandbox-root` | Choose a folder on a local disk, inside your home folder or elsewhere, but not the home folder itself or a drive root. |
| Exit 5 with a `warning:` about a leftover | End the `copilot-runtime` process in Task Manager, then delete the folder it names. |
| An installed skill does not show up | Start a new chat session, or run `/skills reload` in the Copilot CLI. See [cli.md](cli.md#troubleshooting). |
