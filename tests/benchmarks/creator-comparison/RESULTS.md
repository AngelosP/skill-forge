# Creator comparison: Skillforge vs. no skill measured; creator head-to-head not measured

On six held-out tasks run on Copilot, **offering a stock Skillforge 0.2.0 skill produced five correct outputs; no skill produced one**. Both arms delivered all six files. The difference was in the contents, not whether a file appeared. **No Anthropic-authored skill reached evaluation**, so this run cannot establish which creator produces better skills.

## Paired correctness on Copilot

Each cell is the number of cases that passed every independent content, ordering and destination check. Each pair used the same case in separate fresh sessions with `claude-haiku-4.5`. The two cases per brief and the order of the arms were fixed in advance.

| Independent brief | Skillforge skill offered | No skill | Paired lift |
|---|---:|---:|---:|
| Recipe scaling | 2/2 | 0/2 | +100 percentage points |
| Calendar conflicts | 2/2 | 1/2 | +50 percentage points |
| Bibliography indexing | 1/2 | 0/2 | +50 percentage points |
| **Total** | **5/6** | **1/6** | **+66.7 percentage points** |

- Four pairs passed only with the skill, one passed in both arms, and one passed in neither. None passed only without the skill.
- **Selection:** Copilot automatically invoked the offered skill in 6/6 cases. There were no negative selection prompts, so this is not a specificity or overall trigger-quality estimate.
- **Delivery:** 6/6 files delivered in each arm; no missing files, unsafe outputs or timeouts in the twelve graded trials. Invocation and delivery did not count toward correctness.
- **Uncertainty:** The three equally weighted brief effects ranged from +50 to +100 points. The preregistered conditional 95% interval was **−90.2 to +100 points**. It spans both sides of the 10-point threshold. This result describes the six observed cases; it does not establish a general advantage. All six pairs were observed, so the started-missing-as-failure sensitivity result is unchanged.

## Why there is no creator-to-creator result

The original Claude control check incorrectly rejected three plugins shipped in the pinned Claude Code binary. The fix verifies each native plugin's name, `builtin` path and `name@builtin` source instead of disabling it or accepting arbitrary plugins. On the real host, the control had zero model-visible skills; the other arm saw only its requested skill. Both retained the same native privacy protections. The pinned official Anthropic creator also passed this no-model-turn check using the existing native sign-in.

The subsequent **first real Anthropic authoring attempt** stopped for a different reason. After its prompt was released, the runner rejected a stream frame it could not attribute to an ordinary model or tool message (`linked or synthetic message`). It stopped the owned process without obtaining an eligible draft, a confirmed served model or a terminal usage total. The receipt is marked `infra-invalid:contamination`: this is a harness classification, **not** evidence that the author produced a wrong answer or that data escaped.

The operator retained the $10 reservation for that unknown charge; **this is not a claim that $10 was spent**. That left $2 of the separate $12 Claude budget available, below the reservation used for another command. The remaining Claude dispatches were not made. The failed slot was not retried. The preregistered single-eligible-candidate branch still allowed each Skillforge skill and its matched no-skill control to run on Copilot in their original relative order.

| Stage | Scheduled | Started | Observed outcome |
|---|---:|---:|---|
| Skillforge authoring | 3 | 3 | Three first drafts validated and frozen; no repairs |
| Anthropic authoring | 3 | 1 | One infrastructure-invalid; two not started for budget |
| Copilot finals | 18 | 12 | Twelve graded; six Anthropic offerings had no candidate |
| Claude finals | 18 | 0 | Six offerings had no candidate; twelve other slots not started for budget |
| **Total** | **42** | **16** | **All 42 dispositions recorded, no unplanned retries** |

Stock Skillforge used **35.508705 measured Copilot AI credits**: 9.598510 for authoring, 13.273715 for skill-offered finals and 12.636480 for controls. The actual Claude charge is **unknown**. These are different units and are not pooled. Within-host lifts for Anthropic, a difference of native lifts, and the primary common-host creator contrast have **zero observed pairs**, not a zero effect.

## Evidence and replay

The [frozen protocol](README.md), [preregistration](preregistration.json), [case commitments](commitment.json) and [pre-authoring execution amendment](execution-amendment.json) document what was held constant and the user's decision to treat 1,500 Copilot credits as a monitored threshold, not a hard-cap requirement. The [original preflight report](preflight-report.json) predates the study and is not the final result. The [normalized receipts](receipts.json) and [final JSON report](results.json) contain only the public evidence; no held-out answers, participant outputs or transcripts are published.

Rebuild the final report **without sending a prompt**, from this directory in PowerShell:

```powershell
node .\study.mjs report --receipts-root (Get-Location).Path receipts.json
```

Keep the failed and unstarted arms in the denominator accounting. Diagnose the authoring transport on development material before another comparison. These final cases have now been scored: use a **new holdout and analysis lock** for a new claim, rather than rerunning or tuning on these answers.
