import type { LoadedSkill } from "../skills/repository.ts";
import { isToolSidePath } from "../skills/validator.ts";
import { SkillforgeError } from "../utils/errors.ts";
import { hashTree } from "../utils/fs-safe.ts";
import type { FileDigest } from "../utils/hash.ts";
import { EXAMPLES_PATH, locateExamplesStore } from "./examples.ts";
import type { ResolvedFixture } from "./suite.ts";

/** Re-read both stores and actual offered bytes at the last boundary before a trial starts. */
export async function createExamplesGuard(
  candidate: LoadedSkill,
  baseline?: LoadedSkill,
  loadedDigests: readonly string[] = [],
) {
  const sources = [candidate, ...(baseline === undefined ? [] : [baseline])];
  const digests = new Set(loadedDigests);
  const refresh = async () => {
    for (const source of sources) {
      const store = await locateExamplesStore(source.dir);
      if (store.state === "refused")
        throw new SkillforgeError(
          "INVALID_SUITE",
          `Cannot check private examples store: ${store.message}`,
        );
      if (store.state === "present" && store.size > 0) digests.add(store.sha256);
    }
  };
  const refuseCopies = (files: readonly FileDigest[], label: string) => {
    const found = files.find((file) => digests.has(file.sha256));
    if (found)
      throw new SkillforgeError(
        "INVALID_SUITE",
        `${label} contains "${found.relativePath}", a copy of the private examples store (${EXAMPLES_PATH}).`,
      );
  };
  const fixtureCheck = async (fixture: ResolvedFixture) => {
    const current = await hashTree(fixture.path);
    refuseCopies(current.files, "The fixture");
    if (current.sha256 !== fixture.sha256)
      throw new SkillforgeError(
        "INVALID_SUITE",
        "The fixture changed after the suite was loaded; no trial session was started.",
      );
  };
  await refresh();
  return {
    async checkTrial(
      fixture: ResolvedFixture | null,
      workspaceDir: string | null,
      snapshots: readonly (LoadedSkill | null)[],
    ) {
      await refresh();
      if (fixture !== null) await fixtureCheck(fixture);
      for (const source of sources) {
        const current = await hashTree(source.dir, { exclude: isToolSidePath });
        refuseCopies(current.files, "The candidate or baseline");
        if (current.sha256 !== source.treeSha256)
          throw new SkillforgeError(
            "INVALID_SKILL",
            "The candidate or baseline changed after it was loaded.",
          );
      }
      for (const snapshot of snapshots) {
        if (snapshot === null) continue;
        const current = await hashTree(snapshot.dir);
        refuseCopies(current.files, "The offered snapshot");
        if (current.sha256 !== snapshot.treeSha256)
          throw new SkillforgeError(
            "INVALID_SKILL",
            "The offered snapshot changed before the session.",
          );
      }
      if (workspaceDir !== null) {
        const copied = await hashTree(workspaceDir);
        refuseCopies(copied.files, "The copied workspace");
        if (fixture !== null && copied.sha256 !== fixture.sha256)
          throw new SkillforgeError(
            "INVALID_SUITE",
            "The copied workspace differs from the original fixture; no trial session was started.",
          );
      }
    },
  };
}
