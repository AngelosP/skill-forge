import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  evaluateAssertion,
  evaluateExpectedArtifact,
  type FinalWorkspace,
  normalizeRelative,
} from "../evals/assertions.ts";
import {
  type LoadedSuite,
  promptNamesSkill,
  type ResolvedFixture,
  type SuiteValidation,
  validateSuiteFile,
} from "../evals/suite.ts";
import type { OutputFile } from "../runtime/isolation/workspace.ts";
import type { ExecutionCase, SuiteCase, TriggerCase } from "../schemas/suite.ts";
import type { Diagnostic } from "../skills/frontmatter.ts";
import { type LoadedSkill, snapshotSkill } from "../skills/repository.ts";
import { copyTreeSafe, hashTree, readTextLimited } from "../utils/fs-safe.ts";
import { oneLine, plural } from "../utils/text.ts";
import { bulletList, describeProblem } from "./draft.ts";
import { type Checked, type LoopResult, runLoop } from "./loop.ts";
import { renderPrompt } from "./prompts.ts";
import { type AuthoringRun, copyOutputs, type SessionOutput } from "./session.ts";

/** Where the model writes the suite, relative to its working directory. */
export const SUITE_DIR = "suite";
const SUITE_FILE = `${SUITE_DIR}/evals.json`;
const KEPT_PREFIXES = [`${SUITE_DIR}/fixtures/`, `${SUITE_DIR}/reference/`];

/** Suite warnings worth a repair session. The rest are shown to the user, or covered below. */
const REPAIRABLE_WARNINGS: ReadonlySet<string> = new Set(["DUPLICATE_PROMPT"]);

const MAX_SKILL_TEXT_BYTES = 48 * 1024;
const NEAR_MISS_TAG = "near-miss";

export interface SuiteCounts {
  positives: number;
  negatives: number;
  /** How many of the negatives must be tagged `near-miss`. */
  nearMisses: number;
  executions: number;
}

export interface SuiteGenerationInput {
  skill: LoadedSkill;
  counts: SuiteCounts;
  maxRepairs: number;
}

export interface SuiteWork {
  /** Files kept from `suite/`, relative to the attempt folder. */
  files: string[];
  /** Files written anywhere else in the working directory; they are not kept. */
  stray: string[];
  /** Skill files the model created, changed or deleted. The skill is put back as it was. */
  skillChanged: string[];
  /** Files written outside the working directory altogether, which are never collected. */
  writtenElsewhere: string[];
  /** Commands and other actions the model tried that the sandbox refused. */
  rejected: string[];
}

/** One check of an execution case, run where nothing was done and where the reference was laid over the fixture. */
export interface CheckProof {
  caseId: string;
  check: string;
  passesOnFixture: boolean;
  passesOnReference: boolean;
}

export interface SuiteCheck {
  validation: SuiteValidation;
  work: SuiteWork;
  proofs: CheckProof[];
}

export interface SuiteGeneration {
  loop: LoopResult<SuiteCheck>;
  /** The chosen attempt's `suite/` folder, or null when no attempt was usable. */
  suiteDir: string | null;
}

function slotFixture(k: number): string {
  return `fixtures/execution-${k}`;
}

/** The folders a generated suite may use. The model cannot make a folder, so the tool makes them. */
export function suiteFolders(executions: number): string[] {
  const folders = [SUITE_DIR, `${SUITE_DIR}/fixtures`, `${SUITE_DIR}/reference`];
  for (let k = 1; k <= executions; k += 1) {
    folders.push(`${SUITE_DIR}/${slotFixture(k)}`, `${SUITE_DIR}/reference/execution-${k}`);
  }
  return folders;
}

/** The prepared folders, as the prompts list them. */
export function slotsText(executions: number): string {
  if (executions === 0) {
    return "  - None: no execution cases are wanted this time, so leave `suite/reference/` empty.";
  }
  const lines: string[] = [];
  for (let k = 1; k <= executions; k += 1) {
    lines.push(
      `  - Execution case ${k}: \`"fixture": "${slotFixture(k)}"\`, with its input files in \`suite/${slotFixture(k)}/\` and its reference output in \`suite/reference/execution-${k}/\`.`,
    );
  }
  return lines.join("\n");
}

function slotChoice(executions: number): string {
  if (executions === 1) return `the prepared folder "${slotFixture(1)}"`;
  return `one of the prepared folders, "${slotFixture(1)}" to "${slotFixture(executions)}"`;
}

/** The slot a fixture path names, or null when it names none of the prepared folders. */
function slotOf(fixture: string | undefined, executions: number): number | null {
  if (fixture === undefined) return null;
  const normalized = normalizeRelative(fixture).replace(/\/+$/, "");
  const match = /^fixtures\/execution-([1-9]\d*)$/i.exec(normalized);
  const k = match ? Number(match[1]) : 0;
  return k >= 1 && k <= executions ? k : null;
}

function isUnderReference(fixture: string): boolean {
  return normalizeRelative(fixture).split("/")[0]?.toLowerCase() === "reference";
}

function saysSkill(prompt: string, name: string): boolean {
  return /\bskills?\b/i.test(prompt.toLowerCase().replaceAll(name, " "));
}

/**
 * File names a prompt mentions, such as `commits.txt`. Only data and document extensions count, so
 * `Node.js` or `v2.1` is not taken for a file, and a file described in words is not seen at all.
 */
const FILE_NAME =
  /\b[\w-]+\.(?:txt|csv|tsv|json|jsonl|ndjson|md|markdown|ya?ml|xml|log|ini|toml|html?|pdf|docx?|xlsx?|pptx?)\b/gi;

function namedFiles(prompt: string): string[] {
  return [...new Set(prompt.match(FILE_NAME) ?? [])];
}

function listOf(items: readonly string[]): string {
  const quoted = items.map((item) => `\`${item}\``);
  return quoted.length < 2
    ? (quoted[0] ?? "")
    : `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
}

function promptProblems(testCase: SuiteCase, name: string): string[] {
  const problems: string[] = [];
  const label = `case "${testCase.id}"`;
  if (testCase.prompt.trimStart().startsWith("/")) {
    problems.push(
      `${label}: the prompt starts with "/", which is how a person calls a skill by hand. Write the request in plain words.`,
    );
  }
  if (promptNamesSkill(testCase.prompt, name)) {
    problems.push(
      `${label}: the prompt names the skill ("${name}"). Describe the task the way a user would, without naming the skill.`,
    );
  }
  if (saysSkill(testCase.prompt, name)) {
    problems.push(
      `${label}: the prompt says "skill". Describe only the task: whether Copilot picks the skill on its own is what is measured.`,
    );
  }
  const files =
    testCase.kind === "trigger" && testCase.fixture === undefined
      ? namedFiles(testCase.prompt)
      : [];
  if (files.length > 0) {
    problems.push(
      `${label}: the prompt names ${listOf(files)}, but the case has no fixture, so its trial starts in an empty folder, where a model that cannot find a file usually stops to ask for it instead of choosing a skill. Give the case a \`fixture\` in \`suite/fixtures/\` that holds the input files it refers to.`,
    );
  }
  return problems;
}

export function isNearMiss(testCase: TriggerCase): boolean {
  return !testCase.shouldInvoke && testCase.tags.some((tag) => tag.toLowerCase() === NEAR_MISS_TAG);
}

export interface CaseCounts {
  trigger: number;
  positive: number;
  negative: number;
  nearMiss: number;
  execution: number;
  /** Assertions and expected artifacts over all execution cases. */
  checks: number;
}

export function countCases(loaded: LoadedSuite): CaseCounts {
  const triggers = loaded.triggerCases;
  const positive = triggers.filter((c) => c.shouldInvoke).length;
  return {
    trigger: triggers.length,
    positive,
    negative: triggers.length - positive,
    nearMiss: triggers.filter(isNearMiss).length,
    execution: loaded.executionCases.length,
    checks: loaded.executionCases.reduce(
      (sum, c) => sum + c.assertions.length + c.expectedArtifacts.length,
      0,
    ),
  };
}

function countProblems(validation: SuiteValidation, counts: SuiteCounts): string[] {
  if (!validation.loaded) return [];
  const found = countCases(validation.loaded);
  const problems: string[] = [];
  if (found.positive < counts.positives) {
    problems.push(
      `Found ${plural(found.positive, "positive trigger case")} ("shouldInvoke": true); write at least ${counts.positives}.`,
    );
  }
  if (found.negative < counts.negatives) {
    problems.push(
      `Found ${plural(found.negative, "negative trigger case")} ("shouldInvoke": false); write at least ${counts.negatives}.`,
    );
  }
  if (found.nearMiss < counts.nearMisses) {
    problems.push(
      `Only ${found.nearMiss} of the negative trigger cases are tagged "${NEAR_MISS_TAG}"; at least ${counts.nearMisses} should be.`,
    );
  }
  if (found.execution < counts.executions) {
    problems.push(
      `Found ${plural(found.execution, "execution case")}; write ${counts.executions}, one for each prepared pair of folders.`,
    );
  }
  return problems;
}

async function listFolder(dir: string): Promise<OutputFile[]> {
  if (!(await stat(dir).catch(() => null))?.isDirectory()) return [];
  const tree = await hashTree(dir);
  return tree.files.map((file) => ({
    ...file,
    absolutePath: path.join(dir, ...file.relativePath.split("/")),
    status: "unchanged" as const,
  }));
}

/** The workspace a run of the case starts in: the fixture folder's files, none of them touched. */
function untouched(fixture: ResolvedFixture | null): FinalWorkspace {
  const files = new Map<string, OutputFile>();
  for (const file of fixture?.files ?? []) {
    files.set(file.relativePath, {
      ...file,
      absolutePath: path.join(fixture?.path ?? "", ...file.relativePath.split("/")),
      status: "unchanged",
    });
  }
  return { files };
}

/** The workspace a correct run would leave: the fixture with the reference files laid over it. */
function overlaid(before: FinalWorkspace, reference: readonly OutputFile[]): FinalWorkspace {
  const files = new Map(before.files);
  for (const file of reference) {
    const original = before.files.get(file.relativePath);
    const status =
      original === undefined
        ? "created"
        : original.sha256 === file.sha256
          ? "unchanged"
          : "modified";
    files.set(file.relativePath, { ...file, status });
  }
  return { files };
}

async function proveExecutionCases(
  attemptDir: string,
  validation: SuiteValidation,
  executions: number,
): Promise<{ problems: string[]; proofs: CheckProof[] }> {
  const loaded = validation.loaded;
  const problems: string[] = [];
  const proofs: CheckProof[] = [];
  if (!loaded) return { problems, proofs };

  for (const testCase of loaded.triggerCases) {
    if (testCase.fixture !== undefined && isUnderReference(testCase.fixture)) {
      problems.push(
        `case "${testCase.id}": its fixture "${testCase.fixture}" is under reference/, which holds the answers. Keep trigger fixtures directly in \`suite/fixtures/\`.`,
      );
    }
  }

  const owners = new Map<number, string>();
  for (const testCase of loaded.executionCases) {
    const label = `case "${testCase.id}"`;
    const slot = slotOf(testCase.fixture, executions);
    if (slot === null) {
      if (executions === 0) {
        problems.push(
          `${label}: no execution cases were asked for, so there is no prepared folder for it. Remove the case.`,
        );
        continue;
      }
      const given = testCase.fixture === undefined ? "none" : `"${testCase.fixture}"`;
      problems.push(`${label}: its fixture must be ${slotChoice(executions)}, not ${given}.`);
      continue;
    }
    const owner = owners.get(slot);
    if (owner !== undefined) {
      problems.push(
        `cases "${owner}" and "${testCase.id}" both use "${slotFixture(slot)}". Give each execution case a prepared folder of its own.`,
      );
      continue;
    }
    owners.set(slot, testCase.id);

    const fixture = loaded.fixtureOf(testCase);
    if ((fixture?.files.length ?? 0) === 0) {
      problems.push(
        `${label}: its fixture folder \`suite/${slotFixture(slot)}/\` has no files. Put in it the files the task starts from, at least one.`,
      );
    }
    const referenceDir = `suite/reference/execution-${slot}/`;
    const reference = await listFolder(
      path.join(attemptDir, SUITE_DIR, "reference", `execution-${slot}`),
    );
    if (reference.length === 0) {
      problems.push(
        `${label} has no reference output: write into \`${referenceDir}\` the files a correct run creates or changes, at the paths its checks read.`,
      );
      continue;
    }
    proofs.push(...(await proveCase(testCase, fixture, reference, referenceDir, problems)));
  }
  return { problems, proofs };
}

async function proveCase(
  testCase: ExecutionCase,
  fixture: ResolvedFixture | null,
  reference: readonly OutputFile[],
  referenceDir: string,
  problems: string[],
): Promise<CheckProof[]> {
  const label = `case "${testCase.id}"`;
  const before = untouched(fixture);
  const after = overlaid(before, reference);
  const proofs: CheckProof[] = [];
  for (const assertion of testCase.assertions) {
    if (assertion.type === "rubric" || assertion.type === "taste") {
      const kind = assertion.type === "rubric" ? "a rubric criterion" : "a taste check";
      problems.push(
        `${label} check "${assertion.id}" is ${kind}. A generated suite may use only file checks, which can be proven against the fixture and the reference output; replace it with one, or remove it.`,
      );
      continue;
    }
    const onFixture = await evaluateAssertion(assertion, before);
    const onReference = await evaluateAssertion(assertion, after);
    proofs.push({
      caseId: testCase.id,
      check: assertion.id,
      passesOnFixture: onFixture.passed,
      passesOnReference: onReference.passed,
    });
    if (onFixture.passed) {
      problems.push(
        `${label} check "${assertion.id}" already passes on the untouched fixture, so it would pass even if nothing were done. Make it check something only a correct run produces.`,
      );
    }
    if (!onReference.passed) {
      problems.push(
        `${label} check "${assertion.id}" fails on the reference output in ${referenceDir}: ${oneLine(onReference.message, 300)}. Work out what following the skill's steps on the fixture produces, then correct whichever of the check and the reference differs from that.`,
      );
    }
  }
  for (const artifact of testCase.expectedArtifacts) {
    const onFixture = evaluateExpectedArtifact(artifact, before);
    const onReference = evaluateExpectedArtifact(artifact, after);
    proofs.push({
      caseId: testCase.id,
      check: onReference.id,
      passesOnFixture: onFixture.passed,
      passesOnReference: onReference.passed,
    });
    if (!onReference.passed) {
      problems.push(
        `${label} expects "${artifact}" to be produced, but the reference output does not create or change it. Add it to ${referenceDir}, or take it out of expectedArtifacts.`,
      );
    }
  }
  return proofs;
}

function repairable(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return diagnostics.filter(
    (d) => d.severity === "error" || (d.severity === "warning" && REPAIRABLE_WARNINGS.has(d.code)),
  );
}

interface Known {
  name: string;
  /** The pristine skill, as the model was given it. */
  seedSkillDir: string;
  /** Each skill file the model was given, by its path inside the skill, with its hash. */
  original: ReadonlyMap<string, string>;
  executions: number;
}

/** Makes a folder in an attempt; a file of that name, which the checker reports, is left alone. */
async function makeFolder(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST" && code !== "ENOTDIR") throw error;
  }
}

async function collectSuite(
  session: SessionOutput,
  attemptDir: string,
  known: Known,
): Promise<SuiteWork> {
  const prefix = `${known.name}/`;
  const work: SuiteWork = {
    files: [],
    stray: [],
    skillChanged: [],
    writtenElsewhere: session.writtenElsewhere,
    rejected: session.rejected,
  };
  const seen = new Set<string>();
  for (const output of session.outputs) {
    if (!output.relativePath.startsWith(prefix)) continue;
    const inSkill = output.relativePath.slice(prefix.length);
    seen.add(inSkill);
    if (known.original.get(inSkill) !== output.sha256) work.skillChanged.push(output.relativePath);
  }
  for (const inSkill of known.original.keys()) {
    if (!seen.has(inSkill)) work.skillChanged.push(`${prefix}${inSkill}`);
  }
  work.skillChanged.sort();

  await copyOutputs(session.outputs, attemptDir, (relative) => {
    if (relative.startsWith(prefix)) return null;
    if (relative === SUITE_FILE || KEPT_PREFIXES.some((kept) => relative.startsWith(kept))) {
      work.files.push(relative);
      return relative;
    }
    work.stray.push(relative);
    return null;
  });
  // The next repair starts from this attempt, so it gets the skill as it was, whatever the model did.
  await copyTreeSafe(known.seedSkillDir, path.join(attemptDir, known.name));
  // Only files are copied out. An empty prepared folder is still there, so it is reported as empty
  // rather than as missing.
  for (let k = 1; k <= known.executions; k += 1) {
    await makeFolder(path.join(attemptDir, SUITE_DIR, ...slotFixture(k).split("/")));
  }
  return work;
}

function nothingWritten(work: SuiteWork): string {
  const misplaced = [...work.stray, ...work.writtenElsewhere];
  const elsewhere =
    misplaced.length > 0
      ? ` These files were written elsewhere: ${misplaced
          .slice(0, 10)
          .map((file) => `\`${file}\``)
          .join(", ")}.`
      : "";
  return `Nothing was written to \`${SUITE_FILE}\`.${elsewhere} Write the suite to \`${SUITE_FILE}\`.`;
}

async function checkSuite(
  attemptDir: string,
  work: SuiteWork,
  known: Known,
  counts: SuiteCounts,
): Promise<Checked<SuiteCheck>> {
  const suiteRoot = path.join(attemptDir, SUITE_DIR);
  const validation = await validateSuiteFile(path.join(suiteRoot, "evals.json"), {
    skillName: known.name,
  });
  const described = (diagnostics: readonly Diagnostic[]) =>
    repairable(diagnostics).map((d) => describeProblem(d, suiteRoot, SUITE_DIR));
  if (!work.files.includes(SUITE_FILE)) {
    return {
      value: { validation, work, proofs: [] },
      problems: [nothingWritten(work)],
      blocking: true,
    };
  }
  if (!validation.ok) {
    return {
      value: { validation, work, proofs: [] },
      problems: described(validation.diagnostics),
      blocking: true,
    };
  }
  const proved = await proveExecutionCases(attemptDir, validation, known.executions);
  const wording = (validation.loaded?.suite.cases ?? []).flatMap((c) =>
    promptProblems(c, known.name),
  );
  return {
    value: { validation, work, proofs: proved.proofs },
    problems: [
      ...proved.problems,
      ...described(validation.diagnostics),
      ...countProblems(validation, counts),
      ...wording,
    ],
    blocking: proved.problems.length > 0,
  };
}

async function skillText(seedSkillDir: string, name: string): Promise<string> {
  const read = await readTextLimited(path.join(seedSkillDir, "SKILL.md"), MAX_SKILL_TEXT_BYTES);
  if (!read.truncated) return read.text.trimEnd();
  return `${read.text}\n\n[Only the first ${MAX_SKILL_TEXT_BYTES} bytes are shown here. Read \`${name}/SKILL.md\` for the rest.]`;
}

/**
 * Writes an evaluation suite for a skill, proves every execution check against the reference
 * output the model wrote with it, and asks for repairs until nothing is left to fix or the budget
 * is spent. The model sees the skill as the benchmark offers it, without its `evals/` folder.
 */
export async function generateSuite(
  run: AuthoringRun,
  input: SuiteGenerationInput,
): Promise<SuiteGeneration> {
  const { skill, counts } = input;
  const seedDir = path.join(run.dir, "seed");
  const snapshot = await snapshotSkill(skill, seedDir);
  const known: Known = {
    name: skill.name,
    seedSkillDir: snapshot.dir,
    original: new Map(snapshot.files.map((file) => [file.relativePath, file.sha256])),
    executions: counts.executions,
  };
  const folders = suiteFolders(counts.executions);
  const slots = slotsText(counts.executions);
  const attempts = 1 + input.maxRepairs;
  let checked = 0;
  const loop = await runLoop<SuiteWork, SuiteCheck>(run, {
    maxRepairs: input.maxRepairs,
    first: async () => {
      run.say("Writing the suite.");
      return {
        label: "generate",
        prompt: await renderPrompt("generate-evals", {
          name: skill.name,
          skillText: await skillText(snapshot.dir, skill.name),
          positives: String(counts.positives),
          negatives: String(counts.negatives),
          nearMisses: String(counts.nearMisses),
          executions: String(counts.executions),
          slots,
        }),
        seedDir,
        folders,
      };
    },
    repair: async (previous) => {
      run.say(`Repairing the suite (attempt ${previous.n + 1} of at most ${attempts}).`);
      return {
        label: "repair",
        prompt: await renderPrompt("repair-evals", {
          name: skill.name,
          problems: bulletList(previous.problems),
          slots,
        }),
        seedDir: previous.dir,
        folders,
      };
    },
    collect: (session, dir) => collectSuite(session, dir, known),
    check: async (dir, work) => {
      const result = await checkSuite(dir, work, known, counts);
      checked += 1;
      run.say(
        result.problems.length === 0
          ? `Attempt ${checked} passes every check.`
          : `Attempt ${checked} has ${plural(result.problems.length, "problem")} to fix.`,
      );
      return result;
    },
  });
  const chosen = loop.chosen;
  return { loop, suiteDir: chosen === null ? null : path.join(chosen.dir, SUITE_DIR) };
}
