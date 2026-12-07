import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { summarizeBenchmark, type TrialResult } from "../../src/evals/analytics.ts";
import {
  BENCHMARK_ID_PATTERN,
  benchmarkIdFor,
  comparisonPaths,
  createRunDir,
  type InitializeOptions,
  initializeBenchmark,
  readBenchmark,
  readTrialTranscript,
  recordedTrialPaths,
  runIdOf,
  saveOutputs,
  trialLabel,
  trialPaths,
  writeComparison,
  writeTrialArtifacts,
} from "../../src/evals/artifacts.ts";
import { type LoadedSuite, loadSuite } from "../../src/evals/suite.ts";
import type { OutputFile } from "../../src/runtime/isolation/workspace.ts";
import {
  BASELINE_SNAPSHOT_DIR,
  type Comparison,
  comparisonSchema,
  gradingSchema,
  type Manifest,
  manifestSchema,
  runRecordSchema,
} from "../../src/schemas/run.ts";
import { type LoadedSkill, loadSkill } from "../../src/skills/repository.ts";
import { hashTree, removeDirRobust } from "../../src/utils/fs-safe.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { execTrial, makeManifest, makeRun, triggerTrial } from "../support/records.ts";
import { TempDirs, tryLinkDir, tryLinkFile, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const DESCRIPTION =
  "Use when the user asks for demo reports built from a CSV export. Produces a demo file.";

const SUITE_FILE = {
  schemaVersion: 1,
  id: "demo-suite",
  skillName: "demo-skill",
  cases: [
    {
      id: "t-pos",
      kind: "trigger",
      prompt: "Build the demo report from the CSV.",
      shouldInvoke: true,
    },
    { id: "t-neg", kind: "trigger", prompt: "What is the capital of France?", shouldInvoke: false },
    {
      id: "exec-1",
      kind: "execution",
      prompt: "Produce the demo report.",
      expectedArtifacts: ["report.json"],
      assertions: [{ id: "has-report", type: "file-exists", path: "report.json" }],
    },
  ],
};

const PLAN: Manifest["plan"] = [
  { evalId: "t-pos", caseKind: "trigger", arm: "with_skill", trial: 1 },
  { evalId: "t-pos", caseKind: "trigger", arm: "with_skill", trial: 2 },
  { evalId: "t-neg", caseKind: "trigger", arm: "with_skill", trial: 1 },
  { evalId: "t-neg", caseKind: "trigger", arm: "with_skill", trial: 2 },
  { evalId: "exec-1", caseKind: "execution", arm: "with_skill", trial: 1 },
  { evalId: "exec-1", caseKind: "execution", arm: "without_skill", trial: 1 },
  { evalId: "exec-1", caseKind: "execution", arm: "with_skill", trial: 2 },
  { evalId: "exec-1", caseKind: "execution", arm: "without_skill", trial: 2 },
];

interface Project {
  skill: LoadedSkill;
  suite: LoadedSuite;
  skillDir: string;
  /** Where benchmark folders are created. */
  base: string;
}

/** A skill that has an evals/ folder of its own, and the suite loaded from it. */
async function makeProject(): Promise<Project> {
  const root = await temp.make("project");
  const skillDir = path.join(root, "skills", "demo-skill");
  await writeTree(skillDir, {
    "SKILL.md": `---\nname: demo-skill\ndescription: ${DESCRIPTION}\n---\n# Demo\n\nSee references/guide.md.\n`,
    "references/guide.md": "# Guide\n",
    "evals/evals.json": JSON.stringify(SUITE_FILE, null, 2),
  });
  const skill = await loadSkill(skillDir);
  const suite = await loadSuite(path.join(skillDir, "evals", "evals.json"), {
    skillName: "demo-skill",
  });
  return { skill, suite, skillDir, base: path.join(root, "runs") };
}

function settings(plan: Manifest["plan"] = PLAN): InitializeOptions["settings"] {
  const {
    schemaVersion: _version,
    benchmarkId: _id,
    skill: _skill,
    suite: _suite,
    ...rest
  } = makeManifest({ plan });
  return rest;
}

async function buildVersionComparison() {
  const project = await makeProject();
  const baselineDir = path.join(path.dirname(project.base), "previous", project.skill.name);
  await writeTree(baselineDir, {
    "SKILL.md": await readFile(project.skill.skillMdPath, "utf8"),
    "references/guide.md": "# Previous guide\n",
  });
  const arms = ["with_skill", "previous_skill"] as const;
  return initializeBenchmark({
    baseDir: project.base,
    makeId: () => "compare-1",
    skill: project.skill,
    baseline: { skill: await loadSkill(baselineDir), storeSnapshotId: null },
    suite: project.suite,
    settings: {
      ...settings(arms.map((arm) => ({ evalId: "exec-1", caseKind: "execution", arm, trial: 1 }))),
      arms: [...arms],
    },
  });
}

function resultFor(entry: Manifest["plan"][number]): TrialResult {
  if (entry.caseKind === "trigger") {
    return triggerTrial({
      evalId: entry.evalId,
      trial: entry.trial,
      outcome: entry.evalId === "t-pos" ? "TP" : "TN",
      run: { arm: entry.arm },
    });
  }
  return execTrial({ evalId: entry.evalId, arm: entry.arm, trial: entry.trial });
}

async function writeTrial(
  dir: string,
  manifest: Manifest,
  result: TrialResult,
): Promise<TrialResult> {
  const { run } = result;
  const { benchmarkId } = manifest;
  const skill = run.arm === "previous_skill" ? manifest.baseline : manifest.skill;
  const paths = trialPaths(dir, run.evalId, run.arm, run.trial);
  const record = {
    ...run,
    skillSha256: run.arm === "without_skill" ? null : (skill?.snapshotSha256 ?? null),
    benchmarkId,
    runId: runIdOf(benchmarkId, run.evalId, run.arm, run.trial),
    eventsFile: paths.eventsRelative,
  };
  await writeTrialArtifacts(paths, {
    record,
    grading: result.grading,
    events: '{"type":"session.start"}\n',
    transcript: "# Transcript\n",
  });
  return { run: record, grading: result.grading };
}

interface Built extends Project {
  dir: string;
  benchmarkId: string;
  manifest: Manifest;
  written: TrialResult[];
}

/** A benchmark folder on disk with a trial for every planned entry that `skip` does not exclude. */
async function buildBenchmark(
  skip: (entry: Manifest["plan"][number]) => boolean = () => false,
): Promise<Built> {
  const project = await makeProject();
  const init = await initializeBenchmark({
    baseDir: project.base,
    makeId: () => "bench-1",
    skill: project.skill,
    suite: project.suite,
    settings: settings(),
  });
  const written: TrialResult[] = [];
  for (const entry of init.manifest.plan) {
    if (skip(entry)) continue;
    written.push(await writeTrial(init.dir, init.manifest, resultFor(entry)));
  }
  return {
    ...project,
    dir: init.dir,
    benchmarkId: init.benchmarkId,
    manifest: init.manifest,
    written,
  };
}

async function editJson(
  file: string,
  edit: (value: Record<string, unknown>) => void,
): Promise<void> {
  const value = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  edit(value);
  await writeFile(file, JSON.stringify(value, null, 2));
}

async function failureOf(promise: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    const { code } = error as { code?: string };
    return { ...(code === undefined ? {} : { code }), message: (error as Error).message };
  }
  throw new Error("expected the call to fail");
}

/** The `\\?\` form, the one way Windows removes a folder named after a device. */
const extendedPath = (target: string) =>
  process.platform === "win32" ? `\\\\?\\${target}` : target;

const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

describe("naming", () => {
  it("pads trial numbers to three digits and keeps counting past 999", () => {
    expect(trialLabel(1)).toBe("trial-001");
    expect(trialLabel(42)).toBe("trial-042");
    expect(trialLabel(1000)).toBe("trial-1000");
  });

  it("names a run by benchmark, case, arm and trial", () => {
    expect(runIdOf("b1", "case-a", "without_skill", 3)).toBe("b1/case-a/without_skill/trial-003");
  });

  it("builds a benchmark id from the UTC time, whatever the local time zone is", () => {
    const id = benchmarkIdFor("eval", "demo-skill", new Date("2026-11-15T23:59:58.000Z"), "ab12");
    expect(id).toBe("20261115-235958-eval-demo-skill-ab12");
  });

  it("shortens a long skill name and never leaves a trailing hyphen", () => {
    const name = `${"a".repeat(23)}-bcd`;
    const id = benchmarkIdFor("trigger", name, new Date("2026-01-02T03:04:05.000Z"), "0000");
    expect(id).toBe(`20260102-030405-trigger-${"a".repeat(23)}-0000`);
  });

  it("always produces an id that is one safe folder name", () => {
    for (const name of ["demo-skill", "Weird Name_1", "../../etc", "x".repeat(80), ""]) {
      const id = benchmarkIdFor("eval", name, new Date(0), "ffff");
      expect(id, name).toMatch(BENCHMARK_ID_PATTERN);
      expect(id, name).not.toContain("..");
    }
  });

  it("lays a trial out under cases/<case>/<arm>/<trial> with forward slashes in the record", () => {
    const base = path.join(path.sep, "bench");
    const paths = trialPaths(base, "case-a", "with_skill", 2);
    expect(paths.relativeDir).toBe("cases/case-a/with_skill/trial-002");
    expect(paths.eventsRelative).toBe("cases/case-a/with_skill/trial-002/events.jsonl");
    expect(paths.dir).toBe(path.join(base, "cases", "case-a", "with_skill", "trial-002"));
    expect(paths.runFile).toBe(path.join(paths.dir, "run.json"));
    expect(paths.outputsDir).toBe(path.join(paths.dir, "outputs"));
  });

  it("refuses a case id that could name a folder outside the benchmark", () => {
    for (const evalId of ["../x", "a/b", "a\\b", "", "A", "con.", "x".repeat(65), ".."]) {
      const failure = () => trialPaths("/bench", evalId, "with_skill", 1);
      expect(failure, JSON.stringify(evalId)).toThrow(/not a safe case id/);
    }
  });

  it.each(["nul", "con", "aux", "prn", "com1", "lpt9"])(
    "refuses %j as a case id, because Windows reserves it as a device name",
    (evalId) => {
      expect(() => trialPaths("/bench", evalId, "with_skill", 1)).toThrow(/not a safe case id/);
    },
  );

  it.each(["nul-report", "console", "com10", "lpt", "nullable", "a-con"])(
    "still accepts %j, which only looks like a device name",
    (evalId) => {
      expect(trialPaths("/bench", evalId, "with_skill", 1).relativeDir).toBe(
        `cases/${evalId}/with_skill/trial-001`,
      );
    },
  );
});

describe("createRunDir", () => {
  it("creates the folder, and the base folder if it is missing", async () => {
    const root = await temp.make("rundir");
    const base = path.join(root, "a", "b");
    const { id, dir } = await createRunDir(base, () => "run-1");
    expect(id).toBe("run-1");
    expect(path.basename(dir)).toBe("run-1");
    expect((await stat(dir)).isDirectory()).toBe(true);
  });

  it("picks another id when the first is taken, and leaves the existing folder alone", async () => {
    const root = await temp.make("rundir");
    await writeTree(path.join(root, "taken"), { "keep.txt": "mine" });
    const ids = ["taken", "free"];
    const { id } = await createRunDir(root, () => ids.shift() ?? "never");
    expect(id).toBe("free");
    expect(await readFile(path.join(root, "taken", "keep.txt"), "utf8")).toBe("mine");
  });

  it("refuses to reuse a folder once its attempts run out", async () => {
    const root = await temp.make("rundir");
    await mkdir(path.join(root, "same"));
    const error = await failureOf(createRunDir(root, () => "same", 3));
    expect(error.code).toBe("ARTIFACT_EXISTS");
  });

  it("refuses an id that carries a separator or climbs out of the base", async () => {
    const root = await temp.make("rundir");
    const base = path.join(root, "runs");
    for (const bad of ["../escape", "a/b", "a\\b", ".hidden", "a..b", ""]) {
      const error = await failureOf(createRunDir(base, () => bad));
      expect(error.code, JSON.stringify(bad)).toBe("USAGE");
    }
    expect(await readdir(root)).toEqual(["runs"]);
    expect(await readdir(base)).toEqual([]);
  });

  it("refuses an id that Windows reserves or would quietly rename, and creates no folder", async () => {
    const root = await temp.make("rundir");
    const base = path.join(root, "runs");
    let created: string[] = [];
    try {
      const refused = [
        ["nul", "reserved Windows device name"],
        ["CON", "reserved Windows device name"],
        ["aux.txt", "reserved Windows device name"],
        ["com1", "reserved Windows device name"],
        ["lpt9.log", "reserved Windows device name"],
        ["Prn.x", "reserved Windows device name"],
        ["run.", "ends with a dot or space"],
      ] as const;
      for (const [bad, reason] of refused) {
        const error = await failureOf(createRunDir(base, () => bad));
        expect(error.code, JSON.stringify(bad)).toBe("USAGE");
        expect(error.message, JSON.stringify(bad)).toContain(reason);
      }
    } finally {
      created = await readdir(base);
      // A folder named after a device can be made but not removed the usual way, so a failing
      // run of this test must not leave one behind in the temp folder.
      for (const name of created) {
        await rm(extendedPath(path.join(base, name)), { recursive: true, force: true });
      }
    }
    expect(created).toEqual([]);
  });
});

describe("the artifact schemas and Windows device names", () => {
  it("refuses a case id that is a device name in a run record", () => {
    expect(runRecordSchema.safeParse(makeRun({ evalId: "nul-report" })).success).toBe(true);
    for (const evalId of ["nul", "con", "com1"]) {
      expect(runRecordSchema.safeParse(makeRun({ evalId })).success, evalId).toBe(false);
    }
  });

  it("refuses a device name as the skill name, a selected case or a planned case in a manifest", () => {
    const good = makeManifest();
    expect(manifestSchema.safeParse(good).success).toBe(true);
    const plan = [{ evalId: "com1", caseKind: "trigger", arm: "with_skill", trial: 1 }];
    const refused = [
      { ...good, skill: { ...good.skill, name: "con" } },
      { ...good, selection: { caseIds: ["nul"], tags: [] } },
      { ...good, plan },
    ];
    for (const manifest of refused) {
      expect(manifestSchema.safeParse(manifest).success).toBe(false);
    }
  });
});

describe("the manifest's baseline", () => {
  const older = makeManifest();
  const previous = makeManifest({ arms: ["with_skill", "previous_skill"] });
  const baseline = {
    ...previous.skill,
    snapshotDir: BASELINE_SNAPSHOT_DIR,
    storeSnapshotId: null,
  };

  it("accepts a legacy manifest without baseline metadata", () => {
    expect(manifestSchema.parse(older)).toEqual(older);
  });

  it.each([null, "snapshot-1"])(
    "accepts an earlier version with store id %s",
    (storeSnapshotId) => {
      const manifest = { ...previous, baseline: { ...baseline, storeSnapshotId } };
      expect(manifestSchema.parse(manifest)).toEqual(manifest);
    },
  );

  it("requires baseline metadata exactly when the previous_skill arm is planned", () => {
    expect(manifestSchema.safeParse(previous).success).toBe(false);
    expect(manifestSchema.safeParse({ ...older, baseline }).success).toBe(false);
  });

  it.each([
    { name: "con" },
    { skillMdSha256: "bad-hash" },
    { snapshotSha256: "bad-hash" },
    { snapshotDir: "candidate.snapshot" },
    { storeSnapshotId: undefined },
    { sourcePath: "outside" },
  ])("rejects invalid baseline fields %j", (fields) => {
    expect(
      manifestSchema.safeParse({ ...previous, baseline: { ...baseline, ...fields } }).success,
    ).toBe(false);
  });
});

describe("the manifest's environment", () => {
  it("still reads a manifest written before the host's settings were recorded", () => {
    const older = makeManifest();
    const recorded = {
      ...older.environment,
      tokenSource: null,
      variables: ["TZ"],
      addedPathDirs: [],
      sandboxRoot: "default",
    };

    expect(Object.keys(older.environment).sort()).toEqual(["node", "os"]);
    expect(manifestSchema.safeParse(older).success).toBe(true);
    expect(manifestSchema.safeParse({ ...older, environment: recorded }).success).toBe(true);
    expect(
      manifestSchema.safeParse({ ...older, environment: { ...recorded, sandboxRoot: "elsewhere" } })
        .success,
    ).toBe(false);
  });
});

describe("reading a version comparison written with the archived arm name", () => {
  async function archive() {
    const { dir, manifest } = await buildVersionComparison();
    const manifestFile = path.join(dir, "manifest.json");
    // Reproduce the earlier writer's persisted contract, including its blind comparison.
    const archivedArm = (arm: string) => (arm === "previous_skill" ? "old_skill" : arm);
    await editJson(manifestFile, (m) => {
      delete m.reportFormat;
      m.arms = manifest.arms.map(archivedArm);
      m.plan = manifest.plan.map((entry) => ({ ...entry, arm: archivedArm(entry.arm) }));
      const baseline = m.baseline as Record<string, unknown>;
      delete baseline.storeSnapshotId;
      baseline.snapshotId = "snapshot-1";
      m.blindComparison = { model: "comparator" };
    });
    for (const entry of manifest.plan) await writeTrial(dir, manifest, resultFor(entry));
    const before = trialPaths(dir, "exec-1", "previous_skill", 1);
    const folder = path.join(dir, "cases", "exec-1", "old_skill");
    await rename(path.dirname(before.dir), folder);
    const runFile = path.join(folder, "trial-001", "run.json");
    await editJson(runFile, (r) => {
      r.arm = "old_skill";
      r.runId = "compare-1/exec-1/old_skill/trial-001";
      r.eventsFile = "cases/exec-1/old_skill/trial-001/events.jsonl";
    });
    const pair = comparisonPaths(dir, "exec-1", 1);
    await mkdir(pair.dir, { recursive: true });
    await writeFile(
      pair.file,
      JSON.stringify({
        schemaVersion: 1,
        evalId: "exec-1",
        trial: 1,
        labels: { A: "old_skill", B: "with_skill" },
        winner: "A",
        preferred: "old_skill",
        reasoning: "A was more accurate.",
        error: null,
        comparator: null,
      }),
    );
    return { dir, manifestFile, runFile, folder, comparisonFile: pair.file };
  }

  it("normalizes arms, plan, snapshot id and comparison but retains the original artifact locations and bytes", async () => {
    const { dir, runFile } = await archive();
    const hash = (await hashTree(dir)).sha256;
    const loaded = await readBenchmark(dir);
    expect(loaded.manifest.reportFormat).toBe(2);
    expect(loaded.manifest.arms).toEqual(["with_skill", "previous_skill"]);
    expect(loaded.manifest.baseline?.storeSnapshotId).toBe("snapshot-1");
    expect(loaded.manifest.baseline).not.toHaveProperty("snapshotId");
    const arms = loaded.manifest.plan.map((entry) => entry.arm);
    expect(arms).toEqual(["with_skill", "previous_skill"]);
    expect(loaded.trials.map(({ run }) => run.arm)).toEqual(arms);
    const previous = loaded.trials[1]?.run;
    if (!previous) throw new Error("expected previous-skill trial");
    expect(previous.runId).toBe("compare-1/exec-1/old_skill/trial-001");
    expect(recordedTrialPaths(dir, previous).runFile).toBe(runFile);
    expect(await readTrialTranscript(dir, previous, 128)).toEqual({
      text: "# Transcript\n",
      truncated: false,
    });
    expect(loaded.comparisons).toMatchObject([
      {
        labels: { A: "previous_skill", B: "with_skill" },
        preferred: "previous_skill",
      },
    ]);
    expect(loaded.warnings).toEqual([]);
    expect((await hashTree(dir)).sha256).toBe(hash);

    await editJson(runFile, (run) => {
      run.skillSha256 = null;
    });
    expect((await readBenchmark(dir)).warnings).toEqual([
      expect.stringContaining(
        "exec-1/old_skill/trial-001: recorded skill identity does not match manifest.json (baseline): skillSha256",
      ),
    ]);
  });

  it.each([
    ["arm", "previous_skill"],
    ["runId", "compare-1/exec-1/previous_skill/trial-001"],
    ["eventsFile", "cases/exec-1/previous_skill/trial-001/events.jsonl"],
    ["eventsFile", "../outside/events.jsonl"],
  ])("rejects an archived record with the wrong %s=%s", async (field, value) => {
    const { dir, runFile } = await archive();
    await editJson(runFile, (run) => {
      run[field] = value;
    });
    await expect(readBenchmark(dir)).rejects.toMatchObject({ code: "INVALID_ARTIFACT" });
  });

  it("rejects a renamed physical arm, even if its normalized name matches", async () => {
    const { dir, folder } = await archive();
    await rename(folder, path.join(path.dirname(folder), "previous_skill"));
    await expect(readBenchmark(dir)).rejects.toMatchObject({ code: "INVALID_ARTIFACT" });
  });

  it("rejects mixed dialects in labels and snapshot metadata, and unsafe archived snapshot paths", async () => {
    const { dir, comparisonFile, manifestFile } = await archive();
    const pair = await readFile(comparisonFile);
    await editJson(comparisonFile, (value) => {
      value.preferred = "previous_skill";
    });
    await expect(readBenchmark(dir)).rejects.toMatchObject({ code: "INVALID_ARTIFACT" });
    await writeFile(comparisonFile, pair);
    const original = await readFile(manifestFile);
    for (const fields of [
      { storeSnapshotId: "snapshot-1" },
      { snapshotDir: "../outside" },
      { name: "nul" },
    ]) {
      await editJson(manifestFile, (m) => Object.assign(m.baseline as object, fields));
      await expect(readBenchmark(dir)).rejects.toMatchObject({ code: "INVALID_ARTIFACT" });
      await writeFile(manifestFile, original);
    }
  });

  it("reads a no-version archive whose writer persisted baseline: null", async () => {
    const { dir } = await buildBenchmark();
    await editJson(path.join(dir, "manifest.json"), (m) => {
      delete m.reportFormat;
      m.baseline = null;
    });
    const loaded = await readBenchmark(dir);
    expect(loaded.manifest).not.toHaveProperty("baseline");
    expect(loaded.trials).toHaveLength(PLAN.length);
  });
});

describe("the manifest's activation mode", () => {
  it("reads a manifest written before it was recorded, and allows forced only for an eval run", () => {
    const older = makeManifest();
    expect("activationMode" in older).toBe(false);
    expect(manifestSchema.safeParse(older).success).toBe(true);
    expect(manifestSchema.safeParse({ ...older, activationMode: "forced" }).success).toBe(true);
    expect(
      manifestSchema.safeParse({ ...older, kind: "trigger", activationMode: "auto" }).success,
    ).toBe(true);
    expect(
      manifestSchema.safeParse({ ...older, kind: "trigger", activationMode: "forced" }).success,
    ).toBe(false);
  });
});

describe("initializeBenchmark", () => {
  it("snapshots the skill without its evals, keeps the exact suite text, and writes the manifest", async () => {
    const project = await makeProject();
    const init = await initializeBenchmark({
      baseDir: project.base,
      makeId: () => "bench-1",
      skill: project.skill,
      suite: project.suite,
      settings: settings(),
    });

    const snapshotDir = path.join(init.dir, "candidate.snapshot", "demo-skill");
    expect((await readdir(snapshotDir)).sort()).toEqual(["SKILL.md", "references"]);
    expect(init.snapshot.dir).toBe(snapshotDir);

    const suiteSnapshot = await readFile(path.join(init.dir, "suite.snapshot.json"));
    expect(suiteSnapshot.toString("utf8")).toBe(project.suite.rawText);
    expect(sha256Hex(suiteSnapshot)).toBe(project.suite.sha256);

    const manifest = manifestSchema.parse(
      JSON.parse(await readFile(path.join(init.dir, "manifest.json"), "utf8")),
    );
    expect(manifest).toEqual(init.manifest);
    expect(manifest.benchmarkId).toBe("bench-1");
    expect(manifest.reportFormat).toBe(2);
    expect(manifest.skill).toEqual({
      name: "demo-skill",
      skillMdSha256: project.skill.skillMdSha256,
      snapshotSha256: (await hashTree(snapshotDir)).sha256,
      snapshotDir: "candidate.snapshot",
    });
    expect(manifest.suite).toEqual({
      id: "demo-suite",
      sha256: project.suite.sha256,
      snapshotFile: "suite.snapshot.json",
    });
  });

  it.each([
    { version: "candidate", storeVersion: "candidate" },
    { version: "baseline", storeVersion: "baseline" },
    { version: "baseline", storeVersion: "candidate" },
  ])(
    "refuses a byte copy in the $version snapshot after the $storeVersion store changes",
    async ({ version, storeVersion }) => {
      const project = await makeProject();
      const baselineDir = path.join(path.dirname(project.base), "previous", project.skill.name);
      await writeTree(baselineDir, {
        "SKILL.md": await readFile(project.skill.skillMdPath, "utf8"),
        "references/guide.md": "# Previous guide\n",
      });
      const storeDir = storeVersion === "candidate" ? project.skillDir : baselineDir;
      const copyDir = version === "candidate" ? project.skillDir : baselineDir;
      const exampleBytes = '{"schemaVersion":1,"skillName":"demo-skill","examples":[]}\r\n';
      await writeTree(storeDir, { "evals/examples.json": "{}\n" });
      await writeTree(copyDir, { "references/copy.json": exampleBytes });
      const skill = await loadSkill(project.skillDir);
      const baseline = await loadSkill(baselineDir);
      await writeFile(path.join(storeDir, "evals", "examples.json"), exampleBytes);
      const arms = ["with_skill", "previous_skill"] as const;

      await expect(
        initializeBenchmark({
          baseDir: project.base,
          makeId: () => "bench-1",
          skill,
          baseline: { skill: baseline, storeSnapshotId: null },
          suite: project.suite,
          settings: {
            ...settings(
              arms.map((arm) => ({ evalId: "exec-1", caseKind: "execution", arm, trial: 1 })),
            ),
            arms: [...arms],
          },
        }),
      ).rejects.toMatchObject({
        code: "INVALID_SUITE",
        message: expect.stringContaining(`The ${version} skill file "references/copy.json"`),
      });
      expect(await readdir(project.base)).toEqual([]);
    },
  );

  it.for([
    { evalId: "exec-1", caseKind: "execution", store: "baseline", copiesExamples: true },
    { evalId: "t-pos", caseKind: "trigger", store: "baseline", copiesExamples: true },
    { evalId: "t-neg", caseKind: "trigger", store: "baseline", copiesExamples: false },
    { evalId: "exec-1", caseKind: "execution", store: "candidate", copiesExamples: true },
    { evalId: "exec-1", caseKind: "execution", store: "junction", copiesExamples: true },
    { evalId: "exec-1", caseKind: "execution", store: "empty", copiesExamples: false },
  ] as const)(
    "checks fixture privacy for $evalId ($store store)",
    async ({ evalId, caseKind, store, copiesExamples }, { skip }) => {
      const project = await makeProject();
      const baselineDir = path.join(path.dirname(project.base), "previous", project.skill.name);
      const exampleBytes =
        store === "empty"
          ? ""
          : JSON.stringify({
              schemaVersion: 1,
              skillName: project.skill.name,
              examples: [
                { id: "liked-1", task: "Write a greeting.", output: "Hello!", verdict: "liked" },
              ],
            });
      await writeTree(baselineDir, {
        "SKILL.md": await readFile(project.skill.skillMdPath, "utf8"),
        "references/guide.md": "# Previous guide\n",
      });
      const fixture = "fixtures/input";
      await writeTree(project.suite.dir, {
        "evals.json": JSON.stringify({
          ...SUITE_FILE,
          cases: SUITE_FILE.cases.map((testCase) =>
            testCase.id === "exec-1" || testCase.id === "t-pos"
              ? { ...testCase, fixture }
              : testCase,
          ),
        }),
        [`${fixture}/sample.txt`]: exampleBytes,
      });
      const suite = await loadSuite(project.suite.file, { skillDir: project.skillDir });
      const storeVersion = store === "candidate" ? "candidate" : "baseline";
      if (store === "junction") {
        const target = path.join(path.dirname(project.base), "private");
        await writeTree(target, { "examples.json": exampleBytes });
        if (!(await tryLinkDir(target, path.join(baselineDir, "evals"))))
          skip("cannot create a directory link here");
      } else {
        const storeDir = storeVersion === "candidate" ? project.skillDir : baselineDir;
        await writeTree(storeDir, { "evals/examples.json": exampleBytes });
      }
      const arms = ["with_skill", "previous_skill"] as const;
      const options: InitializeOptions = {
        baseDir: project.base,
        makeId: () => "bench-1",
        skill: project.skill,
        baseline: { skill: await loadSkill(baselineDir), storeSnapshotId: null },
        suite,
        settings: {
          ...settings(arms.map((arm) => ({ evalId, caseKind, arm, trial: 1 }))),
          kind: caseKind === "trigger" ? "trigger" : "eval",
          arms: [...arms],
          selection: { caseIds: [evalId], tags: [] },
        },
      };

      if (copiesExamples) {
        const message =
          store === "junction"
            ? "Cannot check the baseline skill for copies of its private examples store (evals/examples.json): evals/ and examples.json must be inside the skill folder and not be links."
            : `Case "${evalId}": fixture "fixtures/input" contains "sample.txt", a byte-for-byte copy of the ${storeVersion} skill's private examples store (evals/examples.json). The fixture would be copied into the workspace the AI can read. Remove the copy from the fixture.`;
        expect(await failureOf(initializeBenchmark(options))).toEqual({
          code: "INVALID_SUITE",
          message,
        });
        expect(await exists(project.base)).toBe(false);
      } else {
        await expect(initializeBenchmark(options)).resolves.toMatchObject({
          benchmarkId: "bench-1",
        });
      }
    },
  );

  it("refuses a non-file candidate examples store even without fixtures", async () => {
    const project = await makeProject();
    await mkdir(path.join(project.skillDir, "evals", "examples.json"));

    const error = await failureOf(
      initializeBenchmark({
        baseDir: project.base,
        makeId: () => "bench-1",
        skill: project.skill,
        suite: project.suite,
        settings: settings(),
      }),
    );

    expect(error).toEqual({
      code: "INVALID_SUITE",
      message:
        "Cannot check the candidate skill for copies of its private examples store (evals/examples.json): the examples store must be a readable regular file.",
    });
    expect(await exists(project.base)).toBe(false);
  });

  it("records the hash of what the model can see, not of the source with its evals", async () => {
    const project = await makeProject();
    const init = await initializeBenchmark({
      baseDir: project.base,
      makeId: () => "bench-1",
      skill: project.skill,
      suite: project.suite,
      settings: settings(),
    });
    const wholeFolder = (await hashTree(project.skillDir)).sha256;
    expect(init.manifest.skill.snapshotSha256).not.toBe(wholeFolder);
    expect(init.manifest.skill.snapshotSha256).toBe(project.skill.treeSha256);
    expect(init.manifest.skill.snapshotSha256).toBe(init.snapshot.treeSha256);
  });

  it("removes the folder when the skill cannot be copied, so a failed start leaves nothing", async () => {
    const project = await makeProject();
    await removeDirRobust(project.skillDir);
    const error = await failureOf(
      initializeBenchmark({
        baseDir: project.base,
        makeId: () => "bench-1",
        skill: project.skill,
        suite: project.suite,
        settings: settings(),
      }),
    );
    expect(error.message).not.toBe("");
    expect(await readdir(project.base)).toEqual([]);
  });

  it("removes the folder when the manifest is not valid", async () => {
    const project = await makeProject();
    const bad = { ...settings(), seed: -1 };
    await expect(
      initializeBenchmark({
        baseDir: project.base,
        makeId: () => "bench-1",
        skill: project.skill,
        suite: project.suite,
        settings: bad,
      }),
    ).rejects.toThrow();
    expect(await readdir(project.base)).toEqual([]);
  });
});

function outputFile(
  dir: string,
  relativePath: string,
  content: Buffer,
  status: OutputFile["status"],
  sha256 = sha256Hex(content),
): OutputFile {
  return {
    relativePath,
    absolutePath: path.join(dir, ...relativePath.split("/")),
    sha256,
    bytes: content.length,
    status,
  };
}

describe("saveOutputs", () => {
  it("copies created and modified files byte for byte, and skips unchanged ones", async () => {
    const root = await temp.make("outputs");
    const workspace = path.join(root, "ws");
    const binary = Buffer.from([0, 255, 254, 10, 13, 200]);
    await writeTree(workspace, {
      "report.json": '{"ok":true}',
      "nested/dir/notes.txt": "hello",
      "inventory.csv": "sku,n\nA,1\n",
    });
    await writeFile(path.join(workspace, "blob.bin"), binary);
    const outputs = [
      outputFile(workspace, "report.json", Buffer.from('{"ok":true}'), "created"),
      outputFile(workspace, "nested/dir/notes.txt", Buffer.from("hello"), "modified"),
      outputFile(workspace, "blob.bin", binary, "created"),
      outputFile(workspace, "inventory.csv", Buffer.from("sku,n\nA,1\n"), "unchanged"),
    ];
    const destination = path.join(root, "out");

    const result = await saveOutputs(destination, outputs);

    expect([...result.saved].sort()).toEqual(["blob.bin", "nested/dir/notes.txt", "report.json"]);
    expect(result.warnings).toEqual([]);
    expect(await readFile(path.join(destination, "blob.bin"))).toEqual(binary);
    expect(await readFile(path.join(destination, "nested", "dir", "notes.txt"), "utf8")).toBe(
      "hello",
    );
    expect(await exists(path.join(destination, "inventory.csv"))).toBe(false);
  });

  it("creates nothing when no file changed", async () => {
    const root = await temp.make("outputs");
    const workspace = path.join(root, "ws");
    await writeTree(workspace, { "inventory.csv": "x" });
    const destination = path.join(root, "out");
    const result = await saveOutputs(destination, [
      outputFile(workspace, "inventory.csv", Buffer.from("x"), "unchanged"),
    ]);
    expect(result.saved.size).toBe(0);
    expect(await exists(destination)).toBe(false);
  });

  it("removes a copy that does not match its hash and says so", async () => {
    const root = await temp.make("outputs");
    const workspace = path.join(root, "ws");
    await writeTree(workspace, { "report.json": "{}", "other.txt": "fine" });
    const destination = path.join(root, "out");
    const result = await saveOutputs(destination, [
      outputFile(workspace, "report.json", Buffer.from("{}"), "created", "0".repeat(64)),
      outputFile(workspace, "other.txt", Buffer.from("fine"), "created"),
    ]);
    expect([...result.saved]).toEqual(["other.txt"]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/report\.json.*hash/);
    expect(await exists(path.join(destination, "report.json"))).toBe(false);
  });

  it("reports a file it cannot read and still saves the rest", async () => {
    const root = await temp.make("outputs");
    const workspace = path.join(root, "ws");
    await writeTree(workspace, { "present.txt": "here" });
    const destination = path.join(root, "out");
    const result = await saveOutputs(destination, [
      outputFile(workspace, "gone.txt", Buffer.from("x"), "created"),
      outputFile(workspace, "present.txt", Buffer.from("here"), "created"),
    ]);
    expect([...result.saved]).toEqual(["present.txt"]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/Could not save gone\.txt/);
  });

  it("refuses a path that would leave the outputs folder", async () => {
    const root = await temp.make("outputs");
    const workspace = path.join(root, "ws");
    await writeTree(workspace, { "secret.txt": "x" });
    const destination = path.join(root, "trial", "outputs");
    const result = await saveOutputs(destination, [
      {
        ...outputFile(workspace, "secret.txt", Buffer.from("x"), "created"),
        relativePath: "../escape.txt",
      },
    ]);
    expect(result.saved.size).toBe(0);
    expect(result.warnings[0]).toMatch(/Could not save \.\.\/escape\.txt/);
    expect(await exists(path.join(root, "trial", "escape.txt"))).toBe(false);
  });
});

describe("writeTrialArtifacts", () => {
  it("writes the four files and leaves no temporary file behind", async () => {
    const built = await buildBenchmark(
      (entry) => entry.evalId !== "exec-1" || entry.trial !== 1 || entry.arm !== "with_skill",
    );
    const folder = path.join(built.dir, "cases", "exec-1", "with_skill", "trial-001");
    expect((await readdir(folder)).sort()).toEqual([
      "events.jsonl",
      "grading.json",
      "run.json",
      "transcript.md",
    ]);
    const record = runRecordSchema.parse(
      JSON.parse(await readFile(path.join(folder, "run.json"), "utf8")),
    );
    const grading = gradingSchema.parse(
      JSON.parse(await readFile(path.join(folder, "grading.json"), "utf8")),
    );
    expect(record.runId).toBe("bench-1/exec-1/with_skill/trial-001");
    expect(grading.kind).toBe("execution");
  });

  it("writes run.json last, so a trial that stopped part-way has none", async () => {
    const built = await buildBenchmark(() => true);
    const result = execTrial({ evalId: "exec-1", trial: 1 });
    const paths = trialPaths(built.dir, "exec-1", "with_skill", 1);
    // A directory where transcript.md belongs makes the third write fail.
    await mkdir(paths.transcriptFile, { recursive: true });
    const error = await failureOf(
      writeTrialArtifacts(paths, {
        record: result.run,
        grading: result.grading,
        events: "{}\n",
        transcript: "# t\n",
      }),
    );
    expect(error.code).toBe("ARTIFACT_EXISTS");
    expect(await exists(paths.gradingFile)).toBe(true);
    expect(await exists(paths.eventsFile)).toBe(true);
    expect(await exists(paths.runFile)).toBe(false);
  });

  it("never overwrites a trial that was already written", async () => {
    const built = await buildBenchmark(() => true);
    const result = execTrial({ evalId: "exec-1", trial: 1 });
    const paths = trialPaths(built.dir, "exec-1", "with_skill", 1);
    const artifacts = {
      record: result.run,
      grading: result.grading,
      events: "first\n",
      transcript: "t\n",
    };
    await writeTrialArtifacts(paths, artifacts);
    const error = await failureOf(writeTrialArtifacts(paths, { ...artifacts, events: "second\n" }));
    expect(error.code).toBe("ARTIFACT_EXISTS");
    expect(await readFile(paths.eventsFile, "utf8")).toBe("first\n");
  });
});

describe("readBenchmark", () => {
  it("reads back exactly what was written, in plan order", async () => {
    const built = await buildBenchmark();
    const loaded = await readBenchmark(built.dir);
    expect(loaded.manifest).toEqual(built.manifest);
    expect(loaded.suite.id).toBe("demo-suite");
    expect(loaded.interrupted).toEqual([]);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.trials).toEqual(built.written);
    expect(loaded.trials.map((t) => `${t.run.evalId}/${t.run.arm}/${t.run.trial}`)).toEqual(
      built.manifest.plan.map((p) => `${p.evalId}/${p.arm}/${p.trial}`),
    );
  });

  it("returns trials in plan order however they were written", async () => {
    const project = await makeProject();
    const init = await initializeBenchmark({
      baseDir: project.base,
      makeId: () => "bench-1",
      skill: project.skill,
      suite: project.suite,
      settings: settings(),
    });
    for (const entry of [...init.manifest.plan].reverse()) {
      await writeTrial(init.dir, init.manifest, resultFor(entry));
    }
    const loaded = await readBenchmark(init.dir);
    expect(loaded.trials.map((t) => `${t.run.evalId}/${t.run.arm}/${t.run.trial}`)).toEqual(
      init.manifest.plan.map((p) => `${p.evalId}/${p.arm}/${p.trial}`),
    );
  });

  it("produces something the analytics accepts", async () => {
    const built = await buildBenchmark();
    const loaded = await readBenchmark(built.dir);
    const summary = summarizeBenchmark({
      manifest: loaded.manifest,
      suite: loaded.suite,
      trials: loaded.trials,
      generatedAt: "2026-11-15T10:30:00.000Z",
    });
    expect(summary.benchmarkId).toBe("bench-1");
  });

  it("lists a trial folder without run.json as interrupted instead of reading it", async () => {
    const built = await buildBenchmark(
      (entry) => entry.evalId === "exec-1" && entry.arm === "with_skill" && entry.trial === 2,
    );
    const folder = path.join(built.dir, "cases", "exec-1", "with_skill", "trial-002");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "events.jsonl"), "{}\n");
    const loaded = await readBenchmark(built.dir);
    expect(loaded.interrupted).toEqual(["cases/exec-1/with_skill/trial-002"]);
    expect(loaded.trials).toHaveLength(PLAN.length - 1);
  });

  it("reports a trial that is in the plan but was never run as simply absent", async () => {
    const built = await buildBenchmark((entry) => entry.evalId === "t-neg");
    const loaded = await readBenchmark(built.dir);
    expect(loaded.interrupted).toEqual([]);
    expect(loaded.trials.some((t) => t.run.evalId === "t-neg")).toBe(false);
  });

  it("returns a trial that is not in the plan, so the analytics can refuse it", async () => {
    const built = await buildBenchmark();
    await writeTrial(built.dir, built.manifest, execTrial({ evalId: "exec-1", trial: 9 }));
    const loaded = await readBenchmark(built.dir);
    const last = loaded.trials.at(-1);
    expect(last?.run.trial).toBe(9);
    expect(() =>
      summarizeBenchmark({
        manifest: loaded.manifest,
        suite: loaded.suite,
        trials: loaded.trials,
        generatedAt: "2026-11-15T10:30:00.000Z",
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_ARTIFACT" }));
  });

  it("says when the folder does not exist or is not a benchmark", async () => {
    const root = await temp.make("read");
    const missing = await failureOf(readBenchmark(path.join(root, "nope")));
    expect(missing.code).toBe("NOT_FOUND");
    const empty = path.join(root, "empty");
    await mkdir(empty);
    const notABenchmark = await failureOf(readBenchmark(empty));
    expect(notABenchmark.code).toBe("INVALID_ARTIFACT");
    expect(notABenchmark.message).toMatch(/not a benchmark folder/);
  });

  it("explains a manifest that is not JSON", async () => {
    const built = await buildBenchmark(() => true);
    await writeFile(path.join(built.dir, "manifest.json"), "{ not json");
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/manifest\.json is not valid JSON/);
  });

  it("names the version when an artifact was written by another one", async () => {
    const built = await buildBenchmark(() => true);
    await editJson(path.join(built.dir, "manifest.json"), (m) => {
      m.schemaVersion = 2;
      m.tasteJudge = { mode: "human" };
    });
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/schemaVersion 2.*reads 1/);
  });

  it("lists what is wrong with a malformed manifest, and how many more there are", async () => {
    const built = await buildBenchmark(() => true);
    await writeFile(path.join(built.dir, "manifest.json"), JSON.stringify({ schemaVersion: 1 }));
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/does not have the expected format/);
    expect(error.message).toMatch(/- benchmarkId:/);
    expect(error.message).toMatch(/and \d+ more/);
  });

  it("refuses a case id in the plan that could point outside the benchmark", async () => {
    const built = await buildBenchmark(() => true);
    await editJson(path.join(built.dir, "manifest.json"), (m) => {
      const plan = m.plan as Array<Record<string, unknown>>;
      const first = plan[0];
      if (first) first.evalId = "../../outside";
    });
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/plan\.0\.evalId/);
  });

  it("refuses a suite that changed after the run", async () => {
    const built = await buildBenchmark(() => true);
    const file = path.join(built.dir, "suite.snapshot.json");
    await writeFile(file, `${await readFile(file, "utf8")}\n`);
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/does not match the hash/);
  });

  it.each([
    { archived: false, tasteJudge: { mode: "human" } },
    { archived: true, tasteJudge: null },
  ])(
    "refuses a saved manifest with tasteJudge (legacy: $archived)",
    async ({ archived, tasteJudge }) => {
      const { dir } = await buildBenchmark(() => true);
      await editJson(path.join(dir, "manifest.json"), (manifest) => {
        if (archived) {
          manifest.baseline = null;
          delete manifest.reportFormat;
        }
        manifest.tasteJudge = tasteJudge;
      });

      await expect(readBenchmark(dir)).rejects.toMatchObject({
        code: "INVALID_ARTIFACT",
        message: expect.stringMatching(/manifest\.json.*tasteJudge.*not supported yet/),
      });
    },
  );

  it("refuses an archived suite with a taste check even when its hash matches", async () => {
    const { dir, manifest } = await buildBenchmark(() => true);
    const snapshot = JSON.stringify({
      ...SUITE_FILE,
      cases: SUITE_FILE.cases.map((testCase) =>
        testCase.kind === "execution"
          ? { ...testCase, assertions: [{ id: "sounds-like-me", type: "taste" }] }
          : testCase,
      ),
    });
    await writeFile(path.join(dir, manifest.suite.snapshotFile), snapshot);
    await writeFile(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        ...manifest,
        suite: { ...manifest.suite, sha256: sha256Hex(snapshot) },
      }),
    );

    await expect(readBenchmark(dir)).rejects.toMatchObject({
      code: "INVALID_ARTIFACT",
      message: expect.stringContaining(
        'suite.snapshot.json: case "exec-1" assertion "sounds-like-me": taste checks are not supported yet',
      ),
    });
  });

  it("refuses a taste assertion in trial grading even when the archived suite has none", async () => {
    const { dir } = await buildBenchmark(
      (entry) => entry.evalId !== "exec-1" || entry.arm !== "with_skill" || entry.trial !== 1,
    );
    const paths = trialPaths(dir, "exec-1", "with_skill", 1);
    await editJson(paths.gradingFile, (grading) => {
      grading.assertions = [{ id: "tone", type: "taste", passed: true, message: "OK" }];
      grading.passedCount = 1;
      grading.totalCount = 1;
    });

    await expect(readBenchmark(dir)).rejects.toMatchObject({
      code: "INVALID_ARTIFACT",
      message:
        "cases/exec-1/with_skill/trial-001/grading.json: taste assertions are not supported yet in this version of Skillforge.",
    });
  });

  it("refuses a run.json that has no grading.json beside it", async () => {
    const built = await buildBenchmark();
    await rm(path.join(built.dir, "cases", "t-pos", "with_skill", "trial-001", "grading.json"));
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/cases\/t-pos\/with_skill\/trial-001\/grading\.json is missing/);
  });

  it("refuses a record that does not belong to the folder it is in", async () => {
    const built = await buildBenchmark();
    const withFolder = path.join(built.dir, "cases", "exec-1", "with_skill", "trial-001");
    const withoutFolder = path.join(built.dir, "cases", "exec-1", "without_skill", "trial-001");
    await writeFile(
      path.join(withoutFolder, "run.json"),
      await readFile(path.join(withFolder, "run.json")),
    );
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/cases\/exec-1\/without_skill\/trial-001 does not match/);
    expect(error.message).toMatch(/it records arm with_skill/);
  });

  it("refuses a trial that belongs to a different benchmark", async () => {
    const built = await buildBenchmark();
    const file = path.join(built.dir, "cases", "t-pos", "with_skill", "trial-001", "run.json");
    await editJson(file, (r) => {
      r.benchmarkId = "someone-elses";
    });
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/belongs to benchmark someone-elses/);
  });

  it("refuses a grading for the wrong kind of case", async () => {
    const built = await buildBenchmark();
    const file = path.join(built.dir, "cases", "t-pos", "with_skill", "trial-001", "grading.json");
    await writeFile(file, JSON.stringify(execTrial({ evalId: "t-pos" }).grading));
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(
      /its grading is for a execution case but the run is a trigger case/,
    );
  });

  it("refuses a trial folder name that skillforge does not write", async () => {
    const built = await buildBenchmark();
    const from = path.join(built.dir, "cases", "t-pos", "with_skill", "trial-001");
    const to = path.join(built.dir, "cases", "t-pos", "with_skill", "trial-0001");
    await mkdir(to);
    await writeFile(path.join(to, "run.json"), await readFile(path.join(from, "run.json")));
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/trial-0001 is not a trial folder name/);
  });

  it("refuses a file that is a link", async ({ skip }) => {
    const built = await buildBenchmark();
    const folder = path.join(built.dir, "cases", "t-pos", "with_skill", "trial-001");
    const outside = path.join(await temp.make("outside"), "elsewhere.json");
    await writeFile(outside, await readFile(path.join(folder, "run.json")));
    await rm(path.join(folder, "run.json"));
    if (!(await tryLinkFile(outside, path.join(folder, "run.json"))))
      skip("cannot create a file link here");
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("LINK_REFUSED");
  });

  it("refuses an artifact that is not a regular file", async () => {
    const built = await buildBenchmark();
    const file = path.join(built.dir, "cases", "t-pos", "with_skill", "trial-001", "run.json");
    await rm(file);
    await mkdir(file);
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("LINK_REFUSED");
    expect(error.message).toMatch(/run\.json is not a regular file/);
  });

  it("refuses a folder that is a link rather than skipping its trials", async ({ skip }) => {
    const built = await buildBenchmark();
    const real = path.join(built.dir, "cases", "t-neg", "with_skill");
    const moved = path.join(await temp.make("moved"), "with_skill");
    await mkdir(moved);
    await removeDirRobust(real);
    if (!(await tryLinkDir(moved, real))) skip("cannot create a directory link here");
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("LINK_REFUSED");
  });

  it.for(["cases", "comparisons"])(
    "refuses a linked %s root before scanning it",
    async (part, { skip }) => {
      const { dir } = await buildBenchmark(() => true);
      const target = await temp.make("outside");
      if (!(await tryLinkDir(target, path.join(dir, part))))
        skip("cannot create a directory link here");
      await expect(readBenchmark(dir)).rejects.toMatchObject({ code: "LINK_REFUSED" });
    },
  );

  it("refuses an artifact above the size limit", async () => {
    const built = await buildBenchmark();
    const file = path.join(built.dir, "cases", "t-pos", "with_skill", "trial-001", "run.json");
    await writeFile(file, " ".repeat(5 * 1024 * 1024 + 1));
    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toMatch(/byte limit/);
  });

  it.each(["with_skill", "previous_skill"] as const)(
    "warns on a mismatched %s name or tree hash without changing the grade",
    async (arm) => {
      const { dir, manifest } = await buildVersionComparison();
      for (const entry of manifest.plan) await writeTrial(dir, manifest, resultFor(entry));
      const original = await readBenchmark(dir);
      expect(original.warnings).toEqual([]);
      const file = trialPaths(dir, "exec-1", arm, 1).runFile;
      const other = arm === "with_skill" ? manifest.baseline : manifest.skill;
      const name = manifest.skill.name;
      for (const [field, patch] of [
        ["skillName", { skillName: null }],
        ["skillSha256", { skillName: name, skillSha256: other?.snapshotSha256 }],
      ] as const) {
        await editJson(file, (record) => Object.assign(record, patch));
        const loaded = await readBenchmark(dir);
        expect(loaded.warnings).toHaveLength(1);
        expect(loaded.warnings[0]).toContain(`exec-1/${arm}/trial-001`);
        expect(loaded.warnings[0]).toContain(field);
        expect(loaded.trials.map((t) => t.grading)).toEqual(original.trials.map((t) => t.grading));
        expect(loaded.trials.every((t) => t.run.validForScoring)).toBe(true);
      }
    },
  );

  it("checks a candidate without a version comparison, but not a no-skill record", async () => {
    const { dir } = await buildBenchmark();
    for (const arm of ["with_skill", "without_skill"] as const) {
      await editJson(trialPaths(dir, "exec-1", arm, 1).runFile, (r) => {
        r.skillName = "another-skill";
        r.skillSha256 = null;
      });
    }
    const { warnings } = await readBenchmark(dir);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("exec-1/with_skill/trial-001");
    expect(warnings[0]).toMatch(/skillName.*skillSha256/);
  });

  it("warns about a changed baseline resource, even when SKILL.md is unchanged", async () => {
    const init = await buildVersionComparison();
    const loaded = await readBenchmark(init.dir);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.manifest.baseline?.storeSnapshotId).toBeNull();
    const guide = path.join(
      init.dir,
      BASELINE_SNAPSHOT_DIR,
      "demo-skill",
      "references",
      "guide.md",
    );
    await writeFile(guide, "# Tampered guide\n");
    expect((await readBenchmark(init.dir)).warnings).toEqual([
      "The baseline snapshot no longer matches the hash in the manifest, so it may have been changed after the run.",
    ]);
  });

  it("warns without following a linked baseline snapshot, even when its files verify", async ({
    skip,
  }) => {
    const init = await buildVersionComparison();
    const root = path.join(init.dir, BASELINE_SNAPSHOT_DIR);
    const moved = path.join(await temp.make("moved-baseline"), BASELINE_SNAPSHOT_DIR);
    await rename(root, moved);
    if (!(await tryLinkDir(moved, root))) skip("cannot create a directory link here");
    expect((await readBenchmark(init.dir)).warnings).toEqual([
      "The baseline snapshot could not be verified: baseline.snapshot/demo-skill is not a plain directory.",
    ]);
  });

  it("warns, rather than fails, when the candidate snapshot was changed after the run", async () => {
    const built = await buildBenchmark();
    await writeFile(
      path.join(built.dir, "candidate.snapshot", "demo-skill", "SKILL.md"),
      "changed",
    );
    const loaded = await readBenchmark(built.dir);
    expect(loaded.warnings).toHaveLength(1);
    expect(loaded.warnings[0]).toBe(
      "The candidate snapshot no longer matches the hash in the manifest, so it may have been changed after the run.",
    );
    expect(loaded.trials).toHaveLength(PLAN.length);
  });

  it("warns when the candidate snapshot is missing", async () => {
    const built = await buildBenchmark();
    await removeDirRobust(path.join(built.dir, "candidate.snapshot"));
    const loaded = await readBenchmark(built.dir);
    expect(loaded.warnings).toHaveLength(1);
    expect(loaded.warnings[0]).toMatch(/could not be verified/);
  });
});

describe("blind comparison records", () => {
  const GRADER = "gpt-grader";

  function comparison(overrides: Partial<Comparison> = {}): Comparison {
    return {
      schemaVersion: 1,
      evalId: "exec-1",
      trial: 1,
      labels: { A: "without_skill", B: "with_skill" },
      winner: "B",
      preferred: "with_skill",
      reasoning: "B has the right total.",
      error: null,
      comparator: {
        model: GRADER,
        record: "model-grading/sessions/03-compare-exec-1-trial-001",
        status: "completed",
        usable: true,
        wallTimeMs: 1200,
        premiumRequests: 0.33,
      },
      ...overrides,
    };
  }

  /** The demo benchmark, with a blind comparison in its plan. */
  async function buildCompared(): Promise<Built> {
    const project = await makeProject();
    const init = await initializeBenchmark({
      baseDir: project.base,
      makeId: () => "bench-1",
      skill: project.skill,
      suite: project.suite,
      settings: { ...settings(), blindComparison: { model: GRADER } },
    });
    const written: TrialResult[] = [];
    for (const entry of init.manifest.plan) {
      written.push(await writeTrial(init.dir, init.manifest, resultFor(entry)));
    }
    return { ...project, ...init, written };
  }

  it("lays a comparison out under comparisons/<case>/<trial> and reads it back in plan order", async () => {
    const built = await buildCompared();
    const second = comparison({
      trial: 2,
      labels: { A: "with_skill", B: "without_skill" },
      winner: "tie",
      preferred: "tie",
    });
    await writeComparison(built.dir, second);
    await writeComparison(built.dir, comparison());

    expect(comparisonPaths(built.dir, "exec-1", 2).relativeDir).toBe(
      "comparisons/exec-1/trial-002",
    );
    expect(
      await exists(path.join(built.dir, "comparisons", "exec-1", "trial-001", "comparison.json")),
    ).toBe(true);
    const loaded = await readBenchmark(built.dir);
    expect(loaded.manifest.blindComparison).toEqual({ model: GRADER });
    expect(loaded.comparisons).toEqual([comparison(), second]);
    expect(loaded.warnings).toEqual([]);
  });

  it("keeps a comparison that gave no usable answer, with why", async () => {
    const built = await buildCompared();
    const failed = comparison({
      winner: null,
      preferred: null,
      reasoning: null,
      error: { code: "INVALID_ARTIFACT", message: "The comparator did not write comparison.json." },
    });
    await writeComparison(built.dir, failed);

    expect((await readBenchmark(built.dir)).comparisons).toEqual([failed]);
  });

  it("never overwrites a comparison", async () => {
    const built = await buildCompared();
    await writeComparison(built.dir, comparison());

    const error = await failureOf(
      writeComparison(built.dir, comparison({ winner: "A", preferred: "without_skill" })),
    );
    expect(error.code).toBe("ARTIFACT_EXISTS");
  });

  it("warns about a comparison folder that holds no comparison, instead of reading it", async () => {
    const built = await buildCompared();
    await mkdir(path.join(built.dir, "comparisons", "exec-1", "trial-002"), { recursive: true });

    const loaded = await readBenchmark(built.dir);
    expect(loaded.comparisons).toEqual([]);
    expect(loaded.warnings).toEqual([
      "comparisons/exec-1/trial-002 has no comparison.json: that comparison did not finish.",
    ]);
  });

  it("refuses a comparison that does not match its folder", async () => {
    const built = await buildCompared();
    await writeComparison(built.dir, comparison());
    await editJson(
      path.join(built.dir, "comparisons", "exec-1", "trial-001", "comparison.json"),
      (value) => {
        value.trial = 2;
      },
    );

    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toContain(
      "comparisons/exec-1/trial-001 does not match its place in the benchmark: it records trial 2.",
    );
  });

  it("refuses a comparison of an arm the benchmark did not run", async () => {
    const built = await buildCompared();
    await writeComparison(
      built.dir,
      comparison({ labels: { A: "previous_skill", B: "with_skill" }, preferred: "with_skill" }),
    );

    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toContain("it compares previous_skill, which the benchmark did not run");
  });

  it("refuses comparisons in a benchmark that planned none", async () => {
    const built = await buildBenchmark();
    await writeComparison(built.dir, comparison());

    const error = await failureOf(readBenchmark(built.dir));
    expect(error.code).toBe("INVALID_ARTIFACT");
    expect(error.message).toContain("holds blind comparisons, and its manifest planned none");
  });

  it("requires a planned execution trial for both sides of a comparison", async () => {
    const built = await buildCompared();
    await writeComparison(built.dir, comparison());
    await editJson(path.join(built.dir, "manifest.json"), (m) => {
      m.plan = built.manifest.plan.filter(
        (entry) =>
          !(entry.evalId === "exec-1" && entry.trial === 1 && entry.arm === "without_skill"),
      );
    });
    await expect(readBenchmark(built.dir)).rejects.toThrow(/without_skill.*not in the plan/);
  });

  it.each([
    [{ labels: { A: "with_skill", B: "with_skill" } }, "labels"],
    [{ labels: { A: "without_skill", B: "previous_skill" } }, "labels"],
    [{ preferred: "without_skill" }, "preferred"],
    [{ winner: "tie" }, "preferred"],
    [{ winner: null }, "winner"],
    [{ error: { code: "TIMEOUT", message: "late" } }, "winner"],
  ] as const)("refuses a record that contradicts itself: %j", (overrides, where) => {
    const parsed = comparisonSchema.safeParse(comparison(overrides as Partial<Comparison>));

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join("."))).toContain(where);
  });
});

describe("readTrialTranscript", () => {
  const trial = { evalId: "t-pos", arm: "with_skill", trial: 1 } as const;
  const fileOf = (built: Built) =>
    trialPaths(built.dir, trial.evalId, trial.arm, trial.trial).transcriptFile;

  it("returns the whole transcript when it fits, and says it was not cut", async () => {
    const built = await buildBenchmark();
    expect(await readTrialTranscript(built.dir, trial, 1024)).toEqual({
      text: "# Transcript\n",
      truncated: false,
    });
  });

  it("cuts a longer transcript at the limit and says so, but not one that is exactly the limit", async () => {
    const built = await buildBenchmark();
    await writeFile(fileOf(built), "a".repeat(100));
    expect(await readTrialTranscript(built.dir, trial, 40)).toEqual({
      text: "a".repeat(40),
      truncated: true,
    });
    expect(await readTrialTranscript(built.dir, trial, 100)).toEqual({
      text: "a".repeat(100),
      truncated: false,
    });
  });

  it("shows a character cut in half as the replacement character instead of failing", async () => {
    const built = await buildBenchmark();
    await writeFile(fileOf(built), "é".repeat(100));
    const read = await readTrialTranscript(built.dir, trial, 41);
    expect(read).toEqual({ text: `${"é".repeat(20)}\u{fffd}`, truncated: true });
  });

  it("is null for a trial that has no transcript, and for one that was never run", async () => {
    const built = await buildBenchmark();
    await rm(fileOf(built));
    expect(await readTrialTranscript(built.dir, trial, 1024)).toBeNull();
    expect(await readTrialTranscript(built.dir, { ...trial, trial: 9 }, 1024)).toBeNull();
  });

  it("refuses a transcript that is not a regular file, and names it", async () => {
    const built = await buildBenchmark();
    await rm(fileOf(built));
    await mkdir(fileOf(built));
    const error = await failureOf(readTrialTranscript(built.dir, trial, 1024));
    expect(error.code).toBe("LINK_REFUSED");
    expect(error.message).toContain("cases/t-pos/with_skill/trial-001/transcript.md");
  });

  it("refuses a transcript that is a link rather than reading what it points at", async ({
    skip,
  }) => {
    const built = await buildBenchmark();
    const outside = path.join(await temp.make("outside"), "secret.md");
    await writeFile(outside, "not part of the benchmark");
    await rm(fileOf(built));
    if (!(await tryLinkFile(outside, fileOf(built)))) skip("cannot create a file link here");
    const error = await failureOf(readTrialTranscript(built.dir, trial, 1024));
    expect(error.code).toBe("LINK_REFUSED");
  });
});
