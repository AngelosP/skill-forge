import path from "node:path";
import type { OutputFile } from "../runtime/isolation/workspace.ts";
import type { AssertionResult } from "../schemas/run.ts";
import type {
  FileAssertion,
  FileContainsAssertion,
  FileExistsAssertion,
  JsonEqualsAssertion,
  JsonSchemaAssertion,
  SuiteCase,
} from "../schemas/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { readTextLimited } from "../utils/fs-safe.ts";
import {
  firstJsonDifference,
  jsonDeepEqual,
  previewJson,
  resolveJsonPointer,
} from "../utils/json.ts";
import { toPosix } from "../utils/paths.ts";
import { compileJsonSchema, type SchemaChecker } from "./json-schema.ts";

/** The most of one file an assertion will read; a larger file fails the check rather than passing on a prefix. */
export const MAX_ASSERTION_FILE_BYTES = 2 * 1024 * 1024;

const LISTED_FILES = 8;

/** What is left in a run's workspace, by exact (case-sensitive) forward-slash relative path. */
export interface FinalWorkspace {
  files: ReadonlyMap<string, OutputFile>;
}

export function workspaceOf(outputs: readonly OutputFile[]): FinalWorkspace {
  return { files: new Map(outputs.map((file) => [file.relativePath, file])) };
}

/** `./a//b` and `a\b` both mean `a/b`. */
export function normalizeRelative(raw: string): string {
  const normalized = path.posix.normalize(toPosix(raw));
  return normalized.startsWith("./") ? normalized.slice(2) : normalized;
}

function listFiles(workspace: FinalWorkspace): string {
  const names = [...workspace.files.keys()].sort();
  if (names.length === 0) return "the workspace is empty";
  const shown = names.slice(0, LISTED_FILES).join(", ");
  return `files present: ${shown}${names.length > LISTED_FILES ? `, and ${names.length - LISTED_FILES} more` : ""}`;
}

type Located =
  | { kind: "file"; file: OutputFile }
  | { kind: "folder"; files: OutputFile[] }
  | { kind: "missing"; hint: string };

/** Finds a path in the workspace, treating a path that is a parent of listed files as a folder. */
function locate(workspace: FinalWorkspace, raw: string): Located {
  const wanted = normalizeRelative(raw);
  const file = workspace.files.get(wanted);
  if (file) return { kind: "file", file };
  const prefix = wanted.endsWith("/") ? wanted : `${wanted}/`;
  const inside = [...workspace.files.values()].filter((f) => f.relativePath.startsWith(prefix));
  if (inside.length > 0) return { kind: "folder", files: inside };
  const folded = wanted.toLowerCase();
  const sameNameOtherCase = [...workspace.files.keys()].find((k) => k.toLowerCase() === folded);
  const hint = sameNameOtherCase
    ? `a file named "${sameNameOtherCase}" exists, but paths are case-sensitive`
    : listFiles(workspace);
  return { kind: "missing", hint };
}

type TextRead = { ok: true; text: string } | { ok: false; message: string };

async function readWorkspaceText(workspace: FinalWorkspace, rawPath: string): Promise<TextRead> {
  const found = locate(workspace, rawPath);
  if (found.kind === "missing") {
    return { ok: false, message: `${rawPath} was not created (${found.hint})` };
  }
  if (found.kind === "folder") {
    return { ok: false, message: `${rawPath} is a folder, not a file` };
  }
  if (found.file.bytes > MAX_ASSERTION_FILE_BYTES) {
    return {
      ok: false,
      message: `${rawPath} is ${found.file.bytes} bytes, more than the ${MAX_ASSERTION_FILE_BYTES} an assertion reads`,
    };
  }
  const read = await readTextLimited(found.file.absolutePath, MAX_ASSERTION_FILE_BYTES);
  return { ok: true, text: read.text.charCodeAt(0) === 0xfeff ? read.text.slice(1) : read.text };
}

type JsonRead = { ok: true; value: unknown } | { ok: false; message: string };

async function readWorkspaceJson(workspace: FinalWorkspace, rawPath: string): Promise<JsonRead> {
  const text = await readWorkspaceText(workspace, rawPath);
  if (!text.ok) return text;
  try {
    return { ok: true, value: JSON.parse(text.text) };
  } catch (error) {
    return {
      ok: false,
      message: `${rawPath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function result(
  assertion: { id: string; type: string },
  passed: boolean,
  message: string,
): AssertionResult {
  return { id: assertion.id, type: assertion.type, passed, message };
}

function fileExists(assertion: FileExistsAssertion, workspace: FinalWorkspace): AssertionResult {
  const found = locate(workspace, assertion.path);
  if (found.kind === "file") {
    return result(assertion, true, `${assertion.path} exists (${found.file.bytes} bytes)`);
  }
  if (found.kind === "folder") {
    return result(
      assertion,
      true,
      `${assertion.path} is a folder with ${found.files.length} file(s)`,
    );
  }
  return result(assertion, false, `${assertion.path} does not exist (${found.hint})`);
}

async function fileContains(
  assertion: FileContainsAssertion,
  workspace: FinalWorkspace,
): Promise<AssertionResult> {
  const read = await readWorkspaceText(workspace, assertion.path);
  if (!read.ok) return result(assertion, false, read.message);
  // A file written with Windows line endings should match a pattern written with plain ones.
  const text = read.text.replaceAll("\r\n", "\n");
  if (assertion.match !== undefined) {
    const found = text.includes(assertion.match);
    return result(
      assertion,
      found,
      `${assertion.path} ${found ? "contains" : "does not contain"} ${previewJson(assertion.match, 60)}`,
    );
  }
  const source = assertion.regex ?? "";
  const found = new RegExp(source, assertion.flags ?? "").test(text);
  return result(
    assertion,
    found,
    `${assertion.path} ${found ? "matches" : "does not match"} /${source.length > 60 ? `${source.slice(0, 59)}…` : source}/${assertion.flags ?? ""}`,
  );
}

const schemaCache = new WeakMap<object, SchemaChecker>();

function checkerFor(assertion: JsonSchemaAssertion): SchemaChecker {
  let checker = schemaCache.get(assertion.schema);
  if (!checker) {
    checker = compileJsonSchema(assertion.schema);
    schemaCache.set(assertion.schema, checker);
  }
  return checker;
}

async function jsonSchema(
  assertion: JsonSchemaAssertion,
  workspace: FinalWorkspace,
): Promise<AssertionResult> {
  const read = await readWorkspaceJson(workspace, assertion.path);
  if (!read.ok) return result(assertion, false, read.message);
  const problems = checkerFor(assertion)(read.value);
  return problems.length === 0
    ? result(assertion, true, `${assertion.path} matches the schema`)
    : result(
        assertion,
        false,
        `${assertion.path} does not match the schema: ${problems.join("; ")}`,
      );
}

async function jsonEquals(
  assertion: JsonEqualsAssertion,
  workspace: FinalWorkspace,
): Promise<AssertionResult> {
  const read = await readWorkspaceJson(workspace, assertion.path);
  if (!read.ok) return result(assertion, false, read.message);
  const where =
    assertion.pointer === "" ? assertion.path : `${assertion.path} at "${assertion.pointer}"`;
  const target = resolveJsonPointer(read.value, assertion.pointer);
  if (!target.found) return result(assertion, false, `${where}: ${target.reason}`);
  if (jsonDeepEqual(target.value, assertion.expected)) {
    return result(assertion, true, `${where} equals ${previewJson(assertion.expected)}`);
  }
  const difference = firstJsonDifference(assertion.expected, target.value);
  const detail = difference
    ? ` (first difference${difference.pointer === "" ? "" : ` at "${difference.pointer}"`}: expected ${previewJson(difference.expected)}, got ${previewJson(difference.actual)})`
    : "";
  return result(
    assertion,
    false,
    `${where} is ${previewJson(target.value)}, expected ${previewJson(assertion.expected)}${detail}`,
  );
}

export function rejectTasteAssertion<Check extends { id: string; type: string }>(
  check: Check,
): asserts check is Exclude<Check, { type: "taste" }> {
  if (check.type === "taste") {
    throw new SkillforgeError(
      "INTERNAL",
      `Taste check "${check.id}" reached runtime, but taste checks are not supported yet.`,
    );
  }
}

export function rejectTasteChecks(testCase: SuiteCase): void {
  if (testCase.kind !== "execution") return;
  for (const assertion of testCase.assertions) rejectTasteAssertion(assertion);
}

/** Evaluates one file check against the final workspace. A file-check error is a failed check. */
export async function evaluateAssertion(
  assertion: FileAssertion,
  workspace: FinalWorkspace,
): Promise<AssertionResult> {
  rejectTasteAssertion(assertion);
  try {
    switch (assertion.type) {
      case "file-exists":
        return fileExists(assertion, workspace);
      case "file-contains":
        return await fileContains(assertion, workspace);
      case "json-schema":
        return await jsonSchema(assertion, workspace);
      case "json-equals":
        return await jsonEquals(assertion, workspace);
    }
  } catch (error) {
    return result(
      assertion,
      false,
      `could not be checked: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * An expected artifact must be produced by the run: created, or changed from the fixture. A fixture
 * file the run left alone does not count, which is what separates this from `file-exists`.
 */
export function evaluateExpectedArtifact(
  rawPath: string,
  workspace: FinalWorkspace,
): AssertionResult {
  const base = { id: `artifact:${rawPath}`, type: "expected-artifact" };
  const found = locate(workspace, rawPath);
  if (found.kind === "missing") {
    return result(base, false, `${rawPath} was not produced (${found.hint})`);
  }
  const produced =
    found.kind === "file"
      ? found.file.status !== "unchanged"
      : found.files.some((file) => file.status !== "unchanged");
  return produced
    ? result(
        base,
        true,
        `${rawPath} was produced (${found.kind === "file" ? found.file.status : "folder"})`,
      )
    : result(
        base,
        false,
        `${rawPath} exists but is an unchanged fixture file, so the run did not produce it`,
      );
}
