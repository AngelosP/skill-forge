import { readFile } from "node:fs/promises";
import path from "node:path";
import { SkillforgeError } from "../utils/errors.ts";
import { copyTreeSafe, hashTree } from "../utils/fs-safe.ts";
import { type FileDigest, sha256Hex } from "../utils/hash.ts";
import { canonicalize } from "../utils/paths.ts";
import { parseSkillMd } from "./frontmatter.ts";
import {
  isToolSidePath,
  type ValidateOptions,
  type ValidationReport,
  validateSkillDir,
} from "./validator.ts";

export interface LoadedSkill {
  name: string;
  description: string;
  /** Canonical skill folder. */
  dir: string;
  /** Canonical path of SKILL.md inside `dir`; the identity the runtime reports in `skill.invoked`. */
  skillMdPath: string;
  skillMdSha256: string;
  /** Hash over every file the model is offered; tool-side folders such as `evals/` are not part of it. */
  treeSha256: string;
  files: FileDigest[];
  frontmatter: Record<string, unknown>;
  report: ValidationReport;
}

/** Compares the files offered to the model, not the skill's tool-side evaluation suite. */
export function assertComparableBaseline(candidate: LoadedSkill, baseline: LoadedSkill): void {
  if (baseline.name !== candidate.name) {
    throw new SkillforgeError(
      "USAGE",
      `Skill "${baseline.name}" does not match the candidate name "${candidate.name}".`,
    );
  }
  if (baseline.treeSha256 === candidate.treeSha256) {
    throw new SkillforgeError(
      "USAGE",
      "The skill is identical to the candidate (ignoring evals/).",
    );
  }
}

/** Loads a skill that passes validation; throws with the diagnostics otherwise. */
export async function loadSkill(dir: string, options: ValidateOptions = {}): Promise<LoadedSkill> {
  const report = await validateSkillDir(dir, options);
  if (!report.ok || !report.skill) {
    const errors = report.diagnostics.filter((d) => d.severity === "error");
    throw new SkillforgeError(
      "INVALID_SKILL",
      `Skill at ${dir} is invalid:\n${errors.map((d) => `  - [${d.code}] ${d.message}`).join("\n")}`,
      { details: { diagnostics: report.diagnostics } },
    );
  }
  const skillMdPath = path.join(report.path, "SKILL.md");
  const bytes = await readFile(skillMdPath);
  const frontmatter = parseSkillMd(bytes.toString("utf8")).frontmatter ?? {};
  const tree = await hashTree(report.path, { exclude: isToolSidePath });
  return {
    name: report.skill.name,
    description: report.skill.description,
    dir: report.path,
    skillMdPath: await canonicalize(skillMdPath),
    skillMdSha256: sha256Hex(bytes),
    treeSha256: tree.sha256,
    files: tree.files,
    frontmatter,
    report,
  };
}

/**
 * Copies a skill into `<snapshotRoot>/<name>` and proves the copy is byte-identical to what the
 * source offers. The snapshot root then contains exactly one skill, so it can be handed to the
 * runtime as a skill directory. Tool-side folders (`evals/`) are left out, as they are from the
 * source's own hash, so a copy and its source share a `treeSha256` unless the source changed.
 */
export async function snapshotSkill(
  skill: LoadedSkill,
  snapshotRoot: string,
): Promise<LoadedSkill> {
  const destination = path.join(snapshotRoot, skill.name);
  const offered = { exclude: isToolSidePath };
  const expected = await hashTree(skill.dir, offered);
  await copyTreeSafe(skill.dir, destination, offered);
  const copy = await loadSkill(destination);
  if (copy.treeSha256 !== expected.sha256) {
    throw new SkillforgeError(
      "INTERNAL",
      `Snapshot of ${skill.name} differs from its source (hash mismatch).`,
    );
  }
  return copy;
}
