# Skillforge

Skillforge writes GitHub Copilot skills from a plain-English description, then tests them with real Copilot sessions. One test asks whether Copilot picks the skill up for the right requests and leaves it alone for the wrong ones. The other asks whether the skill gets the work right. You can use it from Copilot chat, where the `copilot-skill-creator` skill drives it for you, or as a command-line tool, `skillforge`. It is inspired by Anthropic's skill-creator for Claude, but it is a separate tool built for Copilot.

```mermaid
flowchart LR
    Idea[Your description] -->|create| Draft[Skill]
    Draft -->|eval generate| Tests[Test cases]
    Tests -->|trigger test, eval run| Report[Report and review page]
    Report -->|improve, optimize description| Draft
    Report -->|package, install| Shared[Shared or installed skill]
```

## Quick start

You need Windows, Node.js 22 (from 22.18), 24, or 26 and later, and GitHub Copilot access (sign in with `gh auth login`). The full list is in [docs/RUN.md](docs/RUN.md#prerequisites). From the repository root:

```powershell
Set-Location .\tools\copilot-skill-creator
npm ci
npm run skillforge -- doctor
[Environment]::SetEnvironmentVariable('SKILLFORGE_ROOT', (Get-Location).Path, 'User')
..\..\install.ps1
```

Then restart VS Code and ask Copilot chat to create a skill. `doctor` checks your setup and costs nothing. Add `-WhatIf` to the last line to see what it would copy first.

## Is it safe to use?

Skillforge is careful with your money, your files and your secrets, and it says plainly where that care stops.

**What it does to protect you:**

- **It asks before it spends.** In Copilot chat, the skill tells Copilot to preview every command that starts AI sessions and tell you the most sessions it can start. Copilot then runs the command only after you say yes, and each yes covers one command. On the command line, `--dry-run` shows the plan for free. For tests and improvement loops, `--max-runs` refuses a plan that would start more sessions than you allow; the default is 60.
- **It never overwrites your skills behind your back.** New and edited skills are written to a new folder. Generating tests writes only into a new or empty folder, and importing Anthropic's tests moves their file aside before writing the new one. Only `apply --apply` and `install --apply --replace` replace an existing skill. They save the old version first and print the command that restores it. In chat, the skill tells Copilot to ask before either one.
- **Tests run fenced in.** Each test session gets:
  - a fresh Copilot runtime that doesn't load your settings or installed skills;
  - a throwaway folder that is deleted afterwards;
  - only file tools: no shell, no web access, no MCP servers.

  It may read only its folder and the skill under test, and write only to its folder. The one exception is the runtime's own session folder, which the runtime uses without asking; writes there are flagged. Each session is checked afterwards. A file call outside those folders, an extra tool or a changed input makes it invalid, so it is reported instead of scored.
- **Your secrets are kept out of the way.** The test runtime gets only a short list of your environment variables: system and profile folders, temp folders, locale, and proxy and certificate settings. Other variables, such as API keys, are withheld. If you set a token variable such as `GH_TOKEN`, it isn't copied either: Skillforge gives the token to the Copilot SDK, which passes it to the runtime under its own name so it can sign in. The AI in a test session has no shell, so it has no direct way to read any of these. Results record which proxy and certificate settings were set, never their values, because a proxy address can hold a password. Before results are recorded, text that looks like a token or password is replaced, and so is your home folder's path.
- **Every change to the tool is checked.** For each push to `main` or pull request that touches the tool, CI runs the type check, the linter, the offline tests and the build on Windows, with Node 22, 24 and 26. It needs no sign-in and spends nothing.

**Where the protection stops:**

- In chat, asking first is an instruction that Copilot follows, not something the code enforces. The command line runs what you tell it to.
- The rules on the AI are a permission policy, not an operating-system sandbox. The runtime runs with your user rights.
- Your prompts, the skill and every file the AI reads go to the GitHub Copilot service, as in any Copilot chat.
- Secret scanning is best effort. Copies of the files the AI wrote are kept unchanged, and review pages and snapshots keep file paths. Read a results folder before you share it.
- If the runtime can't report a session's tool list, a finished session is still scored.
- `package` leaves out files that usually hold secrets, such as `.env`, by name only. It doesn't look inside files.
- A skill you install from someone else can tell Copilot to do anything Copilot can do. Read it first, as you would a script.
- It has been tested live only on Windows, with Node 26.

The details, including what is only tested offline: [security.md](tools/copilot-skill-creator/docs/security.md) and [What a trial can touch](tools/copilot-skill-creator/docs/evaluation-methodology.md#what-a-trial-can-touch).

## How good are its skills?

The latest sealed follow-up, published on 2026-12-05, met its preregistered **"better"** rule: Skillforge's drafts loaded less often for look-alike requests, without failing the matching-request or correctness guards. The analysis includes **31 of 32 tasks**; one task was excluded because an interrupted correctness trial was never replayed.

| Measure | Skillforge | Anthropic's skill-creator |
| --- | --- | --- |
| Picked for the requests it was meant for | 717/743 (96.5%) | 709/744 (95.3%) |
| Correct output | 90/93 | 90/93 |
| Picked by mistake, for look-alike requests | 3/1,116 (0.3%) | 68/1,115 (6.1%) |

These are pooled counts over the complete tasks; the verdict uses equally weighted task differences. The original rule permits a verdict with at least 24 complete tasks, so **"better" does not mean the run was fully complete**: its recorded execution status remains `incomplete`.

The follow-up wrote 96 new Skillforge drafts and reused 96 archived Anthropic drafts, all used in Copilot. It reused the earlier tasks with newly sealed requests. The [original study](docs/BENCHMARKS.md#head-to-head-in-copilot) had found "not worse"; this is a separate result, not a rewrite of that record. Neither comparison tests skill improvement loops or choosing between several skills. The follow-up's interruptions, unscored trials, separate calibration and costs are in the [results](tests/benchmarks/creator-comparison/look-alikes-results-20261205/RESULTS.md).

Skills also make a real difference. In an earlier Copilot study on 12 fresh tasks, Copilot got 22 of 24 trials right with a Skillforge skill, against 3 of 24 with no skill.

Every study, with its design, numbers and limits: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Docs

| Doc | Covers | Read when |
| --- | --- | --- |
| [tools/copilot-skill-creator/README.md](tools/copilot-skill-creator/README.md) | The CLI: commands, examples, cost and safety, with links to its full docs | You want to use Skillforge |
| [docs/RUN.md](docs/RUN.md) | Prerequisites, setup, settings, tests, troubleshooting | You set up a checkout or run the tests |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Installing the chat skill, rolling it back, releasing the CLI | You install, upgrade or release |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md) | Every study comparing Skillforge with Anthropic's skill-creator | You want evidence that it works, or plan a new study |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The parts of the repository and how they connect | You need the big picture before changing something |
| [docs/CONVENTIONS.md](docs/CONVENTIONS.md) | Code style, shared pieces, line endings, commits, pitfalls | You change code or docs |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Branches, checks before committing, benchmark rules | You commit a change |
| [AGENTS.md](AGENTS.md) | Commands, gotchas and boundaries for coding agents | An AI agent works in this repository |
| [CHANGELOG.md](CHANGELOG.md) | Notable user-visible changes | You upgrade, or want to see what changed |
| [docs/decisions/0001-judge-skillforge-in-copilot.md](docs/decisions/0001-judge-skillforge-in-copilot.md) | Why Skillforge is judged by how its skills work in Copilot | You design a comparison or set goals |
| [docs/decisions/0002-evaluate-skills-without-a-shell.md](docs/decisions/0002-evaluate-skills-without-a-shell.md) | Why test sessions get file tools but no shell | You want to give test sessions more tools |
| [docs/decisions/0003-own-repository-keeping-the-layout.md](docs/decisions/0003-own-repository-keeping-the-layout.md) | Why Skillforge moved to its own repository and kept its folder layout | You want to move folders or rewrite old study pins |
| [docs/decisions/0004-byte-exact-benchmark-records.md](docs/decisions/0004-byte-exact-benchmark-records.md) | Why study records must keep their exact bytes | You touch `tests/benchmarks/` or line-ending settings |

## License

Apache-2.0: [LICENSE](LICENSE). Code adapted from Anthropic's skill-creator is credited in [NOTICE.md](tools/copilot-skill-creator/NOTICE.md).
