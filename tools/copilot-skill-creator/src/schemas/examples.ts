import { z } from "zod";
import {
  MAX_EXAMPLE_NOTE_CHARS,
  MAX_EXAMPLE_OUTPUT_CHARS,
  MAX_EXAMPLE_TASK_CHARS,
  MAX_EXAMPLES,
  MAX_STYLE_NOTE_CHARS,
} from "../evals/judge-limits.ts";
import { MAX_NAME_LENGTH, SKILL_NAME_PATTERN, SKILL_NAME_RULE } from "../skills/validator.ts";
import { relativePathProblem } from "../utils/paths.ts";
import { BENCHMARK_ID_PATTERN, runRecordSchema } from "./run.ts";
import { ID_PATTERN, ID_RULE } from "./suite.ts";

export const EXAMPLES_SCHEMA_VERSION = 1;
export const EXAMPLES_FILE = "examples.json";

// Use the same UTF-16 length as the judge.
const maxChars = (limit: number) =>
  z.string().refine((text) => text.length <= limit, {
    error: `must be at most ${limit.toLocaleString("en-US")} characters`,
  });
const nonBlank = (limit: number) =>
  maxChars(limit).refine((text) => text.trim().length > 0, { error: "must not be blank" });
const id = z.string().regex(ID_PATTERN, { message: ID_RULE });

export const exampleVerdictSchema = z.enum(["liked", "not-me"]);

/** Informational only: not proof of how the example was produced. */
export const exampleSourceSchema = z.strictObject({
  kind: z.literal("review"),
  benchmarkId: runRecordSchema.shape.benchmarkId.refine(
    (id) => BENCHMARK_ID_PATTERN.test(id) && !id.includes("..") && relativePathProblem(id) === null,
    { error: "must be a safe benchmark id (1-128 letters, digits, '.', '_' or '-')" },
  ),
  evalId: runRecordSchema.shape.evalId,
  arm: runRecordSchema.shape.arm,
  trial: runRecordSchema.shape.trial,
});

export const exampleSchema = z.strictObject({
  id,
  task: nonBlank(MAX_EXAMPLE_TASK_CHARS),
  output: nonBlank(MAX_EXAMPLE_OUTPUT_CHARS),
  verdict: exampleVerdictSchema,
  note: maxChars(MAX_EXAMPLE_NOTE_CHARS).optional(),
  source: exampleSourceSchema.optional(),
});

export const examplesSchema = z.strictObject({
  schemaVersion: z.literal(EXAMPLES_SCHEMA_VERSION),
  skillName: maxChars(MAX_NAME_LENGTH).regex(SKILL_NAME_PATTERN, { message: SKILL_NAME_RULE }),
  styleNote: nonBlank(MAX_STYLE_NOTE_CHARS).optional(),
  examples: z.array(exampleSchema).max(MAX_EXAMPLES, {
    error: `must contain at most ${MAX_EXAMPLES} examples`,
  }),
});

export type ExampleVerdict = z.infer<typeof exampleVerdictSchema>;
export type ExampleSource = z.infer<typeof exampleSourceSchema>;
export type Example = z.infer<typeof exampleSchema>;
export type ExamplesStore = z.infer<typeof examplesSchema>;
