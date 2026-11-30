import fs from 'node:fs';
import path from 'node:path';
import { fileBytes, exists, need, parseJson, writeOnce } from './run-config.mjs';

const micros = usd => Math.round(usd * 1e6);
const usd = amount => amount / 1e6;
const money = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && Number.isSafeInteger(micros(v));
export const ledgerFile = run => path.join(run, 'ledger.jsonl');

export function readLedger(run) {
  const file = ledgerFile(run);
  if (!exists(file)) return [];
  const bytes = fileBytes(file);
  need(!bytes.length || bytes.at(-1) === 10, 'ledger has a partial line; refusing to resume');
  return bytes.toString('utf8').split('\n').slice(0, -1).map(line => parseJson(Buffer.from(line)));
}

/** A settlement carries its receipt so an interrupted write cannot leave a paid unit replayable. */
export function createLedger(maxUsd, entries = [], persist = () => {}) {
  need(money(maxUsd) && micros(maxUsd) > 0, 'a positive --max-usd is required');
  const states = new Map();
  let spent = 0;
  function apply(entry, save = false) {
    const { type, unit, usd: value } = entry;
    need(typeof unit === 'string' && unit.length > 0 && money(value), 'invalid ledger entry');
    const current = states.get(unit);
    need(type === 'reserve' ? !current && value > 0 : type === 'settle' && current && !current.settlement &&
      entry.receipt && typeof entry.receipt === 'object', `invalid ledger transition for ${unit}`);
    if (save) persist(entry);
    if (type === 'reserve') {
      states.set(unit, { reservation: entry });
      spent += micros(value);
    } else {
      current.settlement = entry;
      spent += micros(value) - micros(current.reservation.usd);
    }
  }
  for (const entry of entries) apply(entry);
  const append = entry => apply({ ...entry, at: new Date().toISOString() }, true);
  const settle = (unit, value, source, receipt) => {
    const amount = usd(micros(value)), reserve = states.get(unit).reservation.usd;
    const result = { ...receipt, chargedUsd: amount };
    append({ type: 'settle', unit, usd: amount, source, ...(amount > reserve ? { overrunUsd: usd(micros(amount - reserve)) } : {}), receipt: result });
    return result;
  };
  const fits = value => money(value) && spent + micros(value) <= micros(maxUsd);
  return {
    spent: () => usd(spent), fits,
    receipt: unit => states.get(unit)?.settlement?.receipt,
    units: () => [...states.keys()],
    history: () => [...states].map(([unit, s]) => ({ unit, reserveUsd: s.reservation.usd, receipt: s.settlement?.receipt ?? null })),
    async run({ unit, reserveUsd }, launch) {
      const current = states.get(unit);
      if (current) {
        need(current.reservation.usd === reserveUsd, `reservation drift for ${unit}`);
        if (current.settlement) return current.settlement.receipt;
        return settle(unit, reserveUsd, 'interrupted', { outcome: 'interrupted', reason: 'previous reservation not settled; not replayed', started: true, scored: false });
      }
      if (!fits(reserveUsd)) return null;
      append({ type: 'reserve', unit, usd: reserveUsd });
      const result = await launch();
      const { costUsd, started } = result;
      need(costUsd == null || money(costUsd), `invalid reported cost for ${unit}`);
      return settle(unit, started === false ? 0 : costUsd ?? reserveUsd, started === false ? 'not-started' : costUsd == null ? 'reserved' : 'reported', result);
    },
  };
}

export function openLedger(run, maxUsd) {
  const file = ledgerFile(run);
  return createLedger(maxUsd, readLedger(run), e => fs.appendFileSync(file, JSON.stringify(e) + '\n', { mode: 0o600, flush: true }));
}

export async function withRunLock(run, fn) {
  const file = path.join(run, 'run.lock');
  try { writeOnce(file, { pid: process.pid, at: new Date().toISOString() }); }
  catch (e) { if (e.code === 'EEXIST') throw new Error(`run is locked: ${file}`); throw e; }
  try { return await fn(); } finally { fs.unlinkSync(file); }
}
