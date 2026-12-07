import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ZodIssue } from "zod";
import {
  looksLikeAnthropicEvals,
  looksLikeAnthropicTriggerSet,
  SUITE_FILE_NAME,
  SUITE_FOLDER,
} from "../interop/anthropic.ts";
import {
  type ExecutionCase,
  fileAssertionsOf,
  ID_PATTERN,
  type Suite,
  type SuiteCase,
  suiteSchema,
  type TriggerCase,
  unsupportedSuiteFeatures,
} from "../schemas/suite.ts";
import type { Diagnostic } from "../skills/frontmatter.ts";
import { isToolSidePath } from "../skills/validator.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { hashTree } from "../utils/fs-safe.ts";
import { type FileDigest, sha256Hex } from "../utils/hash.ts";
import { canonicalize, isInside, resolveInside, samePath, toPosix } from "../utils/paths.ts";
import { EXAMPLES_PATH, locateExamplesStore } from "./examples.ts";
import { compileJsonSchema } from "./json-schema.ts";

export const MAX_SUITE_BYTES = 5 * 1024 * 1024;

export interface ResolvedFixture {
  /** Canonical absolute path of the fixture file or folder. */
  path: string;
  sha256: string;
  files: FileDigest[];
}

export interface LoadedSuite {
  /** Canonical path of the suite file. */
  file: string;
  /** Canonical folder of the suite file; fixture paths are relative to it. */
  dir: string;
  /** The file's exact text, kept so a benchmark can store the suite it ran verbatim. */
  rawText: string;
  sha256: string;
  suite: Suite;
  /** The name reports use for this suite. */
  id: string;
  triggerCases: TriggerCase[];
  executionCases: ExecutionCase[];
  /** The resolved fixture of a case; null when it declares none. */
  fixtureOf(testCase: SuiteCase): ResolvedFixture | null;
}

export interface SuiteValidation {
  file: string;
  /** True when there is no error; warnings and notes do not fail a suite. */
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Present exactly when `ok` is true. */
  loaded: LoadedSuite | null;
}

export interface SuiteValidationOptions {
  /** Evaluation explicitly opts in; authoring, import and improvement remain fail-closed. */
  allowTaste?: boolean;
  /** The skill under test; a suite written for another skill is an error. */
  skillName?: string;
  /**
   * The skill's folder. A suite inside it but outside `evals/` is copied into the snapshot the
   * model can read, which would hand it the assertions it is graded against.
   */
  skillDir?: string;
}

function indexLabel(node: unknown): string {
  if (node !== null && typeof node === "object" && "id" in node) {
    const id = (node as { id: unknown }).id;
    if (typeof id === "string") return ` "${id}"`;
  }
  return "";
}

/** Names where an issue is, using the case and assertion ids the author wrote. */
function locate(parts: readonly PropertyKey[], raw: unknown): string {
  const segments: string[] = [];
  let node: unknown = raw;
  for (const part of parts) {
    node =
      node !== null && typeof node === "object"
        ? (node as Record<PropertyKey, unknown>)[part]
        : undefined;
    if (typeof part === "number") {
      const last = segments.length - 1;
      segments[last] = `${segments[last] ?? ""}[${part}]${indexLabel(node)}`;
    } else {
      segments.push(String(part));
    }
  }
  return segments.length === 0 ? "the suite" : segments.join(" > ");
}

function describeIssue(issue: ZodIssue, raw: unknown): string {
  const leaf = issue.path.at(-1);
  let message = issue.message;
  if (issue.code === "invalid_union" && message === "Invalid input" && leaf === "expected") {
    message = "is required: give any JSON value, including null";
  } else if (issue.code === "invalid_value" || issue.code === "invalid_type") {
    message = message.replace(/^Invalid input: /, "");
  }
  return `${locate(issue.path, raw)}: ${message}`;
}

function add(
  list: Diagnostic[],
  file: string,
  severity: Diagnostic["severity"],
  code: string,
  message: string,
  hint?: string,
): void {
  list.push({ severity, code, message, file, ...(hint ? { hint } : {}) });
}

function isTrigger(testCase: SuiteCase): testCase is TriggerCase {
  return testCase.kind === "trigger";
}

function isExecution(testCase: SuiteCase): testCase is ExecutionCase {
  return testCase.kind === "execution";
}

/**
 * A hyphenated name such as `csv-report` cannot be written by accident. A one-word name such as
 * `pdf` is ordinary vocabulary, and so is a name read with spaces ("a csv report"), so neither is
 * held against a prompt. The suite generator applies the same rule, so `validate` does not warn
 * about prompts it accepted.
 */
export function promptNamesSkill(prompt: string, skillName: string): boolean {
  if (!skillName.includes("-")) return false;
  const name = skillName.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9-])${name}(?![a-z0-9-])`).test(prompt.toLowerCase());
}

export function normalizePrompt(prompt: string): string {
  return prompt.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Checks that need the parsed suite but no file system. */
function lintSuite(suite: Suite, file: string, diagnostics: Diagnostic[]): void {
  const seenIds = new Set<string>();
  const seenPrompts = new Map<string, string>();
  for (const testCase of suite.cases) {
    if (seenIds.has(testCase.id)) {
      add(
        diagnostics,
        file,
        "error",
        "DUPLICATE_CASE_ID",
        `case id "${testCase.id}" is used more than once`,
        "Case ids name the artifact folders, so each must be unique.",
      );
    }
    seenIds.add(testCase.id);

    if (isTrigger(testCase)) {
      const normalized = normalizePrompt(testCase.prompt);
      const earlier = seenPrompts.get(normalized);
      if (earlier !== undefined) {
        add(
          diagnostics,
          file,
          "warning",
          "DUPLICATE_PROMPT",
          `trigger case "${testCase.id}" repeats the prompt of "${earlier}"`,
          "Use --repeats for repeated trials instead of duplicate cases.",
        );
      } else {
        seenPrompts.set(normalized, testCase.id);
      }
      if (testCase.prompt.trimStart().startsWith("/")) {
        add(
          diagnostics,
          file,
          "warning",
          "PROMPT_IS_SLASH_COMMAND",
          `trigger case "${testCase.id}" starts with "/", which is how a user invokes a skill by hand`,
          "That tests forced invocation, not whether the model chooses the skill. Describe the task in plain words.",
        );
      } else if (promptNamesSkill(testCase.prompt, suite.skillName)) {
        add(
          diagnostics,
          file,
          "warning",
          "PROMPT_NAMES_SKILL",
          `trigger case "${testCase.id}" mentions the skill name "${suite.skillName}"`,
          "Naming the skill makes activation trivial. Describe the task the way a user would.",
        );
      }
    }

    if (isExecution(testCase)) {
      const assertionIds = new Set<string>();
      for (const assertion of testCase.assertions) {
        if (assertionIds.has(assertion.id)) {
          add(
            diagnostics,
            file,
            "error",
            "DUPLICATE_ASSERTION_ID",
            `case "${testCase.id}" has more than one assertion with id "${assertion.id}"`,
          );
        }
        assertionIds.add(assertion.id);
        if (assertion.type === "taste") continue;
        if (assertion.type === "file-contains" && assertion.regex !== undefined) {
          try {
            new RegExp(assertion.regex, assertion.flags ?? "");
          } catch (error) {
            add(
              diagnostics,
              file,
              "error",
              "INVALID_REGEX",
              `case "${testCase.id}" assertion "${assertion.id}": ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        if (assertion.type === "json-schema") {
          try {
            compileJsonSchema(assertion.schema);
          } catch (error) {
            add(
              diagnostics,
              file,
              "error",
              "INVALID_JSON_SCHEMA",
              `case "${testCase.id}" assertion "${assertion.id}": ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    }
  }

  const triggers = suite.cases.filter(isTrigger);
  if (triggers.length > 0) {
    const positives = triggers.filter((c) => c.shouldInvoke).length;
    const negatives = triggers.length - positives;
    if (positives === 0) {
      add(
        diagnostics,
        file,
        "warning",
        "NO_POSITIVE_TRIGGER_CASES",
        "no trigger case expects the skill to be used, so recall cannot be measured",
      );
    }
    if (negatives === 0) {
      add(
        diagnostics,
        file,
        "warning",
        "NO_NEGATIVE_TRIGGER_CASES",
        "no trigger case expects the skill to stay unused, so false positives cannot be measured",
        "Add near-miss prompts: requests close to the skill's topic that it should not handle.",
      );
    }
    if (triggers.length < 20) {
      add(
        diagnostics,
        file,
        "info",
        "FEW_TRIGGER_CASES",
        `${triggers.length} trigger case${triggers.length === 1 ? "" : "s"} (${positives} positive, ${negatives} negative); around 20 mixed cases give steadier estimates`,
      );
    }
  }
}

/**
 * A skill is snapshotted for the model without its `evals/` folder. A suite kept anywhere else in
 * the skill folder would be copied into that snapshot, answer key and all.
 */
async function checkSuiteLocation(
  suiteFile: string,
  skillDir: string,
  file: string,
  diagnostics: Diagnostic[],
): Promise<void> {
  const skill = await canonicalize(skillDir);
  if (!isInside(skill, suiteFile)) return;
  const relative = toPosix(path.relative(skill, suiteFile));
  if (isToolSidePath(relative)) return;
  add(
    diagnostics,
    file,
    "error",
    "SUITE_INSIDE_SKILL",
    `the suite file "${relative}" is inside the skill folder but outside evals/, so it would be copied into the snapshot the model can read`,
    "Move it under evals/ (evals/evals.json is where it is looked for), or keep it outside the skill folder.",
  );
}

/** Refuses a copy or hard link of the answer key in the skill's already-hashed offered files. */
export function refuseOfferedSuiteCopy(
  suite: Pick<LoadedSuite, "sha256">,
  offeredFiles: readonly FileDigest[],
  version: "candidate" | "baseline",
): void {
  const copy = offeredFiles.find((file) => file.sha256 === suite.sha256);
  if (copy === undefined) return;
  throw new SkillforgeError(
    "INVALID_SUITE",
    `The ${version} skill file "${copy.relativePath}" is a byte-for-byte copy of the suite outside evals/, so it would be copied into the snapshot the model can read. Remove the copy or move it under evals/.`,
  );
}

/** Resolves and hashes each fixture, refusing anything that leaves the suite's folder. */
async function resolveFixtures(
  suite: Suite,
  suiteDir: string,
  file: string,
  suiteFile: string,
  skillDir: string | undefined,
  diagnostics: Diagnostic[],
): Promise<Map<string, ResolvedFixture>> {
  const store =
    skillDir !== undefined && suite.cases.some((testCase) => testCase.fixture !== undefined)
      ? await locateExamplesStore(skillDir)
      : null;
  const resolved = new Map<string, ResolvedFixture>();
  if (store?.state === "refused") {
    add(
      diagnostics,
      file,
      "error",
      `FIXTURE_${store.code}`,
      `Cannot check fixtures for copies of the private examples store (${EXAMPLES_PATH}): ${store.message}.`,
      "A fixture is copied into the workspace the AI can read. Fix the examples store before running the suite.",
    );
    return resolved;
  }
  const examples = store?.state === "present" ? store : null;
  const examplesDigest = examples !== null && examples.size > 0 ? examples.sha256 : null;
  const failed = new Set<string>();
  for (const testCase of suite.cases) {
    const relative = testCase.fixture;
    if (relative === undefined || resolved.has(relative) || failed.has(relative)) continue;
    try {
      // Refuses '..', absolute paths and links that resolve outside the suite folder, so an
      // untrusted suite cannot pull arbitrary host files into the model-visible workspace.
      const absolute = await resolveInside(suiteDir, relative);
      const info = await stat(absolute).catch(() => null);
      if (!info) {
        failed.add(relative);
        add(
          diagnostics,
          file,
          "error",
          "FIXTURE_NOT_FOUND",
          `case "${testCase.id}": fixture "${relative}" does not exist (paths are relative to the suite file)`,
        );
        continue;
      }
      const canonical = await canonicalize(absolute);
      // A fixture is copied whole into the workspace the model works in, and the suite file holds
      // the assertions it is graded against. Checked before hashing, which could be a large tree.
      const containsSuite = isInside(canonical, suiteFile);
      if (containsSuite) {
        add(
          diagnostics,
          file,
          "error",
          "FIXTURE_CONTAINS_SUITE",
          `case "${testCase.id}": fixture "${relative}" contains the suite file itself`,
          "A fixture is copied into the workspace the model can read, which would hand it the assertions. Keep fixtures in a folder of their own beside the suite file.",
        );
      }
      const containsExamples = examples !== null && isInside(canonical, examples.file);
      const tree = containsSuite || containsExamples ? null : await hashTree(canonical);
      const copy =
        examplesDigest === null
          ? undefined
          : tree?.files.find((file) => file.sha256 === examplesDigest);
      if (containsExamples || copy !== undefined) {
        const leak =
          copy === undefined
            ? `contains the private examples store (${EXAMPLES_PATH})`
            : `includes "${copy.relativePath}", a byte-for-byte copy of the private examples store (${EXAMPLES_PATH})`;
        add(
          diagnostics,
          file,
          "error",
          "FIXTURE_CONTAINS_EXAMPLES",
          `case "${testCase.id}": fixture "${relative}" ${leak}`,
          "A fixture is copied into the workspace the AI can read. Keep the examples store and its copies out of fixtures.",
        );
      }
      if (tree === null || copy !== undefined) {
        failed.add(relative);
        continue;
      }
      resolved.set(relative, { path: canonical, sha256: tree.sha256, files: tree.files });
    } catch (error) {
      failed.add(relative);
      if (error instanceof SkillforgeError && error.code === "PATH_ESCAPE") {
        add(
          diagnostics,
          file,
          "error",
          "FIXTURE_OUTSIDE_SUITE",
          `case "${testCase.id}": fixture "${relative}" is not inside the suite's folder`,
          "Fixtures must live under the folder that holds the suite file, and links out of it are not followed.",
        );
        continue;
      }
      add(
        diagnostics,
        file,
        "error",
        error instanceof SkillforgeError ? `FIXTURE_${error.code}` : "FIXTURE_UNREADABLE",
        `case "${testCase.id}": fixture "${relative}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return resolved;
}

function lintFixtures(
  suite: Suite,
  fixtures: ReadonlyMap<string, ResolvedFixture>,
  file: string,
  diagnostics: Diagnostic[],
): void {
  for (const testCase of suite.cases) {
    if (!isExecution(testCase) || testCase.fixture === undefined) continue;
    const fixture = fixtures.get(testCase.fixture);
    if (!fixture) continue;
    // A single-file fixture lands at the workspace root under its own name.
    const present = new Set(
      fixture.files.map((f) => f.relativePath.replaceAll("\\", "/").toLowerCase()),
    );
    for (const assertion of fileAssertionsOf(testCase)) {
      if (present.has(assertion.path.replaceAll("\\", "/").toLowerCase())) {
        add(
          diagnostics,
          file,
          "warning",
          "ASSERTS_ON_FIXTURE",
          `case "${testCase.id}" assertion "${assertion.id}" checks "${assertion.path}", which is part of the fixture`,
          "That file exists before the run, so the assertion can pass without the skill doing anything.",
        );
      }
    }
  }
}

const shellArg = (file: string): string => (/\s/.test(file) ? `"${file}"` : file);

/**
 * Names the command that turns the eval files of Anthropic's skill-creator into a suite. The
 * schema errors such a file would raise say nothing useful, so this one error replaces them.
 */
async function anthropicFormat(
  raw: unknown,
  suiteFile: string,
  skillDir: string | undefined,
): Promise<{ code: string; message: string } | null> {
  const file = path.resolve(suiteFile);
  const skill = skillDir === undefined ? "<skilldir>" : shellArg(skillDir);
  if (looksLikeAnthropicEvals(raw)) {
    const inPlace =
      skillDir !== undefined &&
      samePath(
        await canonicalize(file),
        await canonicalize(path.join(skillDir, SUITE_FOLDER, SUITE_FILE_NAME)),
      );
    return {
      code: "SUITE_ANTHROPIC_EVALS",
      message: `this is the evals.json of Anthropic's skill-creator, not a skillforge suite. Turn it into one with: skillforge eval import ${skill}${inPlace ? "" : ` --from ${shellArg(file)}`}`,
    };
  }
  if (looksLikeAnthropicTriggerSet(raw)) {
    return {
      code: "SUITE_ANTHROPIC_TRIGGER_SET",
      message: `this is a trigger eval set of Anthropic's skill-creator, not a skillforge suite. Turn it into one with: skillforge eval import ${skill} --trigger-set ${shellArg(file)}`,
    };
  }
  return null;
}

/**
 * Validates a suite file and reports every problem it can find, with the case and assertion ids
 * the author wrote. It never throws for a bad suite; use `loadSuite` for that.
 */
export async function validateSuiteFile(
  suiteFile: string,
  options: SuiteValidationOptions = {},
): Promise<SuiteValidation> {
  const diagnostics: Diagnostic[] = [];
  const fail = (): SuiteValidation => ({
    file: suiteFile,
    ok: false,
    diagnostics,
    loaded: null,
  });

  const info = await stat(suiteFile).catch(() => null);
  if (!info?.isFile()) {
    add(diagnostics, suiteFile, "error", "SUITE_NOT_FOUND", `suite file not found: ${suiteFile}`);
    return fail();
  }
  if (info.size > MAX_SUITE_BYTES) {
    add(
      diagnostics,
      suiteFile,
      "error",
      "SUITE_TOO_LARGE",
      `suite file is ${info.size} bytes; the limit is ${MAX_SUITE_BYTES}`,
    );
    return fail();
  }

  const bytes = await readFile(suiteFile);
  const rawText = bytes.toString("utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText);
  } catch (error) {
    add(
      diagnostics,
      suiteFile,
      "error",
      "SUITE_JSON",
      `not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
    return fail();
  }

  const parsed = suiteSchema.safeParse(raw);
  if (!parsed.success) {
    const anthropic = await anthropicFormat(raw, suiteFile, options.skillDir);
    if (anthropic !== null) {
      add(diagnostics, suiteFile, "error", anthropic.code, anthropic.message);
      return fail();
    }
    for (const issue of parsed.error.issues) {
      add(diagnostics, suiteFile, "error", "SUITE_SCHEMA", describeIssue(issue, raw));
    }
    return fail();
  }
  const suite = parsed.data;
  for (const feature of unsupportedSuiteFeatures(suite)) {
    if (options.allowTaste) continue;
    add(diagnostics, suiteFile, "error", feature.code, feature.message, feature.hint);
  }

  if (options.skillName !== undefined && suite.skillName !== options.skillName) {
    add(
      diagnostics,
      suiteFile,
      "error",
      "SKILL_NAME_MISMATCH",
      `the suite is for skill "${suite.skillName}" but the skill under test is "${options.skillName}"`,
    );
  }
  if (suite.id !== undefined && !ID_PATTERN.test(suite.id)) {
    add(diagnostics, suiteFile, "error", "SUITE_ID", `suite id "${suite.id}" is not a valid id`);
  }
  lintSuite(suite, suiteFile, diagnostics);

  const canonicalFile = await canonicalize(suiteFile);
  const dir = await canonicalize(path.dirname(suiteFile));
  if (options.skillDir !== undefined) {
    await checkSuiteLocation(canonicalFile, options.skillDir, suiteFile, diagnostics);
  }
  const fixtures = await resolveFixtures(
    suite,
    dir,
    suiteFile,
    canonicalFile,
    options.skillDir,
    diagnostics,
  );
  lintFixtures(suite, fixtures, suiteFile, diagnostics);

  const ok = !diagnostics.some((d) => d.severity === "error");
  if (!ok) return fail();

  const loaded: LoadedSuite = {
    file: canonicalFile,
    dir,
    rawText,
    sha256: sha256Hex(bytes),
    suite,
    id: suite.id ?? suite.skillName,
    triggerCases: suite.cases.filter(isTrigger),
    executionCases: suite.cases.filter(isExecution),
    fixtureOf: (testCase) =>
      testCase.fixture === undefined ? null : (fixtures.get(testCase.fixture) ?? null),
  };
  return { file: suiteFile, ok: true, diagnostics, loaded };
}

export function formatDiagnostics(diagnostics: readonly Diagnostic[]): string {
  return diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `  - [${d.code}] ${d.message}`)
    .join("\n");
}

/** Loads a suite that passes validation; throws `INVALID_SUITE` with every error otherwise. */
export async function loadSuite(
  suiteFile: string,
  options: SuiteValidationOptions = {},
): Promise<LoadedSuite> {
  const result = await validateSuiteFile(suiteFile, options);
  if (!result.ok || !result.loaded) {
    const notFound = result.diagnostics.some((d) => d.code === "SUITE_NOT_FOUND");
    throw new SkillforgeError(
      notFound ? "NOT_FOUND" : "INVALID_SUITE",
      `Suite ${suiteFile} is invalid:\n${formatDiagnostics(result.diagnostics)}`,
      { details: { diagnostics: result.diagnostics } },
    );
  }
  return result.loaded;
}
