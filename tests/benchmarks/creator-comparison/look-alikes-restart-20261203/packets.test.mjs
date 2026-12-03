import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { brief } from "../head-to-head/authoring.mjs";
import * as published from "../head-to-head/tasks-study.mjs";
import { buildPacket, runPackets, selectForSet } from "./packets.mjs";
import {
  CANDIDATE_COUNTS, DEV_REQUESTS_DIR, DEV_SEED, FINAL_TASK_IDS, REQUESTS_DIR, STUDY_SEED,
} from "./study.mjs";
import * as development from "./tasks-dev.mjs";
import { REPO } from "./run-config.mjs";
import { assertPrivateTree, ensurePrivateDirectory, writePrivateFile } from "./private-storage.mjs";
import { nativeGuards } from "../claude-native.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));
const packetsUrl = new URL("./packets.mjs", import.meta.url).href;
const devTask = { id: "fake-task", description: "Choose a record from several items." };
const devTasks = {
  TASK_IDS: [devTask.id],
  task: () => devTask,
  makeCase: (task, seed) => ({
    fixture: Buffer.from(JSON.stringify({ task: task.id, seed, label: "café" }) + "\n", "utf8"),
    prompt: "not a packet input",
    outputs: [{ name: "chosen.csv", text: "not a packet input" }],
  }),
};

function workspace(t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), ".packets-test-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const id = devTask.id;
  const root = path.join(scratch, "packets"), requestsDir = path.join(scratch, "collected");
  const folder = path.join(root, "dev", id);
  return {
    root, id, folder, requestsDir, studyDir: scratch,
    file: name => path.join(folder, name),
    request: suffix => path.join(requestsDir, `${id}.${suffix}`),
    async run(command, extra = {}) {
      const log = [], errors = [];
      const status = await runPackets({ command, set: "dev", ids: [id], root, requestsDir, ...extra }, {
        devTasks, studyDir: scratch, log: message => log.push(message), error: message => errors.push(message),
      });
      return { status, log, errors };
    },
  };
}

function responses() {
  const matching = Array.from({ length: CANDIDATE_COUNTS.matching }, (_, i) => `matching café ${i + 1}`);
  const lookAlikes = Array.from({ length: CANDIDATE_COUNTS.lookAlikes }, (_, i) => `different café ${i + 1}`);
  return {
    candidates: { matching, lookAlikes },
    judge: {
      matching: matching.map((text, i) => ({ text, verdict: i === 1 ? "not-in-scope" : "in-scope" })),
      lookAlikes: lookAlikes.map((text, i) => ({ text, verdict: [0, 5].includes(i) ? "same" : "different" })),
    },
  };
}

function writeResponses(ws, { candidates, judge } = responses()) {
  const bytes = {
    candidates: Buffer.from(` \n${JSON.stringify(candidates)}\n\n`, "utf8"),
    judge: Buffer.from(JSON.stringify(judge, null, 4) + "\n", "utf8"),
  };
  for (const [role, content] of Object.entries(bytes)) fs.writeFileSync(ws.file(`${role}.json`), content);
  return bytes;
}

test("final tasks equal the 32 published selections in study order", () => {
  const results = readJson(new URL("../head-to-head/study-results.json", import.meta.url));
  assert.equal(FINAL_TASK_IDS.length, 32);
  assert.deepEqual(FINAL_TASK_IDS, results.extras.tasks.map(row => row.task));
});

function packetFiles(task, fixture) {
  return {
    "brief.md": Buffer.from(brief(task), "utf8"),
    "input.json": Buffer.from(fixture, "utf8"),
    "WRITER.md": fs.readFileSync(new URL("./writer-instructions.md", import.meta.url)),
    "JUDGE.md": fs.readFileSync(new URL("./judge-instructions.md", import.meta.url)),
  };
}

function packetManifest(set, id, seed, files) {
  return {
    set, id, seed,
    sha256: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, digest(bytes)])),
  };
}

test("make writes only deterministic, byte-exact packet files and hashes", async t => {
  const ws = workspace(t);
  const expected = packetFiles(devTask, devTasks.makeCase(devTask, DEV_SEED).fixture);
  assert.equal((await ws.run("make")).status, 0);
  const names = [...Object.keys(expected), "packet.json"].sort();
  assert.deepEqual(fs.readdirSync(ws.folder).sort(), names);
  for (const [name, bytes] of Object.entries(expected)) assert.deepEqual(fs.readFileSync(ws.file(name)), bytes);
  assert.deepEqual(readJson(ws.file("packet.json")), packetManifest("dev", ws.id, DEV_SEED, expected));
  const secondRoot = path.join(ws.root, "other");
  assert.equal((await ws.run("make", { root: secondRoot })).status, 0);
  for (const name of names) {
    assert.deepEqual(fs.readFileSync(path.join(secondRoot, "dev", ws.id, name)), fs.readFileSync(ws.file(name)));
  }
});

test("final packet contains the exact published brief and the new final-seed fixture", () => {
  const task = published.task(FINAL_TASK_IDS[0]);
  const { fixture } = published.makeCase(task, STUDY_SEED);
  const expected = packetFiles(task, fixture);
  const packet = buildPacket({ set: "final", task, fixture, writer: expected["WRITER.md"], judge: expected["JUDGE.md"] });
  assert.deepEqual(packet.files, expected);
  assert.deepEqual(packet.manifest, packetManifest("final", task.id, STUDY_SEED, expected));
});

test("final packet ingest and select keep explicit request overrides and files private", async t => {
  const root = path.join(path.dirname(REPO), `.packets-private-${randomUUID()}`);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packetRoot = path.join(root, "packets"), requestsDir = path.join(root, "explicit-requests");
  const studyDir = path.join(root, "study"), id = FINAL_TASK_IDS[0];
  fs.mkdirSync(studyDir, { recursive: true });
  const run = (command, extra = {}) => runPackets({ command, set: "final", ids: [id], root: packetRoot, requestsDir, ...extra }, {
    studyDir, log: () => {}, error: message => { throw new Error(message); },
  });
  assert.equal(await run("make"), 0);
  const packetDir = path.join(packetRoot, "final", id);
  for (const [role, content] of Object.entries(responses())) {
    writePrivateFile(path.join(packetDir, `${role}.json`), JSON.stringify(content));
  }
  assert.equal(await run("ingest"), 0);
  const responseFiles = ["candidates.json", "judge.json"].map(name => path.join(requestsDir, `${id}.${name}`));
  for (const file of responseFiles) assert.ok(fs.existsSync(file));
  assert.equal(await run("select"), 0);
  const files = [...responseFiles, path.join(requestsDir, `${id}.json`)];
  assertPrivateTree(packetRoot, { recursive: true });
  assertPrivateTree(requestsDir);
  for (const file of [...files, ...fs.readdirSync(packetDir).map(name => path.join(packetDir, name))]) {
    if (process.platform === "win32") nativeGuards.requirePrivate(file);
    else assert.equal(fs.statSync(file).mode & 0o077, 0, `private mode required: ${file}`);
  }
  for (const dir of [packetRoot, packetDir, requestsDir]) {
    if (process.platform === "win32") nativeGuards.requirePrivate(dir);
    else assert.equal(fs.statSync(dir).mode & 0o077, 0, `private mode required: ${dir}`);
  }
});

test("select refuses an insecure explicit final-request override", async t => {
  if (process.platform === "win32") return t.skip("Windows ACL protection is verified by the private-create test");
  const root = path.join(path.dirname(REPO), `.packets-insecure-${randomUUID()}`);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const requestsDir = path.join(root, "insecure-requests");
  fs.mkdirSync(requestsDir, { recursive: true, mode: 0o755 });
  fs.chmodSync(requestsDir, 0o755);
  const studyDir = path.join(root, "study");
  fs.mkdirSync(studyDir);
  await assert.rejects(runPackets({ command: "select", set: "final", ids: [FINAL_TASK_IDS[0]], requestsDir }, { studyDir }),
    /private run root required/);
  assert.equal(fs.statSync(requestsDir).mode & 0o077, 0o055);
});

test("final packet refusal output never reveals an explicit request path", t => {
  const override = path.join(REPO, "private-request-path-must-not-leak");
  const sealed = fs.existsSync(fileURLToPath(new URL("./holdout.json", import.meta.url)));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./packets.mjs", import.meta.url)),
    "select", "--set", "final", "--requests", override], { cwd: REPO, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, sealed ? /the study is sealed \(holdout\.json exists\)/ : /must stay outside the git checkout/);
  assert.ok(!`${result.stdout}${result.stderr}`.includes(override));
  const unsealed = fs.mkdtempSync(path.join(os.tmpdir(), ".packets-unsealed-"));
  t.after(() => fs.rmSync(unsealed, { recursive: true, force: true }));
  const refusal = expectFinalRefusal(unsealed, "select", { requestsDir: override }, /final requests must stay outside the git checkout/);
  assert.ok(!`${refusal.stdout}${refusal.stderr}`.includes(override));
});

test("make refuses to overwrite a packet with either response", async t => {
  const ws = workspace(t);
  assert.equal((await ws.run("make")).status, 0);
  fs.writeFileSync(ws.file("WRITER.md"), "not overwritten\n", "utf8");
  for (const role of ["candidates", "judge"]) {
    const response = ws.file(`${role}.json`);
    fs.writeFileSync(response, "{}\n", "utf8");
    const result = await ws.run("make");
    assert.equal(result.status, 1);
    assert.match(result.errors[0], new RegExp(`cannot overwrite packet containing ${role}\\.json`));
    assert.equal(fs.readFileSync(ws.file("WRITER.md"), "utf8"), "not overwritten\n");
    assert.equal(fs.readFileSync(response, "utf8"), "{}\n");
    fs.unlinkSync(response);
  }
});

test("ingest refuses changed inputs, even if packet.json was updated to match", async t => {
  const ws = workspace(t);
  assert.equal((await ws.run("make")).status, 0);
  writeResponses(ws);
  const changed = Buffer.from('{"oldFixture":true}\n', "utf8");
  fs.writeFileSync(ws.file("input.json"), changed);
  const changedInput = await ws.run("ingest");
  assert.equal(changedInput.status, 1);
  assert.match(changedInput.errors[0], /stale packet: input\.json does not match/);
  const manifest = readJson(ws.file("packet.json"));
  manifest.sha256["input.json"] = digest(changed);
  fs.writeFileSync(ws.file("packet.json"), JSON.stringify(manifest) + "\n", "utf8");
  const changedManifest = await ws.run("ingest");
  assert.equal(changedManifest.status, 1);
  assert.match(changedManifest.errors[0], /stale packet: packet\.json does not match/);
  assert.equal(fs.existsSync(ws.requestsDir), false);
});

test("ingest validates candidate counts and exact, allowed judge verdicts before copying", async t => {
  const ws = workspace(t);
  assert.equal((await ws.run("make")).status, 0);
  const cases = [
    [r => r.candidates.matching.pop(), /expected 10 candidates/],
    [r => { r.judge.matching[0].text += " "; }, /judged text does not match/],
    [r => { r.judge.lookAlikes[0].verdict = "in-scope"; }, /verdict must be one of different, same/],
  ];
  for (const [change, want] of cases) {
    const r = responses();
    change(r);
    writeResponses(ws, r);
    const result = await ws.run("ingest");
    assert.equal(result.status, 1);
    assert.match(result.errors[0], want);
    assert.equal(fs.existsSync(ws.requestsDir), false);
  }
});

test("dev fills with five accepted matches and ingest preserves response bytes", async t => {
  const ws = workspace(t);
  assert.equal((await ws.run("make")).status, 0);
  const r = responses();
  for (const row of r.judge.matching.slice(6)) row.verdict = "not-in-scope";
  for (const row of r.judge.lookAlikes.slice(10)) row.verdict = "same";
  const bytes = writeResponses(ws, r);
  assert.equal((await ws.run("ingest")).status, 0);
  for (const [role, content] of Object.entries(bytes)) assert.deepEqual(fs.readFileSync(ws.request(`${role}.json`)), content);
  assert.equal((await ws.run("select")).status, 0);
  const expected = {
    positives: [1, 3, 4, 5].map(i => `matching café ${i}`),
    nearMisses: [2, 3, 4, 5, 7, 8, 9, 10].map(i => `different café ${i}`),
  };
  assert.equal(fs.readFileSync(ws.request("json"), "utf8"), JSON.stringify(expected, null, 2) + "\n");
});

test("final selection keeps the first 8 and 12 accepted in writer order", () => {
  const final = selectForSet("final", responses());
  assert.equal(final.filled, true);
  assert.deepEqual(final.positives, [1, 3, 4, 5, 6, 7, 8, 9].map(i => `matching café ${i}`));
  assert.deepEqual(final.nearMisses, [2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14].map(i => `different café ${i}`));
});

test("select removes a previous selection when the verdicts no longer fill it", async t => {
  const ws = workspace(t);
  assert.equal((await ws.run("make")).status, 0);
  writeResponses(ws);
  assert.equal((await ws.run("ingest")).status, 0);
  assert.equal((await ws.run("select")).status, 0);
  assert.ok(fs.existsSync(ws.request("json")));
  const result = responses();
  for (const row of result.judge.matching.slice(2)) row.verdict = "not-in-scope";
  fs.writeFileSync(ws.request("judge.json"), JSON.stringify(result.judge), "utf8");
  const short = await ws.run("select");
  assert.equal(short.status, 0);
  assert.match(short.log[0], /NOT FILLED \(only 1 matching in scope\)/);
  assert.equal(fs.existsSync(ws.request("json")), false);
});

test("re-ingest clears a previous selection and invalid re-selection cannot leave it behind", async t => {
  const ws = workspace(t);
  assert.equal((await ws.run("make")).status, 0);
  writeResponses(ws);
  assert.equal((await ws.run("ingest")).status, 0);
  assert.equal((await ws.run("select")).status, 0);
  const previous = fs.readFileSync(ws.request("json"));

  const r = responses();
  r.candidates.lookAlikes[0] = "Can you format CHOSEN.CSV for me?";
  r.judge.lookAlikes[0].text = r.candidates.lookAlikes[0];
  writeResponses(ws, r);
  assert.equal((await ws.run("ingest")).status, 0);
  assert.equal(fs.existsSync(ws.request("json")), false);

  fs.writeFileSync(ws.request("json"), previous);
  const result = await ws.run("select");
  assert.equal(result.status, 1);
  assert.match(result.errors[0], /look-alike names the output file chosen\.csv/);
  assert.equal(fs.existsSync(ws.request("json")), false);
});

test("sealed studies refuse ingest and select for both sets without changing request files", async t => {
  const ws = workspace(t);
  assert.equal((await ws.run("make")).status, 0);
  writeResponses(ws);
  assert.equal((await ws.run("ingest")).status, 0);
  assert.equal((await ws.run("select")).status, 0);
  const snapshot = () => fs.readdirSync(ws.requestsDir).sort()
    .map(name => [name, fs.readFileSync(path.join(ws.requestsDir, name))]);
  const before = snapshot();
  assert.ok(before.some(([name]) => name === `${ws.id}.json`));
  fs.writeFileSync(path.join(ws.studyDir, "holdout.json"), "{}\n", "utf8");

  for (const [set, id] of [["dev", ws.id], ["final", FINAL_TASK_IDS[0]]]) {
    for (const command of ["ingest", "select"]) {
      await assert.rejects(ws.run(command, { set, ids: [id] }), {
        message: `cannot ${command}: the study is sealed (holdout.json exists)`,
      });
    }
  }
  assert.deepEqual(snapshot(), before);
});

test("every stored dev selection re-derives byte-for-byte from its writer and judge records", () => {
  assert.equal(development.TASK_IDS.length, 8);
  for (const id of development.TASK_IDS) {
    const file = suffix => path.join(DEV_REQUESTS_DIR, `${id}.${suffix}`);
    const { outputs } = development.makeCase(development.task(id), DEV_SEED);
    const { filled, positives, nearMisses, reason } = selectForSet("dev", {
      candidates: readJson(file("candidates.json")),
      judge: readJson(file("judge.json")),
      outputNames: outputs.map(output => output.name),
    });
    assert.ok(filled, `${id}: ${reason}`);
    const selected = Buffer.from(JSON.stringify({ positives, nearMisses }, null, 2) + "\n", "utf8");
    assert.deepEqual(selected, fs.readFileSync(file("json")), `${id}: selected bytes differ`);
  }
});

test("ingest and select refuse response JSON over one MiB", async t => {
  const ws = workspace(t);
  assert.equal((await ws.run("make")).status, 0);
  const bytes = writeResponses(ws);
  const exact = Buffer.concat([bytes.candidates, Buffer.alloc(1024 * 1024 - bytes.candidates.length, 32)]);
  fs.writeFileSync(ws.file("candidates.json"), exact);
  assert.equal((await ws.run("ingest")).status, 0);
  assert.equal((await ws.run("select")).status, 0);
  fs.appendFileSync(ws.file("candidates.json"), " ", "utf8");
  const ingest = await ws.run("ingest");
  assert.equal(ingest.status, 1);
  assert.match(ingest.errors[0], /response JSON exceeds 1 MiB/);
  assert.equal(fs.existsSync(ws.request("json")), false);
  fs.appendFileSync(ws.request("judge.json"), Buffer.alloc(1024 * 1024, 32));
  const select = await ws.run("select");
  assert.equal(select.status, 1);
  assert.match(select.errors[0], /response JSON exceeds 1 MiB/);
  assert.equal(fs.existsSync(ws.request("json")), false);
});

function rejectionPaths(t) {
  const checkedOut = path.join(REQUESTS_DIR, `.packets-refusal-${randomUUID()}`);
  const outside = path.join(os.tmpdir(), `.packets-refusal-${randomUUID()}`);
  t.after(() => fs.rmSync(checkedOut, { recursive: true, force: true }));
  return { checkedOut, outside };
}

function expectFinalRefusal(studyDir, command, options, reason, env = process.env) {
  const script = `
    import { runPackets } from ${JSON.stringify(packetsUrl)};
    try {
      const [studyDir, options] = process.argv.slice(1);
      process.exitCode = await runPackets(JSON.parse(options), { studyDir });
    } catch (e) {
      console.error(e.message);
      process.exitCode = 1;
    }
  `;
  const call = JSON.stringify({ command, set: "final", ids: [FINAL_TASK_IDS[0]], ...options });
  const args = ["--input-type=module", "--eval", script, "--", studyDir, call];
  const result = spawnSync(process.execPath, args, { encoding: "utf8", env });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, reason);
  return result;
}

test("ingest and select refuse final request directories under the checkout", t => {
  const { checkedOut, outside } = rejectionPaths(t);
  for (const destination of [`${checkedOut}${path.sep}..${path.sep}${path.basename(checkedOut)}`, path.toNamespacedPath(checkedOut)]) {
    const reason = /final requests must stay outside the git checkout/;
    expectFinalRefusal(checkedOut, "ingest", { requestsDir: destination, root: outside }, reason);
    expectFinalRefusal(checkedOut, "select", { requestsDir: destination }, reason);
  }
  assert.equal(fs.existsSync(checkedOut), false);
});

test("make and ingest refuse explicit and default final packet roots under the checkout", t => {
  const { checkedOut, outside } = rejectionPaths(t);
  const reason = /final packet root must stay outside the git checkout/;
  for (const root of [checkedOut, path.toNamespacedPath(checkedOut)]) {
    expectFinalRefusal(checkedOut, "make", { root }, reason);
    expectFinalRefusal(checkedOut, "ingest", { root, requestsDir: outside }, reason);
  }
  const env = { ...process.env, LOCALAPPDATA: checkedOut };
  expectFinalRefusal(checkedOut, "make", {}, reason, env);
  expectFinalRefusal(checkedOut, "ingest", { requestsDir: outside }, reason, env);
  assert.equal(fs.existsSync(checkedOut), false);
});
