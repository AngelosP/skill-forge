// Shared helpers for the head-to-head task modules (tasks.mjs, tasks-hard.mjs, tasks-examples.mjs).
import { roundHalfUp, hundredths } from '../delivery/tasks.mjs';

export { roundHalfUp, hundredths };
export const json = v => JSON.stringify(v, null, 2) + '\n';
export const csv = (header, rows) => [header.join(','), ...rows.map(r => r.join(','))].join('\n') + '\n';
export const ascii = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const ceilDiv = (a, b) => Math.floor(a / b) + (a % b ? 1 : 0);
/** num/den for nonnegative integers: rounded half up, half to even, or truncated. */
export function roundWith(mode, num, den) {
  if (mode === 'truncate') return Math.floor(num / den);
  if (mode === 'half-even') {
    const q = Math.floor(num / den), twice = 2 * (num % den);
    return twice > den || (twice === den && q % 2 === 1) ? q + 1 : q;
  }
  return roundHalfUp(num, den);
}
export const MAX_ATTEMPTS = 200;
const sameOutputs = (a, b) => Object.keys(a).every(k => a[k] === b[k]);
export const wrongReadings = t => t.conventions.flatMap(c => c.wrongReadings.map(w => ({ convention: c.id, ...w })));
/** True when every wrong reading changes at least one output file for this input. */
export const everyConventionBites = (t, input) => wrongReadings(t).every(w => !sameOutputs(t.solve(input), t.solve(input, w.wrong)));
/** Wrap a builder so the returned input makes every wrong reading change some output. */
export function guarded(build, attempts = MAX_ATTEMPTS) {
  function make(r) {
    for (let i = 0; i < attempts; i++) {
      const input = build(r);
      if (everyConventionBites(this, input)) return input;
    }
    throw new Error(`${this.id}: no case found where every convention matters`);
  }
  make.build = build; // the unguarded builder, for measuring how often the guard has to retry
  return make;
}
