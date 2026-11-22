import { z } from "zod";
import { MAX_NAME_LENGTH, SKILL_NAME_PATTERN, SKILL_NAME_RULE } from "../skills/validator.ts";

/** Bumped when a field changes meaning; a reader refuses versions it does not know. */
export const SNAPSHOT_SCHEMA_VERSION = 1;

/** The manifest beside each archived copy: `<store>/<name>/<id>/snapshot.json`. */
export const SNAPSHOT_MANIFEST = "snapshot.json";

/** `yyyymmdd-hhmmss-` (UTC) and the first eight hex digits of the tree hash. */
export const SNAPSHOT_ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{8}$/u;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/u, { message: "must be a SHA-256 hex digest" });
const count = z.number().int().min(0);

export const snapshotReasonSchema = z.enum(["import", "manual", "before-apply", "before-install"]);
export type SnapshotReason = z.infer<typeof snapshotReasonSchema>;

export const snapshotManifestSchema = z.strictObject({
  schemaVersion: z.literal(SNAPSHOT_SCHEMA_VERSION),
  id: z.string().regex(SNAPSHOT_ID_PATTERN, { message: "must look like 20260101-120000-0123abcd" }),
  name: z.string().max(MAX_NAME_LENGTH).regex(SKILL_NAME_PATTERN, { message: SKILL_NAME_RULE }),
  createdAt: z.iso.datetime({ offset: true }),
  reason: snapshotReasonSchema,
  note: z.string().nullable(),
  /** The folder the copy was taken from, as it was then. */
  source: z.string().min(1),
  /** Every file, `evals/` included. */
  treeSha256: sha256,
  /** Only the files the model is offered: the hash a loaded skill reports. */
  offeredSha256: sha256,
  files: z.array(z.strictObject({ relativePath: z.string().min(1), sha256, bytes: count })),
  bytes: count,
  /** Whether the copy passed validation when it was taken. An invalid skill is still archived. */
  valid: z.boolean(),
  tool: z.strictObject({ name: z.literal("skillforge"), version: z.string() }),
});
export type SnapshotManifest = z.infer<typeof snapshotManifestSchema>;
