import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { writeDerivedFile } from "../utils/fs-safe.ts";
import { samePath } from "../utils/paths.ts";

type InvalidCode = "INVALID_ARTIFACT" | "INVALID_EXAMPLES";

/** Unlike user-selected tree roots, review inputs and destinations may not traverse links. */
export async function assertPlainReviewPath(file: string): Promise<void> {
  const absolute = path.resolve(file);
  const root = path.parse(absolute).root;
  let current = root;
  for (const part of ["", ...absolute.slice(root.length).split(path.sep)]) {
    current = path.join(current, part);
    const info = await lstat(current).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    });
    if (info === null) return;
    if (
      info.isSymbolicLink() ||
      (!info.isFile() && !info.isDirectory()) ||
      !samePath(await realpath(current), current) ||
      (current !== absolute && !info.isDirectory())
    ) {
      throw new SkillforgeError("LINK_REFUSED", `Not a plain path (links refused): ${current}`);
    }
  }
}

/** Bounded before decoding/parsing, with fatal UTF-8 decoding. Null means absent, not invalid. */
export async function readReviewText(
  file: string,
  maxBytes: number,
  code: InvalidCode = "INVALID_ARTIFACT",
): Promise<string | null> {
  await assertPlainReviewPath(file);
  const info = await lstat(file).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (info === null) return null;
  if (!info.isFile()) throw new SkillforgeError("LINK_REFUSED", `Not a regular file: ${file}`);
  const tooLarge = () => new SkillforgeError(code, `${file} exceeds the ${maxBytes} byte limit.`);
  if (info.size > maxBytes) throw tooLarge();
  const flags =
    constants.O_RDONLY |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const handle = await open(file, flags);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new SkillforgeError("LINK_REFUSED", `File changed while opening: ${file}`);
    }
    if (opened.size > maxBytes) throw tooLarge();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      const bytes = chunk as Buffer;
      size += bytes.length;
      if (size > maxBytes) throw tooLarge();
      chunks.push(bytes);
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
    } catch {
      throw new SkillforgeError(code, `${file} is not valid UTF-8.`);
    }
  } finally {
    await handle.close();
  }
}

export async function readReviewJson(
  file: string,
  maxBytes: number,
  code: InvalidCode = "INVALID_ARTIFACT",
): Promise<unknown> {
  const text = await readReviewText(file, maxBytes, code);
  if (text === null) throw new SkillforgeError("NOT_FOUND", `File not found: ${file}`);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new SkillforgeError(code, `${file} is not valid JSON: ${errorMessage(error)}`);
  }
}

export async function checkReviewDestination(file: string): Promise<void> {
  await assertPlainReviewPath(file);
  const info = await lstat(file).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (info !== null && !info.isFile()) {
    throw new SkillforgeError("LINK_REFUSED", `Not a regular destination file: ${file}`);
  }
}

/** Host helper: exclusive sibling temporary file and rename, not a race-proof filesystem lock. */
export async function writeReviewFile(file: string, text: string): Promise<void> {
  await checkReviewDestination(file);
  await writeDerivedFile(file, text);
}
