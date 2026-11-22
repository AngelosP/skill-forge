# VS Code smoke test

A manual check that VS Code finds a skill that `skillforge install` placed, and that a Copilot session in the Agents window uses it. It takes about ten minutes and starts two or three model sessions, which use your Copilot quota.

**Why it is manual.** A free live test already shows that the Copilot runtime, with its skill discovery on, lists a skill from each place `install` writes to ([sdk-compatibility.md §15.1](sdk-compatibility.md#151-where-the-runtime-finds-an-installed-skill)). Whether VS Code's own window shows the skill, offers it as a slash command and uses it needs a person at the window.

**Status.** The VS Code steps (2 to 4, and the last checks of 5) have not been run yet. The command-line steps were run as written while this page was written, and print what it describes. Record a run in the table at the end.

## Before you start

- VS Code with GitHub Copilot, signed in. Note the VS Code version (**Help > About**).
- skillforge, from source or a release ([cli.md](cli.md#running-it)). The commands below run from `tools\copilot-skill-creator`, in one PowerShell window.
- A scratch project, so that nothing lands in a real one:

```powershell
$scratch = "$env:TEMP\skillforge-vscode-smoke"
New-Item -ItemType Directory $scratch | Out-Null
git -C $scratch init
Copy-Item examples\stock-level-report\skills\stock-level-report\evals\fixtures\inventory.csv $scratch
```

`install` leaves a skill's `evals\` folder out, so the sample `inventory.csv` is copied into the project by hand.

## 1. Install the skill

```powershell
npm run skillforge -- install examples\stock-level-report\skills\stock-level-report --project $scratch
npm run skillforge -- install examples\stock-level-report\skills\stock-level-report --project $scratch --apply
```

- [ ] The preview names `$scratch\.github\skills\stock-level-report` as the destination, lists `SKILL.md` as the only file and `evals/` as left out, and says nothing was written.
- [ ] `--apply` exits 0, says the skill was installed, and that folder now holds `SKILL.md`.

## 2. VS Code lists it

Open the Agents window: run `code --agents`, select **Open in Agents** in VS Code's title bar, or run **Chat: Open Agents window** from the Command Palette ([VS Code: open the Agents window](https://code.visualstudio.com/docs/agents/run/agents-window#_open-the-agents-window)). Select **New Session**, then:

- **This Computer** in the environment picker, and **Open Folder** with the scratch folder in the workspace picker;
- **Branch**, not **New Worktree**, in the isolation picker. A new worktree does not get untracked files ([VS Code: choose where an agent makes changes](https://code.visualstudio.com/docs/agents/run/agents-window#_choose-where-an-agent-makes-changes)), so it would have neither the skill nor `inventory.csv`;
- the **Copilot** harness.

Before sending anything, select **Customizations** in the sidebar (or run **Chat: Open Customizations**) and open **Skills**.

- [ ] `stock-level-report` is listed as a workspace skill, once.
- [ ] Opening it shows the installed `SKILL.md`. VS Code requires `name` to match the folder, and a name with characters it does not allow makes the skill fail to load without a message ([VS Code: SKILL.md file format](https://code.visualstudio.com/docs/agent-customization/agent-skills#_skillmd-file-format)), so a missing entry is the sign of that. `install` validates the name first, so it should not happen.

## 3. A session runs it on request

In the new session, type `/` in the chat input.

- [ ] `/stock-level-report` is offered.

Send `/stock-level-report for inventory.csv`.

- [ ] The tool activity shows the skill's instructions being read.
- [ ] `stock-report.json` appears in the project, with `"report": "stock-level-report/v1"`, `"source": "inventory.csv"`, `"totalSkus": 10` and `"lowStockCount": 5`.
- [ ] `lowStock` lists, in this order, `BOLT-M8` (shortfall 60), `WID-001` (7), `WID-002` (5), `CAB-HDMI` (4) and `GAD-011` (3). `CAB-USB`, with 8 on hand and a reorder point of 8, is not in it.

## 4. A session chooses it on its own

Delete `stock-report.json`, start another **New Session** in the same folder (VS Code remembers the **Branch** choice), and send, without a slash command:

```text
Which items in inventory.csv have dropped below their reorder point? Please put together the report.
```

- [ ] The tool activity shows the skill being loaded, and `stock-report.json` is written in the house format.

This is one sample of a model's choice. If the skill is not chosen, try once more before reading anything into it: [VS Code's documentation](https://code.visualstudio.com/docs/agent-customization/agent-skills#_verify-a-skill) says that a skill being available does not guarantee the agent selects it. `skillforge trigger test` is the way to measure how often it is chosen.

## 5. Optional: a replaced version is picked up

Make a copy of the skill whose description says "running short" instead of "running low", and install it over the first one. `--store` keeps the archived version inside the scratch folder.

```powershell
$changed = "$scratch\changed\stock-level-report"
New-Item -ItemType Directory "$scratch\changed" | Out-Null
Copy-Item -Recurse examples\stock-level-report\skills\stock-level-report $changed
$text = [IO.File]::ReadAllText("$changed\SKILL.md")
[IO.File]::WriteAllText("$changed\SKILL.md", $text.Replace('running low', 'running short'))
npm run skillforge -- install $changed --project $scratch --apply
npm run skillforge -- install $changed --project $scratch --apply --replace --store "$scratch\.skillforge\snapshots"
```

- [ ] Without `--replace`, `install` refuses with exit 6 and writes nothing.
- [ ] With it, the output says `1 file changed: 1 modified`, names the snapshot the previous version is archived as, and prints a `skillforge apply ... --apply` command to put it back.
- [ ] In a new session, **Skills** still lists `stock-level-report` once, and opening it shows "running short".

Run the printed command to undo it, with `npm run skillforge --` in place of `skillforge` and `--store "$scratch\.skillforge\snapshots"` added, because `apply` archives the version it replaces too.

- [ ] It says `1 file changed: 1 modified`, and the installed `SKILL.md` says "running low" again.

## Clean up

```powershell
Remove-Item -Recurse -Force $scratch
```

Nothing was written outside `$scratch`.

## Record of runs

| Date | VS Code | Harness and model | Steps passed | Notes |
| --- | --- | --- | --- | --- |
| | | | | |
