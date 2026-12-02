import assert from "node:assert/strict";
import { test } from "node:test";
import { runBlindKeyCheck } from "./blind-key-check.mjs";

const id = "loom-warp-check";
const fakeKey = ({ lowOp = "<", highOp = ">", eol = "\n" } = {}) => import(`data:text/javascript,${encodeURIComponent(`
  export function solve(input) {
    const rows = ["beam,reason"];
    for (const card of input.beams) {
      const edges = [card.left, card.right];
      let label;
      if (card.frayed) label = "frayed";
      else if (edges.includes(null)) label = "unread";
      else if (edges.some(n => n ${lowOp} input.lower)) label = "slack";
      else if (edges.some(n => n ${highOp} input.upper)) label = "tight";
      if (label) rows.push([card.beam, label].join(","));
    }
    return { "warp-holds.csv": [...rows, ""].join(${JSON.stringify(eol)}) };
  }
`)}`);

async function check(loadKey, taskId = id) {
  const lines = [];
  const code = await runBlindKeyCheck([taskId], { loadKey, write: line => lines.push(line) });
  return { code, lines };
}

test("an independent, agreeing key passes all 200 cases", async () => {
  const result = await check(async name => {
    assert.equal(name, id);
    return fakeKey();
  });
  assert.deepEqual(result, { code: 0, lines: [`${id}: 200/200 agreement`] });
});

test("a key that treats the tension limits as holds disagrees on all 200 cases", async () => {
  const result = await check(() => fakeKey({ lowOp: "<=", highOp: ">=" }));
  assert.deepEqual(result, {
    code: 1,
    lines: [`${id}: 0/200 agreement (case 1: files or exact text differ)`],
  });
});

test("a key with different line endings fails exact agreement", async () => {
  const result = await check(() => fakeKey({ eol: "\r\n" }));
  assert.equal(result.code, 1);
  assert.match(result.lines[0], /0\/200 agreement/);
});

test("an unavailable key is reported and fails", async () => {
  const result = await check(async () => { throw new Error("missing fake key"); });
  assert.deepEqual(result, { code: 1, lines: [`${id}: 0/200 agreement (key unavailable: missing fake key)`] });
});

test("the loader is never called for an unrecognized task id", async () => {
  let loaded = false;
  const result = await check(() => { loaded = true; }, "unknown-task");
  assert.equal(loaded, false);
  assert.equal(result.code, 1);
  assert.match(result.lines[0], /unknown dev task unknown-task/);
});

test("all eight committed blind keys agree on every seeded case", async () => {
  const lines = [];
  const code = await runBlindKeyCheck(undefined, { write: line => lines.push(line) });
  assert.equal(code, 0, lines.join("\n"));
  assert.equal(lines.length, 8);
  for (const line of lines) assert.match(line, /: 200\/200 agreement$/);
});
