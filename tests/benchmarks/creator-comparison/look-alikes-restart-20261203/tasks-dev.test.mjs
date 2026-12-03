import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gradeWorkspace } from "../delivery/checker.mjs";
import { INTRO_RULE_WORDS, oneDigitOff, REQUEST_RULE_WORDS, SEEDS } from "../head-to-head/tasks-study-checks.mjs";
import { CONVENTION_RANGE } from "../head-to-head/tasks-study-kit.mjs";
import { devFreshnessReport } from "./tasks-dev-freshness.mjs";
import { DEV_SEED, makeCase, nearMisses, outputsFor, promptFor, TASK_IDS, TASKS, task, wrongReadings } from "./tasks-dev.mjs";
import * as halted from "../look-alikes-followup-20261202/tasks-dev.mjs";

const inputFile = "input.json";
const correctnessOnlyNames = new Set(["loom-warp-check", "handbell-bench-order"]);
const fileMention = /\b[\w-]+\.(?:json|csv|md)\b/g;
const instruction = "You cannot run commands, scripts or programs. Work by hand in your own reasoning, and do not create helper or scratch files.";
const filesFor = (c, outputs = Object.fromEntries(c.outputs.map(o => [o.name, o.text]))) => [
  { path: inputFile, bytes: Buffer.from(c.fixture) },
  ...Object.entries(outputs).map(([name, text]) => ({ path: name, bytes: Buffer.from(text) })),
];
const grade = (c, files) => gradeWorkspace({
  inputs: { [inputFile]: Buffer.from(c.fixture) }, outputs: c.outputs, files, outsideWrites: false,
});
const exampleFence = (name, format, text) => `${name}:\n\`\`\`${format}\n${text.replace(/\n$/, "")}\n\`\`\``;

test("eight dev tasks with the required mix, unique families, and well-formed conventions", () => {
  assert.equal(TASKS.length, 8);
  assert.equal(new Set(TASK_IDS).size, 8);
  assert.equal(new Set(TASKS.map(t => t.family)).size, 8);
  assert.deepEqual(TASKS.map(t => t.style).sort(), [
    "examples", "examples", "examples", "examples", "hard", "rules", "rules", "rules",
  ]);
  const topicWords = TASKS.flatMap(t => t.topicWords);
  assert.equal(new Set(topicWords).size, topicWords.length);
  for (const t of TASKS) {
    assert.match(t.id, /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/);
    assert.equal(t.split, "dev", t.id);
    assert.equal(task(t.id), t);
    assert.ok(t.topicWords.length > 0);
    const [min, max] = CONVENTION_RANGE[t.style];
    assert.ok(t.conventions.length >= min && t.conventions.length <= max, t.id);
    assert.equal(new Set(t.conventions.map(c => c.id)).size, t.conventions.length, t.id);
    for (const c of t.conventions) {
      assert.ok(c.id && c.rule && c.wrongReadings.length > 0, `${t.id}: ${c.id}`);
    }
  }
  assert.equal(nearMisses().length, 2 * TASKS.length);
});

test("the renamed rubbing task keeps the trial fixture its development requests were written against", () => {
  const c = makeCase(task("rubbing-catalogue-match"), DEV_SEED);
  assert.equal(c.taskId, "rubbing-catalogue-match");
  // SHA-256 of this fixture in look-alikes-followup-20261202, where the task was inscription-rubbing-match.
  assert.equal(createHash("sha256").update(c.fixture).digest("hex"), "abf9f4e8f12b0ac42e3fe369ec5ac0b677e50bf4ee97aa9a4eaf14ffa7da6d04");
});

test("every dev case, request and answer matches the halted study's, apart from the renamed task id", () => {
  const was = { "rubbing-catalogue-match": "inscription-rubbing-match" };
  assert.deepEqual(TASK_IDS.map(id => was[id] ?? id), halted.TASK_IDS);
  for (const id of TASK_IDS) {
    for (const seed of [DEV_SEED, ...SEEDS]) {
      const { taskId, ...now } = makeCase(task(id), seed);
      const { taskId: old, ...then } = halted.makeCase(halted.task(was[id] ?? id), seed);
      assert.equal(taskId, id);
      assert.equal(old, was[id] ?? id);
      assert.deepEqual(now, then, `${id} ${seed}`);
    }
  }
});

for (const t of TASKS) {
  if (t.style === "examples") {
    test(`${t.id}: three exact examples and an intro that states no rules`, () => {
      const [intro, ...shown] = t.description.split(/\n\n(?=Example \d+\n\n)/);
      assert.equal(t.examples.length, 3);
      assert.equal(shown.length, 3);
      assert.doesNotMatch(intro.replace(/\b[a-z]+[A-Z]\w*/g, ""), INTRO_RULE_WORDS);
      for (const o of t.outputs) assert.ok(intro.includes(o.name), o.name);
      for (const [i, input] of t.examples.entries()) {
        const answer = t.solve(input);
        assert.equal(shown[i], [
          `Example ${i + 1}`,
          exampleFence(inputFile, "json", JSON.stringify(input, null, 2)),
          ...t.outputs.map(o => exampleFence(o.name, o.format, answer[o.name])),
        ].join("\n\n"));
      }
    });
    for (const w of wrongReadings(t)) {
      test(`${t.id}: ${w.name} contradicts a worked example`, () => {
        assert.ok(t.examples.some(input => {
          const answer = t.solve(input);
          const c = { fixture: JSON.stringify(input, null, 2) + "\n",
            outputs: t.outputs.map(o => ({ ...o, text: answer[o.name] })) };
          return !grade(c, filesFor(c, t.solve(input, w.wrong))).correct;
        }));
      });
    }
  }

  test(`${t.id}: deterministic cases whose own answers are a strict pass`, () => {
    for (const seed of ["alpha", "beta", "gamma"]) {
      const c = makeCase(t, seed);
      const input = JSON.parse(c.fixture);
      assert.deepEqual(makeCase(t, seed), c);
      assert.deepEqual(c.outputs.map(({ name, format }) => ({ name, format })), outputsFor(t, input));
      assert.equal(grade(c, filesFor(c)).strictPass, true);
      const records = Object.values(input).filter(Array.isArray).reduce((n, a) => n + a.length, 0);
      assert.ok(records >= 4 && records <= 10, `${t.id}: ${records} records`);
    }
    assert.notEqual(makeCase(t, "alpha").fixture, makeCase(t, "beta").fixture);
  });

  test(`${t.id}: request names its files without giving the rules`, () => {
    const c = makeCase(t, "alpha");
    assert.equal(c.prompt, promptFor(t, JSON.parse(c.fixture)));
    const namedFiles = new Set(c.prompt.match(fileMention));
    assert.deepEqual(namedFiles, new Set([inputFile, ...t.outputs.map(o => o.name)]));
    for (const o of t.outputs) assert.equal(t.description.includes(o.name), !correctnessOnlyNames.has(t.id), o.name);
    assert.doesNotMatch(c.prompt.replace(fileMention, ""), REQUEST_RULE_WORDS);
  });

  test(`${t.id}: a one-digit change, a missing file or an extra file fails`, () => {
    const c = makeCase(t, "delta");
    const files = filesFor(c);
    for (const o of c.outputs) {
      assert.match(o.text, /\d/);
      const wrong = grade(c, files.map(f => f.path === o.name ? { ...f, bytes: Buffer.from(oneDigitOff(o.text)) } : f));
      assert.deepEqual(wrong.wrong, [o.name]);
      assert.equal(wrong.strictPass, false);
      const missing = grade(c, files.filter(f => f.path !== o.name));
      assert.deepEqual(missing.missing, [o.name]);
      assert.equal(missing.strictPass, false);
    }
    const extra = grade(c, [...files, { path: "notes.txt", bytes: Buffer.from("scratch") }]);
    assert.equal(extra.correct, true);
    assert.equal(extra.strictPass, false);
  });

  const hidden = SEEDS.map(seed => makeCase(t, seed));
  for (const w of wrongReadings(t)) {
    test(`${t.id}: wrong reading of ${w.convention} (${w.name}) fails all ${SEEDS.length} cases`, () => {
      const passed = hidden.flatMap((c, i) => {
        const files = filesFor(c, t.solve(JSON.parse(c.fixture), w.wrong));
        return grade(c, files).correct ? [SEEDS[i]] : [];
      });
      assert.deepEqual(passed, []);
    });
  }

  test(`${t.id}: two near misses avoid both the operation and its outputs`, () => {
    const found = nearMisses().filter(n => n.taskId === t.id);
    assert.deepEqual(found.map(({ kind }) => kind), ["same-inputs-different-operation", "topic-question"]);
    assert.match(found[0].prompt, /\binput\.json\b/);
    assert.doesNotMatch(found[1].prompt, fileMention);
    assert.match(found[1].prompt, /\?$/);
    for (const n of found) {
      for (const o of t.outputs) assert.ok(!n.prompt.includes(o.name), o.name);
    }
  });

  test(`${t.id}: ideal skill names the output and only gives instructions for doing the task by hand`, () => {
    const text = readFileSync(new URL(`./ideal-skills-dev/${t.id}/SKILL.md`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /\r|^\uFEFF/);
    const m = text.match(/^---\nname: ([\w-]+)\ndescription: ([^\n]+)\n---\n/);
    assert.ok(m, "exactly name and description in frontmatter");
    assert.equal(m[1], t.id);
    for (const o of t.outputs) assert.ok(text.includes(o.name), o.name);
    assert.ok(text.includes(instruction));
    assert.doesNotMatch(text, /write (a |an )?(short |small )?(script|program)|python|javascript|\bnode\b|floor\(|ceil\(/i);
  });
}

test("dev tasks are fresh against all old corpora and each other", () => {
  const report = devFreshnessReport();
  const recordedStudyTasks = Object.entries(report.earlierTaskCounts)
    .filter(([source]) => /^b\d+$/.test(source)).reduce((count, [, n]) => count + n, 0);
  assert.equal(recordedStudyTasks, 42);
  assert.equal(report.duplicateCheck, "passed");
  assert.equal(report.fingerprintClashes, 0);
  assert.deepEqual(report.topicHits, []);
  assert.deepEqual(report.ownTopicElsewhere, []);
  for (const w of report.wording) {
    assert.ok(w.sharedPhrases < 0.15, `${w.source} shares ${w.sharedPhrases} with ${w.closest}`);
  }
});
