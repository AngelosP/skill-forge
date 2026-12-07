import { lstat } from "node:fs/promises";
import path from "node:path";
import { examplesSchema } from "../schemas/examples.ts";
import type { Manifest, RunRecord } from "../schemas/run.ts";
import { isTaste, type Suite } from "../schemas/suite.ts";
import {
  checkVerdicts,
  MAX_VERDICTS_BYTES,
  reconcileVerdicts,
  VERDICTS_FILE,
  type Verdicts,
} from "../schemas/verdicts.ts";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { readTextLimited } from "../utils/fs-safe.ts";
import { sha256File, sha256Hex } from "../utils/hash.ts";
import { canonicalize, samePath } from "../utils/paths.ts";
import type { TrialResult } from "./analytics.ts";
import { trialLabel } from "./artifacts.ts";
import { anchorsFitBudget } from "./examples.ts";
import { applyTaste } from "./grader.ts";
import { MAX_EXAMPLES_BYTES } from "./judge-limits.ts";
import { readTasteEvidence } from "./taste-evidence.ts";
import { TASTE_RECORD_DIR } from "./taste-session.ts";
import { addCertaintyReason, certaintyReasonsOf } from "./taste-summary.ts";
import { parseFinalAnswer } from "./transcript.ts";

async function plainText(dir: string, name: string, limit: number): Promise<string> {
  const file = path.join(dir, name);
  if (!(await lstat(file)).isFile() || !samePath(await canonicalize(file), file)) {
    throw new SkillforgeError("INVALID_ARTIFACT", `${name} must be a plain regular file.`);
  }
  const read = await readTextLimited(file, limit);
  if (read.truncated)
    throw new SkillforgeError("INVALID_ARTIFACT", `${name} exceeds its byte limit.`);
  return read.text;
}

export async function checkTasteSnapshot(
  dir: string,
  manifest: Manifest,
  suite: Suite,
): Promise<void> {
  const selected = new Set(manifest.plan.map((trial) => trial.evalId));
  const hasTaste = suite.cases.some(
    (c) => selected.has(c.id) && c.kind === "execution" && c.assertions.some(isTaste),
  );
  if (hasTaste !== (manifest.tasteJudge !== undefined)) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      "The saved taste judge choice does not match the selected suite cases.",
    );
  }
  const judge = manifest.tasteJudge;
  if (!judge) return;
  if (manifest.kind !== "eval")
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      "Only execution evaluations support taste judging.",
    );
  if (judge.mode === "human") {
    if (
      manifest.blindComparison ||
      manifest.modelGrading ||
      suite.cases.some(
        (c) =>
          selected.has(c.id) &&
          c.kind === "execution" &&
          c.assertions.some((a) => a.type === "rubric"),
      )
    ) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        "Human taste cannot include rubric or blind judge sessions.",
      );
    }
    return;
  }
  try {
    const text = await plainText(dir, judge.examples.snapshotFile, MAX_EXAMPLES_BYTES);
    if (
      (await sha256File(path.join(dir, judge.examples.snapshotFile))) !== judge.examples.sha256 ||
      sha256Hex(text) !== judge.examples.sha256
    ) {
      throw new Error("The examples snapshot does not match its saved SHA-256.");
    }
    const snapshot = examplesSchema.parse(JSON.parse(text));
    if (
      snapshot.skillName !== manifest.skill.name ||
      snapshot.examples.length === 0 ||
      !anchorsFitBudget(snapshot.examples, snapshot.styleNote)
    ) {
      throw new Error("The examples snapshot is not valid guidance for this skill.");
    }
  } catch (error) {
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      `Cannot use the saved taste examples snapshot: ${errorMessage(error)}`,
    );
  }
}

export async function applySavedTaste(
  dir: string,
  manifest: Manifest,
  suite: Suite,
  trials: TrialResult[],
  warnings: string[],
  transcriptOf: (run: RunRecord) => Promise<string | null>,
): Promise<void> {
  const cases = new Map(suite.cases.filter((c) => c.kind === "execution").map((c) => [c.id, c]));
  const eligible = trials.filter(
    ({ run }) => run.validForScoring && cases.get(run.evalId)?.assertions.some(isTaste),
  );
  for (const { run, grading } of trials) {
    if (grading.kind !== "execution") continue;
    const taste = cases.get(run.evalId)?.assertions.find(isTaste);
    if (!taste && (grading.taste || grading.assertions.some((a) => a.type === "taste"))) {
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `${run.runId}: taste grading has no suite assertion.`,
      );
    }
    if (taste && !manifest.tasteJudge)
      throw new SkillforgeError(
        "INVALID_ARTIFACT",
        `${run.runId}: taste grading has no judge choice.`,
      );
  }
  if (!manifest.tasteJudge) return;
  if (manifest.tasteJudge.mode === "ai") {
    for (const trial of eligible) {
      if (trial.grading.kind !== "execution") continue;
      const check = cases.get(trial.run.evalId)?.assertions.find(isTaste);
      if (!check) continue;
      const metadata = trial.grading.taste;
      const matched =
        metadata?.mode === "ai" &&
        metadata.session?.model === manifest.tasteJudge.model &&
        metadata.session.usable &&
        metadata.session.status === "completed";
      const taste =
        metadata?.mode === "ai"
          ? metadata
          : {
              mode: "ai" as const,
              state: "missing" as const,
              label: null,
              session: null,
              reasons: ["No taste judge evidence was saved."],
            };
      if (taste.state === "current") {
        try {
          if (!matched || taste.label === null || !metadata?.binding || !metadata.session?.record)
            throw new Error("The saved taste judgment has no usable bound evidence.");
          const binding = metadata.binding;
          const transcript = await transcriptOf(trial.run);
          const answer = transcript === null ? null : parseFinalAnswer(transcript);
          if (
            binding.runId !== trial.run.runId ||
            answer === null ||
            binding.answerSha256 !== sha256Hex(answer) ||
            binding.examplesSha256 !== manifest.tasteJudge.examples.sha256 ||
            binding.templateSha256 !== manifest.tasteJudge.promptSha256
          )
            throw new Error(
              "The saved taste judgment no longer matches this trial, answer or guidance.",
            );
          const saved = await readTasteEvidence(dir, metadata.session.record, {
            recordRoot: TASTE_RECORD_DIR,
            label: `${trial.run.evalId}-${trial.run.arm}-${trialLabel(trial.run.trial)}`,
            model: manifest.tasteJudge.model,
            promptSha256: binding.evidence.promptSha256,
          });
          if (
            saved.verdict.label !== taste.label ||
            Object.entries(saved.fingerprints).some(
              ([key, value]) => value !== binding.evidence[key as keyof typeof binding.evidence],
            )
          )
            throw new Error("The persisted taste judgment changed.");
        } catch (error) {
          taste.state = "failed";
          addCertaintyReason(taste, `Cannot verify saved taste evidence: ${errorMessage(error)}`);
        }
      }
      trial.grading = applyTaste(trial.grading, check.id, taste);
      if (taste.state !== "current")
        warnings.push(
          `${trial.run.runId}: judge unverified (${taste.state}): ${certaintyReasonsOf(taste).join("; ")}`,
        );
    }
    return;
  }
  // The review page records a verdict for every recorded output, so reconcile against all of them.
  const tasted = new Set(eligible.filter((t) => cases.get(t.run.evalId)?.assertions.some(isTaste)));
  const outputs = await Promise.all(
    trials.map(async (trial) => {
      const { run } = trial;
      let answer: string | null = null;
      try {
        const transcript = await transcriptOf(run);
        answer = transcript === null ? null : parseFinalAnswer(transcript);
      } catch (error) {
        // Only outputs that a verdict would score need a warning; the rest stay unreviewable.
        if (tasted.has(trial))
          warnings.push(
            `${run.runId}: Cannot read final answer for human taste: ${errorMessage(error)}`,
          );
      }
      return {
        evalId: run.evalId,
        arm: run.arm,
        trial: run.trial,
        answerSha256: answer === null ? null : sha256Hex(answer),
      };
    }),
  );
  let saved: Verdicts | null = null;
  try {
    const checked = checkVerdicts(
      JSON.parse(await plainText(dir, VERDICTS_FILE, MAX_VERDICTS_BYTES)),
    );
    saved = checked.verdicts;
    if (checked.problem) warnings.push(`Human taste pending: ${checked.problem}`);
    if (saved && saved.skill.name !== manifest.skill.name) {
      warnings.push("Human taste pending: verdicts belong to another skill.");
      saved = null;
    }
  } catch (error) {
    if (errorCode(error) !== "ENOENT") warnings.push(`Human taste pending: ${errorMessage(error)}`);
  }
  const reconciled =
    saved === null
      ? null
      : reconcileVerdicts(saved, {
          benchmarkId: manifest.benchmarkId,
          snapshotSha256: manifest.skill.snapshotSha256,
          outputs,
        });
  warnings.push(
    ...(reconciled?.problems ?? []).map((problem) => `Human taste pending: ${problem}`),
  );
  const keyOf = (output: { evalId: string; arm: string; trial: number }) =>
    JSON.stringify([output.evalId, output.arm, output.trial]);
  const byKey = new Map(
    outputs.map((output, index) => [
      keyOf(output),
      { answerSha256: output.answerSha256, verdict: reconciled?.outputs[index]?.verdict },
    ]),
  );
  for (const trial of eligible) {
    if (trial.grading.kind !== "execution") continue;
    const check = cases.get(trial.run.evalId)?.assertions.find(isTaste);
    if (!check) continue;
    const entry = byKey.get(keyOf(trial.run));
    const verdict = entry?.answerSha256 == null ? "pending" : (entry.verdict ?? "pending");
    trial.grading = applyTaste(trial.grading, check.id, {
      mode: "human",
      state: verdict === "pending" ? "pending" : "current",
      label: verdict === "approved" ? "liked" : verdict === "rejected" ? "not-me" : null,
      session: null,
      reasons: [
        verdict === "pending"
          ? "Waiting for a matching saved human verdict."
          : `Human verdict: ${verdict}.`,
      ],
    });
  }
}
