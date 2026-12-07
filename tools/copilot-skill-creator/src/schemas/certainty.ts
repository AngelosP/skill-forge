import { z } from "zod";
import { MAX_NAME_LENGTH, SKILL_NAME_PATTERN, SKILL_NAME_RULE } from "../skills/validator.ts";
import { ID_PATTERN, ID_RULE } from "./suite.ts";

export const CERTAINTY_SCHEMA_VERSION = 1;
export const CERTAINTY_FILE = "certainty.json";
/** Readers must also apply this to the raw file before parsing JSON. */
export const MAX_CERTAINTY_BYTES = 1024 * 1024;
export const MAX_CERTAINTY_RESULTS = 50;
export const MAX_CERTAINTY_REPEATS = 10;
export const MAX_CERTAINTY_EXAMPLES = 300;
export const MAX_CERTAINTY_MODEL_CHARS = 200;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, { message: "must be a SHA-256 hex digest" });
const id = z.string().regex(ID_PATTERN, { message: ID_RULE });
const exampleVerdict = z.enum(["liked", "not-me"]);
const exampleDigest = z.strictObject({ id, sha256 });
const count = z.number().int().min(0);
const proportion = z.number().min(0).max(1);
const WILSON_TOLERANCE = 1e-6;

const countedExample = z.strictObject({
  id,
  labels: z.array(exampleVerdict.nullable()).max(MAX_CERTAINTY_REPEATS),
  agrees: z.boolean(),
});
const modelResult = z.strictObject({
  model: z.string().max(MAX_CERTAINTY_MODEL_CHARS).regex(/\S/, { message: "must not be blank" }),
  examples: z.array(countedExample).max(MAX_CERTAINTY_EXAMPLES),
  agreed: count,
  total: count,
  rate: proportion,
  lowerBound: proportion,
  upperBound: proportion,
  meetsBar: z.boolean(),
});

export interface Wilson95 {
  rate: number;
  lowerBound: number;
  upperBound: number;
}

/** Two-sided 95% Wilson interval for 0 <= successes <= n. Zero trials leave the full range open. */
export function wilson95(successes: number, n: number): Wilson95 {
  if (n === 0) return { rate: 0, lowerBound: 0, upperBound: 1 };
  const rate = successes / n;
  const zScore = 1.959964;
  const zSquared = zScore * zScore;
  const denominator = 1 + zSquared / n;
  const center = (rate + zSquared / (2 * n)) / denominator;
  const halfWidth =
    (zScore / denominator) * Math.sqrt((rate * (1 - rate)) / n + zSquared / (4 * n * n));
  return {
    rate,
    lowerBound: Math.max(0, center - halfWidth),
    upperBound: Math.min(1, center + halfWidth),
  };
}

export const certaintySchema = z
  .strictObject({
    schemaVersion: z.literal(CERTAINTY_SCHEMA_VERSION),
    skill: z.strictObject({
      name: z.string().max(MAX_NAME_LENGTH).regex(SKILL_NAME_PATTERN, { message: SKILL_NAME_RULE }),
    }),
    createdAt: z.iso.datetime({ offset: true }),
    judge: z.strictObject({ promptSha256: sha256 }),
    styleNoteSha256: sha256.nullable(),
    anchors: z
      .array(exampleDigest)
      .min(1, { message: "at least one anchor example is required" })
      .max(MAX_CERTAINTY_EXAMPLES),
    heldAside: z
      .array(exampleDigest.extend({ verdict: exampleVerdict }))
      .max(MAX_CERTAINTY_EXAMPLES),
    repeats: z.number().int().min(1).max(MAX_CERTAINTY_REPEATS),
    bar: z.strictObject({
      minHeldAside: z.number().int().min(1).max(MAX_CERTAINTY_EXAMPLES),
      minLowerBound: proportion,
    }),
    results: z.array(modelResult).max(MAX_CERTAINTY_RESULTS),
  })
  .superRefine((record, ctx) => {
    const problem = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    const anchors = new Set<string>();
    for (const [index, { id }] of record.anchors.entries()) {
      if (anchors.has(id))
        problem(["anchors", index, "id"], `anchor "${id}" appears more than once`);
      anchors.add(id);
    }
    const heldAside = new Set<string>();
    for (const [index, { id }] of record.heldAside.entries()) {
      const path = ["heldAside", index, "id"];
      if (heldAside.has(id)) problem(path, `held-aside example "${id}" appears more than once`);
      if (anchors.has(id)) problem(path, `example "${id}" cannot be both an anchor and held aside`);
      heldAside.add(id);
    }

    const models = new Set<string>();
    for (const [resultIndex, result] of record.results.entries()) {
      const path = ["results", resultIndex];
      if (models.has(result.model)) {
        problem([...path, "model"], `model "${result.model}" has more than one result`);
      }
      models.add(result.model);

      const seen = new Set<string>();
      let agreed = 0;
      for (const [index, example] of result.examples.entries()) {
        const examplePath = [...path, "examples", index];
        if (!heldAside.has(example.id)) {
          problem([...examplePath, "id"], `"${example.id}" is not a held-aside example`);
        }
        if (seen.has(example.id)) {
          problem(
            [...examplePath, "id"],
            `held-aside example "${example.id}" appears more than once`,
          );
        }
        seen.add(example.id);
        if (example.labels.length !== record.repeats) {
          problem([...examplePath, "labels"], `expected ${record.repeats} labels, one per repeat`);
        }
        if (example.agrees) agreed += 1;
      }
      for (const id of heldAside) {
        if (!seen.has(id)) problem([...path, "examples"], `held-aside example "${id}" is missing`);
      }
      if (result.agreed !== agreed) {
        problem(
          [...path, "agreed"],
          `expected ${agreed}, the number of examples marked as agreeing`,
        );
      }
      const total = record.heldAside.length;
      if (result.total !== total) {
        problem([...path, "total"], `expected ${total}, the number of held-aside examples`);
      }
      if (result.agreed === agreed && result.total === total && agreed <= total) {
        const expected = wilson95(agreed, total);
        for (const field of ["rate", "lowerBound", "upperBound"] as const) {
          if (Math.abs(result[field] - expected[field]) > WILSON_TOLERANCE) {
            problem(
              [...path, field],
              `expected ${expected[field]} from the two-sided 95% Wilson calculation`,
            );
          }
        }
      }
      const meetsBar =
        result.total >= record.bar.minHeldAside && result.lowerBound >= record.bar.minLowerBound;
      if (result.meetsBar !== meetsBar) {
        problem([...path, "meetsBar"], `must be ${meetsBar} for the recorded bar`);
      }
    }
  });
export type Certainty = z.infer<typeof certaintySchema>;

export function checkCertainty(
  value: unknown,
): { certainty: Certainty; problem: null } | { certainty: null; problem: string } {
  const result = certaintySchema.safeParse(value);
  if (result.success) {
    if (Buffer.byteLength(JSON.stringify(result.data), "utf8") > MAX_CERTAINTY_BYTES) {
      return { certainty: null, problem: `it exceeds the ${MAX_CERTAINTY_BYTES} byte limit` };
    }
    return { certainty: result.data, problem: null };
  }
  const issue = result.error.issues[0];
  return {
    certainty: null,
    problem: `it does not match the certainty format (${issue ? `${issue.path.join(".") || "file"}: ${issue.message}` : "unknown problem"})`,
  };
}

export interface CertaintyCurrent {
  /** The caller's required bar, not one supplied by the saved record. */
  requiredBar: Readonly<Certainty["bar"]>;
  model: string;
  promptSha256: string;
  styleNoteSha256: string | null;
  anchors: readonly Certainty["anchors"][number][];
  examples: ReadonlyMap<string, Pick<Certainty["heldAside"][number], "sha256" | "verdict">>;
}

export interface CertaintyStatus {
  state: "missing" | "stale" | "no-result-for-model" | "below-bar" | "current";
  reasons: string[];
}

export function certaintyStatus(
  record: Certainty | null,
  current: CertaintyCurrent,
): CertaintyStatus {
  if (record === null) return { state: "missing", reasons: ["No certainty check has been saved."] };

  const reasons: string[] = [];
  if (record.judge.promptSha256 !== current.promptSha256)
    reasons.push("The judge prompt has changed.");
  if (record.styleNoteSha256 !== current.styleNoteSha256)
    reasons.push("The style note has changed.");
  if (
    record.anchors.length !== current.anchors.length ||
    record.anchors.some(({ id, sha256 }, index) => {
      const anchor = current.anchors[index];
      return anchor?.id !== id || anchor.sha256 !== sha256;
    })
  ) {
    reasons.push("The anchor examples have changed or are in a different order.");
  }
  for (const example of record.heldAside) {
    const live = current.examples.get(example.id);
    if (!live) reasons.push(`Held-aside example "${example.id}" is missing.`);
    else if (live.verdict !== example.verdict) {
      reasons.push(`Held-aside example "${example.id}" has been relabelled.`);
    } else if (live.sha256 !== example.sha256) {
      reasons.push(`Held-aside example "${example.id}" has changed.`);
    }
  }
  if (
    record.bar.minHeldAside < current.requiredBar.minHeldAside ||
    record.bar.minLowerBound < current.requiredBar.minLowerBound
  ) {
    reasons.push("The saved certainty check used a weaker bar than is required now.");
  }
  if (reasons.length > 0) return { state: "stale", reasons };

  const result = record.results.find(({ model }) => model === current.model);
  if (!result) {
    return {
      state: "no-result-for-model",
      reasons: [`There is no certainty result for model "${current.model}".`],
    };
  }
  if (!result.meetsBar) {
    if (result.total < record.bar.minHeldAside) {
      reasons.push(
        `Only ${result.total} held-aside examples were checked; at least ${record.bar.minHeldAside} are required.`,
      );
    }
    if (result.lowerBound < record.bar.minLowerBound) {
      reasons.push("The lower end of the 95% agreement range is below the required minimum.");
    }
    return { state: "below-bar", reasons };
  }
  return { state: "current", reasons };
}
