import type { ArmComparison } from "../evals/analytics.ts";

export function comparisonText({ referenceArm, paired }: ArmComparison) {
  const previous = referenceArm === "previous_skill";
  const candidate = previous ? "the new version" : "the skill";
  const reference = previous ? "the previous version" : "the baseline";
  return {
    heading: previous
      ? "New version compared with previous version"
      : "With skill compared with without",
    subtraction: previous ? "new minus previous" : "with minus without",
    tally: `only ${candidate} passed ${paired.withSkillOnlyPassed}, only ${reference} passed ${paired.withoutSkillOnlyPassed}, both passed ${paired.bothPassed}, neither passed ${paired.bothFailed}`,
  };
}
