import { lstat } from "node:fs/promises";
import {
  type Certainty,
  type CertaintyStatus,
  certaintyStatus,
  checkCertainty,
  MAX_CERTAINTY_BYTES,
} from "../schemas/certainty.ts";
import type { Example, ExamplesStore } from "../schemas/examples.ts";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { readTextLimited } from "../utils/fs-safe.ts";
import { canonicalize, samePath } from "../utils/paths.ts";
import { anchorsFitBudget, exampleSha256, styleNoteSha256 } from "./examples.ts";

export const DEFAULT_ANCHOR_COUNT = 2;
export const DEFAULT_CERTAINTY_BAR: Certainty["bar"] = { minHeldAside: 20, minLowerBound: 0.8 };

export function partitionExamples(store: ExamplesStore, count = DEFAULT_ANCHOR_COUNT) {
  if (!Number.isInteger(count) || count < 1 || count > store.examples.length) {
    throw new SkillforgeError(
      "USAGE",
      `--anchor-count must be from 1 to ${store.examples.length}, the number of examples.`,
    );
  }
  const anchors = store.examples.slice(0, count);
  const heldAside = store.examples.slice(count);
  const outputs = new Set<string>();
  for (const example of store.examples) {
    if (outputs.has(example.output)) {
      throw new SkillforgeError(
        "INVALID_EXAMPLES",
        "Duplicate example outputs cannot provide independent held-aside evidence or cross the anchor partition.",
      );
    }
    outputs.add(example.output);
  }
  if (!anchorsFitBudget(anchors, store.styleNote)) {
    throw new SkillforgeError(
      "INVALID_EXAMPLES",
      "Taste anchors exceed the 50,000 character budget.",
    );
  }
  return { anchors, heldAside };
}

export function exampleDigest(example: Example) {
  return { id: example.id, sha256: exampleSha256(example) };
}

/** Schema statistics alone are insufficient: agrees is supplied by the file's writer. */
export function checkedCertainty(value: unknown, skillName: string) {
  const checked = checkCertainty(value);
  if (checked.certainty === null) return checked;
  const record = checked.certainty;
  if (record.skill.name !== skillName)
    return { certainty: null, problem: "The certainty check belongs to another skill." };
  const truth = new Map(record.heldAside.map((entry) => [entry.id, entry.verdict]));
  for (const result of record.results) {
    for (const example of result.examples) {
      const agrees =
        example.labels.length === record.repeats &&
        example.labels.every((label) => label !== null && label === truth.get(example.id));
      if (agrees !== example.agrees)
        return {
          certainty: null,
          problem: "Certainty agreement does not match the saved labels and human verdicts.",
        };
    }
  }
  return checked;
}

export async function readCertainty(file: string, skillName: string) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || !samePath(await canonicalize(file), file)) {
      return { certainty: null, problem: "The certainty file must be a plain regular file." };
    }
    const read = await readTextLimited(file, MAX_CERTAINTY_BYTES);
    if (read.truncated)
      return { certainty: null, problem: "The certainty file exceeds its byte limit." };
    return checkedCertainty(JSON.parse(read.text), skillName);
  } catch (error) {
    return {
      certainty: null,
      problem:
        errorCode(error) === "ENOENT"
          ? "The certainty file is missing."
          : `Cannot read certainty: ${errorMessage(error)}`,
    };
  }
}

export async function currentCertainty(
  file: string | undefined,
  store: ExamplesStore,
  anchors: readonly Example[],
  model: string,
  promptSha256: string,
  requiredBar: Certainty["bar"],
): Promise<CertaintyStatus> {
  const checked =
    file === undefined
      ? { certainty: null, problem: null }
      : await readCertainty(file, store.skillName);
  const status = certaintyStatus(checked.certainty, {
    requiredBar,
    model,
    promptSha256,
    styleNoteSha256: styleNoteSha256(store),
    anchors: anchors.map(exampleDigest),
    examples: new Map(
      store.examples.map((example) => [
        example.id,
        { ...exampleDigest(example), verdict: example.verdict },
      ]),
    ),
  });
  if (
    status.state === "current" &&
    checked.certainty?.results
      .find((result) => result.model === model)
      ?.examples.some((example) => example.labels.some((label) => label === null))
  ) {
    status.state = "below-bar";
    status.reasons.push(
      "The selected model has missing or failed judgments; complete evidence is required.",
    );
  }
  if (checked.problem !== null) status.reasons.push(checked.problem);
  return status;
}
