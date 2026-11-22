import { offline } from './claude-slot.mjs';

// Names-only detail for frames the stream guard rejects. claude-slot.mjs records
// flagDiagnostics on a session it marks unattributable; the probe uses
// observeWithFlagDetail. Acceptance and rejection stay entirely in trace().
// Records hold only names from the fixed lists below, never values or content.
export const FRAME_FLAGS = Object.freeze(['isSynthetic', 'is_synthetic', 'synthetic', 'isReplay', 'is_replay', 'isSidechain',
  'isMeta', 'is_meta', 'replayed', 'local_command_run', 'local_command_source', 'local_command_outcome', 'context_usage']);
const GUARDS = new Map([
  ['foreign, replayed or synthetic study event', 'frame'],
  ['linked or synthetic message', 'message'],
]);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const read = (o, k) => { try { return o[k]; } catch { return undefined; } };
const present = o => FRAME_FLAGS.filter(k => Object.hasOwn(o, k));
// Same test as the guard's cleanFrame: a flag counts unless null, undefined or false.
const set = (o, k) => { try { return o[k] != null && o[k] !== false; } catch { return true; } };

/**
 * failedChecks lists which conditions of the guard's first check are false for
 * this frame: 'session-id', 'flags', 'error'. It ignores the two exemptions for
 * exact synthetic frames (a skill supplement directly after a successful Skill
 * result, the output-limit recovery prompt directly after an assistant frame),
 * which the guard accepts, so they never reach these diagnostics. messageFlag* describe frame.message, which the
 * later 'linked or synthetic message' check tests the same way.
 */
export function flagDiagnostics(frame, sid) {
  const m = object(frame) ? frame : {}, message = read(m, 'message'), msg = object(message) ? message : {};
  const flagFields = present(m), setFlagFields = flagFields.filter(k => set(m, k)), failedChecks = [];
  if (read(m, 'session_id') !== sid) failedChecks.push('session-id');
  if (setFlagFields.length) failedChecks.push('flags');
  if (read(m, 'error')) failedChecks.push('error');
  const messageFlagFields = present(msg);
  return { failedChecks, flagFields, setFlagFields, messageFlagFields,
    messageSetFlagFields: messageFlagFields.filter(k => set(msg, k)) };
}

/** offline.observeStudyFrame, then the same rejectedFrame record gains guard and flag names. */
export function observeWithFlagDetail(t, m, report, sid) {
  try { return offline.observeStudyFrame(t, m, report); }
  catch (e) {
    if (object(report.rejectedFrame)) {
      Object.assign(report.rejectedFrame, { guard: GUARDS.get(e?.message) ?? 'other', ...flagDiagnostics(m, sid) });
    }
    throw e;
  }
}
