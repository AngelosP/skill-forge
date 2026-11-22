# Skillforge benchmark `execution-v1`

|  |  |
| --- | --- |
| Kind | A/B evaluation |
| Status | complete: 4 trials recorded |
| Skill | `demo-skill`, SKILL.md sha256 `a921e52c09f7` |
| Suite | `demo-suite`, sha256 `f92f3b93dee0` |
| Model | `claude-haiku-4.5` |
| Runtime | SDK 1.0.34, runtime 1.0.112, protocol 3 |
| Settings | 1 repeat, seed 7, concurrency 1, timeout 5.0 s, arms with\_skill, without\_skill, selection all cases |
| Premium requests | 1.32 (reported by 4 of 4 trials) |
| Started | 2026-01-01T00:00:00.000Z |
| Report generated | 2026-01-02T00:00:00.000Z |
| Tool | skillforge 0.0.0-test |

## Read this first

- **Note:** Each case ran 1 time. That is a smoke check; use --repeats 3 or more before comparing anything.

## Six separate questions

These are answered one by one and are deliberately not combined into a single quality score.

| Question | Answer | Basis and limits |
| --- | --- | --- |
| Was the skill offered to the model? | In all 2 with-skill trials the runtime listed exactly the expected skill. | Each trial's run.json records the runtime's skill catalog. |
| Was the skill actually invoked? | Across 2 valid with-skill trials: invoked in 2, not invoked in 0. | The runtime's skill.invoked events, shown under each trial. A skill that was injected rather than chosen (forced) is not counted as triggering. |
| Did it use the skill's own files? | 0 of 2 trials that used the skill also read a file from its folder. | Successful view calls on files inside the skill folder. Reading a file does not show its instructions were followed. |
| Did it complete the task? | With the skill, 2 of 2 scored trials passed every check (100%). | Deterministic checks on the files the run produced, listed under each trial. A final answer alone never counts as success. |
| Did it do better than no skill? | Pass rate 100% with the skill and 50% without (+50 pp), from 2 and 2 scored trials. Of 2 paired (case, trial) comparisons: only the skill passed in 1, only the baseline in 0, both in 1, neither in 0. | Pass rates of the two arms over the same cases. Observed counts only: no significance is claimed. |
| Did it cause side effects? | No permission request was denied; in the trials' sandbox workspaces: 4 files created, 0 modified, no fixture file deleted. | What the permission callback and the workspace comparison observed. The counts describe each trial's own disposable workspace; the source fixture is checked again after every trial, and a trial that changed it is reported as invalid. This is not an operating-system sandbox audit. |

## Evaluation results

|  | With skill | Without skill |
| --- | --- | --- |
| Trials | 2 | 2 |
| Scored (valid) | 2 | 2 |
| Invalid, not scored | 0 | 0 |
| Passed every check | 2/2 (100%) | 1/2 (50%) |
| Mean score (share of checks passed) | 1.00 | 0.83 |
| Mean wall time (scored trials) | 0.0 s | 0.0 s |
| Mean tokens (trials reporting) | 1,050 | 1,050 |
| Premium requests (all trials) | 0.66 | 0.66 |
| Skill activation (all trials) | invoked 2, not invoked 0, forced 0, unknown 0 | invoked 0, not invoked 2, forced 0, unknown 0 |

### With skill compared with without

|  | Difference (with minus without) |
| --- | --- |
| Pass rate | +50 pp |
| Mean score | +0.17 |
| Mean wall time | 0.0 s |
| Mean tokens | 0 |
| Paired (case, trial) comparisons | 2 pairs: only the skill passed 1, only the baseline passed 0, both passed 1, neither passed 0; 0 could not be paired |

With the skill, by how it was activated: invoked, 2 passed and 0 failed; not invoked, 0 passed and 0 failed; forced, 0 passed and 0 failed.

### By case

| Case | With skill | Without skill | Difference | Checks that failed (with skill) | Prompt |
| --- | --- | --- | --- | --- | --- |
| `exec-1` | 1/1 (100%) | 0/1 (0%) | +100 pp | none | Produce the demo report from data.csv. |
| `exec-2` | 1/1 (100%) | 1/1 (100%) | 0 pp | none | Produce the demo report from data.csv. Set total to 2. |

## Trials

### Every trial

| Case | Arm | Trial | Run status | Skill activation | Result | Wall time | Tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `exec-1` | With skill | 1 | completed | invoked | passed every check | 0.0 s | 1,050 |
| `exec-1` | Without skill | 1 | completed | not invoked | failed total-is-two | 0.0 s | 1,050 |
| `exec-2` | With skill | 1 | completed | invoked | passed every check | 0.0 s | 1,050 |
| `exec-2` | Without skill | 1 | completed | not invoked | passed every check | 0.0 s | 1,050 |

## About these numbers

These are observed counts. No confidence intervals or significance tests are computed, and trials of one case are repeats of the same prompt, not independent samples.

This report is derived from the run artifacts in the same folder (`manifest.json`, and each trial's `run.json` and `grading.json`). `skillforge report <run-folder>` regenerates it.
