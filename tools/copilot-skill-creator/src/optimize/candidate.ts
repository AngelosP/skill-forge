import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isMap, isScalar, parseDocument } from "yaml";
import { parseSkillMd } from "../skills/frontmatter.ts";
import { type LoadedSkill, loadSkill } from "../skills/repository.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { copyTreeSafe, hashTree } from "../utils/fs-safe.ts";
import { jsonDeepEqual } from "../utils/json.ts";

const BOM = "\uFEFF";

function refuse(reason: string): SkillforgeError {
  return new SkillforgeError(
    "POLICY_REFUSED",
    `skillforge cannot replace the description in this SKILL.md safely: ${reason}`,
  );
}

/** Start offset of every line, where lines end at "\n" or "\r\n" as the frontmatter parser splits them. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
    starts.push(index + 1);
  }
  return starts;
}

/** Line and column of an offset in text whose lines are joined with "\n". */
function position(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  const lastBreak = before.lastIndexOf("\n");
  return { line: before.split("\n").length - 1, column: offset - lastBreak - 1 };
}

/**
 * Replaces the description in a SKILL.md and nothing else: the text from the `description` key to
 * the end of its value becomes one line holding the new value as a double-quoted string, and every
 * other byte (the byte order mark, line endings, comments, other fields and the body) is kept. The
 * result is parsed again and must show the same frontmatter apart from the description, and the
 * same body; anything unusual is refused rather than guessed at.
 */
export function replaceDescription(skillMd: string, description: string): string {
  const parsed = parseSkillMd(skillMd);
  if (parsed.frontmatter === null || parsed.diagnostics.some((d) => d.severity === "error")) {
    throw refuse("its frontmatter does not parse. Run skillforge validate on the skill.");
  }
  const bom = skillMd.startsWith(BOM) ? BOM : "";
  const content = skillMd.slice(bom.length);
  const yamlSource = parsed.frontmatterLines.join("\n");
  const doc = parseDocument(yamlSource, { uniqueKeys: true });
  const map = doc.contents;
  if (!isMap(map) || map.flow === true) {
    throw refuse("the frontmatter is not a block mapping of one key per line.");
  }
  const pair = map.items.find((item) => isScalar(item.key) && item.key.value === "description");
  if (pair === undefined || !isScalar(pair.key) || pair.key.range == null) {
    throw refuse("it has no description field.");
  }
  if (!isScalar(pair.value) || pair.value.range == null) {
    throw refuse("the description is not a plain text value.");
  }
  const start = position(yamlSource, pair.key.range[0]);
  if (start.column !== 0) {
    throw refuse("the description key is indented or written in an unusual form.");
  }
  let valueEnd = pair.value.range[1];
  // A block scalar's range takes in its final line break; that break stays, ending the new line.
  if (yamlSource[valueEnd - 1] === "\n") valueEnd -= 1;
  const end = position(yamlSource, valueEnd);

  // Frontmatter line n is line n + 1 of the file, after the opening fence, with the same columns.
  const starts = lineStarts(content);
  const from = (starts[start.line + 1] ?? Number.NaN) + start.column;
  const to = (starts[end.line + 1] ?? Number.NaN) + end.column;
  if (!Number.isInteger(from) || !Number.isInteger(to) || to < from) {
    throw new SkillforgeError("INTERNAL", "Could not locate the description in SKILL.md.");
  }
  const replaced = `${bom}${content.slice(0, from)}description: ${JSON.stringify(description)}${content.slice(to)}`;
  verifyReplacement(skillMd, replaced, description, parsed);
  return replaced;
}

function verifyReplacement(
  before: string,
  after: string,
  description: string,
  parsedBefore: ReturnType<typeof parseSkillMd>,
): void {
  let parsedAfter: ReturnType<typeof parseSkillMd> | null = null;
  try {
    parsedAfter = parseSkillMd(after);
  } catch {
    parsedAfter = null;
  }
  const same =
    parsedAfter !== null &&
    parsedAfter.frontmatter !== null &&
    !parsedAfter.diagnostics.some((d) => d.severity === "error") &&
    parsedAfter.frontmatter.description === description &&
    jsonDeepEqual(
      { ...parsedAfter.frontmatter, description: null },
      { ...parsedBefore.frontmatter, description: null },
    ) &&
    parsedAfter.body === parsedBefore.body &&
    before.startsWith(BOM) === after.startsWith(BOM);
  if (!same) {
    throw refuse(
      "the edit would change other fields of the frontmatter or the body, for example because " +
        "another field refers to the description through a YAML anchor.",
    );
  }
}

/** Reads SKILL.md as text, refusing bytes that are not UTF-8: they could not be written back unchanged. */
export async function readSkillMd(dir: string): Promise<string> {
  const bytes = await readFile(path.join(dir, "SKILL.md"));
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw refuse("SKILL.md is not valid UTF-8 text.");
  }
  return text;
}

/** Refuses a SKILL.md whose description cannot be replaced safely, before anything is spent on it. */
export function assertDescriptionReplaceable(skillMd: string): void {
  replaceDescription(
    skillMd,
    "A probe that skillforge writes only to check that the file can be edited.",
  );
}

/**
 * Builds a candidate skill: a verified copy of the source folder (its `evals/` included) in which
 * only the description differs. Every file other than SKILL.md must hash the same as its source,
 * and the copy must pass validation; the folder is left in place either way, as a record.
 */
export async function buildCandidate(
  sourceDir: string,
  destination: string,
  description: string,
): Promise<LoadedSkill> {
  const replaced = replaceDescription(await readSkillMd(sourceDir), description);
  await copyTreeSafe(sourceDir, destination);
  await writeFile(path.join(destination, "SKILL.md"), replaced);

  const before = await hashTree(sourceDir);
  const after = await hashTree(destination);
  const others = (files: typeof before.files) =>
    files
      .filter((file) => file.relativePath !== "SKILL.md")
      .map((file) => `${file.relativePath}\u0000${file.sha256}`);
  if (!jsonDeepEqual(others(before.files), others(after.files))) {
    throw new SkillforgeError(
      "INTERNAL",
      `The candidate at ${destination} differs from its source in more than SKILL.md.`,
    );
  }
  return loadSkill(destination);
}
