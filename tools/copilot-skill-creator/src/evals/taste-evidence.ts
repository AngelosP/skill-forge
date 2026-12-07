import { lstat } from "node:fs/promises";
import { z } from "zod";
import type { TasteEvidence } from "../schemas/run.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { readTextLimited } from "../utils/fs-safe.ts";
import { sha256File, sha256Hex } from "../utils/hash.ts";
import { canonicalize, resolveInside, samePath } from "../utils/paths.ts";
import { MAX_EVIDENCE_CHARS } from "./judge-limits.ts";
import { parseJudgeFile } from "./model-grader.ts";

export const TASTE_FILE = "taste.json";
export const MAX_TASTE_VERDICT_BYTES = 256 * 1024;
const MAX_SESSION_BYTES = 1024 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const tasteVerdictSchema = z.strictObject({
  label: z.enum(["liked", "not-me"]),
  evidence: z.string().trim().min(1).max(MAX_EVIDENCE_CHARS),
});

export type { TasteEvidence } from "../schemas/run.ts";

const sessionSchema = z.object({
  schemaVersion: z.literal(1),
  label: z.string(),
  folder: z.string(),
  runId: z.string(),
  model: z.string(),
  promptSha256: digest,
  status: z.literal("completed"),
  usable: z.literal(true),
  failure: z.null(),
  files: z.array(z.object({ path: z.string(), sha256: digest, bytes: z.number().int().min(0) })),
});

async function savedText(root: string, relative: string, limit: number) {
  const file = await resolveInside(root, relative);
  if (!(await lstat(file)).isFile() || !samePath(await canonicalize(file), file))
    throw new SkillforgeError("INVALID_ARTIFACT", "Taste evidence must be plain regular files.");
  const read = await readTextLimited(file, limit);
  if (read.truncated)
    throw new SkillforgeError("INVALID_ARTIFACT", "Saved taste evidence exceeds its byte limit.");
  const sha256 = await sha256File(file);
  if (sha256 !== sha256Hex(read.text))
    throw new SkillforgeError("INVALID_ARTIFACT", "Saved taste evidence changed or is not UTF-8.");
  return { text: read.text, sha256 };
}

/** Require actual persisted evidence, not the in-memory session summary alone. */
export async function readTasteEvidence(
  root: string,
  record: string,
  expected: { recordRoot: string; label: string; model: string; promptSha256?: string },
) {
  const parts = record.split("/");
  if (parts.length !== 3 || parts[0] !== expected.recordRoot || parts[1] !== "sessions")
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      "The taste evidence reference is not a judge session.",
    );
  const saved = await savedText(root, `${record}/session.json`, MAX_SESSION_BYTES);
  const session = sessionSchema.parse(JSON.parse(saved.text));
  if (
    session.folder !== parts[2] ||
    session.label !== expected.label ||
    !/^\d+-/.test(session.folder) ||
    session.folder.replace(/^\d+-/, "") !== expected.label ||
    session.runId !== `${expected.recordRoot}/${session.folder}` ||
    session.model !== expected.model ||
    (expected.promptSha256 !== undefined && session.promptSha256 !== expected.promptSha256)
  )
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      "Saved taste evidence belongs to another judgment.",
    );
  const prompt = await savedText(root, `${record}/prompt.md`, MAX_SESSION_BYTES);
  const verdictFile = await savedText(
    root,
    `${record}/files/${TASTE_FILE}`,
    MAX_TASTE_VERDICT_BYTES,
  );
  const file = session.files.find((entry) => entry.path === TASTE_FILE);
  if (
    !file ||
    file.sha256 !== verdictFile.sha256 ||
    file.bytes !== Buffer.byteLength(verdictFile.text)
  )
    throw new SkillforgeError(
      "INVALID_ARTIFACT",
      "The saved taste verdict does not match its session.",
    );
  const verdict = tasteVerdictSchema.parse(
    parseJudgeFile(verdictFile.text, "taste judge", TASTE_FILE),
  );
  return {
    verdict,
    fingerprints: {
      sessionSha256: saved.sha256,
      verdictSha256: verdictFile.sha256,
      promptSha256: session.promptSha256,
      promptFileSha256: prompt.sha256,
    } satisfies TasteEvidence,
  };
}
