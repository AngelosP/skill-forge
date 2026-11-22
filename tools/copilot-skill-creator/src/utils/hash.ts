import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

export interface FileDigest {
  /** Path relative to the hashed root, always with forward slashes. */
  relativePath: string;
  sha256: string;
  bytes: number;
}

/** Deterministic digest of a file list: independent of enumeration order and platform. */
export function treeDigest(files: readonly FileDigest[]): string {
  const lines = [...files]
    .sort((a, b) =>
      a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
    )
    .map((f) => `${f.relativePath}\0${f.sha256}\n`);
  return sha256Hex(lines.join(""));
}
