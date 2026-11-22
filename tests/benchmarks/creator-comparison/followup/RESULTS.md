# Fresh creator head-to-head: no overall winner

**Skillforge led 3–2 on Copilot; Anthropic’s skill-creator led 6–5 on Claude Code.** Each comparison now covers all six paired cases. Each native creator improved on its own host’s empty control by one correct answer out of six. With three independent briefs and opposite directions on the two hosts, this study does **not** establish overall superiority or parity.

| Execution host | Skillforge skill offered | Anthropic skill offered | No skill | Direct creator comparison on the same cases |
|---|---:|---:|---:|---|
| GitHub Copilot | 3/6 | 2/6 | 2/6 | Skillforge 3, Anthropic 2 on six pairs |
| Claude Code | 5/6 | 6/6 | 5/6 | Skillforge 5, Anthropic 6 on six pairs |

These are **correct outputs**, not counts of files or skill invocations. Both rows used the preregistered Haiku 4.5 model on that host.

**Correction:** The original Claude Code attempt on `signal-debounce-a` with the Skillforge skill reported success after nine turns; the benchmark excluded it solely for exceeding an eight-turn ceiling. At the requester's direction, the benchmark no longer passes a turn limit or rejects a successful result for its turn count. That one case was **re-executed**, not retroactively regraded. The replacement automatically selected the same frozen skill, finished in **five turns**, and passed the independent content and ordering checks. The prompt, fixture, model, tools, time and budget were unchanged. Only the replacement counts in the corrected scores; both attempts count toward cost. The other 35 final observations were not rerun, so this is not a new experiment with every arm run uncapped.

## What differed on the same cases

Results are ordered **Skillforge / Anthropic / no skill**. A lift is the difference in percentage points on matched cases, with one shared no-skill control per host and case.

| Brief | Copilot correctness | Claude Code correctness | Skillforge minus Anthropic: Copilot / Claude |
|---|---|---|---:|
| Signal debouncing | 0/2 · 0/2 · 0/2 | 2/2 · 2/2 · 2/2 | 0 / 0 |
| Seat rotation | 1/2 · 0/2 · 0/2 | 1/2 · 2/2 · 1/2 | +50 / −50 |
| Folder roll-up | 2/2 · 2/2 · 2/2 | 2/2 · 2/2 · 2/2 | 0 / 0 |

Seat rotation accounts for the entire observed creator difference on both hosts. On each host the creators tied on five cases. Only Skillforge passed the remaining Copilot case; only Anthropic passed the remaining Claude Code case.

| Equal-weight mean over briefs | Copilot | Claude Code |
|---|---:|---:|
| Skillforge minus Anthropic | +16.7 pp | −16.7 pp |
| Skillforge minus no skill | +16.7 pp | 0 pp |
| Anthropic minus no skill | 0 pp | +16.7 pp |

With two graded cases per brief, the raw six-pair differences and the equal-weight brief means agree. The four-way comparison of **native** lifts uses all six cases: `(3/6 − 2/6) − (6/6 − 5/6) = 0 pp`. That describes this sample; it does not establish parity. The conditional 95% bounded interval over just three brief means spans **−100 to +100 pp** on each creator contrast, well beyond the preregistered ±10 pp threshold. There are no missing grades in the amended comparison, so the missing-as-failure sensitivity calculation is identical.

## Selection, delivery, and cost are separate outcomes

- **Automatic selection on Copilot:** Skillforge 5/6, Anthropic 5/6. On **Claude Code:** Skillforge 2/6, Anthropic 5/6. Each denominator counts that host's six effective trials, not both attempts at one case. Non-selection did not disqualify an otherwise valid output. There were no negative trigger prompts, so these are not specificity scores.
- **Delivery:** All **36/36 effective final trials** delivered the required file. Strict file contents and ordering made the difference.
- **Cost:** Copilot reported **46.700795 AI credits** across 21 sessions: 9.788150 authoring; 12.031400 for Skillforge-offered finals, 12.349445 for Anthropic-offered finals, and 12.531800 for controls. Claude reported **$0.52209005 API-equivalent** across 22 executions: $0.090480 authoring and $0.43161005 evaluation. The latter includes the original attempt ($0.04466845) and the additional run ($0.03289470). Its actual subscription charge is unknown. Development diagnostics are not study sessions or part of these totals.

## What was repaired and verified

The runner previously treated native `system:thinking_tokens` progress as a model message and rejected Claude’s text-only skill supplement after a successful `Skill` call. Both were captured in a real development run. The parser now accepts a validated progress counter as bookkeeping and permits one same-session text supplement immediately after the matching successful invocation. Neither supplies activation, output, or billing evidence. Replayed messages, synthetic tool results, foreign skills and unmatched tool-call IDs remain invalid.

Independent regressions failed on the original parser and passed after the repair. A separate live development run loaded the pinned official creator, wrote a passive skill, and ended normally on the repaired parser. A native execution canary also used a generated development skill to produce the independently expected output. None of those inputs or results was part of the holdout.

The follow-up used **three different task families**, not new values inserted into the first study’s cases. There were 3 development cases, 6 committed final cases, and 6 fresh drafts: one from each real creator per brief, with no questions, repairs, or human edits. All six drafts were locked before final access. There are **42 registered slots and 43 actual executions**: six authoring sessions and 37 executions for 36 final slots. Both creators’ skills ran unmodified on both hosts. All 36 scores in the corrected comparison were independently verified from files on disk. No inputs, answers, candidate outputs, transcripts, or credentials are in the public evidence.

## Verify the numbers without a provider

The [original registration](native-registration.json) and [42 original receipts](native-receipts.json) are unchanged. The separate [uncapped rerun receipt](native-rerun.json) binds the new attempt to the prior receipt, frozen candidate, case and draft lock. The [full analysis](native-results.json) contains the original and corrected results; it uses the [public case digests](commitment.json) and the [independent grader](pack.mjs). Both replays are offline:

```powershell
node .\tests\benchmarks\creator-comparison\followup\native-analysis.mjs
node .\tests\benchmarks\creator-comparison\followup\native-analysis.mjs --original
```

This replays only the reached outcomes and starts no sessions. Registration SHA-256: `59dcca90a8787225e8609e29333ee52291554829932e402d8f5187abba6b2a0a`; holdout commitment: `7a3424ce82d9fd47206d92cf3723b85f7f48374c80ff8c34e868af19ed6d5d46`. The [earlier study](../RESULTS.md) is preserved separately and is not pooled with this one. Any future claim after changing a creator should use another fresh holdout.

The optional automation path in `operator.mjs` was not used for these results, and its open review findings do not affect them. The native run, independent on-disk regrading, and public replay above do not depend on it.
