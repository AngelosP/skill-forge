import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { brief } from "../head-to-head/authoring.mjs";
import { selectRequests } from "../head-to-head/requests-select.mjs";
import {
  COUNTS, DEFAULT_PACKET_ROOT, DEV_SEED, FINAL_TASK_IDS, REQUESTS_DIRS, STUDY_SEED,
} from "./study.mjs";

const ROOT_FLAGS = { make: "--out", ingest: "--from", select: null };
const SEEDS = { final: STUDY_SEED, dev: DEV_SEED };
const RESPONSES = ["candidates", "judge"];
const MAX_RESPONSE_BYTES = 1024 * 1024;
const CHECKOUT = fileURLToPath(new URL("../../../../", import.meta.url));
const STUDY_DIR = fileURLToPath(new URL(".", import.meta.url));
const USAGE = [
  "Usage: node packets.mjs make --set final|dev [--out DIR] [ids...]",
  "       node packets.mjs ingest --set final|dev [--from DIR] [--requests DIR] [ids...]",
  "       node packets.mjs select --set final|dev [--requests DIR] [ids...]",
  "Without IDs, process every task in the set.",
  "Packet root defaults to %LOCALAPPDATA%\\look-alikes-packets; dev requests to requests\\dev beside this script.",
  "Final requests default to %LOCALAPPDATA%\\look-alikes\\final-requests.",
  "Both the final packet root and the final requests directory must stay outside the checkout.",
  "Ingest and select are disabled once holdout.json exists.",
].join("\n");
const json = value => JSON.stringify(value, null, 2) + "\n";
const selectionFile = (dir, id) => path.join(dir, `${id}.json`);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const decoder = new TextDecoder("utf-8", { fatal: true });

export function buildPacket({ set, task, fixture, writer, judge }) {
  const files = {
    "brief.md": Buffer.from(brief(task), "utf8"),
    "input.json": Buffer.from(fixture, "utf8"),
    "WRITER.md": Buffer.from(writer, "utf8"),
    "JUDGE.md": Buffer.from(judge, "utf8"),
  };
  const hashes = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)]));
  return { files, manifest: { set, id: task.id, seed: SEEDS[set], sha256: hashes } };
}

export function verifyPacket(expected, actual) {
  if (!isDeepStrictEqual(actual.manifest, expected.manifest)) {
    throw new Error("stale packet: packet.json does not match the current task, seed or file hashes");
  }
  for (const [name, hash] of Object.entries(expected.manifest.sha256)) {
    if (!actual.files[name] || sha256(actual.files[name]) !== hash) {
      throw new Error(`stale packet: ${name} does not match its hash`);
    }
  }
}

export function selectForSet(set, input) {
  const selected = selectRequests(input);
  const { positives, nearMisses } = COUNTS[set];
  const short = [];
  if (selected.positives.length < positives) {
    short.push(`only ${selected.positives.length} matching in scope`);
  }
  if (selected.nearMisses.length < nearMisses) {
    short.push(`only ${selected.nearMisses.length} look-alikes clearly different`);
  }
  return {
    ...selected,
    filled: short.length === 0,
    reason: short.join("; ") || null,
    positives: selected.positives.slice(0, positives),
    nearMisses: selected.nearMisses.slice(0, nearMisses),
  };
}

function readFile(file, limit) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error(`not a regular file: ${file}`);
  if (limit === undefined) return fs.readFileSync(file);
  const tooLarge = () => new Error(`response JSON exceeds 1 MiB: ${file}`);
  if (stat.size > limit) throw tooLarge();
  const fd = fs.openSync(file, "r");
  try {
    // Read one extra byte to detect growth without allowing an unbounded read.
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = fs.readSync(fd, bytes, used, bytes.length - used, null);
      if (!count) break;
      used += count;
    }
    if (used > limit) throw tooLarge();
    if (used !== stat.size) throw new Error(`response JSON changed size while reading: ${file}`);
    return bytes.subarray(0, used);
  } finally {
    fs.closeSync(fd);
  }
}

function parseJson(bytes, file) {
  try { return JSON.parse(decoder.decode(bytes)); }
  catch { throw new Error(`invalid UTF-8 JSON: ${file}`); }
}

function writeFile(file, bytes) {
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink > 1)) {
    throw new Error(`cannot overwrite a linked or non-regular file: ${file}`);
  }
  fs.writeFileSync(file, bytes, "utf8");
}

function makePacket(dir, { files, manifest }) {
  const existing = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (existing && !existing.isDirectory()) throw new Error(`not a packet directory: ${dir}`);
  if (existing) {
    const names = fs.readdirSync(dir);
    const response = names.find(name => RESPONSES.some(role => name.toLowerCase() === `${role}.json`));
    if (response) throw new Error(`cannot overwrite packet containing ${response}: ${dir}`);
    const extra = names.find(name => name !== "packet.json" && !Object.hasOwn(files, name));
    if (extra) throw new Error(`unexpected packet entry ${extra}: ${dir}`);
  } else {
    fs.mkdirSync(dir, { recursive: true });
  }
  for (const [name, bytes] of Object.entries(files)) writeFile(path.join(dir, name), bytes);
  writeFile(path.join(dir, "packet.json"), json(manifest));
}

function readResponses(dir, prefix = "") {
  const bytes = {}, parsed = {};
  for (const role of RESPONSES) {
    const file = path.join(dir, `${prefix}${role}.json`);
    bytes[role] = readFile(file, MAX_RESPONSE_BYTES);
    parsed[role] = parseJson(bytes[role], file);
  }
  return { bytes, parsed };
}

function ingestPacket(dir, expected, requests, id) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`not a packet directory: ${dir}`);
  const manifestFile = path.join(dir, "packet.json");
  const manifest = parseJson(readFile(manifestFile), manifestFile);
  const files = Object.fromEntries(Object.keys(expected.files).map(name => [name, readFile(path.join(dir, name))]));
  verifyPacket(expected, { manifest, files });
  const { bytes, parsed } = readResponses(dir);
  selectRequests(parsed); // Check shapes and verdicts even when there are not enough accepted candidates.
  fs.mkdirSync(requests, { recursive: true });
  for (const role of RESPONSES) writeFile(path.join(requests, `${id}.${role}.json`), bytes[role]);
}

function selectPacket(requests, id, set, outputs) {
  const { parsed } = readResponses(requests, `${id}.`);
  const { filled, positives, nearMisses, reason } = selectForSet(set, {
    ...parsed,
    outputNames: outputs.map(output => output.name),
  });
  if (!filled) return `NOT FILLED (${reason})`;
  writeFile(selectionFile(requests, id), json({ positives, nearMisses }));
  return `selected ${positives.length} + ${nearMisses.length}`;
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function realPathAllowMissing(dir) {
  if (fs.lstatSync(dir, { throwIfNoEntry: false })) return fs.realpathSync.native(dir);
  const parent = path.dirname(dir);
  if (parent === dir) throw new Error(`cannot resolve directory: ${dir}`);
  return path.join(realPathAllowMissing(parent), path.basename(dir));
}

function outsideCheckout(dir, label) {
  const checkout = fs.realpathSync.native(CHECKOUT);
  const rejectInside = candidate => {
    if (inside(CHECKOUT, candidate) || inside(checkout, candidate)) {
      throw new Error(`${label} must stay outside the git checkout: ${candidate}`);
    }
  };
  const absolute = path.resolve(dir);
  rejectInside(absolute);
  const resolved = realPathAllowMissing(absolute);
  rejectInside(resolved);
  return resolved;
}

export async function runPackets({ command, set, ids = [], root = DEFAULT_PACKET_ROOT, requestsDir }, {
  devTasks, studyDir = STUDY_DIR, log = console.log, error = console.error,
} = {}) {
  if (!Object.hasOwn(ROOT_FLAGS, command) || !Object.hasOwn(SEEDS, set)) throw new Error(USAGE);
  if (command !== "make" && fs.lstatSync(path.join(studyDir, "holdout.json"), { throwIfNoEntry: false })) {
    throw new Error(`cannot ${command}: the study is sealed (holdout.json exists)`);
  }
  if (ROOT_FLAGS[command] && !root) {
    throw new Error(`${ROOT_FLAGS[command]} is required when LOCALAPPDATA is not set`);
  }
  const packetRoot = ROOT_FLAGS[command] && set === "final"
    ? outsideCheckout(root, "final packet root") : root;
  const destination = requestsDir ?? REQUESTS_DIRS[set];
  const requests = command !== "make" && set === "final"
    ? outsideCheckout(destination, "final requests") : destination;
  const tasks = set === "final" ? await import("../head-to-head/tasks-study.mjs")
    : devTasks ?? await import("./tasks-dev.mjs");
  const knownIds = set === "final" ? FINAL_TASK_IDS : tasks.TASK_IDS;
  const taskIds = ids.length ? ids : knownIds;
  for (const id of taskIds) {
    if (!knownIds.includes(id)) throw new Error(`unknown ${set} task: ${id}`);
  }
  const instructions = command === "select" ? null : {
    writer: fs.readFileSync(new URL("./writer-instructions.md", import.meta.url)),
    judge: fs.readFileSync(new URL("./judge-instructions.md", import.meta.url)),
  };
  let status = 0;
  for (const id of taskIds) {
    try {
      const dir = command === "select" ? null : path.join(packetRoot, set, id);
      if (dir && set === "final") outsideCheckout(dir, "final packet directory");
      if (command !== "make") fs.rmSync(selectionFile(requests, id), { force: true });
      const task = tasks.task(id);
      const { fixture, outputs } = tasks.makeCase(task, SEEDS[set]);
      if (command === "select") {
        log(`${id}: ${selectPacket(requests, id, set, outputs)}`);
      } else {
        const packet = buildPacket({ set, task, fixture, ...instructions });
        if (command === "make") {
          makePacket(dir, packet);
          log(`${id}: prepared ${dir}`);
        } else {
          ingestPacket(dir, packet, requests, id);
          log(`${id}: ingested writer and judge records`);
        }
      }
    } catch (e) {
      status = 1;
      error(`${id}: ERROR ${e.message}`);
    }
  }
  return status;
}

function parseArgs([command, ...args]) {
  if (!Object.hasOwn(ROOT_FLAGS, command)) throw new Error(USAGE);
  const options = { command, ids: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) {
      options.ids.push(arg);
      continue;
    }
    const key = arg === "--set" ? "set"
      : arg === ROOT_FLAGS[command] ? "root"
      : arg === "--requests" && command !== "make" ? "requestsDir" : null;
    if (!key) throw new Error(`unknown option: ${arg}`);
    const value = args[++i];
    if (Object.hasOwn(options, key) || !value || value.startsWith("--")) {
      throw new Error(`${arg} must be supplied at most once with a value`);
    }
    options[key] = value;
  }
  if (!Object.hasOwn(SEEDS, options.set)) throw new Error("--set must be final or dev");
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === "--help") console.log(USAGE);
    else process.exitCode = await runPackets(parseArgs(args));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
