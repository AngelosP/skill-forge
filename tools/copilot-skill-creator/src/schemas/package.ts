import { z } from "zod";
import { MAX_NAME_LENGTH, SKILL_NAME_PATTERN, SKILL_NAME_RULE } from "../skills/validator.ts";

/** Bumped when a field changes meaning; a reader refuses versions it does not know. */
export const PACKAGE_SCHEMA_VERSION = 1;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/u, { message: "must be a SHA-256 hex digest" });
const count = z.number().int().min(0);

export const leftOutReasonSchema = z.enum(["evals", "secret", "clutter"]);
export type LeftOutReason = z.infer<typeof leftOutReasonSchema>;

export const leftOutSchema = z.strictObject({
  /** Relative to the skill's folder, forward slashes. */
  path: z.string().min(1),
  kind: z.enum(["file", "folder"]),
  reason: leftOutReasonSchema,
});
export type LeftOut = z.infer<typeof leftOutSchema>;

/**
 * `skillforge-package.json`, at the root of a package beside the skill's folder. It holds no
 * time and no absolute path, so the same skill always makes the same package.
 */
export const packageManifestSchema = z.strictObject({
  schemaVersion: z.literal(PACKAGE_SCHEMA_VERSION),
  kind: z.literal("skillforge-package"),
  name: z.string().max(MAX_NAME_LENGTH).regex(SKILL_NAME_PATTERN, { message: SKILL_NAME_RULE }),
  description: z.string().nullable(),
  /** The tree hash of `files`, as `hashTree` computes it for the skill's folder. */
  treeSha256: sha256,
  /** Every file in the skill's folder, relative to it, sorted. */
  files: z.array(z.strictObject({ path: z.string().min(1), sha256, bytes: count })),
  /** What was in the folder but was not packaged, and why. */
  leftOut: z.array(leftOutSchema),
  /** The result of validating the packaged files. */
  validation: z.strictObject({ ok: z.boolean(), errors: count, warnings: count }),
  tool: z.strictObject({ name: z.literal("skillforge"), version: z.string() }),
});
export type PackageManifest = z.infer<typeof packageManifestSchema>;
