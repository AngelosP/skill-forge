# Run

Last verified: 2026-11-29

How to set up Skillforge from this repository, run it and test it. To install the chat skill or build a release, see [DEPLOY.md](DEPLOY.md).

## Prerequisites

- **Windows.** It is the only platform tested live; others are untested.
- **Node.js** `^22.18.0 || ^24.0.0 || >=26.0.0`, per `engines` in [package.json](../tools/copilot-skill-creator/package.json). CI checks Node 22, 24 and 26.
- **GitHub Copilot access**, through a GitHub CLI login or a token; see [Settings](#settings).
- **PowerShell**, for the chat skill's launcher and the installer.

The tool README has the full list: [Prerequisites](../tools/copilot-skill-creator/README.md#prerequisites).

## Set up

There is no `package.json` at the repository root. Run npm from the tool folder:

```powershell
Set-Location .\tools\copilot-skill-creator
npm ci
npm run check
npm run skillforge -- doctor
```

`npm run check` runs the type check, the linter and the offline tests. `doctor` checks Node, the SDK, your sign-in, the model and session isolation. It costs no premium requests. See [`skillforge doctor`](../tools/copilot-skill-creator/docs/cli.md#skillforge-doctor).

## Run the CLI

From `tools/copilot-skill-creator`:

```powershell
npm run skillforge -- <command> [options]
```

Keep the `--`: without it, npm takes the options as its own. The commands are in [cli.md](../tools/copilot-skill-creator/docs/cli.md).

**Cost:** any command that starts AI sessions uses Copilot premium requests. Preview those commands with `--dry-run` first, and use `--max-runs` to cap them.

To use Skillforge from Copilot chat instead, install the skill: [DEPLOY.md](DEPLOY.md#install-the-chat-skill).

## Settings

The code reads no `.env` file. These environment variables are optional:

| Variable | What it does | Read by |
| --- | --- | --- |
| `SKILLFORGE_ROOT` | Where the chat skill's launcher finds the tool: the `tools/copilot-skill-creator` folder of a checkout. If it is set but wrong, the launcher stops; it doesn't look elsewhere. Unset, the launcher looks for the tool relative to its own folder, which works when it runs from a checkout, then for a `skillforge` command on `PATH`. | [skillforge.ps1](../skills/copilot-skill-creator/scripts/skillforge.ps1) |
| `COPILOT_HOME` | The Copilot home that `install.ps1` copies the skill into. Default: `$HOME\.copilot`. | [install.ps1](../install.ps1) |
| `SKILLFORGE_GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` | A GitHub token for Copilot. The first one set wins, in this order. With none set, the runtime uses your GitHub CLI login. Never write a token into a file in this repo. | [cli.md](../tools/copilot-skill-creator/docs/cli.md#environment-variables) |
| `SKILLFORGE_EXTRA_PATH` | Extra folders to add to `PATH` for the Copilot runtime. The GitHub CLI's usual Windows folders are added automatically. | `src/runtime/isolation/env.ts` |
| `SKILLFORGE_LIVE` | Turns on the live tests in `tests/sdk-smoke`. `npm run test:live` sets it for you. | Set by `vitest.live.config.ts`; read by `tests/sdk-smoke/support.ts` |

The Copilot runtime gets only an allow-listed set of environment variables, and your token variables are not among them. If one is set, Skillforge gives the token to the Copilot SDK, which passes it to the runtime as `COPILOT_SDK_AUTH_TOKEN` so it can sign in. See [security.md](../tools/copilot-skill-creator/docs/security.md#the-model-is-policed-not-sandboxed).

## Test

From `tools/copilot-skill-creator`:

| What | Command |
| --- | --- |
| All offline tests | `npm test` |
| One test file | `npx vitest run tests/unit/<name>.test.ts` |
| Type check | `npm run typecheck` |
| Lint and format check | `npm run lint` (`npm run format` rewrites files) |
| Everything CI checks | `npm ci --ignore-scripts`, `npm run check`, `npm run build`, then `node dist/cli/index.js --version` |

The offline tests use no network and no credentials.

**Live tests spend premium requests.** Run them only by hand and on purpose: `npm run test:live`. One file costs nothing: `npm run test:live -- tests/sdk-smoke/compat.test.ts`. What each live test costs: [The live tests](../tools/copilot-skill-creator/docs/development.md#the-live-tests).

The benchmark tooling has its own offline tests. Run them from the repository root:

```powershell
node --test tests/benchmarks
```

They take a few minutes. Running a study costs money; see [BENCHMARKS.md](BENCHMARKS.md#reproducing).

The VS Code end-to-end check is a manual procedure: [vscode-smoke-test.md](../tools/copilot-skill-creator/docs/vscode-smoke-test.md).

## Troubleshooting

| Problem | Fix |
| --- | --- |
| npm can't find `package.json` | You are at the repository root. Run npm from `tools/copilot-skill-creator`. |
| Options are ignored or npm complains about them | Put `--` between `npm run skillforge` and the command. |
| Text with double quotes or blank lines arrives mangled | Windows PowerShell 5.1 passes such arguments wrongly to programs. The chat skill's launcher corrects for this. When you run Node or npm yourself, use single quotes and put long text in a file. See [PowerShell](../tools/copilot-skill-creator/docs/windows.md#powershell). |
| Captured output shows `├⌐` or similar | PowerShell 5.1 decoded UTF-8 with the console code page. See [PowerShell](../tools/copilot-skill-creator/docs/windows.md#powershell). |
| The chat skill says it cannot find the tool | Set `SKILLFORGE_ROOT` (see [Settings](#settings)), run `npm ci` in that folder, and restart VS Code or the terminal. |

More: [Windows troubleshooting](../tools/copilot-skill-creator/docs/windows.md#troubleshooting) and [CLI troubleshooting](../tools/copilot-skill-creator/docs/cli.md#troubleshooting).
