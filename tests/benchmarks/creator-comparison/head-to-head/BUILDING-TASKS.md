# Building a batch of study tasks

This guide is for an agent building one batch of tasks for the head-to-head study. That study compares two skill creators on GitHub Copilot. Each creator writes a skill from a task's public brief. Copilot then uses the skill on hidden cases, and the output files are graded exactly against an answer key. The same tasks are also used for **skill choice**: does Copilot load the skill for a matching request, and leave it alone for a look-alike request?

All work is offline. **Do not start any model sessions** (no `copilot`, `claude` or `skillforge create/eval` runs), and do not commit.

## Your files, and only your files

Six builders work in parallel. Batch `N` owns exactly these files in `tests\benchmarks\creator-comparison\head-to-head\`:

| File | What it holds |
| --- | --- |
| `tasks-study-b<N>.mjs` | your tasks |
| `tasks-study-b<N>.test.mjs` | your tests |
| `ideal-skills-study\<task-id>\SKILL.md` | one ideal skill per task, only for your own ids |
| `tasks-notes-study-b<N>.md` | your lint list, probe results and notes |

**Never edit another batch's files or any shared file.** Shared files include `tasks-study.mjs`, `tasks-study-kit.mjs`, `tasks-study-checks.mjs`, `tasks-freshness.mjs`, `tasks-common.mjs`, `tasks-examples.mjs`, `tasks.mjs`, `tasks-pilot.mjs`, `tasks-hard.mjs`, the `run*`, `operator*` and `authoring*` files, and everything under `delivery\` and `trigger\`. If a shared file seems to need a change, say so in your report instead.

**Independence rule:** you are a task writer. Do not read `tools\copilot-skill-creator\prompts\*`, `skills\copilot-skill-creator\*`, anything under `C:\Users\angel\Source\skill-creator-comparison\`, or any skill a creator wrote in an earlier run.

`tasks-study.mjs` gathers every batch file that exists, so the runner can use the whole study with `--tasks-module tests/benchmarks/creator-comparison/head-to-head/tasks-study.mjs --ideal-skills tests/benchmarks/creator-comparison/head-to-head/ideal-skills-study`. It refuses an id used twice, so prefix nothing, but check that your ids are not taken.

## Worked examples to copy from

- `tasks-pilot.mjs`: six small example-driven tasks. This is the closest model for an example-driven study task.
- `tasks-examples.mjs`: two longer example-driven tasks, and `withBrief`, which builds the brief from your examples.
- `tasks-hard.mjs`: two hard rule-stated tasks with 12–14 interacting rules written as handbook prose.
- `tasks.mjs`: three plain rule-stated tasks.
- `tasks-notes.md`: the history, lint lists and lessons from those 13 tasks.

## The shape of a task

A task is a plain object with these fields:

| Field | Meaning |
| --- | --- |
| `id` | kebab-case and unique across the whole study, for example `gift-card-ledger` |
| `family` | short domain family, one per task in your batch |
| `style` | `'rules'`, `'hard'` or `'examples'` |
| `split` | always `'study'` |
| `outputs` | `[{ name, format }]`, where format is `json`, `csv` or `md`, and the names are exact file names |
| `description` | the public brief the skill creator sees |
| `scenario` | one sentence for the user request. The request is built as `<scenario> Read input.json in your current working folder and write <hint> in that same folder, beside input.json.` |
| `hint` | the output file names as they appear in that sentence, for example `a.csv and b.json` |
| `conventions` | the rules where reasonable people would choose differently: `{ id, rule, wrongReadings: [{ name, wrong: { flag } }] }` |
| `nearMisses` | exactly two requests that should **not** use the skill: first `same-inputs-different-operation` (mentions `input.json` and asks for a different job on the same data), then `topic-question` (a question about the domain that asks for no files). Neither may name your output files. |
| `examples` | example-driven only: exactly 3 fixed inputs |
| `make` | `guarded(function build(r) { ... }, attempts)`: the hidden case generator. `r` has `int(lo, hi)`, `pick`, `shuffle`, `sample` and `hex`. |
| `solve(input, wrong = {})` | the answer key. It returns `{ fileName: exactText }`. Each wrong-reading flag switches one rule to its wrong reading. |

The batch file ends with:

```js
const B = defineBatch({ batch: N, tasks: [...], topicWords: [...] });
export const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, task, outputsFor, promptFor, makeCase, nearMisses, wrongReadings } = B;
```

Import helpers from `tasks-study-kit.mjs`. These include `json`, `csv`, `ascii`, `guarded`, `withBrief`, `EXAMPLES_OUTRO`, `hundredths`, `dollars`, `roundHalfUp`, `roundWith`, `ceilDiv`, `toMin` and `hhmm`.

`topicWords` lists the words that identify your topics, for example `['gift card', 'coupon']`. Other batches are banned from using them, and the freshness check fails if any earlier brief already uses them. Claim them early, as soon as your file exists.

**Sample input for skill-choice requests:** `makeCase(task, seed).fixture` is a realistic `input.json`. You don't need anything extra, but keep generated inputs realistic, with plausible names and amounts and no placeholder junk.

## The two styles

**Rule-stated (`rules`, 3–6 conventions).**
- The brief states every rule unambiguously, in domain language, with one short worked example in prose.
- Pick conventions where people genuinely differ: rounding mode **and** when rounding happens, tie-breaks, whether a boundary is inclusive, ordering, key names, exact file names.
- Use whole units or whole cents; never floating halves.
- It reads like a domain description, not pseudo-code.

**Hard (`hard`, 10–14 conventions).** This is a rule-stated task written as a realistic policy or handbook page.
- 10 or more rules that interact: one rule's result feeds another, an exception has its own exception, ordering depends on a computed value.
- The rules are embedded in prose, with some plausible but irrelevant detail.
- It must still be unambiguous.
- Keep each step easy; the difficulty is in the number of interacting rules, not the arithmetic.

**Example-driven (`examples`, 3–5 conventions).**
- The brief is a short plain-English goal plus exactly 3 worked examples, each showing an input and the exact output files.
- The hidden rules appear **only** in the examples.
- Build it with `withBrief(task, intro)`, where `intro` ends with `EXAMPLES_OUTRO`. The intro describes the input fields and names the output files, but must not hint at any rule. The test rejects words such as order, highest, first, last, round, free, at least, tie.
- Every rule needs a plausible wrong generalisation: add vs highest, first vs last, inclusive vs exclusive, per item vs per total, input order vs sorted.
- The examples together must leave **one** reading that fits.

Live results so far: both creators were perfect on rule-stated and hard tasks, which only test transcribing the brief. The real gaps appeared only on example-driven tasks, where a draft misread a rule (for example "add the sheets" instead of "take the highest sheet"). Example-driven tasks are the ones that separate the creators.

## Keep the computation easy

The skill's user is a small model (Haiku), working by hand with no scripts. Executor slips (miscounting a deep chain, long sums) add noise that has nothing to do with the creators. So:
- keep inputs small, about 4–10 records;
- use no recursion deeper than two levels;
- use no arithmetic chains longer than a step or two per record;
- use whole numbers.

The ideal skill should be close to 100% correct.

## Hidden cases and mutation checks

- `make` plants an edge case for every convention: the boundary value, the tie, the repeat, the null.
- Wrap the builder in `guarded(build, attempts)`. It retries until **every** wrong reading changes at least one output file.
- Measure how often the raw builder (`make.build`) succeeds. If fewer than about 1 in 20 draws pass, plant the edge cases more directly. Otherwise raise `attempts` (2000 is fine).
- **Never generate a situation the brief does not settle.** For example, if no worked example shows a blank reading after a real one, the hidden cases must never contain one.

The batch tests check that every wrong reading fails **all 50** hidden cases, and, for example-driven tasks, that it contradicts at least one worked example.

## Self-tests

`tasks-study-b<N>.test.mjs` is normally just:

```js
import * as batch from './tasks-study-b<N>.mjs';
import { registerBatchTests } from './tasks-study-checks.mjs';
registerBatchTests(batch);
```

That registers:
- batch shape: split, styles, convention counts, unique ids and families, no clash with main or pilot ids;
- for each task:
  - its own answer is a strict pass and cases are deterministic;
  - the request names the files and no rules;
  - a one-digit change, a missing file or an extra file fails;
  - every wrong reading fails all 50 cases;
  - two near misses;
  - the ideal skill's frontmatter and instructions-only check;
- for example-driven tasks: 3 examples, shown exactly in the brief, a rule-free intro, and every wrong reading contradicted by an example;
- batch freshness.

Add task-specific tests only for behaviour these don't cover.

## Brief lint: hunt for second readings

Before you finish, list in your notes every place where two readings fit the brief, and fix each one. For example-driven tasks, read the examples as a **blind** reader who has never seen your answer key, and ask: "what else could produce exactly these outputs?" Then change an example so the alternative fails, and add it as a wrong reading so the test proves it. The traps that real blind readers found:

- **Already sorted.** Inputs listed in plate or name order make "keep input order" and "sort by name" look the same. Make at least one example's input unsorted.
- **Order coincidences.** If name order and most-overdue order happen to agree in every example, "sort by name" fits. Add a case where they disagree.
- **Ties never shown.** If no two rows tie, the tie-break is unknown. Show a tie whose alphabetical order differs from input order, and also from any other plausible key, such as a second column.
- **A group of one.** One never-watered plant can't show how never-watered plants are ordered among themselves. Show three, ordered so no other field explains them.
- **Boundary never hit.** Show the exact boundary value (15 minutes, exactly 30 days) as well as one on each side.
- **Every interacting value equal.** For example, "reached the total first" vs "listed first". Make them differ.
- **Other sort keys that happen to agree.** "Biggest saving first" also fits when the item with the bigger saving always has the higher price, and the higher shelf price too. List every numeric column a reader might sort by, and make one example where the intended key disagrees with each of them.
- **A threshold with a gap.** If the examples show 1000 → small unit and 1500 → large unit, any cut-off in between fits. Find the generator's nearest value above the cut-off (here 4 × 330 = 1320) and put that value in an example.
- **Rules in field names or intros.** A key like `lastWatered` is fine, but words like "latest", "highest" or "free" in the intro give the rule away.
- **Rule-stated briefs.** Check every sentence for scope: per item or per total, before or after a discount, a day counted or not, where ties go, what an empty file looks like.

Record the lint list and each fix in `tasks-notes-study-b<N>.md`, together with each example task's hidden rules and their wrong readings.

## Ideal skills

`ideal-skills-study\<id>\SKILL.md` has:
- frontmatter with exactly `name: <id>` and a `description` saying what the skill does and when to use it;
- every rule stated outright, every output file name, and simple steps to do the job by hand;
- this line: *"You cannot run commands, scripts or programs. Work by hand in your own reasoning, and do not create helper or scratch files."*

It must never suggest a script or program, Python, JavaScript or node. See `ideal-skills-pilot\` for six examples.

## Freshness

Every brief, request, near miss and generated case must be new compared with the earlier studies, the 7 main tasks, the 6 pilot tasks and every other batch. Run:

```
node tests/benchmarks/creator-comparison/head-to-head/tasks-freshness.mjs --batch <N>
```

It must show:
- `duplicateCheck: "passed"`;
- `fingerprintClashes: 0`;
- empty `topicHits` (your texts used a banned topic word);
- empty `ownTopicElsewhere` (one of your claimed topic words already appears elsewhere);
- every `sharedPhrases` below 0.15.

Topic words match at the start of a word, so `bake` also matches "bakery". The words that are banned everywhere include payroll, shift, loan, grade, trip, expense, settle, split, seat, visit, session, contact, reorder, league, drift, pantry, recipe, calendar, timesheet, overtime, lamp. The earlier tasks also used warranty, refurb, parcel, locker, courier, bird, species, tally, tile, bake, judge, throttle/gateway, ballot, car park and parking, watering, hashtag, meeting room, weather and thermometer. Run the check after every text change: rewording an example can change it.

## The green suite

From the repo root:

```
node --test tests/benchmarks/creator-comparison/head-to-head/tasks-study-b<N>.test.mjs
node --test tests/benchmarks
```

The full suite takes about two minutes and must stay green. Another builder's half-finished batch can break `tasks-study.mjs` while it fails to load. If that happens, report it rather than touching their file.

## Lessons from the first 13 tasks

- Generate the brief's example outputs with `solve()`, never by hand. Then the brief cannot drift from the key.
- Keep requests free of digits and rule words, and keep near misses free of output file names.
- Most wording overlap comes from shared boilerplate. Write your own intros instead of copying sentences from other tasks.
- Small worked examples with one deliberate trap each beat large ones.
- An independent blind key matched the official key on 200 of 200 cases for every earlier task. Its only findings were second readings left open by examples that happened to be sorted or untied. Those are the traps to look for.
