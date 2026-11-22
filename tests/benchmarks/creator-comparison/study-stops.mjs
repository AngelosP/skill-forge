// Which native session outcomes end a whole study, and which only make that
// one session unknown. Shared by the claude-slot.mjs transport and the runners.

// The transport ends a session with this reason when its stream guard rejects a
// frame it cannot attribute (a foreign, replayed or synthetic event). Only that
// session is unknown and unscored; the study continues.
export const UNATTRIBUTABLE = 'unattributable';
// A file request outside the scoped workspace that Claude Code did not provably
// refuse (no error result plus matching permission-denial record), or any such
// request where the transport does not track refusals. Always a stop.
export const OUTSIDE_ACCESS = 'outside-access';

// Stop once unknown sessions exceed the larger of `count` and `share` of the planned sessions.
export const UNKNOWN_SESSION_CAP = Object.freeze({ count: 2, share: 0.1 });
export const unknownSessionLimit = planned => Math.max(UNKNOWN_SESSION_CAP.count, UNKNOWN_SESSION_CAP.share * planned);
export const unknownCapExceeded = (unknown, planned) => unknown > unknownSessionLimit(planned);

const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
export function sessionObservations(native) {
  const o = native?.observations;
  return o && typeof o === 'object' ?
    { outputLimitHits: count(o.outputLimitHits), outsideRequestRefused: count(o.outsideRequestRefused) } : null;
}

/** 'stop' ends the study, 'unknown' records an unscored session, 'session' is an ordinary disposition. */
export function sessionDisposition(native) {
  const observations = sessionObservations(native);
  if (native.reason === OUTSIDE_ACCESS) {
    return { kind: 'stop', why: native.missingFact ?? 'outside access not provably refused', observations };
  }
  if (!native.started || native.cleanup?.descendantsAbsent !== true) {
    return { kind: 'stop', why: native.missingFact ?? native.reason ?? 'shutdown not proved', observations };
  }
  if (native.reason === UNATTRIBUTABLE) return { kind: 'unknown', unattributable: native.unattributable ?? null, observations };
  return { kind: 'session', observations };
}

/** Per-study tally: record() each started session; it throws once the unknown cap is exceeded. */
export function unknownSessionTally(planned) {
  let unknown = 0;
  return {
    get unknown() { return unknown; },
    record(disposition) {
      if (disposition.kind !== 'unknown') return disposition;
      unknown++;
      if (unknownCapExceeded(unknown, planned)) {
        throw Error(`${unknown} unknown sessions exceed the cap of ${unknownSessionLimit(planned)} for ${planned} planned sessions.`);
      }
      return disposition;
    },
  };
}
