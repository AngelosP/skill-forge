import { mkdir } from "node:fs/promises";
import path from "node:path";
import { errorMessage, SkillforgeError } from "../utils/errors.ts";
import type { AuthoringRun, SessionOutput, SessionSpec } from "./session.ts";

export interface Checked<V> {
  value: V;
  /** Everything the checker wants fixed. Empty means the attempt is clean. */
  problems: string[];
  /** True when something that makes the attempt unusable remains, however many repairs are spent. */
  blocking: boolean;
}

export interface Attempt<V> extends Checked<V> {
  /** 1 is the first draft; later numbers are repairs. */
  n: number;
  /** `<record>/attempts/<n>`: what the model left, kept so the next repair can start from it. */
  dir: string;
  /** The record folder of the session that made this attempt, e.g. `01-draft`. */
  session: string;
}

export interface LoopSteps<C, V> {
  /** How many repair sessions may follow the first draft. */
  maxRepairs: number;
  first(attemptDir: string): Promise<SessionSpec> | SessionSpec;
  repair(previous: Attempt<V>, attemptDir: string): Promise<SessionSpec> | SessionSpec;
  /** Copies what the session wrote into `attemptDir`, while the session's workspace still exists. */
  collect(session: SessionOutput, attemptDir: string): Promise<C>;
  check(attemptDir: string, collected: C): Promise<Checked<V>>;
}

export interface LoopResult<V> {
  attempts: Array<Attempt<V>>;
  /** The attempt to use: usable, and with the fewest problems; the latest of equals. */
  chosen: Attempt<V> | null;
  /** The attempt with the fewest problems, usable or not, so a failure can say how close it got. */
  closest: Attempt<V> | null;
  /** Set when a repair session failed and the loop stopped there; earlier attempts still count. */
  stoppedBy: SkillforgeError | null;
}

function fewestProblems<V>(attempts: ReadonlyArray<Attempt<V>>): Attempt<V> | null {
  let best: Attempt<V> | null = null;
  for (const attempt of attempts) {
    if (best === null || attempt.problems.length <= best.problems.length) best = attempt;
  }
  return best;
}

/**
 * Asks the model for a first attempt and then for repairs, until the checker has nothing left to
 * fix or the repair budget is spent. The checker, not the model, decides when an attempt is good:
 * the model's own reply is never taken as evidence.
 */
export async function runLoop<C, V>(
  run: AuthoringRun,
  steps: LoopSteps<C, V>,
): Promise<LoopResult<V>> {
  const attempts: Array<Attempt<V>> = [];
  let stoppedBy: SkillforgeError | null = null;

  for (let n = 1; n <= 1 + steps.maxRepairs; n += 1) {
    const previous = attempts.at(-1);
    const dir = path.join(run.dir, "attempts", String(n));
    await mkdir(dir, { recursive: true });
    const spec = previous ? await steps.repair(previous, dir) : await steps.first(dir);
    const sessionCount = run.summaries.length;

    let collected: C;
    try {
      collected = await run.session(spec, (session) => steps.collect(session, dir));
    } catch (error) {
      const cancelled = error instanceof SkillforgeError && error.code === "CANCELLED";
      if (previous === undefined || cancelled) throw error;
      stoppedBy =
        error instanceof SkillforgeError
          ? error
          : new SkillforgeError("INTERNAL", errorMessage(error), { cause: error });
      break;
    }

    const checked = await steps.check(dir, collected);
    const session = run.summaries[sessionCount]?.folder ?? "";
    attempts.push({ n, dir, session, ...checked });
    if (checked.problems.length === 0) break;
  }

  const usable = attempts.filter((attempt) => !attempt.blocking);
  return { attempts, chosen: fewestProblems(usable), closest: fewestProblems(attempts), stoppedBy };
}
