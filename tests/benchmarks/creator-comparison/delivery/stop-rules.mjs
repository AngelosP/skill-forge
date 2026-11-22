// Stop rules for the delivery rerun. The unknown-session cap is the shared rule in ../study-stops.mjs
// (also used by the Claude transport and runners); this module only maps Copilot-side evidence onto it.
//
// A per-session problem marks that session UNKNOWN and the study continues. Only a real integrity
// breach, or more unknown sessions than the shared cap allows, stops the whole study.
import { unknownCapExceeded, unknownSessionLimit } from '../study-stops.mjs';

export const INTEGRITY_BREACHES = Object.freeze([
  'outside-write',      // a write outside the trial workspace (including the Copilot session folder)
  'unproved-cleanup',   // a session, sandbox or process whose shutdown/cleanup is not proved
  'source-pin-change',  // Skillforge source, launcher, SDK or this study's code changed mid-study
  'custody',            // private pack, fixture, frozen draft or ledger chain changed
]);

/** One session's outcome → what it does to the study. `outcome.breach` names an integrity breach, if any. */
export function sessionDisposition(outcome) {
  if (outcome.breach != null) {
    if (!INTEGRITY_BREACHES.includes(outcome.breach)) throw new Error(`unknown breach ${outcome.breach}`);
    return { session: 'unknown', studyStop: outcome.breach };
  }
  return { session: outcome.status === 'unknown' ? 'unknown' : 'known', studyStop: null };
}

export { unknownSessionLimit };

/** Whole-study check after each block. Returns a stop reason or null. `plannedSessions` counts every planned session. */
export function studyStop({ breaches, unknownSessions, plannedSessions }) {
  if (breaches.length) return breaches[0];
  if (unknownCapExceeded(unknownSessions, plannedSessions)) return 'too-many-unknowns';
  return null;
}
