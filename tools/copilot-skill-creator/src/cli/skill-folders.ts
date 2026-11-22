import { stat } from "node:fs/promises";
import path from "node:path";
import { skillNameProblem } from "../skills/validator.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { canonicalize, isInside } from "../utils/paths.ts";
import { oneLine } from "../utils/text.ts";
import { shellPath } from "./options.ts";

export interface SkillSource {
  /** Canonical: links in the path are resolved. */
  dir: string;
  name: string;
}

/**
 * A skill folder named on the command line, to be read and never changed: a folder, named like a
 * skill, with a SKILL.md. `asFile` is what to tell someone who named a file instead.
 */
export async function skillSource(arg: string, cwd: string, asFile: string): Promise<SkillSource> {
  const dir = await canonicalize(path.resolve(cwd, arg));
  const info = await stat(dir).catch(() => null);
  if (info?.isFile()) throw new SkillforgeError("USAGE", `${arg} is a file. ${asFile}`);
  if (!info?.isDirectory()) throw new SkillforgeError("NOT_FOUND", `Not a folder: ${arg}`);
  const name = path.basename(dir);
  if (skillNameProblem(name)) {
    throw new SkillforgeError(
      "INVALID_SKILL",
      `${arg} is not a skill folder: its name, "${oneLine(name, 80)}", is not a skill name.`,
    );
  }
  if (!(await stat(path.join(dir, "SKILL.md")).catch(() => null))?.isFile()) {
    throw new SkillforgeError("INVALID_SKILL", `${arg} is not a skill folder: it has no SKILL.md.`);
  }
  return { dir, name };
}

/**
 * Where a copy of `source` goes: a folder with the skill's name, because a skill's folder and its
 * name must match, and outside the source. Returns the place as typed, made absolute.
 */
export async function copyDestination(
  outArg: string,
  cwd: string,
  source: SkillSource,
): Promise<string> {
  const out = path.resolve(cwd, outArg);
  if (path.basename(out) !== source.name) {
    throw new SkillforgeError(
      "USAGE",
      `The last part of --out must be the skill's name, "${source.name}", so that the copy stays a valid skill. For example: --out ${shellPath(path.join(path.dirname(out), source.name))}.`,
    );
  }
  if (isInside(source.dir, await canonicalize(out))) {
    throw new SkillforgeError(
      "USAGE",
      `--out ${out} is inside the source ${source.dir}. Choose a place outside it.`,
    );
  }
  return out;
}
