import path from "node:path";
import {
  EXAMPLES_PATH,
  type LoadedExamples,
  loadExamplesFile,
  validateExamplesFile,
} from "../evals/examples.ts";
import type { ExamplesStore } from "../schemas/examples.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { copyTreeSafe, writeFileImmutable } from "../utils/fs-safe.ts";
import { MAX_CONTEXT_FILE_BYTES } from "./context.ts";
import { renderPrompt } from "./prompts.ts";

export interface AuthoringExamples {
  loaded: LoadedExamples;
  /** Includes the separator appended to the existing prompt, for exact byte accounting. */
  guidance: string;
}

/** Full examples, never shortened or replaced by model-generated data. */
export async function renderExamplesGuidance(store: ExamplesStore): Promise<string> {
  const examples = JSON.stringify(
    {
      ...(store.styleNote === undefined ? {} : { styleNote: store.styleNote }),
      examples: store.examples.map(({ id, task, output, verdict, note }) => ({
        id,
        task,
        output,
        verdict,
        ...(note === undefined ? {} : { note }),
      })),
    },
    null,
    2,
  );
  return `\n\n${await renderPrompt("authoring-examples", { examples })}`;
}

export async function readAuthoringExamples(
  file: string,
  expectedSkillName: string,
): Promise<AuthoringExamples> {
  const loaded = await loadExamplesFile(file, expectedSkillName);
  if (loaded.bytes > MAX_CONTEXT_FILE_BYTES) {
    throw new SkillforgeError(
      "USAGE",
      `Examples input is ${loaded.bytes} bytes; the authoring limit is ${MAX_CONTEXT_FILE_BYTES} bytes (100 KiB). Give fewer or smaller examples. Nothing was started.`,
    );
  }
  return { loaded, guidance: await renderExamplesGuidance(loaded.store) };
}

/** An override cannot hide an invalid store that will be carried into the edited copy. */
export async function readStoredExamples(skillDir: string): Promise<LoadedExamples | null> {
  const result = await validateExamplesFile(skillDir);
  if (result === null) return null;
  if (result.loaded === null) {
    const errors = result.diagnostics
      .filter((diagnostic) => diagnostic.severity === "error")
      .map((diagnostic) => `  - [${diagnostic.code}] ${diagnostic.message}`)
      .join("\n");
    throw new SkillforgeError("INVALID_EXAMPLES", `Stored examples are invalid:\n${errors}`, {
      details: { diagnostics: result.diagnostics },
    });
  }
  return result.loaded;
}

/** Preflight guidance must describe the same stored bytes that the source snapshot carries. */
export async function assertExamplesSnapshot(
  sourceCopy: string,
  expected: LoadedExamples | null,
): Promise<void> {
  const copied = await readStoredExamples(sourceCopy);
  if ((copied?.sha256 ?? null) !== (expected?.sha256 ?? null)) {
    throw new SkillforgeError(
      "INVALID_EXAMPLES",
      "Stored examples changed between preflight and the source snapshot. Nothing was authored or placed; retry the edit.",
    );
  }
}

/** Keep examples out of all attempts and workspaces; add user data only to the final candidate. */
export async function stageExamplesCandidate(
  skillDir: string,
  candidate: string,
  store: ExamplesStore,
): Promise<void> {
  await copyTreeSafe(skillDir, candidate);
  await writeFileImmutable(path.join(candidate, EXAMPLES_PATH), JSON.stringify(store));
}
