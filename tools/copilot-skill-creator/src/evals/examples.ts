import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import {
  EXAMPLES_FILE,
  type Example,
  type ExamplesStore,
  examplesSchema,
} from "../schemas/examples.ts";
import type { Diagnostic } from "../skills/frontmatter.ts";
import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";
import { canonicalize, samePath } from "../utils/paths.ts";
import { MAX_ANCHOR_CHARS, MAX_EXAMPLES_BYTES } from "./judge-limits.ts";

const EXAMPLES_DIR = "evals";
export const EXAMPLES_PATH = `${EXAMPLES_DIR}/${EXAMPLES_FILE}`;

export interface LoadedExamples {
  /** Canonical absolute path of the store. */
  file: string;
  sha256: string;
  store: ExamplesStore;
}

export interface ExamplesValidation {
  file: string;
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Digest of the raw bytes when readable, even if the store did not validate. */
  sha256: string | null;
  loaded: LoadedExamples | null;
}

export function exampleSha256({ task, output, verdict, note }: Example): string {
  return sha256Hex(JSON.stringify([task, output, verdict, note ?? null]));
}

export function styleNoteSha256({ styleNote }: ExamplesStore): string | null {
  return styleNote === undefined ? null : sha256Hex(styleNote);
}

export function examplesFileSha256(bytes: Uint8Array): string {
  return sha256Hex(bytes);
}

type Anchor = Pick<Example, "task" | "output" | "note">;

export function anchorChars(anchors: readonly Anchor[], styleNote?: string): number {
  return anchors.reduce(
    (total, { task, output, note }) => total + task.length + output.length + (note?.length ?? 0),
    styleNote?.length ?? 0,
  );
}

export function anchorsFitBudget(anchors: readonly Anchor[], styleNote?: string): boolean {
  return anchorChars(anchors, styleNote) <= MAX_ANCHOR_CHARS;
}

function add(
  list: Diagnostic[],
  severity: Diagnostic["severity"],
  code: string,
  message: string,
  hint?: string,
): void {
  list.push({ severity, code, message, file: EXAMPLES_PATH, ...(hint ? { hint } : {}) });
}

function locate(parts: readonly PropertyKey[]): string {
  return (
    parts
      .map((part, index) =>
        typeof part === "number" ? `[${part}]` : `${index === 0 ? "" : "."}${String(part)}`,
      )
      .join("") || "the examples store"
  );
}

function lintExamples(store: ExamplesStore, diagnostics: Diagnostic[]): void {
  const ids = new Set<string>();
  const outputs = new Map<string, string>();
  const verdicts = new Set<Example["verdict"]>();
  for (const { id, output, verdict } of store.examples) {
    if (ids.has(id)) {
      add(
        diagnostics,
        "error",
        "EXAMPLES_DUPLICATE_ID",
        `example id "${id}" is used more than once`,
      );
    }
    ids.add(id);
    const earlier = outputs.get(output);
    if (earlier !== undefined) {
      add(
        diagnostics,
        "warning",
        "EXAMPLES_DUPLICATE_OUTPUT",
        `example "${id}" has the same output as "${earlier}"`,
      );
    } else {
      outputs.set(output, id);
    }
    verdicts.add(verdict);
  }
  if (store.examples.length === 0) {
    add(diagnostics, "warning", "EXAMPLES_EMPTY", "the store has no examples");
  } else if (verdicts.size < 2) {
    add(
      diagnostics,
      "warning",
      "EXAMPLES_ONE_SIDED",
      "include at least one liked and one not-me example",
      "A liked and a not-me output for the same task give the strongest evidence.",
    );
  }
}

async function lstatIfPresent(file: string) {
  return lstat(file, { bigint: true }).catch((error: unknown) => {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  });
}

const LINKED = "evals/ and examples.json must be inside the skill folder and not be links";
const NOT_FILE = "the examples store must be a readable regular file";
const TOO_LARGE = `the examples store must be at most ${MAX_EXAMPLES_BYTES.toLocaleString("en-US")} bytes`;

type StoreRefusalCode = "EXAMPLES_LINKED" | "EXAMPLES_NOT_FILE" | "EXAMPLES_TOO_LARGE";
type ExamplesStoreLocation =
  | { state: "absent" }
  | { state: "present"; file: string; sha256: string; size: number }
  | { state: "refused"; file: string; code: StoreRefusalCode; message: string };

/** Hashes a plain store. Only validation collects its contents, subject to the byte cap. */
export async function locateExamplesStore(
  skillDir: string,
  contents?: Buffer[],
): Promise<ExamplesStoreLocation> {
  let file = path.resolve(skillDir, EXAMPLES_PATH);
  const refuse = (code: StoreRefusalCode, message: string): ExamplesStoreLocation => ({
    state: "refused",
    file,
    code,
    message,
  });
  try {
    file = path.join(await canonicalize(skillDir), EXAMPLES_PATH);
    // Check for the entry before refusing links: a linked evals/ without a store is still absent.
    const info = await lstatIfPresent(file);
    if (info === null) return { state: "absent" };
    const dir = path.dirname(file);
    if (
      info.isSymbolicLink() ||
      (await lstat(dir)).isSymbolicLink() ||
      !samePath(await realpath(dir), dir) ||
      !samePath(await realpath(file), file)
    ) {
      return refuse("EXAMPLES_LINKED", LINKED);
    }
    if (!info.isFile()) return refuse("EXAMPLES_NOT_FILE", NOT_FILE);

    const flags =
      constants.O_RDONLY |
      (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const handle = await open(file, flags);
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
        return refuse("EXAMPLES_NOT_FILE", NOT_FILE);
      }
      if (contents !== undefined && opened.size > MAX_EXAMPLES_BYTES) {
        return refuse("EXAMPLES_TOO_LARGE", TOO_LARGE);
      }
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        const bytes = chunk as Buffer;
        size += bytes.length;
        if (contents !== undefined && size > MAX_EXAMPLES_BYTES) {
          return refuse("EXAMPLES_TOO_LARGE", TOO_LARGE);
        }
        hash.update(bytes);
        contents?.push(bytes);
      }
      return { state: "present", file, sha256: hash.digest("hex"), size };
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = errorCode(error);
    if (code === undefined) throw error;
    return code === "ELOOP"
      ? refuse("EXAMPLES_LINKED", LINKED)
      : refuse("EXAMPLES_NOT_FILE", NOT_FILE);
  }
}

/** Validates the store at its fixed location. Null means no store is present. */
export async function validateExamplesFile(skillDir: string): Promise<ExamplesValidation | null> {
  const contents: Buffer[] = [];
  const location = await locateExamplesStore(skillDir, contents);
  if (location.state === "absent") return null;
  const { file } = location;
  const sha256 = location.state === "present" ? location.sha256 : null;
  const diagnostics: Diagnostic[] = [];
  const result = (loaded: LoadedExamples | null): ExamplesValidation => ({
    file,
    ok: loaded !== null,
    diagnostics,
    sha256,
    loaded,
  });
  const fail = (code: string, message: string): ExamplesValidation => {
    add(diagnostics, "error", code, message);
    return result(null);
  };
  if (location.state === "refused") return fail(location.code, location.message);

  const bytes = Buffer.concat(contents, location.size);
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    return fail("EXAMPLES_INVALID_JSON", `not valid JSON: ${errorMessage(error)}`);
  }
  const checked = checkExamplesStore(raw, path.basename(path.dirname(path.dirname(file))));
  diagnostics.push(...checked.diagnostics);
  return result(
    checked.store === null ? null : { file, sha256: location.sha256, store: checked.store },
  );
}

/** Pure validation shared by store reads and offline example imports. */
export function checkExamplesStore(
  raw: unknown,
  name: string,
): { store: ExamplesStore | null; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const parsed = examplesSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const message = issue.message.replace(/^Invalid input: /, "");
      add(diagnostics, "error", "EXAMPLES_SCHEMA", `${locate(issue.path)}: ${message}`);
    }
    return { store: null, diagnostics };
  }

  const store = parsed.data;
  if (store.skillName !== name) {
    add(
      diagnostics,
      "error",
      "EXAMPLES_SKILL_MISMATCH",
      `the examples are for skill "${store.skillName}" but the skill folder is named "${name}"`,
    );
  }
  lintExamples(store, diagnostics);
  return { store: diagnostics.some((d) => d.severity === "error") ? null : store, diagnostics };
}

/** Requires a store that passes validation, listing all errors if it does not. */
export async function loadExamples(skillDir: string): Promise<LoadedExamples> {
  const result = await validateExamplesFile(skillDir);
  if (result === null) {
    const file = path.resolve(skillDir, EXAMPLES_DIR, EXAMPLES_FILE);
    throw new SkillforgeError("NOT_FOUND", `Examples store not found: ${file}`);
  }
  if (result.loaded === null) {
    const errors = result.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => `  - [${d.code}] ${d.message}`)
      .join("\n");
    throw new SkillforgeError(
      "INVALID_EXAMPLES",
      `Examples store ${result.file} is invalid:\n${errors}`,
      {
        details: { diagnostics: result.diagnostics },
      },
    );
  }
  return result.loaded;
}

function invalidExamplesInput(file: string, diagnostics: Diagnostic[]): SkillforgeError {
  const errors = diagnostics
    .filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => `  - [${diagnostic.code}] ${diagnostic.message}`)
    .join("\n");
  return new SkillforgeError("INVALID_EXAMPLES", `Examples store ${file} is invalid:\n${errors}`, {
    details: { diagnostics },
  });
}

/** Reads an explicit file once, with the same schema and store limits, but an explicit skill name. */
export async function loadExamplesFile(
  input: string,
  expectedSkillName: string,
): Promise<LoadedExamples & { bytes: number }> {
  let file = path.resolve(input);
  const refuse = (code: string, message: string): never => {
    const diagnostics: Diagnostic[] = [];
    add(diagnostics, "error", code, message);
    throw invalidExamplesInput(file, diagnostics);
  };
  try {
    const info = await lstat(file, { bigint: true });
    const dir = path.dirname(file);
    if (
      info.isSymbolicLink() ||
      !samePath(await realpath(dir), dir) ||
      !samePath(await realpath(file), file)
    ) {
      refuse("EXAMPLES_LINKED", "the examples input and its parent path must not be links");
    }
    if (!info.isFile()) refuse("EXAMPLES_NOT_FILE", NOT_FILE);
    if (info.size > MAX_EXAMPLES_BYTES) refuse("EXAMPLES_TOO_LARGE", TOO_LARGE);
    const flags =
      constants.O_RDONLY |
      (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const handle = await open(file, flags);
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
        refuse("EXAMPLES_NOT_FILE", NOT_FILE);
      }
      if (opened.size > MAX_EXAMPLES_BYTES) refuse("EXAMPLES_TOO_LARGE", TOO_LARGE);
      const canonical = await realpath(file);
      if (!samePath(canonical, file) || !samePath(await realpath(dir), dir)) {
        refuse("EXAMPLES_LINKED", "the examples input and its parent path must not be links");
      }
      file = canonical;
      const contents: Buffer[] = [];
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        const part = chunk as Buffer;
        bytes += part.length;
        if (bytes > MAX_EXAMPLES_BYTES) refuse("EXAMPLES_TOO_LARGE", TOO_LARGE);
        hash.update(part);
        contents.push(part);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(contents, bytes)),
        );
      } catch {
        refuse("EXAMPLES_INVALID_JSON", "not valid UTF-8 JSON");
      }
      const checked = checkExamplesStore(raw, expectedSkillName);
      if (checked.store === null) throw invalidExamplesInput(file, checked.diagnostics);
      return { file, sha256: hash.digest("hex"), store: checked.store, bytes };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof SkillforgeError) throw error;
    const code = errorCode(error);
    if (code === undefined) throw error;
    return refuse(
      code === "ELOOP" ? "EXAMPLES_LINKED" : "EXAMPLES_NOT_FILE",
      code === "ELOOP" ? "the examples input and its parent path must not be links" : NOT_FILE,
    );
  }
}
