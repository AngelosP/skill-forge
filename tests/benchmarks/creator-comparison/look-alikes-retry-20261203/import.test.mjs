import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brief, wrapped } from "../head-to-head/authoring.mjs";
import { frozenDraftDir, importArchive, verifyFrozen } from "./import.mjs";
import { FINAL_TASK_IDS } from "./study.mjs";

const STUDY_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLISHED_INVENTORY = path.join(STUDY_DIR, "frozen", "inventory.json");

const TASK = { id: "count-rows", description: "Count the rows in a caf\u00e9's sales records." };
const LABEL = "anthropic-1";
const FIRST = `draft:${TASK.id}:${LABEL}`;
const SHA = (value) => createHash("sha256").update(value).digest("hex");
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const treeDigest = (files) => SHA(files.map((f) => `${f.path}\0${f.sha256}\n`).join(""));
const ld = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const edit = (file, change) => {
  const value = ld(file);
  change(value);
  fs.writeFileSync(file, json(value));
};

function fixture(t, outcomes = {}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), ".look-alikes-import-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const archive = path.resolve(scratch, "archive"),
    studyDir = path.resolve(scratch, "study");
  fs.mkdirSync(studyDir, { recursive: true });
  const main = path.join(archive, "main", TASK.id),
    trigger = path.join(archive, "trigger", TASK.id);
  const frozen = path.join(studyDir, "frozen"),
    inventory = path.join(frozen, "inventory.json");
  const ledger = [],
    rows = [],
    lock = { drafts: [{ draft: "ideal-1", outcome: "frozen" }] };
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const save = (file, value) => write(file, json(value));
  const claim = (dir, unit, more = {}, runId = "main-run") => {
    save(path.join(dir, "claim.json"), { unit, runId, ...more });
    ledger.push({ unit, type: "reserve", usd: 0.1 }, { unit, type: "settle", usd: 0.05 });
  };
  const skill = Buffer.from(
    `\uFEFF---\r\nname: ${TASK.id}\r\ndescription: Count caf\u00e9 sales.\r\n---\r\n\r\nCount each row.\r\n`,
  );
  const support = Buffer.from([0x00, 0x0d, 0x0a, 0x80, 0xff]);
  const snapshot = (dir, kind, files, data, candidateDigest) => {
    const id = `fixture-${kind}`,
      root = path.join(dir, "runs", id);
    for (const [i, f] of files.entries()) {
      write(path.join(root, "candidate.snapshot", TASK.id, f.path), data[i]);
    }
    const doc = {
      kind,
      benchmarkId: id,
      skill: {
        name: TASK.id,
        snapshotDir: "candidate.snapshot",
        snapshotSha256: candidateDigest,
        skillMdSha256: files[0].sha256,
      },
    };
    save(path.join(root, "manifest.json"), doc);
    save(path.join(root, "benchmark.json"), doc);
  };
  const idealDir = path.join(main, "exec", "ideal-1"),
    idealUnit = `exec:${TASK.id}:ideal-1`;
  save(path.join(idealDir, "receipt.json"), { unit: idealUnit, ran: true });
  claim(idealDir, idealUnit);
  fs.mkdirSync(path.join(main, "drafts", "ideal-1"), { recursive: true });
  const screenDir = path.join(archive, "screen", TASK.id, "exec"),
    screenUnit = `screen:${TASK.id}`;
  save(path.join(screenDir, "receipt.json"), { unit: screenUnit, ran: true });
  claim(screenDir, screenUnit, {}, "screen-run");
  for (const creator of ["anthropic", "skillforge"]) {
    for (const draft of [1, 2, 3]) {
      const label = `${creator}-${draft}`,
        unit = `draft:${TASK.id}:${label}`;
      const dir = path.join(main, "drafts", label);
      const execDir = path.join(main, "exec", label),
        trigDir = path.join(trigger, label);
      const execUnit = `exec:${TASK.id}:${label}`,
        trigUnit = `trig:${TASK.id}:${label}`;
      const outcome = outcomes[label] ?? "frozen";
      const ran = outcome === "frozen",
        rawFrozen = ran || outcome === "invalid";
      const rels = label === LABEL ? ["SKILL.md", "references/raw.bin"] : ["SKILL.md"];
      const data = rels.length === 2 ? [skill, support] : [skill];
      const files = rels.map((name, i) => ({
        path: name,
        sha256: SHA(data[i]),
        bytes: data[i].length,
      }));
      const candidateDigest = rawFrozen ? treeDigest(files) : null;
      const source = path.join(dir, "attempt-1", "frozen", TASK.id);
      if (rawFrozen)
        for (const [i, f] of files.entries()) write(path.join(source, f.path), data[i]);
      save(path.join(dir, "receipt.json"), {
        unit,
        creator,
        draft,
        outcome: rawFrozen ? "frozen" : "failed",
        studyOutcome: outcome,
        attempts: [{ attempt: 1 }],
        ...(rawFrozen && { frozen: source, candidateDigest, files }),
      });
      lock.drafts.push({ draft: label, outcome, candidateDigest });
      claim(dir, unit, {
        briefSha256: SHA(brief(TASK)),
        promptSha256: SHA(wrapped(creator, TASK)),
      });
      save(path.join(execDir, "receipt.json"), {
        unit: execUnit,
        ran,
        rows: ran
          ? [
              {
                arm: "with_skill",
                status: "graded",
                correct: true,
                strictPass: false,
              },
            ]
          : [],
      });
      save(path.join(trigDir, "receipt.json"), {
        unit: trigUnit,
        status: ran ? "done" : "not-run",
        ...(ran && { candidateDigest }),
        trials: ran
          ? [
              { kind: "positive", valid: true, loaded: true, loadedAnyTime: true },
              { kind: "near-miss", valid: true, loaded: false, loadedAnyTime: true },
            ]
          : [],
      });
      if (ran) {
        claim(execDir, execUnit);
        claim(trigDir, trigUnit);
        snapshot(execDir, "eval", files, data, candidateDigest);
        snapshot(trigDir, "trigger", files, data, candidateDigest);
      }
      rows.push({
        creator,
        draft,
        outcome,
        correctness: ran ? { scored: 1, correct: 1, strict: 0 } : null,
        trigger: ran
          ? {
              positives: { scored: 1, loaded: 1, anyTime: 1 },
              nearMisses: { scored: 1, loaded: 0, anyTime: 1 },
            }
          : null,
      });
    }
  }
  save(path.join(main, "lock.json"), lock);
  const manifest = json({ rehearsal: false, manifest: { tasks: [TASK.id], seed: "fixture-seed" } });
  const manifestSha256 = SHA(manifest);
  write(path.join(archive, "manifest.json"), manifest);
  write(path.join(archive, "manifest.sha256"), `${manifestSha256}  manifest.json\n`);
  save(path.join(archive, "screen", "selection.json"), {
    manifestSha256,
    seed: "fixture-seed",
    selected: [TASK.id],
    shortfall: 0,
  });
  const results = Buffer.from(
    json({
      analysis: { planned: 1, complete: 1 },
      extras: { tasks: [{ task: TASK.id, drafts: rows }], stop: null },
    }),
  );
  write(path.join(archive, "results.json"), results);
  const runs = [
    ["screen-run", "screen"],
    ["main-run", "run-all"],
  ].flatMap(([id, phase]) => [
    { event: "start", id, phase },
    { event: "end", id, phase, outcome: "done" },
  ]);
  const log = (file, events) =>
    write(path.join(archive, file), `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
  log("runs.jsonl", runs);
  log("ledger.jsonl", ledger);
  const dir = path.join(main, "drafts", LABEL),
    exec = path.join(main, "exec", LABEL);
  return {
    archive,
    studyDir,
    main,
    dir,
    exec,
    trigger,
    frozen,
    inventory,
    skill,
    support,
    write,
    save,
    source: path.join(dir, "attempt-1", "frozen", TASK.id),
    receipt: path.join(dir, "receipt.json"),
    triggerReceipt: path.join(trigger, LABEL, "receipt.json"),
    run: (check = false) =>
      importArchive(
        { archive, studyDir, check },
        {
          manifestSha256,
          results,
          taskCount: 1,
          tasks: [TASK],
        },
      ),
  };
}

test("verifies the published study copies and all final task IDs", () => {
  const checked = verifyFrozen(STUDY_DIR);
  assert.equal(checked.ok, true, checked.problems.join("; "));
  const raw = fs.readFileSync(PUBLISHED_INVENTORY);
  assert.equal(SHA(raw), "ee64c7c46a04ea293c4a05ab88cd98907affb9df5384d972da3e42d33dfce65b");
  const { drafts } = JSON.parse(raw);
  assert.equal(
    drafts.filter((d) => d.creator === "anthropic" && d.outcome === "frozen").length,
    96,
  );
  assert.equal(
    drafts.filter((d) => d.creator === "skillforge" && d.outcome === "frozen").length,
    96,
  );
  assert.deepEqual([...new Set(drafts.map((d) => d.task))].sort(), [...FINAL_TASK_IDS].sort());
});

test("checks read-only, copies binary and mixed-ending files unchanged, and reruns idempotently", (t) => {
  const f = fixture(t);
  assert.equal(f.run(true).mode, "check");
  assert.equal(fs.existsSync(f.frozen), false);
  const imported = f.run();
  assert.equal(imported.mode, "imported");
  assert.deepEqual(imported.drafts, { anthropic: 3, skillforge: 3 });
  assert.equal(imported.files, 7);
  assert.equal(imported.bytes, f.skill.length * 6 + f.support.length);
  assert.equal(imported.snapshots, 12);
  assert.equal(imported.briefChecks, 6);
  assert.equal(imported.promptChecks, 6);
  const copy = frozenDraftDir(f.studyDir, TASK.id, "anthropic", 1);
  assert.deepEqual(fs.readFileSync(path.join(copy, "SKILL.md")), f.skill);
  assert.deepEqual(fs.readFileSync(path.join(copy, "references", "raw.bin")), f.support);
  const original = fs.readFileSync(f.inventory),
    mtime = fs.lstatSync(f.inventory).mtimeMs;
  assert.equal(imported.inventorySha256, SHA(original));
  assert.equal(f.run().mode, "unchanged");
  assert.equal(f.run(true).inventorySha256, imported.inventorySha256);
  assert.equal(fs.lstatSync(f.inventory).mtimeMs, mtime);
  assert.deepEqual(fs.readFileSync(f.inventory), original);
});

test("records lost, invalid, and never-written drafts without copying files", (t) => {
  const f = fixture(t, {
    "anthropic-1": "lost",
    "anthropic-2": "invalid",
    "anthropic-3": "never-written",
  });
  const result = f.run();
  assert.deepEqual(result.drafts, { anthropic: 0, skillforge: 3 });
  assert.equal(result.nonFrozen, 3);
  assert.deepEqual(
    ld(f.inventory)
      .drafts.filter((d) => d.creator === "anthropic")
      .map((d) => [d.outcome, d.files]),
    [
      ["lost", []],
      ["invalid", []],
      ["never-written", []],
    ],
  );
  assert.equal(fs.existsSync(frozenDraftDir(f.studyDir, TASK.id, "anthropic", 2)), false);
  assert.equal(f.run(true).nonFrozen, 3);
});

const refusalCases = [
  [
    "extra file",
    (f) => f.write(path.join(f.source, "extra.md"), "extra"),
    /inventory.*extra: extra\.md/i,
  ],
  [
    "missing file",
    (f) => fs.unlinkSync(path.join(f.source, "SKILL.md")),
    /inventory.*missing: SKILL\.md/i,
  ],
  [
    "changed byte",
    (f) => {
      const changed = Buffer.from(f.skill);
      changed[changed.length - 3] ^= 1;
      f.write(path.join(f.source, "SKILL.md"), changed);
    },
    /file hash or byte count mismatch/i,
  ],
  [
    "candidate digest mismatch",
    (f) => {
      const changed = "1".repeat(64);
      edit(f.receipt, (r) => {
        r.candidateDigest = changed;
      });
      edit(f.triggerReceipt, (r) => {
        r.candidateDigest = changed;
      });
      edit(path.join(f.main, "lock.json"), (r) => {
        r.drafts.find((d) => d.draft === LABEL).candidateDigest = changed;
      });
    },
    /candidate digest mismatch/i,
  ],
  [
    "symlink or junction",
    (f) => {
      const ref = path.join(f.source, "references");
      fs.rmSync(ref, { recursive: true });
      const sibling = path.join(f.studyDir, "linked");
      f.write(path.join(sibling, "raw.bin"), f.support);
      fs.symlinkSync(sibling, ref, process.platform === "win32" ? "junction" : "dir");
    },
    /symlink|reparse point/i,
  ],
  [
    "hard-linked source file",
    (f) => fs.linkSync(path.join(f.source, "SKILL.md"), path.join(f.studyDir, "linked-skill.md")),
    /unsafe regular file.*SKILL\.md/i,
  ],
  [
    "archive tally mismatch",
    (f) =>
      edit(path.join(f.exec, "receipt.json"), (receipt) => {
        receipt.rows[0].correct = false;
      }),
    /trial receipt tallies differ from published results/i,
  ],
  [
    "path traversal",
    (f) =>
      edit(f.receipt, (r) => {
        r.files[0].path = "../SKILL.md";
      }),
    /unsafe file path/i,
  ],
  [
    "absolute file path",
    (f) =>
      edit(f.receipt, (r) => {
        r.files[0].path = path.join(f.source, "SKILL.md");
      }),
    /unsafe file path/i,
  ],
  [
    "frozen path escape",
    (f) =>
      edit(f.receipt, (r) => {
        r.frozen = f.studyDir;
      }),
    /frozen path escape/i,
  ],
  [
    "wrong seal hash",
    (f) => {
      const changed = json({ different: true });
      f.write(path.join(f.archive, "manifest.json"), changed);
      f.write(path.join(f.archive, "manifest.sha256"), `${SHA(changed)}  manifest.json\n`);
    },
    /published seal hash/i,
  ],
  [
    "results byte mismatch",
    (f) => fs.appendFileSync(path.join(f.archive, "results.json"), "\n"),
    /byte-match/i,
  ],
  [
    "missing draft",
    (f) => fs.rmSync(f.dir, { recursive: true }),
    /draft set.*missing: anthropic-1/i,
  ],
  [
    "wrong selected task set",
    (f) =>
      edit(path.join(f.archive, "screen", "selection.json"), (s) => {
        s.selected[0] = "unexpected-task";
      }),
    /selected task set differs/i,
  ],
  ["stale run lock", (f) => f.save(path.join(f.archive, "run.lock"), { pid: 0 }), /run is locked/i],
  [
    "unclosed claim",
    (f) =>
      edit(path.join(f.dir, "claim.json"), (claim) => {
        claim.runId = "unknown-run";
      }),
    /unclosed or mismatched claim/i,
  ],
  [
    "authoring prompt mismatch",
    (f) =>
      edit(path.join(f.dir, "claim.json"), (claim) => {
        assert.equal(claim.unit, FIRST);
        claim.promptSha256 = SHA("a different prompt");
      }),
    /promptSha256 mismatch/i,
  ],
  [
    "correctness snapshot differs",
    (f) => {
      f.write(
        path.join(f.exec, "runs", "fixture-eval", "candidate.snapshot", TASK.id, "SKILL.md"),
        "tampered",
      );
    },
    /file hash or byte count mismatch.*candidate\.snapshot/i,
  ],
  [
    "missing trigger snapshot",
    (f) => {
      fs.rmSync(path.join(f.trigger, LABEL, "runs"), { recursive: true });
    },
    /missing trigger snapshot/i,
  ],
  [
    "misplaced snapshot copy",
    (f) => {
      f.write(path.join(f.exec, "backup", "candidate.snapshot", TASK.id, "SKILL.md"), f.skill);
    },
    /orphaned archive .* snapshot: .*candidate\.snapshot/i,
  ],
  [
    "orphaned claim",
    (f) => f.save(path.join(f.archive, "claim.json"), { unit: "orphan" }),
    /orphaned archive .* claim.*claim\.json/i,
  ],
];
for (const [name, tamper, problem] of refusalCases) {
  test(`refuses ${name} without creating frozen copies`, (t) => {
    const f = fixture(t);
    tamper(f);
    assert.throws(() => f.run(), problem);
    assert.equal(fs.existsSync(f.frozen), false);
  });
}

test("verifyFrozen refuses either source hash when well-formed but not published", (t) => {
  const f = fixture(t);
  f.run();
  const { source } = ld(PUBLISHED_INVENTORY);
  for (const [field, problem] of [
    ["manifestSha256", /manifest hash.*published seal/i],
    ["resultsSha256", /results hash.*published study-results\.json/i],
  ]) {
    edit(f.inventory, (value) => {
      value.source = { ...source, [field]: "0".repeat(64) };
    });
    const result = verifyFrozen(f.studyDir);
    assert.equal(result.ok, false);
    assert.match(result.problems[0], problem);
  }
});

test("verifyFrozen detects unexpected paths and changed bytes without replacing them", (t) => {
  const f = fixture(t);
  f.run();
  const { source } = ld(f.inventory);
  edit(f.inventory, (value) => {
    value.source = ld(PUBLISHED_INVENTORY).source;
  });
  const copy = frozenDraftDir(f.studyDir, TASK.id, "anthropic", 1);
  const extra = path.join(copy, "extra.txt");
  f.write(extra, "unexpected");
  let result = verifyFrozen(f.studyDir);
  assert.equal(result.ok, false);
  assert.match(result.problems[0], /extra: extra\.txt/);
  fs.unlinkSync(extra);
  const dest = path.join(copy, "SKILL.md");
  f.write(dest, "tampered");
  result = verifyFrozen(f.studyDir);
  assert.equal(result.ok, false);
  assert.match(result.problems[0], /file hash or byte count mismatch/i);
  edit(f.inventory, (value) => {
    value.source = source;
  });
  assert.throws(() => f.run(true), /file hash or byte count mismatch/i);
  assert.equal(fs.readFileSync(dest, "utf8"), "tampered");
});
