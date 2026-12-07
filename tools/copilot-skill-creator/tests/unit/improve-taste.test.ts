import { describe, expect, it } from "vitest";
import type { ExecScore } from "../../src/improve/score.ts";
import { copyGuardWarning, type TasteOutcome, tasteBlocks } from "../../src/improve/taste.ts";
import type { CopyGuardRecord } from "../../src/schemas/improve-pause.ts";
import { pausedIterationSchema } from "../../src/schemas/improve-pause.ts";

const outcome = (
  evalId: string,
  label: TasteOutcome["label"],
  state = "current",
): [string, TasteOutcome] => [JSON.stringify([evalId, 1]), { evalId, trial: 1, state, label }];
const score = (passed: number, scored: number, unscored: string[] = []): ExecScore => ({
  cases: scored + unscored.length,
  scored,
  passed,
  unscored,
});
const liked = new Map([outcome("c-a", "liked")]);
const heldLiked = new Map([outcome("h-a", "liked")]);
const blocks = (overrides: Partial<Parameters<typeof tasteBlocks>[0]>) =>
  tasteBlocks({
    bestTrain: liked,
    candidateTrain: liked,
    bestHoldout: heldLiked,
    candidateHoldout: heldLiked,
    bestHoldoutScore: score(1, 2),
    candidateHoldoutScore: score(1, 2),
    ...overrides,
  });

describe("tasteBlocks", () => {
  it("lets a candidate through that keeps every liked output and the held-aside share", () => {
    expect(blocks({})).toEqual([]);
  });

  it("blocks a liked training output that the candidate has no taste result for", () => {
    const [block] = blocks({ candidateTrain: new Map() });
    expect(block).toMatch(/no taste result/);
    expect(block).toContain("c-a (trial 1)");
  });

  it("blocks a liked held-aside output that is missing, without naming the case", () => {
    const found = blocks({ candidateHoldout: new Map() });
    expect(found).toHaveLength(1);
    expect(found[0]).not.toContain("h-a");
  });

  it("blocks a lower held-aside pass share even with no liked output lost", () => {
    const found = blocks({ bestHoldoutScore: score(2, 2), candidateHoldoutScore: score(1, 2) });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/smaller share/);
  });

  it.each([
    ["an unscored held-aside case", score(1, 1, ["h-b"])],
    ["no scored held-aside trial", score(0, 0)],
  ])("blocks when there is %s", (_, candidateHoldoutScore) => {
    const found = blocks({ candidateHoldoutScore });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/cannot be made/);
  });
});

describe("copyGuardWarning", () => {
  const guard = (complete: boolean): CopyGuardRecord => ({
    complete,
    truncated: false,
    scannedFiles: 1,
    hits: [],
    limitations: complete ? [] : [{ file: "big.md", reason: "file-too-large" }],
  });

  it("never reports an incomplete scan as clean, even with no hits", () => {
    expect(copyGuardWarning(1, guard(false))).toMatch(/not reported clean/);
  });

  it("says nothing for a complete scan with no hits", () => {
    expect(copyGuardWarning(1, guard(true))).toBeNull();
  });
});

describe("the pause file", () => {
  const iteration = (session: string, dir: string) => ({
    n: 1,
    session,
    sessionTreeSha256: "a".repeat(64),
    sessions: 1,
    premiumRequests: 0,
    unreportedSessions: 0,
    shown: [],
    omitted: [],
    attempts: 1,
    problems: [],
    improvement: null,
    candidate: { dir, skillMdSha256: "a".repeat(64), treeSha256: "a".repeat(64) },
    changed: null,
    reason: "Waiting.",
  });

  it.each([
    ["a '..' segment", "sessions/../../outside", "candidates/01/skill"],
    ["an absolute path", "sessions/01", "C:/outside/skill"],
    ["a rooted path", "/outside", "candidates/01/skill"],
  ])("refuses a folder with %s", (_, session, dir) => {
    expect(pausedIterationSchema.safeParse(iteration(session, dir)).success).toBe(false);
  });

  it("accepts folders inside the record", () => {
    expect(
      pausedIterationSchema.safeParse(iteration("sessions/01", "candidates/01/skill")).success,
    ).toBe(true);
  });

  it("refuses a diagnosis cause that is not a known cause", () => {
    const value = {
      ...iteration("sessions/01", "candidates/01/skill"),
      improvement: {
        diagnosis: [{ caseId: "c-a", cause: "made-up", explanation: "x" }],
        changes: [],
      },
    };
    expect(pausedIterationSchema.safeParse(value).success).toBe(false);
  });
});
