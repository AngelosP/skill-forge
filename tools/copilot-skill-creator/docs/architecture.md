# Architecture

skillforge is one Node package written in TypeScript. It has no server, no database and no background process: each command runs, writes files, and exits. Everything it learns about a skill is a folder of files on disk, and every report is rebuilt from those files.

This page explains how the parts fit together. [cli.md](cli.md) documents the commands, [evaluation-methodology.md](evaluation-methodology.md) how a trial is judged, [security.md](security.md) what is protected and what is not, and [sdk-compatibility.md](sdk-compatibility.md) what was observed of the SDK and the runtime.

## The layers

```mermaid
flowchart TD
  CLI["Commands<br/>src/cli"]
  Author["Authoring<br/>src/authoring"]
  Evals["Evaluation<br/>src/evals"]
  Loops["Loops<br/>src/optimize, src/improve"]
  Publish["Packages<br/>src/publish"]
  Reports["Reports<br/>src/reporting"]
  Runner["Runner<br/>src/runtime"]
  Runtime["Copilot runtime"]
  Disk["Folders on disk"]

  CLI -- calls --> Author
  CLI -- calls --> Evals
  CLI -- calls --> Loops
  CLI -- calls --> Publish
  Loops -- evaluate with --> Evals
  Author -- starts sessions through --> Runner
  Evals -- starts sessions through --> Runner
  Runner -- drives --> Runtime
  Evals -- records to --> Disk
  Reports -- read --> Disk
```

Every model session, whether it is a trial, an authoring or improvement session, a grader or a comparator, goes through one method: `CopilotRunner.run` in [runner.ts](../src/runtime/copilot/runner.ts). Only two places call it. [trial.ts](../src/evals/trial.ts) runs evaluation trials, and `AuthoringRun` in [session.ts](../src/authoring/session.ts) runs every other kind of session. The commands that start no session (`validate`, `report`, `analyze`, `compare`, `diff`, `apply`, the snapshots, `package` and `install`) never start a runtime.

### Where the brief's modules are

The brief (§7.1) names thirteen modules. They exist as folders rather than classes:

| Brief | Where | What it holds |
| --- | --- | --- |
| `SkillRepository` | [src/skills](../src/skills) | Reading a skill ([repository.ts](../src/skills/repository.ts)), snapshots ([snapshots.ts](../src/skills/snapshots.ts)) and folder diffs ([diff.ts](../src/skills/diff.ts)). Writing back is the `apply` command. |
| `SkillValidator` | [validator.ts](../src/skills/validator.ts), [frontmatter.ts](../src/skills/frontmatter.ts) | The format, naming, resource and packaging checks. |
| `SkillAuthor` | [src/authoring](../src/authoring) | The `create`, `edit` and `eval generate` sessions, the interview, and the repair loop. |
| `EvalSuiteRepository` | [suite.ts](../src/evals/suite.ts), [schemas/suite.ts](../src/schemas/suite.ts) | Reading and checking `evals.json`. The train, dev and holdout split is in [split.ts](../src/optimize/split.ts). |
| `CopilotRunner` | [src/runtime/copilot](../src/runtime/copilot) | The runner, and [sdk-port.ts](../src/runtime/copilot/sdk-port.ts), the only module that imports `@github/copilot-sdk`. |
| `RunIsolator` | [src/runtime/isolation](../src/runtime/isolation) | Workspaces, the child environment, the permission policy, the tool-surface check, and the check for unasked file-tool calls. |
| `ActivationObserver` | [activation.ts](../src/runtime/copilot/activation.ts) | Records two verdicts: whether the model invoked the skill at any point, and whether its first tool call loaded it. |
| `ArtifactCollector` | [artifacts.ts](../src/evals/artifacts.ts), [transcript.ts](../src/evals/transcript.ts), [workspace.ts](../src/runtime/isolation/workspace.ts) | The benchmark folder, each trial's record, the output files and the transcript. |
| `Grader` | [assertions.ts](../src/evals/assertions.ts), [grader.ts](../src/evals/grader.ts), [model-grader.ts](../src/evals/model-grader.ts), [comparator.ts](../src/evals/comparator.ts) | Deterministic checks first, then rubric criteria and the blind comparison, both labelled as estimates. |
| `BenchmarkAggregator` | [analytics.ts](../src/evals/analytics.ts), [compare.ts](../src/evals/compare.ts) | The benchmark summary, with its rates, pairs and caveats, and the case-by-case comparison of two benchmarks. |
| `SkillOptimizer` | [src/optimize](../src/optimize), [src/improve](../src/improve) | Two loops: one for the description, one for the instructions. |
| `ReviewRenderer` | [src/reporting](../src/reporting) | The console, Markdown and HTML reports, the review page and its script, and the comparison page. |
| `Installer` | [src/publish](../src/publish), [zip.ts](../src/utils/zip.ts), the `package` and `install` commands | What a package holds, its manifest, writing and reading zips, and installing. |

The brief's `src/app/` layer of application services is not there: each command calls the modules it needs. Grading lives in `src/evals` rather than `src/grading`, and the brief's `benchmarks/`, `optimization/` and `packaging/` are `src/evals`, `src/optimize` with `src/improve`, and `src/publish`. The prompts the brief lists under `prompts/` are there, one Markdown file per kind of session, read at run time.

## One trial

```mermaid
sequenceDiagram
  participant Trial as trial.ts
  participant Space as Workspace
  participant Runner as CopilotRunner
  participant Runtime as Copilot runtime

  Trial->>Space: copy fixture, make runtime home
  Trial->>Runner: run(request)
  Runner->>Runtime: start, create session
  Runner->>Runtime: read skill catalog
  Note over Runner: refuses to send the prompt<br/>unless the catalog is exactly as expected
  Runner->>Runtime: send prompt, wait for idle
  Runtime-->>Runner: events, permission requests
  Runner->>Runtime: read invoked skills and tool surface
  Runner->>Runtime: disconnect, stop
  Runner-->>Trial: result
  Trial->>Space: collect outputs
  Trial->>Trial: grade, write run.json
  Trial->>Space: delete
```

What the diagram compresses:

- **Each trial has its own runtime.** The client starts the runtime over stdio with `mode: "empty"` and a `baseDirectory` inside the trial's temporary folder, so no user configuration, instructions or cached catalog carry over. The with-skill arm is offered a snapshot of the skill without `evals/`; the no-skill arm is offered nothing.
- **Isolation is checked, not assumed.** Before the prompt, the runtime's skill catalog must be exactly the expected set, or the trial is `blocked` with `CONTAMINATED_CATALOG` and no request is spent. After the turn, the tool surface must be the allowed built-in tools, or the trial is invalid with `CONTAMINATED_SURFACE`. Then every successful file-tool call is matched to a permission request, and a call that reached outside the allowed folders without one makes the trial invalid. See [What a trial can touch](evaluation-methodology.md#what-a-trial-can-touch).
- **The permission callback is the gate.** It allows reads in the workspace and the offered skill, and writes in the workspace only. `trusted-full` is refused, because there is no operating-system sandbox behind it.
- **Activation comes from events only.** [activation.ts](../src/runtime/copilot/activation.ts) checks that the name and path in `skill.invoked` match the offered skill. The runner cross-checks the result with the runtime's own list. `trigger test` defaults to any-time invocation; `--trigger-rule first-tool` scores the first tool call instead. The optimizer uses first-tool scoring throughout ([choosing the trigger rule](evaluation-methodology.md#choosing-the-trigger-rule)).
- **Cleanup always runs.** Disconnect, delete, stop and, if needed, force-stop are bounded by timeouts, and what did not finish is recorded in the trial and reported, not hidden.

The trial runner never sees the suite or the [examples store](suite-format.md#examples-file). The store lives under `evals/`, the tool-side folder left out of the skill hash and copy used for a trial. Model sessions do not write the store: draft handling drops any `evals/` files a model puts in a draft. The runner takes a prompt, folders and limits, and returns events and a status. Collecting output files and grading belong to the evaluation layer, which keeps the file-system policy in one place ([§11 of sdk-compatibility.md](sdk-compatibility.md#11-deviations-from-the-brief)).

## The record comes first

A benchmark folder holds a manifest, a snapshot of the suite and of each tested skill, and one folder per trial with its `run.json`, `grading.json`, transcript, raw events and output files. Its layout is in [Checking a result by hand](evaluation-methodology.md#checking-a-result-by-hand). Everything else is derived from it:

```mermaid
flowchart TD
  Run["eval run or trigger test"]
  Folder["Benchmark folder<br/>manifest, suite, trials"]
  Summary["summarizeBenchmark"]
  Reports["benchmark.json, benchmark.md, review.html"]
  Feedback["feedback.json"]
  Analyze["analyze"]
  Compare["compare"]
  Export["report --anthropic"]
  Improve["improve --feedback"]

  Run -- writes --> Folder
  Folder -- is read by --> Summary
  Summary -- renders --> Reports
  Reports -- saves your review as --> Feedback
  Folder -- is read by --> Analyze
  Folder -- is read by --> Compare
  Folder -- is read by --> Export
  Feedback -- is read by --> Improve
```

[`finalizeBenchmark`](../src/reporting/benchmark.ts) reads the folder with `readBenchmark`, summarizes it, renders all three reports, and only then replaces each file whole. So `report` gives the same result after a crash, an interruption or a change to the report code, and an interrupted benchmark can still be reported and compared. `analyze`, `compare` and the export read the same folder and never change it. `review.html` is a static file. Your review leaves it only through a download, as `feedback.json`, and a rebuilt page fills its controls from that file again.

The current page also downloads per-output `verdicts.json`, independently of case feedback. `review load` validates and reconciles it against the recorded run, retaining omitted outputs as pending and rejecting changed answer digests. Rebuilds load only validated decisions; raw automatic grades are untouched. `examples add` merges a full examples store or only explicitly selected saved decisions, preserving exact recorded material. These offline commands require no taste assertion.

The reusable boundary is [reporting/verdicts.ts](../src/reporting/verdicts.ts): `ReviewOutput` extends the verdict identity/digest with `task` and the complete parsed recorded `answer`. `loadReviewOutputs(loaded)` builds this contract from full bounded transcript reads, never previews. `pendingVerdicts(skill, benchmarkId, outputs, savedAt?)` produces undecided entries. `validateReviewVerdicts(value, expected, outputs)` applies `checkVerdicts`, exact skill-name matching, then `reconcileVerdicts`, returning `{ record, complete, pending, problems }` or throwing on any binding/digest problem. `loadSavedVerdicts(loaded, outputs)` returns that result or null when absent. `loadVerdicts(runDir, from, { dryRun? })` adds canonical persistence and `{ file, dryRun, written }`. Future pause/review/resume callers can use these without invoking a CLI or assigning decisions.

`ReviewData.outputs` and `ReviewData.verdicts` carry that validated material to the current renderer; `verdictControls(output, entry, id, previewBudget?)` renders one output's independent controls. They do not depend on grading type. The historical renderer and its defaults remain unchanged. [skills/add-examples.ts](../src/skills/add-examples.ts) exports `addExamples(skillDir, { from } | { review }, { dryRun? })`, with added/skipped ids, warnings, total and write status. The pure `checkExamplesStore(value, skillName)` validation is shared with existing store reads. [review-files.ts](../src/reporting/review-files.ts) confines stricter ancestor-link, bounded UTF-8 and atomic host-helper handling to these review/import paths.

Two more [record formats](evaluation-methodology.md#records-for-taste-checks) support taste checks. The benchmark reader reconciles `verdicts.json` against valid outputs and parsed saved-answer digests without changing raw trial grades. `eval certainty` writes `certainty.json` in a separate run, measuring how often an AI judge agrees with held-aside human labels. Shared selection in `evals/certainty.ts` keeps the same ordered anchors for evaluation and certainty; `taste-session.ts` uses isolated `AuthoringRun` sessions and a registered prompt. `taste-evidence.ts` checks actual persisted session/prompt/verdict evidence; `taste-read.ts` verifies the AI grading binding to the current trial, answer and guidance before replaying a scored result. `prepareTaste` remains the shared preparation entry point, and `readBenchmark` returns reconciled grades for later consumers. Validation and evaluation opt into taste suites explicitly so unfinished authoring/interoperability paths remain fail-closed. The generic workspace's `beforeCopy` hook delegates last-moment fixture and examples policy to `evals/examples-guard.ts`; copied bytes are checked again before the trial runner starts.

Every JSON file that skillforge reads back has a `schemaVersion`, and a reader refuses a version it does not know ([src/schemas](../src/schemas)). A record names the files it holds by paths relative to itself, so the folder can be moved.

## The loops

`create`, `edit` and `eval generate` share one shape, in [loop.ts](../src/authoring/loop.ts): a session writes into a temporary workspace, a checker reads the result, and repair sessions are shown only what the checker found, until it finds nothing or the repair budget is spent. The checker is the validator, or for a suite the proof that each check fails on the untouched fixture and passes on a reference output. The model's own account of its work is never taken as evidence, and nothing is placed until the loop has finished.

`optimize description` and `improve` share another:

```mermaid
flowchart TD
  Original["Original skill"]
  Evaluate["Evaluate"]
  Show["Failures shown to a session"]
  Revise["Revision"]
  Gate{"Better on<br/>the measure?"}
  Best["Best so far"]
  Check["Final check"]
  Place["New folder"]

  Original -- is scored by --> Evaluate
  Evaluate -- picks --> Show
  Show -- writes --> Revise
  Revise -- is scored by --> Gate
  Gate -- yes --> Best
  Gate -- no --> Show
  Best -- next iteration --> Show
  Best -- when the loop stops --> Check
  Check -- passes --> Place
```

The two differ in what is shown and what decides:

| | `optimize description` | `improve` |
| --- | --- | --- |
| Changes | The description only | The instructions and files, never the description |
| A session is shown | Train results | The failing trials a change to the instructions could fix, and with `--feedback`, your review |
| Promotion is decided on | Dev cases, with no more false positives | A higher share of checks passed on the same cases, with no case broken that always passed |
| The final check | The winner on held-out cases, which no session ever saw | The winner's trigger accuracy, against the original's |

Both refuse a plan whose worst case exceeds `--max-runs` before any session starts, and both keep a record folder with every benchmark they ran, each an ordinary benchmark folder that `report`, `analyze` and `compare` read. Neither writes into the original: the winner goes to a new folder, and `apply` writes it back only when you ask, after archiving the original.

## Publishing

```mermaid
flowchart TD
  Skill["Skill folder"]
  Package["package"]
  Zip["zip, manifest, .sha256"]
  Install["install"]
  Preview["Preview"]
  Snapshot["Snapshot of the installed version"]
  Dest["Destination skill folder"]

  Skill -- is packed by --> Package
  Package -- writes --> Zip
  Zip -- is read by --> Install
  Skill -- is read by --> Install
  Install -- prints --> Preview
  Install -->|"with --replace, archives first"| Snapshot
  Install -->|"with --apply, writes"| Dest
```

`package` decides what goes in by name ([package.ts](../src/publish/package.ts)), validates the skill, and writes a zip whose bytes depend only on the files: sorted entries and fixed dates. [zip.ts](../src/utils/zip.ts) writes it and reads it back, refusing what a skill has no reason to contain. `install` takes a folder, a package or a `.skill` file, validates the skill in a temporary folder, compares it with what is at the destination, and changes nothing without `--apply`. A different version is replaced only with `--replace`, after it is archived as a snapshot that the printed command restores.

## Rules the code keeps

- **One module imports the SDK.** [sdk-port.ts](../src/runtime/copilot/sdk-port.ts) adapts it to the `CopilotPort` interface in [types.ts](../src/runtime/copilot/types.ts). The offline tests use a fake port, so every layer above it is tested without a network or a sign-in. The live tests in `tests/sdk-smoke` use the real one.
- **Pure where it can be.** Summaries, comparisons, analyses, translations to Anthropic's formats and the renderers take data and return data. The commands do the reading and writing.
- **Model output is data, never instructions to skillforge.** It is validated against a schema, measured against limits, and escaped before it reaches a page or a terminal.
- **The file system is reached through a few helpers.** [fs-safe.ts](../src/utils/fs-safe.ts) walks folders and refuses links and special files. [paths.ts](../src/utils/paths.ts) checks that a path stays inside its folder. Derived files are written whole, then renamed into place.
- **Every failure has an exit code.** [errors.ts](../src/utils/errors.ts) maps each error code to one of the seven exit codes in [cli.md](cli.md#exit-codes), and those numbers do not change.
- **Windows first.** Paths, reserved device names, file locks, `explorer.exe` for `--open`, and the runtime's extended-length paths are handled where they arise. Other platforms are untested.
