# Why Skillforge missed one Claude Code case

**The gap was in seat assignment, not file delivery.** In the [original head-to-head](../followup/RESULTS.md), Claude wrote the expected file with the right keys, roster order and a valid permutation of seats, but assigned three guests to the wrong seats. Its only tool calls were `Read` and `Write`; it never invoked the offered Skillforge skill. With Anthropic's skill, the calls were `Read`, `Skill`, `Write` and the answer was correct. The no-skill control also answered correctly, so the missed invocation is an observation, not proof of causation.

**Product decision:** keep a small change to [Skillforge's first-draft prompt](../../../../tools/copilot-skill-creator/prompts/author.md). It now asks for a description that says when the user needs the skill, in the user's terms, rather than describing a sequence of file operations. A relevant filename can still be a useful cue. This aligns `create` with its existing [description optimizer](../../../../tools/copilot-skill-creator/prompts/propose-description.md). It doesn't force selection, change the validator, or add a model session. The change helped on one fresh panel; **it did not establish parity with Anthropic**. A later sentence asking for exact formulas (Panel 3) is also kept. A sentence asking descriptions to name concrete cues (Panel 5) made loading worse and was removed.

## Panel 1: intent-first descriptions

Same public brief and authoring model as the original study; one new draft, no repairs. Six new positive cases tested the exact output file and every guest's seat in the original roster order. Two near misses tested **selection only**. Each positive was run on all three skills in fresh Claude Code sessions; all six arm orders were used.

| Skill offered | Correct output | Automatically selected on positives | Selected on near misses |
|---|---:|---:|---:|
| Original Skillforge | 3/6 | 6/6 | 0/2 |
| Intent-first Skillforge | 5/6 | 6/6 | 0/2 |
| Frozen Anthropic reference | 6/6 | 6/6 | Not tested |

The revised draft gained two cases and lost none against the original. All 18 positive trials delivered files. Since automatic selection was identical across arms here, the two extra passes **cannot be attributed to improved selection**. These are whole, model-generated drafts, not identical bodies with just their descriptions swapped.

## Confirmation: would more procedural guidance help?

A development example showed why a check of counts, ranges and even seat uniqueness is insufficient: swapping two guests' destinations preserves all three properties. We tested [one additional authoring instruction](confirmation/treatment.json) asking for an explicit state transition, an intermediate worked state where helpful, and an independent content check. The intent-first rules stayed unchanged. The resulting candidate was frozen before opening a separate panel with six different move sequences and two new near misses.

| Skill offered | Correct output on eligible positives | Automatically selected on eligible positives | Selected on near misses |
|---|---:|---:|---:|
| Same intent-first Skillforge draft | 3/6 | 1/6 | 0/2 |
| Skillforge with extra state-check guidance | 1/5 | 0/5 | 0/2 |
| Same frozen Anthropic reference | 5/5 | 4/5 | Not tested |

All 18 positive slots started. Two streams contained synthetic text the runner could not attribute: one for the state-check candidate and one for Anthropic, on **different** cases. They were not graded or rerun, and their selection is unknown. Both had terminal usage and clean shutdown; neither was rejected for its turn count. On the five cases with results for both Skillforge drafts, the extra instruction scored **1/5 versus 3/5**. On the five cases comparable between intent-first Skillforge and Anthropic, the scores were **2/5 versus 5/5**. The extra instruction was **removed**, not promoted.

## Panel 3: exact formulas once the skill is loaded

Every Skillforge miss so far in which Claude had loaded the skill applied a negative step as positive, or vice versa; the intent-first body stated the rotation only in prose. Anthropic's skill gives an exact formula. We added [one sentence](../../../../tools/copilot-skill-creator/prompts/author.md) to rule 3 of the first-draft prompt: state arithmetic and position rules as exact formulas, and say how negative, zero and out-of-range values behave. It gives no seat-specific example. The new draft passed the registered static gate before any Claude run: it gives `new_index = (current_index + steps) mod circle_length` and says negative steps move backward and wrap. Its worked example uses only a positive step.

To isolate what Claude does **after** loading the skill, every prompt in this panel names the skill and is otherwise identical across arms. Eight fresh positive cases each contain a negative step whose sign changes the answer, and some steps exceed the circle size. A test checks that flipping any one such step changes the key, and that no prompt, input or key repeats an earlier panel.

| Skill offered | Correct output | Skill loaded |
|---|---:|---:|
| Same intent-first Skillforge draft | 7/8 | 8/8 |
| Skillforge with the exact-formula sentence | 8/8 | 8/8 |
| Same frozen Anthropic reference | 8/8 | 8/8 |

The exact-formula draft gained one case and lost none against intent-first; it tied Anthropic on all eight. The single intent-first miss reversed the direction of every move: a step of −7 went forward and +2 went backward. **The registered bar was a net gain of at least two cases, so this panel does not demonstrate an improvement.** Once loaded, the intent-first draft was already close to the ceiling. In the confirmation panel, the same draft was loaded 1/6 times and scored 3/6, but different cases and loading conditions prevent attributing the difference to selection. This panel does not test automatic selection. The sentence is kept as an engineering choice because it caused no regressions here and matches the failures observed after loading. It is not evidence that the head-to-head score would change.

## Panel 4: description only, same body (stopped, exploratory)

This panel holds the Panel 3 Skillforge body byte-identical and swaps only its one-line frontmatter description for Anthropic's. Prompts never name a skill. Eight positives, two near-miss negatives and one development case were registered per arm. Both runs **halted at the same slot**: on p4, Claude was offered the Skillforge-described skill and asked for a file outside its sandbox as its first action. The runner treats that as possible contamination and stops. The second run is the one disclosed restart, and there will be no more. Neither run reached p5–p8 or the near misses, so **the registered verdict is not available, and false activation was not measured**.

Across both runs (development case plus p1–p4, twice):

| Skill offered | Skill loaded | Correct output |
|---|---:|---:|
| Skillforge body + Skillforge description | 4/8, plus 2 halted on p4 | 5/8 |
| Same body + Anthropic description | **10/10** | **10/10** |
| Frozen Anthropic reference | 9/10 | 8/10 |

Every wrong Skillforge-described answer came from a session in which Claude did not load the skill. With Anthropic's description, the same body was loaded and correct every time. This stopped, exploratory panel suggests that description wording may affect selection and correctness; it does not establish that selection caused the remaining gap or that the body cannot contribute. The positive prompts mention `input.json`, `seats.json`, guests and moves. Anthropic's description names what the user provides and those files. Skillforge's description names only the goal ("circular table sections", "numbered seats"). This panel cannot separate concrete cues in general from these particular filenames.

## Panel 5: description guidance that names concrete cues (failed, reverted)

Following Panel 4, we added a sentence to rule 2 of the first-draft prompt. It asked the description to also name the concrete data and any files a matching request contains. One new first draft was written under that prompt. Only its one-line description was transplanted onto the Panel 3 body, so all three arms differ **only** in their description. Prompts never name a skill. The panel used fresh cases: one development case, two near misses, then eight positives. In each case, the current Skillforge description runs last.

The new description passed the registered static gate because it mentions guests and moves: "Use this skill when you need to simulate seating rotations or updates for a tabletop game, applying a sequence of moves that rotate guests around specified circular seat arrangements." It includes those concrete data cues but does **not** name `input.json`, `seats.json`, or guest names. This panel does not establish whether those omissions explain the outcome.

| Description offered (same body) | Skill loaded on positives | Correct output | Loaded on near misses |
|---|---:|---:|---:|
| Current Skillforge description | 6/8 | 8/8 | 0/2 |
| Description drafted under the cues sentence | **3/8** | 6/8 | 0/2 |
| Anthropic's description (reference) | 7/8 | 8/8 | 0/2 |

The registered bar was that the cues description be loaded on **at least 3 more** positives than the current description. It was loaded on **3 fewer**. **The change failed and was removed from the prompt.** The prompt is again byte-identical to the Panel 3 version (`df4c8f39…`). Both wrong answers came from sessions where the skill was not loaded, but other sessions answered correctly without loading. That association does not establish that loading determines correctness.

The current Skillforge description was loaded 6/8 times here, compared with 4/8 plus 2 halted slots in Panel 4. Its bytes were identical in both panels. Loading varies a lot between runs, so an eight-case panel can only detect large description effects. The panels are reported separately and not pooled.

The first attempt of this panel was interrupted by the operator's session during the third development slot, before any held-out slot started. It cost about $0.05 for two finished development sessions plus one unfinished session. With the user's approval, it was restarted **once** in a new run folder, and the published receipts are the restart only.

## What this supports

The intent-first rule resolves conflicting instructions to authors. It is not a demonstrated general improvement in Claude selection or correctness. The same locked intent-first draft was selected 6/6 times on the first panel and 1/6 on the second. Changing a first-draft prompt also changes the generated body and example; it does not isolate the wording a host saw in the catalog. Panel 4 isolated the description but stopped early, so it provides exploratory evidence rather than a completed causal test. Panel 5 tried one prompt-level change and it failed. The resulting description included guests and moves but omitted filenames, and loading varied widely between runs of the same bytes. No tested Skillforge change has yet been shown to improve Claude's loading. Both intent-first descriptions and the Panel 3 exact-formula sentence remain as engineering choices; the latter caused no regressions in its panel but missed the registered improvement threshold. Their combined effect on automatically selected, freshly generated skills remains unverified. Do not pool these panels, or use any scored cases as a new holdout.

The [original six-case score](../followup/RESULTS.md) remains **5/6 versus 6/6**. These comparisons are additional evidence, not replacements for those receipts.

## Evidence and replay

- Panel 1: [protocol and case digests](protocol.json), [draft lock](draft-lock.json), [receipts](receipts.json), [case generator and grader](cases.mjs).
- Confirmation: [protocol and case digests](confirmation/protocol.json), [draft lock](confirmation/draft-lock.json), [receipts](confirmation/receipts.json), [case generator](confirmation/cases.mjs).
- Panel 3: [protocol and case digests](exact-rule/protocol.json), [draft lock](exact-rule/draft-lock.json), [receipts](exact-rule/receipts.json), [case generator](exact-rule/cases.mjs). One draft (3.11189 Copilot AI credits), 3 development and 24 held-out Claude trials, about **$0.73 API-equivalent**.
- Panel 4 (stopped): [protocol and case digests](description/protocol.json), [draft lock](description/draft-lock.json), [stopped-run records](description/stopped-runs.json), [case generator](description/cases.mjs). No authoring. Two halted runs of 15 sessions each, about **$0.75 API-equivalent**. It is not included in `replay.mjs`, which rebuilds complete panels only. The stopped-run records list each case's arms in sorted order, not execution order. Both runs executed planned positions 1–15 of `run.mjs plan description` and halted at position 15, `p4:skillforge-description`. Their `draftLockSha256` is the SHA-256 of `draft-lock.json` with LF line endings; `run.mjs plan` reports the hash of its compact JSON instead. `run.test.mjs` checks both bindings and the executed positions.
- Panel 5: [protocol and case digests](cues/protocol.json), [draft lock](cues/draft-lock.json), [receipts](cues/receipts.json), [case generator](cues/cases.mjs). One draft used 3.13809 Copilot AI credits. The restart ran 3 development and 30 held-out Claude trials, about **$0.80 API-equivalent**. The interrupted first attempt cost about $0.05 more.
- The first two panels each used one `skillforge create --no-interview --max-repairs 0` draft, the pinned native Haiku 4.5 models, 3 separate development trials and 22 held-out Claude trials. There were **no retries or model-turn caps**. First drafts used 2.963105 and 3.197065 measured Copilot AI credits respectively. Claude reported about **$1.25 API-equivalent** across all 50 execution sessions, including development. Actual subscription charges are unknown.
- Each claim and native terminal record stayed in private operator storage. Each eligible output was checked twice with the committed case pins and the independent grader. Only digests and normalized observations are published.

From the repository root, without a provider or private data:

```powershell
node .\tests\benchmarks\creator-comparison\seat-routing\replay.mjs
node --test .\tests\benchmarks\creator-comparison\seat-routing\cases.test.mjs .\tests\benchmarks\creator-comparison\seat-routing\confirmation\cases.test.mjs .\tests\benchmarks\creator-comparison\seat-routing\exact-rule\cases.test.mjs .\tests\benchmarks\creator-comparison\seat-routing\description\cases.test.mjs .\tests\benchmarks\creator-comparison\seat-routing\cues\cases.test.mjs .\tests\benchmarks\creator-comparison\seat-routing\run.test.mjs
```

## Run the same panels again

The checked-in [runner](run.mjs) uses the same order, model, file tools, frozen skills and grader. A new run generates new model responses; it does not regenerate the skills or change these scores. Choose `routing` for panel 1, `confirmation` for panel 2 or `exact-rule` for panel 3, or `cues` for panel 5. `description` (panel 4) is registered, but both recorded runs halted at p4.

Keep the original private `custody\cases` and `run\frozen` directories for each panel. The former contains one folder per case with its prompt, input, and answer key. The latter contains `<arm>\seat-rotation\SKILL.md` for each of the three arms. The hashes in Git verify those files but cannot recreate them. Do not put either directory, or new trial output, in Git.

From the repository root in PowerShell, set `$private` to the absolute path of the panel's retained private directory. `plan` needs no private files. `verify` checks the exact retained bytes on Windows without starting Claude.

```powershell
$runner = '.\tests\benchmarks\creator-comparison\seat-routing\run.mjs'
node $runner plan routing
node $runner verify routing "$private\custody\cases" "$private\run\frozen"
```

Only when you want to spend model usage, run with the pinned Claude Code 2.1.326 binary and an existing native login:

```powershell
node $runner run routing "$private\custody\cases" "$private\run\frozen" "$private\rerun-01" --authorize-ai-use
```

The runner verifies custody and starts no more than the panel's registered trials: 3 development plus 22 held-out (24 for `exact-rule`, 30 for `cues`). Each trial has a no-generation preview, fresh file-only session, and a private receipt. Neither the answer keys nor the whole input pack are given to the session. The output directory must be new; the runner never retries or overwrites a prior run. A complete run writes `summary.json` there. On interruption, inspect the receipts already written.
