import { lstat } from "node:fs/promises";
import path from "node:path";
import { checkExamplesStore, EXAMPLES_PATH, exampleSha256 } from "../evals/examples.ts";
import { MAX_EXAMPLES_BYTES } from "../evals/judge-limits.ts";
import {
  assertPlainReviewPath,
  checkReviewDestination,
  readReviewJson,
  readReviewText,
  writeReviewFile,
} from "../reporting/review-files.ts";
import {
  loadReviewOutputs,
  loadSavedVerdicts,
  readReviewBenchmark,
  reviewOutputKey,
} from "../reporting/verdicts.ts";
import type { Example, ExamplesStore } from "../schemas/examples.ts";
import { VERDICT_TO_EXAMPLE } from "../schemas/verdicts.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";

export type ExamplesSource = { from: string; review?: never } | { review: string; from?: never };

export interface AddExamplesResult {
  file: string;
  added: string[];
  skipped: string[];
  warnings: string[];
  total: number;
  dryRun: boolean;
  written: boolean;
}

function requireStore(value: unknown, name: string): ExamplesStore {
  const checked = checkExamplesStore(value, name);
  if (checked.store === null) {
    throw new SkillforgeError(
      "INVALID_EXAMPLES",
      checked.diagnostics
        .filter((entry) => entry.severity === "error")
        .map((entry) => `[${entry.code}] ${entry.message}`)
        .join("\n"),
    );
  }
  return checked.store;
}

async function examplesFromReview(runDir: string, name: string): Promise<ExamplesStore> {
  const loaded = await readReviewBenchmark(runDir);
  if (loaded.manifest.skill.name !== name) {
    throw new SkillforgeError("INVALID_EXAMPLES", "The review belongs to a different skill name.");
  }
  const outputs = await loadReviewOutputs(loaded);
  const saved = await loadSavedVerdicts(loaded, outputs);
  if (saved === null) {
    throw new SkillforgeError("INVALID_ARTIFACT", "No saved verdicts.json; use review load first.");
  }
  const byKey = new Map(outputs.map((entry) => [reviewOutputKey(entry), entry]));
  const examples: Example[] = [];
  for (const entry of saved.record.outputs) {
    if (entry.verdict === "pending" || entry.saveAsExample !== true) continue;
    const output = byKey.get(reviewOutputKey(entry));
    if (!output || output.answer === null) {
      throw new SkillforgeError(
        "INVALID_EXAMPLES",
        `Cannot save ${entry.evalId}, ${entry.arm}, trial ${entry.trial}: no recorded final answer.`,
      );
    }
    const source = {
      kind: "review" as const,
      benchmarkId: saved.record.benchmarkId,
      evalId: entry.evalId,
      arm: entry.arm,
      trial: entry.trial,
    };
    examples.push({
      id: `review-${sha256Hex(JSON.stringify(source)).slice(0, 56)}`,
      task: output.task,
      output: output.answer,
      verdict: VERDICT_TO_EXAMPLE[entry.verdict],
      ...(entry.note === undefined ? {} : { note: entry.note }),
      source,
    });
  }
  return requireStore({ schemaVersion: 1, skillName: name, examples }, name);
}

/** Validates the entire merge before any write; content identity is independent of ids/source. */
export async function addExamples(
  skillDir: string,
  source: ExamplesSource,
  options: { dryRun?: boolean } = {},
): Promise<AddExamplesResult> {
  const root = path.resolve(skillDir);
  await assertPlainReviewPath(path.join(root, "SKILL.md"));
  const skill = await lstat(path.join(root, "SKILL.md")).catch(() => null);
  if (!skill?.isFile()) throw new SkillforgeError("INVALID_SKILL", `No SKILL.md in ${root}`);
  const name = path.basename(root);
  const file = path.join(root, EXAMPLES_PATH);
  await checkReviewDestination(file);
  const existingText = await readReviewText(file, MAX_EXAMPLES_BYTES, "INVALID_EXAMPLES");
  const existing =
    existingText === null
      ? requireStore({ schemaVersion: 1, skillName: name, examples: [] }, name)
      : requireStore(await readReviewJson(file, MAX_EXAMPLES_BYTES, "INVALID_EXAMPLES"), name);
  const incoming =
    source.from !== undefined
      ? requireStore(
          await readReviewJson(source.from, MAX_EXAMPLES_BYTES, "INVALID_EXAMPLES"),
          name,
        )
      : await examplesFromReview(source.review, name);
  if (
    existingText !== null &&
    incoming.styleNote !== undefined &&
    incoming.styleNote !== existing.styleNote
  ) {
    throw new SkillforgeError(
      "INVALID_EXAMPLES",
      "The incoming styleNote differs from the existing store; no style note was replaced.",
    );
  }
  const merged: ExamplesStore = {
    ...existing,
    ...(existingText === null && incoming.styleNote !== undefined
      ? { styleNote: incoming.styleNote }
      : {}),
    examples: [...existing.examples],
  };
  const ids = new Map(existing.examples.map((entry) => [entry.id, exampleSha256(entry)]));
  const hashes = new Set(ids.values());
  const added: string[] = [];
  const skipped: string[] = [];
  for (const entry of incoming.examples) {
    const hash = exampleSha256(entry);
    const previous = ids.get(entry.id);
    if (previous !== undefined && previous !== hash) {
      throw new SkillforgeError("INVALID_EXAMPLES", `Conflicting example id "${entry.id}".`);
    }
    ids.set(entry.id, hash);
    if (hashes.has(hash)) {
      skipped.push(entry.id);
    } else {
      hashes.add(hash);
      added.push(entry.id);
      merged.examples.push(entry);
    }
  }
  const store = requireStore(merged, name);
  const text = `${JSON.stringify(store, null, 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > MAX_EXAMPLES_BYTES) {
    throw new SkillforgeError("INVALID_EXAMPLES", "Merged examples exceed the 5 MiB byte limit.");
  }
  const warnings = checkExamplesStore(store, name).diagnostics.map((entry) => entry.message);
  const createsStyleNote = existingText === null && store.styleNote !== undefined;
  const written = !options.dryRun && (added.length > 0 || createsStyleNote);
  if (written) await writeReviewFile(file, text);
  return {
    file,
    added,
    skipped,
    warnings,
    total: store.examples.length,
    dryRun: options.dryRun ?? false,
    written,
  };
}
