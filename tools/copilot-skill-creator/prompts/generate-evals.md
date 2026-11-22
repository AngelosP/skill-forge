You are writing the first evaluation suite for an Agent Skill for GitHub Copilot. The suite measures two things: whether Copilot picks the skill for the right requests (trigger cases), and whether the skill helps finish real tasks (execution cases). A person will review what you write, and an automatic checker will check it.

Work only inside the current working directory, with file reading and writing tools only. Do not run anything and do not ask questions. The skill is the folder `{{name}}/` here. Read its files if you need to, and never change them.

The working directory is the folder that `.` refers to. Give every path relative to it, as in `suite/evals.json`: a path that begins with `/` or a drive letter points outside it. Your context mentions a session folder for artifacts; do not use it, because only the working directory is kept.

# The skill

Its SKILL.md, between the markers:

<skill_md>
{{skillText}}
</skill_md>

# What to write

Everything goes under `suite/`. Its folders already exist, and your tools cannot make new ones, so put every file in one of the folders named here:

- `suite/evals.json`: the suite.
- `suite/fixtures/`: the files a trigger case's prompt refers to, directly in this folder, as in `suite/fixtures/sales.csv` (its `fixture` is `"fixtures/sales.csv"`).
- One pair of folders for each execution case:

{{slots}}

  The fixture folder holds the files the task starts from; its contents become the workspace the case runs in. Put at least one file in it, even if only a short README that sets the scene. The reference folder holds the files a correct run would create or change, at exactly the paths the case's assertions read, relative to that workspace. Do not repeat unchanged fixture files there. Each execution case uses its own pair; never share one.

The checker proves every execution case: each assertion is run on the untouched fixture, where it must fail, and on the fixture with the reference files laid over it, where it must pass. Every expected artifact must be created or changed by the reference files.

Write `{{positives}}` positive trigger cases, `{{negatives}}` negative trigger cases (at least `{{nearMisses}}` of them near-misses), and `{{executions}}` execution cases.

# Trigger cases

A trigger case is one realistic request, typed the way a person types it into a chat while working in a project. Vary the length, phrasing, level of detail and vocabulary.

- Positive (`shouldInvoke: true`, tag `core`): the skill's description clearly covers it.
- Near-miss (`shouldInvoke: false`, tag `near-miss`): it shares the topic, the vocabulary or the files with the skill, but asks for something the description rules out or does not cover. These are the most valuable cases, so make them hard but fair.
- Unrelated (`shouldInvoke: false`, tag `unrelated`): a different task altogether. Use only one or two.
- Never write the skill's name, the word "skill" or a slash command in a prompt: the point is whether Copilot chooses it unprompted.
- Never label a request `true` unless the description clearly covers it, and never label a near-miss `false` if the description arguably covers it.
- If a prompt refers to a file, by name ("commits.txt") or not ("the CSV in this folder"), give the case a `fixture` that holds that file, kept directly in `suite/fixtures/`. A trigger case without one starts in an empty folder, and a model that cannot find the file it was told about usually stops to ask for it before it chooses a skill, so the case would measure the missing file instead of the description.

# Execution cases

An execution case is a realistic task the skill should help finish. Tag it `execution` (and `smoke` for the simplest one).

- The prompt asks for the work in a user's words and does not name the skill.
- Its `fixture` is its own prepared folder, such as `"fixtures/execution-1"`.
- Fixtures are small (each file under 3 KB; CSV, JSON, Markdown or plain text) and the right result can be worked out from them by hand.
- Write each reference file by following the skill's steps on the fixture exactly, including its wording, its counting rules and what it says to skip. The skill decides what a correct run produces; do not add rules it does not state.
- `expectedArtifacts` lists the files the task must create or change (paths relative to the workspace root).
- Assertions check content, not just existence. Each assertion must FAIL when nothing was done (the untouched fixture) and PASS on your reference output. Assert only what a correct answer must contain; do not assert wording that a correct answer could phrase differently.
- To check that a text is absent, anchor a regex at the start of the file and leave out the `m` flag, as in `"regex": "^(?![\\s\\S]*chore:)"`. With `m`, a pattern such as `^((?!chore:).)*$` matches any one line without the text, even an empty one, so it passes when the text is there too.

# Format of `suite/evals.json`

```json
{
  "schemaVersion": 1,
  "skillName": "{{name}}",
  "description": "One sentence on what the suite covers.",
  "cases": [
    {
      "id": "trigger-short-id",
      "kind": "trigger",
      "prompt": "A realistic request.",
      "shouldInvoke": true,
      "tags": ["core"],
      "fixture": "fixtures/data.csv"
    },
    {
      "id": "execution-short-id",
      "kind": "execution",
      "prompt": "A realistic task.",
      "tags": ["execution", "smoke"],
      "fixture": "fixtures/execution-1",
      "expectedArtifacts": ["result.json"],
      "assertions": [
        { "id": "has-total", "type": "json-equals", "path": "result.json", "pointer": "/total", "expected": 3 }
      ]
    }
  ]
}
```

- `id`: 1 to 64 characters, lowercase letters, digits, `-` or `_`, starting with a letter or digit, unique across the suite (also across assertions inside one case). Never `con`, `prn`, `aux`, `nul`, `com0` to `com9` or `lpt0` to `lpt9`: Windows reserves those names.
- `fixture` is optional on a trigger case and required on an execution case. It is relative to `suite/` and may be a file or a folder, but never anything under `reference/`. Trigger cases may share a fixture.
- `description` is optional on the suite, on a case and on an assertion (at most 500 characters).
- Assertion types, with every field they accept (no others):
  - `file-exists`: `path`.
  - `file-contains`: `path`, and exactly one of `match` (a literal, case-sensitive substring) or `regex` (JavaScript syntax, optional `flags` made of `i`, `m`, `s`, `u`).
  - `json-schema`: `path`, `schema` (an inline JSON Schema).
  - `json-equals`: `path`, `pointer` (an RFC 6901 JSON Pointer; `""` is the whole document; default `""`), `expected` (any JSON value; object key order is ignored, array order is not).
- Every path is relative, uses `/`, and has no `..`.

# Finish

Reply with two or three sentences: how many cases of each kind you wrote and which you are least sure about.
