import { isTaste, type SuiteCase } from "../schemas/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";

export const TASTE_JUDGE_MODES = ["ai", "human"] as const;
export type TasteJudgeMode = (typeof TASTE_JUDGE_MODES)[number];

const modeNames = TASTE_JUDGE_MODES.join(" or ");

export function parseTasteJudge(value: string | undefined): TasteJudgeMode | undefined {
  if (value === undefined) return undefined;
  const mode = TASTE_JUDGE_MODES.find((candidate) => candidate === value);
  if (mode !== undefined) return mode;
  throw new SkillforgeError(
    "USAGE",
    `--taste-judge must be ${modeNames}, not ${JSON.stringify(value)}.`,
  );
}

export function chooseTasteJudge(
  mode: TasteJudgeMode | undefined,
  cases: readonly SuiteCase[],
): TasteJudgeMode | undefined {
  const hasTaste = cases.some(
    (testCase) => testCase.kind === "execution" && testCase.assertions.some(isTaste),
  );
  if (hasTaste && mode === undefined) {
    throw new SkillforgeError(
      "USAGE",
      `--taste-judge is required for taste checks. Choose ${modeNames}.`,
    );
  }
  if (!hasTaste && mode !== undefined) {
    throw new SkillforgeError(
      "USAGE",
      "--taste-judge applies only to suites with taste checks. None of the selected cases has one.",
    );
  }
  return mode;
}
