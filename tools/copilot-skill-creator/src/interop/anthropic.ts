/**
 * Translation between skillforge suites and the eval files of Anthropic's skill-creator: its
 * `evals/evals.json` and the trigger eval set its description optimizer reads. Everything here is
 * pure; the commands read and write the files.
 */
import path from "node:path";
import { z } from "zod";
import {
  type Assertion,
  type ExecutionCase,
  fileAssertionsOf,
  isTaste,
  MAX_CASE_DESCRIPTION_CHARS,
  MAX_CRITERION_CHARS,
  SUITE_SCHEMA_VERSION,
  type Suite,
  type SuiteCase,
  suiteSchema,
  type TriggerCase,
  tasteChecksOf,
} from "../schemas/suite.ts";
import type { Diagnostic } from "../skills/frontmatter.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { relativePathProblem, toPosix } from "../utils/paths.ts";
import { plural } from "../utils/text.ts";

/** Anthropic keeps a skill's evals at `evals/evals.json`, which is where skillforge looks too. */
export const SUITE_FOLDER = "evals";
export const SUITE_FILE_NAME = "evals.json";
/** An import moves Anthropic's file aside under this name, beside the suite it writes. */
export const ANTHROPIC_EVALS_NAME = "anthropic-evals.json";
/** Where an import copies a case's input files when they cannot be used in place. */
export const FIXTURES_FOLDER = "fixtures";

/**
 * JSON as Python's `json.dump(indent=2)` writes it by default: ASCII only, with `\uXXXX` escapes.
 * Anthropic's scripts open files in the system's default encoding, which is not UTF-8 on Windows,
 * so any other character could stop them or reach them garbled.
 */
export function anthropicJson(value: unknown): string {
  const text = JSON.stringify(value, null, 2).replace(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `${text}\n`;
}

/**
 * Anthropic's executor is told an eval's input files beside its task. A skillforge run sees only
 * the prompt, so an import names the files at its end, and an export takes them off again.
 */
const INPUT_FILES_LINE = "\n\nInput files: ";

export interface AnthropicEval {
  id: number;
  prompt: string;
  expected_output: string;
  /** Relative to the skill folder. */
  files: string[];
  expectations: string[];
}

export interface AnthropicEvals {
  skill_name: string;
  evals: AnthropicEval[];
}

export interface AnthropicTriggerQuery {
  query: string;
  should_trigger: boolean;
}

const EVALS_KEYS: ReadonlySet<string> = new Set(["skill_name", "evals"]);
const EVAL_KEYS: ReadonlySet<string> = new Set([
  "id",
  "prompt",
  "expected_output",
  "files",
  "expectations",
]);
const QUERY_KEYS: ReadonlySet<string> = new Set(["query", "should_trigger"]);

const anthropicEvalSchema = z.looseObject({
  id: z.unknown(),
  prompt: z.string(),
  expected_output: z.string().optional(),
  files: z.array(z.string()).optional(),
  expectations: z.array(z.string()).optional(),
});

const anthropicEvalsSchema = z.looseObject({
  skill_name: z.string().optional(),
  evals: z.array(anthropicEvalSchema),
});

const triggerSetSchema = z.array(z.looseObject({ query: z.string(), should_trigger: z.boolean() }));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** True for parsed JSON shaped like Anthropic's evals.json rather than a skillforge suite. */
export function looksLikeAnthropicEvals(raw: unknown): boolean {
  return isRecord(raw) && !("schemaVersion" in raw) && Array.isArray(raw.evals);
}

/** True for parsed JSON shaped like a trigger eval set: `[{query, should_trigger}]`. */
export function looksLikeAnthropicTriggerSet(raw: unknown): boolean {
  return (
    Array.isArray(raw) &&
    raw.length > 0 &&
    raw.every((item) => isRecord(item) && "query" in item && "should_trigger" in item)
  );
}

export interface ImportInput {
  /** The skill the suite is for. */
  skillName: string;
  /** The parsed JSON of Anthropic's evals.json. */
  evals?: unknown;
  /** The parsed JSON of a trigger eval set. */
  triggerSet?: unknown;
  /** Names the files in diagnostics. */
  evalsFile?: string;
  triggerSetFile?: string;
}

export interface FixtureCopy {
  /** The input file as the eval names it, relative to the skill folder. */
  from: string;
  /** Where the copy goes, relative to the suite's folder. */
  to: string;
}

export interface NativeImport {
  /** The suite to write; null when there is an error. */
  suite: Suite | null;
  copies: FixtureCopy[];
  /** Folders the copies go into, relative to the suite's folder. None may exist yet. */
  folders: string[];
  /** Ids of the evals left out of the suite. */
  skipped: string[];
  diagnostics: Diagnostic[];
}

class Collector {
  readonly diagnostics: Diagnostic[] = [];
  readonly cases: Record<string, unknown>[] = [];
  readonly copies: FixtureCopy[] = [];
  readonly folders: string[] = [];
  readonly skipped: string[] = [];

  add(
    severity: Diagnostic["severity"],
    code: string,
    message: string,
    file: string | undefined,
    hint?: string,
  ): void {
    this.diagnostics.push({
      severity,
      code,
      message,
      ...(file === undefined ? {} : { file }),
      ...(hint === undefined ? {} : { hint }),
    });
  }

  get failed(): boolean {
    return this.diagnostics.some((d) => d.severity === "error");
  }
}

function issueLocation(root: string, parts: readonly PropertyKey[]): string {
  let text = root;
  for (const part of parts) text += typeof part === "number" ? `[${part}]` : ` > ${String(part)}`;
  return text;
}

function unknownKeys(item: Record<string, unknown>, known: ReadonlySet<string>): string[] {
  return Object.keys(item).filter((key) => !known.has(key));
}

/** Counts each unknown field over a list, in the order the fields first appear. */
function unknownFieldCounts(
  items: readonly Record<string, unknown>[],
  known: ReadonlySet<string>,
  noun: string,
): string | null {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const key of unknownKeys(item, known)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return [...counts]
    .map(([key, count]) => `${JSON.stringify(key)} (${plural(count, noun)})`)
    .join(", ");
}

const KEPT_IN_ORIGINAL = "the original file keeps them";

function describeId(id: unknown): string {
  return id === undefined ? "no id" : `id ${JSON.stringify(id)}`;
}

/** Anthropic's ids are unique integers; an eval without one is numbered after the highest. */
function numberEvals(
  items: readonly { id?: unknown }[],
  out: Collector,
  file: string | undefined,
): number[] | null {
  const usable = items.map(({ id }) =>
    typeof id === "number" && Number.isSafeInteger(id) && id >= 0 ? id : null,
  );
  const claimed = new Set<number>();
  const duplicates = new Set<number>();
  for (const id of usable) {
    if (id === null) continue;
    if (claimed.has(id)) duplicates.add(id);
    claimed.add(id);
  }
  for (const id of duplicates) {
    out.add("error", "ANTHROPIC_DUPLICATE_ID", `more than one eval has id ${id}`, file);
  }
  if (duplicates.size > 0) return null;
  let next = Math.max(0, ...claimed) + 1;
  return usable.map((id, index) => {
    if (id !== null) return id;
    const assigned = next++;
    out.add(
      "warning",
      "ANTHROPIC_ID",
      `evals[${index}] has ${describeId(items[index]?.id)}, so it becomes eval-${assigned}`,
      file,
    );
    return assigned;
  });
}

interface PlannedFixture {
  fixture?: string;
  names: string[];
}

const EVAL_FILES: ReadonlySet<string> = new Set([
  `${SUITE_FOLDER}/${SUITE_FILE_NAME}`,
  `${SUITE_FOLDER}/${ANTHROPIC_EVALS_NAME}`,
]);

/**
 * One input file under `evals/` is used where it is. Any other input files are copied into a
 * folder of the case's own, because a case has one fixture: a file or a folder.
 */
function planFixture(
  caseId: string,
  where: string,
  files: readonly string[],
  out: Collector,
  file: string | undefined,
): PlannedFixture | null {
  if (files.length === 0) return { names: [] };
  const normalized: string[] = [];
  let ok = true;
  for (const raw of files) {
    const problem = relativePathProblem(raw);
    if (problem !== null) {
      out.add(
        "error",
        "ANTHROPIC_FILE",
        `${where}: input file "${raw}": ${problem}`,
        file,
        "Input files are named relative to the skill folder and must stay inside it.",
      );
      ok = false;
      continue;
    }
    const posix = path.posix.normalize(toPosix(raw));
    if (EVAL_FILES.has(posix.toLowerCase())) {
      out.add(
        "error",
        "ANTHROPIC_FILE",
        `${where}: input file "${raw}" is the eval file itself, which holds the expectations the run is graded against`,
        file,
      );
      ok = false;
      continue;
    }
    normalized.push(posix);
  }
  if (!ok) return null;

  const names = normalized.map((f) => path.posix.basename(f));
  const seen = new Map<string, string>();
  for (const [index, name] of names.entries()) {
    const earlier = seen.get(name.toLowerCase());
    if (earlier !== undefined) {
      out.add(
        "error",
        "ANTHROPIC_FILE_NAMES",
        `${where}: input files "${earlier}" and "${normalized[index]}" have the same name, and a case's files are copied into one folder`,
        file,
      );
      return null;
    }
    seen.set(name.toLowerCase(), normalized[index] ?? name);
  }

  const [only] = normalized;
  if (normalized.length === 1 && only?.startsWith(`${SUITE_FOLDER}/`)) {
    return { fixture: only.slice(SUITE_FOLDER.length + 1), names };
  }
  const folder = `${FIXTURES_FOLDER}/${caseId}`;
  out.folders.push(folder);
  normalized.forEach((from, index) => {
    out.copies.push({ from, to: `${folder}/${names[index]}` });
  });
  return { fixture: folder, names };
}

function importEvals(raw: unknown, skillName: string, out: Collector, file?: string): void {
  const parsed = anthropicEvalsSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      out.add(
        "error",
        "ANTHROPIC_SCHEMA",
        `${issueLocation("evals.json", issue.path)}: ${issue.message}`,
        file,
      );
    }
    return;
  }
  const data = parsed.data;
  const topLevel = unknownKeys(data, EVALS_KEYS);
  if (topLevel.length > 0) {
    out.add(
      "warning",
      "ANTHROPIC_UNKNOWN_FIELD",
      `evals.json fields the suite does not carry: ${topLevel.map((k) => JSON.stringify(k)).join(", ")}; ${KEPT_IN_ORIGINAL}`,
      file,
    );
  }
  const perEval = unknownFieldCounts(data.evals, EVAL_KEYS, "eval");
  if (perEval !== null) {
    out.add(
      "warning",
      "ANTHROPIC_UNKNOWN_FIELD",
      `fields of evals[] the suite does not carry: ${perEval}; ${KEPT_IN_ORIGINAL}`,
      file,
    );
  }
  if (data.skill_name !== undefined && data.skill_name !== skillName) {
    out.add(
      "error",
      "ANTHROPIC_SKILL_NAME",
      `evals.json is for skill "${data.skill_name}", not "${skillName}"`,
      file,
      "Import it into the skill it was written for, or correct skill_name if the skill was renamed.",
    );
    return;
  }

  const numbers = numberEvals(data.evals, out, file);
  if (numbers === null) return;
  data.evals.forEach((item, index) => {
    const number = numbers[index] ?? index + 1;
    const id = `eval-${number}`;
    const where = `eval ${number}`;
    const given = item.expectations ?? [];
    const expectations = given.filter((text) => text.trim() !== "");
    if (expectations.length === 0) {
      out.add(
        "warning",
        "ANTHROPIC_NO_EXPECTATIONS",
        `${where} has no expectations, so it is left out: a skillforge execution case needs at least one check`,
        file,
        "Add expectations to it and import again, or add the case to the suite yourself.",
      );
      out.skipped.push(id);
      return;
    }
    if (expectations.length < given.length) {
      out.add(
        "warning",
        "ANTHROPIC_BLANK_EXPECTATION",
        `${where}: ${plural(given.length - expectations.length, "blank expectation")} left out`,
        file,
      );
    }
    for (const [position, text] of expectations.entries()) {
      if (text.length > MAX_CRITERION_CHARS) {
        out.add(
          "error",
          "ANTHROPIC_TOO_LONG",
          `${where}: expectation ${position + 1} is ${text.length} characters; a rubric criterion holds at most ${MAX_CRITERION_CHARS.toLocaleString("en-US")}`,
          file,
        );
      }
    }
    const expected = item.expected_output;
    const description = expected !== undefined && expected.trim() !== "" ? expected : undefined;
    if (description !== undefined && description.length > MAX_CASE_DESCRIPTION_CHARS) {
      out.add(
        "error",
        "ANTHROPIC_TOO_LONG",
        `${where}: expected_output is ${description.length} characters; a case description holds at most ${MAX_CASE_DESCRIPTION_CHARS.toLocaleString("en-US")}`,
        file,
      );
    }
    const planned = planFixture(id, where, item.files ?? [], out, file);
    if (planned === null) return;
    out.cases.push({
      id,
      kind: "execution",
      ...(description === undefined ? {} : { description }),
      prompt:
        planned.names.length > 0
          ? `${item.prompt}${INPUT_FILES_LINE}${planned.names.join(", ")}`
          : item.prompt,
      ...(planned.fixture === undefined ? {} : { fixture: planned.fixture }),
      assertions: expectations.map((criterion, position) => ({
        id: `expectation-${position + 1}`,
        type: "rubric",
        criterion,
      })),
    });
  });
}

function importTriggerSet(raw: unknown, out: Collector, file?: string): void {
  const parsed = triggerSetSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      out.add(
        "error",
        "ANTHROPIC_SCHEMA",
        `${issueLocation("the eval set", issue.path)}: ${issue.message}`,
        file,
      );
    }
    return;
  }
  const extra = unknownFieldCounts(parsed.data, QUERY_KEYS, "query");
  if (extra !== null) {
    out.add(
      "warning",
      "ANTHROPIC_UNKNOWN_FIELD",
      `fields of the eval set's queries the suite does not carry: ${extra}; ${KEPT_IN_ORIGINAL}`,
      file,
    );
  }
  parsed.data.forEach((query, index) => {
    out.cases.push({
      id: `trigger-${index + 1}`,
      kind: "trigger",
      prompt: query.query,
      shouldInvoke: query.should_trigger,
    });
  });
}

function nativeLocation(parts: readonly PropertyKey[], cases: readonly { id?: unknown }[]): string {
  const [first, index, ...rest] = parts;
  if (first !== "cases" || typeof index !== "number") {
    return parts.length === 0 ? "the suite" : parts.map(String).join(" > ");
  }
  return [`case "${String(cases[index]?.id)}"`, ...rest.map(String)].join(" > ");
}

/**
 * Turns Anthropic's evals and trigger eval set into one skillforge suite. Each expectation becomes
 * a rubric criterion and `expected_output` becomes the case's description. Nothing is guessed: an
 * eval that cannot be carried over faithfully is an error, or is left out with a warning.
 */
export function anthropicToNative(input: ImportInput): NativeImport {
  const out = new Collector();
  if (input.evals !== undefined) importEvals(input.evals, input.skillName, out, input.evalsFile);
  if (input.triggerSet !== undefined) importTriggerSet(input.triggerSet, out, input.triggerSetFile);

  const result = (suite: Suite | null): NativeImport => ({
    suite,
    copies: out.copies,
    folders: out.folders,
    skipped: out.skipped,
    diagnostics: out.diagnostics,
  });
  if (out.failed) return result(null);
  if (out.cases.length === 0) {
    out.add(
      "error",
      "ANTHROPIC_NOTHING",
      "there is nothing to import: no eval has expectations, and there are no trigger queries",
      input.evalsFile ?? input.triggerSetFile,
      "Add expectations to the evals, or import a trigger eval set with them.",
    );
    return result(null);
  }
  const parsed = suiteSchema.safeParse({
    schemaVersion: SUITE_SCHEMA_VERSION,
    skillName: input.skillName,
    cases: out.cases,
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      out.add(
        "error",
        "SUITE_SCHEMA",
        `${nativeLocation(issue.path, out.cases)}: ${issue.message.replace(/^Invalid input: /, "")}`,
        input.evalsFile ?? input.triggerSetFile,
      );
    }
    return result(null);
  }
  for (const testCase of parsed.data.cases) {
    if (testCase.kind !== "execution") continue;
    for (const check of tasteChecksOf(testCase)) {
      out.add(
        "error",
        "ANTHROPIC_TASTE",
        `case "${testCase.id}" assertion "${check.id}": an import cannot create a taste check, since Anthropic's formats have none`,
        input.evalsFile ?? input.triggerSetFile,
      );
    }
  }
  return result(out.failed ? null : parsed.data);
}

export interface AnthropicExport {
  /** Null when the suite has no execution cases. */
  evals: AnthropicEvals | null;
  /** Null when the suite has no trigger cases. */
  triggerSet: AnthropicTriggerQuery[] | null;
  diagnostics: Diagnostic[];
}

const quoted = (text: string): string => JSON.stringify(text);

/** A check skillforge decides by reading a file, written as a statement a grader can judge. */
function expectationText(assertion: Assertion): string {
  switch (assertion.type) {
    case "rubric":
      return assertion.criterion;
    case "taste":
      throw new SkillforgeError(
        "INTERNAL",
        `Taste check "${assertion.id}" cannot be exported as an Anthropic expectation.`,
      );
    case "file-exists":
      return `The file ${quoted(assertion.path)} exists.`;
    case "file-contains":
      return assertion.match !== undefined
        ? `The file ${quoted(assertion.path)} contains the text ${quoted(assertion.match)}.`
        : `The file ${quoted(assertion.path)} matches the regular expression /${assertion.regex ?? ""}/${assertion.flags ?? ""}.`;
    case "json-schema":
      return `The file ${quoted(assertion.path)} is JSON that matches this JSON Schema: ${JSON.stringify(assertion.schema)}.`;
    case "json-equals":
      return assertion.pointer === ""
        ? `The file ${quoted(assertion.path)} is JSON equal to ${JSON.stringify(assertion.expected)}.`
        : `In the JSON file ${quoted(assertion.path)}, the value at ${quoted(assertion.pointer)} is ${JSON.stringify(assertion.expected)}.`;
  }
}

/**
 * A case's checks as Anthropic expectations, in the order the grader records them: the expected
 * artifacts first, then the assertions. `key` is the id of the check's result in grading.json.
 * Taste checks are left out: Anthropic's formats have no place for a judgement anchored on the
 * user's own examples, so {@link leaveOutTaste} warns about them instead.
 */
export function expectationsOf(testCase: ExecutionCase): { key: string; text: string }[] {
  return [
    ...testCase.expectedArtifacts.map((artifact) => ({
      key: `artifact:${artifact}`,
      text: `The run creates or changes the file ${quoted(artifact)}.`,
    })),
    ...testCase.assertions
      .filter((assertion) => !isTaste(assertion))
      .map((assertion) => ({
        key: assertion.id,
        text: expectationText(assertion),
      })),
  ];
}

/**
 * Warns that taste checks are left out of an export, naming each one, and refuses a case whose
 * only checks are taste checks, since it would be exported with no expectations at all.
 */
export function leaveOutTaste(cases: readonly ExecutionCase[], diagnostics: Diagnostic[]): void {
  const tasteOnly = cases.filter(
    (testCase) => tasteChecksOf(testCase).length > 0 && expectationsOf(testCase).length === 0,
  );
  if (tasteOnly.length > 0) {
    throw new SkillforgeError(
      "INVALID_SUITE",
      `Cannot export: ${tasteOnly.map((testCase) => `case "${testCase.id}"`).join(", ")} ${tasteOnly.length === 1 ? "has" : "have"} only a taste check, which Anthropic's formats cannot hold, so ${tasteOnly.length === 1 ? "it" : "they"} would be exported with no expectations. Add another check to the case, or leave it out of the suite you export.`,
    );
  }
  const left = cases.flatMap((testCase) =>
    tasteChecksOf(testCase).map((check) => `case "${testCase.id}" check "${check.id}"`),
  );
  if (left.length > 0) {
    diagnostics.push({
      severity: "warning",
      code: "ANTHROPIC_TASTE_LEFT_OUT",
      message: `Anthropic's formats have no taste checks, so ${plural(left.length, "taste check is", "taste checks are")} left out of the expectations, pass counts and pass rates: ${left.join(", ")}`,
    });
  }
}

/** A case named `eval-<n>` keeps its number; any other is numbered after the highest. */
export function exportNumbers(
  cases: readonly ExecutionCase[],
  diagnostics: Diagnostic[],
): number[] {
  const claimed = new Set<number>();
  const numbers = cases.map((testCase) => {
    const match = /^eval-(0|[1-9]\d*)$/.exec(testCase.id);
    const number = match ? Number(match[1]) : Number.NaN;
    if (!Number.isSafeInteger(number) || claimed.has(number)) return null;
    claimed.add(number);
    return number;
  });
  let next = Math.max(0, ...claimed) + 1;
  const renumbered: string[] = [];
  const result = numbers.map((number, index) => {
    if (number !== null) return number;
    const assigned = next++;
    renumbered.push(`"${cases[index]?.id}" is eval ${assigned}`);
    return assigned;
  });
  if (renumbered.length > 0) {
    diagnostics.push({
      severity: "warning",
      code: "ANTHROPIC_RENUMBERED",
      message: `Anthropic's evals have numbers for ids, so ${plural(renumbered.length, "case was", "cases were")} numbered: ${renumbered.join(", ")}`,
    });
  }
  return result;
}

const isOutsideSkill = (file: string): boolean =>
  file === ".." || file.startsWith("../") || path.posix.isAbsolute(file) || /^[a-z]:/i.test(file);

/**
 * Takes an import's "Input files:" line off the prompt when it names exactly the case's files, in
 * any order, since a folder lists its files in its own order. The files then follow the line.
 */
function withoutInputFilesLine(
  prompt: string,
  files: readonly string[],
): { prompt: string; files: string[] } {
  const at = prompt.lastIndexOf(INPUT_FILES_LINE);
  if (files.length === 0 || at < 0) return { prompt, files: [...files] };
  const named = prompt.slice(at + INPUT_FILES_LINE.length).split(", ");
  const byName = new Map(files.map((file) => [path.posix.basename(file), file]));
  const ordered = named.map((name) => byName.get(name));
  if (
    named.length !== files.length ||
    byName.size !== files.length ||
    ordered.includes(undefined)
  ) {
    return { prompt, files: [...files] };
  }
  return { prompt: prompt.slice(0, at), files: ordered.filter((file) => file !== undefined) };
}

/**
 * Writes a suite in Anthropic's formats: execution cases as evals.json, trigger cases as a trigger
 * eval set. `filesOf` gives a case's fixture files relative to the skill folder. Every check
 * becomes an expectation; one that skillforge decides by reading a file is written as a statement.
 */
export function nativeToAnthropic(
  suite: Suite,
  filesOf: (testCase: SuiteCase) => readonly string[],
): AnthropicExport {
  const diagnostics: Diagnostic[] = [];
  const executions = suite.cases.filter((c): c is ExecutionCase => c.kind === "execution");
  const triggers = suite.cases.filter((c): c is TriggerCase => c.kind === "trigger");
  leaveOutTaste(executions, diagnostics);
  const numbers = exportNumbers(executions, diagnostics);

  let checksAsText = 0;
  const outside: string[] = [];
  const evals = executions.map((testCase, index): AnthropicEval => {
    const { prompt, files } = withoutInputFilesLine(
      testCase.prompt,
      filesOf(testCase).map(toPosix),
    );
    outside.push(...files.filter(isOutsideSkill));
    checksAsText += testCase.expectedArtifacts.length + fileAssertionsOf(testCase).length;
    return {
      id: numbers[index] ?? index + 1,
      prompt,
      expected_output: testCase.description ?? "",
      files,
      expectations: expectationsOf(testCase).map((expectation) => expectation.text),
    };
  });

  if (outside.length > 0) {
    diagnostics.push({
      severity: "warning",
      code: "ANTHROPIC_FILE_OUTSIDE",
      message: `${plural(outside.length, "input file is", "input files are")} outside the skill folder (${outside.map(quoted).join(", ")}), and Anthropic's evals name input files relative to it`,
    });
  }
  if (checksAsText > 0) {
    diagnostics.push({
      severity: "warning",
      code: "ANTHROPIC_CHECKS_AS_TEXT",
      message: `${plural(checksAsText, "check that skillforge decides by reading a file is", "checks that skillforge decides by reading a file are")} written as plain-text expectations, which Anthropic's grader judges by reading the outputs`,
    });
  }

  const dropped: string[] = [];
  const suiteFields = [
    suite.id === undefined ? null : "id",
    suite.description === undefined ? null : "description",
  ].filter((field) => field !== null);
  if (suiteFields.length > 0) dropped.push(`the suite's ${suiteFields.join(" and ")}`);
  const tagged = suite.cases.filter((c) => c.tags.length > 0).length;
  if (tagged > 0) dropped.push(`tags (${plural(tagged, "case")})`);
  const described = triggers.filter((c) => c.description !== undefined).length;
  if (described > 0) dropped.push(`trigger case descriptions (${described})`);
  const withFixture = triggers.filter((c) => c.fixture !== undefined).length;
  if (withFixture > 0) dropped.push(`trigger case fixtures (${withFixture})`);
  if (dropped.length > 0) {
    diagnostics.push({
      severity: "warning",
      code: "ANTHROPIC_NOT_EXPORTED",
      message: `The export leaves out what Anthropic's formats have no place for: ${dropped.join(", ")}`,
    });
  }

  return {
    evals: evals.length > 0 ? { skill_name: suite.skillName, evals } : null,
    triggerSet:
      triggers.length > 0
        ? triggers.map((c) => ({ query: c.prompt, should_trigger: c.shouldInvoke }))
        : null,
    diagnostics,
  };
}
