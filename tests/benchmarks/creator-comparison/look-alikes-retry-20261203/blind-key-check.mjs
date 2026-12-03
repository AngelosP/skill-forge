import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { DEV_SEED, makeCase, TASK_IDS, task } from "./tasks-dev.mjs";

const CASES = 200;
const loadBlindKey = id => import(new URL(`./blind-keys/${id}.mjs`, import.meta.url).href);

export async function runBlindKeyCheck(ids = TASK_IDS, {
  loadKey = loadBlindKey,
  write = line => process.stdout.write(`${line}\n`),
} = {}) {
  let failed = false;
  for (const id of ids) {
    let t, solve;
    try {
      t = task(id);
      ({ solve } = await loadKey(id));
      if (typeof solve !== "function") throw new Error("expected an exported solve(input) function");
    } catch (error) {
      failed = true;
      write(`${id}: 0/${CASES} agreement (key unavailable: ${error.message})`);
      continue;
    }

    let agreement = 0;
    let firstDifference;
    for (let i = 0; i < CASES; i++) {
      const { fixture, outputs } = makeCase(t, `${DEV_SEED}\0blind-key\0${i}`);
      const expected = Object.fromEntries(outputs.map(o => [o.name, o.text]));
      try {
        if (isDeepStrictEqual(solve(JSON.parse(fixture)), expected)) agreement++;
        else firstDifference ??= `case ${i + 1}: files or exact text differ`;
      } catch (error) {
        firstDifference ??= `case ${i + 1}: solve threw: ${error.message}`;
      }
    }
    if (agreement !== CASES) failed = true;
    write(`${id}: ${agreement}/${CASES} agreement${firstDifference ? ` (${firstDifference})` : ""}`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ids = process.argv.slice(2);
  process.exitCode = await runBlindKeyCheck(ids.length ? ids : undefined);
}
