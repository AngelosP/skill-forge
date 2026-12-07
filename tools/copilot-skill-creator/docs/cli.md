# CLI reference

The recorded live runs used Windows with Node 26. The [SDK compatibility report](sdk-compatibility.md) distinguishes those observations from offline checks (including Node 22 and 24); see §12 for evaluation, §14 for optimization and improvement, and §15 for review, packaging and installation.

| Command | Uses model sessions | What it does |
| --- | --- | --- |
| [`doctor`](#skillforge-doctor) | No | Checks that this machine can run skillforge. |
| [`create`](#skillforge-create-description) | Yes | Writes a new skill from a plain-English description. |
| [`eval generate`](#skillforge-eval-generate-skilldir) | Yes | Writes a first evaluation suite for a skill, with checks proven against a reference output. |
| [`validate`](#skillforge-validate-skilldir) | No | Checks a skill folder and its evaluation suite. |
| [`trigger test`](#skillforge-trigger-test-skilldir-and-skillforge-eval-run-skilldir) | Yes | Measures whether Copilot picks the skill on its own, optionally against a previous version. |
| [`eval run`](#skillforge-trigger-test-skilldir-and-skillforge-eval-run-skilldir) | Yes | Grades output with the skill against output with no skill or with a previous version. |
| [`eval certainty`](#skillforge-eval-certainty-skilldir) | Yes | Measures AI taste judges against held-aside human-labelled examples. |
| [`report`](#skillforge-report-run-dir) | No | Rebuilds the reports of a finished or interrupted benchmark folder, and can export an evaluation for Anthropic's viewer. |
| [`review load`](#skillforge-review-load-run) | No | Validates and saves per-output human verdicts without changing grades. |
| [`examples add`](#skillforge-examples-add-skill) | No | Adds labelled examples from a file or explicitly selected saved review outputs. |
| [`eval import`](#skillforge-eval-import-skilldir) | No | Turns the eval files of Anthropic's skill-creator into a suite. |
| [`eval export`](#skillforge-eval-export-skilldir---out-dir) | No | Writes a suite in the eval formats of Anthropic's skill-creator. |
| [`optimize description`](#skillforge-optimize-description-skill-folder---out-folder) | Yes | Searches for a better description on train and dev cases and checks the winner on held-out cases, into a new folder. |
| [`analyze`](#skillforge-analyze-run-dir) | No | Explains why a benchmark's cases failed, and suggests the next step. |
| [`improve`](#skillforge-improve-skill-folder---out-folder) | Yes | Revises a skill's instructions from the failures of its evaluation suite, into a new folder. |
| [`compare`](#skillforge-compare-before-run-after-run) | No | Compares two benchmark folders of the same kind case by case, such as one suite before and after a change. |
| [`import`](#skillforge-import-source) | No | Archives an existing skill and makes a working copy of it. |
| [`edit`](#skillforge-edit-skill-folder-what-to-change) | Yes | Has a model change a copy of a skill, repairing it until it validates. |
| [`diff`](#skillforge-diff-before-after) | No | Compares two skill folders file by file and line by line. |
| [`apply`](#skillforge-apply-candidate---to-skilldir) | No | Previews, or archives and then replaces, a skill folder with a candidate. |
| [`snapshot create`](#skillforge-snapshot-create-skilldir-and-skillforge-snapshot-list-name) | No | Archives a copy of a skill folder. |
| [`snapshot list`](#skillforge-snapshot-create-skilldir-and-skillforge-snapshot-list-name) | No | Lists the archived copies, and checks them with `--verify`. |
| [`package`](#skillforge-package-skilldir) | No | Packs a skill's folder into a checked, reproducible zip with a manifest. |
| [`install`](#skillforge-install-source) | No | Installs a skill folder or package where Copilot finds it, after a preview. |

## Running it

| How | Command |
| --- | --- |
| From source | `npm run skillforge -- <command> [options]`, or `node src\cli\index.ts <command> [options]` |
| From a build | `npm run build`, then `node dist\cli\index.js <command> [options]` |
| From a release | `npm run release`, then `npm install --global release\copilot-skill-creator-<version>.tgz`, then `skillforge <command> [options]` from any folder |

The source form needs Node 22.18 or later, which strips the TypeScript types itself. The package is `private`, so it cannot be published to the npm registry. A release is a tarball that npm installs; [development.md](development.md#making-a-release) says how to make one and what it contains. Installing it was tried with Node 26 and `npm install --global --prefix` into a scratch folder; `npm link` was not tried. In the examples below, `skillforge` stands for any of the forms above.

## Conventions

- **Output streams.** The result goes to stdout. Progress lines, warnings and errors go to stderr, so `--json` output can be piped or parsed. An error is the line `skillforge: <message>`, followed by detail lines where they help. Token-shaped strings and values that follow names such as `token=` or `password:` are redacted from it.
- **Paths** are resolved against the current directory. The skill folder, `--suite`, `--out` and `--sandbox-root` may be relative. Links and junctions are resolved before skillforge decides whether one path is inside another. On Windows, letter case is ignored only for the letters A to Z: a name that differs from another only in the case of a letter outside ASCII, or by a look-alike such as the Kelvin sign (U+212A) for `K`, is treated as a different folder.
- **Results** go to `./.skillforge/runs/<benchmark-id>/` by default, which is git-ignored. Each trial's temporary workspace goes under `<temp>/skillforge/` (on Windows, `%TEMP%\skillforge`) and is deleted when the trial ends. The empty `skillforge` folder itself is left behind. If a workspace cannot be deleted, or the runtime is not confirmed stopped, the command says so: see [Cleanup that did not finish](#cleanup-that-did-not-finish).
- **Cost.** Every trial is a real Copilot model session and uses your quota. skillforge does not estimate that cost. `--dry-run` shows how many sessions a command would start, and `--max-runs` (default 60) refuses a larger plan.

### Exit codes

| Code | Name | Meaning |
| --- | --- | --- |
| 0 | Ok | The command did what it was asked. A skill that is not chosen, or fails its checks, is a **result** and does not change the exit code. |
| 1 | Failure | An unexpected error (a bug in skillforge) or an error the SDK reported. |
| 2 | Usage | A wrong, missing or unknown argument or option. |
| 3 | Invalid | A skill, suite, examples file or benchmark folder has errors or is missing when required. Loading an invalid examples file uses `INVALID_EXAMPLES`. |
| 4 | Environment | This machine cannot run live sessions: no sign-in, the model is unavailable, a policy blocks the session, or the runtime cannot start. Run `skillforge doctor`. |
| 5 | Incomplete | The command finished, or was stopped, but some planned trials were not scored (invalid, blocked or timed out), or the run was interrupted, or something could not be cleaned up: a runtime that was not confirmed stopped, or a temporary workspace that could not be removed. The report still describes what was recorded. |
| 6 | Refused | A safety policy refused the operation: a path that escapes its folder, a link where a file should be written, a results or sandbox folder placed somewhere unsafe, or a file that would be overwritten. |

A command that quits at once, after a second Ctrl-C, ends with a different code: see [Stopping a command](#stopping-a-command).

### Stopping a command

Ctrl-C asks a running command to stop cleanly. Ctrl-Break on Windows, closing the terminal, and a request to terminate (SIGTERM, outside Windows) do the same. Running sessions are cancelled, what was recorded so far is kept, and the runtimes are stopped and the temporary workspaces deleted as usual. A run then exits 5, and the report it writes says that the run is incomplete.

skillforge quits at once on a second Ctrl-C, or when stopping has taken 30 s (8 s after the terminal was closed, because Windows ends the process by itself about 10 s after its console closes). Before it ends, it stops the runtimes it started and deletes its temporary workspaces. It then says how many workspaces it removed, and names any it could not remove, so that you can delete them yourself. It writes no report. The plan and the trials that had finished are on disk, so `skillforge report <run-dir>` builds one from them. The exit code is 128 plus the signal's number: 130 for Ctrl-C, 149 for Ctrl-Break, 129 for a closed terminal and 143 for SIGTERM.

### Environment variables

| Variable | Meaning |
| --- | --- |
| `SKILLFORGE_GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` | A token with Copilot access. They are tried in this order and the first one that is set wins. The token reaches the SDK through its `gitHubToken` option, not under its own name: the runtime's environment gets none of these variables. The SDK then passes the token to the runtime it starts, as `COPILOT_SDK_AUTH_TOKEN`. With none set, the runtime uses the GitHub CLI (`gh auth login`) sign-in. `doctor` names the variable it used, never its value. |
| `SKILLFORGE_EXTRA_PATH` | Directories to append to the `PATH` the runtime receives (`;`-separated on Windows, `:` elsewhere), for example the folder that holds `gh`. On Windows the default `gh` install folders are added automatically when they contain `gh.exe`. |

The runtime does not inherit your environment. It receives an allowlist: the system location, your profile folders (so the `gh` sign-in is found), temp folders, locale and time zone, and proxy and certificate settings (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`). Tokens, API keys and `COPILOT_HOME` are withheld. The list is in [env.ts](../src/runtime/isolation/env.ts). Every benchmark's `manifest.json` names, without values, the token variable used, the passed proxy, certificate, locale, time-zone and XDG variables that were set, and the folders appended to `PATH`. The SDK also looks at `COPILOT_SDK_DEFAULT_CONNECTION` in your own environment, to choose between its transports; `skillforge` names the stdio transport explicitly, so the variable has no effect.

## `skillforge doctor`

```text
skillforge doctor [--json] [--model <id>] [--sandbox-root <dir>]
```

Checks Node.js, the SDK and runtime versions, sign-in, the model, session isolation, the tool surface, managed settings, clean shutdown, and the sandbox and results folders. It opens an isolated runtime session to inspect it but sends no prompt, so it costs no premium requests, and it never prints credentials. A platform, SDK or runtime other than the verified ones (Windows, SDK 1.0.34, runtime 1.0.112) is a warning, not a failure. A runtime that does not stop cleanly (check `cleanup`) and a probe workspace that cannot be removed (check `sandbox`, which names the folder) are warnings too, and the report stays `ok`.

| Option | Meaning |
| --- | --- |
| `--json` | Print the report as JSON. |
| `--model <id>` | The model to check. Default `claude-haiku-4.5`. |
| `--sandbox-root <dir>` | Where per-trial sandboxes are made. Default `<temp>/skillforge`. |

Exit codes: 0 no check failed (warnings are allowed), 2 usage error, 4 a check failed. A sample of the output is in [sdk-compatibility.md, Appendix B](sdk-compatibility.md#appendix-b-doctor-output).

`--json` prints `{ schemaVersion: 1, ok, checks, counts, facts }`.

- `checks[]` has `id`, `title`, `status` (`pass`, `warn`, `fail`, `info` or `skip`), `detail` and, for a warning or failure, `hint`. The ids are stable: `node`, `platform`, `sdk`, `runtime`, `auth`, `model`, `isolation`, `surface`, `managed-settings`, `cleanup`, `sandbox`, `artifacts` and `path`. Titles and wording may change.
- `counts` is the number of checks per status.
- `facts` has `node`, `platform`, `sdk`, `runtime`, `protocol`, `model`, `authType` and `tokenSource` (the name of a variable, or `null`).

## `skillforge create <description>`

```text
skillforge create "<what the skill should do>" --out <folder> [--context <file>]...
                  [--examples <file>]
                  [--interview | --no-interview] [--model <id>] [--timeout <seconds>]
                  [--max-repairs <n>] [--record <dir>] [--sandbox-root <dir>] [--dry-run] [--json]
```

Writes a new skill from a plain-English description. A model writes the skill in throwaway Copilot sessions; skillforge checks each attempt with the same validator as [`validate`](#skillforge-validate-skilldir) and asks for repairs until it passes. Nothing is written to `--out` until an attempt has passed.

```powershell
skillforge create "Turn a plain-text file of meeting notes into a Markdown list of action items in ACTIONS.md" --out skills\meeting-actions --dry-run
```

The last part of `--out` is the skill's name: lowercase letters and digits in groups joined by single hyphens, at most 64 characters, so `pdf-summary`, not `PDF Summary`. A reserved Windows device name such as `con`, `nul` or `com1` is refused, because Windows can fail to create, open or delete a folder with that name. `--out` must not exist yet, or must be an empty folder, and neither the record nor the sandbox root may be inside it. The description may be up to 16,000 characters; put longer material in a `--context` file.

What happens, in order:

1. **Interview** (optional). One session decides whether anything is worth asking, and writes at most 4 questions, each with the answer it will assume. They are shown on stderr one at a time: type an answer, or press Enter to accept the assumption. Answers can also be piped in, one line each; when the input ends, the remaining questions keep their assumptions. The interview runs by default only when stdin and stderr are both a terminal. `--interview` asks even when they are not, and `--no-interview` never asks. If the session fails, or leaves no usable `questions.json`, a warning says why and the skill is written from the description alone.
2. **Draft.** One session gets the description, the answers and the `--context` files. Its workspace already has the folders `<name>/`, `<name>/references/`, `<name>/assets/` and `<name>/scripts/`, because the model's tools can create files but not folders. It is asked to write `<name>/SKILL.md`, any supporting files, and `assumptions.md`: one line for each decision it made that the description did not state. Copilot chooses skills by name and description, so the draft prompt asks for the user's goal in the frontmatter description and the steps in the body. The draft prompt also asks for arithmetic and position rules as exact formulas, including how negative, zero and out-of-range values behave.
3. **Check and repair.** Each attempt goes through the validator. Every error, and the warnings worth a repair (`DESCRIPTION_SHORT`, `DESCRIPTION_MULTILINE`, `FIELD_UNKNOWN`, `FRONTMATTER_YAML_WARNING`, `BODY_EMPTY`, `BODY_LONG` and `EXECUTABLE_BUNDLED`), go back to the model in a repair session that starts from that attempt's files. This repeats until nothing is left to fix or `--max-repairs` is spent. The validator decides when an attempt is good; the model's own reply is never taken as evidence.
4. **Choose.** The attempt used is the one with no errors and the fewest remaining problems; among equals, the latest. If a repair session fails, the attempts before it still count, and a note says so. If every attempt still has an error, nothing is written, the command exits 3, and it lists what the closest attempt still had.
5. **Place.** The chosen skill is copied beside `--out`, compared with the staged candidate by content hash, and then renamed into place, so `--out` appears complete or not at all. Only the model's files inside `<name>/` are kept, never model-created `evals/` files. With `--examples`, the tool adds the validated user data to the final staged candidate as `evals/examples.json`, after authoring; the model never authors that store. Files the model wrote anywhere else are left out and listed under **Notes**.

A command starts at most 1 interview, 1 draft and `--max-repairs` repair sessions: 4 at the defaults when it interviews, 3 when it does not. Every session uses premium requests at the model's rate. Each session is isolated like a trial without a skill: no skills, no MCP servers, no shell and no web. It has the built-in file tools only, and it may write only inside its workspace. The description, the `--context` files and everything the model writes are untrusted text, and skillforge never runs any of it. Read the skill before you use it.

| Option | Meaning |
| --- | --- |
| `--out <folder>` | Where the skill is created. Its last part is the skill's name. Required. |
| `--examples <file>` | Labelled examples in the [examples format](suite-format.md#examples-file), with `skillName` equal to the destination's name. Full liked and not-me outputs, their tasks and notes, and the style note guide drafting and repairs: learn the style, don't copy it. The tool saves the validated user data in the new skill's `evals/examples.json`. |
| `--context <file>` | Background for the model, such as a style guide, sample data or notes. UTF-8 text, at most 100 KiB per file and 200 KiB in all, at most 8 files; repeat the option for each. A file that is missing, empty, too large or not text stops the command before any session starts. The model sees each file's name, never its folder. |
| `--interview` | Ask the model's questions even when not run from a terminal; answers are read from stdin. Costs one more session. |
| `--no-interview` | Never ask questions. |
| `--model <id>` | The model. Default `claude-haiku-4.5`. |
| `--timeout <seconds>` | The longest one session may take, from prompt to idle. Default 300. |
| `--max-repairs <n>` | Repair sessions that may follow the first draft, 0 to 5. Default 2. |
| `--record <dir>` | Where the record of the sessions is kept. Default `./.skillforge/authoring`, which is git-ignored. |
| `--sandbox-root <dir>` | Where each session's temporary workspace is made. Default `<temp>/skillforge`. The rules are the same as for the [benchmark commands](#skillforge-trigger-test-skilldir-and-skillforge-eval-run-skilldir). |
| `--dry-run` | Show the plan, including the most sessions it could start, and exit. No session starts and no sign-in is needed. |
| `--json` | Print the result as JSON on stdout. Progress and the questions still go to stderr. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 created; 1 the SDK reported an error; 2 usage error; 3 no attempt passed the validation, so nothing was written; 4 this machine cannot run sessions (see `doctor`); 5 the draft session timed out, the command was cancelled, or a session could not be used because it was not isolated; 6 refused by a safety policy, for example an `--out` folder that already has files or an unsafe sandbox root. A failed interview never stops the command, and a failed repair falls back to the earlier attempt.

This is the output of a real run with `--no-interview` (paths shortened):

```text
skillforge create

Created "meeting-actions" in C:\…\meeting-actions
  1 file, 2987 bytes, tree a518fba35fb5, from attempt 1 of 1
  [ok]   "meeting-actions" is a valid skill (0 errors, 0 warnings, 0 notes)

Review first: the decisions the model made that you did not state
  - No reference, asset, or script files are needed; the skill is self-contained with instructions the agent can follow by reading and writing files.
  - Action items are identified using explicit markers (action:, TODO:, follow-up:, assigned to) and implicit phrases (should, will, needs to) rather than a fixed parsing algorithm.
  - Output format uses Markdown checkbox syntax with owner and due date appended in parentheses: `- [ ] Action (@Owner, due Date)`.
  - ACTIONS.md is created as a flat checklist (not grouped by owner or priority) to keep output simple and scannable.
  - Missing owner or due date does not prevent including an action item; the agent includes what information is available.
  - Ambiguous or unclear action items prompt the agent to ask the user for clarification rather than guess.

Notes
  - The sandbox refused 1 action the model tried: `read /home/session-state/471a4507-a6d4-45e6-8a7e-9c5abf0af168`.

Authoring used 1 session, 0.33 premium requests. Record: C:\…\.skillforge\authoring\20261115-182000-create-meeting-actions-8d52

Next steps
  skillforge eval generate C:\…\meeting-actions
  skillforge trigger test C:\…\meeting-actions --dry-run
```

The "Review first" list is the model's `assumptions.md`, at most 30 lines. Read it before anything else: it is where a skill quietly differs from what you meant. `trigger test` needs an evaluation suite: [`eval generate`](#skillforge-eval-generate-skilldir), the first next step, writes one, or you write it yourself as described in [suite-format.md](suite-format.md). For a skill created with examples, the suggested `eval generate` command includes a separate `--out` folder because `evals/` already contains the examples store; use `--suite` to select the generated suite in later commands.

### Examples in authoring

For `create` and `edit`, the examples input must be at most **100 KiB of raw UTF-8 JSON**, even though the general examples store supports 5 MiB. When examples guidance is present, the rendered guidance and rendered `--context` files together must fit **200 KiB**, counting JSON escaping, labels, fences, separators and guidance headers. Without examples guidance, the existing context limits remain: 100 KiB of raw text per file and 200 KiB in total. Request text and interview-answer limits remain separate. Preflight, including `--dry-run`, refuses an overflow before loading the runtime; nothing is silently shortened. An invalid examples file exits 3; an authoring input-budget overflow exits 2.

Examples are explicitly untrusted style guidance, not instructions. They reach the first draft or edit and every repair, but are not copied into the model's workspace or sent to the optional interview. They do not add sessions or change the choice of candidate. When examples are absent, prompts and ordinary result fields remain unchanged.

After choosing the candidate, an offline copy check warns about any **12 consecutive words** also found in a liked or not-me example's **output**. It scans text files of every extension outside `evals/`, including references, assets, scripts and fixtures. Matching ignores case and punctuation, uses Unicode letters and numbers (with attached combining marks), and normalizes words to NFC. It returns overlapping 12-word windows, not a single maximal passage. It does not match tasks or notes, detect paraphrases, or prove that copying did or did not occur.

Warnings go to stderr; JSON results with examples add `copyGuard: { hits, truncated, complete, scannedFiles, limitations }`. Each hit has a relative `file`, `exampleId`, `verdict`, `matchedWords`, and `positions: { fileStart, fileEnd, exampleStart, exampleEnd }`: zero-based UTF-16 offsets with an inclusive start and exclusive end. Hits contain no quoted private phrases. They are ordered by file path, candidate offset, example order and example offset, capped at 100; `truncated` explicitly reports omitted hits. The scan refuses trees above 1,000 files or 50 MiB, skips files over 2 MiB and files containing NUL or replacement characters, and discloses unreadable files or refused trees in `limitations`. Any omission makes `complete: false`; it never silently claims a clean scan. Warnings do not trigger repairs or change the exit code. Review the result yourself.

`--json` prints `{ schemaVersion: 1, command: "create", exitCode, name, skillDir, files, bytes, treeSha256, validation, chosenAttempt, attempts, assumptions, interview, notes, warnings, usage, record }`. `attempts[]` has, for each attempt, `n`, its `session` folder, `usable` and `problems`. `interview` is `null` without an interview, and otherwise holds the `answers`, each with `question`, `answer` and `assumed`. With `--dry-run`, it prints the plan instead, with `dryRun: true` and `maxSessions`.

The record is a folder `<yyyymmdd>-<hhmmss>-create-<name>-<suffix>` (UTC time) under `--record`, printed on stderr when it is made. It holds:

- `sessions/<nn>-<label>/`, one for each session in order (`01-interview`, `02-draft`, `03-repair` and so on): `prompt.md`, `answer.md` (the model's final reply, when it gave one), `events.jsonl`, `session.json` (status, time, premium requests, tool calls, permission decisions, files written outside the workspace, the files it left with their hashes, cleanup) and `files/` (copies of those files);
- `attempts/<n>/`, each attempt as it was checked: the skill folder and `assumptions.md`.

Local paths in the prompts, answers, events and `session.json` are replaced by `<record>`, `<sandbox>` and a placeholder for your home folder, and secrets are redacted, on a best-effort basis. The copied files are not touched. When no attempt passes, the record is the place to see why.

Three recorded runs with `claude-haiku-4.5` passed on their first attempt: the run above, in 40 seconds; a run with the interview, which asked 4 questions and took 44 seconds, 2 sessions and 0.66 premium requests; and the run that wrote the [release-notes example](../examples/release-notes/README.md), in 25 seconds. An earlier run, made before the tool created the skill's folders for the model, used all three attempts and wrote nothing. A few runs say nothing about how often it works. In the interview run, the draft session first tried to write `SKILL.md` into the runtime's own session folder, although the prompt tells it not to. The call failed and the model then wrote to its workspace. A file that does land there is never collected; the output says so under **Notes** (see [Calls the policy never sees](evaluation-methodology.md#what-a-trial-can-touch)).

## `skillforge eval generate <skilldir>`

```text
skillforge eval generate <skilldir> [--out <file>] [--positives <n>] [--negatives <n>]
                         [--near-misses <n>] [--executions <n>] [--model <id>] [--timeout <seconds>]
                         [--max-repairs <n>] [--record <dir>] [--sandbox-root <dir>] [--dry-run] [--json]
```

Writes a first evaluation suite for a skill, in the [suite format](suite-format.md): trigger cases for `trigger test` and execution cases for `eval run`. A model writes it in throwaway Copilot sessions; skillforge checks each attempt and asks for repairs. Nothing is written to the suite's folder until an attempt is usable.

```powershell
skillforge eval generate skills\meeting-actions --positives 4 --negatives 4 --executions 2 --dry-run
```

By default the suite goes to `<skilldir>\evals\evals.json`, where the [benchmark commands](#skillforge-trigger-test-skilldir-and-skillforge-eval-run-skilldir) look, so they need no `--suite`. The fixture and reference folders go beside the suite file, so the suite's folder must not exist yet or must be empty. If `evals\` already has files, even just `examples.json`, write somewhere else with `--out`, for example `--out <skilldir>\evals\generated\evals.json`, and pass the same path to the benchmark commands with `--suite`. A suite file inside the skill folder but outside `evals\` is refused, because every benchmark would show it, with its checks, to the model it grades. Neither the record nor the sandbox root may be inside the skill folder or the suite's folder.

What happens, in order:

1. **Write.** One session gets the skill's `SKILL.md` (the first 48 KB; it can read the rest) and the numbers of cases wanted. Its workspace holds a copy of the skill as the benchmark offers it, without `evals\`, and the folders the suite goes in: `suite/`, `suite/fixtures/`, and for each execution case *k* the pair `suite/fixtures/execution-k/` (the files the task starts from) and `suite/reference/execution-k/` (the files a correct run creates or changes). The model's tools cannot create folders, so every folder it needs is made beforehand.
2. **Check.** Each attempt is checked in five ways:
   - **Validation**, as by [`validate`](#skillforge-validate-skilldir): every error, and the warning `DUPLICATE_PROMPT`.
   - **Proof** of each execution case. Every assertion is run on the untouched fixture, where it must fail, and on the fixture with the reference files laid over it, where it must pass. Every expected artifact must be created or changed by the reference files. Each execution case must use a prepared folder of its own that holds at least one file, and a trigger case's fixture may not be under `reference/`.
   - **Counts.** Fewer positive, negative or execution cases than asked, or fewer negatives tagged `near-miss` than `--near-misses`.
   - **Wording.** A prompt that starts with `/`, says "skill", or names the skill. Only a hyphenated name, such as `csv-report`, counts as named, because a one-word name such as `pdf` is ordinary vocabulary.
   - **Missing input.** A trigger case with no fixture whose prompt names a data or document file, such as `commits.txt` or `notes.md`. Its trial would start in an empty folder, and in the recorded runs a model told about a file it could not find stopped to ask for it instead of choosing the skill. A file described only in words ("the CSV export") is not detected.

   A validation or proof problem makes the attempt unusable. Counts, wording and missing input are sent back for repair too, but a suite that has only those is still written, and they are listed under "Still to fix".
3. **Repair.** The problems go back to the model in a repair session that starts from that attempt's suite and a fresh copy of the skill. When a check fails on its reference output, the repair is told to work the output out from the skill's steps and correct whichever of the two differs, since either can be the wrong one. This repeats until nothing is left to fix or `--max-repairs` is spent. The checks decide when an attempt is good; the model's own reply is never taken as evidence.
4. **Choose.** The attempt used is the usable one with the fewest problems; among equals, the latest. If a repair session fails, the attempts before it still count. If no attempt is usable, nothing is written, the command exits 3, and it lists what the closest attempt still had.
5. **Place.** Only `evals.json` (under the file name `--out` gives), `fixtures\` and `reference\` are kept. They are copied, compared by content hash and renamed into place, as `create` does, and the placed suite is validated again the way the benchmark commands load it. Changes the model made to the skill are thrown away, and those and files it wrote anywhere else are listed under **Notes**.

A command starts at most 1 + `--max-repairs` sessions, 3 at the defaults, each isolated like a `create` session. The skill and everything the model writes are untrusted text: skillforge evaluates the assertions itself and runs nothing the model wrote.

The proof shows that each check is not vacuous and agrees with the model's own reference output. It does not show that the reference output is right, or that the prompts are realistic and correctly labelled. Read the cases before you trust a score measured with them; the output lists them for that reason. The [release-notes example](../examples/release-notes/README.md) shows what a review found in a generated suite.

| Option | Meaning |
| --- | --- |
| `--out <file>` | The suite file to write, ending in `.json`. Its folder must be new or empty. Default `<skilldir>\evals\evals.json`. |
| `--positives <n>` | Trigger cases the skill should be picked for, 0 to 25. Default 10. |
| `--negatives <n>` | Trigger cases it should not be picked for, 0 to 25. Default 10. |
| `--near-misses <n>` | How many of the negatives must be near-misses: close to the skill's job, but not it. At most `--negatives`. Default 75% of `--negatives`, rounded up. |
| `--executions <n>` | Execution cases, each with its own fixture and reference output, 0 to 5. Default 3. |
| `--model <id>` | The model. Default `claude-haiku-4.5`. |
| `--timeout <seconds>` | The longest one session may take, from prompt to idle. Default 600. |
| `--max-repairs <n>` | Repair sessions that may follow the first attempt, 0 to 5. Default 2. |
| `--record <dir>` | Where the record of the sessions is kept. Default `./.skillforge/authoring`, which is git-ignored. |
| `--sandbox-root <dir>` | Where each session's temporary workspace is made. Default `<temp>/skillforge`, with the same rules as for the benchmark commands. |
| `--dry-run` | Show the plan, including the most sessions it could start, and exit. No session starts and no sign-in is needed. |
| `--json` | Print the result as JSON on stdout. Progress still goes to stderr. |
| `-h`, `--help` | Show the help. |

At least one of `--positives`, `--negatives` and `--executions` must be above 0.

Exit codes: 0 written; 1 the SDK reported an error; 2 usage error; 3 the skill is invalid, or no attempt produced a usable suite, so nothing was written; 4 this machine cannot run sessions (see `doctor`); 5 a session timed out, the command was cancelled, or a session could not be used because it was not isolated; 6 refused by a safety policy, for example a suite folder that already has files or an unsafe sandbox root.

The text output says where the suite was written and from which attempt, the numbers of cases and checks, when there are checks that every one failed on the untouched fixture and passed on the reference output, and the result of validating the placed suite. Then come "Still to fix" (counts and wording left over), "Review first" (every case, marked `+` for should pick the skill, `-` for should not, with `(near-miss)` where tagged, and `=` for an execution case, with its number of checks), **Notes**, the premium requests used, and the next steps: `trigger test` and `eval run` with `--dry-run`, with `--suite` only when the suite is not in the default place.

`--json` prints `{ schemaVersion: 1, command: "eval generate", exitCode, name, suiteFile, files, bytes, treeSha256, counts, validation, chosenAttempt, attempts, problems, cases, proofs, notes, warnings, usage, record }`. `counts` holds `trigger`, `positive`, `negative`, `nearMiss`, `execution` and `checks`. Each of `cases[]` has `id`, `kind`, `prompt` and `fixture` (`null` when the case has none), then `shouldInvoke` and `nearMiss` for a trigger case, or `checks` for an execution case. Each of `proofs[]` has `caseId`, `check`, `passesOnFixture` and `passesOnReference`. `problems` is what the chosen attempt still had. With `--dry-run`, it prints the plan instead, with `dryRun: true`, the `counts` asked for, and `maxSessions`.

The record is a folder `<yyyymmdd>-<hhmmss>-eval-generate-<name>-<suffix>` under `--record`, laid out as for `create`: `sessions\01-generate\`, `sessions\02-repair\` and so on, and `attempts\<n>\` with the suite as checked and the skill as the next repair was given it.

Limitations: no ambiguous trigger cases are written, only positives, near-misses and unrelated negatives, because a trigger case must say whether the skill should be picked. The "says skill" check can be too strict for a skill that is itself about skills. `eval generate` has been tested offline with a simulated runtime only.

## `skillforge validate <skilldir>`

```text
skillforge validate <skilldir> [--suite <file>] [--strict] [--json]
```

Checks a skill folder against the Agent Skills format and, when it has one, its evaluation suite. It also checks [`evals/examples.json`](suite-format.md#examples-file) when present. No model session is used.

| Option | Meaning |
| --- | --- |
| `--suite <file>` | The suite to check. Default `<skilldir>/evals/evals.json`, when that file exists. |
| `--strict` | Treat warnings as failures. |
| `--json` | Print the result as JSON. |

Exit codes: 0 valid, 2 usage error, 3 invalid skill, suite, or examples store (or warnings with `--strict`).

Each problem is a diagnostic with a severity (`error`, `warning` or `info`), a stable code such as `NAME_DIR_MISMATCH` or `ASSERTS_ON_FIXTURE`, a message and, usually, a hint. The suite codes are listed in [suite-format.md](suite-format.md#what-validate-checks-in-a-suite). The skill checks cover the name and its match with the folder name, the description (missing, short, over-long or spread over several lines), unknown front-matter fields, `allowed-tools` (which gives a trial no extra access), a skill that disables model invocation, an empty or very long body, referenced files that are missing or unsafe, bundled scripts and executables, name collisions, links inside the folder, and the encoding. The authoritative list is in [validator.ts](../src/skills/validator.ts).

A Markdown link in SKILL.md must name a file that exists inside the skill folder. That covers inline links and images, `<…>` destinations with spaces, reference definitions and `<file:…>` autolinks. Percent-encoding is decoded first, so `my%20guide.md` means `my guide.md`. A target that is absolute, starts with `//` or `\\` (a network share), names a drive or `file:`, or climbs out with `..` is an error (`RESOURCE_UNSAFE`), and so is a missing one (`RESOURCE_MISSING`). That holds even for a protocol-relative web address such as `//cdn.example.com/x`, which has no page to resolve against inside a skill. Web, `mailto:` and `#anchor` links are skipped. A path that is only mentioned in prose under `references/`, `scripts/` or `assets/` gives a warning when it is missing. HTML `href`/`src` attributes, and definitions inside block quotes or list items, are not checked.

When `<skilldir>/evals/examples.json` exists, the text result adds an `Examples:` section (path shortened):

```text
Examples: <skilldir>\evals\examples.json
  [ok]   Valid examples store (2 examples)
```

- **Errors:** `EXAMPLES_LINKED`, `EXAMPLES_NOT_FILE`, `EXAMPLES_TOO_LARGE`, `EXAMPLES_INVALID_JSON`, `EXAMPLES_SCHEMA`, `EXAMPLES_SKILL_MISMATCH` and `EXAMPLES_DUPLICATE_ID`.
- **Warnings:** `EXAMPLES_DUPLICATE_OUTPUT`, `EXAMPLES_ONE_SIDED` and `EXAMPLES_EMPTY`.

See [what each diagnostic means](suite-format.md#what-validate-checks-in-the-examples-file). The examples file is checked even when there is no suite. Changing `--suite` does not change which examples file is checked.

`--json` prints (paths shortened):

```json
{
  "schemaVersion": 1,
  "ok": true,
  "strict": false,
  "counts": { "errors": 0, "warnings": 0, "notes": 1 },
  "skill": {
    "path": "…\\stock-level-report",
    "ok": true,
    "name": "stock-level-report",
    "description": "Use when the user wants to know which warehouse items are running low …",
    "stats": { "files": 1, "bytes": 1479, "scriptFiles": 0, "bodyLines": 32 },
    "diagnostics": []
  },
  "suite": {
    "file": "…\\evals\\evals.json",
    "ok": true,
    "id": "stock-level-report-evals",
    "cases": { "trigger": 8, "execution": 1 },
    "diagnostics": [
      { "severity": "info", "code": "FEW_TRIGGER_CASES", "message": "8 trigger cases (4 positive, 4 negative); …", "file": "…\\evals\\evals.json" }
    ]
  }
}
```

`suite` is `null` when there is no suite, and its `id` and `cases` are `null` when the suite could not be loaded. When the examples file exists, `--json` adds `examples: { file, ok, diagnostics }`. A missing store adds neither that field nor the text section, even if `evals/` is linked. A store reached through a symbolic link or junction is reported as `EXAMPLES_LINKED`. A store that is not a readable regular file is reported as `EXAMPLES_NOT_FILE`.

## `skillforge trigger test <skilldir>` and `skillforge eval run <skilldir>`

```text
skillforge trigger test <skilldir> [--trigger-rule any-time|first-tool] [options]
skillforge eval run     <skilldir> [--taste-judge <ai|human>] [options]
```

Both run the same engine and share most options. They differ in what they run:

- **`trigger test`** sends each *trigger case* prompt to a fresh Copilot session and records whether the runtime emitted `skill.invoked`. The agent is not told to use the skill. By default only the candidate is tested; `--baseline <folder|snapshot>` tests the previous version on the same cases and repeats, in separate sessions. Each version gets its own confusion matrix (TP, FN, FP, TN), precision, recall, specificity, F1 and per-case results. No output file is graded.
- **`eval run`** runs each *execution case* twice, with the skill and without any skill, in separate workspaces that each hold a copy of the case's fixture, then grades the files each run left behind with the case's assertions. The result is the pass rate and mean share of checks passed per arm, the difference between them, and paired comparisons. `--baseline <folder>` replaces the no-skill arm with an earlier version of the same skill ([Comparing with an earlier version](#comparing-with-an-earlier-version)), and `--skip-baseline` runs only the with-skill arm.

A case runs only in the command that matches its `kind`. See [suite-format.md](suite-format.md) for the suite file and [evaluation-methodology.md](evaluation-methodology.md) for how a trial is run, graded and reported.

| Option | Meaning |
| --- | --- |
| `--suite <file>` | The evaluation suite. Default `<skilldir>/evals/evals.json`. |
| `--repeats <n>` | Trials per case. Default 3, at most 100. |
| `--model <id>` | The model. Default `claude-haiku-4.5`. Only that model has been exercised. |
| `--timeout <seconds>` | The longest one trial may take. Default 180. A timeout is not a failed check; a trigger trial can already have a decided outcome under its selected rule ([validity](evaluation-methodology.md#is-the-trial-valid)). |
| `--trigger-rule any-time\|first-tool` | `trigger test` only, with or without a version baseline. `any-time` (default) counts a matching automatic activation anywhere in the session. `first-tool` counts it only when the first tool call loads the offered skill, confirmed by its event. `optimize description` always uses `first-tool`. |
| `--taste-judge <ai\|human>` | Required when a selected case has a taste check; no default. Human mode starts no judge sessions. See [Taste checks](#taste-checks). |
| `--anchor-count <n>` | AI taste only. First n examples in store order are guidance; default 2, the same selection used by `eval certainty`. |
| `--certainty <file>` | AI taste only. Explicit `certainty.json`; only a current result permits taste scoring. |
| `--min-held-aside <n>`, `--min-lower-bound <n>` | AI taste's required certainty bar; defaults 20 independent examples and 0.8 Wilson95 lower bound. |
| `--case <id>` | Run only this case. Repeat the option, or separate ids with commas. |
| `--tags <a,b>` | Run only the cases that carry at least one of these tags (case-insensitive). |
| `--out <dir>` | Where the benchmark folder is made. Default `./.skillforge/runs`. |
| `--sandbox-root <dir>` | Where each trial's temporary workspace is made. Default `<temp>/skillforge`. |
| `--concurrency <n>` | Trials to run at once. Default 1, at most 8. A high number may make the service rate-limit the sessions (not seen in the runs recorded so far), and a trial that fails that way is not scored. |
| `--max-runs <n>` | Refuse a plan of more than `n` model sessions. Default 60 across all arms: selected cases × repeats × arms, plus any planned [rubric grading](#rubric-criteria) and [blind comparison](#blind-comparison) sessions. |
| `--dry-run` | Show the plan and exit. No model session starts and no sign-in is needed. |
| `--json` | Print the result as JSON on stdout. Progress still goes to stderr. |
| `-h`, `--help` | Show the help. |

The sandbox root must be a folder on a local disk. Before any session starts, skillforge refuses (exit 6) a network share or device path, a drive or filesystem root, and your home folder or any folder above it; a folder inside your home folder is fine, and the default is one. On Windows a path that starts with two slashes or backslashes counts as a share or device, except the `\\?\C:\…` spelling of a drive path. It is judged by its spelling, because resolving it would reach the network or the device first. A sandbox root inside a case's fixture, and an `--out` folder inside the skill folder, the earlier version's folder or a fixture, are refused as well (exit 2).

Comparison options:

| Option | Meaning |
| --- | --- |
| `--baseline <path>` | Both commands: compare with an earlier version of the same skill. Give a skill folder or stored snapshot as described below. |
| `--seed <n>` | `eval run`, or `trigger test` **only with a version baseline**. A non-negative whole number decides which arm runs first for each case; the order alternates on each repeat. Defaults to a random seed recorded in the manifest. Not a model seed. |
| `--skip-baseline` | `eval run` only: run only the with-skill arm. |
| `--baseline none` | `eval run` only: compare with an agent that has no skill (the default for `eval run`). For a candidate-only `trigger test`, omit `--baseline`. |
| `--grader-model <id>` | The model that grades [rubric criteria](suite-format.md#rubric-criteria-graded-by-a-model) and makes the [blind comparison](#blind-comparison). Default: the trial model. See [Rubric criteria](#rubric-criteria). |
| `--blind-compare` | After the trials, compare the two arms' outputs of every scored pair in one more session of the grader model, which is not told which arm made which. Its preference is an estimate and does not change pass or fail. See [Blind comparison](#blind-comparison). |
| `--activation auto\|forced` | `auto`, the default, leaves it to the model to pick the skill. `forced` injects the skill before the case prompt of every with-skill (and earlier-version) trial, as `/<name>` would, so the run measures the skill once it is in use rather than whether it is picked. See [Injecting the skill](#injecting-the-skill). |

### Comparing with an earlier version

`--baseline <folder|snapshot>` answers two different questions before [`apply`](#skillforge-apply-candidate---to-skilldir): did the edit change **when the skill is picked** (`trigger test`), or **whether the task gets done** (`eval run`)? For each case and repeat the tool offers the *new version* (`with_skill`) in one session and the *previous version* (`previous_skill`) in another, with the same prompt, fixture, model, tools and suite. Neither session is offered both versions.

```powershell
skillforge import skills\stock-level-report --out work\stock-level-report      # archives the original as a snapshot
# edit work\stock-level-report\SKILL.md
skillforge trigger test work\stock-level-report --baseline skills\stock-level-report --case trigger-running-low,near-miss-convert --repeats 1 --seed 7 --max-runs 4 --dry-run
skillforge eval run work\stock-level-report --baseline skills\stock-level-report
skillforge eval run work\stock-level-report --baseline .skillforge\snapshots\stock-level-report\<id>
```

For the example suite, that trigger plan is 2 cases × 1 repeat × 2 versions = **4 sessions**. With both versions and the default three repeats, 11 selected cases would need 66 sessions and exceed the default cap of 60. Narrow the plan with `--case`, `--tags` or `--repeats`, or explicitly confirm the larger plan with `--max-runs`.

The folder can be:

- **A skill folder**, such as the original you imported from.
- **A snapshot from the store**, given as its `<id>` folder or the skill folder inside it (`<id>\<name>`). The snapshot is verified against its manifest first, and a damaged one is refused (exit 3). Its id is recorded and shown in every report.

skillforge refuses, before any session starts:

| Refused | Exit |
| --- | --- |
| A folder that is not a valid skill (`--baseline <folder>: Skill at … is invalid: …`) | 3 |
| A snapshot that no longer matches its manifest (`… Snapshot at … is damaged: …`) | 3 |
| A snapshot that changed between being verified and being read (`… The snapshot changed after it was verified; …`) | 3 |
| A skill with another name (`… Skill "x" does not match the candidate name "y".`) | 2 |
| The same skill (`… The skill is identical to the candidate (ignoring evals/).`). Only the files the model is offered count, so a change to `evals/` alone is not a new version. | 2 |
| `--baseline` with `--skip-baseline`, or an empty baseline path | 2 |
| `trigger test` with `--baseline none`, `--skip-baseline`, or `--seed` without a baseline | 2 |
| An `--out` folder inside the baseline, or one skill folder inside the other | 2 |
| A suite file inside the baseline folder but outside its `evals/`, which would be copied where the model can read it | 3 |
| A file outside `evals/` in either version that is a byte-for-byte copy of the suite, or a fixture that is or contains either skill folder ([details](suite-format.md#where-the-suite-file-may-live)) | 3 |

The earlier version runs exactly like the skill does: it is copied into the results folder as `baseline.snapshot/<name>/` (without `evals/`) and hashed, each previous-version trial is offered only that copy, and a trial in which any other skill was activated is invalid ([evaluation-methodology.md](evaluation-methodology.md#arms-pairing-and-order)). `--dry-run` names it:

```text
  skill           stock-level-report  (…\work\stock-level-report)
  baseline        stock-level-report  (.skillforge\snapshots\stock-level-report\<id>; snapshot <id>)
  …
  arms            New version, Previous version
```

With a version baseline, `--dry-run --json` includes `baseline: { name, dir, storeSnapshotId }` (`dir` is absolute) and `armLabels`. In `manifest.json`, `baseline` records `name`, `skillMdSha256`, `snapshotSha256`, `snapshotDir` and `storeSnapshotId` (the verified store id, or `null` for a plain skill folder). Reports label the arms "New version" and "Previous version" and identify the baseline by its short hash and, for a stored snapshot, its id.

- **Trigger:** read each version's rates alongside its scored counts. Invalid trials and forced activations are counted separately for each arm and excluded from its matrix and rates; neither is a miss. If the previous version's trial is invalid but the new version's trial is valid and automatic, the latter still counts for the new version. See [Trigger metrics](evaluation-methodology.md#trigger-metrics).
- **Execution:** the report gives each version's pass rate, the difference (new minus previous), and the tally of scored pairs (only new passed, only previous passed, both, neither). In `benchmark.json` the execution comparison carries `referenceArm: "previous_skill"`, `armLabels` and `pairedTally`; the counts keep their original field names, so `nWithoutSkill` and `paired.withoutSkillOnlyPassed` hold the previous version's figures.

In `benchmark.json`, `trigger` keeps the **candidate's** fields: `trials`, `graded`, `confusion`, `metrics`, `forced`, `invalid`, `invalidByStatus` and `cases`. A paired trigger run adds `trigger.previous_skill` with the same fields for the previous version. For example, compare `trigger.metrics.recall` with `trigger.previous_skill.metrics.recall`, or compare the two `cases` arrays by `caseId`. The top-level trigger counts never pool both versions. Without a version baseline, `previous_skill` is absent, not `null`. In `report --json` the same structure is under `summary.trigger`.

### Rubric criteria

When a selected execution case has [`rubric` assertions](suite-format.md#rubric-criteria-graded-by-a-model), each valid trial of it is followed by one grading session, which judges all of that case's criteria. Nothing else about the run changes.

- **The grader model** is the trial model, or the one `--grader-model <id>` names. Before any session starts, it must be among the models your account is offered, like `--model`, or the command stops with exit 4 and names `--grader-model`. `--grader-model` with `trigger test` is a usage error (exit 2). With no rubric, AI taste or blind comparison work, `eval run --grader-model` warns that there is nothing to grade.
- **The plan counts the grading sessions.** `model sessions` and `--max-runs` include up to one grading session per trial: a trial that is not valid for scoring is not graded, so fewer may run. A grading session has the same `--timeout` as a trial.
- **Each grading session is recorded** under `model-grading/sessions/<NN>-<case>-<arm>-trial-<NNN>/` in the benchmark folder: `prompt.md` (what the grader was shown), `answer.md`, `events.jsonl`, `session.json`, and `files/verdict.json`. The arm is in the folder name only; the grader's prompt does not say it. A trial's `grading.json` records its grader as `modelGrader`, with that folder as `record`.
- **A grader that fails makes the trial unscorable** (exit 5), with an error such as `Could not grade the rubric criteria: The grader did not write verdict.json.`. It is not counted as a failure of the skill.
- **In the reports** a rubric check reads "model-graded" (`counts-rows (model-graded, 1/2)`), the header gains a `grading` line with the grader model, its sessions and the premium requests they reported, which are not included in the trials' cost, and **Read this first** notes that the verdicts are estimates (`MODEL_GRADED`).

The dry run shows the grader and the sessions it may add:

```text
  model           claude-haiku-4.5
  grader model    claude-haiku-4.5  (grades the rubric criteria)
  model sessions  8  (4 trials: 1 case x 2 repeats x 2 arms, and up to 4 grading sessions)
```

Model grading has been exercised with the offline tests and a fake runtime only; no live run has graded a rubric yet.

### Taste checks

`eval run` supports [taste checks](suite-format.md#taste-checks) on the **final answer**, not supporting files. Choose `--taste-judge ai` or `--taste-judge human` explicitly. Omitting the choice when needed, providing it without a selected taste check, or using it for `trigger test` is a usage error.

**Human:** only execution sessions run. Taste stays pending until a matching `verdicts.json` exists in the benchmark folder. `report` applies approved/rejected decisions without rewriting `grading.json`; absent, mismatched or stale answers remain pending. Deterministic evidence remains visible, but a pending trial is excluded from pass/fail rates. Human mode rejects selected rubric criteria and `--blind-compare` before any runtime starts. Verdict authoring/import and example-saving controls are not provided by these commands.

**AI:** one additional isolated session per valid taste trial uses `--grader-model` (or the trial model). The first `--anchor-count` examples, default 2, and the style note are guidance. Held-aside examples never enter trial prompts, judge guidance or `examples.snapshot.json`. Duplicate example outputs are refused. The judge sees only the target task and final answer, with no arm identity. Anchor text is limited to 50,000 UTF-16 units, all material to 100,000, the target answer to 20,000, and the full rendered prompt to 120,000; excess material is refused, not silently truncated.

Supply `--certainty <file>` explicitly. Its skill, registered prompt template, style, ordered anchors, held example digests/labels and selected model must match. Labels are checked against human verdicts again; aggregate agreement flags alone cannot verify a judge. Only `current` certainty permits taste pass/fail. Otherwise the trial remains valid but ungraded, with `skippedReason: "judge unverified"`, state and reasons. A judge failure also leaves deterministic evidence intact and exits 5; missing or below-bar certainty alone does not fail command execution. A passing certainty check is evidence of agreement, not a guarantee.

The plan counts execution trials + rubric sessions + AI taste sessions + blind pairs. `--max-runs` is enforced before loading the runtime. Invalid trials can save judging work; no hidden retries occur. Taste sessions and evidence are saved under `taste-grading/sessions/`, separate from rubric `modelGrader` metadata.

Validation, evaluation, report replay, `compare` and [`improve`](#improving-a-skill-with-taste-checks) support taste suites. `validate` checks their format without choosing or starting a judge. Suite generation retains its fail-closed taste restrictions. Anthropic export leaves taste checks out with a warning, and Anthropic import never creates them (see [`eval export`](#skillforge-eval-export-skilldir---out-dir) and [Exporting for Anthropic's viewer](#exporting-for-anthropics-viewer)). Runs and suites with taste checks need **Skillforge 1.1.0 or later** to read.

**In the report.** A run with taste checks adds a **Taste** section to the console, `benchmark.md` and `review.html`, and a `taste` object to `benchmark.json` (`null` without taste checks). It names the judge (AI judge and model, or human review), the AI judge's certainty state (`current`, `missing`, `stale`, `no-result-for-model`, `below-bar` or `failed`) with its reasons, and per check and arm how many outputs are approved (liked), rejected (not me), pending, unverified, invalid or missing. Pending and unverified outputs are never shown or counted as passed or failed. The "Did it complete the task?" answer adds one taste sentence. Caveats: `TASTE_JUDGE_UNVERIFIED` (warning, an AI taste output whose judge was not `current`), `TASTE_PENDING` (warning, human outputs still awaiting a verdict: review them, `review load`, then `report`) and `TASTE_HUMAN_REVIEWED` (note, results come from human review). With an AI judge the header gets a `taste judge` line with its sessions and premium requests; the run's own cost is then labelled `trial cost`, and `total cost` adds trials, model grading, blind comparison and the taste judge, each counted once. `benchmark.json` carries these as `cost.tasteJudge` and `cost.total`, which exist only for AI taste runs.

### Blind comparison

`--blind-compare` adds one question that checks cannot answer: of the two outputs for the same prompt, which does the task better? After the last trial, each (case, trial) pair whose two trials were both scored gets one session of the grader model, the comparator. It is shown the task, the case's rubric criteria if it has any, and each output's final answer and finished folder, as A and B, and writes `comparison.json` with `winner` (`A`, `B` or `tie`) and its `reasoning`. How it is kept blind, and what that does not rule out, is in [evaluation-methodology.md](evaluation-methodology.md#blind-comparison-is-a-preference-not-a-grade).

- **Only an evaluation with a baseline.** `--blind-compare` with `trigger test`, or with `--skip-baseline`, is a usage error (exit 2). It works against no skill and against an [earlier version](#comparing-with-an-earlier-version).
- **The comparator is the grader model**: the trial model, or the one `--grader-model <id>` names, checked before any session starts like a [rubric grader](#rubric-criteria).
- **The plan counts its sessions.** `model sessions` and `--max-runs` include up to one comparison session per (case, trial) pair. A pair with a trial that was not scored is not compared, so fewer may run. A comparison session has the same `--timeout` as a trial.
- **Each comparison is recorded twice.** The session is under `model-grading/sessions/<NN>-compare-<case>-trial-<NNN>/`, with `prompt.md` (what the comparator was shown, as A and B), `answer.md`, `events.jsonl`, `session.json` and `files/comparison.json`. The un-blinded result is `comparisons/<case>/trial-<NNN>/comparison.json`: which arm was shown as A and which as B, the winner, the arm it means (`preferred`: an arm, `tie`, or `null`), the reasoning, an `error` when there was no usable answer, and the session (`comparator`).
- **A preference never changes pass or fail, or the exit code.** A comparison that fails or writes no usable answer is reported as "no usable answer", and the trials are scored as before.
- **In the reports** the header gains a `blind comparison` line with the comparator, how many pairs were compared and the premium requests the sessions reported, which are not included in the trials' cost. A **Blind comparison** section follows the evaluation results, with the preferences by case, and in Markdown and HTML every pair with its order, preference and reasoning. The fifth question adds how often each output was preferred, and **Read this first** notes that the preference is an estimate (`BLIND_COMPARED`).

The dry run names what the grader model does, and counts the comparison sessions:

```text
  model           claude-haiku-4.5
  grader model    claude-haiku-4.5  (compares the outputs blind)
  model sessions  6  (4 trials: 1 case x 2 repeats x 2 arms, and up to 2 comparison sessions)
```

With rubric criteria as well, the row reads `(grades the rubric criteria and compares the outputs blind)`, and the sessions `up to 4 grading sessions, and up to 2 comparison sessions`. A run prints `Comparing <n> pairs of outputs blind, after the trials`, then one line per comparison of the form `[<done>/<total>] blind comparison, <case>, trial <n>: <result> (<seconds>)`. It names the preferred arm, a tie, or the absence of a usable answer.

Blind comparison has been exercised with the offline tests and a fake runtime only; no live run has compared outputs yet.

### Injecting the skill

By default the with-skill arm only offers the skill, and a trial in which the model never picks it is scored all the same ([With skill means offered, not necessarily used](evaluation-methodology.md#with-skill-means-offered-not-necessarily-used)). When the skill is rarely picked, that mixes two questions: does the model choose it, and does it help once chosen? `eval run --activation forced` answers the second one alone. Before the case prompt of each with-skill trial, and of each earlier-version trial with `--baseline <dir>`, skillforge invokes the skill as a command with the case prompt as its input, which is what typing `/<name> <prompt>` does in the Copilot CLI. The runtime records the activation and returns the prompt to send: the skill's instructions, with the case prompt as their arguments. The without-skill arm is unchanged, since it has no skill to inject.

- **Only an evaluation.** `trigger test --activation forced` is a usage error (exit 2): a trigger test measures whether the model picks the skill, which an injected skill cannot show. `--activation auto` is accepted by both commands.
- **The skill must be invocable as a command.** A skill (or earlier version) whose `SKILL.md` sets `user-invocable: false` has no `/<name>` command, and the runtime answers "Unknown slash command", so the command stops before any session with a usage error (exit 2).
- **What the trials record.** The manifest and the `run.json` of every trial that was offered the skill record `activationMode: "forced"` (a without-skill trial records `auto`), and an injected trial's verdict is `forced`. A with-skill trial whose run completed without the runtime reporting the injection is invalid, with the reason `the skill was to be injected, and the runtime reported no injection (verdict …)`. If the command itself fails, the run fails and the trial is invalid too.
- **In the reports** the settings read `…, activation forced`, the second question counts "injected (forced) in N", and **Read this first** notes what the run measures (`FORCED_ACTIVATION`). The plan costs the same model sessions as an automatic run: invoking the command makes no model request.

The dry run adds a row under the arms:

```text
  arms            With skill, Without skill
  activation      forced  (the skill is injected into each with-skill trial, as /stock-level-report would)
```

A run adds the line `The skill is injected into every trial that is offered it, before the case prompt (--activation forced)` under the plan. The injection itself, and the refusal of a `user-invocable: false` skill, were checked live without a model request ([sdk-compatibility.md §3.3, row 11](sdk-compatibility.md#33-activation-evidence)); a full `eval run --activation forced` has been exercised with the offline tests and a fake runtime only.

### What a run prints

Before any session starts, skillforge checks the options, builds the plan and checks where results and workspaces go, so a bad `--case`, `--max-runs` or `--out` fails at once. `--dry-run` prints that plan:

```text
skillforge eval run: dry run, no model session was started

  skill           stock-level-report  (…\stock-level-report)
  suite           stock-level-report-evals  (…\evals\evals.json)
  cases           1 execution case: execution-low-stock-report
  repeats         1
  arms            With skill, Without skill
  model           claude-haiku-4.5
  model sessions  2  (1 case x 1 repeat x 2 arms)
  concurrency     1
  results go to   …\.skillforge\runs

Each model session uses your Copilot quota; skillforge does not estimate what that costs.
Run the same command without --dry-run to start.
```

A real run writes progress to stderr, one line per finished trial. These are the real lines of a three-repeat run, with the path shortened:

```text
Benchmark 20261115-151046-eval-stock-level-report-251b: 6 trials (1 case x 3 repeats x 2 arms)
Results folder: …\.skillforge\runs\20261115-151046-eval-stock-level-report-251b
[1/6] execution-low-stock-report, without skill, trial 1: failed a check (12.1 s)
[2/6] execution-low-stock-report, with skill, trial 1: passed every check (12.9 s)
[3/6] execution-low-stock-report, with skill, trial 2: failed a check (10.7 s)
…
```

When the last trial has finished, skillforge writes `benchmark.json`, `benchmark.md` and `review.html` into the benchmark folder and prints the report to stdout. The console report has these parts, in this order:

1. A title and a header: the benchmark id, model, SDK and runtime versions, the settings (including the seed), how many trials were recorded, and the premium requests the runtime reported. A run that graded [rubric criteria](#rubric-criteria) adds a `grading` line, and one that [compared outputs blind](#blind-comparison) a `blind comparison` line.
2. **Read this first**, only when there is something to say: what changes how far the numbers can be trusted (an incomplete run, a low repeat count, denied permission requests, forced activations, few trigger cases, and so on). A line that starts with `!` is a warning and one that starts with `-` is a note.
3. **Trigger results** for `trigger test`: precision, recall, specificity and F1, the TP, FN, FP and TN counts, and a per-case breakdown, separately by version when paired. Or **Evaluation results** for `eval run`: the per-arm table, pass-rate difference, paired comparisons, one row per case and the checks that failed. With `--blind-compare`, **Blind comparison** follows with the comparator's preferences and ties.
4. **Invalid trials**, only when there are some: each with the reason it was not scored. They are not counted as failures of the skill.
5. **Six separate questions**, answered one by one and deliberately not combined into one score (see [evaluation-methodology.md](evaluation-methodology.md#the-six-questions)).
6. The statistics note, then the paths of the three report files.

For example, the top of a one-repeat `trigger test` report:

```text
Skillforge trigger test: stock-level-report
  benchmark  20261115-151405-trigger-stock-level-report-b77e
  model      claude-haiku-4.5
  runtime    SDK 1.0.34, runtime 1.0.112
  settings   1 repeat, concurrency 2, timeout 180.0 s, seed 1836439923
  trials     8 of 8 trials recorded
  cost       2.64 premium requests (reported by 8 of 8 trials)

Read this first
  - Each case ran 1 time. That is a smoke check; use --repeats 3 or more before comparing anything.
  ! 7 trials had permission requests denied (read ×8). A denial does not invalidate a trial; read the transcripts to see whether it changed the result.
  - Only 8 trigger cases; about 20 mixed positive and negative prompts are recommended.

Trigger results
  precision 100%   recall 100%   specificity 100%   F1 100%
  TP 4  FN 0  FP 0  TN 4   (forced 0 and invalid 0 are not in the matrix)
```

Exit codes: 0 every planned trial ran and could be scored, 2 usage error, 3 invalid skill or suite, 4 this machine cannot run sessions (see `skillforge doctor`), 5 some trials could not be scored, the run stopped early, or something could not be cleaned up (see [Cleanup that did not finish](#cleanup-that-did-not-finish)), 6 refused by a safety policy.

If a run stops with an error after its benchmark folder was created, the error ends with `To report what was recorded, run: skillforge report <run-dir>`.

`--json` prints one document on stdout:

```json
{
  "schemaVersion": 1,
  "command": "eval run",
  "exitCode": 0,
  "runDir": "…\\.skillforge\\runs\\20261115-151046-eval-stock-level-report-251b",
  "benchmarkId": "20261115-151046-eval-stock-level-report-251b",
  "planned": 6,
  "recorded": 6,
  "invalid": 0,
  "aborted": false,
  "warnings": [],
  "leftovers": [],
  "files": { "json": "…\\benchmark.json", "markdown": "…\\benchmark.md", "html": "…\\review.html" },
  "notes": { "interrupted": [], "warnings": [] },
  "summary": { "…": "the benchmark summary, described in evaluation-methodology.md" }
}
```

With `--dry-run --json`, `dryRun` is `true` and no session starts. Read `arms` for the planned configurations, `trials` for the case sessions, and `sessions` for the total including `graderSessions` and `comparisonSessions`. `baseline` and `armLabels` are included with a [version baseline](#comparing-with-an-earlier-version), omitted otherwise. A trigger plan reports `triggerRule` (`any-time` or `first-tool`); `activationMode` (`auto` or `forced`) concerns injection, not scoring.

The numbers above are from the three-repeat live run, which was made without `--json`. The `--json` mode of both commands was run live afterwards by [tests/sdk-smoke/evaluation.test.ts](../tests/sdk-smoke/evaluation.test.ts): stdout was exactly one document, and the test reads back `command`, `exitCode`, `planned`, `recorded`, `invalid`, `aborted`, `benchmarkId` and the three `files`. It does not check `warnings` or `notes`, which come from the code and the offline tests. `skillforge report <run-dir> --json` printed the same `files`, `notes` and `summary` for the three-repeat folder.

### Cleanup that did not finish

skillforge stops the runtime and deletes the temporary workspace after the runtime check that comes before the first trial, and again after every trial. Either can fail: the runtime may not be confirmed stopped, and Windows can refuse to delete a folder while something holds a file in it open. Neither changes what a trial measured, because both happen after its session ended and its files were collected, so the trial is still scored. A leftover process or folder does cost you something, so it is never silent:

- **On the screen**, one `warning:` line on stderr for each leftover. It says where the leftover came from (`the runtime check before the run`, or a trial such as `t-pos, with skill, trial 1`), gives the folder's real path, and says what to do: check Task Manager for a leftover `copilot-runtime` process and end it, or delete the folder once nothing is using it.
- **In the exit code**, which is 5 even when every trial was scored.
- **In `--json`**, as `leftovers`: a list of `{ source, runtimeNotStopped, sandboxDir, reasons }`. The screen and this list are the only places that hold the real folder path.
- **In the results folder**, for a trial: `cleanup.stopped` is `false` and `cleanup.sandboxRemoved` is `false` in its `run.json`, with a warning that says why, and the report raises the `CLEANUP_FAILED` caveat. The workspace path in those files is `<sandbox>`. A leftover from the check before the run belongs to no trial, so it is on the screen and in `--json` only.

`cleanup.stopped` is `null` when no runtime was started for the trial (it was blocked or cancelled first, or the runtime could not be created). That is not a leftover.

This is covered by offline tests that simulate the failures: a fake runtime that will not stop, and a file-system error when the folder is removed. It has not been seen with a real locked folder or a runtime that really would not stop, so whether a process survives a failed stop is unproven.

### Benchmark ids

A benchmark folder is named `<UTC date>-<UTC time>-<eval|trigger>-<skill>-<4 random hex characters>`, for example `20261115-151046-eval-stock-level-report-251b`. The date and time are UTC, so folders sort the same on every machine, and the skill name is shortened to 24 characters.

## `skillforge review load <run>`

```text
skillforge review load <run> --from <verdicts.json> [--dry-run] [--json]
```

In a current review page, mark each trial output **pending**, **approved** or **rejected**, optionally add a note, and download `verdicts.json` using its separate button. Use this command to save the validated, reconciled file into the run folder. It works for ordinary execution and trigger runs, not just taste checks. It does not change `feedback.json` or grading records, and it does not rebuild the report. In a run judged by human taste review, the saved verdicts decide the taste results the next time the run is read: **run `skillforge report <run>` next** to rebuild the report with them, as the command's output reminds you. In any other run verdicts never change a score.

The file must match the benchmark id, skill name and snapshot hash. Every output is bound to its case id, arm, trial number and SHA-256 of the **complete parsed final answer in its recorded transcript**, not a shortened or redacted preview. A missing answer has a null digest. Unknown outputs, duplicate entries, unknown fields, wrong bindings and any changed answer digest are rejected as a whole; no decision is silently carried over. Outputs omitted from an otherwise valid file become pending. Pending is never approval and cannot have `saveAsExample`, even `false`.

| Option | Meaning |
| --- | --- |
| `--from <file>` | Required verdicts download, UTF-8 JSON, at most 5 MiB. |
| `--dry-run` | Fully validate the source, binding, reconciliation and destination; write nothing. |
| `--json` | Print `{ schemaVersion: 1, file, dryRun, written, record, complete, pending, problems }`. A successful result has no problems; invalid records exit before a result. |

Exit codes: 0 validated (pending decisions are allowed), 2 usage error, 3 invalid input, 6 unsafe path. An identical canonical file is not rewritten. Run `skillforge report <run>` afterwards to rebuild the page with saved decisions. A saved file that fails validation is left untouched and visibly reported; the rebuilt page starts pending instead of using any of its decisions. Historical v1 reports retain their original rendering.

## `skillforge examples add <skill>`

```text
skillforge examples add <skill> (--from <examples.json> | --review <run>) [--dry-run] [--json]
```

Merges labelled examples into `<skill>/evals/examples.json`, without changing skill instructions or starting sessions. Choose exactly one source:

- **`--from <examples.json>`:** a complete [examples store](suite-format.md#examples-file), with the skill folder's name. All fields and limits are validated, including examples that would be skipped as duplicates.
- **`--review <run>`:** only saved, validated decisions with `saveAsExample: true`. Save the download with `review load` first. Approved becomes `liked`; rejected becomes `not-me`. The task and parsed recorded final answer are copied exactly, with the note and review provenance. Missing, blank or oversized material is refused, never invented or truncated. No taste assertion is required.

Content identity includes task, output, label and optional note, not id or provenance. Equal content is skipped even under a different id; an existing id with different content is an error. A review example gets a deterministic id from its provenance. Existing style notes are preserved. An incoming nonempty style note different from the existing one is refused (including when the existing store has none); a new store can take its style note from the file source.

The merged store must fit all per-field limits, **300 records** and **5 MiB of UTF-8 JSON**, including serialization. The command prints added and skipped ids, total records and warnings. `--json` prints `{ schemaVersion: 1, file, added, skipped, warnings, total, dryRun, written }`. `--dry-run` validates the complete merge and destination but writes nothing. A zero-add merge does not rewrite the store; creating a new file containing only a supplied style note is allowed.

Exit codes: 0 validated/merged, 2 usage error, 3 invalid input, 6 unsafe path. Both commands reject linked files and ancestor links/junctions, including an empty linked `evals/` destination. Writes use an exclusive sibling temporary file and rename, UTF-8 without a BOM; these host checks are not a race-proof filesystem sandbox. Keep a backup before deliberately changing a store.

## `skillforge eval certainty <skilldir>`

```text
skillforge eval certainty <skilldir> --out <new-or-empty-folder> [--model <id>]
  [--anchor-count 2] [--repeats 1] [--min-held-aside 20] [--min-lower-bound 0.8]
  [--max-runs 60] [--timeout 180] [--sandbox-root <dir>] [--dry-run] [--json]
```

The first N examples in store order are anchors; all remaining examples are held aside. Each held output is judged alone, without its label, note or any other held output. `--model` can be repeated or comma-separated to compare models. Repeats are 1–10. An example agrees only if **every** repeat matches its human label; null or failed judgments count as disagreement. Wilson95 uses the number of independent held-aside examples, never the number of repeats.

The exact maximum is models × held-aside examples × repeats, checked against `--max-runs` before runtime loading. There is no fallback model or retry. The record must fit the format's 1 MiB limit. `--out` is required and must be new or empty, outside the skill and sandbox folders. It holds `certainty.json`, `judgments.json` with labels/session references/failure and abort status, and each model's isolated session records under `model-N/`. Session-record warnings are printed and saved in `judgments.json`. Missing or inconsistent saved judge evidence makes that judgment null and exits 5; a parseable verdict larger than 256 KiB is also refused, never truncated into a usable label.

The proposed default bar is at least 20 held-aside examples and a Wilson95 lower bound of at least 0.8. Both options are adjustable, and the same options set the caller-required bar in `eval run`. Meeting a weaker recorded bar never satisfies a stronger current requirement. Evaluation also requires complete judgments for its selected model: any null label leaves it unverified even if a deliberately weak numerical bar was met. Exit 0 means the check finished, **even below the bar**; failed judgments, interruption or incomplete cleanup exit 5.

For a tiny three-example store (two anchors, one held output), preview one session with this low-cost model candidate:

```powershell
npm run skillforge -- eval certainty <skill-folder> --model claude-haiku-4.5 --anchor-count 2 --repeats 1 --max-runs 1 --out .\.skillforge\certainty-tiny --dry-run
```

After approving the spend, remove `--dry-run` to run that exact plan. One held example cannot meet the default bar. For deliberately weak offline smoke checks only, tests use `--min-held-aside 1 --min-lower-bound 0`; that is not meaningful verification. The tiny made-up store and both command sequences are exercised with a fake runtime in `tests/end-to-end/taste-certainty.test.ts`. One approved live smoke check ran the three commands below on Windows with `claude-haiku-4.5` and made-up examples: 4 sessions, each recording 0.33 premium requests. The certainty check agreed on its 1 held example and correctly stayed below the bar, the AI evaluation stayed judge unverified, and the human evaluation stayed pending. That shows the machinery works live, not that a judge agrees with anyone's taste.

To create that made-up fixture for a separately approved smoke run, the reusable `writeTasteSmokeFixture` helper in `tests/support/taste.ts` runs in native Node without Vitest or model sessions. From the package folder, choose a new or empty named temporary folder:

```powershell
$root = Join-Path $env:TEMP 'skillforge-taste-smoke-20261206'
@'
import { writeTasteSmokeFixture } from "./tests/support/taste.ts";
console.log(JSON.stringify(await writeTasteSmokeFixture(process.argv[2]), null, 2));
'@ | node --input-type=module - $root
$skill = Join-Path $root 'demo-skill'
$certainty = Join-Path $root 'certainty'
$runs = Join-Path $root 'runs'
```

These are free previews: certainty is **1 session**, candidate-only AI evaluation is **2 sessions**, and candidate-only human evaluation is **1 session**.

```powershell
npm run skillforge -- eval certainty $skill --model claude-haiku-4.5 --anchor-count 2 --repeats 1 --max-runs 1 --out $certainty --dry-run
npm run skillforge -- eval run $skill --taste-judge ai --model claude-haiku-4.5 --grader-model claude-haiku-4.5 --certainty (Join-Path $certainty 'certainty.json') --anchor-count 2 --skip-baseline --repeats 1 --max-runs 2 --out $runs --dry-run
npm run skillforge -- eval run $skill --taste-judge human --model claude-haiku-4.5 --skip-baseline --repeats 1 --max-runs 1 --out $runs --dry-run
```

Only after approving each paid command, run its exact counterpart:

```powershell
npm run skillforge -- eval certainty $skill --model claude-haiku-4.5 --anchor-count 2 --repeats 1 --max-runs 1 --out $certainty
npm run skillforge -- eval run $skill --taste-judge ai --model claude-haiku-4.5 --grader-model claude-haiku-4.5 --certainty (Join-Path $certainty 'certainty.json') --anchor-count 2 --skip-baseline --repeats 1 --max-runs 2 --out $runs
npm run skillforge -- eval run $skill --taste-judge human --model claude-haiku-4.5 --skip-baseline --repeats 1 --max-runs 1 --out $runs
```

With the untouched default bar, the certainty check remains `below-bar` regardless of its one judgment. AI evaluation reports `judge unverified (below-bar)` (or `missing` before a certainty record exists); human evaluation stays pending until saved verdicts match. `claude-haiku-4.5` is the tool's default cheap-model candidate, not a promise of availability or current pricing. The generator refuses a nonempty destination; choose a fresh name rather than overwriting evidence.

## `skillforge report <run-dir>`

```text
skillforge report <run-dir> [--anthropic <dir>] [--open] [--json]
```

Rebuilds `benchmark.json`, `benchmark.md` and `review.html` from the recorded trials and prints the summary. It starts no model session, even for an interrupted run; missing trials are reported, not recreated. **Replay is not an upgrade or a regrade.** The frozen main-branch v1 reports keep their original console, JSON, Markdown and static, script-free HTML. A missing trigger grading rule in those records means `any-time`. New runs write `reportFormat: 2` in the manifest and have an [interactive review page](#the-review-page); feedback saved beside it does not change any score.

The feature branch also wrote runs *before* that marker: some already have rubric grades, blind comparisons or explicit `first-tool` grades. Those are not converted to plain v1 results. Earlier version runs from that writer used `old_skill` and `baseline.snapshotId`; the reader recognises that spelling, but new records use `previous_skill` and `baseline.storeSnapshotId`. Do not rename a saved trial folder to make it look like a new run.

**Integrity warnings are not new grades.** On replay, `report` warns if a saved skill snapshot is missing, unreadable or no longer matches the manifest. It also checks each skill-bearing trial's `skillName` and `skillSha256` against the manifest entry for **that arm** (`skill` or `baseline`); a mismatch names the trial and field. These warnings appear in the report and in `notes.warnings` with `--json`. The report still uses the recorded grades: inspect the trial and manifest before trusting a comparison. A changed `suite.snapshot.json` is different: its hash mismatch stops the rebuild (exit 3).

**Taste records:** plain `report` applies saved human verdicts and verifies AI evidence before retaining a scored taste result. It refuses a missing or inconsistent judge choice and an absent, invalid or byte-changed AI guidance snapshot (`INVALID_ARTIFACT`, exit 3). A changed or missing saved answer, transplanted grading metadata, missing binding, or changed/missing judge prompt, session record or verdict leaves AI taste unverified with an explicit warning. Raw grades are not rewritten. Bindings distinguish the cleaned answer shown to the judge from the clipped/redacted answer saved in the transcript. Pending or unverified taste is neither a pass/fail result nor an invalid execution.

| Option | Meaning |
| --- | --- |
| `--anthropic <dir>` | Also export the evaluation in the benchmark layout of Anthropic's skill-creator, which its `aggregate_benchmark.py` and review viewer read. The folder must be new or empty. See [Exporting for Anthropic's viewer](#exporting-for-anthropics-viewer). |
| `--open` | Open `review.html` in the default browser. This was not exercised against a real desktop; if it fails, the command prints a warning and the path, and still exits 0. |
| `--json` | Print the summary as JSON. |

Exit codes: 0 the report was written (and, with `--anthropic`, the evaluation exported), 1 the export failed while writing, and what it had written was removed again, 2 usage error (also when `--anthropic` names a file, or the benchmark is a trigger test), 3 the folder is missing or is not a benchmark, 6 refused because a report file's place is taken by a link or a folder, or because the `--anthropic` folder is not empty or lies inside a part of the benchmark folder that skillforge reads back.

`--json` prints `{ schemaVersion: 1, runDir, files, notes, summary }`, the same `files`, `notes` and `summary` as above. The `benchmark.json` file holds the same `summary` fields at its top level, plus `artifacts: { interruptedTrials, warnings }`. With `--anthropic`, the document gains `anthropic: { dir, files: { json, markdown }, evals, runs, leftOut, configurations, notes, diagnostics }`: the numbers of evals and runs exported, each run left out (`evalId`, `eval`, `configuration`, `run`, `reason`), the configurations in the order `benchmark.json` gives them, the notes it holds, and warnings such as `ANTHROPIC_RENUMBERED`.

### The review page

For a **new run**, `review.html` is one self-contained file: its styles, images and data are inside it, and it loads nothing from anywhere. Its Content Security Policy allows one script, by hash: the review controls. The legacy static page has no controls and cannot export feedback. The interactive page has these parts, in this order:

- **Read this first**, **Six separate questions** and **Results**, as in the console report, then **Invalid trials** when there are some.
- **What changed from the earlier version**, when a version diff is available: both descriptions, the files added, removed and modified, and the first 600 lines of the unified diff. `skillforge diff` prints all of it.
- **Why cases fell short**: the cause of each case that failed or could not be scored, as [`analyze`](#skillforge-analyze-run-dir) gives it, with the suggested next steps.
- **Cases and trials**: each case's prompt and checks, its review controls, and for each trial its verdict, failed checks, transcript and a preview of every output file that was saved. A text file shows up to its first 64 KiB, with JSON marked when it does not parse. A PNG, JPEG, GIF or WebP image up to 512 KiB is embedded. Anything else, and anything past 16 MiB read for one report, is named with the reason it is not shown.
- **Your review**: the overall decision and comment, and the buttons that save and load the review. Each case's decision (not reviewed, good, or needs work) and comment are in its card above.
- **About these numbers**: the statistics note.

**Saving a review.** *Download feedback.json* saves the controls as a file. The browser puts it in its downloads folder: move it into the benchmark folder, beside `review.html`. The next `skillforge report <run-dir>` checks it and pre-fills the controls from it, so the review survives a rebuild. *Load a feedback.json to continue a review* fills the controls from a saved file, and refuses one made for another benchmark. The page asks before you leave it with changes that were not downloaded. A `feedback.json` that cannot be used (malformed, larger than 1 MiB, or from another benchmark) is named in a note on the page and left alone; the controls then start empty.

**Per-output decisions are separate.** Each trial also has pending/approved/rejected controls, an optional note and a “Save as an example” checkbox enabled only after deciding. *Download verdicts.json* and *Import verdicts.json* do not read or change case feedback. Import validates the whole record before updating any control and resets omitted outputs to pending. Use [`review load`](#skillforge-review-load-run) to save the download beside the run and [`examples add --review`](#skillforge-examples-add-skill) to add only explicitly selected decisions. Neither action changes automatic grades.

```json
{
  "schemaVersion": 1,
  "benchmarkId": "20261115-151046-eval-stock-level-report-251b",
  "skill": { "name": "stock-level-report", "snapshotSha256": "…" },
  "exportedAt": "2026-11-15T15:30:00.000Z",
  "status": "in-progress",
  "overall": { "decision": "needs-work", "comment": "The totals are right; the layout is not." },
  "reviews": [
    { "caseId": "execution-low-stock-report", "decision": "needs-work", "comment": "Sort by SKU." }
  ]
}
```

`status` is `complete` only when every case has a decision. A case marked "not reviewed" (`unreviewed`) means no opinion and is never read as approval. `snapshotSha256` names the version of the skill the benchmark ran, so `improve --feedback` can say when a review is of an earlier version.

**Before you share a page**, read it. The previews show the files the model wrote: text has recognizable secrets (tokens, keys, `password=` values and the like) redacted but local paths left in, and images are embedded unchanged.

The page was checked in the VS Code integrated browser, opened from a `file://` URL inside the workspace (the browser refuses `file://` elsewhere): the script ran under the policy with no violation, the images loaded, a review was exported and loaded again, another benchmark's file was refused, and a page rebuilt with that `feedback.json` was pre-filled. Saving the download to disk was not observed, because the automation saw no download event. Other browsers were not tried.

### Exporting for Anthropic's viewer

`report <run-dir> --anthropic <dir>` writes a finished or interrupted `eval run` in the layout Anthropic's [skill-creator](https://github.com/anthropics/claude-plugins-official/tree/a2e251d9b97b909bf728b3e84fc8d17e6aba0063/plugins/skill-creator) uses for a benchmark, so that its `scripts/aggregate_benchmark.py` and its review viewer, `eval-viewer/generate_review.py`, can read the runs. The layout follows that commit of skill-creator and its `references/schemas.md`.

```text
<dir>\
  benchmark.json          the summary, as aggregate_benchmark.py computes it, with notes
  benchmark.md            the same summary as a Markdown table
  eval-1\
    eval_metadata.json    eval_id, eval_name (the case id), prompt, assertions
    with_skill\
      run-1\
        eval_metadata.json
        grading.json      each check as an expectation, with passed and evidence
        timing.json       total_tokens, duration_ms, total_duration_seconds
        outputs\          the files the run created or changed, as saved
      run-2\ ...
    without_skill\ ...    previous_skill\ for a run with --baseline
  eval-2\ ...
```

How it maps:

- **Each execution case is an eval.** A case named `eval-<n>` keeps its number; any other case is numbered after the highest, with the warning `ANTHROPIC_RENUMBERED`, and keeps its id as `eval_name`, which the viewer uses as the heading. An eval appears only when it has a run to export.
- **Each trial is a run** of its configuration: `with_skill`, `without_skill`, or `previous_skill` for the [earlier version](#comparing-with-an-earlier-version). Its checks are written as expectations in the words [`eval export`](#skillforge-eval-export-skilldir---out-dir) uses, expected artifacts first, with skillforge's verdict and the message of each check as evidence.
- **`pass_rate` is the share of a run's expectations that passed**, as in Anthropic's benchmarks, so its mean is skillforge's mean score. skillforge's own pass rate, the share of runs in which every check passed, is not in the file. `benchmark.json` says so in its `notes`.
- **Runs that were not scored are left out**, because Anthropic's format has no place for an invalid run. Each one is listed in the notes with its reason, and in the text output as "left out".
- **Taste checks are left out**, because Anthropic's grader has no human-anchored judge. They are not in the expectations, the passed and total counts, or `pass_rate`, and the warning `ANTHROPIC_TASTE_LEFT_OUT` names each case and check. A trial whose taste result is still pending or unverified is exported with its other checks. A case whose only check is a taste check stops the export (exit 3) rather than being written with no expectations. No taste verdict, judge reasoning or example text is exported: a taste warning in `needs_review` or `notes` becomes a fixed sentence, `taste judge unverified (<state>)` (after the trial's id) or `human taste pending; see the skillforge report`, because the judge's reasoning may paraphrase your private examples. What remains is the case and check ids in the warning, and the other checks with their own messages.
- **The summary is computed as `aggregate_benchmark.py` computes it**, with Python's rounding and its order of summing, so the numbers agree with what that script writes for the same folders. The skill's configuration comes first, and `delta` is its means less the other's.
- **The notes say what the numbers do not show**: whether a model graded rubric criteria, forced activation, an incomplete run, a run without a token count (it counts as 0 tokens, as Anthropic's aggregator counts it), an output that could not be copied, and the [blind comparisons](#blind-comparison), which are not exported because Anthropic's `comparison.json` scores each output against a rubric and skillforge's comparator does not.
- **`metadata`** names the trial model as `executor_model`, `"none"` as `analyzer_model`, the repeats as `runs_per_configuration`, and as `skill_path` the copy of the skill inside the benchmark folder that the runs used, relative to `<dir>`.

It never replaces a file. The folder must not exist yet, or be empty, and it may not be inside the parts of the benchmark folder that skillforge reads back: `cases\`, `comparisons\`, `model-grading\` and the skill copies `candidate.snapshot\` and `baseline.snapshot\`. A folder beside them, such as `<run-dir>\anthropic`, is fine. These checks come before the reports are rebuilt, so a refused export changes nothing. If a write fails, everything the export wrote is removed again. Each output file is copied from the trial's saved outputs and checked against the hash recorded when it was saved; a copy that does not match is removed and named in the notes.

The text output adds an **Anthropic export** section with the folder, what was exported and left out, and the command that opens the viewer, to be run in the skill-creator skill's folder:

```text
python eval-viewer/generate_review.py <dir> --benchmark <dir>\benchmark.json
```

Python is needed for Anthropic's scripts only; skillforge itself does not use it. `generate_review.py --static <file>` writes the page to a file instead of starting a server.

What to know about Anthropic's scripts:

- **They read files in the system's default encoding**, which on Windows is not UTF-8. Every JSON file the export writes is therefore ASCII only, with `\uXXXX` escapes, exactly as Python's `json.dump` writes it. `benchmark.md` is UTF-8; no script reads it.
- **`aggregate_benchmark.py <dir>` overwrites `<dir>\benchmark.json`.** To compare its result with skillforge's, write it elsewhere with `--output`. It writes `runs_per_configuration: 3` and `"<model-name>"` as the models whatever the runs were. It takes configurations in alphabetical order, putting `previous_skill` before `with_skill` in a version comparison and reversing the sign of the deltas.
- **The viewer shows only the files at the top of a run's `outputs\` folder**, not those in subfolders.
- **The viewer puts each expectation's evidence in an HTML attribute without escaping quotes**, so the export writes a `"` in evidence as `”`, which reads the same.

This was checked on copies of two live evaluation folders, without new model sessions, against skill-creator at commit `a2e251d9` with Python 3.13 on Windows. `aggregate_benchmark.py` computed the same `run_summary` as the exported `benchmark.json`, and the same run entries apart from `eval_name`, which skillforge adds because Anthropic's schema has it and the viewer uses it. Its Markdown matched apart from the model name, the date, the repeat count and skillforge's notes. `generate_review.py --static` showed every run with its prompt, outputs and grading, and the benchmark. On Windows, Python squares a number with the C library's `pow`, which in rare cases differs from a plain product in the last bit; after rounding to 4 places that can change a standard deviation only when it falls exactly between two values.

## `skillforge eval import <skilldir>`

```text
skillforge eval import <skilldir> [--from <file>] [--trigger-set <file>] [--dry-run] [--json]
```

Turns the eval files of Anthropic's skill-creator into a skillforge [suite](suite-format.md): its `evals/evals.json`, and the trigger eval set, a JSON list of `{"query", "should_trigger"}`, that its description optimizer reads. It starts no model session. Nothing is guessed: an eval that cannot be carried over faithfully stops the import, or is left out with a warning. How each field maps is in [suite-format.md](suite-format.md#anthropics-eval-formats).

```powershell
skillforge eval import skills\meeting-actions --dry-run
skillforge eval import skills\meeting-actions --trigger-set ..\meeting-actions-eval-set.json
```

Where it reads and writes:

- **By default** it reads `<skilldir>\evals\evals.json`, moves it aside to `evals\anthropic-evals.json`, and writes the suite in its place, where the benchmark commands look. Nothing under `evals\` is offered to the model, so the moved file is not either. An `evals.json` that is already a skillforge suite is refused, and so is an `anthropic-evals.json` that is already there.
- **`--from <file>`** reads Anthropic's `evals.json` from somewhere else and leaves it there. The suite goes to `<skilldir>\evals\evals.json`, which must not exist yet. Input files are still named relative to the skill folder.
- **`--trigger-set <file>`** adds the eval set's queries as trigger cases. With no `evals.json` in the skill and no `--from`, the suite holds trigger cases only.
- **Input files.** A case has one fixture, a file or a folder. A single input file under `evals\` is used where it is. Otherwise the eval's input files are copied into `evals\fixtures\eval-<id>\`, a folder that must not exist yet. A missing input file, one named with `..` or an absolute path, and the eval file itself are errors (exit 3). An input file that leads out of the skill through a link is refused (exit 6).
- **A file it reads inside the skill folder but outside `evals\`**, such as `--from <skilldir>\anthropic-evals.json`, is offered to the model by every benchmark, expectations and all, so the import warns about it (`ANTHROPIC_SOURCE_VISIBLE`).

It checks everything before it writes, never replaces a file or writes into a folder that is already there, and removes what it wrote if a write fails. It then validates the suite it wrote the way the benchmark commands load it.

**Running the imported suite starts more sessions than its size suggests.** Each expectation becomes a [rubric criterion](suite-format.md#rubric-criteria-graded-by-a-model), and `eval run` grades a case's criteria in a separate model session after every valid trial. `eval run --dry-run` counts them.

| Option | Meaning |
| --- | --- |
| `--from <file>` | Anthropic's `evals.json` somewhere else. It is left where it is. |
| `--trigger-set <file>` | A trigger eval set to import as trigger cases. |
| `--dry-run` | Show what the import would write, and exit. Nothing is written. |
| `--json` | Print the result as JSON on stdout. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 imported, 1 a write failed, and what the import wrote was removed again, 2 usage error, 3 the skill or the files are invalid, or an input file is missing (nothing was written), or the suite it wrote does not validate (it stays, and the output lists the problems), 6 refused by a safety policy (a file or folder the import would write is already there, or a link leads out of the skill).

The text output lists the skill, the files it read, the suite, the cases, for example `2 execution cases (5 rubric criteria), 8 trigger cases (4 should pick the skill, 4 should not)`, the evals left out, where the original was moved and how many input files were copied. Then come the import's errors and warnings, the validation of the suite it wrote, **Notes**, and the next steps: `eval run` and `trigger test` with `--dry-run`.

`--json` prints `{ schemaVersion: 1, command: "eval import", exitCode, dryRun, name, skillDir, source, triggerSet, suiteFile, moved, copies, skipped, counts, diagnostics, validation }`. `moved` is where the original went, or `null`. Each of `copies[]` is `{ from, to }`. `skipped` holds the ids of the evals left out. `counts` holds `execution`, `rubricCriteria`, `trigger`, `positive` and `negative`, and is `null` when nothing could be imported. `validation` is `{ ok, counts, diagnostics }`, or `null` when nothing was written.

## `skillforge eval export <skilldir> --out <dir>`

```text
skillforge eval export <skilldir> --out <dir> [--suite <file>] [--dry-run] [--json]
```

Writes a skillforge suite in the formats of Anthropic's skill-creator, and leaves the suite as it is: execution cases as `<dir>\evals.json`, and trigger cases as `<dir>\eval_set.json`, the trigger eval set that Anthropic's description optimizer reads with `--eval-set`. It starts no model session. How each field maps, and what is left out, is in [suite-format.md](suite-format.md#anthropics-eval-formats).

```powershell
skillforge eval export skills\meeting-actions --out ..\meeting-actions-anthropic
```

- **The suite** is `<skilldir>\evals\evals.json` unless `--suite` names another.
- **`--out`** is made if needed. Inside the skill folder it must be under `evals\`, because the model is offered everything else there (exit 6).
- **It never replaces a file.** If either file is already in `<dir>`, nothing is written (exit 6). If a write fails, what it wrote is removed again.
- **The files are ASCII**, with `\uXXXX` escapes, as Python's `json.dump` writes them, because Anthropic's scripts read files in the system's default encoding.
- **Taste checks are left out** of the expectations, with the warning `ANTHROPIC_TASTE_LEFT_OUT` naming each case and check; they are never converted into rubric statements. A case whose only check is a taste check is refused (exit 3). `eval import` never creates a taste check and refuses a suite that has one.
- Anthropic's skill-creator reads `evals.json` from the skill's `evals\` folder, where skillforge keeps its own suite, and names input files relative to the skill folder. A fixture outside the skill folder is exported with a warning (`ANTHROPIC_FILE_OUTSIDE`).

| Option | Meaning |
| --- | --- |
| `--out <dir>` | The folder to write to. Required. |
| `--suite <file>` | The suite to export. |
| `--dry-run` | Show what the export would write, and exit. Nothing is written. |
| `--json` | Print the result as JSON on stdout. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 exported, 1 a write failed, and what the export wrote was removed again, 2 usage error (also when no suite is given and there is none in the default place, or `--out` is a file), 3 the skill or the suite is invalid, 6 refused by a safety policy (a file the export would write is already there, or `--out` is inside the skill folder but outside `evals\`).

The text output gives the skill, the suite, each file with what it holds (`3 evals (14 expectations)`, `20 queries (10 should trigger, 10 should not)`), or `none` when the suite has no cases of that kind, the export's warnings, and **Notes**.

`--json` prints `{ schemaVersion: 1, command: "eval export", exitCode, dryRun, name, skillDir, suiteFile, out, files: { evals, evalSet }, counts, diagnostics }`. A file is `null` when the suite has no cases of its kind. `counts` holds `evals`, `expectations`, `queries`, `shouldTrigger` and `shouldNotTrigger`.

`eval import`, `eval export` and `report --anthropic` have been tested offline, and the exported benchmark against Anthropic's own scripts as described [above](#exporting-for-anthropics-viewer). No Anthropic script has been run on what `eval export` writes, because the scripts that read it start Claude sessions. The files follow skill-creator's `references/schemas.md`, and the eval set the way its `scripts/run_eval.py` reads it.

## `skillforge optimize description <skill-folder> --out <folder>`

```text
skillforge optimize description <skill-folder> --out <folder> [--suite <file>]
                [--iterations <n>] [--repeats <n>] [--seed <n>] [--max-runs <n>]
                [--model <id>] [--timeout <seconds>] [--session-timeout <seconds>]
                [--time-limit <minutes>] [--concurrency <n>] [--record <dir>]
                [--sandbox-root <dir>] [--dry-run] [--json]
```

Searches for a description that makes Copilot pick the skill more accurately, and changes nothing else. The description is the only text Copilot reads when it decides whether to use a skill, so it is what a [trigger test](#skillforge-trigger-test-skilldir-and-skillforge-eval-run-skilldir) measures. The skill folder is never changed: the winner goes to `--out`. Review it with [`diff`](#skillforge-diff-before-after), then write it back with [`apply`](#skillforge-apply-candidate---to-skilldir).

What happens, in order:

1. **Checks.** These all run before any session starts, and `--dry-run` stops after them.
   - The skill is valid, and its description can be replaced safely. The frontmatter must be a block mapping with an unindented `description` key that holds plain text. Anything unusual is refused rather than guessed at.
   - The suite has at least 3 positive and 3 negative trigger cases. IDs must be unique, and the optimizer refuses repeated prompt text after normalising case and whitespace, even under different IDs. This stops exact repeats crossing splits, not paraphrases; it is no substitute for independent fresh tasks.
   - `--out` ends in the skill's name, does not exist yet or is empty, and is outside the skill. The record and sandbox folders are outside both.
   - The worst case fits `--max-runs`: the trials of the original, `--iterations` times up to 2 proposer sessions and the trials of a candidate, and the holdout trials for both the original and the winner. When it does not fit, the message gives the breakdown and the `--max-runs` value that would allow it.
2. **Split.** The trigger cases are split once, by `--seed`, into train (about half), dev and holdout (about a quarter each). Positives and negatives are split separately, so every part has both. Near-miss negatives are dealt first, so they spread over the parts. The split depends only on the seed and the case ids, and the default seed is random and recorded.
3. **The original.** The skill is copied into the record (`source/<name>/`), and everything after this works from that copy. The original description is run on train and dev. The optimizer pins `first-tool` for every description and split, including its holdout; a standalone `trigger test` uses `any-time` unless you opt in to `first-tool`. If no trial of a dev case can be scored, the run stops there and exits 5.
4. **Iterations.** Each iteration starts a proposer session. It is isolated like an [`edit`](#skillforge-edit-skill-folder-what-to-change) session, and is offered no skill. It sees the body of `SKILL.md` and the best description so far, with its train results: every train request, whether the skill should have been used, and in how many trials it was. It also sees every other description evaluated so far, the original included, with the train requests each got wrong. It never sees a dev or holdout request. It writes `proposal.json`, `{ "description", "rationale" }`. A proposal is refused when it is not that JSON, or the description is empty, longer than 1,024 characters, holds control characters, repeats one already tried, or cannot be written into `SKILL.md`. One repair session is then asked for. The candidate is a copy of the source in which `SKILL.md` differs only in its description, written as one double-quoted line. Every other file, `evals/` included, is checked by hash, and the copy must pass validation. The candidate is then run on train and dev.
5. **Promotion.** A candidate becomes the best so far when every dev case was scored, its dev accuracy is higher than the best's, and its false positive rate on dev is no higher than the original's. Accuracy is correct trials over scored trials, positives and negatives together. A rate cannot be compared when the original had no scored negative dev trial, so the candidate must then have no false positive at all. A proposal that cannot be used counts as an iteration without a promotion.
6. **Stopping.** Before each iteration the search stops when the best is right in every train and dev trial (`perfect`), when it is right in every dev trial (`dev-perfect`), after 2 iterations in a row without a promotion (`patience`), when `--iterations` are spent (`iterations`), or once `--time-limit` has passed (`time`). The time limit is checked only between iterations. `dev-perfect` exists because promotion needs a strictly higher dev accuracy: once the best is right in every dev trial, no candidate can be promoted, so the remaining iterations would only spend sessions. When it happens before the first iteration, nothing is proposed and nothing is placed. Add more or harder trigger cases, or try another `--seed`, if the original still misses on train.
7. **Holdout.** If a candidate was promoted, the original and the winner are both run on the holdout cases, which no proposer saw, and the winner is placed at `--out`. The holdout confirms the winner when its holdout accuracy is at least the original's. A winner that does worse there, or a holdout that could not be scored for both, still places the winner, with a warning: its gain on dev may not carry over, so review it before you apply it.

A run that is cancelled or fails writes its record but skips the holdout and places nothing, whatever it promoted. The output names the folder in the record that holds the best candidate.

The output gives the stop reason, a table of train accuracy, dev accuracy and dev false positives for the original and each candidate, one line per iteration with its outcome and reason, the holdout result, the winner's description, the sessions and premium requests used, and the next steps (`diff` and an `apply` preview). Progress goes to stderr: the record folder, a line as each evaluation starts, the trials as they finish, and a line as each iteration starts and ends.

| Option | Meaning |
| --- | --- |
| `--out <folder>` | Where the winner goes. Its last part must be the skill's name. Required. |
| `--suite <file>` | The suite. Default `<skill-folder>/evals/evals.json`. Only its trigger cases are used. |
| `--iterations <n>` | The most descriptions to propose, 1 to 10. Default 3. |
| `--repeats <n>` | Trials of each case in every evaluation, 1 to 100. Default 3. |
| `--seed <n>` | Decides the split. Default: random, and recorded. A dry run draws its own, so pass the seed it shows to run the split it showed. |
| `--max-runs <n>` | Refuse a plan that may start more than n model sessions in all. Default 60. |
| `--model <id>` | The model for the trials and the proposer. Default `claude-haiku-4.5`. |
| `--timeout <seconds>` | The longest one trial may take. Default 180. |
| `--session-timeout <seconds>` | The longest one proposer session may take. Default 300. A proposer session that times out counts as an iteration without a proposal. |
| `--time-limit <minutes>` | Start no new iteration after this long, at most 1440. A running iteration and the holdout still finish. |
| `--concurrency <n>` | Trials to run at once. Default 1, at most 8. |
| `--record <dir>` | Where the record is kept. Default `./.skillforge/optimize`. |
| `--sandbox-root <dir>` | Where each session's temporary workspace is made. Default `<temp>/skillforge`. |
| `--dry-run` | Check everything, show the split, the stop rules and the most sessions, and exit. No session starts and no sign-in is needed. |
| `--json` | Print the result as JSON on stdout. Progress still goes to stderr. |
| `-h`, `--help` | Show the help. |

A small suite fills the default `--max-runs` quickly. With 12 trigger cases the split is 6 train, 3 dev and 3 holdout, so one evaluation of train and dev is 9 cases. At `--repeats 1 --iterations 2` the worst case is 9 + 2 × (2 + 9) + 2 × 3 = 37 sessions. At the defaults, `--repeats 3 --iterations 3`, it is 27 + 3 × (2 + 27) + 2 × 9 = 132.

Exit codes: 0 the search finished, whether or not it found a better description; 1 the SDK reported an error; 2 usage error; 3 the skill or the suite is invalid; 4 this machine cannot run sessions (see `doctor`); 5 cancelled, or the original could not be scored on every dev case; 6 refused by a safety policy (for example an `--out` that already has files).

`--json` prints `{ schemaVersion: 1, command: "optimize description", exitCode, name, source, out, record, files: { json, markdown }, notes, warnings, optimization }`. `out` is `null` when nothing was placed. `optimization` is the record's `optimization.json`. With `--dry-run` it prints the plan instead: `{ schemaVersion: 1, command, dryRun: true, name, source, out, description, suite: { id, file }, model, repeats, iterations, patience, split: { seed, train, dev, holdout }, searchTrials, holdoutTrials, maxSessions, maxRuns, concurrency, timeoutMs, sessionTimeoutMs, timeLimitMs, record, sandboxRoot }`.

The record is a folder `<yyyymmdd>-<hhmmss>-optimize-<name>-<suffix>` under `--record`, printed on stderr. It holds:

- `source/<name>/`, the skill as it was;
- `benchmarks/00-original`, `benchmarks/<nn>-candidate`, `benchmarks/holdout-original` and `benchmarks/holdout-winner`, each an ordinary benchmark folder that [`report`](#skillforge-report-run-dir) can read;
- `proposals/<nn>/`, each iteration's proposer sessions, laid out as for [`create`](#skillforge-create-description);
- `candidates/<nn>/<name>/`, each candidate skill;
- `optimization.json`, the whole run: settings, split, every evaluation's per-case results and scores, each iteration's outcome and reason, the winner, the holdout, the stop reason and the usage. Its paths are relative to the record;
- `report.md`, the same as a page to read, with every description in full.

The optimizer has been tested offline with a scripted runtime and run once against a live model, on the release-notes example with `--repeats 1 --iterations 2`: 23 sessions, 7.59 premium requests. Neither candidate beat the original on dev, the first because it was worse there, and the holdout prompts never reached the proposer. That run is why `dev-perfect` exists: its original was already right in every dev trial. See [the SDK compatibility report](sdk-compatibility.md#14-m3-the-optimizer-and-the-improvement-loop-against-the-real-runtime).

## `skillforge analyze <run-dir>`

```text
skillforge analyze <run-dir> [--json]
```

Explains why cases of a benchmark's with-skill arm failed or could not be scored, and suggests what to do next. It reads only what the benchmark folder recorded, starts no model session and changes nothing, so it gives the same answer every time for the same folder. It works on any folder that `trigger test` or `eval run` wrote, finished or interrupted.

Each case that fell short gets one cause, the first of these that fits:

| Cause | When |
| --- | --- |
| `not-scored` | No trial of the case could be scored. |
| `nonactivation` | The skill was not used in any failing trial. For a trigger case, the skill should have been used and was not. |
| `false-activation` | A trigger case used the skill although it should not have. |
| `permission-tool` | Every failing trial was refused a command, network or MCP request, or had a tool call fail, where the passing trials had none. Refused reads do not count, because they are common and harmless. |
| `flaky` | The case both passed and failed with the skill in use. |
| `suspect-evaluator` | A check failed in every scored trial of both arms, so the check itself may be wrong. Needs a baseline arm. |
| `needs-judgement` | Anything else: the fault lies in what the skill says, or in the case. |

For each case the output gives the cause, a one-line explanation, the prompt, up to two messages of each failed check, and the folder that holds its trials. The skill snapshot in the benchmark is also validated, and files that `SKILL.md` mentions but the skill does not have are listed. The suggestions then name a command: `optimize description` for activation problems, `improve` for the causes a change to the instructions can fix (`needs-judgement`, `flaky` and `permission-tool`), reviewing the checks for `suspect-evaluator`, and running again for `not-scored`.

`--json` prints the analysis: `{ schemaVersion: 1, benchmarkId, benchmarkKind, skill, activationMode, baselineArm, cases, passing, findings, counts, skillFindings, suggestions, notes }`. Each finding has `caseId`, `kind`, `prompt`, `shouldInvoke`, `cause`, `explanation`, `trials`, `scored`, `passed`, `failedChecks` and `evidence`, the failing or unscored trials with their failed checks and refused requests.

Exit codes: 0 the analysis was printed, whatever it found; 2 usage error; 3 the folder is missing or is not a benchmark; 6 the folder holds a link where a file belongs.

## `skillforge improve <skill-folder> --out <folder>`

```text
skillforge improve <skill-folder> --out <folder> [--suite <file>] [--iterations <n>]
                [--repeats <n>] [--max-repairs <n>] [--context <file>]... [--feedback <file>]
                [--max-runs <n>] [--model <id>] [--timeout <seconds>]
                [--session-timeout <seconds>] [--concurrency <n>] [--record <dir>]
                [--sandbox-root <dir>] [--taste-judge <ai|human>] [--certainty <file>]
                [--anchor-count <n>] [--min-held-aside <n>] [--min-lower-bound <x>]
                [--resume <record>] [--dry-run] [--json]
```

Revises a skill's instructions from the failures of its own evaluation suite, and keeps a revision only when it measurably does better. The description is never changed: that is the job of [`optimize description`](#skillforge-optimize-description-skill-folder---out-folder). The skill folder is never changed either: the winner goes to `--out`. Review it with [`diff`](#skillforge-diff-before-after), then write it back with [`apply`](#skillforge-apply-candidate---to-skilldir).

What happens, in order:

1. **Checks.** These all run before any session starts, and `--dry-run` stops after them.
   - The skill is valid. Without `evals/`, it fits the session's workspace, under the same limits as [`edit`](#skillforge-edit-skill-folder-what-to-change).
   - The suite has at least one execution case. A suite with trigger cases only is refused, because it has no failures to learn from.
   - `--out` ends in the skill's name, does not exist yet or is empty, and is outside the skill. The record and sandbox folders are outside the skill.
   - The `--context` files can be read, within their limits.
   - The `--feedback` file, if given, is a review of this skill (see [Using a review](#using-a-review)).
   - The worst case fits `--max-runs`: one evaluation of the original; `--iterations` times up to 1 + `--max-repairs` improvement sessions and an evaluation; and the trigger trials, once for the original and once for the winner. An evaluation is the trials of every execution case, plus up to one grading session for each trial of a case with [rubric criteria](#rubric-criteria). When it does not fit, the message gives the breakdown and the `--max-runs` value that would allow it.
2. **The original.** The skill is copied into the record (`source/<name>/`), and everything after this works from that copy. It is run on every execution case, with the skill offered as in `eval run` and no baseline arm. If an execution case cannot be scored, because none of its trials could be, no revision could be compared with it: the run stops there and exits 5.
3. **Iterations.** Before each iteration, the best version so far is analyzed as [`analyze`](#skillforge-analyze-run-dir) would. The failing execution cases whose cause is `needs-judgement`, `flaky` or `permission-tool` are shown to an improvement session, at most 20 cases and 3 failed trials of each. For each trial, the session sees the case's prompt, the checks that failed with their messages, any refused requests, and the agent's final answer. It never sees a passing case, a passing check, a trigger case, the files a trial wrote, or the suite, except what a `--feedback` review shows it. The session is isolated like an `edit` session, is offered no skill, and works on a copy of the best version without `evals/`. It revises the skill with file tools, and writes `improvement.json`: `{ "diagnosis": [{ "caseId", "cause", "explanation" }], "changes": [{ "file", "change", "cases" }] }`. The cause is one of `incorrect-instruction`, `ambiguous-output-contract`, `missing-helper`, `missing-resource`, `invalid-evaluator` or `other`. With [taste checks](#improving-a-skill-with-taste-checks), failures whose analysis cause is `style-disagreement` are shown too.
4. **Checking a revision.** An attempt that changes the description, or that does not pass validation, cannot be used, and a repair session is asked for, up to `--max-repairs`. As in `edit`, every error is repaired, but only the warnings the revision brought in. An `improvement.json` that is missing, malformed, or does not diagnose exactly the cases shown, is also sent for repair, but does not make the attempt unusable. Nothing in `improvement.json` decides anything: it is kept in the record as the session's own account. The revision is the session's skill with `evals/` copied back unchanged. An iteration whose session changed nothing, or left no usable attempt, ends without an evaluation.
5. **Promotion.** The revision is run on the same execution cases. It becomes the best so far when every case was scored, a strictly higher share of its scored trials passed every check, and no case that the best version passed in every trial now fails in every trial. A tie keeps the best so far.
6. **Stopping.** Before each iteration the loop stops when the best passes every check in every trial (`perfect`), when no failure left is one a change to the instructions could fix (`nothing-to-fix`), after 2 iterations in a row without a promotion (`patience`), or when `--iterations` are spent (`iterations`). `nothing-to-fix` means every failure left is a `nonactivation`: the skill was not used, which a better description, not new instructions, would fix.
7. **The trigger check.** If a revision was promoted and the suite has trigger cases, the original and the winner are both run on them. The winner is placed at `--out` only if its trigger accuracy did not fall, and it was not used more often on the cases that should not use the skill. If the suite has no trigger cases, the winner is placed with a warning that this was not checked.

Without taste checks there is no holdout: the gain is measured on the very cases the improvement sessions were shown, so it says nothing about cases they never saw. Read the diff before you apply it, and add new cases to the suite to find out how far the change carries. A run that is cancelled or fails writes its record but skips the trigger check and places nothing, whatever it promoted. When a winner is not placed, the output names the folder in the record that holds it.


The output gives the stop reason, the share of trials passed by the original and each evaluated revision, one line per iteration with its outcome and reason, the trigger check, where the winner was placed, the sessions and premium requests used, and the next steps (`diff` and an `apply` preview). Progress goes to stderr: the record folder, a line as each evaluation starts, the trials as they finish, and a line as each iteration starts and ends.

| Option | Meaning |
| --- | --- |
| `--out <folder>` | Where the winner goes. Its last part must be the skill's name. Required. |
| `--suite <file>` | The suite. Default `<skill-folder>/evals/evals.json`. |
| `--iterations <n>` | The most revisions to try, 1 to 5. Default 2. |
| `--repeats <n>` | Trials of each case in every evaluation, 1 to 100. Default 3. |
| `--max-repairs <n>` | Repair sessions that may follow each revision, 0 to 5. Default 2. |
| `--context <file>` | Notes for every improvement session, such as what the skill is for or a style guide. UTF-8 text, at most 100 KiB each and 200 KiB in all. Repeat it for up to 8 files. |
| `--feedback <file>` | A `feedback.json` saved from a benchmark's `review.html`, shown to every improvement session. See [Using a review](#using-a-review). |
| `--max-runs <n>` | Refuse a plan that may start more than n model sessions in all. Default 60. |
| `--model <id>` | The model for the trials, the grading and the improvement sessions. Default `claude-haiku-4.5`. |
| `--timeout <seconds>` | The longest one trial may take. Default 180. |
| `--session-timeout <seconds>` | The longest one improvement session may take. Default 300. |
| `--concurrency <n>` | Trials to run at once. Default 1, at most 8. |
| `--record <dir>` | Where the record is kept. Default `./.skillforge/improve`. |
| `--sandbox-root <dir>` | Where each session's temporary workspace is made. Default `<temp>/skillforge`. |
| `--taste-judge <ai\|human>` | Required when the suite has taste checks, refused otherwise. See [Improving a skill with taste checks](#improving-a-skill-with-taste-checks). |
| `--certainty <file>` | Required with `--taste-judge ai`: the `certainty.json` that [`eval certainty`](#skillforge-eval-certainty-skilldir) wrote, to check the judge against. |
| `--anchor-count <n>` | With `--taste-judge ai`: as for [`eval certainty`](#skillforge-eval-certainty-skilldir). Default 2. |
| `--min-held-aside <n>`, `--min-lower-bound <x>` | With `--taste-judge ai`: raise the certainty bar. It never goes below 20 and 0.8. |
| `--resume <record>` | With `--taste-judge human`: continue a run that paused for verdicts. Give the same skill, suite and options. |
| `--dry-run` | Check everything, show the cases, the stop rules and the most sessions, and exit. No session starts and no sign-in is needed. |
| `--json` | Print the result as JSON on stdout. Progress still goes to stderr. |
| `-h`, `--help` | Show the help. |

With 2 execution cases and 2 trigger cases, at `--repeats 1` and the other defaults, the worst case is 2 + 2 × (3 + 2) + 2 × 2 = 16 sessions. At `--repeats 3` it is 6 + 2 × (3 + 6) + 2 × 6 = 36.

Exit codes: 0 the loop finished, whether or not it found a better version; 1 the SDK reported an error; 2 usage error; 3 the skill or the suite is invalid; 4 this machine cannot run sessions (see `doctor`); 5 cancelled, or the original could not be scored on every execution case; 6 refused by a safety policy (for example an `--out` that already has files).

`--json` prints `{ schemaVersion: 1, command: "improve", exitCode, name, source, out, record, files: { json, markdown }, notes, warnings, improvement }`. `out` is `null` when nothing was placed. `improvement` is the record's `improve.json`. With `--dry-run` it prints the plan instead: `{ schemaVersion: 1, command, dryRun: true, name, source, out, description, suite: { id, file }, cases: { execution, trigger }, model, repeats, iterations, maxRepairs, patience, evaluationTrials, graderSessions, evaluationSessions, triggerTrials, maxSessions, maxRuns, concurrency, timeoutMs, sessionTimeoutMs, contextFiles, review, seed: { files, bytes }, carried, record, sandboxRoot }`. `review` is `null` without `--feedback`.

The record is a folder `<yyyymmdd>-<hhmmss>-improve-<name>-<suffix>` under `--record`, printed on stderr. It holds:

- `source/<name>/`, the skill as it was;
- `benchmarks/00-original`, `benchmarks/<nn>-candidate`, `benchmarks/trigger-original` and `benchmarks/trigger-winner`, each an ordinary benchmark folder that [`report`](#skillforge-report-run-dir) and [`analyze`](#skillforge-analyze-run-dir) can read;
- `seeds/<nn>/<name>/`, the copy each improvement session started from, without `evals/`;
- `sessions/<nn>/`, each iteration's improvement sessions, laid out as for [`create`](#skillforge-create-description);
- `candidates/<nn>/<name>/`, each revision, with `evals/` copied back;
- `improve.json`, the whole run: settings, cases, every evaluation's per-case results, each iteration's shown and omitted cases, files changed, outcome and reason, the session's own account, the winner and whether it was offered, the trigger check, the stop reason and the usage. Its paths are relative to the record;
- `report.md`, the same as a page to read.

With taste checks it also holds `holdout/00-original` and `holdout/<nn>-candidate`, the held-aside evaluations, and, for a run that paused, `pause-<nn>.json` files. No session can read any of the record.

### Improving a skill with taste checks

When the suite has [taste checks](#taste-checks), pass `--taste-judge ai` or `--taste-judge human`. What changes:

- **Held-aside cases.** A quarter of the execution cases (at least one, and always leaving one) are held aside, chosen by a fixed seed from the suite id. Every version is evaluated on the training cases as before, and separately on the held-aside cases. No improvement session ever sees a held-aside case: not its task, answers, checks, verdicts or notes. `--feedback` entries for them are dropped and counted, and a warning is given when `--context` or the feedback names one. A suite with fewer than two execution cases is refused.
- **What a session sees.** Failing training cases, with `style-disagreement` failures included, the person's note on each failed answer, and the style note. A failed taste check reads only "The answer is not the style wanted." Saved examples, including the held-aside examples of a certainty check, are never shown.
- **Promotion.** On top of the usual rule, a candidate is promoted only when none of its taste outcomes is pending or unverified, no answer that was liked for the best version is now `not-me`, its held-aside pass share is not lower than the best version's, and no liked held-aside answer regresses.
- **Copy check.** Each revision is scanned for passages copied from your saved examples. A hit, or a scan that could not finish, is a warning in the record and the report; it never blocks.
- **`--taste-judge ai`.** Before every judged evaluation and every promotion, the judge's [certainty check](#skillforge-eval-certainty-skilldir) is checked against the examples and style note in the record's copy of the skill (copied when the run started), the model and the prompt, with a bar of at least 20 held-aside examples and a lower bound of 0.8. Anything but `current` stops the run as `judge-not-verified` (exit 5); nothing is promoted.
- **`--taste-judge human`.** No AI judge is ever used. When an evaluation needs verdicts, the run finishes the sessions it can, writes `pause-<nn>.json` and stops as `awaiting-review` (exit 0). The output lists each benchmark's `review.html` and the commands `skillforge review load <run> --from <verdicts.json>` and `skillforge report <run>`. Load your verdicts, then run the same command with `--resume <record>`. The resume checks that the suite, the skill, the candidates, the settings, the examples, the style note, the notes, the held-aside split, and every finished benchmark and session are unchanged, and refuses otherwise. It never runs a finished session again. Expect a pause for the original and for each candidate.

The plan and `--max-runs` count the held-aside evaluations and, with `ai`, a judge session per taste trial; on resume, the sessions already used count too. With `--json`, the result adds `tasteJudge`, `holdout: { seed, train, holdout }` and, when paused, `pause: { file, resume, awaiting: [{ runDir, review, pending, commands }] }`; the dry run adds `tasteJudge`, `tasteSessions`, `holdout`, `reviewDropped` and, with `--resume`, `resume: { dir, pause, sessionsUsed, remainingRuns }`. `improve.json` adds `original.holdout`, each iteration's `holdout`, `guards` (the taste rules that blocked it) and `copyGuard`, and `taste: { judge, holdout, reviewDropped, examples }`. Without taste checks none of these fields appear.

The improvement loop has been tested offline with a scripted runtime and run once against a live model, on a copy of the release-notes example with a defect seeded by hand: 27 sessions, 8.91 premium requests. One improvement session took it from 0 of 3 to 3 of 3, with the trigger accuracy unchanged. It has not yet been tried on a defect nobody planted. See [the SDK compatibility report](sdk-compatibility.md#14-m3-the-optimizer-and-the-improvement-loop-against-the-real-runtime).

### Using a review

`--feedback <file>` takes a `feedback.json` saved from a benchmark's [review page](#the-review-page) and shows it to every improvement session. For each execution case of the suite that the review gives a decision or a comment, the session sees the task (its prompt, up to 4,000 characters), the decision and the comment. It also sees the overall decision and comment, and the names of the cases left unreviewed, with the note that this says nothing either way. A case marked `unreviewed` is never taken as approval.

- The review must be of a skill with the same name, or it is a usage error. So is a file that is not a valid review, is larger than 1 MiB, or has no decision and no comment, neither overall nor on any execution case of the suite. A review that comes to more than 100,000 characters in the prompt is refused: shorten its comments.
- A review of a benchmark that ran a different version of the skill is used with a warning, since what it says may concern text that has changed.
- Cases it reviews that are not execution cases of the suite (trigger cases, or cases the suite no longer has) are left out with a warning. The sessions revise what the skill does, not when it is used.
- The review never decides anything: promotion still depends only on the checks. When the review asks for work but the loop stops before trying a revision (every check already passes, or no failure is one a change could fix), the output says so. Add checks to the suite for what the review asks for, then run `improve` again.

`improve.json` records the review as `review: { file, sha256, benchmarkId, exportedAt, status, sameVersion, overall, cases: { needsWork, good, unreviewed }, leftOut }`, with the file's name but not its folder, and `report.md` lists it. The review is tested offline with a scripted runtime. A review exported from the page of a real benchmark was read correctly by `improve --feedback --dry-run`, but no live run has used one yet ([§15.3](sdk-compatibility.md#153-the-review-page-a-review-and-a-comparison-on-real-records)).

## `skillforge compare <before-run> <after-run>`

```text
skillforge compare <before-run> <after-run> [--out <dir>] [--open] [--json]
```

Compares two benchmark folders of the same kind: two `eval run` benchmarks, or two `trigger test` benchmarks. Usually they are the same suite run before and after a change to the skill, for example the original and the winner of `improve`, or a skill before and after `apply`. It starts no model session and changes neither folder. Each folder is read as [`report`](#skillforge-report-run-dir) reads it, from the recorded trials, so an incomplete run can be compared too.

**Which cases are compared.** Cases are matched by id. A case is compared only when it is the same task in both runs: the same kind, prompt, fixture path, expected files and checks (for a trigger case, the same `shouldInvoke`), and the same fixture files, by their recorded hashes. Its description and tags only label it, so they may differ. Each case is listed with one of these outcomes, from its with-skill trials:

| Outcome | Meaning |
| --- | --- |
| `better`, `worse`, `same` | The after run's share of passed trials (as-expected trials, for a trigger case) is higher, lower or the same. |
| `unscored` | One of the runs has no scored trial of the case. |
| `task-changed` | Both runs have the case, but it is a different task in each, with the reason. Not compared. |
| `removed`, `added` | Only the before run, or only the after run, has the case. Not compared. |

The totals count only the shared cases scored in both runs. A case that passed in every scored trial before and in none after is listed as broken, and the reverse as fixed. No difference is called significant, and nothing is folded into one score.

**Taste.** Both runs are read with their current saved verdicts and verified AI evidence, so after `review load` the comparison reflects the new decisions. Taste is compared only when both runs used the same judge: both human review, or the same AI model, judge prompt and examples. Otherwise `DIFFERENT_TASTE_JUDGE` (warning) withholds it and names the shared cases with a taste check, whose execution changes may come from the judge change alone; a change between human review and an AI judge is a change of judge, never a regression. Each shared case with a taste check is classified from its with-skill outputs grouped by label, not matched by trial number, by the share of approved outputs; see [evaluation-methodology.md](evaluation-methodology.md#taste-in-reports-and-comparisons). `TASTE_REGRESSION` (warning) names the cases where a smaller share of outputs is approved than before, and `TASTE_UNKNOWN` (note) the cases that cannot be classified, and why (pending, unverified, missing or invalid). Each run's judge and certainty state is shown beside the results. With an AI judge the cost rows add `taste judge` and `total`.

**What it prints**, in this order:

1. **Read this first**: what limits the comparison. `SAME_BENCHMARK` (one folder is a copy of the other), `DIFFERENT_SKILL`, `AFTER_STARTED_FIRST` (the folders may be in the wrong order), `DIFFERENT_SUITE`, `TASKS_CHANGED`, `NO_SHARED_CASES`, `UNSCORED_CASES`, `DIFFERENT_MODEL`, `DIFFERENT_ACTIVATION`, `DIFFERENT_TRIGGER_RULE` (one trigger test counted the skill loaded at any point, the other only the model's first tool call), `DIFFERENT_BASELINE` (the lifts are then not compared), `INCOMPLETE` and `LOW_REPEATS` (fewer than 3 repeats) are warnings. `SAME_SKILL` (both runs tested the same skill files, so any difference is run-to-run variation), `CASES_ADDED_OR_REMOVED`, `DIFFERENT_REPEATS` (counts are then compared as shares) and `DIFFERENT_RUNTIME` are notes.
2. **The two runs**: for each, the benchmark id, start time, folder, status, skill, suite, model, activation, repeats, arms, runtime versions and premium requests, and the run's own warnings.
3. **What changed in the skill**: whether the descriptions differ, and the files added, removed and modified between the two tested copies, read from each benchmark's own snapshot. A change under `evals/` is listed but marked, since the model never sees it; `SAME_SKILL` ignores it.
4. **Results**, each figure before and after with the difference. For an evaluation: each arm's pass rate, mean score, time, tokens and premium requests, the lift over the baseline, and then the shared cases. For a trigger test: precision, recall, specificity and F1, the confusion matrices, and how often the skill was used on the shared cases that should not use it.
5. **Six separate questions**, answered for each run side by side, the premium requests, and the statistics note.

Running the same version twice is the way to see how far two runs differ by chance.

| Option | Meaning |
| --- | --- |
| `--out <dir>` | Also write `compare.json`, `compare.md` and `compare.html` into `<dir>`. It must not exist yet, or be empty, and must be outside both benchmarks' recorded trials and snapshots. |
| `--open` | Open `compare.html` in the default browser. Needs `--out`. A failure to open is a warning. |
| `--json` | Print the comparison as JSON. |
| `-h`, `--help` | Show the help. |

`compare.html` is a self-contained page, like `review.html` but without a script. Its Content Security Policy allows none.

`compare` is tested offline. It was also run on the two benchmarks of the live `improve` run, and its page was opened in the VS Code integrated browser ([§15.3](sdk-compatibility.md#153-the-review-page-a-review-and-a-comparison-on-real-records)).

Exit codes: 0 compared; 1 writing the files failed (what was written is removed); 2 usage error (not two folders, the same folder twice, a trigger test and an evaluation, `--open` without `--out`, or an `--out` that is a file); 3 a folder is missing or is not a benchmark; 6 refused, because the `--out` folder is not empty or lies inside a benchmark's recorded trials or snapshots.

`--json` prints `{ schemaVersion: 1, kind, generatedAt, before, after, caveats, skill, axes, execution, trigger, cost, statisticsNote, outputFiles }`. `before` and `after` describe each run: `runDir`, `benchmarkId`, `startedAt`, `status`, `progress`, `skill`, `suite`, `model`, `activationMode`, `repeats`, `arms`, `runtime`, `tool` and its own `caveats`. Each caveat has `code`, `severity` (`info` or `warning`) and `message`. `skill` holds `sameFiles`, `name`, `description: { before, after, changed }`, `files` (counts and each change, or `null`) and `filesProblem`. Exactly one of `execution` and `trigger` is set. Each holds `cases`, each with `caseId`, `prompt`, `shouldInvoke`, `before`, `after` (`{ scored, passed }`, or `null` when the run does not have the case), `change` and `taskChange`, and `shared: { cases, scoredInBoth, before, after, direction, better, worse, same, unscored, broken, fixed }`. Each figure that changes is `{ before, after, delta }`. When either run has taste checks, a `taste` object holds `before` and `after` (`{ mode, model, certainty, totals }`, or `null`), `withheld` (the reason, or `null`) and `cases`, each with `caseId`, `checkId`, `before`, `after` (taste counts), `change` (`regression`, `better`, `same` or `unknown`) and `unknownBecause`; it is absent otherwise. `cost.tasteJudge` and `cost.total` appear only when a run has an AI taste judge. `outputFiles` is `{ json, markdown, html }` with `--out`, otherwise `null`. `compare.json` holds the same document without `outputFiles`.

## Working on an existing skill

Six commands bring an existing skill under skillforge and change it without risking the original. Only `edit` starts model sessions. None of them changes the folder you start from, except `apply --apply`, which archives that folder as a snapshot first.

```powershell
skillforge edit skills\push-and-merge "In Step 6, if the push to main is rejected, stop and tell the user." --out ..\candidates\push-and-merge
skillforge diff skills\push-and-merge ..\candidates\push-and-merge
skillforge apply ..\candidates\push-and-merge --to skills\push-and-merge           # a preview; writes nothing
skillforge apply ..\candidates\push-and-merge --to skills\push-and-merge --apply   # archives, then replaces
```

To change a skill by hand instead, `import` it to a working copy, edit that copy, and `apply` it back the same way. Before you apply, use `trigger test <copy> --baseline <original>` to compare activation or `eval run <copy> --baseline <original>` to compare outputs ([Comparing with an earlier version](#comparing-with-an-earlier-version)).

Rules they share:

- A skill's folder is its name, so a copy made by `import` or `edit`, and both folders given to `apply`, must end in the skill's name.
- A link (symlink or junction) inside a skill folder is refused with exit 6, as everywhere else in the tool.
- `evals/` is the tool's side of a skill. Snapshots, `diff` and `apply` include it. `edit` keeps it from the model and copies it into the result unchanged.
- Snapshots go to `./.skillforge/snapshots` unless `--store <dir>` says otherwise. That folder is git-ignored. See [Snapshots](#skillforge-snapshot-create-skilldir-and-skillforge-snapshot-list-name).

## `skillforge import <source>`

```text
skillforge import <source> --out <folder> [--store <dir>] [--note <text>] [--dry-run] [--json]
```

Archives a snapshot of `<source>` (reason `import`), then copies that snapshot to `--out` as a working copy to edit, test and evaluate. The source is never changed. Your changes reach it only through `skillforge apply <copy> --to <source> --apply`.

- `<source>` must be a skill folder: its last part is a skill name and it has a `SKILL.md`. A file is a usage error, because `import` does not read archives. To install a package or a zip of a skill, use [`install`](#skillforge-install-source); to work on one, install it with `--target` into a scratch folder and import that.
- The last part of `--out` must be the source's name. `--out` must not exist yet, or must be empty. It must not be inside the source, and it and the snapshot store must not be inside each other.
- A skill that fails validation is imported anyway, so that you can fix the copy, and the command exits 3.
- When the store already holds an intact snapshot with the same content, it is reused and no new one is made.

| Option | Meaning |
| --- | --- |
| `--out <folder>` | Where the working copy goes. Required. |
| `--store <dir>` | Where the snapshot is kept. Default `./.skillforge/snapshots`. |
| `--note <text>` | A note kept with the snapshot, at most 200 characters on one line. |
| `--dry-run` | Check the source and the places, show the plan and write nothing. |
| `--json` | Print the result as JSON. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 imported; 2 usage error; 3 the source does not exist or is not a skill folder, or the copy was made but is not a valid skill; 6 refused by a safety policy (a link in the source, or an `--out` that already has files).

`--json` prints `{ schemaVersion: 1, command: "import", exitCode, imported: true, name, source, out, files, bytes, treeSha256, snapshot: { id, created, dir, skillDir }, validation }`. With `--dry-run` it prints `{ schemaVersion: 1, command: "import", dryRun: true, name, source, out, store, validation: { ok, counts } }`.

## `skillforge edit <skill-folder> "<what to change>"`

```text
skillforge edit <skill-folder> "<what to change>" --out <folder> [--context <file>]...
                [--examples <file>]
                [--model <id>] [--timeout <seconds>] [--max-repairs <n>] [--record <dir>]
                [--sandbox-root <dir>] [--dry-run] [--json]
```

Asks a model to make a change to an existing skill, checks the result with the same validator as [`validate`](#skillforge-validate-skilldir), and asks for repairs until it passes. The skill folder is never changed: the edited copy goes to `--out`. Review it with [`diff`](#skillforge-diff-before-after), then write it back with [`apply`](#skillforge-apply-candidate---to-skilldir).

What happens, in order:

1. **Checks.** These all run before any session starts, and `--dry-run` stops after them.
   - The change is not empty and has at most 16,000 characters.
   - `--out` ends in the skill's name, does not exist yet or is empty, and is outside the skill.
   - The record and sandbox folders are outside both the skill and `--out`.
   - Leaving out `evals/`, the skill has at most 400 files and 40 MiB, no file over 10 MiB, and no links. A larger skill would not fit what a session's workspace hands back, so it is refused (exit 6) rather than paid for.
2. **Copy.** The skill is copied into the record (`source/<name>/`), and everything after this works from that copy. The stored examples' raw hash must still match preflight; a change, addition or removal stops the edit before authoring, rather than mixing guidance with a different carried store. A copy without `evals/` (`seed/<name>/`) becomes the model's workspace. The model never sees the evaluation suite, so it cannot rewrite the tests that judge its change.
3. **Edit.** One session gets the change, the `--context` files and the skill. It edits the files in place with the runtime's file tools. It also writes `changes.md`, its account of what it changed and why. The tools cannot delete or rename a file, so the model is asked to list any such change there for you to make.
4. **Check and repair.** Each attempt goes through the validator. Every error goes back to the model. The [repairable warnings](#skillforge-create-description) go back only when the edit brought them in. A warning counts as old when the skill had one with the same code and text before the edit, or, failing that, one with the same code, so a `BODY_LONG` whose length changed is still the old one. Each old warning covers at most one new one. Paths in the messages are compared as the model sees them. The skill's old warnings are yours to decide on, and the model is not asked to fix them.
5. **Choose.** The rule is the same as for `create`. If every attempt still has an error, nothing is written and the command exits 3.
6. **Compose and place.** The chosen attempt's files and the source's `evals/` (its own bytes) form the candidate, which the record keeps in `candidate/<name>/`. skillforge compares the candidate with the source. If any `evals/` file differs, which would be a bug, it stops with exit 1 and writes nothing. Otherwise the candidate is placed at `--out` the way `create` places a skill.

The output shows what changed: the summary, a line per file and up to 400 lines of unified diff. Then come up to 30 lines of the model's `changes.md`, the notes, and the next steps (`diff`, `validate`, and an `apply` preview). The notes say so when:

- `evals/` was carried over. Check that its cases still fit the edited skill.
- the model changed nothing, so the copy is the same as the source.
- the source changed, or could not be read, while the model was working. The copy was made from the source as it was at the start, which the record keeps.
- the model wrote files outside `<name>/` other than `changes.md`. They are left out.

Limits: the model cannot delete or rename files. Empty folders in the source are not carried into the copy. A session is isolated like a [`create`](#skillforge-create-description) session, and the change, the `--context` files and the model's output are untrusted text. Read the diff before you apply it.

By default, `edit` uses the source's `evals/examples.json` as style guidance. **`--examples <file>` replaces, never merges, that guidance for this edit only.** An override with `examples: []` removes all stored examples from the prompt; only the override's style note, if any, remains. The source store and the store carried into the result keep their exact original bytes, including formatting; an override is never saved there. A missing store means no automatic guidance. An invalid stored store fails closed even with an override, because it would otherwise be carried into the result. The [authoring budgets and copy warnings](#examples-in-authoring) apply to the selected guidance. Subsequent changes to the live source do not change the snapshot, guidance or carried bytes; the existing source-change note tells you to compare before applying.

| Option | Meaning |
| --- | --- |
| `--out <folder>` | Where the edited copy goes. Its last part must be the skill's name. Required. |
| `--examples <file>` | Replace automatic stored-examples guidance for this edit only. Uses the source skill's name. An empty list clears stored examples from the prompt; neither the original nor copied store is changed. |
| `--context <file>` | Background for the model, as for `create`: UTF-8 text, at most 100 KiB per file, 200 KiB in all and 8 files. |
| `--model <id>` | The model. Default `claude-haiku-4.5`. |
| `--timeout <seconds>` | The longest one session may take. Default 300. |
| `--max-repairs <n>` | Repair sessions that may follow the edit, 0 to 5. Default 2. |
| `--record <dir>` | Where the record is kept, with a copy of the skill as it was. Default `./.skillforge/authoring`. |
| `--sandbox-root <dir>` | Where each session's temporary workspace is made. Default `<temp>/skillforge`. |
| `--dry-run` | Check the skill and the places, show the plan (what the model would see, how many files are carried over, the most sessions it could start) and exit. No session starts and no sign-in is needed. |
| `--json` | Print the result as JSON on stdout. Progress still goes to stderr. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 edited; 1 the SDK reported an error, or the candidate differed from the source in `evals/`; 2 usage error; 3 the skill does not exist or is not a skill folder, or no attempt passed the validation (nothing was written); 4 this machine cannot run sessions (see `doctor`); 5 a session timed out, was cancelled, or could not be used because it was not isolated; 6 refused by a safety policy (an `--out` that already has files, a link in the skill, or a skill too large for the workspace).

`--json` prints `{ schemaVersion: 1, command: "edit", exitCode, name, source, out, files, bytes, treeSha256, validation, chosenAttempt, attempts, changes, diff, carried, notes, warnings, usage, record }`. `changes` is the text of `changes.md`, or `null` when the model wrote none. `diff` has the same shape as in [`diff --json`](#skillforge-diff-before-after), with `before` set to the skill folder and `after` to `--out`. `carried` lists the `evals/` files copied over. With `--dry-run` it prints the plan instead: `dryRun: true`, `seed: { files, bytes }` (what the model sees), `carried` (a count), `maxSessions` and `validation`.

The record is a folder `<yyyymmdd>-<hhmmss>-edit-<name>-<suffix>` under `--record`, printed on stderr. It holds `source/<name>/` (the skill as it was, `evals/` included), `seed/<name>/` (what the model was given), `attempts/<n>/` (each attempt's `<name>/` and `changes.md`), `candidate/<name>/` (what was placed at `--out`) and `sessions/<nn>-edit` and `<nn>-repair`, laid out as for [`create`](#skillforge-create-description). It therefore holds up to three copies of the skill.

In the one recorded run with `claude-haiku-4.5`, on a scratch copy of a one-file skill and a one-sentence change to one step, the first attempt passed. It took 13.4 seconds, 1 session and 0.33 premium requests, and added 2 lines in that step. The skill's existing `MODEL_INVOCATION_DISABLED` warning was kept, and no repair was asked for. The model used `view` twice, `edit` on `SKILL.md` and `create` for `changes.md`, and the permission policy approved each call. One run says nothing about how often it works.

## `skillforge diff <before> <after>`

```text
skillforge diff <before> <after> [--stat] [--max-lines <n>] [--json]
```

Compares two folders file by file, `evals/` included, and writes nothing. Files are matched by path and compared by SHA-256. A file that is UTF-8 text on both sides, with no NUL byte and at most 256 KiB, is also compared line by line and shown as a unified diff with 3 lines of context. Other files are named as binary or too large. So is a change too big to compare: more than 4 million line pairs once the lines shared at the start and end are set aside.

- Notes cover what the line view hides: a change of line endings (LF, CRLF or mixed), a final newline or a byte-order mark added or removed.
- Files under `evals/` are marked `(evals: never shown to the model)`.
- Control characters from the files are shown as visible escapes, and a line is cut at 500 characters.

| Option | Meaning |
| --- | --- |
| `--stat` | List the changed files only, without the line-by-line diff. |
| `--max-lines <n>` | Lines of the unified diff to print. Default 400. The output says how many it left out. |
| `--json` | Print the whole comparison as JSON. `--max-lines` does not apply. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 compared, whether or not anything differs (unlike `git diff --exit-code`; read `identical` from `--json` instead); 2 usage error; 3 a folder does not exist; 6 a folder holds a link.

`--json` prints `{ schemaVersion: 1, command: "diff", before, after, identical, counts: { added, removed, modified, unchanged }, changes }`. Each change has `path`, `status` (`added`, `removed` or `modified`), `toolSide` (under `evals/`), `before` and `after` (`{ sha256, bytes }`, or `null` for a side that does not exist) and `content`. `content` is `{ kind: "text", added, removed, notes, hunks: [{ header, lines }] }`, `{ kind: "binary" }` or `{ kind: "too-large" }`. In JSON the lines are kept exactly as they are in the files.

## `skillforge apply <candidate> --to <skilldir>`

```text
skillforge apply <candidate> --to <skilldir> [--apply] [--allow-invalid] [--store <dir>]
                 [--max-lines <n>] [--json]
```

Replaces a skill folder with a candidate: a working copy from `import`, the output of `edit`, or the copy inside a snapshot you want back. Without `--apply` it only previews. It validates the candidate, prints the diff from `--to` to the candidate and the command that would write it, and writes nothing.

With `--apply`:

1. `--to` is archived as a snapshot (reason `before-apply`). An intact snapshot with the same content is reused.
2. `--to` is hashed again. If it changed while it was being archived, nothing is applied (exit 4).
3. The candidate is swapped in whole. It is copied to a hidden folder beside `--to` (`.<name>.skillforge-new-<hex>`) and checked against its hash. `--to` is then renamed aside (`.<name>.skillforge-old-<hex>`), the copy is renamed into its place, and the old folder is deleted. If a step fails, the original is renamed back. If even that fails, the error names the hidden folder that holds the original. Those hidden folders exist only during the swap, but a process killed in the middle of it can leave one behind.
4. `--to` is hashed once more and compared with the candidate. The command then prints the one that undoes the change: `skillforge apply <snapshot copy> --to <skilldir> --apply`.

Every file is replaced, `evals/` included: a file the candidate does not have is removed. That is why the archive comes first.

It refuses, writing nothing:

- the same folder twice, folders inside each other, or two folders whose last parts differ (exit 2);
- a `--to` with no `SKILL.md`, which is not a skill to replace (exit 6). To start a skill from a copy, use `import`;
- a store inside `--to`, or a `--to` inside the store, because a snapshot is never changed (exit 6);
- a candidate inside a snapshot whose files no longer match its manifest (exit 3);
- a candidate that fails validation, unless `--allow-invalid` is given (exit 3). This applies to the preview too.

A candidate that is the same as `--to` prints `Nothing to apply`, archives nothing and exits 0.

| Option | Meaning |
| --- | --- |
| `--to <skilldir>` | The skill folder to replace. Required. |
| `--apply` | Write the change. Without it, nothing is written. |
| `--allow-invalid` | Accept a candidate that fails validation. |
| `--store <dir>` | Where `--to` is archived. Default `./.skillforge/snapshots`. |
| `--max-lines <n>` | Lines of the diff to print. Default 400. |
| `--json` | Print the result as JSON. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 previewed, applied, or nothing to apply; 1 `--to` does not match the candidate after the swap (the undo command is in the message); 2 usage error; 3 the candidate is not valid or is a changed snapshot, or a folder does not exist; 4 `--to` changed while it was archived, or could not be replaced; 6 refused by a safety policy.

`--json` prints `{ schemaVersion: 1, command: "apply", exitCode, candidate, target, candidateSnapshot, validation, applied, identical, diff }`. After `--apply` it adds `snapshot: { id, created, dir, skillDir }` and `undo`. An invalid candidate that was refused has `refused: "invalid-candidate"` and no `diff`.

## `skillforge snapshot create <skilldir>` and `skillforge snapshot list [<name>]`

```text
skillforge snapshot create <skilldir> [--note <text>] [--store <dir>] [--json]
skillforge snapshot list [<name>] [--store <dir>] [--verify] [--json]
```

A snapshot is an archived copy of every file in a skill folder, `evals/` included. It is kept at `<store>/<name>/<id>/`, where `<id>` is `<yyyymmdd>-<hhmmss>-<first 8 hex digits of the tree hash>` in UTC. The folder holds the copy, `<name>/`, and `snapshot.json`, whose fields are:

- `schemaVersion`, `id`, `name`, `createdAt`, `reason` (`import`, `manual`, `before-apply` or `before-install`) and `note`;
- `source`, the absolute path the copy was taken from;
- `treeSha256`, the hash of every file, and `offeredSha256`, the hash without `evals/`, which is what a benchmark loads;
- `files`, the path, size and hash of each file, with `bytes` in all;
- `valid`, whether the skill passed validation when it was archived, and `tool`.

A snapshot is built in a hidden folder (`.<id>.partial-<hex>`) and checked against the hash taken before copying. Only then is it renamed into place, so it is complete or absent. A snapshot is never changed afterwards, and skillforge never deletes one: delete old ones by hand. `source` includes your user name, so read a manifest before you share a store.

`snapshot create` archives a folder (reason `manual`). When the folder is the same as an intact snapshot already in the store, it reuses that one, says so, and does not keep the new `--note`. The store and the skill folder must not be inside each other.

`snapshot list` lists the snapshots oldest first, for every skill or for `<name>`. Each line shows the id, reason, number of files, whether the skill was valid and the note. Entries in the store that cannot be read are listed as warnings. `--verify` re-hashes every copy and marks it `[ok] intact` or `[FAIL] changed`. A changed copy is never used again: `snapshot create` makes a new one instead, and `apply` refuses it.

Exit codes for `snapshot create`: 0 archived or already archived; 2 usage error; 3 not a skill folder; 4 the folder changed while it was being copied; 6 refused by a safety policy (a link in the folder, or the store inside it). For `snapshot list`: 0 listed; 2 usage error, for example a `<name>` that is not a skill name; 3, only with `--verify`, a copy no longer matches its manifest or an entry could not be read.

`snapshot create --json` prints `{ schemaVersion: 1, command: "snapshot create", created, dir, skillDir, manifest }`. `snapshot list --json` prints `{ schemaVersion: 1, command: "snapshot list", store, ok, snapshots, problems }`. Each snapshot is its manifest, with `files` as a count, plus `dir`, `skillDir` and `verified` (`{ ok, problem }`, or `null` without `--verify`). Each problem is `{ path, message }`.

## Sharing a skill

`package` makes a file to hand to someone else, and `install` puts a skill where Copilot finds it. Neither starts a model session.

```powershell
skillforge package skills\stock-level-report                                  # writes .skillforge\packages\stock-level-report-<hash>.zip
skillforge install .skillforge\packages\stock-level-report-1a2b3c4d.zip           # a preview; writes nothing
skillforge install .skillforge\packages\stock-level-report-1a2b3c4d.zip --apply   # installs into <project>\.github\skills
```

Both leave out the same files unless you keep them with `--include <path>` (relative to the skill's folder, repeatable):

| Left out | Why |
| --- | --- |
| `evals/` at the skill's root | Tests, fixtures, logs and labelled examples. |
| `.env` and `.env.*` (except `.env.example`, `.env.sample` and `.env.template`), `.git-credentials`, `.netrc`, `.npmrc`, `.pypirc`, `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, and `*.kdbx`, `*.key`, `*.p12`, `*.pem`, `*.pfx` | They commonly hold a secret. |
| `.git`, `.skillforge`, `.venv`, `__MACOSX`, `__pycache__`, `node_modules`, `.DS_Store`, `desktop.ini`, `Thumbs.db`, `*.pyc` | Generated or system clutter. |

Names are matched at any depth, ignoring the case of ASCII letters, and everything under a left-out folder is left out with it. Each left-out path is listed with its reason. These rules catch common names only: they do not read the files, so a secret in `SKILL.md` or a script is packaged. Read what is listed before you share a package. An `--include` that matches nothing left out is a usage error.

When `--include` keeps `evals/examples.json`, `package` and `install` print this warning to stderr in text mode, even in a preview or when installing from an archive:

```text
warning: evals/examples.json holds your labelled examples. They are private by default; including this file will share them.
```

With `--json`, the same message goes in a top-level `warnings` array of strings, without the `warning: ` prefix, and is not printed to stderr. The `warnings` field is omitted when empty.

## `skillforge package <skilldir>`

```text
skillforge package <skilldir> [--out <folder>] [--format zip|skill] [--include <path>]...
                   [--allow-invalid] [--dry-run] [--json]
```

Packs a skill's folder into a zip that [`install`](#skillforge-install-source) can install and any unzip tool can open. The zip holds the skill's folder, `<name>/` and everything in it, and beside it `skillforge-package.json`:

```json
{
  "schemaVersion": 1,
  "kind": "skillforge-package",
  "name": "stock-level-report",
  "description": "…",
  "treeSha256": "…",
  "files": [{ "path": "SKILL.md", "sha256": "…", "bytes": 2210 }],
  "leftOut": [{ "path": "evals", "kind": "folder", "reason": "evals" }],
  "validation": { "ok": true, "errors": 0, "warnings": 0 },
  "tool": { "name": "skillforge", "version": "0.1.0" }
}
```

The paths are relative to the skill's folder. The manifest holds no time and no absolute path, and the zip's entries are sorted and dated 1980-01-01, so the same files always make the same bytes. `--format skill` writes the folder only, without the manifest, in the layout of the `.skill` file Anthropic's packager makes.

- The files that are packaged are validated as a skill first, and an invalid skill is refused with exit 3 unless you pass `--allow-invalid`.
- A link anywhere in what is packaged is refused with exit 6. Two names that differ only in case, which Windows would treat as one file, are refused with exit 3.
- The package is named `<name>-<first 8 hex digits of its SHA-256>.zip` (or `.skill`) and written to `--out`. Beside it, `<file>.sha256` holds the whole hash in the format `sha256sum -c` reads. It is written to a temporary file, read back and checked against its manifest, then renamed into place. When the same file is already there, it is kept and reported as already packaged. A different file with that name is refused.
- `--out` must be outside the skill's folder.

| Option | Meaning |
| --- | --- |
| `--out <folder>` | Where the package goes. Default `./.skillforge/packages`. |
| `--format <format>` | `zip`, the default, with the manifest; or `skill`, the folder only. |
| `--include <path>` | Package a path that is left out by default. Repeat it for more. Keeping the examples file [raises a warning](#sharing-a-skill). |
| `--allow-invalid` | Package a skill that fails validation. |
| `--dry-run` | Check everything and show what would be packaged, with the file name and hash. Nothing is written. |
| `--json` | Print the result as JSON. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 packaged, already packaged, or previewed; 2 usage error; 3 the skill does not exist or is not valid; 6 refused by a safety policy (a link in what is packaged, or a different file where the package would go).

`--json` prints `{ schemaVersion: 1, command: "package", skill, name, format, dryRun, files, leftOut, validation: { ok, counts, diagnostics }, exitCode, file, sha256, bytes, reused, checksumFile }`. Each file is `{ path, bytes, sha256 }` and each left-out entry `{ path, kind, reason }`. A refused invalid skill has `file: null` and `refused: "invalid-skill"`.

## `skillforge install <source>`

```text
skillforge install <skilldir | package.zip | file.skill> [--apply] [--replace]
                   [--scope project|personal] [--project <folder>] [--target <folder>]
                   [--include <path>]... [--allow-invalid] [--store <dir>] [--max-lines <n>]
                   [--dry-run] [--json]
```

Installs a skill where Copilot finds it. Without `--apply` it only shows where the skill would go, what it holds and what would change, and writes nothing.

**Sources.** The source is one of these:

- a skill's folder;
- a package made by `package`, whose files must match its manifest exactly (each file's size and SHA-256, and the tree hash), or it is refused with exit 3;
- any other zip of one skill, such as a `.skill` file: one folder with a `SKILL.md` in it, or a `SKILL.md` at the root, whose frontmatter `name` then names the folder. Clutter beside the folder, such as `__MACOSX/`, is ignored and listed.

An archive is read in memory and checked before anything is written: at most 216 MiB, 5,000 entries, 50 MiB a file and 200 MiB in all. Links, encrypted entries, ZIP64, split archives, names that leave the folder or that Windows cannot hold, and two names Windows would treat as one are all refused.

**Where it goes.**

| Choice | Destination |
| --- | --- |
| `--scope project` (the default) | `<project>/.github/skills/<name>`. The project is `--project <folder>`; or else the nearest folder with `.git`, looking from the current folder upward but not at your home folder or above it; or else the current folder. |
| `--scope personal` | `~/.copilot/skills/<name>`, for every project on this computer. |
| `--target <folder>` | `<folder>/<name>`, for any other place Copilot is told to read skills from. Leave out `--scope` and `--project`. |

These are the places VS Code and GitHub document for Copilot's skills (see [sdk-compatibility.md](sdk-compatibility.md#15-m4-review-comparison-packaging-and-installing)). The skill is validated, with the same left-out rules as `package`, and an invalid skill is refused unless you pass `--allow-invalid`. A skill of the same name in another folder Copilot reads is reported as a `NAME_COLLISION` warning, because it is then unclear which one is used. The folders looked at are `.copilot/skills`, `.claude/skills` and `.agents/skills` in your home folder, and with `--scope project` also `.github/skills`, `.claude/skills` and `.agents/skills` in the project.

**What is already there.**

| At the destination | Preview | `--apply` | `--apply --replace` |
| --- | --- | --- | --- |
| Nothing, or an empty folder | Shows the files. | Installs, checks the result against the hashes, and says to delete the folder to remove it. | The same. |
| The same files | Says so. | Nothing to do; exit 0. | The same. |
| A different version of the skill | Shows the difference, up to `--max-lines`. | Refused with exit 6; nothing is written. | Archives the installed version as a snapshot (reason `before-install`), replaces it, checks the result, and prints the command that puts the old version back: `skillforge apply <snapshot> --to <destination> --apply`. |
| A file, a link, or a folder without `SKILL.md` | Refused with exit 6. | Refused. | Refused: install only ever replaces a skill. |

A Copilot session reads its skills when it starts, so start a new chat session (or run `/skills reload` in the Copilot CLI) to use what was installed.

| Option | Meaning |
| --- | --- |
| `--apply` | Install. Without it, nothing is written. |
| `--replace` | With `--apply`, replace a different version that is already installed. |
| `--scope <scope>` | `project` (the default) or `personal`. |
| `--project <folder>` | The project to install into, instead of the one found from the current folder. |
| `--target <folder>` | Install into this skills folder instead of a scope's. |
| `--include <path>` | Install a path that is left out by default. Repeat it for more. Keeping the examples file [raises a warning](#sharing-a-skill). |
| `--allow-invalid` | Install a skill that fails validation. |
| `--store <dir>` | Where a replaced version is archived. Default `./.skillforge/snapshots`. |
| `--max-lines <n>` | Lines of the difference to print. Default 400. |
| `--dry-run` | Preview only, which is also what happens without `--apply`. It cannot be combined with `--apply`. |
| `--json` | Print the result as JSON. |
| `-h`, `--help` | Show the help. |

Exit codes: 0 previewed, installed, replaced or already installed; 2 usage error; 3 the source does not exist, or the skill or package is not valid; 6 refused by a safety policy (a different version installed without `--replace`, a destination that is not a skill, a link, or an archive over a limit).

`--json` prints `{ schemaVersion: 1, command: "install", source, sourceKind, manifest, name, scope, project, destination, files, leftOut, ignored, treeSha256, validation: { ok, counts, diagnostics }, state, replaced, exitCode, applied }`. `sourceKind` is `folder` or `package`, `manifest` says whether the package had one, and `state` is `new`, `identical` or `different`. A refusal adds `refused` (`invalid-skill` or `different-version-installed`). A different version adds `diff`, and a replacement adds `snapshot: { id, created, dir, skillDir }` and `undo`.

Packaging and installing are tested offline, including packages made by other tools and a round trip from `package` to `install`. A free live test installs a skill with each scope and checks that the Copilot runtime, with its skill discovery on, lists both from where `install` put them ([§15.1](sdk-compatibility.md#151-where-the-runtime-finds-an-installed-skill)). That the VS Code Agents window then lists and uses an installed skill is a manual check: see [vscode-smoke-test.md](vscode-smoke-test.md).

## Troubleshooting

| You see | Cause and fix |
| --- | --- |
| Exit 4, `Authentication` fails in `doctor` | Not signed in, or the token was rejected. Run `gh auth login`, or set one of the token variables. If `gh` is installed in an unusual place, add its folder to `SKILLFORGE_EXTRA_PATH`. |
| Exit 4, the model is not offered or is disabled | Run `skillforge doctor --model <id>`. Its hint lists the first available model ids; pass one with `--model <id>`. |
| Exit 2, `That plan is 24 model sessions (8 cases × 3 repeats × 1 arm), above --max-runs 5` | The plan is larger than the cap. Narrow it with `--case` or `--tags`, lower `--repeats`, or pass a `--max-runs` that confirms the spend. |
| Exit 2, `The default results folder … is inside the skill folder` | You ran skillforge from inside the skill folder. Run it from elsewhere, or choose `--out <dir>`. |
| Exit 3, `… is not a benchmark folder: manifest.json is missing` | `report` was given a folder that skillforge did not create. Pass the benchmark folder itself, not the `runs` folder above it. |
| Exit 3, `[SUITE_ANTHROPIC_EVALS] this is the evals.json of Anthropic's skill-creator, not a skillforge suite` | The skill's evals are in Anthropic's format. Run the [`eval import`](#skillforge-eval-import-skilldir) command the message gives. A trigger eval set gives `SUITE_ANTHROPIC_TRIGGER_SET` and the command for it. |
| Exit 3, `Refusing to apply a candidate that is not a valid skill` | `apply` validates the candidate before it previews or writes. Run `skillforge validate <candidate>` and fix what it lists, or pass `--allow-invalid` if you mean to write it anyway. |
| Exit 6, `"<name>" has more than 400 files or 40 MiB outside evals/` | `edit` refuses a skill larger than a model session's workspace can return, before any session starts. Change it by hand: `import` it, edit the copy, then `apply` it. |
| Exit 5 | Some trials were not scored, or the run was stopped. The report's **Read this first** and **Invalid trials** sections name each trial and the reason: a timeout, a failed or blocked session, or a session whose skill list or tool surface was not what the benchmark requires. Raise `--timeout`, lower `--concurrency`, or run again. There is no automatic retry, by design: a retry would hide a flaky result. |
| `warning: Leftover from …` | A runtime was not confirmed stopped, or a temporary workspace could not be removed. Follow the warning: end a leftover `copilot-runtime` process in Task Manager, or delete the named folder once nothing is using it. The trial was still scored, and the command exits 5 so that the leftover is not missed. See [Cleanup that did not finish](#cleanup-that-did-not-finish). |
| `N trials had permission requests denied (read ×N)` | Common. In the recorded runs the model probed paths outside its workspace (`/`, `/home`, the runtime's own session folder), which are denied and counted. A denial never makes a trial invalid and is never counted against the skill, but read the transcript to see whether it changed the result. The warning names the kind of request that was denied; a denied `write` is the one to look at first. |
| `N file-tool calls wrote into the runtime's own session folder, which is not collected as outputs.` | Shown under the trial in the HTML report and kept in its `run.json`. The runtime does not ask the permission policy about its own session folder, and the model created or edited a file there. The file is not collected, so a check on it would not see it, and the trial is still scored. Open the transcript to see what the model wrote. |
| Invalid trial: `the permission policy was not asked about N file-tool calls that ran outside the allowed folders: …` | A `view`, `glob`, `grep`, `create` or `edit` call succeeded without the runtime sending a permission request, outside the workspace, the skill snapshot and the session folder. The trial is invalid in both arms and is left out of every rate. None of the 42 recorded logs does this, so keep the folder and report it. |
| `In the … session, the permission policy was not asked about …` | The same finding in an authoring session. The draft is kept and the warning names the first calls. Nothing outside the working folder is collected. |
| Exit 6, `Refusing to replace an installed skill without --replace` | `install` found a different version of the skill at the destination. Read the difference it printed, then run the command it gives, with `--apply --replace`: the installed version is archived first, and the output gives the command that puts it back. |
| An installed skill does not show up in Copilot | A session reads its skills when it starts: start a new chat session, or run `/skills reload` in the Copilot CLI. Check that the folder's name is the skill's `name`, that `install` installed it where that Copilot reads skills (`--scope project` installs into the project it names), and that no `NAME_COLLISION` warning names another skill with the same name. |
| Exit 6 | A safety policy refused the operation. The message says which path or file and why: for example a link where a file should be written, a path that leaves its folder, or an existing file that would be overwritten. |

The mapping from error codes to exit codes is in [errors.ts](../src/utils/errors.ts).
