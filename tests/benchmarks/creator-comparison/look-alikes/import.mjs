// Offline import of the archived head-to-head drafts. The published seal predates all drafting.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal, parseArgs } from "node:util";
import { brief, CREATORS, frontmatter, wrapped } from "../head-to-head/authoring.mjs";
import { FAILED } from "../head-to-head/operator-analysis.mjs";
import { STUDY } from "../head-to-head/operator-config.mjs";
import { TASKS } from "../head-to-head/tasks-study.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLISHED_RESULTS = path.join(HERE, "..", "head-to-head", "study-results.json");
// head-to-head/RESULTS.md, “Record”; never trust the archive to provide its own pin.
const MANIFEST_SHA256 = "a14b111187578035d25c2c6cb5cd926bc85c04595676b902eec6e7f5ce771fff";
const DRAFT_NUMBERS = Array.from({ length: STUDY.drafts }, (_, i) => i + 1);
const SLOTS = CREATORS.flatMap((creator) =>
  DRAFT_NUMBERS.map((draft) => ({
    creator,
    draft,
    label: `${creator}-${draft}`,
  })),
);
const OUTCOMES = ["frozen", ...FAILED];
const SNAPSHOT = "candidate.snapshot";
const MARKERS = ["run.lock", "lock.json", "claim.json", SNAPSHOT];
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const digest = (files) => sha(files.map((f) => `${f.path}\0${f.sha256}\n`).join(""));
const text = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const sorted = (items) => [...items].sort();
const stat = (file) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const relative = (root, file) => path.relative(root, file).split(path.sep).join("/");
const under = (root, rel) => path.join(root, ...rel.split("/"));
const inside = (parent, child) => {
  const rel = relative(parent, child);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith("../");
};

function need(condition, message) {
  if (!condition) throw new Error(message);
}

function safePart(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    !/[\\/:*?"<>|\p{Cc}]|[ .]$/u.test(name) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\.|$)/i.test(name)
  );
}

function directory(dir) {
  need(stat(dir)?.isDirectory(), `Missing or unsafe directory (symlink/junction): ${dir}`);
  return dir;
}

function absoluteDirectory(dir) {
  need(typeof dir === "string" && dir, "A directory path is required");
  need(!dir.split(/[\\/]/).includes(".."), `Path escape: ${dir}`);
  const absolute = path.resolve(dir),
    { root } = path.parse(absolute);
  need(process.platform !== "win32" || /^[a-z]:\\$/i.test(root), `Expected a local drive: ${dir}`);
  let current = directory(root);
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    need(safePart(part), `Unsafe directory name: ${part}`);
    current = directory(path.join(current, part));
  }
  return current;
}

// Node lstat sees symlinks and junctions but not every Windows reparse tag. Inspect attributes
// before reading payloads; a single native scan avoids a PowerShell start for every file.
const WINDOWS_SCAN = `
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
try {
  $root = [IO.DirectoryInfo]::new($env:SKILLFORGE_SCAN_ROOT)
  for ($dir = $root; $dir; $dir = $dir.Parent) {
    if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw ('Refusing reparse point: ' + $dir.FullName)
    }
  }
  if ($env:SKILLFORGE_SCAN_SHALLOW -eq '1') { return }
  $pending = New-Object 'System.Collections.Generic.Stack[System.IO.DirectoryInfo]'
  $pending.Push($root)
  while ($pending.Count) {
    foreach ($entry in $pending.Pop().EnumerateFileSystemInfos()) {
      if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw ('Refusing reparse point: ' + $entry.FullName)
      }
      if ($env:SKILLFORGE_SCAN_MARKERS -eq '1' -and
          $entry.Name -in 'run.lock', 'lock.json', 'claim.json', 'candidate.snapshot') {
        [Console]::WriteLine($entry.FullName)
      }
      if ($entry -is [IO.DirectoryInfo]) { $pending.Push($entry) }
    }
  }
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`;

function scanTree(root, { markers = false, shallow = false } = {}) {
  if (process.platform === "win32") {
    const windows = process.env.SystemRoot ?? "C:\\Windows";
    const system = path.join(windows, "System32");
    const shell = path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
    const flags = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCAN];
    const run = spawnSync(shell, flags, {
      cwd: system,
      encoding: "utf8",
      windowsHide: true,
      timeout: 120_000,
      env: {
        SystemRoot: windows,
        WINDIR: windows,
        SKILLFORGE_SCAN_ROOT: root,
        SKILLFORGE_SCAN_MARKERS: markers ? "1" : "0",
        SKILLFORGE_SCAN_SHALLOW: shallow ? "1" : "0",
      },
    });
    need(
      run.status === 0,
      `Cannot verify Windows tree: ${run.error ?? (run.stderr?.trim() || root)}`,
    );
    return new Set(
      run.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((file) => relative(root, file)),
    );
  }
  const found = new Set(),
    pending = shallow ? [] : [root];
  while (pending.length) {
    const dir = pending.pop();
    for (const name of names(dir)) {
      const file = path.join(dir, name),
        info = stat(file);
      need(info?.isDirectory() || info?.isFile(), `Refusing symlink or special file: ${file}`);
      if (info.isDirectory()) pending.push(file);
      if (markers && MARKERS.includes(name.toLowerCase())) found.add(relative(root, file));
    }
  }
  return found;
}

function names(dir) {
  const found = fs.readdirSync(directory(dir)).sort();
  need(
    found.every(safePart) && new Set(found.map((s) => s.toLowerCase())).size === found.length,
    `Unsafe or ambiguous entries: ${dir}`,
  );
  return found;
}

function expectSet(actual, expected, context) {
  need(Array.isArray(actual) && Array.isArray(expected), `Missing ${context}`);
  if (equal(sorted(actual), sorted(expected))) return;
  const extras = actual.filter((n) => !expected.includes(n));
  const missing = expected.filter((n) => !actual.includes(n));
  throw new Error(
    `${context} differs (extra: ${extras.join(", ") || "none"}; ` +
      `missing: ${missing.join(", ") || "none"}; ${actual.length} found, ${expected.length} expected)`,
  );
}

function exact(dir, expected, context = `File inventory at ${dir}`) {
  expectSet(names(dir), expected, context);
}

function bytes(file) {
  const before = stat(file);
  need(
    before?.isFile() && before.nlink === 1n && before.size <= 32n * 1024n * 1024n,
    `Missing or unsafe regular file: ${file}`,
  );
  const stable = (after) =>
    after?.isFile() &&
    ["ino", "dev", "nlink", "size", "mtimeNs", "ctimeNs"].every((k) => after[k] === before[k]);
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  try {
    need(stable(fs.fstatSync(fd, { bigint: true })), `File changed before reading: ${file}`);
    const data = fs.readFileSync(fd);
    need(
      BigInt(data.length) === before.size &&
        stable(fs.fstatSync(fd, { bigint: true })) &&
        stable(stat(file)),
      `File changed: ${file}`,
    );
    return data;
  } finally {
    fs.closeSync(fd);
  }
}

function json(file) {
  try {
    return JSON.parse(text(bytes(file)));
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${error.message}`);
  }
}

const jsonLines = (file) => text(bytes(file)).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);

function fileSpecs(files) {
  need(Array.isArray(files) && files.length > 0, "Frozen draft has no file inventory");
  const clean = files.map((f) => {
    need(
      typeof f?.path === "string" && f.path.split("/").every(safePart),
      `Unsafe file path (absolute or escape): ${f?.path}`,
    );
    need(
      hex(f.sha256) && Number.isSafeInteger(f.bytes) && f.bytes >= 0,
      `Invalid hash or byte count: ${f.path}`,
    );
    return { path: f.path, sha256: f.sha256, bytes: f.bytes };
  });
  const paths = clean.map((f) => f.path);
  need(new Set(paths.map((p) => p.toLowerCase())).size === paths.length, "Duplicate file paths");
  need(equal(paths, sorted(paths)), "Noncanonical order in file inventory");
  return clean;
}

function readTree(root, files, candidateDigest) {
  need(
    hex(candidateDigest) && digest(files) === candidateDigest,
    `Candidate digest mismatch: ${root}`,
  );
  const dirs = new Map();
  for (const f of files) {
    let dir = root;
    for (const name of f.path.split("/")) {
      if (!dirs.has(dir)) dirs.set(dir, new Set());
      dirs.get(dir).add(name);
      dir = path.join(dir, name);
    }
  }
  for (const [dir, names] of dirs) exact(dir, [...names]);
  return files.map((f) => {
    const data = bytes(under(root, f.path));
    need(
      data.length === f.bytes && sha(data) === f.sha256,
      `File hash or byte count mismatch: ${f.path} in ${root}`,
    );
    return data;
  });
}

function index(rows, labels, key, context) {
  need(Array.isArray(rows), `Missing ${context}`);
  const keys = rows.map(key);
  expectSet(keys, labels, context);
  return new Map(rows.map((row, i) => [keys[i], row]));
}

function doneRun(root, custody) {
  function unlocked() {
    need(!stat(path.join(root, "run.lock")), "Archive run is locked (run.lock)");
    need(!stat(path.join(root, "stop.json")), "Archive run stopped (stop.json)");
  }
  unlocked();
  const runs = new Map(),
    phases = new Set();
  let active = null;
  for (const r of jsonLines(path.join(root, "runs.jsonl"))) {
    if (r.event === "start") {
      need(r.id && !runs.has(r.id) && active === null, "Duplicate or overlapping archive runs");
      active = r;
    } else {
      need(
        active &&
          r.event === "end" &&
          r.id === active.id &&
          r.phase === active.phase &&
          r.outcome === "done",
        "Archive run log has an incomplete run",
      );
      runs.set(r.id, r.phase);
      phases.add(r.phase);
      active = null;
    }
  }
  need(
    active === null &&
      phases.has("screen") &&
      (phases.has("run-all") ||
        ["draft", "correct", "trigger"].every((phase) => phases.has(phase))),
    "Archive run is not complete",
  );

  const ledger = new Map();
  for (const e of jsonLines(path.join(root, "ledger.jsonl"))) {
    need(
      typeof e.unit === "string" &&
        Number.isFinite(e.usd) &&
        e.usd >= 0 &&
        (e.type === "reserve"
          ? !ledger.has(e.unit)
          : e.type === "settle" && ledger.get(e.unit) === "reserve"),
      `Invalid archive ledger entry: ${e.unit}`,
    );
    ledger.set(e.unit, e.type);
  }
  return {
    claim(dir, unit, phase, required) {
      const file = path.join(dir, "claim.json");
      if (!custody.delete(relative(root, file))) {
        need(!required && !ledger.has(unit), `Missing claim for ${unit}`);
        return null;
      }
      const claim = json(file),
        run = runs.get(claim.runId);
      need(
        claim.unit === unit &&
          (run === phase || (run === "run-all" && phase !== "screen")) &&
          ledger.get(unit) === "settle",
        `Unclosed or mismatched claim for ${unit}`,
      );
      ledger.delete(unit);
      return claim;
    },
    lock(dir) {
      const file = path.join(dir, "lock.json");
      need(custody.delete(relative(root, file)), `Missing draft lock: ${dir}`);
      return json(file);
    },
    snapshot(dir) {
      need(custody.delete(relative(root, dir)), `Missing archived snapshot: ${dir}`);
    },
    finish() {
      const extra = custody.values().next().value;
      need(!extra, `Unexpected or orphaned archive lock, claim, or snapshot: ${extra}`);
      need(ledger.size === 0, `Unclosed or unclaimed archive unit: ${ledger.keys().next().value}`);
      unlocked();
    },
  };
}

function promptEvidence(t, creator, receipt, claim) {
  const shared = brief(t),
    prompt = wrapped(creator, t);
  const expected = { briefSha256: sha(shared), promptSha256: sha(prompt), brief: shared, prompt };
  const found = new Set();
  for (const record of [receipt, claim].filter(Boolean)) {
    for (const [field, value] of Object.entries(expected)) {
      if (!Object.hasOwn(record, field)) continue;
      need(record[field] === value, `Authoring ${field} mismatch: ${receipt.unit}`);
      found.add(field);
    }
  }
  need(found.size > 0, `Missing authoring prompt/brief evidence: ${receipt.unit}`);
  return {
    brief: found.has("briefSha256") || found.has("brief"),
    prompt: found.has("promptSha256") || found.has("prompt"),
  };
}

function matchSnapshots(dir, kind, expected, required, run) {
  let copies = 0;
  for (const folder of names(dir).filter((n) => n === "runs" || n.startsWith("runs-"))) {
    const runs = path.join(dir, folder),
      ids = names(runs);
    need(ids.length > 0, `Empty ${kind} runs: ${runs}`);
    for (const id of ids) {
      const root = path.join(runs, id),
        snapshot = path.join(root, SNAPSHOT);
      need(expected, `Unexpected ${kind} snapshot for a non-frozen draft: ${root}`);
      run.snapshot(snapshot);
      exact(snapshot, [expected.name]);
      const { name, files, candidateDigest } = expected;
      readTree(path.join(snapshot, name), files, candidateDigest);
      const skillMdSha256 = files.find((f) => f.path === "SKILL.md").sha256;
      for (const file of ["manifest.json", "benchmark.json"]) {
        const doc = json(path.join(root, file)),
          { skill } = doc;
        need(
          doc.kind === kind &&
            doc.benchmarkId === id &&
            skill?.name === name &&
            skill.snapshotDir === SNAPSHOT &&
            skill.snapshotSha256 === candidateDigest &&
            skill.skillMdSha256 === skillMdSha256,
          `${kind} snapshot metadata mismatch: ${path.join(root, file)}`,
        );
      }
      copies++;
    }
  }
  need(!required || copies > 0, `Missing ${kind} snapshot: ${dir}`);
  return copies;
}

function sourceDraft(archive, t, slot, lock, published, run) {
  const task = t.id,
    { creator, draft, label } = slot;
  const main = path.join(archive, "main", task),
    dir = path.join(main, "drafts", label);
  const execDir = path.join(main, "exec", label),
    trigDir = path.join(archive, "trigger", task, label);
  const unit = `draft:${task}:${label}`;
  const r = json(path.join(dir, "receipt.json"));
  need(
    r.unit === unit && r.creator === creator && r.draft === draft,
    `Wrong draft receipt: ${unit}`,
  );
  const wasFrozen = r.studyOutcome === "frozen" || r.studyOutcome === "invalid";
  need(wasFrozen === (r.outcome === "frozen"), `Inconsistent authoring outcome: ${unit}`);
  const evidence = promptEvidence(t, creator, r, run.claim(dir, unit, "draft", false));
  const e = json(path.join(execDir, "receipt.json")),
    g = json(path.join(trigDir, "receipt.json"));
  const execUnit = `exec:${task}:${label}`,
    trigUnit = `trig:${task}:${label}`;
  need(
    e.unit === execUnit && typeof e.ran === "boolean" && !e.interrupted && Array.isArray(e.rows),
    `Incomplete correctness receipt: ${execUnit}`,
  );
  need(
    g.unit === trigUnit &&
      ["done", "not-run", "invalid"].includes(g.status) &&
      Array.isArray(g.trials),
    `Incomplete trigger receipt: ${trigUnit}`,
  );
  run.claim(execDir, execUnit, "correct", e.ran);
  run.claim(trigDir, trigUnit, "trigger", g.status === "done");

  const outcome =
    r.studyOutcome === "frozen" && (e.invalid || g.status === "invalid")
      ? "invalid"
      : r.studyOutcome;
  const candidateDigest = r.candidateDigest ?? null;
  need(
    OUTCOMES.includes(outcome) && outcome === published.outcome,
    `Draft outcome mismatch: ${unit}`,
  );
  need(
    r.studyOutcome === lock.outcome && candidateDigest === lock.candidateDigest,
    `Draft lock outcome or candidate digest mismatch: ${unit}`,
  );
  // The actual publication lacks digests. Bind to its outcome and tallies; independently
  // corroborate the receipt digest with the draft lock and actual correctness/trigger copies.
  need(
    !Object.hasOwn(published, "candidateDigest") || published.candidateDigest === candidateDigest,
    `Published candidate digest mismatch: ${unit}`,
  );
  need(
    g.status !== "done" || g.candidateDigest === candidateDigest,
    `Trigger digest mismatch: ${unit}`,
  );
  const rows = e.ran ? e.rows.filter((row) => row.arm === "with_skill") : [];
  const tally = (items, key, value = true) => items.filter((item) => item[key] === value).length;
  const correctness = rows.length
    ? {
        scored: tally(rows, "status", "graded"),
        correct: tally(rows, "correct"),
        strict: tally(rows, "strictPass"),
      }
    : null;
  const side = (kind) => {
    const trials = g.trials.filter((trial) => trial.kind === kind);
    return {
      scored: tally(trials, "valid"),
      loaded: tally(trials, "loaded"),
      anyTime: tally(trials, "loadedAnyTime"),
    };
  };
  const trigger =
    g.status === "not-run" ? null : { positives: side("positive"), nearMisses: side("near-miss") };
  need(
    equal(correctness, published.correctness) && equal(trigger, published.trigger),
    `Trial receipt tallies differ from published results: ${unit}`,
  );
  need(
    outcome !== "frozen" || (r.outcome === "frozen" && e.ran && g.status === "done"),
    `Frozen draft lacks completed trial receipts: ${unit}`,
  );

  let frozen = null;
  if (r.outcome === "frozen") {
    const attempt = r.attempts?.at(-1)?.attempt ?? 1;
    need([1, 2].includes(attempt), `Invalid attempt number: ${unit}`);
    const src = path.join(dir, `attempt-${attempt}`, "frozen", task);
    // The operator wrote absolute paths. Treat them only as attestations of the known layout.
    need(
      r.frozen === src || r.frozen === relative(archive, src),
      `Frozen path escape or mismatch: ${unit}`,
    );
    exact(path.dirname(src), [task]);
    const files = fileSpecs(r.files),
      data = readTree(src, files, candidateDigest);
    const skillMd = data[files.findIndex((f) => f.path === "SKILL.md")];
    const name = skillMd ? frontmatter(text(skillMd)).name : null;
    need(
      safePart(name) && (!r.contents || r.contents.name === name),
      `Invalid skill name: ${unit}`,
    );
    frozen = { name, files, data, candidateDigest };
  } else {
    need(
      candidateDigest === null && r.frozen == null && (r.files == null || equal(r.files, [])),
      `Unexpected frozen files on non-frozen receipt: ${unit}`,
    );
  }
  const snapshots =
    matchSnapshots(execDir, "eval", frozen, e.ran, run) +
    matchSnapshots(trigDir, "trigger", frozen, g.status === "done", run);
  const copy = outcome === "frozen" ? frozen : null;
  return {
    draft: {
      task,
      ...slot,
      outcome,
      candidateDigest,
      name: copy?.name ?? null,
      files: copy?.files ?? [],
    },
    data: copy?.data ?? [],
    evidence,
    snapshots,
  };
}

export function frozenDraftDir(studyDir, task, creator, n) {
  need(
    typeof task === "string" &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(task) &&
      safePart(task) &&
      CREATORS.includes(creator) &&
      DRAFT_NUMBERS.includes(n),
    "Invalid task or draft slot",
  );
  return path.resolve(studyDir, "frozen", task, `${creator}-${n}`, task);
}

function checkFrozen(studyDir, expectedSource) {
  const root = directory(path.join(absoluteDirectory(studyDir), "frozen"));
  scanTree(root);
  const { schemaVersion, source, drafts } = json(path.join(root, "inventory.json"));
  need(
    schemaVersion === 1 &&
      safePart(source?.archive) &&
      hex(source.manifestSha256) &&
      hex(source.resultsSha256) &&
      Array.isArray(drafts) &&
      drafts.length > 0,
    "Invalid frozen inventory",
  );
  need(
    source.manifestSha256 === expectedSource.manifestSha256,
    "Inventory manifest hash does not match the published seal",
  );
  need(
    source.resultsSha256 === expectedSource.resultsSha256,
    "Inventory results hash does not match the published study-results.json",
  );
  const byTask = new Map();
  for (const d of drafts) {
    frozenDraftDir(studyDir, d.task, d.creator, d.draft);
    need(
      d.label === `${d.creator}-${d.draft}` && OUTCOMES.includes(d.outcome),
      "Invalid draft entry",
    );
    if (!byTask.has(d.task)) byTask.set(d.task, []);
    byTask.get(d.task).push(d);
  }
  exact(root, [
    "inventory.json",
    ...[...byTask].filter(([, ds]) => ds.some((d) => d.outcome === "frozen")).map(([id]) => id),
  ]);
  for (const [id, ds] of byTask) {
    expectSet(
      ds.map((d) => d.label),
      SLOTS.map((s) => s.label),
      `Inventory draft set for ${id}`,
    );
    const present = ds.filter((d) => d.outcome === "frozen");
    if (present.length)
      exact(
        path.join(root, id),
        present.map((d) => d.label),
      );
    for (const d of ds) {
      if (d.outcome !== "frozen") {
        need(
          equal(d.files, []) &&
            d.name === null &&
            (d.candidateDigest === null || (d.outcome === "invalid" && hex(d.candidateDigest))),
          `Inventoried files for ${d.outcome}: ${d.label}`,
        );
        continue;
      }
      const dir = frozenDraftDir(studyDir, id, d.creator, d.draft);
      exact(path.dirname(dir), [id]);
      const files = fileSpecs(d.files),
        data = readTree(dir, files, d.candidateDigest);
      const md = data[files.findIndex((f) => f.path === "SKILL.md")];
      need(
        md && safePart(d.name) && frontmatter(text(md)).name === d.name,
        `Inventoried skill name does not match SKILL.md: ${dir}`,
      );
    }
  }
}

/** Verify published provenance and local copies; the study seal pins the inventory separately. */
export function verifyFrozen(studyDir) {
  try {
    checkFrozen(studyDir, {
      manifestSha256: MANIFEST_SHA256,
      resultsSha256: sha(bytes(PUBLISHED_RESULTS)),
    });
    return { ok: true, problems: [] };
  } catch (error) {
    return { ok: false, problems: [error instanceof Error ? error.message : String(error)] };
  }
}

function publication() {
  return {
    manifestSha256: MANIFEST_SHA256,
    results: bytes(PUBLISHED_RESULTS),
    taskCount: STUDY.tasks,
    tasks: TASKS,
  };
}

/** Validate every source before any write. The second argument is for synthetic archives in tests. */
export function importArchive(
  { archive, studyDir = HERE, check = false },
  published = publication(),
) {
  archive = absoluteDirectory(archive);
  studyDir = absoluteDirectory(studyDir);
  const root = path.join(studyDir, "frozen"),
    inventoryFile = path.join(root, "inventory.json");
  need(
    !inside(archive, root) && !inside(root, archive),
    "Archive and destination must not overlap",
  );
  const custody = scanTree(archive, { markers: true });
  for (const entry of custody) {
    // Screening and ideal controls were never part of either imported arm.
    if (entry.endsWith(`/${SNAPSHOT}`) && /^(screen\/|main\/[^/]+\/exec\/ideal-1\/)/.test(entry)) {
      custody.delete(entry);
    }
  }
  const manifest = bytes(path.join(archive, "manifest.json")),
    manifestSha256 = sha(manifest);
  need(
    manifestSha256 === published.manifestSha256,
    "Archive manifest does not match the published seal hash",
  );
  const sealed = JSON.parse(text(manifest));
  need(
    !sealed.rehearsal &&
      text(bytes(path.join(archive, "manifest.sha256"))) === `${manifestSha256}  manifest.json\n`,
    "Archive seal sidecar or mode mismatch",
  );
  const results = bytes(path.join(archive, "results.json"));
  need(results.equals(published.results), "Archive results do not byte-match study-results.json");
  const { analysis, extras } = JSON.parse(text(results));
  need(
    extras.stop === null &&
      extras.tasks.length === published.taskCount &&
      analysis.planned === published.taskCount &&
      analysis.complete === published.taskCount,
    "Published results do not describe the completed study task set",
  );
  const ids = extras.tasks.map((t) => t.task).sort(),
    tasks = new Map(published.tasks.map((t) => [t.id, t]));
  need(
    new Set(ids).size === ids.length &&
      ids.every((id) => tasks.has(id) && safePart(id) && sealed.manifest.tasks.includes(id)),
    "Wrong or duplicate published task set",
  );
  const screen = path.join(archive, "screen");
  const selection = json(path.join(screen, "selection.json"));
  need(
    selection.manifestSha256 === manifestSha256 &&
      selection.seed === sealed.manifest.seed &&
      selection.shortfall === 0,
    "Selection does not match the sealed study",
  );
  expectSet(selection.selected, ids, "Selected task set");
  exact(path.join(archive, "main"), ids, "Archived main task set");
  exact(path.join(archive, "trigger"), ids, "Archived trigger task set");
  const run = doneRun(archive, custody),
    entries = [];
  for (const id of names(screen).filter((n) => n !== "selection.json")) {
    need(sealed.manifest.tasks.includes(id), `Unknown screened task: ${id}`);
    const dir = path.join(screen, id, "exec"),
      claim = path.join(dir, "claim.json");
    if (!custody.has(relative(archive, claim))) continue;
    const receipt = json(path.join(dir, "receipt.json")),
      unit = `screen:${id}`;
    need(
      receipt.unit === unit && receipt.ran === true && !receipt.interrupted,
      `Incomplete screening receipt: ${unit}`,
    );
    run.claim(dir, unit, "screen", true);
  }
  const labels = SLOTS.map((s) => s.label),
    withIdeal = [...labels, "ideal-1"];
  const publishedTasks = new Map(extras.tasks.map((row) => [row.task, row]));
  for (const id of ids) {
    const main = path.join(archive, "main", id),
      exec = path.join(main, "exec");
    exact(path.join(main, "drafts"), withIdeal, `Archived draft set for ${id}`);
    exact(exec, withIdeal, `Archived correctness set for ${id}`);
    exact(path.join(archive, "trigger", id), labels, `Archived trigger set for ${id}`);
    const lock = index(
      run.lock(main).drafts,
      withIdeal,
      (row) => row.draft,
      `Draft lock set for ${id}`,
    );
    const rows = index(
      publishedTasks.get(id).drafts,
      labels,
      (d) => `${d.creator}-${d.draft}`,
      `Published draft set for ${id}`,
    );
    const idealDir = path.join(exec, "ideal-1"),
      idealUnit = `exec:${id}:ideal-1`;
    const ideal = json(path.join(idealDir, "receipt.json"));
    need(
      ideal.unit === idealUnit && ideal.ran === true && !ideal.interrupted,
      `Incomplete ideal correctness receipt: ${idealUnit}`,
    );
    run.claim(idealDir, idealUnit, "correct", true);
    for (const slot of SLOTS) {
      entries.push(
        sourceDraft(archive, tasks.get(id), slot, lock.get(slot.label), rows.get(slot.label), run),
      );
    }
  }
  run.finish();

  const source = { archive: path.basename(archive), manifestSha256, resultsSha256: sha(results) };
  const drafts = entries.map((e) => e.draft);
  const inventory = Buffer.from(
    `${JSON.stringify({ schemaVersion: 1, source, drafts }, null, 2)}\n`,
  );
  const existing = !!stat(root);
  const verify = () => {
    checkFrozen(studyDir, source);
    need(
      bytes(inventoryFile).equals(inventory),
      "Local inventory differs from the verified archive",
    );
  };
  if (existing) verify();
  else if (!check) {
    scanTree(studyDir, { shallow: true });
    const canonicalArchive = fs.realpathSync.native(archive);
    const canonicalRoot = path.join(fs.realpathSync.native(studyDir), "frozen");
    need(
      !inside(canonicalArchive, canonicalRoot) && !inside(canonicalRoot, canonicalArchive),
      "Archive and destination must not overlap",
    );
    fs.mkdirSync(root, { mode: 0o700 });
    const created = stat(root);
    try {
      for (const { draft: d, data } of entries) {
        if (d.outcome !== "frozen") continue;
        const dir = frozenDraftDir(studyDir, d.task, d.creator, d.draft);
        for (const [i, f] of d.files.entries()) {
          const dest = under(dir, f.path);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, data[i], { flag: "wx" });
        }
      }
      fs.writeFileSync(inventoryFile, inventory, { flag: "wx" });
      verify();
    } catch (error) {
      const current = stat(root);
      if (current?.isDirectory() && current.ino === created.ino && current.dev === created.dev) {
        fs.rmSync(root, { recursive: true });
      }
      throw error;
    }
  }

  const count = (fn) => entries.filter(fn).length;
  return {
    mode: check ? "check" : existing ? "unchanged" : "imported",
    archive: source.archive,
    tasks: ids.length,
    drafts: Object.fromEntries(
      CREATORS.map((c) => [c, count((e) => e.draft.creator === c && e.draft.outcome === "frozen")]),
    ),
    nonFrozen: count((e) => e.draft.outcome !== "frozen"),
    files: drafts.reduce((n, d) => n + d.files.length, 0),
    bytes: drafts.flatMap((d) => d.files).reduce((n, f) => n + f.bytes, 0),
    briefChecks: count((e) => e.evidence.brief),
    promptChecks: count((e) => e.evidence.prompt),
    snapshots: entries.reduce((n, e) => n + e.snapshots, 0),
    inventorySha256: sha(inventory),
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({
      options: { archive: { type: "string" }, check: { type: "boolean" } },
    });
    need(values.archive, "Usage: node import.mjs --archive DIR [--check]");
    process.stdout.write(`${JSON.stringify(importArchive(values), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Import refused: ${error.message}\n`);
    process.exitCode = 1;
  }
}
