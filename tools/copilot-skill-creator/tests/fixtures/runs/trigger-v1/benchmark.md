# Skillforge benchmark `trigger-v1`

|  |  |
| --- | --- |
| Kind | Trigger test |
| Status | complete: 2 trials recorded |
| Skill | `demo-skill`, SKILL.md sha256 `a921e52c09f7` |
| Suite | `demo-suite`, sha256 `336f2d0d07cd` |
| Model | `claude-haiku-4.5` |
| Runtime | SDK 1.0.34, runtime 1.0.112, protocol 3 |
| Settings | 1 repeat, seed 7, concurrency 1, timeout 5.0 s, arms with\_skill, selection all cases |
| Premium requests | 0.66 (reported by 2 of 2 trials) |
| Started | 2026-01-01T00:00:00.000Z |
| Report generated | 2026-01-02T00:00:00.000Z |
| Tool | skillforge 0.0.0-test |

## Read this first

- **Note:** Each case ran 1 time. That is a smoke check; use --repeats 3 or more before comparing anything.
- **Note:** Only 2 trigger cases; about 20 mixed positive and negative prompts are recommended.

## Six separate questions

These are answered one by one and are deliberately not combined into a single quality score.

| Question | Answer | Basis and limits |
| --- | --- | --- |
| Was the skill offered to the model? | In all 2 with-skill trials the runtime listed exactly the expected skill. | Each trial's run.json records the runtime's skill catalog. |
| Was the skill actually invoked? | Across 2 valid with-skill trials: invoked in 1, not invoked in 1. | The runtime's skill.invoked events, shown under each trial. A skill that was injected rather than chosen (forced) is not counted as triggering. |
| Did it use the skill's own files? | 0 of 1 trial that used the skill also read a file from its folder. | Successful view calls on files inside the skill folder. Reading a file does not show its instructions were followed. |
| Did it complete the task? | Not measured: a trigger test checks activation, not whether the task was done. | An A/B evaluation (skillforge eval run) checks the files each run produces. |
| Did it do better than no skill? | Not measured: a trigger test has no baseline arm. | An A/B evaluation (skillforge eval run) runs each case with and without the skill. |
| Did it cause side effects? | No permission request was denied; in the trials' sandbox workspaces: 0 files created, 0 modified, no fixture file deleted. | What the permission callback and the workspace comparison observed. The counts describe each trial's own disposable workspace; the source fixture is checked again after every trial, and a trial that changed it is reported as invalid. This is not an operating-system sandbox audit. |

## Trigger results

2 of 2 trials were graded. Forced trials (0) and invalid trials (0) are reported but never enter the matrix. A metric shows n/a where its denominator is zero.

| Metric | Value | Basis |
| --- | --- | --- |
| Precision | 100% | TP / (TP + FP) = 1 / 1 |
| Recall | 100% | TP / (TP + FN) = 1 / 1 |
| Specificity | 100% | TN / (TN + FP) = 1 / 1 |
| F1 | 100% | 2 TP / (2 TP + FP + FN) = 2 / 2 |

|  | Skill invoked | Skill not invoked |
| --- | --- | --- |
| Should invoke | TP 1 | FN 0 |
| Should not invoke | FP 0 | TN 1 |

### By case

| Case | Should invoke | Invoked | Not invoked | Forced | Invalid | As expected | Pattern | Prompt |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `t-pos` | yes | 1 | 0 | 0 | 0 | 1/1 | always invoked | Build the demo report from the CSV export. |
| `t-neg` | no | 0 | 1 | 0 | 0 | 1/1 | never invoked | What is the capital of France? |

## Trials

### Every trial

| Case | Arm | Trial | Run status | Skill activation | Result | Wall time | Tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `t-pos` | With skill | 1 | completed | invoked | TP | 0.0 s | 1,050 |
| `t-neg` | With skill | 1 | completed | not invoked | TN | 0.0 s | 1,050 |

## About these numbers

These are observed counts. No confidence intervals or significance tests are computed, and trials of one case are repeats of the same prompt, not independent samples.

This report is derived from the run artifacts in the same folder (`manifest.json`, and each trial's `run.json` and `grading.json`). `skillforge report <run-folder>` regenerates it.
