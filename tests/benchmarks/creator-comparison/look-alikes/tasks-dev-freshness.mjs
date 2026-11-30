import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeCase as deliveryCase, TASKS as DELIVERY } from "../delivery/tasks.mjs";
import {
  EXCLUDED_TOPIC_WORDS, freshnessReport, MAIN_TASK_TOPIC_WORDS, newRows,
  PILOT_TASK_TOPIC_WORDS, priorCorpus,
} from "../head-to-head/tasks-freshness.mjs";
import { makeCase as pilotCase, TASKS as PILOT } from "../head-to-head/tasks-pilot.mjs";
import { BATCHES } from "../head-to-head/tasks-study.mjs";
import { makeCase as mainCase, TASKS as MAIN } from "../head-to-head/tasks.mjs";
import { SKILLS } from "../trigger/skills.mjs";
import { makeCase, TASKS } from "./tasks-dev.mjs";

const earlierTaskSets = [
  { source: "main", tasks: MAIN, caseOf: mainCase },
  { source: "pilot", tasks: PILOT, caseOf: pilotCase },
  ...BATCHES.map(b => ({ source: `b${b.batch}`, tasks: b.tasks, caseOf: b.makeCase })),
];
const earlierTopics = [
  ...EXCLUDED_TOPIC_WORDS, ...MAIN_TASK_TOPIC_WORDS, ...PILOT_TASK_TOPIC_WORDS,
  ...BATCHES.flatMap(b => b.topicWords),
];

const labelled = (source, rows) => rows.map(row => ({ ...row, source: `${source}:${row.source}` }));

function generatedRows(tasks, caseOf, seeds) {
  return tasks.flatMap(t => Array.from({ length: seeds }, (_, i) => {
    const { fixture, prompt, outputs } = caseOf(t, `fresh-${i}`);
    return {
      source: `${t.id}:seed:${i}`,
      kind: "positive",
      prompt,
      input: JSON.parse(fixture),
      expected: Object.fromEntries(outputs.map(o => [o.name, o.text])),
    };
  }));
}

const triggerFixtures = () => SKILLS.flatMap(s => Object.entries(s.fixtures).map(([file, text]) => ({
  source: `trigger:${s.name}:fixture:${file}`,
  kind: "negative",
  prompt: file,
  input: file.endsWith(".json") ? JSON.parse(text) : { [file]: text },
  expected: null,
})));

function topicMatches(rows, words) {
  const matchers = [...new Set(words)].map(word => ({
    word,
    re: new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"),
  }));
  return rows.flatMap(row => {
    const text = `${row.prompt}\n${JSON.stringify(row.input)}\n${JSON.stringify(row.expected)}`;
    return matchers.filter(({ re }) => re.test(text)).map(({ word }) => ({ source: row.source, word }));
  });
}

export function devFreshnessReport({ seeds = 50 } = {}) {
  const earlier = [
    ...earlierTaskSets.flatMap(({ source, tasks, caseOf }) => labelled(source, [
      ...newRows("freshness", tasks, caseOf), ...generatedRows(tasks, caseOf, seeds),
    ])),
    ...labelled("delivery", generatedRows(DELIVERY, deliveryCase, seeds)),
    ...triggerFixtures(),
  ];
  const prior = [...priorCorpus(), ...earlier];
  const dev = TASKS.map(task => ({
    task,
    rows: [...newRows("freshness", [task], makeCase), ...generatedRows([task], makeCase, seeds)],
  }));
  const reports = dev.map(({ task, rows }) => {
    const siblings = dev.filter(other => other.task !== task);
    const siblingRows = siblings.flatMap(other => other.rows);
    const bannedWords = [...earlierTopics, ...siblings.flatMap(other => other.task.topicWords)];
    const report = freshnessReport({ seeds, tasks: [task], caseOf: makeCase,
      extraPrior: [...earlier, ...siblingRows], bannedWords });
    return { ...report, topicHits: topicMatches(rows, bannedWords) };
  });
  const oldTasks = [...earlierTaskSets.flatMap(s => s.tasks), ...DELIVERY];
  const priorBriefIds = prior.flatMap(row => {
    const match = row.source.match(/^(?:creator-comparison|followup):([^:]+):brief$/);
    return match ? [match[1]] : [];
  });
  const reservedIds = new Set([...oldTasks.map(t => t.id), ...SKILLS.map(s => s.name), ...priorBriefIds]);
  const reservedFamilies = new Set(oldTasks.flatMap(t => t.family ? [t.family] : []));
  const duplicate = TASKS.find((t, i) => reservedIds.has(t.id) || reservedFamilies.has(t.family)
    || TASKS.slice(0, i).some(other => other.id === t.id || other.family === t.family));
  return {
    earlierTaskCounts: Object.fromEntries(earlierTaskSets.map(s => [s.source, s.tasks.length])),
    priorRows: prior.length,
    priorRowsPerTask: reports[0].priorRows,
    newRows: reports.reduce((n, r) => n + r.newRows, 0),
    duplicateCheck: duplicate ? `reused id or family: ${duplicate.id}`
      : reports.find(r => r.duplicateCheck !== "passed")?.duplicateCheck ?? "passed",
    casesChecked: reports.reduce((n, r) => n + r.casesChecked, 0),
    fingerprintClashes: reports.reduce((n, r) => n + r.fingerprintClashes, 0),
    wording: reports.flatMap(r => r.wording),
    topicHits: reports.flatMap(r => r.topicHits),
    ownTopicElsewhere: topicMatches(prior, TASKS.flatMap(t => t.topicWords)),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = devFreshnessReport();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.duplicateCheck !== "passed" || report.fingerprintClashes || report.topicHits.length
      || report.ownTopicElsewhere.length || report.wording.some(r => r.sharedPhrases >= 0.15)) {
    process.exitCode = 1;
  }
}
