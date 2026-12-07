import { z } from "zod";
import { MAX_NAME_LENGTH, SKILL_NAME_PATTERN, SKILL_NAME_RULE } from "../skills/validator.ts";
import { relativePathProblem } from "../utils/paths.ts";
import { BENCHMARK_ID_PATTERN, runRecordSchema } from "./run.ts";

export const VERDICTS_SCHEMA_VERSION = 1;
export const VERDICTS_FILE = "verdicts.json";
/** Readers must also apply this to the raw file before parsing JSON. */
export const MAX_VERDICTS_BYTES = 5 * 1024 * 1024;
export const MAX_VERDICT_OUTPUTS = 5000;
export const MAX_VERDICT_NOTE_CHARS = 1000;

export const verdictSchema = z.enum(["pending", "approved", "rejected"]);
export type Verdict = z.infer<typeof verdictSchema>;
export const VERDICT_TO_EXAMPLE = { approved: "liked", rejected: "not-me" } as const;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, { message: "must be a SHA-256 hex digest" });
const { evalId, arm, trial } = runRecordSchema.shape;
const verdictOutputSchema = z.strictObject({
  evalId,
  arm,
  trial,
  answerSha256: sha256.nullable(),
  verdict: verdictSchema,
  note: z.string().max(MAX_VERDICT_NOTE_CHARS).optional(),
  saveAsExample: z.boolean().optional(),
});
export type VerdictOutput = z.infer<typeof verdictOutputSchema>;

type OutputIdentity = Pick<VerdictOutput, "evalId" | "arm" | "trial">;

function outputKey({ evalId, arm, trial }: OutputIdentity): string {
  return JSON.stringify([evalId, arm, trial]);
}

function describeOutput({ evalId, arm, trial }: OutputIdentity): string {
  return `output "${evalId}" (${arm}, trial ${trial})`;
}

export const verdictsSchema = z
  .strictObject({
    schemaVersion: z.literal(VERDICTS_SCHEMA_VERSION),
    benchmarkId: z
      .string()
      .refine(
        (value) =>
          BENCHMARK_ID_PATTERN.test(value) &&
          !value.includes("..") &&
          relativePathProblem(value) === null,
        {
          message: "must be a safe benchmark folder name (1-128 characters; no separators or '..')",
        },
      ),
    skill: z.strictObject({
      name: z.string().max(MAX_NAME_LENGTH).regex(SKILL_NAME_PATTERN, { message: SKILL_NAME_RULE }),
      snapshotSha256: sha256,
    }),
    savedAt: z.iso.datetime({ offset: true }),
    outputs: z.array(verdictOutputSchema).max(MAX_VERDICT_OUTPUTS),
  })
  .superRefine((record, ctx) => {
    const seen = new Set<string>();
    for (const [index, output] of record.outputs.entries()) {
      const key = outputKey(output);
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["outputs", index],
          message: `${describeOutput(output)} has more than one verdict entry`,
        });
      }
      seen.add(key);
      if (output.saveAsExample !== undefined && output.verdict === "pending") {
        ctx.addIssue({
          code: "custom",
          path: ["outputs", index, "saveAsExample"],
          message: "only an approved or rejected output can be saved as an example",
        });
      }
    }
  });
export type Verdicts = z.infer<typeof verdictsSchema>;

export function checkVerdicts(
  value: unknown,
): { verdicts: Verdicts; problem: null } | { verdicts: null; problem: string } {
  const result = verdictsSchema.safeParse(value);
  if (result.success) {
    if (Buffer.byteLength(JSON.stringify(result.data), "utf8") > MAX_VERDICTS_BYTES) {
      return { verdicts: null, problem: `it exceeds the ${MAX_VERDICTS_BYTES} byte limit` };
    }
    return { verdicts: result.data, problem: null };
  }
  const issue = result.error.issues[0];
  return {
    verdicts: null,
    problem: `it does not match the verdicts format (${issue ? `${issue.path.join(".") || "file"}: ${issue.message}` : "unknown problem"})`,
  };
}

export type VerdictRunOutput = Pick<VerdictOutput, "evalId" | "arm" | "trial" | "answerSha256">;

export interface VerdictRun {
  benchmarkId: string;
  snapshotSha256: string;
  outputs: readonly VerdictRunOutput[];
}

export interface ReconciledVerdicts {
  usable: boolean;
  complete: boolean;
  outputs: VerdictOutput[];
  problems: string[];
}

function pendingVerdict({ evalId, arm, trial, answerSha256 }: VerdictRunOutput): VerdictOutput {
  return { evalId, arm, trial, answerSha256, verdict: "pending" };
}

export function reconcileVerdicts(record: Verdicts, run: VerdictRun): ReconciledVerdicts {
  const problems: string[] = [];
  if (record.benchmarkId !== run.benchmarkId) {
    problems.push("The verdicts belong to a different benchmark.");
  }
  if (record.skill.snapshotSha256 !== run.snapshotSha256) {
    problems.push("The verdicts were saved for a different skill snapshot.");
  }
  if (problems.length > 0) {
    return { usable: false, complete: false, outputs: run.outputs.map(pendingVerdict), problems };
  }

  const eligible = new Set(run.outputs.map(outputKey));
  const saved = new Map<string, VerdictOutput>();
  for (const entry of record.outputs) {
    const key = outputKey(entry);
    if (eligible.has(key)) saved.set(key, entry);
    else problems.push(`The verdicts contain an unknown ${describeOutput(entry)}.`);
  }
  const outputs = run.outputs.map((output) => {
    const entry = saved.get(outputKey(output));
    if (entry) {
      if (entry.answerSha256 === output.answerSha256) return { ...entry };
      problems.push(`The final answer digest does not match for ${describeOutput(output)}.`);
    }
    return pendingVerdict(output);
  });
  return {
    usable: true,
    complete: outputs.every((output) => output.verdict !== "pending"),
    outputs,
    problems,
  };
}
