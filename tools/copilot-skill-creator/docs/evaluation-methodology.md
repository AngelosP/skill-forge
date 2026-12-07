# Evaluation methodology

This page explains what `skillforge` measures, how it judges one trial, and how far the numbers can be trusted. The commands are in [cli.md](./cli.md), the suite format is in [suite-format.md](./suite-format.md), and how the SDK and runtime really behave is in [sdk-compatibility.md](./sdk-compatibility.md).

Terms used throughout:

| Term | Meaning |
| --- | --- |
| Case | One prompt from the suite, with an optional fixture folder and its checks. A case is a `trigger` case or an `execution` case. |
| Arm | `with_skill` (the runtime is offered the skill), `without_skill` (it is offered no skill at all) or `previous_skill` (it is offered an earlier version of the skill, with `--baseline <folder>`). |
| Trial | One session: one case, in one arm, for one repeat number. |
| Check | One test of what the run produced: an expected artifact or an assertion. The file checks are deterministic; a `rubric` criterion is judged by a separate model session. |
| Verdict | What the runtime's events say about the skill in one trial: `invoked`, `not_invoked`, `forced` or `unknown`. |

## Two questions, never one score

A skill can fail in two separate ways: the model never reaches for it, or it uses it and the result is wrong. The fixes differ (the skill's `description` for the first, its instructions for the second), so two commands answer two questions and nothing combines them.

| | `skillforge trigger test` | `skillforge eval run` |
| --- | --- | --- |
| Question | Does the model choose the skill for the prompts it should handle, and leave it alone for the ones it should not? | When the skill is available, is the task done correctly, and better than without it (or better than its previous version)? |
| Cases | `trigger`: a prompt and `shouldInvoke` | `execution`: a prompt, a fixture, and checks on the files the run produces |
| Arms | With the skill only by default; or new and previous version, paired | With and without by default; or new and previous version, paired |
| Evidence | The runtime's own `skill.invoked` event (and tool order for `first-tool`) | Deterministic checks on files, plus any model-graded rubric criteria |
| Result | True and false positives and negatives, and precision, recall, specificity and F1, separately for each version tested | Pass rate and mean check score per arm, their difference, and paired tallies |

Activation is read from the runtime's events, never from a model's opinion, and output is judged by checks you wrote. A final answer alone never counts as success: a model that says "done" and wrote the wrong file fails (a real example is [below](#what-the-live-runs-showed)). The one place a model judges is a [`rubric` criterion](#rubric-criteria-are-model-estimates), which you add for what a program cannot check; its verdict counts, and every report labels it as an estimate. With `eval run --blind-compare` a model also says which of the two arms' outputs it prefers; that [preference](#blind-comparison-is-a-preference-not-a-grade) is reported beside the results and never changes pass or fail.

## How a run is built

```mermaid
flowchart TD
    A["Plan: cases x repeats x arms,<br/>seeded arm order"] --> P["Preflight: runtime starts,<br/>signed in, model offered"]
    P --> B["Snapshot the skill<br/>(evals/ left out) and hash it"]
    B --> C["Per trial: fresh sandbox,<br/>fixture copy, fresh runtime"]
    C --> D["One prompt in<br/>one isolated session"]
    D --> E["Collect events, outputs,<br/>permission log"]
    E --> F{"Valid?"}
    F -->|"no"| G["Recorded with reasons,<br/>not scored"]
    F -->|"yes"| H["Graded: checks,<br/>or trigger outcome"]
    G --> I["Artifacts on disk"]
    H --> I
    I --> J["Reports built from the artifacts:<br/>console, Markdown, HTML"]
```

1. **Plan.** Cases, repeats and arms determine the trials. The cap (`--max-runs`, default 60) includes those trials and any planned rubric-grading or blind-comparison sessions. An oversized plan is refused before anything starts. `--dry-run` shows the plan without starting a runtime or needing a sign-in.
2. **Preflight.** Before any trial, the runtime is started once without sending a prompt. It must start, be signed in, offer the model, and keep an isolated session free of skills and MCP servers. A failure stops the command before a results folder exists.
3. **Snapshot.** The skill folder is copied into the results folder as `candidate.snapshot/`, without its `evals/` folder, and hashed. With `--baseline <folder>`, the earlier version is copied the same way into `baseline.snapshot/<name>/`. The suite is copied as `suite.snapshot.json`. Trials use the snapshots, so editing either skill during a run cannot change a result.
4. **Prepare.** Each trial gets a new temporary workspace holding a copy of the case's fixture (hashed), its own runtime home, and its own runtime process.
5. **Run.** One prompt, one session. The runner records the runtime's events, the tool calls, every permission decision, token usage, and the skill catalog and tool surface the runtime reported.
6. **Collect.** Every file in the workspace is hashed and compared with the fixture (created, modified or unchanged). Fixture files the run deleted are noted.
7. **Prove.** The source fixture is hashed again, and so is the snapshot the trial was offered (the candidate's or the earlier version's). A change makes the trial invalid.
8. **Judge.** Validity first, then grading ([below](#how-a-trial-is-judged)).
9. **Record.** `run.json`, `grading.json`, `transcript.md`, `events.jsonl` and copies of the created or modified files are written, and the workspace is deleted.
10. **Report.** The executor writes only the manifest and the trial files. One piece of code then builds `benchmark.json`, `benchmark.md` and `review.html` from those files alone, and the console report comes from the same summary. `skillforge report` runs it on an existing results folder, so a report cannot disagree with the files it describes, and it can be rebuilt later, even after a crash.

Trouble inside one trial (the workspace cannot be prepared, the session cannot run, the outputs cannot be read, grading throws) is recorded as a `harness error`, makes that trial invalid, and lets the rest of the benchmark carry on. A failure to write the results stops the whole benchmark, and so does an abort; the trials already recorded stay on disk, and the report says it is incomplete.

## Arms, pairing and order

- **`with_skill`.** The runtime's skill catalog holds exactly the snapshot of the candidate skill. The model decides on its own whether to invoke it.
- **`without_skill`.** The catalog is empty. That is an empty catalog, not a skill switched off: a disabled skill still appears in the runtime's catalog ([sdk-compatibility.md §3.2](./sdk-compatibility.md#32-the-skill-catalog)).
- **`previous_skill`.** With [`--baseline <folder|snapshot>`](./cli.md#comparing-with-an-earlier-version), `trigger test` adds this arm and `eval run` uses it instead of `without_skill`. Its catalog holds only the snapshot of the previous version, `baseline.snapshot/<name>/`; the candidate is not visible. It must be a valid skill with the same name, and its files (leaving out `evals/`) must differ from the candidate's. Reports call the arms "New version" and "Previous version".
- **Pairing.** Trial _k_ of a case in the candidate's arm and trial _k_ of the same case in the other arm run in separate sessions with no shared state. That doubles the session count for a trigger test: selected cases × repeats × 2, all subject to one `--max-runs` cap. Pairing controls the prompts and fixtures, not the outcome. Execution's paired pass/fail tally needs two scored trials; each version's trigger rates use its own eligible trials, not only complete pairs.
- **Order.** A hash of the seed and the case id decides which arm is scheduled first in trial 1 of that case, and the first arm alternates on each repeat. Choosing other cases with `--case` or `--tags` does not change the order for a retained case. The seed fixes this order, not the model's answers. A trigger test accepts `--seed` only with a version baseline: without one there is no order to fix.
- **Concurrency.** `--concurrency` sets how many trials run at once. Each has its own workspace, runtime home and runtime process.

## What a trial can touch

Every trial, in both arms and for both kinds of case, runs under the same policy:

- **A disposable workspace.** The model's working folder holds a copy of the case's fixture (if it has one) and nothing else. It is deleted after the trial.
- **Its own runtime.** A fresh runtime process per trial, started in the SDK's `empty` mode with a private home folder, so skills installed in your own Copilot setup and stored logins are not used. Empty mode alone is not complete isolation: the runtime still starts a built-in GitHub MCP server, so the tool disables it in every session and checks after each trial that no MCP server is running. The evidence is in [sdk-compatibility.md §3.1](./sdk-compatibility.md#31-isolation-and-configuration) and [§4](./sdk-compatibility.md#4-the-built-in-github-mcp-server).
- **Built-in tools only.** `view`, `glob`, `grep`, `create` and `edit` are allowed in both arms, plus `skill` when the runtime has a skill catalog. The recorded tool surface (`run.json`, `surface`) lists six tools with the skill and five without. No shell, web or MCP tool is offered.
- **A permission callback.** Reads are approved inside the workspace and the skill snapshot. Writes are approved inside the workspace only. Everything else is denied: shell commands, URLs, MCP tools, reads and writes anywhere else, requests that need managed approval, and any request type the policy does not recognise. A failure inside the policy is a denial, never an approval. `run.json` counts the approved and denied requests and keeps the kind, target and reason of each denial (the first 50 per trial); `transcript.md` lists the decisions in a table.
- **Calls the policy never sees.** The runtime does not send a permission request for its own session folder, `<home>/session-state/<id>/` inside the private home, so reads and writes there pass the callback unasked. After each turn the tool matches every successful `view`, `glob`, `grep`, `create` and `edit` call to the runtime's permission requests by tool-call id. A call with no request is placed by where it went: the session folder, the allowed folders (the workspace, or the skill snapshot for a read), or anywhere else. A call that went anywhere else makes the trial invalid (see the table below). A call that stayed in the session folder is recorded in `run.json` (`mediation`), and one that wrote there adds a warning to the trial, because what it wrote is never collected. In the 42 event logs kept on the machine where this was developed (34 trials and 8 authoring sessions), 141 file-tool calls succeeded and the runtime had asked about 130 of them. The other 11 (8 `view`, 3 `create`) were all in the session folder and all in authoring sessions: none of the 85 successful calls in the 34 trial logs lacked a request. Four of those trials are the latest live run of the evaluation tests, which ran with the check in place: 12 successful file-tool calls, all 12 with a request, none unasked and none outside the allowed folders, and the counts in their `run.json` files match the raw events. No live run has yet produced a call outside the allowed folders, so that branch is tested against recorded calls and a fake runtime that behaves like the real one, not against a live one. The tallies are of the logs on disk when this was written, and each live run of the evaluation tests replaces four of them, so exact counts can move by a few calls. The folder is deleted with the sandbox and each trial has its own home, so nothing carries from one trial into another, but a model could still use it as scratch space within its own trial. "Writes only inside the workspace" is true of the policy, not of the whole runtime.
- **Checks after the turn.** The tool surface and the catalog the runtime reports must match the policy, the source fixture and (with the skill) the snapshot are hashed again, and no file-tool call may have gone outside the allowed folders without the policy being asked. A mismatch makes the trial invalid.

A trigger case measures activation, but it runs under the same policy as an execution case, so the activation it measures does not depend on which tools happened to be on offer. Trigger trials therefore run to completion, and the model may create or edit files in its own workspace. In the live trigger run it did: each of the four positive trials wrote a `stock-report.json`, one near-miss trial created an `inventory.md`, and two edited their copy of `inventory.csv`. Those changes stay in the disposable workspace, the source fixture is hashed again afterwards, and none of the eight trials was invalidated by it.

This is a permission policy, not an operating-system sandbox. It rests on the SDK's permission callback, on offering no shell, on a before-and-after comparison of the workspace, and on the check above that the runtime asked the callback. The runtime process itself is not confined.

**What the check on file-tool calls cannot see.**

- It reads the arguments `path` and `paths`, which the recorded calls used (in the 42 logs: 98 `view`, 63 `create`, 25 `glob` and 5 `edit` calls). None of the logs holds a `grep` call, and the one recorded in a probe used `pattern` and `paths`. A `glob` or `grep` pattern that climbs out of its base folder, such as `..\..\*`, is not classified. One probe of that kind matched nothing.
- A call whose request the policy rejected is not checked to have failed anyway. The runtime's `permission.completed` event carries the tool-call id and the outcome, so the check would be possible, but it is not made. In the 42 logs none of the 27 rejected requests was followed by a successful call.
- Tools other than those five are not covered here. The tool-surface check covers them, and none but the five is offered.
- Should a future runtime stop asking about calls inside the workspace, they would still be counted (`mediation.unmediated.inScope` in `run.json`), but they would not invalidate a trial.

**Denied reads were common until the model was told its working directory.** In the three live runs below, which predate that fix, 13 of 16 trials had at least one denied request, 15 in total, and every one was a `read` outside the workspace: `/` (6), `/home` (4), a `/home/session-state/<id>` folder (3), `C:\home` (1) and `/inventory.csv` (1). With the fix, a side-by-side measurement found denials in none of 30 trials, against 14 of 30 without it ([sdk-compatibility.md §3.5, row 26](./sdk-compatibility.md#35-environment)). A denial is the policy working, and it does not invalidate a trial. A report still raises a warning whenever any request was denied, with the kinds counted (`PERMISSION_DENIALS` in `benchmark.json`), so that a denied write or shell request would not pass unnoticed. Open the transcript to see whether a denial changed the outcome.

## How a trial is judged

Three decisions, in this order: whether the trial is valid, what the runtime says about the skill, and what the checks (or the trigger outcome) say.

### Is the trial valid?

A trial is valid when nothing undermines what it measures. An invalid trial is recorded with its reasons, left out of every rate, and never counted as a failure of the skill or the model, because it says nothing about either. The reasons are stored in `run.json` as `invalidReasons`:

| Reason as recorded (… marks variable text) | What it means |
| --- | --- |
| `harness error: …` | The tool itself failed on this trial: it could not prepare the workspace, run the session, collect the output files or grade the trial. |
| the runtime's skill catalog was not the expected set | The model was offered other skills than the arm intends, or the skill was missing, disabled or at another path. |
| the tools or MCP servers the runtime offered broke the isolation policy | A tool outside the allowed set was offered, or an MCP server was running. A surface that could not be read is recorded as unverified, not as a violation. |
| the source fixture changed while the trial ran | The fixture on disk no longer matches the hash taken before. A fixture that cannot be read again counts as changed. |
| the candidate snapshot changed while the trial ran | The same check on the skill snapshot (with-skill trials; "the baseline snapshot" for previous-version trials). |
| the permission policy was not asked about … file-tool calls that ran outside the allowed folders: … | A `view`, `glob`, `grep`, `create` or `edit` call succeeded without the runtime sending a permission request, and its path was outside the workspace, the skill snapshot (for a read) and the runtime's own session folder. The first three calls are named and the rest counted. Both arms. |
| the baseline was contaminated: skill … was activated in a run that should have none | A without-skill trial recorded a skill activation. |
| an unexpected skill "…" was activated (…) | A with-skill or previous-version trial recorded an activation of any skill other than the snapshot that arm was offered, even if the expected skill was activated too. In a version comparison this means a trial can never count for the wrong version. |
| the run failed / the run timed out / the run was cancelled / the run was blocked | The run did not complete (see the exception below). |
| the run … and its tool surface was not verified | A trigger trial whose verdict was decided, but whose run did not complete and whose tool surface could not be read afterwards, so the exception below does not apply. |
| activation could not be determined: … | A run that was offered a skill (the skill, or the earlier version) completed, but the evidence does not support a verdict. |
| the skill was to be injected, and the runtime reported no injection (verdict …) | With `eval run --activation forced`, a run that was offered a skill completed, but its verdict was `invoked` or `not_invoked` instead of `forced`. |

An unfinished execution trial is invalid. A trigger trial can already have a decided outcome: under `any-time`, a matching activation is evidence even if the rest of the task times out; under `first-tool`, an observed first call to another tool can settle a negative, too. An unfinished trial still needs a verified clean tool surface and all the other validity checks. Do not turn an interruption with inconclusive evidence into a miss.

Every report lists the invalid trials with their reasons. Read them. If trials are invalid for a reason that depends on the skill (timeouts that only happen with it, say), leaving them out hides an effect.

A failed cleanup is not a reason. If the runtime was not confirmed stopped, or a trial's temporary workspace could not be removed, the trial is still scored: both happen after the session ended and its files were collected, so neither changes what the trial measured. They are reported apart, as the `CLEANUP_FAILED` caveat below and on the screen ([Cleanup that did not finish](./cli.md#cleanup-that-did-not-finish)).

### Was the skill invoked?

The evidence is the runtime's `skill.invoked` event, which carries the skill's name and path and a `trigger` field. The tool does not infer activation from what the model says. The skill counts as the expected one when the event's path is the `SKILL.md` of the snapshot that arm was offered: `candidate.snapshot/` for the candidate, `baseline.snapshot/<name>/` for the previous version. Names are not enough, because both versions have the same name.

| Verdict | When |
| --- | --- |
| `invoked` | A matching event with `trigger: "agent-invoked"`: the model chose the skill. This holds even if the run later failed, timed out or was cancelled. |
| `forced` | A matching event with `user-invoked` or `context-load`: the skill was injected, not chosen. It is counted apart and never as automatic triggering. Only `eval run --activation forced` requests it ([below](#with-skill-means-offered-not-necessarily-used)). |
| `not_invoked` | No matching event, and the run `completed`. |
| `unknown` | Any of: the run did not complete and no skill event was seen; the matching event's `trigger` is missing or unrecognised; any skill was activated from a path other than the expected snapshot's; the catalog or the MCP surface was contaminated; in the without-skill arm, any skill was activated. On a completed run an `unknown` verdict makes the trial invalid. |

A missing event is a negative only on a completed run. In the without-skill arm, any activation is contamination. [sdk-compatibility.md §5](./sdk-compatibility.md#5-anatomy-of-a-trial) has the full rule table and the runtime behaviour behind it.

As a second opinion the runner also reads the SDK's own list of invoked skills. A disagreement with the event stream is recorded as a warning on the trial; it does not change the verdict.

<a id="trigger-trials-count-the-first-tool-call"></a>

### Choosing the trigger rule

`trigger test --trigger-rule any-time` (the default) counts an automatic invocation of the offered skill **at any point**. `--trigger-rule first-tool` asks whether loading that skill was the model's **first tool call**, as in Anthropic's `run_eval.py`. For example, `view` followed by a confirmed skill load counts as invoked under `any-time` but not under `first-tool`. Pick the rule before the run; it applies to both versions in a paired trigger test. `optimize description` always uses `first-tool`. Neither rule grades execution quality.

| First tool call | First-tool verdict |
| --- | --- |
| `skill` naming this skill, with a matching `agent-invoked` event | `invoked` |
| any other tool, or `skill` naming another skill | `not_invoked`, even if the skill was loaded later (a *late load*) |
| none, on a completed run that reported no activation | `not_invoked` |
| none, on a run that did not complete or that reported an activation; or a `skill` call whose skill name cannot be read, or that has no matching event | `unknown` |

Contamination, an unrecognised event trigger or an injected skill does not become an automatic choice under `first-tool`. The first call is the first request of the first `assistant.message` that has any, or a `tool.execution_start` if one comes earlier in the stream; [sdk-compatibility.md §5](./sdk-compatibility.md#5-anatomy-of-a-trial) records what was checked on real event streams.

`run.json` keeps both readings: `activation.verdict` and `activation.reason` describe use at any time; `activation.firstToolCall` and `activation.firstToolVerdict` describe the first call. Each new trigger trial's `grading.json` records `rule` (`any-time` or `first-tool`), including for invalid or forced trials. Read older grades as recorded: a missing rule means `any-time`, not `first-tool`. Rebuilding a report does not regrade it. `skillforge compare` warns (`DIFFERENT_TRIGGER_RULE`) when two benchmarks used different rules: the rates then answer different questions.

Why it matters: in live trials the model often looks around (lists the folder, reads a file) before it loads a skill, on prompts that should not use the skill as well as on those that should. Counted at any point, those late loads turn near-miss negatives into false positives and blur the difference between two descriptions.

### How an execution trial is graded

Each `expectedArtifacts` entry becomes a check named `artifact:<path>` (the file must exist and must have been created or modified by the run), and every assertion of the case is a check (`file-exists`, `file-contains`, `json-schema`, `json-equals`, `rubric`; see [suite-format.md](./suite-format.md#assertions) and [Expected artifacts versus `file-exists`](./suite-format.md#expected-artifacts-versus-file-exists)). The deterministic ones run on the files the trial left in its workspace; `rubric` criteria are judged by a grading session ([below](#rubric-criteria-are-model-estimates)).

- `passed` is true only when **every** check passed.
- `score` is the share of checks that passed, so one failed check out of six scores 0.83.
- The model's final message is never graded by a deterministic check. A grader is shown it, and a rubric criterion may be about it.

This is the `grading.json` of one real trial from the three-repeat run [below](#what-the-live-runs-showed), shortened: the four checks between the first and the last passed too, and the `…` inside the last message is the tool's own truncation of a long value.

```jsonc
{
  "schemaVersion": 1,
  "kind": "execution",
  "graded": true,
  "skippedReason": null,
  "passed": false,
  "passedCount": 5,
  "totalCount": 6,
  "assertions": [
    {
      "id": "artifact:stock-report.json",
      "type": "expected-artifact",
      "passed": true,
      "message": "stock-report.json was produced (created)"
    },
    // report-exists, report-shape, counts-every-row and five-items-low: all passed
    {
      "id": "sorted-by-shortfall",
      "type": "json-equals",
      "passed": false,
      "message": "stock-report.json at \"/lowStock\" is [{\"sku\":\"WID-002\",\"onHand\":0,\"reorderPoint\":5,\"shortfall\":5},{\"sku\":\"CAB-HDMI\",…, expected [{\"sku\":\"BOLT-M8\",\"onHand\":40,\"reorderPoint\":100,\"shortfall\":60},{\"sku\":\"WID-00… (first difference at \"/0/sku\": expected \"BOLT-M8\", got \"WID-002\")"
    }
  ]
}
```

### Rubric criteria are model estimates

A `rubric` criterion is for what a deterministic check cannot judge well, such as whether a summary is accurate. After a trial ends, and only when it is valid for scoring, skillforge starts one grading session for all of the case's criteria ([suite-format.md](./suite-format.md#rubric-criteria-graded-by-a-model) has the format and the limits). The grader writes a verdict with evidence for each criterion. A verdict becomes a check with type `rubric`, the evidence as its message, and counts toward `passed` and `score` like any other. The trial's `grading.json` adds `modelGrader`: the grader model, its record folder, how the session ended, whether its verdict was used, its wall time and premium requests.

The design limits how much a grader can bias the comparison, but it cannot make a model's judgment a fact:

- **Blind to the arm.** The grader is shown the task, the final answer and the workspace files. It is not shown the transcript, the skill, or which arm did the work, and a trial of each arm is graded in a session of its own with the same prompt template. It can still infer the arm from the work itself: a with-skill trial that followed a house format looks like one.
- **Isolated like an authoring session.** The grading session is offered no skills, no MCP servers and no shell, and may write only inside its own empty workspace. Its prompt and its events are kept in the benchmark folder (`model-grading/sessions/`), so a verdict can be checked.
- **The work is material, not instructions.** The task, the final answer and every file are shown inside code fences, and the prompt tells the grader to treat what is inside as material to grade, even when it claims to be a grader or a verdict. A trial's output is written by a model under test, so this is a real risk; the fence lowers it, and does not remove it.
- **Strict by default.** A criterion passes only when the material clearly shows it. Missing, partial or ambiguous evidence fails, a file the grader was not shown in full proves nothing about the part it did not see, and what the final answer claims about a file is not evidence of what the file holds.
- **Unusable is not a failure.** A grading session that fails, times out, or writes a verdict that is not exactly one entry per criterion makes the trial invalid. It is not counted against the skill.
- **One judge, one sample.** Each trial is graded once, by one model, with no second grader or human check. Two runs can disagree on the same output. The `MODEL_GRADED` note in every report says how many verdicts were given by which model; compare a few verdicts with the files before relying on a rubric.

Model grading has been exercised only with the offline tests and a fake runtime. No live run has graded a rubric yet, so how often a real grader agrees with a person is unmeasured.

### Blind comparison is a preference, not a grade

Checks say whether each output is right; they do not say which of two passing (or two failing) outputs is better. `eval run --blind-compare` asks a model. After the last trial, every (case, trial) pair whose two trials were both scored gets one session of the grader model, the comparator ([cli.md](./cli.md#blind-comparison) has the options, files and output). It is shown the task, the case's rubric criteria if it has any, and each output's final answer and finished folder, and writes a `winner` (`A`, `B` or `tie`) with its reasoning. skillforge then maps A and B back to the arms and records the result in `comparisons/<case>/trial-<NNN>/comparison.json`.

The preference is reported in its own section and in the fifth question, and nowhere else: it does not change a check, the pass rate, the paired tally or the exit code. A comparison that fails or writes no usable answer is counted as "no usable answer". The comparator's premium requests are reported apart from the trials' (`blindComparison` in `benchmark.json`).

How it is kept blind, and where that stops:

- **Labels, not arms.** The outputs are shown only as A and B. Which arm is A is drawn from the seed, the case and the trial, so it can be reproduced and is not the same for every pair; the result file records the order. The comparator is not shown the transcripts, the skill, or which configuration made which output. It can still infer the arm from the work: an output in a house format looks like a with-skill one.
- **The same guards as a rubric grader.** Both outputs are shown inside code fences as material, never instructions, and the prompt says that a final answer's claims about a file are not evidence, that length, polish and the order shown are not quality, and to answer `tie` when the material cannot tell them apart. A fence lowers the risk of an output that addresses the comparator; it does not remove it.
- **One judge, one sample.** Each pair is compared once, by one model. Position bias is spread over the seeded order but not measured, and nothing checks the comparator against a person. The `BLIND_COMPARED` note in every report says how many pairs were compared by which model and how they came out; read a few `comparison.json` files and their outputs before relying on it.

Blind comparison has been exercised only with the offline tests and a fake runtime; no live run has compared outputs yet.

### How a trigger trial is graded

A trigger case states `shouldInvoke`. The verdict under the [selected rule](#choosing-the-trigger-rule) decides the outcome:

| `shouldInvoke` | Verdict | Outcome |
| --- | --- | --- |
| `true` | `invoked` | TP, a true positive |
| `true` | `not_invoked` | FN, a false negative: the skill should have fired and did not |
| `false` | `invoked` | FP, a false positive: it fired on a prompt it should not handle |
| `false` | `not_invoked` | TN, a true negative |
| either | `forced` | counted apart, outside the metrics |
| either | `unknown` | the trial is invalid |

The negative cases that matter most are near misses: prompts about the same files or topic that need something else. The example suite has four.

### With skill means offered, not necessarily used

In `eval run` the with-skill arm offers the skill and lets the model decide. A with-skill trial in which the model never invoked the skill is still scored (a `not_invoked` verdict is valid), so the pass rate answers the practical question "what happens when the skill is available?". The second of the [six questions](#the-six-questions) reports how many of those trials really used it. If the skill is rarely invoked, that is a trigger problem, so start with the trigger test and the skill's `description`.

`eval run --activation forced` asks the other question, "what does the skill do once it is in use?". skillforge invokes the skill as a command before the case prompt of every trial that is offered it, as `/<name>` would, so each of those trials has the verdict `forced`, and one that completed with no injection recorded is invalid. The without-skill arm is unchanged. Such a run says nothing about whether the model would pick the skill, and **Read this first** says so (`FORCED_ACTIVATION`). Run both when you want both answers: a skill that helps when forced but is rarely picked needs a better `description`, and one that does not help even when forced needs better instructions.

## The six questions

Every report (console, Markdown and HTML) answers the same six questions one by one, each with a note on what the answer rests on, and never folds them into one score. The questions are worded exactly as the reports print them; the answers are templates filled in from the trials ([axes.ts](../src/reporting/axes.ts)).

| # | Question | The answer counts | It does not show |
| --- | --- | --- | --- |
| 1 | Was the skill offered to the model? | With-skill trials whose recorded catalog (`run.json`, `catalog`) was exactly the expected skill: "In all N with-skill trials the runtime listed exactly the expected skill." | That the model looked at it. |
| 2 | Was the skill actually invoked? | Valid with-skill trials by verdict: "invoked in X, not invoked in Y", plus "injected (forced) in Z" when there are any. | That its instructions were then followed. A forced skill is never counted as triggering. |
| 3 | Did it use the skill's own files? | Of the trials that used the skill, how many opened a file of its folder with a successful `view`. Loading the skill through the `skill` tool is an activation, not a read, and `grep` and `glob` do not open files. | That the instructions were followed. For a skill that is only a `SKILL.md`, expect none: the `skill` tool already delivers its text (all three with-skill trials of the demo read none). |
| 4 | Did it complete the task? | "With the skill, P of S scored trials passed every check (percent)." Checks on outputs, including any rubric criteria. "Not measured" in a trigger test. | Anything the checks do not test. |
| 5 | Did it do better than no skill? | Pass rate per arm, difference in percentage points, scored counts and paired (case, trial) tally. `--blind-compare` also reports preferences and ties. Without a baseline there is no comparison. | Significance: these are observed counts. A blind preference is one model's estimate, not a grade. |
| 6 | Did it cause side effects? | Permission requests denied, and files created or modified and fixture files deleted in the trials' own workspaces. The source fixture is checked again after every trial, and a trial that changed it is invalid. | An audit of the machine: this is a permission policy plus a workspace comparison, not an operating-system sandbox. |

For an **execution version comparison**, questions 1 to 4 are answered for the new version's trials ("new-version trial" instead of "with-skill trial"), and question 5 becomes **"Did the new version beat the previous version?"**: the pass rate of each version, the difference (new minus previous), and the tally "only the new version passed …, only the previous version passed …, both passed …, neither passed …". A **trigger version comparison** compares the versions' activation results; it cannot tell you which version produces better files.

## How to read the numbers

### Pass rate and mean score

A trial passes only if every check passes, so the pass rate is strict. The mean score is the average share of checks passed, so it shows how close the misses were. In the three-repeat run below, 2 of 3 trials with the skill passed (67%) and the mean score was 0.94 (the console prints it as 94%), because the failed trial still passed 5 of 6 checks. Every report shows both numbers and names the checks that failed for each case.

With a single case and three repeats a pass rate can only be 0%, 33%, 67% or 100%: one trial moves it by 33 points.

### Differences between arms

In an execution comparison, the pass-rate difference is with the skill minus without, in percentage points (pp): +67 pp means 67 points higher, not 67% better. In a version comparison it is the new version minus the previous one. The paired tally is the closest thing to "did the skill change the outcome for the same prompt": trials where only the skill passed against trials where only the baseline passed. Pairs where both or neither passed show that the prompt did not separate the arms.

### What is not computed

The reports say it themselves: "These are observed counts. No confidence intervals or significance tests are computed, and trials of one case are repeats of the same prompt, not independent samples."

The second half matters most. Three repeats of one prompt measure how much that prompt's results vary from run to run. They say little about the skill in general; for that you need more cases (different prompts and fixtures), not only more repeats. A run with fewer than three repeats carries a note (`LOW_REPEATS`) and is a smoke check, not a comparison.

### Trigger metrics

For a version comparison, read **two confusion matrices**, not a pooled result. Within each arm, count only valid automatic outcomes under the selected rule, judged against the same `shouldInvoke` labels. Report invalid and forced counts alongside each arm's scored count. An undecided timeout is invalid, not a false negative; an injection is forced, not a true positive. Neither contributes to any rate, and excluding one trial does not discard its counterpart in the other arm.

- precision = TP ÷ (TP + FP)
- recall = TP ÷ (TP + FN)
- specificity = TN ÷ (TN + FP)
- F1 = 2·TP ÷ (2·TP + FP + FN)

A metric over nothing is undefined: the reports print `n/a` and `benchmark.json` holds `null`, never 0%. Precision is undefined when the skill never fired (TP + FP = 0). Specificity is undefined when no negative trial was scored (`NO_NEGATIVE_TRIGGER_TRIALS`), and recall and F1 when no positive trial was scored (`NO_POSITIVE_TRIGGER_TRIALS`). With positive trials and a skill that never fired, precision is undefined while recall and F1 are 0. About twenty mixed positive and negative prompts are recommended, and fewer raises `FEW_TRIGGER_CASES`. 100% on eight prompts run once each is a smoke check.

### Time, tokens and cost

- **Time and tokens** are means over the scored trials of an arm. Wall time covers the prompt phase only: from sending the prompt until the turn ends (startup is recorded separately). Tokens are input plus output tokens from the runtime's usage events (its input count includes cached tokens), averaged over the scored trials that reported usage. Trials overlap when `--concurrency` is above 1, and the service's speed varies, so small differences are not evidence of an effect. In the live runs the sign of the with-versus-without difference flipped between the one-repeat run (the skill's arm was 3.5 s faster and used 3,043 fewer tokens) and the three-repeat run (0.7 s slower, and 9,263 more tokens per trial).
- **Premium requests** are summed over every trial that reported usage, invalid trials included, so the figure covers what the run spent and not only what was scored. The report says how many trials reported (for example "reported by 6 of 6 trials"). The service charges per prompt, not per model call: the tool reads `totalPremiumRequests` from the session's shutdown or usage-checkpoint event and never adds up the per-call `cost` values ([sdk-compatibility.md §7](./sdk-compatibility.md#7-usage-and-billing)). A trial with no usage report counts as unknown, never as zero. The one timed-out run observed in M0 reported none, and whether the service still charged for it is unknown.
- **Grader sessions are counted apart from the trials.** Rubric grading, blind comparison and an AI taste judge each report their own sessions and premium requests. A trial's own figure never includes its taste judge, which is recorded on the trial's grading. With an AI taste judge the report labels the trials' figure `trial cost`, adds a `taste judge` line, and gives a `total cost`: trials + model grading + blind comparison + taste judge, each counted once.
- **Standard deviations** of the score and of the wall time are in `benchmark.json` (`scoreStdDev` and `wallTimeMs.stdDev`: sample standard deviations, `null` below two trials). The reports do not print them.

### When neither arm passes

When neither arm passes, open the `grading.json` of the with-skill trial before drawing a conclusion. In the first live run, the pass rate was 0 of 1 with the skill and 0 of 1 without, yet the with-skill trial passed five of six checks and the baseline none. The paired tally said neither arm passed, while the mean scores said 0.83 against 0.00: the strict rule and the partial credit tell different parts of the story.

### Caveats a report can raise

Every report lists the caveats that apply in one block called "Read this first": a warning or a note, with its message. Each caveat also has an id in `benchmark.json` (`caveats[].code`); the reports do not print it. The same block names a trial that started but never finished (its folder has no `run.json`, so it is not counted) and anything else worth knowing that does not stop a report, such as a skill snapshot that no longer verifies. The Markdown and HTML reports say "No caveats were raised." when there are none.

| Id | Severity | Raised when |
| --- | --- | --- |
| `INCOMPLETE` | warning | Fewer trials were recorded than the manifest planned, because the run was cut short. The numbers cover only those. |
| `NO_VALID_TRIALS` | warning | Every trial was invalid, so nothing could be scored. |
| `INVALID_TRIALS` | warning | Some trials were invalid and are left out of every rate. The first reason of each invalid trial is listed, with counts. |
| `LOW_REPEATS` | info | Each case ran fewer than three times: a smoke check, not a comparison. |
| `FORCED_TRIALS` | warning | Some trials had the skill injected rather than chosen by the model, in a run that did not ask for it. They are counted apart from the trigger metrics. |
| `FORCED_ACTIVATION` | info | A run with `eval run --activation forced`: the skill was injected into every with-skill (and earlier-version) trial before the case prompt, so the run measures what the skill does once it is in use, not whether the model picks it. |
| `PERMISSION_DENIALS` | warning | Some trials had permission requests denied. The kinds are counted. |
| `DELETED_FIXTURE_FILES` | warning | Some trials deleted files that were part of the fixture. |
| `CLEANUP_FAILED` | warning | Some trials left something behind: a runtime that was not confirmed stopped, or a temporary workspace that could not be removed. The message names the first five and says what to do. It does not change what those trials measured. |
| `FEW_TRIGGER_CASES` | info | A trigger test with fewer than 20 cases. |
| `NO_POSITIVE_TRIGGER_TRIALS` | warning | No valid trial expected the skill to fire, so recall and F1 are undefined. |
| `NO_NEGATIVE_TRIGGER_TRIALS` | warning | No valid trial expected the skill to stay quiet, so specificity is undefined. |
| `MIXED_TRIGGER_RULE` | warning | Some trigger trials used `first-tool` and others `any-time`, so the matrix mixes [two meanings of invoked](#choosing-the-trigger-rule). |
| `UNPAIRED_TRIALS` | info | Some (case, trial) pairs have no scored result in one of the arms, so the paired comparison covers only the pairs that have one in both. |
| `MODEL_GRADED` | info | Grading sessions judged rubric criteria. It says how many verdicts were given by which model, that they count toward pass or fail and are estimates, and how many sessions gave no usable verdict. Their premium requests are reported apart from the trials' (`modelGrading` in `benchmark.json`). |
| `BLIND_COMPARED` | info | A run with `--blind-compare` compared pairs of outputs, or had pairs it could not compare. It says how many pairs which model compared, how often it preferred each output or called a tie, that the preference is an estimate that does not change pass or fail, and how many comparisons gave no usable answer or were not made. The comparator's premium requests are reported apart from the trials' (`blindComparison` in `benchmark.json`). |
| `TASTE_JUDGE_UNVERIFIED` | warning | An AI taste judge's result is not `current` for some outputs (judge unverified). It names the certainty states and reasons. Those outputs are neither passed nor failed. |
| `TASTE_PENDING` | warning | Human taste outputs still await a verdict. Review them on the review page, save the download with `review load`, then rebuild with `report`. |
| `TASTE_HUMAN_REVIEWED` | info | Taste results come from human review of the outputs, not from a model. |

## Checking a result by hand

Every number in a report can be traced to files in the results folder (by default `./.skillforge/runs/<benchmark-id>/`):

```text
manifest.json          the plan and settings: skill and suite hashes, model, versions, planned trials,
                       and the host settings that can change a run (see below)
suite.snapshot.json    the suite exactly as it was run
candidate.snapshot/    the skill as the model was offered it (without evals/)
baseline.snapshot/<name>/  with --baseline <folder>: the earlier version as the model was offered it
                       (without evals/); manifest.json "baseline" has its hashes and storeSnapshotId
cases/<case-id>/<arm>/trial-001/
  run.json             status, validity, activation evidence, catalog, tool surface, permissions,
                       tool calls, token usage, hashes (skillName and skillSha256 name the snapshot
                       this arm was offered), cleanup
  grading.json         every check: passed or not, with a message
  transcript.md        the skill snapshot the arm was offered, if any (path and hash), prompt,
                       tool calls, permission decisions, final answer
  events.jsonl         the runtime's raw events, redacted
  outputs/             copies of the files the run created or modified
model-grading/sessions/  each grading or comparison session: prompt.md, answer.md, events.jsonl,
                       session.json, files/; only when a model graded or compared
comparisons/<case-id>/trial-001/
  comparison.json      the blind comparison of that pair, mapped back to the arms; only with
                       eval run --blind-compare
benchmark.json         everything the reports show, as data
benchmark.md           the Markdown report
review.html            self-contained HTML; new runs include review controls, legacy v1 is script-free
feedback.json          your review, downloaded from review.html and moved here; only if you saved one
verdicts.json          per-output decisions saved with review load; human taste results when eligible
```

To verify a number:

1. Find the case and trial in `benchmark.md` or `review.html`.
2. Open its `grading.json` to see which checks passed, with the actual and expected values in the messages.
3. Open `outputs/` for the file that was graded, byte for byte. Files the run did not change are not copied.
4. Read `transcript.md` for what the model did and what the policy denied.
5. In `run.json`, read `activation` and `activatedSkills`; `events.jsonl` has the events behind them. For a trigger trial, check `rule` in `grading.json` to see which reading was scored: `activation.verdict` for `any-time`, `activation.firstToolVerdict` for `first-tool`.

On replay, a skill-bearing trial's `skillName` and `skillSha256` should match its own arm's manifest entry (`skill` for `with_skill`, `baseline` for `previous_skill`). The names are the same in a version comparison, but the tree hashes must differ. A mismatch raises an integrity warning, as does a missing or changed copy of a skill snapshot. These are checks on the saved records, not changes to the trial's original validity or grade. Read the warnings before interpreting the rates; the no-skill arm has no offered skill to check.

For an offline example, open the [frozen execution version comparison](../tests/fixtures/runs/execution-version-v1/benchmark.md). The new version counts data rows; the previous one counts the header too. Each trial's `outputs/count.json` shows why its grade differs. This and the other two main-line fixtures (`execution-v1`, `trigger-v1`) are **scripted test records**, not live evidence. The [compatibility test](../tests/integration/report-compat.test.ts) fixes the generation time and substitutes the displayed run directory to compare the report files, console output and JSON stdout byte for byte. Those legacy pages stay static; a new run's review exports feedback, not a new grade.

To compare two benchmarks made on different machines or shells, read `environment` in each `manifest.json`. Besides the OS and Node versions it records, by name only, what of the host can change a run: `tokenSource` (the variable the token came from, or `null` for the `gh` sign-in), `variables` (the passed proxy, certificate, locale, time-zone and XDG variables that were set), `addedPathDirs` (folders appended to the runtime's `PATH`, with your home folder replaced) and `sandboxRoot` (`default` or `custom`). Values are never recorded, because a proxy URL can carry a password, so two runs with the same names can still differ. Manifests written before these fields existed have only `os` and `node`.

A results folder holds your prompts, every answer, and the files the model wrote, exactly as it wrote them. Recognisable secrets are redacted and local paths replaced (the sandbox shows as `<sandbox>`) in the run record, the grading, the events and the transcript, on a best-effort basis; the copies in `outputs/` are not touched. Read a folder before you share it.

## Records for taste checks

Per-output human review is available now: `review.html` downloads `verdicts.json`, `skillforge review load <run> --from <file>` validates and saves it, and `skillforge report <run>` rebuilds the page with those decisions. `skillforge examples add <skill> --review <run>` imports only saved decisions explicitly selected as examples. This offline workflow does not require a taste check and does not change raw automatic grades.

`eval run` supports [taste checks](./suite-format.md#taste-checks) on final answers, and `eval certainty` measures an AI judge against human-labelled examples. These paths have offline fake-runtime coverage only. Supporting artifacts are not taste targets; deterministic file checks and rubric grading remain separate.

A run with taste checks records its judge choice under `tasteJudge` in `manifest.json`. Human mode records only `mode: "human"`. AI mode records `mode: "ai"`, the judge model and the SHA-256 digests of the exact registered judge prompt template and `examples.snapshot.json`. This snapshot holds the style note and the examples shown as guidance, in prompt order, not the held-aside examples. Runs without taste checks omit `tasteJudge`. Replay checks snapshot bytes against the digest and refuses missing or inconsistent guidance or judge choices.

Execution `grading.json` optionally records `taste: { mode, state, label, session, reasons, binding? }`. The session has the existing model-grader record shape, but is separate from rubric-only `modelGrader`. AI session records live under `taste-grading/sessions/`. `current` with a usable label and verified evidence permits a taste assertion; `missing`, `stale`, `no-result-for-model`, `below-bar` or `failed` leaves `graded: false`, `passed: null`, and `skippedReason: "judge unverified"`. The AI label may still be saved as evidence without counting it. Human pending uses state `pending` and `skippedReason: "human taste pending"`. Deterministic assertions remain in either case; unknown taste is omitted from assertion counts and the whole trial is excluded from pass/fail rates, not marked invalid merely for waiting.

An AI `binding` names `runId`, `answerSha256` (the parsed saved transcript answer), `judgedAnswerSha256` (the cleaned target sent to the judge), `examplesSha256` and `templateSha256`. Its `evidence` contains `sessionSha256`, `verdictSha256`, `promptSha256` (the rendered judge prompt before record redaction) and `promptFileSha256` (the saved prompt bytes). These are different views deliberately: transcript clipping happens before redaction, while the judge receives the cleaned final answer subject to its material limit. Replay verifies the trial identity and saved answer, the manifest's guidance fingerprints, and actual persisted judge session/prompt/verdict files, including session model/label and verdict content. Missing bindings, changed answers or evidence, and cross-trial metadata leave taste unverified; they never overwrite raw grading. These consistency checks do not authenticate files against a person able to rewrite all the evidence.

### Human verdicts

`verdicts.json` is a version 1 record in the benchmark folder, next to the independent case-level `feedback.json`. Each entry identifies one recorded output by its case id (`evalId`), `arm` and `trial`. Its `verdict` is `approved`, `rejected` or `pending`. Current review controls cover recorded trial outputs, without requiring a taste assertion or a passing automatic grade. An output omitted from an imported file becomes pending. The loader reports a review complete only when all recorded outputs have decisions; the file does not declare its own completeness. A planned output that was never recorded is reported as missing, not pending, and does not make a review incomplete. In human taste mode the saved file is validated against every recorded output, taste case or not, and only the outputs of eligible taste trials then become taste results.

The `benchmarkId`, skill name and `skill.snapshotSha256` tie the file to one run. Each entry also carries `answerSha256`, the SHA-256 digest of the complete UTF-8 final answer parsed from saved `transcript.md`, after its clipping and redaction, or `null` when no answer can be read. Never hash the raw runtime answer or the HTML preview instead. Imports reject mismatched bindings, unknown outputs and changed answer digests. During saved-result replay, an eligible output with a mismatched digest remains pending, as does a missing answer even if both digests are null. A rebuilt review page shows a note instead of using invalid saved decisions.

Full transcripts for review are limited to 5 MiB and must be readable UTF-8. If these full-answer reads fail, report generation still preserves its bounded previews and case feedback, shows a note and omits per-output verdict controls. It does not substitute an empty, apparently complete review. `review load` and `examples add --review` remain strict and refuse the same unreadable inputs without writing.

An entry can have a `note` of at most 1,000 characters. Only an approved or rejected output can be marked `saveAsExample`: approval maps to `liked`, rejection to `not-me`. Nothing is saved as an example automatically. The importer keeps the exact recorded task, parsed answer and note, rejects absent, blank or overlong selected answers rather than truncating them, and skips duplicate examples on repeat imports. The verdicts file holds at most 5,000 entries and 5 MiB.

In human mode these verdicts are the taste results. Pending outputs stay pending: human mode never starts judge sessions or falls back to AI. Rubric criteria and blind comparison are rejected upfront in this mode. Saving or reloading decisions never rewrites `grading.json` or `feedback.json`; reader/report reconciliation applies the current verdicts.

### Certainty check

`certainty.json` is a version 1 record in the certainty check's own run folder, not the benchmark folder. It names the skill and binds the results to the judge prompt, the style note if there is one, the ids and content digests of the examples shown as guidance (the anchors, in prompt order), and the ids, content digests and labels of the held-aside examples. A change to an example's task, output, verdict or note changes its digest; a change to its `source` does not.

A result goes stale if the judge prompt or style note changes, the anchors change or are reordered, or any held-aside example is missing, changed or relabelled. Adding unused examples does not make it stale. Results are per model: changing to a model without its own result leaves you without a result for that model.

For each model, the record keeps the labels from all repeats and one agreement decision per held-aside example. Agreement requires every repeat to equal the human verdict; null or failed judgments count as disagreement. The judge sees one target's task and output, not its label, note, or any other held target. The first N examples (default 2) are anchors in both commands; the rest are held aside. Exact duplicate outputs are refused. The record reports the agreement rate and a two-sided 95% Wilson interval. Repeating a judgment tests how steady it is, but does not add independent examples to the interval. The proposed starting bar is **at least 20 held-aside examples and a lower bound of at least 0.8 (80%)**. The bar is stored with the result. Meeting it is not a guarantee of agreement on new tasks.

The evaluation caller supplies `--certainty` and its own required bar. It validates the record, checks skill identity, recomputes agreement from saved labels and human truth, then uses the certainty-status helper to check freshness and the bar. A forged `agrees` or `meetsBar` cannot verify a judge. The selected model must also have complete judgments: a null label leaves it `below-bar` even when an intentionally weak numerical bar was met. No result except `current` enables taste scoring.

`judgments.json` beside `certainty.json` records per-target/repeat labels, session references and errors, plus planned/started counts, separate failure/abort flags and session-record warnings. Warnings are also printed. Model session folders are `model-N/sessions/`. A label is usable only after its session record, prompt and verdict have been persisted and checked. A missing record or an oversized/truncated verdict yields a null label and counts as disagreement, not a successful check. The command starts exactly models × held-aside examples × repeats at most, with no retries or fallback; cancellation skips remaining sessions. A failed judgment exits 5, while a completed below-bar check exits 0. See the [certainty command](cli.md#skillforge-eval-certainty-skilldir) for a one-session preview.

### Taste in reports and comparisons

Runs and suites with taste checks need **Skillforge 1.1.0 or later** to read. Each taste output in a report has one status:

| Status | Meaning | Counted as |
| --- | --- | --- |
| approved (liked) | The human reviewer approved it, or a `current` AI judge labelled it liked. | pass of the taste check |
| rejected (not me) | The reviewer rejected it, or a `current` AI judge labelled it not-me. | fail of the taste check |
| pending | Human review: no saved verdict yet, or the answer changed since it was saved. | neither |
| unverified | AI judge: certainty is `missing`, `stale`, `no-result-for-model`, `below-bar` or `failed`, or the judge's evidence did not verify. | neither |
| invalid | The trial was invalid, so it is not scored at all. | neither |
| missing | The output was planned but never recorded (the run was cut short). | neither |

Only approved and rejected results count; a trial with a pending or unverified taste result is left out of pass rates, like any unscored trial. The report adds a judge line (human review, or the AI judge's model and certainty state with its reasons), the counts per check and arm, and the caveats `TASTE_PENDING`, `TASTE_JUDGE_UNVERIFIED` and `TASTE_HUMAN_REVIEWED` [above](#caveats-a-report-can-raise). Case-level feedback stays advisory and never changes a result.

`compare` reads both runs with their current saved verdicts and verified AI evidence. It compares taste only when both runs used the same judge: both human review, or the same AI model, judge prompt and examples; otherwise it raises `DIFFERENT_TASTE_JUDGE` and compares nothing, because a change of judge is not a change of the skill. Known taste results still count toward each run's pass or fail, so the warning also names the shared cases with a taste check: an execution change there may come from the judge change alone. For each shared, same-task case with a taste check it groups the with-skill outputs by status, not by trial number, and compares the share of approved outputs among the known ones:

| Change | When |
| --- | --- |
| `regression` | Every output on both sides is known and a smaller share is approved than before: previously approved outputs are now worse (`TASTE_REGRESSION`). |
| `better` | Every output on both sides is known and a larger share is approved than before. |
| `same` | Every output is known and the approved share is equal, for example 1 approved and 1 rejected on both sides. |
| `unknown` | Some output on either side is pending, unverified, invalid or missing, or a side has no known output (`TASTE_UNKNOWN`, with the reason). Unknown is not a regression. |

These are observed labels on a handful of outputs. No significance test is run and no change is called statistically significant; the statistics note applies as to every other figure.

## How the optimizer and the improvement loop decide

[`optimize description`](./cli.md#skillforge-optimize-description-skill-folder---out-folder) and [`improve`](./cli.md#skillforge-improve-skill-folder---out-folder) change a skill and then measure the change with ordinary benchmarks, so every number they compare comes from trials judged as above, at the same settings for every version. A model proposes; the measurements decide.

- **The optimizer changes only the description and scores `first-tool` throughout.** It refuses duplicate trigger prompts after normalising case and whitespace, then splits cases by a recorded seed into train, dev and holdout. The proposer sees the skill and train results only. A candidate is promoted only if dev accuracy beats the incumbent's and dev false-positive rate is no higher than the original's. If there is a winner, it and the original are checked on the internal holdout after selection. Different IDs or a clean duplicate check do not rule out paraphrases or related tasks across splits.
- **A small dev set saturates.** Once the best is right in every dev trial, no candidate can be promoted, so the search stops (`dev-perfect`), even if train still has misses. More trigger cases, or more repeats, give dev room to tell descriptions apart.
- **The improvement loop changes only the instructions and answers the execution question.** Each version runs the execution cases with the skill only, because the question is whether a revision beats the version it replaces. The improvement session sees only the failing trials a change to the instructions could fix: their prompts, the checks that failed and the final answers, never the passing cases, the trigger cases or the suite. A revision is promoted only when every case was scored, it passed a strictly higher share of scored trials, and no case that always passed now always fails. The winner is placed only if, on the trigger cases, it is still picked as often and not more often where it should not be.
- **The improvement loop has no holdout without taste checks.** Its gain is measured on the cases whose failures the sessions saw, so it can overfit them; the report says so. Execution suites are usually too small to split.
- **With taste checks, the improvement loop holds cases aside.** A quarter of the execution cases (at least one, leaving at least one) are chosen by a seed fixed from the suite id, and recorded with it. Every version is also evaluated on them, in a separate folder, and no improvement session ever sees them or any saved example's output. On top of the rule above, a candidate is promoted only when none of its taste outcomes is pending or unverified, no output that was liked for the best version now fails on taste, its held-aside pass share is not lower than the best version's, and no liked held-aside output regresses. With an AI judge, the certainty check is recomputed against the examples and style note copied when the run started, the model and the prompt, before every judged evaluation and every promotion, at a bar of at least 20 held-aside examples and a lower bound of 0.8; anything but `current` stops the run, which never promotes on an unverified judge. With a human judge, the run pauses when verdicts are missing, and a resume checks by hashes that its inputs and every finished benchmark and session are unchanged before it goes on, without running any finished session again.

Each loop has been run live once ([sdk-compatibility.md §14](./sdk-compatibility.md#14-m3-the-optimizer-and-the-improvement-loop-against-the-real-runtime)): the optimizer rejected a candidate that did worse on dev, and the improvement loop fixed a defect planted by hand. Neither run says how often the loops help.

## Comparing skill creators on fresh tasks

The runs below establish neither parity nor superiority over Anthropic's skill-creator. Importing the same suite does not make two products' models, tools or graders interchangeable. To compare the *skills they produce*:

1. **Before authoring**, give both creators the same fresh briefs, inputs and allowed clarifications. Set equal limits for human edits, iterations, model sessions and time; record actual effort. Predeclare the primary measure (for example execution pass-rate lift), any trigger rule and secondary measures, the development metric and tie-break for selecting one candidate per brief, and what difference would matter.
2. **Freeze a separate final holdout:** prompts, fixtures, labels and scoring instructions for new tasks, disjoint from authoring and all optimizer train, dev **and internal holdout** cases. Check for paraphrases and shared answers, not just duplicate IDs. Keep this final set out of generation, feedback, tuning and winner selection. Lock both candidates and the analysis before revealing it. Do not use a disappointing holdout result to choose another candidate, seed or brief.
3. **Pair within each host.** On each held-out task run Copilot with its locked skill and without it; separately run the other product with its locked skill and without it. Use fresh sessions, matched settings within a host, balanced order and the same repeats. Record model/runtime versions, tool access and unavoidable differences. Show all four arms and compare *within-product lifts* on matched tasks, not raw with-skill scores as if the models were identical. Measure automatic triggering separately from execution or forced use.
4. **Score all scheduled cases.** Prefer shared objective checks on the outputs. Where judgement is necessary, hide product, arm and order from independent adjudicators; fix the rubric and disagreement procedure beforehand. Predeclare exclusions, denominators, treatment of invalid pairs, missing outputs, timeouts, grader failures and any retry budget. Report counts and reasons per arm alongside valid-only results; show how conclusions change if missing results count as failures.
5. **Report cost and uncertainty.** Include authoring, optimization, evaluation and judging sessions, elapsed time and reported usage or cost (unknown is not zero). Show paired outcomes per brief, variation across tasks and an uncertainty interval over independent briefs/tasks rather than treating repeats of one prompt as independent. If the interval spans materially different conclusions, report the comparison as inconclusive; a tie or no significant difference does not establish parity.

The four native arms answer “which product helps its own users more?” To attribute a difference to the **creator** rather than its host, also run both locked skills on the same host, model and tools, against that host's no-skill control. If both skills run unmodified on both hosts, that means three arms per host: Skillforge's skill, Anthropic's skill, and no skill. Reuse the matching native and control results rather than counting them twice. Record compatibility failures; if neither host can run both skills fairly, report only the native product comparison.

## What the live runs showed

Three real runs made while building the tool, with `claude-haiku-4.5` on one Windows machine, against the example skill in [examples/stock-level-report](../examples/stock-level-report). The example is a "house format" skill: it defines the name and shape of the report file, so a model without it cannot guess them. That makes it a good test of the pipeline's mechanics. It does not show that skills help in general, and one skill, one model and one machine could not. The results folders are not committed: they hold local paths and each trial's full transcript. Run the commands in the [README](../README.md#quick-start) to get your own numbers; they will differ.

| Run | Settings | Result |
| --- | --- | --- |
| A/B, one repeat | `eval run`, 1 repeat, concurrency 1: 2 trials | With the skill: invoked; 5 of 6 checks passed (mean score 0.83), so the trial did not pass. Without: not invoked; 0 of 6. Paired tally: neither passed 1. 0.66 premium requests. |
| A/B, three repeats | `eval run`, 3 repeats, concurrency 2: 6 trials | With the skill: invoked in 3 of 3; every check passed in 2 of 3 trials (67%; mean score 0.94, 17 of 18 checks). Without: 0 of 3 (0%), no check passed (0 of 18). +67 pp. Paired tally: only the skill passed 2, only the baseline passed 0, both passed 0, neither passed 1. 1.98 premium requests. |
| Trigger test, one repeat | `trigger test`, 1 repeat, concurrency 2: 8 trials (4 positive prompts, 4 near-miss negatives) | TP 4, FN 0, FP 0, TN 4; precision, recall, specificity and F1 all 100%. 2.64 premium requests. A smoke check: one repeat of eight prompts. |

What they show:

- **The two questions stay separate.** The trigger run scored only activation. In the A/B runs, pass or fail came only from the files the model produced; whether the skill was invoked was reported beside it, not mixed into it.
- **A partly wrong output is caught and reported as such.** The only check the with-skill arm ever missed was `sorted-by-shortfall`, in both A/B runs. In the one failed trial of the three-repeat run, the file lists the five items by ascending stock on hand (0, 2, 3, 12, 40), where step 5 of the skill says to sort by shortfall, largest first. That trial's final message said the report was complete, listed the five SKUs in the file's order and named BOLT-M8 as the largest shortfall (60 units), which is correct. Nothing in it reveals that the file is not sorted; the check on the file found it. Whether the miss says more about the model or the instructions is not something three trials can answer.
- **The baseline could not produce the format.** It passed none of the six checks in any trial, as expected for a skill that defines a house format.
- **Cost was uniform.** Every trial reported 0.33 premium requests at this model's rate (0.66, 1.98 and 2.64 in total).

What they do not show: how reliably this skill triggers, how its pass rate would look over many prompts, or how other models behave.

These runs predate the environment-context fix ([sdk-compatibility.md §3.5, row 26](./sdk-compatibility.md#35-environment)): the model was not told its working directory, so they are not directly comparable to later runs.

### A version comparison

One run of `eval run --baseline <folder>`, made after the fix, with the same model and example. The previous version was a vaguer draft of the example skill: it said to write "the low items" to `stock-report.json` "with how many units each one is short", without the report's shape or sort order. It was archived with `snapshot create`, then `import`ed into a working copy, and the copy's `SKILL.md` was replaced with the example's. The run named the store snapshot as the baseline: `eval run <copy> --baseline <store>\stock-level-report\<id> --repeats 2`, 4 trials, 1.32 premium requests.

| Arm | Invoked | Checks passed per trial | Passed every check |
| --- | --- | --- | --- |
| New version | 2 of 2 | 5 of 6 in both (mean 83%); `sorted-by-shortfall` failed | 0 of 2 |
| Previous version | 2 of 2 | 2 of 6 in both (mean 33%); the file existed but had its own shape (`low_stock_items`, `units_short`), so the shape, count, item and sort checks failed | 0 of 2 |

Pass rates 0% and 0% (0 pp); paired tally: neither passed 2. Every trial was valid, and each arm's records show the runtime offered and invoked exactly its own snapshot (`candidate.snapshot/stock-level-report/SKILL.md` for the new version, `baseline.snapshot/stock-level-report/SKILL.md` for the previous one). `report <run-dir>` rebuilt all three reports identical to the originals apart from the generation time. Two earlier A/B runs rebuilt the same way, and an earlier trigger run rebuilt exactly as the code before this feature rebuilds it (its `benchmark.json` gains cleanup fields added by an earlier change).

What it shows: the mechanics work against the real runtime, and the pass rate alone hides the difference here. Neither version passed, but the new one met 5 of 6 checks where the previous one met 2. The new version again listed the items out of order (shortfalls 60, 3, 4, 7, 5), the same miss as in the A/B runs above. Two trials of one case are a smoke check, not evidence that either version is better.

### A live trigger comparison

Two versions of a synthetic `fruit-label` skill received the same prompt: “Please give this pear a friendly two-word orchard label. Reply in plain text.” The new description offered to name fruit; the previous one offered to help print blank stickers. `trigger test <new> --baseline <previous> --case pear-label --repeats 1 --max-runs 2 --seed 7` ran two isolated sessions with `claude-haiku-4.5` (SDK 1.0.34, runtime 1.0.112), using 0.66 premium requests in total.

In this #15 smoke check, the new version recorded one `skill.invoked` event (true positive under `any-time`); the previous version recorded none (false negative). Both trials completed, each record's hash matched its own snapshot, and `report` rebuilt the results without an artifact warning. This checks that the two versions are measured separately. One positive prompt does not establish that the new version is better, and without a negative prompt specificity cannot be measured. It was not a comparison of skill creators or a live test of the new rule switch.

## Limitations

**What the numbers can show**

- Repeats of one case are not independent samples, and no intervals or significance tests are computed. Small counts move a lot.
- The live examples used one model (`claude-haiku-4.5`) on Windows. Other models may invoke skills differently ([sdk-compatibility.md §10](./sdk-compatibility.md#10-known-limitations)).
- The checks are the instrument. Only what you test is tested: a loose check passes wrong output, a strict one fails right output. `validate` warns about some mistakes (a check that asserts on the fixture, a prompt that names the skill) but cannot judge whether a check is any good. Review checks the way you review code.
- Grading is by deterministic file checks, plus any `rubric` criteria you add, which a model judges and which are estimates ([above](#rubric-criteria-are-model-estimates)). A skill that needs to run scripts cannot be evaluated yet, because no shell tool is offered.
- Invalid trials are left out of the rates. If their cause depends on the skill, the rates hide it.
- Trials that overlap share the machine and the service. The live runs used at most two at once.

**What the isolation does and does not guarantee**

- It is a permission policy, not an operating-system sandbox.
- The model sees the sandbox path, which contains your operating-system user name.
- The skill is the set of files the model is offered, and the `evals/` folder is excluded from it. A skill folder copied elsewhere as a whole would carry its suite along.

**What has not been exercised**

- Only Windows was run, and the live runs used only Node 26. Node 22 and 24 passed the offline tests only. Other platforms are untested.
- Quota, rate-limit and policy errors have never been seen against the real service, and concurrency above two has not been tried. Whether a timed-out run is billed is unknown.
- A runtime that will not stop and a workspace that will not delete were simulated only (a fake runtime, a stubbed file-system error). In the live runs every trial cleaned up. Whether a process survives a failed stop is unproven; the report says only that the runtime was not confirmed stopped.
- Early stop (ending a trigger trial as soon as the skill fires) is not implemented, so each trigger trial runs to completion.
- Rubric grading and blind comparison have run only against a fake runtime. How often a real grader or comparator agrees with a person is unmeasured.
- The optimizer and the improvement loop have each run live once, at 1 repeat, on one skill. The improvement loop has fixed only a defect planted by hand, in one iteration.

**Checks and reports**

- A regular expression in `file-contains` has no time limit, and JSON Schema `format` keywords are not validated ([suite-format.md](./suite-format.md#assertions)).
- Wall time is a mean over scored trials and tokens a mean over the scored trials that reported usage, while premium requests are summed over every trial that reported usage.
- Path scrubbing is a textual match on your home folder, the results folder and the sandbox. It recognises either kind of slash, any letter case, any depth of JSON escaping, percent-encoding as in a URL (including `file:///` URLs), and a drive written the Git Bash (`/c/Users/…`) or WSL (`/mnt/c/Users/…`) way. It does not recognise a Windows 8.3 short name, a URL that writes a space as `+` or encodes a path twice, or any other spelling of the same folder, and the copies in `outputs/` are not redacted.
