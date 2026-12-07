import { z } from "zod";
import { MAX_NAME_LENGTH, SKILL_NAME_PATTERN, SKILL_NAME_RULE } from "../skills/validator.ts";
import { parseJsonPointer } from "../utils/json.ts";
import { DEVICE_NAME_RULE, NOT_A_DEVICE_NAME, relativePathProblem } from "../utils/paths.ts";

export const SUITE_SCHEMA_VERSION = 1;

/**
 * Case and assertion ids appear in file names under the artifact tree, so they stay filename-safe,
 * and that includes the names Windows reserves for devices.
 */
export const ID_PATTERN = new RegExp(`^${NOT_A_DEVICE_NAME}[a-z0-9][a-z0-9_-]{0,63}$`);
export const ID_RULE = `must be 1-64 characters: lowercase letters, digits, '-' or '_', starting with a letter or digit, and ${DEVICE_NAME_RULE}`;

const id = z.string().regex(ID_PATTERN, { message: ID_RULE });
const note = z.string().max(500);
/** A case's description holds what success looks like, which an imported suite brings at length. */
export const MAX_CASE_DESCRIPTION_CHARS = 2000;
const caseNote = z.string().max(MAX_CASE_DESCRIPTION_CHARS);

/**
 * A path relative to a base directory (the suite file, or a run's workspace). It may not be
 * absolute, name a drive, or contain '..', so a suite cannot reach outside the folder it lives in.
 */
const relativePath = z.string().refine((value) => relativePathProblem(value) === null, {
  error: (issue) => relativePathProblem(String(issue.input)) ?? "is not a safe relative path",
});

const prompt = z
  .string()
  .refine((value) => value.trim().length > 0, { error: "must not be empty" })
  .refine((value) => value.length <= 20_000, { error: "must be at most 20,000 characters" });

const tags = z.array(z.string().min(1).max(40)).max(20).default([]);

const jsonPointer = z.string().refine((value) => parseJsonPointer(value) !== null, {
  error: (issue) =>
    `"${String(issue.input)}" is not a JSON Pointer (RFC 6901): use "" for the whole document or "/a/0/b"`,
});

const assertionBase = { id, description: note.optional() };

export const fileExistsSchema = z.strictObject({
  ...assertionBase,
  type: z.literal("file-exists"),
  path: relativePath,
});

export const fileContainsSchema = z
  .strictObject({
    ...assertionBase,
    type: z.literal("file-contains"),
    path: relativePath,
    /** A literal substring; case-sensitive. */
    match: z.string().min(1).optional(),
    /** A regular expression (JavaScript syntax); use `flags` for i, m, s or u. */
    regex: z.string().min(1).optional(),
    flags: z
      .string()
      .regex(/^[imsu]*$/, { message: "may only contain i, m, s and u" })
      .optional(),
  })
  .refine((value) => (value.match === undefined) !== (value.regex === undefined), {
    error: "give exactly one of 'match' (a literal substring) or 'regex'",
  })
  .refine((value) => value.flags === undefined || value.regex !== undefined, {
    error: "'flags' only applies to 'regex'",
    path: ["flags"],
  });

export const jsonSchemaSchema = z.strictObject({
  ...assertionBase,
  type: z.literal("json-schema"),
  path: relativePath,
  /** An inline JSON Schema (draft 2020-12 unless `$schema` says draft-07). */
  schema: z.record(z.string(), z.json()),
});

export const jsonEqualsSchema = z.strictObject({
  ...assertionBase,
  type: z.literal("json-equals"),
  path: relativePath,
  /** Where in the document to look; "" is the whole document. */
  pointer: jsonPointer.default(""),
  /** Any JSON value, including null. Object key order is ignored; array order is not. */
  expected: z.json(),
});

export const MAX_CRITERION_CHARS = 2000;

/**
 * A criterion a separate model session judges against the run's answer and files. Its result is an
 * estimate, so reports label it as model-graded; it still counts toward whether the trial passed.
 */
export const rubricSchema = z.strictObject({
  ...assertionBase,
  type: z.literal("rubric"),
  criterion: z
    .string()
    .refine((value) => value.trim().length > 0, { error: "must not be empty" })
    .refine((value) => value.length <= MAX_CRITERION_CHARS, {
      error: "must be at most 2,000 characters",
    }),
});

export const tasteSchema = z.strictObject({
  ...assertionBase,
  type: z.literal("taste"),
});

export const assertionSchema = z.discriminatedUnion("type", [
  fileExistsSchema,
  fileContainsSchema,
  jsonSchemaSchema,
  jsonEqualsSchema,
  rubricSchema,
  tasteSchema,
]);

export const triggerCaseSchema = z.strictObject({
  id,
  kind: z.literal("trigger"),
  description: caseNote.optional(),
  prompt,
  /** True when the skill is the right tool for this prompt, false for a near-miss or unrelated one. */
  shouldInvoke: z.boolean(),
  tags,
  /** Files the prompt refers to; copied into the workspace. Optional for trigger cases. */
  fixture: relativePath.optional(),
});

export const executionCaseSchema = z
  .strictObject({
    id,
    kind: z.literal("execution"),
    description: caseNote.optional(),
    prompt,
    tags,
    /** A file or folder, relative to the suite file, copied into each run's workspace. */
    fixture: relativePath.optional(),
    /** Files the run must create or change; fixture files the run left alone do not count. */
    expectedArtifacts: z.array(relativePath).max(50).default([]),
    assertions: z.array(assertionSchema).max(100).default([]),
  })
  .refine((value) => value.expectedArtifacts.length + value.assertions.length > 0, {
    error: "needs at least one assertion or expected artifact, otherwise every run would pass",
  })
  .superRefine((value, ctx) => {
    if (value.assertions.filter(isTaste).length > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["assertions"],
        message: "at most one taste check is allowed per case",
      });
    }
  });

export const caseSchema = z.discriminatedUnion("kind", [triggerCaseSchema, executionCaseSchema]);

export const suiteSchema = z.strictObject({
  schemaVersion: z.literal(SUITE_SCHEMA_VERSION),
  /** Names this suite in reports; defaults to the skill name. */
  id: id.optional(),
  description: note.optional(),
  skillName: z
    .string()
    .max(MAX_NAME_LENGTH)
    .regex(SKILL_NAME_PATTERN, { message: SKILL_NAME_RULE }),
  cases: z.array(caseSchema).min(1).max(1000),
});

export type Assertion = z.infer<typeof assertionSchema>;
export type FileExistsAssertion = z.infer<typeof fileExistsSchema>;
export type FileContainsAssertion = z.infer<typeof fileContainsSchema>;
export type JsonSchemaAssertion = z.infer<typeof jsonSchemaSchema>;
export type JsonEqualsAssertion = z.infer<typeof jsonEqualsSchema>;
export type RubricAssertion = z.infer<typeof rubricSchema>;
export type TasteAssertion = z.infer<typeof tasteSchema>;

const FILE_ASSERTION_TYPES = [
  "file-exists",
  "file-contains",
  "json-schema",
  "json-equals",
] as const;
const fileAssertionTypes: ReadonlySet<string> = new Set(FILE_ASSERTION_TYPES);
/** The checks the tool decides itself, by reading a file in the run's workspace. */
export type FileAssertion = Extract<Assertion, { type: (typeof FILE_ASSERTION_TYPES)[number] }>;
export type TriggerCase = z.infer<typeof triggerCaseSchema>;
export type ExecutionCase = z.infer<typeof executionCaseSchema>;
export type SuiteCase = z.infer<typeof caseSchema>;
export type Suite = z.infer<typeof suiteSchema>;

export const isRubric = (assertion: Assertion): assertion is RubricAssertion =>
  assertion.type === "rubric";

export const rubricCriteriaOf = (testCase: ExecutionCase): RubricAssertion[] =>
  testCase.assertions.filter(isRubric);

export const isTaste = (assertion: Assertion): assertion is TasteAssertion =>
  assertion.type === "taste";

export const tasteChecksOf = (testCase: ExecutionCase): TasteAssertion[] =>
  testCase.assertions.filter(isTaste);

export const fileAssertionsOf = (testCase: ExecutionCase): FileAssertion[] =>
  testCase.assertions.filter((a): a is FileAssertion => fileAssertionTypes.has(a.type));

/** Checks the capabilities of this version separately from the suite's format. */
export function unsupportedSuiteFeatures(suite: Suite) {
  return suite.cases.flatMap((testCase) =>
    testCase.kind === "execution"
      ? tasteChecksOf(testCase).map((assertion) => ({
          code: "TASTE_NOT_SUPPORTED" as const,
          message: `case "${testCase.id}" assertion "${assertion.id}": taste checks are not supported yet in this version of Skillforge`,
          hint: "Remove this check to run the suite.",
        }))
      : [],
  );
}
