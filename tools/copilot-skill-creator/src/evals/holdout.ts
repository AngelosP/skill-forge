import { SkillforgeError } from "../utils/errors.ts";
import { sha256Hex } from "../utils/hash.ts";

export interface HoldoutSplit {
  seed: string;
  /** Tasks the learner may see, sorted. */
  train: string[];
  /** Tasks held aside from the learner, sorted; never empty. */
  holdout: string[];
}

export const DEFAULT_HOLDOUT_SHARE = 0.25;

/**
 * Splits task ids once into a learning set and a separate held-aside set. The result depends only
 * on the seed and the set of ids, not on their order, and both parts always have at least one id.
 */
export function splitHoldout(
  ids: readonly string[],
  options: { seed: string; holdoutShare?: number },
): HoldoutSplit {
  const { seed } = options;
  const share = options.holdoutShare ?? DEFAULT_HOLDOUT_SHARE;
  if (!Number.isFinite(share) || share <= 0 || share >= 1) {
    throw new SkillforgeError(
      "USAGE",
      `The held-aside share must be greater than 0 and less than 1; got ${share}.`,
    );
  }
  if (ids.some((id) => id.length === 0)) {
    throw new SkillforgeError("USAGE", "Every task needs a non-empty id to be split.");
  }
  const sorted = [...ids].sort();
  const duplicate = sorted.find((id, index) => index > 0 && sorted[index - 1] === id);
  if (duplicate !== undefined) {
    throw new SkillforgeError(
      "USAGE",
      `Task id "${duplicate}" appears more than once; task ids must be unique to split them.`,
    );
  }
  const n = sorted.length;
  if (n < 2) {
    throw new SkillforgeError(
      "USAGE",
      `There ${n === 1 ? "is 1 task" : `are ${n} tasks`}. Holding tasks aside needs at least 2: ` +
        "at least one learning task and one separate held-aside task.",
    );
  }
  const size = Math.min(n - 1, Math.max(1, Math.round(n * share)));
  const shuffled = sorted
    .map((id) => ({ id, key: sha256Hex(`${seed}\u0000${id}`) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.id < b.id ? -1 : 1))
    .map((entry) => entry.id);
  const held = new Set(shuffled.slice(0, size));
  return {
    seed,
    train: sorted.filter((id) => !held.has(id)),
    holdout: sorted.filter((id) => held.has(id)),
  };
}
