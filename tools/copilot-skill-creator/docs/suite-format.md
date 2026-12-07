# Evaluation suite format

An evaluation suite is a JSON file that says which prompts to try and what counts as success. By default it is `<skill>/evals/evals.json`, and `skillforge validate`, `trigger test` and `eval run` all read it from there. Pass `--suite <file>` to use another file.

The `evals/` folder belongs to the tooling, not to the skill. Evaluation runs leave it out of the skill hash and the copy made for a trial, so the model under test is not offered the suite, its expected answers or the examples file.

Every object in the file rejects unknown fields, so a misspelled `shouldInvoke` is reported instead of ignored. The format has one version, `schemaVersion: 1`.

## A small suite

```json
{
  "schemaVersion": 1,
  "skillName": "stock-level-report",
  "cases": [
    {
      "id": "trigger-running-low",
      "kind": "trigger",
      "prompt": "Our warehouse export is in inventory.csv in this folder. Which items are running low and need reordering? Please put together the report.",
      "shouldInvoke": true,
      "tags": ["core"],
      "fixture": "fixtures/inventory.csv"
    },
    {
      "id": "near-miss-convert",
      "kind": "trigger",
      "prompt": "Convert inventory.csv into a Markdown table I can paste into our wiki. Save it as inventory.md.",
      "shouldInvoke": false,
      "tags": ["near-miss"],
      "fixture": "fixtures/inventory.csv"
    },
    {
      "id": "execution-low-stock-report",
      "kind": "execution",
      "prompt": "Our warehouse export is in inventory.csv in this folder. Which items are running low and need reordering? Please put together the report.",
      "fixture": "fixtures/inventory.csv",
      "expectedArtifacts": ["stock-report.json"],
      "assertions": [
        { "id": "five-items-low", "type": "json-equals", "path": "stock-report.json", "pointer": "/lowStockCount", "expected": 5 }
      ]
    }
  ]
}
```

This is an excerpt of the example suite: three of its nine cases, and one of the execution case's five assertions. The full suite is [evals.json](../examples/stock-level-report/skills/stock-level-report/evals/evals.json). It has eight trigger cases (four that should invoke the skill and four near-misses that should not) and one execution case, which makes six checks with its expected artifact.

## Top-level fields

| Field | Required | Meaning |
| --- | --- | --- |
| `schemaVersion` | yes | Must be `1`. |
| `skillName` | yes | The skill this suite is for. It must equal the name of the skill under test, or `validate` reports `SKILL_NAME_MISMATCH`, so a suite cannot be run against the wrong skill by accident. |
| `id` | no | Names the suite in reports. Defaults to `skillName`. |
| `description` | no | Free text, at most 500 characters. |
| `cases` | yes | 1 to 1000 cases, of the two kinds below. |

**Ids** (suite, case and assertion) are 1 to 64 characters: lowercase letters, digits, `-` and `_`, starting with a letter or a digit. Case ids become folder names in the results, so every id is kept filename-safe. That includes the names Windows reserves for devices: `con`, `prn`, `aux`, `nul`, `com1` to `com9` and `lpt1` to `lpt9` are refused as an id and as `skillName`, and so are `com0` and `lpt0`, which Microsoft's list does not include. A name that only starts with one (`console`, `nul-report`, `com10`) is fine. The rule applies on every operating system, so a suite stays valid when it moves to Windows. [The evidence](sdk-compatibility.md#10-known-limitations) is in the limitations. Case ids must be unique in a suite. Assertion ids must be unique in a case.

## Cases

Which command runs a case depends on its `kind`: `trigger test` runs the trigger cases and `eval run` runs the execution cases. A suite may hold both.

### Trigger cases

A trigger case asks one question: when a user says this, does Copilot choose the skill?

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | The case id. |
| `kind` | yes | `"trigger"`. |
| `prompt` | yes | What the user says. Not empty, at most 20,000 characters. |
| `shouldInvoke` | yes | `true` when the skill is the right tool for this prompt. `false` for a near-miss or unrelated prompt, where choosing the skill would be a mistake. |
| `fixture` | no | A file or folder the prompt refers to. See [Fixtures](#fixtures). |
| `tags` | no | Labels for `--tags`: up to 20, each 1 to 40 characters. |
| `description` | no | Free text, at most 2,000 characters. |

`shouldInvoke` is the case author's label; the observation comes from the runtime, not the model's answer. By default `trigger test` counts a matching automatic `skill.invoked` event at any time. With `--trigger-rule first-tool` the first tool call must load the offered skill and the event must confirm it. The rule is a run option, not a suite field; with `--baseline` the same label and rule apply separately to both versions. `shouldInvoke: true` plus invoked is a true positive; `false` plus not invoked is a true negative. See [Choosing the trigger rule](evaluation-methodology.md#choosing-the-trigger-rule).

For `optimize description`, use distinct prompt text as well as distinct IDs. Its preflight refuses duplicates after whitespace and case normalisation, before splitting train, dev and holdout. Paraphrases can still leak the same task across splits; review those by hand.

### Execution cases

An execution case asks: when the skill is used for this task, is the result right, and is it better than without the skill?

| Field | Required | Meaning |
| --- | --- | --- |
| `id`, `kind`, `prompt`, `fixture`, `tags`, `description` | as above | `kind` is `"execution"`. |
| `expectedArtifacts` | no | Up to 50 paths the run must **create or change**. |
| `assertions` | no | Up to 100 checks on what the run produced. |

An execution case needs at least one expected artifact or assertion. Otherwise every run would pass.

Each expected artifact and each assertion is one check. A trial **passes** when every check passes. Its **score** is the share of checks that passed, so a run that gets 5 of 6 checks right scores 0.83 and has not passed. Both numbers are reported, and neither is a measure of overall quality.

## Assertions

Most assertions are deterministic checks on the files in the trial's workspace after the run. A separate model session judges [`rubric`](#rubric-criteria-graded-by-a-model). Neither a rubric nor a [taste check](#taste-checks) is a deterministic file check.

All assertions take `id` and an optional `description` of at most 500 characters. Only the file checks take a `path`. A deterministic check never reads the model's final answer.

**Paths** are relative to the workspace root and may use `/` or `\`. They are case-sensitive. A path may not be absolute, have a `..` segment, contain `:` (so no drive letters), name a reserved Windows device such as `NUL`, with or without an extension (`nul.txt` counts too), contain `< > " | ? *`, or have a segment ending in a dot or a space. A suite with such a path is invalid, and the same rules apply to `fixture` and `expectedArtifacts`. The device check does not cover the superscript spellings (`COM¹`), `CONIN$` or `CONOUT$`. An assertion reads at most 2 MiB of a file; a larger file fails the check.

| `type` | Extra fields | Passes when |
| --- | --- | --- |
| `file-exists` | none | The path exists as a file, or as a folder that holds files. It also passes for an unchanged fixture file, so use `expectedArtifacts` to require that the run produced the file. |
| `file-contains` | `match` or `regex`, and `flags` with `regex` | The file's text contains the literal `match` (case-sensitive), or the JavaScript regular expression `regex` matches. `flags` may hold `i`, `m`, `s` and `u`. Give exactly one of `match` and `regex`. |
| `json-schema` | `schema` (required) | The file is valid JSON and satisfies the inline JSON Schema, which is written as an object. |
| `json-equals` | `expected` (required), `pointer` (optional) | The JSON value at `pointer` equals `expected`. |
| `rubric` | `criterion` (required, at most 2,000 characters); no `path` | A separate model session, shown the task, the final answer and the files, judges that the criterion is met. See [below](#rubric-criteria-graded-by-a-model). |
| `taste` | none; no `path` | Defined by the format but not run in this version. See [Taste checks](#taste-checks). |

Details:

- **Text** is read as UTF-8. A byte-order mark is dropped, and `\r\n` is turned into `\n` before `file-contains` matches, so a pattern with `\n` works on files written with either line ending. skillforge does not limit how long a regular expression runs, so avoid patterns that can backtrack badly.
- **`json-schema`** uses draft 2020-12 unless the schema's `$schema` is the draft-07 URL. The schema is compiled strictly, so an unknown keyword is an error rather than being ignored. `format` is **not** validated. If a check needs a date or e-mail to be well formed, use `file-contains` with a `regex`.
- **`json-equals`**: `pointer` is a JSON Pointer ([RFC 6901](https://www.rfc-editor.org/rfc/rfc6901)): `""` (the default) for the whole document, `"/lowStock/0/sku"` for a nested value. `expected` is required and may be any JSON value, including `null`. Object key order does not matter, **array order does**, and types matter: the string `"5"` is not the number `5`. A failed check reports the first difference it finds.

### Expected artifacts versus `file-exists`

A fixture is copied into the workspace before the run. A fixture file the agent left alone was therefore "created" by nobody. An expected artifact passes only when the path was created, or changed from the fixture, so it cannot be satisfied by doing nothing. Its check id is `artifact:<path>`.

### Rubric criteria graded by a model

Some things a program cannot check well: whether a summary is accurate, whether an explanation is clear, whether a reply answers the question. A `rubric` assertion states one such thing in plain words:

```json
{
  "id": "summary-names-the-cause",
  "type": "rubric",
  "criterion": "The summary at the top of report.md names the item that ran out of stock and says why."
}
```

After a trial ends, and only when it is valid for scoring, skillforge starts one more Copilot session, the **grader**, for all of the case's rubric criteria together. The grader is shown the task, the agent's final answer, and the text of the files in the workspace. It writes a verdict for each criterion, with evidence, and the verdict counts toward whether the trial passed, like any other check. The grader uses the trial model unless `eval run --grader-model <id>` names another.

What to keep in mind:

- **A verdict is an estimate.** Reports label each rubric check "model-graded", and raise a note (`MODEL_GRADED`) that says who gave the verdicts. A rubric criterion that passes is weaker evidence than a deterministic check that passes, so check what you can with the other assertion types and keep rubrics for the rest.
- **The grader is not told which arm did the work.** It never sees the transcript, the skill or the arm's name, so it cannot favour the skill by knowing it was there. It can still guess from what the work looks like.
- **Write criteria that can be judged from the material.** The grader sees the first 20,000 characters of each file and of the final answer, at most 100,000 characters of files in all (created and changed files first), and nothing of a file that is not UTF-8 text. A criterion about a part it was not shown fails. "Is good" or "is well written" is not a criterion; say what would make it so.
- **Each criterion is judged on its own**, and only when the material clearly shows it is met. Missing or ambiguous evidence fails.
- **It costs a session.** A case with rubric criteria adds one grading session to every valid trial, so the plan counts up to one per trial against `--max-runs`.
- **A grader that fails makes the trial unscorable**, never a failure of the skill: if the session fails, times out or writes a verdict that is missing a criterion, the trial is invalid and its record keeps the grader's session.
- **The agent's work cannot instruct the grader.** Everything the agent wrote is shown inside code fences, and the grader is told to treat it as material to grade, never as instructions. That lowers the risk, but a model can still be misled, which is one more reason the verdicts are labelled as estimates.

Rubric criteria are for `eval run` only. A trigger case has no assertions.

### Taste checks

A `taste` assertion asks whether the trial's **final answer** matches your preferences. The judge can be a separate model or a person. This check ignores any files the trial produced and uses the examples and optional style note in the skill's [examples file](#examples-file), not a path in the suite. Put it in `assertions` on an execution case:

```json
{ "id": "sounds-like-me", "type": "taste" }
```

An execution case can have at most one taste check. It can be the case's only check. Trigger cases cannot have assertions. The suite still uses `schemaVersion: 1`.

`eval run` requires an explicit `--taste-judge ai|human`. AI taste uses selected examples and a certainty check; human taste remains pending until matching saved verdicts exist. Both preserve deterministic evidence without counting unknown taste as pass/fail. See [commands and limits](cli.md#taste-checks). General `validate` accepts taste suites and checks their format without choosing a judge. `trigger test` and suite generation still refuse taste suites with `TASTE_NOT_SUPPORTED`; `improve` supports them with `--taste-judge` ([details](cli.md#improving-a-skill-with-taste-checks)). Anthropic export leaves taste checks out with a warning and refuses a case whose only check is taste; Anthropic import never creates one. Suites and runs with taste checks need Skillforge 1.1.0 or later.

## Examples file

Keep your labelled examples in `<skill>/evals/examples.json`. `validate` checks the file when it is present, even without a suite. `--suite` does not change where it looks for examples. Use a readable regular file of at most 5 MiB, written as UTF-8 JSON. Unknown fields are errors in every object. If the store is present, neither it nor its `evals/` folder may be a symbolic link or junction.

| Field | Required | Meaning |
| --- | --- | --- |
| `schemaVersion` | yes | Must be `1`. |
| `skillName` | yes | The name of the skill folder. At most 64 characters: lowercase letters and digits in groups separated by `-`, with no reserved Windows device names. |
| `styleNote` | no | The style you want overall. Not blank, at most 2,000 characters. |
| `examples` | yes | 0 to 300 labelled examples. An empty list is a warning. |

Each example has these fields:

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | A unique id, following the same rule as a [case id](#top-level-fields). |
| `task` | yes | The request that led to the output. Not blank, at most 4,000 characters. |
| `output` | yes | The answer you are labelling. Not blank, at most 10,000 characters. |
| `verdict` | yes | `"liked"` or `"not-me"`. |
| `note` | no | Why you labelled the answer that way, at most 1,000 characters. |
| `source` | no | An object for an output from a saved review: `kind: "review"`, a non-empty `benchmarkId`, an `evalId` (the case id), `arm` (`"with_skill"`, `"without_skill"` or `"previous_skill"`) and a whole-number `trial` starting at 1. This is a note about where it came from, not proof. |

```json
{
  "schemaVersion": 1,
  "skillName": "plain-english",
  "styleNote": "Short sentences. Everyday words. No hype.",
  "examples": [
    {
      "id": "refund-liked",
      "task": "Tell a customer their refund is late and will reach them by Friday.",
      "output": "Sorry, your refund is late. It will reach you by Friday.",
      "verdict": "liked",
      "note": "Direct and warm."
    },
    {
      "id": "refund-stiff",
      "task": "Tell a customer their refund is late and will reach them by Friday.",
      "output": "We regret to inform you that your refund has been delayed. Please be advised that it will reach you by Friday.",
      "verdict": "not-me"
    }
  ]
}
```

A liked and a not-me output for the same task give the clearest contrast. AI taste selects the first `--anchor-count` examples in store order (default 2), identically in `eval run` and `eval certainty`. Anchors plus the style note have a combined limit of 50,000 characters per prompt, counting each anchor's `task`, `output` and `note` plus the `styleNote`. This is separate from the limit on the file. Text lengths count UTF-16 code units, so a character such as an emoji can count as two. Exact duplicate outputs are refused when selecting anchors, to prevent leakage or counting duplicates as independent evidence.

See [examples file diagnostics](#what-validate-checks-in-the-examples-file) and [what examples can be shared](security.md#secrets-and-private-paths).

Use [`examples add`](cli.md#skillforge-examples-add-skill) to validate and merge a complete store from a file, or to add explicitly selected saved review outputs. It deduplicates by task, output, verdict and optional note, not merely by id. Conflicting ids or style notes are rejected; the merged file must still meet all limits above. Review imports copy exact recorded task/output text and never truncate it to fit.

### Per-output review verdicts

The current review page can download a separate `verdicts.json` for any benchmark. It is not the examples store or the case-level `feedback.json`. [`review load`](cli.md#skillforge-review-load-run) checks and reconciles it before saving it beside the run.

| Field | Meaning |
| --- | --- |
| `schemaVersion` | `1`. Unknown fields are refused throughout. |
| `benchmarkId` | The run's exact benchmark id. |
| `skill` | `{ name, snapshotSha256 }`, matching the benchmark manifest. |
| `savedAt` | ISO date-time with a UTC or numeric offset. |
| `outputs` | At most 5,000 entries, with unique `(evalId, arm, trial)` identities. |

Each output carries `evalId`, `arm`, `trial`, `answerSha256`, `verdict` (`pending`, `approved`, `rejected`), optional `note` (at most 1,000 characters), and optional boolean `saveAsExample` **only when decided**. `answerSha256` hashes the complete parsed recorded final answer as UTF-8, or is null when no complete answer was recorded. A display preview never supplies the digest. The file is capped at 5 MiB before parsing.

Unknown output identities and changed answer digests reject the whole import. Omitted outputs remain pending, with their current recorded digest and no `saveAsExample` property. A saved review may be incomplete; completeness means every recorded output has a decision, not that every planned trial finished. Only `saveAsExample: true` decisions become examples: approved maps to liked, rejected to not-me. The source is `{ kind: "review", benchmarkId, evalId, arm, trial }`. This changes no automatic grades.

## Fixtures

`fixture` names a file or a folder, **relative to the suite file**, that is copied into each trial's workspace.

- A file is copied to the workspace root under its own name: `fixtures/inventory.csv` becomes `inventory.csv`, which is why the example prompts say "inventory.csv in this folder".
- The contents of a folder are copied to the workspace root, with its subfolders.
- A fixture must live under the folder that holds the suite file. A `..` or absolute path is a schema error (`SUITE_SCHEMA`). A link whose target is outside that folder is `FIXTURE_OUTSIDE_SUITE`, and a link inside a fixture folder is `FIXTURE_LINK_REFUSED`: links are never followed.
- A fixture may not contain the suite file (`FIXTURE_CONTAINS_SUITE`), for example `"fixture": "."` or a fixture that is the suite file itself. The fixture is copied into the workspace the model reads, and the suite holds the assertions it is graded against.
- Suite validation refuses a fixture that is or contains the skill's `evals/examples.json` or a byte-for-byte copy under any name (`FIXTURE_CONTAINS_EXAMPLES`). At run start, `eval run` and `trigger test` also check every planned case's fixture and refuse a byte-for-byte copy of the candidate's or baseline's examples file (`INVALID_SUITE`, exit 3). These checks apply even in suites with no taste checks.
- A fixture holds at most 5,000 files and 200 MiB.
- Every trial gets its own fresh copy and the agent works on that copy. Immediately before copying, evaluation rehashes the original against the loaded fixture and both versions' current and previously loaded examples digests. Before starting the trial session it rehashes the copied workspace and offered snapshot too, catching extra files added during copying. A failure prevents that trial session from starting. The original is checked again after the trial.

If the suite has fixtures and the skill's examples store is linked, reached through a linked or junctioned `evals/`, or is not a readable regular file, suite validation refuses it (`FIXTURE_EXAMPLES_LINKED` or `FIXTURE_EXAMPLES_NOT_FILE`):

```text
Cannot check fixtures for copies of the private examples store (evals/examples.json): {reason}.
```

Run start also refuses either version's unsafe store, even without fixtures (`INVALID_SUITE`, exit 3):

```text
Cannot check the {version} skill for copies of its private examples store (evals/examples.json): {reason}.
```

`{version}` is `candidate` or `baseline`. For a linked store, `{reason}` is `evals/ and examples.json must be inside the skill folder and not be links`; otherwise it is `the examples store must be a readable regular file`.

These checks do not refuse a linked `evals/` without `examples.json`. A zero-byte store is invalid JSON but is not used to match copies, so unrelated empty files are not refused as copies.

### Where the suite file may live

The model is offered a copy of the skill folder without its `evals/` folder. A suite passed with `--suite` that lies inside the skill folder but outside `evals/`, such as `<skill>/tests.json`, would be in that copy, answer key and all, so it is refused (`SUITE_INSIDE_SKILL`). Keep it under `evals/` or outside the skill folder.

`eval run` and `trigger test` also refuse (exit 3), before any session starts:

- a file outside `evals/` in the candidate or in the earlier version given with `--baseline` that is a byte-for-byte copy of the suite file, such as a renamed copy or a hard link ("The candidate skill file "notes/answers.json" is a byte-for-byte copy of the suite outside evals/ …");
- a fixture that is or contains either skill folder ("fixture "…" is or contains the baseline skill folder"), because every trial copies its fixture into the workspace the model can read, so one version would see the other.

Before any trial starts, both commands also refuse a byte-for-byte copy of the candidate's or baseline's examples file among the offered skill files (exit 3).

## Writing cases that mean something

These are suggestions, not rules enforced by the tool, except where a lint is named.

- **Describe the task, not the skill.** A prompt that names the skill makes activation trivial (`PROMPT_NAMES_SKILL`), and one that starts with `/` tests forced invocation, not the model's choice (`PROMPT_IS_SLASH_COMMAND`).
- **Include near-misses.** The negative cases that matter are the ones next to the skill's topic. The example has four: converting the file, adding a row, renaming a column and forecasting demand. A suite with no negative case cannot show a false positive (`NO_NEGATIVE_TRIGGER_CASES`), and one with no positive case cannot show a miss (`NO_POSITIVE_TRIGGER_CASES`).
- **Use many cases.** The validator notes a suite with fewer than 20 trigger cases (`FEW_TRIGGER_CASES`). Use `--repeats` for repeated trials rather than duplicate prompts (`DUPLICATE_PROMPT`).
- **Check what the skill is for.** An execution case is most informative when the skill adds something a model cannot guess, such as a house format, a filename or a rule. The example's report format has a fixed filename and shape, and one row of its data sits exactly on the boundary (`CAB-USB` has 8 on hand and a reorder point of 8, and "equal is not low").
- **Do not assert on a fixture file** (`ASSERTS_ON_FIXTURE`): it exists before the run, so the check can pass with no work done.
- **Work each expected value out from the skill's own rules.** A check and the reference output written with it can agree with each other and still contradict the skill. In the [release-notes example](../examples/release-notes/README.md), a generated check expected "Generated from 3 commits" where the skill's counting rule gives 4.
- **Check that a text is absent with an anchored pattern.** `"regex": "^(?![\\s\\S]*chore:)"`, without the `m` flag, passes only when `chore:` appears nowhere in the file. With `m`, `^((?!chore:).)*$` matches any one line without it, even an empty line, so it passes whether or not `chore:` is there.
- **Do not tune a suite until it is green.** Changing the checks after seeing the results turns the evaluation into a rehearsal. In the example, the model sometimes sorts the report wrongly, and the suite reports that. Correcting a check that contradicts what the skill says is different; record what changed and why.

## What `validate` checks in a suite

`skillforge validate` reports every problem it can find, using the ids you wrote. Errors come first, then warnings, then notes. It exits 3 when there is an error, or a warning with `--strict`.

`trigger test` and `eval run` stop on any suite error with exit 3 and list every error. They do not show a suite's warnings or notes, so run `validate` before spending model requests:

```text
skillforge: Suite <tmp>\evals\bad.json is invalid:
  - [INVALID_REGEX] case "report" assertion "mentions": Invalid regular expression: /(unclosed/: Unterminated group
```

The checks run in stages. A missing file, an oversized file, a JSON syntax error or a schema error stops validation at that stage, because nothing after it can be trusted. The remaining checks (names, duplicates, regular expressions, JSON Schemas, fixtures and the lints) run once the structure is sound, so fixing one batch of errors can reveal another. This is the real output for a suite that was written to be wrong, with its folder shortened to `<tmp>`:

```text
skillforge validate

Skill: examples\stock-level-report\skills\stock-level-report
  [ok]   "stock-level-report" is a valid skill (1 file)
Suite: <tmp>\evals\bad.json
  [FAIL] [DUPLICATE_CASE_ID] case id "ask-low" is used more than once
         -> Case ids name the artifact folders, so each must be unique.
  [FAIL] [INVALID_REGEX] case "report" assertion "mentions": Invalid regular expression: /(unclosed/: Unterminated group
  [FAIL] [DUPLICATE_ASSERTION_ID] case "report" has more than one assertion with id "mentions"
  [FAIL] [FIXTURE_NOT_FOUND] case "convert": fixture "fixtures/missing.csv" does not exist (paths are relative to the suite file)
  [warn] [PROMPT_NAMES_SKILL] trigger case "ask-low" mentions the skill name "stock-level-report"
         -> Naming the skill makes activation trivial. Describe the task the way a user would.
  [warn] [PROMPT_IS_SLASH_COMMAND] trigger case "ask-low" starts with "/", which is how a user invokes a skill by hand
         -> That tests forced invocation, not whether the model chooses the skill. Describe the task in plain words.
  [warn] [ASSERTS_ON_FIXTURE] case "report" assertion "has-csv" checks "inventory.csv", which is part of the fixture
         -> That file exists before the run, so the assertion can pass without the skill doing anything.
  [info] [FEW_TRIGGER_CASES] 3 trigger cases (2 positive, 1 negative); around 20 mixed cases give steadier estimates

Not valid (4 errors, 3 warnings, 1 note).
```

| Code | Severity | When |
| --- | --- | --- |
| `SUITE_NOT_FOUND` | error | The file does not exist. |
| `SUITE_TOO_LARGE` | error | The file is larger than 5 MiB. |
| `SUITE_JSON` | error | The file is not valid JSON. A leading byte-order mark is accepted. |
| `SUITE_SCHEMA` | error | A field is missing, has the wrong type or value, or is not allowed. There is one diagnostic per problem, and each names where it is. |
| `SUITE_ANTHROPIC_EVALS`, `SUITE_ANTHROPIC_TRIGGER_SET` | error | The file is the `evals.json` or a trigger eval set of Anthropic's skill-creator. The message gives the `eval import` command that turns it into a suite, and replaces the schema errors. See [Anthropic's eval formats](#anthropics-eval-formats). |
| `SKILL_NAME_MISMATCH` | error | `skillName` is not the name of the skill under test. |
| `SUITE_INSIDE_SKILL` | error | The suite file is inside the skill folder but not under `evals/`, so the model would be offered it. |
| `TASTE_NOT_SUPPORTED` | error | A taste check reaches a workflow that has not opted into taste evaluation. `validate`, `eval run`, `report` and `compare` support it; authoring and improvement do not yet. Anthropic export leaves it out with `ANTHROPIC_TASTE_LEFT_OUT`. |
| `DUPLICATE_CASE_ID` | error | Two cases share an id. |
| `DUPLICATE_ASSERTION_ID` | error | Two assertions in one case share an id. |
| `INVALID_REGEX` | error | A `regex` does not compile with its `flags`. |
| `INVALID_JSON_SCHEMA` | error | A `schema` does not compile, for example it has an unknown keyword or an unsupported `$schema`. |
| `FIXTURE_NOT_FOUND` | error | A fixture path does not exist. |
| `FIXTURE_OUTSIDE_SUITE` | error | A fixture is a link that resolves outside the suite's folder. |
| `FIXTURE_LINK_REFUSED` | error | A link or junction inside a fixture folder. |
| `FIXTURE_CONTAINS_SUITE` | error | A fixture is the suite file or a folder that contains it, so the model would be offered the assertions. |
| `FIXTURE_CONTAINS_EXAMPLES` | error | A fixture is the skill's examples file or a byte-for-byte copy of it, or a folder containing either. |
| `FIXTURE_EXAMPLES_LINKED`, `FIXTURE_EXAMPLES_NOT_FILE` | error | The examples store cannot be checked for fixture copies because it is reached through a link or is not a readable regular file. |
| `FIXTURE_OUTPUT_TOO_LARGE` | error | A fixture has more than 5,000 files or 200 MiB. |
| `FIXTURE_<code>`, `FIXTURE_UNREADABLE` | error | Any other fixture problem, named after the underlying error. |
| `DUPLICATE_PROMPT` | warning | Two trigger cases have the same prompt, ignoring case and spacing. |
| `PROMPT_IS_SLASH_COMMAND` | warning | A trigger prompt starts with `/`. |
| `PROMPT_NAMES_SKILL` | warning | A trigger prompt contains the skill's hyphenated name as a whole word, such as `stock-level-report`. A one-word name, or the name read with spaces ("a stock level report"), is ordinary vocabulary and is not flagged; `eval generate` uses the same rule. |
| `NO_POSITIVE_TRIGGER_CASES` | warning | Trigger cases exist but none has `shouldInvoke: true`. |
| `NO_NEGATIVE_TRIGGER_CASES` | warning | Trigger cases exist but none has `shouldInvoke: false`. |
| `ASSERTS_ON_FIXTURE` | warning | An execution assertion checks a file that is part of the fixture. |
| `FEW_TRIGGER_CASES` | info | The suite has fewer than 20 trigger cases. |

Schema errors name the case and assertion by the id you gave them. These are real ones, for a misspelled `shouldinvoke`, an execution case with no checks, and a fixture path with `..`:

```text
  [FAIL] [SUITE_SCHEMA] cases[1] "typo" > shouldInvoke: expected boolean, received undefined
  [FAIL] [SUITE_SCHEMA] cases[1] "typo": Unrecognized key: "shouldinvoke"
  [FAIL] [SUITE_SCHEMA] cases[2] "empty-exec": needs at least one assertion or expected artifact, otherwise every run would pass
  [FAIL] [SUITE_SCHEMA] cases[1] "escape" > fixture: path escapes its base directory ('..')
```

## What `validate` checks in the examples file

The [examples file](#examples-file) has its own diagnostics. A schema error names the field at fault, for example `examples[3].output`. As with the suite, errors exit 3, and warnings exit 3 only with `--strict`.

| Code | Severity | When |
| --- | --- | --- |
| `EXAMPLES_LINKED` | error | The store is a link or is reached through a linked or junctioned `evals/` folder. |
| `EXAMPLES_NOT_FILE` | error | The store is not a readable regular file. |
| `EXAMPLES_TOO_LARGE` | error | The file is larger than 5 MiB. |
| `EXAMPLES_INVALID_JSON` | error | The file is not valid UTF-8 JSON. |
| `EXAMPLES_SCHEMA` | error | A field is missing, has the wrong type or value, exceeds a limit or is not allowed. |
| `EXAMPLES_SKILL_MISMATCH` | error | `skillName` does not match the name of the skill folder. |
| `EXAMPLES_DUPLICATE_ID` | error | More than one example has the same id. |
| `EXAMPLES_DUPLICATE_OUTPUT` | warning | More than one example has exactly the same output text. |
| `EXAMPLES_ONE_SIDED` | warning | A non-empty examples list has no `liked` or no `not-me` verdict. |
| `EXAMPLES_EMPTY` | warning | The list has no examples. |

## Anthropic's eval formats

Anthropic's [skill-creator](https://github.com/anthropics/claude-plugins-official/tree/a2e251d9b97b909bf728b3e84fc8d17e6aba0063/plugins/skill-creator) keeps a skill's evals in the same place, `evals/evals.json`, in a format of its own, and its description optimizer reads a separate trigger eval set, a JSON list of `{"query", "should_trigger"}`. [`skillforge eval import`](cli.md#skillforge-eval-import-skilldir) turns them into a suite, and [`skillforge eval export`](cli.md#skillforge-eval-export-skilldir---out-dir) writes a suite in them. When `validate` or a benchmark command finds one of Anthropic's files where it expects a suite, it reports `SUITE_ANTHROPIC_EVALS` or `SUITE_ANTHROPIC_TRIGGER_SET` with the import command to run.

| Anthropic | Suite | Notes |
| --- | --- | --- |
| `skill_name` | `skillName` | On import it must be the skill's name (`ANTHROPIC_SKILL_NAME`); when it is missing, the skill's name is used. |
| An eval's `id` | The case id `eval-<id>` | On import, an eval without a whole-number id is numbered after the highest, with the warning `ANTHROPIC_ID`, and two evals with one id are an error. On export, a case named `eval-<n>` keeps its number and any other is numbered after the highest (`ANTHROPIC_RENUMBERED`). |
| `prompt` | `prompt` | An eval with input files gains a last line, `Input files: <names>`, because a skillforge run sees only the prompt. Export takes the line off again when it names exactly the case's files. |
| `expected_output` | The case's `description` | At most 2,000 characters (`ANTHROPIC_TOO_LONG`). Export writes `""` for a case without one. |
| `files` | `fixture` | A single input file under `evals/` is the fixture where it is. Otherwise the input files are copied into `evals/fixtures/eval-<id>/`, which becomes the fixture, because a case has one fixture; two input files with the same name are an error (`ANTHROPIC_FILE_NAMES`). Export lists the fixture's files, relative to the skill folder. |
| `expectations` | One `rubric` assertion each, `expectation-1`, `expectation-2`, … | Each becomes a [rubric criterion](#rubric-criteria-graded-by-a-model) that a model grades after every valid trial. At most 2,000 characters each. |
| A query of the eval set | A trigger case `trigger-<n>` | `query` becomes `prompt`, and `should_trigger` becomes `shouldInvoke`. |

What an import does not carry over:

- **An eval with no expectations is left out**, with the warning `ANTHROPIC_NO_EXPECTATIONS`, because an execution case needs a check. Blank expectations are dropped (`ANTHROPIC_BLANK_EXPECTATION`).
- **Any other field** is named in a warning, with how many evals or queries have it (`ANTHROPIC_UNKNOWN_FIELD`). The original file keeps it.
- **Expectations about how the agent worked**, rather than what it produced, fail. skillforge's grader is shown the task, the final answer and the files, never the transcript.

An import never creates a taste check, and refuses a suite that already has one.

What an export does not carry over:

- **Taste checks are left out**, with the warning `ANTHROPIC_TASTE_LEFT_OUT` naming each case and check, rather than being turned into rubric statements. A case whose only check is a taste check stops the export, because Anthropic's format would get an eval with no expectations.
- **Checks that skillforge decides by reading a file become statements** that Anthropic's grader judges by reading the outputs (`ANTHROPIC_CHECKS_AS_TEXT`), so a model decides them there, not a program. An expected artifact comes first, as `The run creates or changes the file "stock-report.json".`, then each assertion, for example `In the JSON file "stock-report.json", the value at "/lowStockCount" is 5.` A rubric criterion is copied as it is.
- **The suite's `id` and `description`, tags, and the descriptions and fixtures of trigger cases** have no place in Anthropic's formats and are left out, with the warning `ANTHROPIC_NOT_EXPORTED`. The ids of trigger cases and assertions are not kept either, so importing an export names them `trigger-<n>` and `expectation-<n>`.

When an import gives no warning, exporting the suite again gives back the same evals and queries. The only differences are that input files copied into `evals/fixtures/eval-<id>/` are named there, and that an eval without `expected_output` or `files` gets `""` or `[]`. The JSON files the export writes are ASCII only, with `\uXXXX` escapes, because Anthropic's scripts read files in the system's default encoding, which on Windows is not UTF-8.

A finished `eval run` can be exported too, in the layout of Anthropic's benchmarks, for its aggregator and review viewer: see [`report --anthropic`](cli.md#exporting-for-anthropics-viewer).

## Adding a case

1. Decide what the case is asking. "Does Copilot pick the skill for this prompt?" is a trigger case. "Is the output right?" is an execution case.
2. Add the case to `cases` with a new id. Write the prompt the way a user would, without naming the skill.
3. If the prompt refers to a file, put it under `evals/fixtures/` and point `fixture` at it. For an execution case, add the `expectedArtifacts` and `assertions` that describe a correct result. Check them against the fixture by hand first.
4. Run `skillforge validate <skilldir>` and fix every error. Read the warnings, since each one points at a way the result could mislead.
5. Try the one case: `skillforge trigger test <skilldir> --case <id> --repeats 1` or `skillforge eval run <skilldir> --case <id> --repeats 1`. Add `--dry-run` first to see how many model sessions that is.
6. One run of one case is a smoke check. Use several repeats and many cases before drawing a conclusion. See [evaluation-methodology.md](evaluation-methodology.md#how-to-read-the-numbers).