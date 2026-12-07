import path from "node:path";
import { renderTemplate } from "../authoring/prompts.ts";
import type { AuthoringRun } from "../authoring/session.ts";
import type { Example, ExamplesStore, ExampleVerdict } from "../schemas/examples.ts";
import type { ModelGrader } from "../schemas/run.ts";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import { readTextLimited } from "../utils/fs-safe.ts";
import { sha256Hex } from "../utils/hash.ts";
import { redactText } from "../utils/redact.ts";
import { anchorChars, anchorsFitBudget } from "./examples.ts";
import { MAX_FILE_CHARS, MAX_MATERIAL_CHARS } from "./judge-limits.ts";
import { parseJudgeFile, sessionRecordOf } from "./model-grader.ts";
import { createScrubber } from "./scrub.ts";
import {
  MAX_TASTE_VERDICT_BYTES,
  readTasteEvidence,
  TASTE_FILE,
  type TasteEvidence,
  tasteVerdictSchema,
} from "./taste-evidence.ts";

export { TASTE_FILE } from "./taste-evidence.ts";
export const TASTE_RECORD_DIR = "taste-grading";
export const MAX_TASTE_PROMPT_CHARS = 120_000;

export interface TasteGuidance {
  template: string;
  anchors: readonly Example[];
  styleNote?: string;
}

export function tastePrompt(
  guidance: TasteGuidance,
  target: { task: string; output: string },
): string {
  if (!anchorsFitBudget(guidance.anchors, guidance.styleNote)) {
    throw new SkillforgeError(
      "INVALID_EXAMPLES",
      "Taste anchors exceed the 50,000 character budget.",
    );
  }
  if (
    target.output.length > MAX_FILE_CHARS ||
    target.task.length + target.output.length + anchorChars(guidance.anchors, guidance.styleNote) >
      MAX_MATERIAL_CHARS
  ) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      "Taste target exceeds the material limit; it was not truncated or judged.",
    );
  }
  const prompt = renderTemplate(
    guidance.template,
    {
      guidance: JSON.stringify({
        styleNote: guidance.styleNote ?? null,
        anchors: guidance.anchors.map(({ task, output, verdict, note }) => ({
          task,
          output,
          verdict,
          ...(note === undefined ? {} : { note }),
        })),
      }),
      task: JSON.stringify(target.task),
      answer: JSON.stringify(target.output),
    },
    "taste-judge",
  );
  if (prompt.length > MAX_TASTE_PROMPT_CHARS) {
    throw new SkillforgeError(
      "INVALID_EXAMPLES",
      "The complete taste prompt exceeds 120,000 characters; reduce the anchors.",
    );
  }
  return prompt;
}

export interface TasteResult {
  label: ExampleVerdict | null;
  evidence: string | null;
  error: unknown;
  session: ModelGrader | null;
  fingerprints: TasteEvidence | null;
}

export interface TasteGrader {
  grade(label: string, target: { task: string; output: string }): Promise<TasteResult>;
}

export class SessionTasteGrader implements TasteGrader {
  constructor(privateRun: AuthoringRun, guidance: TasteGuidance) {
    this.run = privateRun;
    this.guidance = guidance;
  }
  private readonly run: AuthoringRun;
  private readonly guidance: TasteGuidance;

  async grade(label: string, target: { task: string; output: string }): Promise<TasteResult> {
    let verdict: { label: ExampleVerdict; evidence: string } | null = null;
    let error: unknown = null;
    let fingerprints: TasteEvidence | null = null;
    try {
      const prompt = tastePrompt(this.guidance, target);
      verdict = await this.run.session({ label, prompt }, async ({ outputs }) => {
        const file = outputs.find((output) => output.relativePath === TASTE_FILE);
        if (!file)
          throw new SkillforgeError(
            "INVALID_ARTIFACT",
            "The taste judge did not write taste.json.",
          );
        if (file.bytes > MAX_TASTE_VERDICT_BYTES)
          throw new SkillforgeError(
            "INVALID_ARTIFACT",
            "The taste verdict exceeds its byte limit.",
          );
        const read = await readTextLimited(file.absolutePath, MAX_TASTE_VERDICT_BYTES);
        if (read.truncated)
          throw new SkillforgeError(
            "INVALID_ARTIFACT",
            "The taste verdict exceeds its byte limit.",
          );
        const parsed = tasteVerdictSchema.safeParse(
          parseJudgeFile(read.text, "taste judge", TASTE_FILE),
        );
        if (!parsed.success)
          throw new SkillforgeError(
            "INVALID_ARTIFACT",
            `Invalid taste verdict: ${parsed.error.message}`,
          );
        return parsed.data;
      });
      const recorded = sessionRecordOf(this.run, label);
      if (!recorded?.record)
        throw new SkillforgeError("INVALID_ARTIFACT", "No taste judge session evidence was saved.");
      const saved = await readTasteEvidence(
        path.dirname(this.run.dir),
        recorded.record.replace(/^model-grading\//, `${this.run.id}/`),
        {
          recordRoot: this.run.id,
          label,
          model: this.run.settings.model,
          promptSha256: sha256Hex(prompt),
        },
      );
      if (saved.verdict.label !== verdict.label || saved.verdict.evidence !== verdict.evidence)
        throw new SkillforgeError("INVALID_ARTIFACT", "The persisted taste verdict changed.");
      fingerprints = saved.fingerprints;
    } catch (caught) {
      verdict = null;
      const scrub = createScrubber([
        { path: this.run.dir, replacement: "<judge-record>" },
        { path: this.run.settings.sandboxRoot, replacement: "<sandbox>" },
        { path: this.run.deps.home, replacement: "<home>" },
      ]);
      error = new SkillforgeError(
        caught instanceof SkillforgeError ? caught.code : "INTERNAL",
        scrub(redactText(errorMessage(caught), { knownSecrets: this.run.deps.knownSecrets ?? [] })),
      );
    }
    const recorded = sessionRecordOf(this.run, label);
    const session =
      recorded === null
        ? null
        : {
            ...recorded,
            usable: recorded.usable && error === null,
            record: recorded.record?.replace(/^model-grading\//, `${this.run.id}/`) ?? null,
          };
    return {
      label: verdict?.label ?? null,
      evidence: verdict?.evidence ?? null,
      error,
      session,
      fingerprints,
    };
  }
}

export function guidanceSnapshot(store: ExamplesStore, anchors: readonly Example[]): ExamplesStore {
  return {
    schemaVersion: 1,
    skillName: store.skillName,
    ...(store.styleNote === undefined ? {} : { styleNote: store.styleNote }),
    examples: anchors.map(({ source: _source, ...example }) => example),
  };
}
