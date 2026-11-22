# Skillforge benchmark `execution-version-v1`

|  |  |
| --- | --- |
| Kind | A/B evaluation |
| Status | complete: 2 trials recorded |
| New version | `stock-count`, SKILL.md sha256 `224035c941bb` |
| Previous version | `stock-count`, store snapshot `20251231-230000-aec1d0fd`, snapshot sha256 `aec1d0fd997e` |
| Suite | `stock-count-suite`, sha256 `6ec3cf97ca58` |
| Model | `claude-haiku-4.5` |
| Runtime | SDK 1.0.34, runtime 1.0.112, protocol 3 |
| Settings | 1 repeat, seed 7, concurrency 1, timeout 60.0 s, arms with\_skill, previous\_skill, selection all cases |
| Premium requests | 0.66 (reported by 2 of 2 trials) |
| Started | 2026-01-01T00:00:00.000Z |
| Report generated | 2026-01-02T00:00:00.000Z |
| Tool | skillforge 0.0.0-test |

## Read this first

- **Note:** Each case ran 1 time. That is a smoke check; use --repeats 3 or more before comparing anything.

## Six separate questions

These are answered one by one and are deliberately not combined into a single quality score.

| Question | Answer | Basis and limits |
| --- | --- | --- |
| Was the skill offered to the model? | In all 1 new-version trial the runtime listed exactly the expected skill. | Each trial's run.json records the runtime's skill catalog. |
| Was the skill actually invoked? | Across 1 valid new-version trial: invoked in 1, not invoked in 0. | The runtime's skill.invoked events, shown under each trial. A skill that was injected rather than chosen (forced) is not counted as triggering. |
| Did it use the skill's own files? | 0 of 1 trial that used the new version also read a file from its folder. | Successful view calls on files inside the skill folder. Reading a file does not show its instructions were followed. |
| Did it complete the task? | With the new version, 1 of 1 scored trial passed every check (100%). | Deterministic checks on the files the run produced, listed under each trial. A final answer alone never counts as success. |
| Did the new version beat the previous version? | Pass rate 100% for the new version and 0% for the previous version (+100 pp), from 1 and 1 scored trials. Of 1 paired (case, trial) comparison: only the new version passed 1, only the previous version passed 0, both passed 0, neither passed 0. | Pass rates of the two arms over the same cases. Observed counts only: no significance is claimed. |
| Did it cause side effects? | No permission request was denied; in the trials' sandbox workspaces: 2 files created, 0 modified, no fixture file deleted. | What the permission callback and the workspace comparison observed. The counts describe each trial's own disposable workspace; the source fixture is checked again after every trial, and a trial that changed it is reported as invalid. This is not an operating-system sandbox audit. |

## Evaluation results

|  | New version | Previous version |
| --- | --- | --- |
| Trials | 1 | 1 |
| Scored (valid) | 1 | 1 |
| Invalid, not scored | 0 | 0 |
| Passed every check | 1/1 (100%) | 0/1 (0%) |
| Mean score (share of checks passed) | 1.00 | 0.50 |
| Mean wall time (scored trials) | 16.0 s | 16.0 s |
| Mean tokens (trials reporting) | 1,050 | 1,050 |
| Premium requests (all trials) | 0.33 | 0.33 |
| Skill activation (all trials) | invoked 1, not invoked 0, forced 0, unknown 0 | invoked 1, not invoked 0, forced 0, unknown 0 |

### New version compared with previous version

|  | Difference (new minus previous) |
| --- | --- |
| Pass rate | +100 pp |
| Mean score | +0.50 |
| Mean wall time | 0.0 s |
| Mean tokens | 0 |
| Paired (case, trial) comparisons | 1 pairs: only the new version passed 1, only the previous version passed 0, both passed 0, neither passed 0; 0 could not be paired |

With the new version, by how it was activated: invoked, 1 passed and 0 failed; not invoked, 0 passed and 0 failed; forced, 0 passed and 0 failed.

### By case

| Case | New version | Previous version | Difference | Checks that failed (new version) | Prompt |
| --- | --- | --- | --- | --- | --- |
| `count-items` | 1/1 (100%) | 0/1 (0%) | +100 pp | none | Count the items in inventory.csv and save the stock count report. |

## Trials

### Every trial

| Case | Arm | Trial | Run status | Skill activation | Result | Wall time | Tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `count-items` | New version | 1 | completed | invoked | passed every check | 16.0 s | 1,050 |
| `count-items` | Previous version | 1 | completed | invoked | failed item-count | 16.0 s | 1,050 |

## About these numbers

These are observed counts. No confidence intervals or significance tests are computed, and trials of one case are repeats of the same prompt, not independent samples.

This report is derived from the run artifacts in the same folder (`manifest.json`, and each trial's `run.json` and `grading.json`). `skillforge report <run-folder>` regenerates it.
