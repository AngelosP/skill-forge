import { isNearMiss } from "../authoring/suite-generator.ts";
import { normalizePrompt } from "../evals/suite.ts";
import type { TriggerCase } from "../schemas/suite.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";

export type SplitPart = "train" | "dev" | "holdout";

/** Each part needs a positive and a negative case, and train keeps at least one of each too. */
export const MIN_CASES_PER_KIND = 3;

export interface QuerySplit {
  seed: number;
  /** The proposer sees these prompts and their results. */
  train: string[];
  /** Decides whether a candidate is promoted; never shown to the proposer. */
  dev: string[];
  /** Run once at the end, for the original and the winner; never shown to the proposer. */
  holdout: string[];
}

type Quotas = Record<SplitPart, number>;

/** When two parts are equally due, the earlier one here gets the case. */
const DEAL_ORDER: readonly SplitPart[] = ["dev", "holdout", "train"];

/** A seeded order that depends only on the seed and the ids, not on where cases sit in the suite. */
function shuffled(cases: readonly TriggerCase[], seed: number): TriggerCase[] {
  return cases
    .map((testCase) => ({ testCase, key: sha256Hex(`${seed}\u0000${testCase.id}`) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((entry) => entry.testCase);
}

/**
 * Hands out cases in order so each part receives its share evenly along the list: the next case
 * goes to the part whose next case is due earliest, at position (given + 0.5) * n / quota. The
 * first few cases of a list therefore reach different parts, which is what spreads near-misses.
 */
function deal(ordered: readonly TriggerCase[], quotas: Quotas, into: Map<string, SplitPart>): void {
  const given: Quotas = { train: 0, dev: 0, holdout: 0 };
  for (const testCase of ordered) {
    let best: SplitPart | null = null;
    for (const part of DEAL_ORDER) {
      if (given[part] >= quotas[part]) continue;
      // (2a + 1) / 2qa < (2b + 1) / 2qb, compared without division so ties are exact.
      if (
        best === null ||
        (2 * given[part] + 1) * quotas[best] < (2 * given[best] + 1) * quotas[part]
      ) {
        best = part;
      }
    }
    if (best === null) throw new SkillforgeError("INTERNAL", "The split quotas do not add up.");
    given[best] += 1;
    into.set(testCase.id, best);
  }
}

/**
 * Splits trigger cases once into train, dev and holdout at 50/25/25. Positive and negative cases
 * are split separately so every part has both, and near-miss negatives are dealt first so they
 * reach every part rather than gathering in one. The result depends only on the seed and the
 * case ids; each part lists its ids in suite order.
 */
export function splitTriggerCases(cases: readonly TriggerCase[], seed: number): QuerySplit {
  const ids = cases.map((testCase) => testCase.id);
  if (new Set(ids).size !== ids.length) {
    throw new SkillforgeError("USAGE", "Trigger case ids must be unique to split the suite.");
  }
  const prompts = new Map<string, string>();
  for (const testCase of cases) {
    const key = normalizePrompt(testCase.prompt);
    const earlier = prompts.get(key);
    if (earlier !== undefined) {
      throw new SkillforgeError(
        "USAGE",
        `Trigger cases "${earlier}" and "${testCase.id}" repeat the same prompt. ` +
          "Train, dev and holdout need different prompts; use --repeats for repeated trials.",
      );
    }
    prompts.set(key, testCase.id);
  }
  const positives = cases.filter((testCase) => testCase.shouldInvoke);
  const negatives = cases.filter((testCase) => !testCase.shouldInvoke);
  if (positives.length < MIN_CASES_PER_KIND || negatives.length < MIN_CASES_PER_KIND) {
    throw new SkillforgeError(
      "USAGE",
      `The suite has ${positives.length} positive and ${negatives.length} negative trigger cases. ` +
        `Optimizing a description needs at least ${MIN_CASES_PER_KIND} of each, so that train, ` +
        `dev and holdout each get both kinds. Add trigger cases, for example with "skillforge eval generate".`,
    );
  }

  const total = cases.length;
  const perPart = Math.round(total / 4);
  const evaluation = 2 * perPart;
  // Positives in dev and holdout together: their share of the suite, kept within the range that
  // leaves every part, train included, at least one case of each kind.
  const lowest = Math.max(2, evaluation - negatives.length + 1);
  const highest = Math.min(evaluation - 2, positives.length - 1);
  const positiveEvaluation = Math.min(
    highest,
    Math.max(lowest, Math.round((evaluation * positives.length) / total)),
  );
  // An odd count gives dev the extra positive and holdout the extra negative.
  const positiveDev = Math.ceil(positiveEvaluation / 2);
  const positiveHoldout = positiveEvaluation - positiveDev;
  const positiveQuotas: Quotas = {
    dev: positiveDev,
    holdout: positiveHoldout,
    train: positives.length - positiveEvaluation,
  };
  const negativeQuotas: Quotas = {
    dev: perPart - positiveDev,
    holdout: perPart - positiveHoldout,
    train: negatives.length - (evaluation - positiveEvaluation),
  };

  const assigned = new Map<string, SplitPart>();
  deal(shuffled(positives, seed), positiveQuotas, assigned);
  deal(
    [
      ...shuffled(negatives.filter(isNearMiss), seed),
      ...shuffled(
        negatives.filter((testCase) => !isNearMiss(testCase)),
        seed,
      ),
    ],
    negativeQuotas,
    assigned,
  );
  const inPart = (part: SplitPart) => ids.filter((id) => assigned.get(id) === part);
  return { seed, train: inPart("train"), dev: inPart("dev"), holdout: inPart("holdout") };
}
