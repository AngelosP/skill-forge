import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { summarizeBenchmark, type TrialResult } from "../../src/evals/analytics.ts";
import {
  BENCHMARK_ID_PATTERN,
  type LoadedBenchmark,
  readBenchmark,
  runIdOf,
  trialPaths,
} from "../../src/evals/artifacts.ts";
import {
  type ExecuteOptions,
  executeBenchmark,
  type ProgressEvent,
} from "../../src/evals/executor.ts";
import { buildPlan } from "../../src/evals/plan.ts";
import { homePlaceholder } from "../../src/evals/scrub.ts";
import { loadSuite } from "../../src/evals/suite.ts";
import { finalizeBenchmark } from "../../src/reporting/benchmark.ts";
import type {
  ActivatedSkill,
  AgentRunRequest,
  AgentRunResult,
  CleanupReport,
  PreflightReport,
  RunStatus,
} from "../../src/runtime/copilot/types.ts";
import { type Arm, BASELINE_SNAPSHOT_DIR, SKILL_SNAPSHOT_DIR } from "../../src/schemas/run.ts";
import { type LoadedSkill, loadSkill } from "../../src/skills/repository.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { canonicalize, toPosix } from "../../src/utils/paths.ts";
import { builtinSkillEntry, type FakeScript } from "../support/fake-port.ts";
import { failRemovalUnder } from "../support/fs-stub.ts";
import {
  DEMO_MODEL,
  executeDeps as deps,
  fakeRuntime,
  listDir,
  makeBaseline,
  makeProject,
  executeOptions as options,
  type Project,
  runResult,
  stubRunner,
} from "../support/project.ts";
import { preflightReport } from "../support/results.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const VERSION_ARMS = ["with_skill", "previous_skill"] as const;

async function previousSkill(
  project: Project,
  dir = path.join(project.root, "previous", project.skill.name),
): Promise<LoadedSkill> {
  await writeTree(dir, {
    "SKILL.md": `---\nname: ${path.basename(dir)}\ndescription: Use for earlier demo reports.\n---\n# Earlier version\n`,
    "evals/old-suite.json": "{}",
  });
  return loadSkill(dir);
}

async function rejection(promise: Promise<unknown>): Promise<SkillforgeError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`nothing at index ${index} of ${items.length}`);
  return item;
}

function trialOf(loaded: LoadedBenchmark, evalId: string, arm: Arm, trial = 1): TrialResult {
  const found = loaded.trials.find(
    (candidate) =>
      candidate.run.evalId === evalId && candidate.run.arm === arm && candidate.run.trial === trial,
  );
  if (!found) throw new Error(`no recorded trial ${evalId}/${arm}/${trial}`);
  return found;
}

/** Every text file of a benchmark that the tool wrote itself, leaving out copies of the model's files. */
async function artifactTexts(runDir: string): Promise<Array<{ file: string; text: string }>> {
  const found: Array<{ file: string; text: string }> = [];
  for (const entry of await readdir(runDir, { recursive: true })) {
    const relative = entry.split(path.sep).join("/");
    if (relative.startsWith("candidate.snapshot") || /(^|\/)outputs(\/|$)/.test(relative)) continue;
    const full = path.join(runDir, entry);
    if ((await stat(full)).isFile())
      found.push({ file: relative, text: await readFile(full, "utf8") });
  }
  return found;
}

const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

describe("executeBenchmark with a stub runner", () => {
  it("runs a paired benchmark with a clean baseline and a workspace of its own for every trial", async () => {
    const project = await makeProject(temp);
    const atStart: string[][] = [];
    const { runner, requests } = stubRunner(async (request) => {
      atStart.push(await listDir(request.workspaceDir));
      const withSkill = request.expectedSkill !== undefined;
      const csv = await readFile(path.join(request.workspaceDir, "data.csv"), "utf8");
      const rows = csv.trim().split("\n").length - 1;
      await writeFile(
        path.join(request.workspaceDir, "report.json"),
        JSON.stringify({ total: withSkill ? rows : 0 }),
      );
      return runResult(request, withSkill);
    });
    const events: ProgressEvent[] = [];

    const result = await executeBenchmark(
      options(project, { repeats: 2 }),
      deps(project, runner, { onProgress: (event) => events.push(event) }),
    );

    expect(result).toMatchObject({
      planned: 4,
      recorded: 4,
      invalid: 0,
      aborted: false,
      warnings: [],
    });
    expect(result.benchmarkId).toMatch(BENCHMARK_ID_PATTERN);
    expect(result.runDir).toBe(path.join(await canonicalize(project.base), result.benchmarkId));

    // What each arm was offered: the baseline gets no skill and expects none.
    for (const request of requests) {
      expect(request).toMatchObject({
        model: DEMO_MODEL,
        activationMode: "auto",
        permissionPolicy: "sandboxed-write",
        toolsProfile: "read-write",
        maxWallTimeMs: 5_000,
      });
    }
    const withSkill = requests.filter((request) => request.expectedSkill !== undefined);
    const baseline = requests.filter((request) => request.expectedSkill === undefined);
    expect([withSkill.length, baseline.length]).toEqual([2, 2]);
    for (const request of baseline) {
      expect(request.skillPaths).toEqual([]);
      expect(request.expectedCatalog).toEqual([]);
      expect("expectedSkill" in request).toBe(false);
    }
    const snapshots = path.join(result.runDir, "candidate.snapshot");
    for (const request of withSkill) {
      const skillMdPath = path.join(snapshots, "demo-skill", "SKILL.md");
      expect(request.skillPaths).toEqual([snapshots]);
      expect(request.expectedSkill).toEqual({ name: "demo-skill", skillMdPath });
      expect(request.expectedCatalog).toEqual([{ name: "demo-skill", skillMdPath }]);
    }

    // No shared filesystem effects: every trial began with only the fixture, in folders of its own.
    expect(atStart).toEqual([["data.csv"], ["data.csv"], ["data.csv"], ["data.csv"]]);
    expect(new Set(requests.map((request) => request.workspaceDir)).size).toBe(4);
    expect(new Set(requests.map((request) => request.runtimeHomeDir)).size).toBe(4);
    expect(await listDir(project.sandboxRoot)).toEqual([]);

    // The trials ran in the order the manifest records.
    const loaded = await readBenchmark(result.runDir);
    expect(requests.map((request) => request.runId)).toEqual(
      loaded.manifest.plan.map((entry) =>
        runIdOf(result.benchmarkId, entry.evalId, entry.arm, entry.trial),
      ),
    );
    expect(loaded.manifest).toMatchObject({
      kind: "eval",
      model: DEMO_MODEL,
      activationMode: "auto",
      repeats: 2,
      seed: 7,
      concurrency: 1,
      arms: ["with_skill", "without_skill"],
      tool: { name: "skillforge", version: "0.0.0-test" },
      runtime: { sdkVersion: "1.0.34", runtimeVersion: "1.0.112", protocolVersion: 3 },
    });

    expect(loaded.warnings).toEqual([]);
    expect(loaded.interrupted).toEqual([]);
    for (const trial of [1, 2]) {
      const mine = trialOf(loaded, "exec-1", "with_skill", trial);
      expect(mine.run).toMatchObject({
        status: "completed",
        validForScoring: true,
        skillName: "demo-skill",
        activation: { verdict: "invoked" },
        isolation: { sourceFixtureUnchanged: true, snapshotUnchanged: true },
      });
      expect(mine.run.activatedSkills.map((skill) => skill.name)).toEqual(["demo-skill"]);
      expect(mine.grading).toMatchObject({ kind: "execution", graded: true, passed: true });
      expect(mine.run.outputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "report.json", status: "created", saved: true }),
          expect.objectContaining({ path: "data.csv", status: "unchanged", saved: false }),
        ]),
      );

      const theirs = trialOf(loaded, "exec-1", "without_skill", trial);
      expect(theirs.run).toMatchObject({
        status: "completed",
        validForScoring: true,
        skillName: null,
        skillSha256: null,
        activation: { verdict: "not_invoked" },
        activatedSkills: [],
        isolation: { sourceFixtureUnchanged: true, snapshotUnchanged: null },
      });
      expect(theirs.run.catalog.expected).toEqual([]);
      expect(theirs.grading).toMatchObject({ kind: "execution", graded: true, passed: false });

      // Each arm's saved output is its own file; the unchanged fixture file is not copied.
      const mineSaved = trialPaths(result.runDir, "exec-1", "with_skill", trial).outputsDir;
      const theirsSaved = trialPaths(result.runDir, "exec-1", "without_skill", trial).outputsDir;
      expect(await listDir(mineSaved)).toEqual(["report.json"]);
      expect(await readFile(path.join(mineSaved, "report.json"), "utf8")).toBe('{"total":2}');
      expect(await readFile(path.join(theirsSaved, "report.json"), "utf8")).toBe('{"total":0}');
    }

    expect(events[0]).toMatchObject({
      type: "plan",
      total: 4,
      cases: 1,
      repeats: 2,
      runDir: result.runDir,
    });
    expect(events.slice(1).map((event) => event.type)).toEqual(
      Array.from({ length: 4 }, () => ["trial-start", "trial-done"]).flat(),
    );
    expect(
      summarizeBenchmark({
        manifest: loaded.manifest,
        suite: loaded.suite,
        trials: loaded.trials,
        generatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toMatchObject({ status: "complete", progress: { planned: 4, recorded: 4, missing: 0 } });
  });

  it("measures activation in a trigger benchmark", async () => {
    const project = await makeProject(temp);
    const { runner, requests } = stubRunner(async (request) =>
      runResult(request, request.prompt.includes("report")),
    );

    const result = await executeBenchmark(
      options(project, { kind: "trigger", arms: ["with_skill"], repeats: 2 }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ planned: 4, recorded: 4, invalid: 0 });
    const loaded = await readBenchmark(result.runDir);
    const outcomes = loaded.trials.map(
      (trial) =>
        `${trial.run.evalId}:${trial.grading.kind === "trigger" ? trial.grading.outcome : "?"}`,
    );
    expect(outcomes.toSorted()).toEqual(["t-neg:TN", "t-neg:TN", "t-pos:TP", "t-pos:TP"]);
    for (const request of requests) expect(request.expectedSkill?.name).toBe("demo-skill");
  });

  it("marks a baseline trial invalid when a skill was activated in it", async () => {
    const project = await makeProject(temp);
    const intruder: ActivatedSkill = {
      name: "other-skill",
      path: "somewhere/other-skill/SKILL.md",
      contentSha256: sha256Hex("other"),
      timestamp: "2026-01-01T00:00:01.000Z",
      trigger: "agent-invoked",
      source: "custom",
      eventId: "evt-9",
      invokedAtTurn: 1,
      matchesExpected: false,
    };
    const { runner } = stubRunner(async (request) =>
      request.expectedSkill
        ? runResult(request, true)
        : runResult(request, false, {
            activatedSkills: [intruder],
            activation: {
              verdict: "not_invoked",
              reason: "Only an unrelated skill was invoked.",
              expected: null,
              matching: [],
              unrelated: [intruder],
              firstToolCall: { tool: "skill", skill: "other-skill" },
              firstToolVerdict: {
                verdict: "not_invoked",
                reason: "Only an unrelated skill was invoked.",
              },
            },
          }),
    );

    const result = await executeBenchmark(options(project), deps(project, runner));

    expect(result).toMatchObject({ planned: 2, recorded: 2, invalid: 1 });
    const loaded = await readBenchmark(result.runDir);
    const baseline = trialOf(loaded, "exec-1", "without_skill");
    expect(baseline.run.validForScoring).toBe(false);
    expect(baseline.run.invalidReasons.join(" ")).toMatch(/baseline was contaminated.*other-skill/);
    expect(baseline.grading).toMatchObject({ kind: "execution", graded: false, passed: null });
    expect(trialOf(loaded, "exec-1", "with_skill").run.validForScoring).toBe(true);
  });

  describe("an evaluation with the skill injected", () => {
    /** What the runtime reports when the skill was injected as `/name` would. */
    const injected = (request: AgentRunRequest): AgentRunResult => {
      const base = runResult(request, true);
      const evidence = base.activatedSkills.map((skill) => ({
        ...skill,
        trigger: "user-invoked" as const,
        invokedAtTurn: 0,
      }));
      return {
        ...base,
        activationMode: request.activationMode ?? "auto",
        activatedSkills: evidence,
        activation: {
          ...base.activation,
          verdict: evidence.length > 0 ? "forced" : base.activation.verdict,
          reason: "The skill was injected.",
          matching: evidence,
        },
      };
    };

    it("injects the skill into both versions' trials and records the mode", async () => {
      const project = await makeProject(temp);
      const baseline = await makeBaseline(project);
      const { runner, requests } = stubRunner(async (request) => injected(request));

      const result = await executeBenchmark(
        options(project, {
          arms: ["with_skill", "previous_skill"],
          baseline: { skill: baseline, storeSnapshotId: null },
          activationMode: "forced",
        }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ planned: 2, recorded: 2, invalid: 0 });
      expect(requests.map((request) => request.activationMode)).toEqual(["forced", "forced"]);
      const loaded = await readBenchmark(result.runDir);
      expect(loaded.manifest.activationMode).toBe("forced");
      for (const arm of ["with_skill", "previous_skill"] as const) {
        expect(trialOf(loaded, "exec-1", arm).run).toMatchObject({
          activationMode: "forced",
          validForScoring: true,
          activation: { verdict: "forced" },
        });
      }
    });

    it("never asks for an injection in the arm that is offered no skill", async () => {
      const project = await makeProject(temp);
      const { runner, requests } = stubRunner(async (request) => injected(request));

      const result = await executeBenchmark(
        options(project, { activationMode: "forced" }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ recorded: 2, invalid: 0 });
      const modes = requests.map((request) => [
        request.expectedSkill?.name ?? "(none)",
        request.activationMode,
      ]);
      expect(modes.toSorted()).toEqual([
        ["(none)", "auto"],
        ["demo-skill", "forced"],
      ]);
      const loaded = await readBenchmark(result.runDir);
      expect(trialOf(loaded, "exec-1", "without_skill").run).toMatchObject({
        activationMode: "auto",
        validForScoring: true,
        activation: { verdict: "not_invoked" },
      });
    });

    it("does not score a trial in which the runtime reported no injection", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) =>
        runResult(request, request.expectedSkill !== undefined, {
          activationMode: request.activationMode ?? "auto",
        }),
      );

      const result = await executeBenchmark(
        options(project, { activationMode: "forced" }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ recorded: 2, invalid: 1 });
      const loaded = await readBenchmark(result.runDir);
      const mine = trialOf(loaded, "exec-1", "with_skill");
      expect(mine.run).toMatchObject({ activationMode: "forced", validForScoring: false });
      expect(mine.run.invalidReasons).toEqual([
        "the skill was to be injected, and the runtime reported no injection (verdict invoked)",
      ]);
      expect(mine.grading).toMatchObject({ kind: "execution", graded: false });
    });

    it("records the mode on a trial whose session never started", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) => {
        if (request.expectedSkill) throw new Error("no session for you");
        return runResult(request, false);
      });

      const result = await executeBenchmark(
        options(project, { activationMode: "forced" }),
        deps(project, runner),
      );

      const loaded = await readBenchmark(result.runDir);
      expect(trialOf(loaded, "exec-1", "with_skill").run).toMatchObject({
        activationMode: "forced",
        validForScoring: false,
      });
      expect(result.invalid).toBe(1);
    });
  });

  describe("an earlier version of the skill as the baseline", () => {
    /** Writes what the candidate would (two rows) or what the earlier version would (none). */
    const versionRunner = () =>
      stubRunner(async (request) => {
        const candidate = request.skillPaths[0]?.endsWith("candidate.snapshot") === true;
        await writeFile(
          path.join(request.workspaceDir, "report.json"),
          JSON.stringify({ total: candidate ? 2 : 0 }),
        );
        return runResult(request, true);
      });

    it("offers each arm its own copy of a version and records which one every trial ran", async () => {
      const project = await makeProject(temp);
      const baseline = await makeBaseline(project);
      const { runner, requests } = versionRunner();

      const result = await executeBenchmark(
        options(project, {
          arms: ["with_skill", "previous_skill"],
          baseline: { skill: baseline, storeSnapshotId: null },
          repeats: 2,
        }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ planned: 4, recorded: 4, invalid: 0, warnings: [] });
      const candidateDir = path.join(result.runDir, "candidate.snapshot");
      const baselineDir = path.join(result.runDir, "baseline.snapshot");
      const offered = requests.map((request) => request.skillPaths);
      expect(offered.filter((paths) => paths[0] === candidateDir)).toHaveLength(2);
      expect(offered.filter((paths) => paths[0] === baselineDir)).toHaveLength(2);
      for (const request of requests) {
        const root = request.skillPaths[0] ?? "";
        const skillMdPath = path.join(root, "demo-skill", "SKILL.md");
        expect(request.skillPaths).toHaveLength(1);
        expect(request.expectedSkill).toEqual({ name: "demo-skill", skillMdPath });
        expect(request.expectedCatalog).toEqual([{ name: "demo-skill", skillMdPath }]);
      }
      expect((await hashTree(path.join(baselineDir, "demo-skill"))).sha256).toBe(
        baseline.treeSha256,
      );

      const loaded = await readBenchmark(result.runDir);
      expect(loaded.warnings).toEqual([]);
      expect(loaded.manifest.arms).toEqual(["with_skill", "previous_skill"]);
      expect(loaded.manifest.baseline).toEqual({
        name: "demo-skill",
        skillMdSha256: baseline.skillMdSha256,
        snapshotSha256: baseline.treeSha256,
        snapshotDir: "baseline.snapshot",
        storeSnapshotId: null,
      });
      for (const trial of [1, 2]) {
        const mine = trialOf(loaded, "exec-1", "with_skill", trial);
        expect(mine.run).toMatchObject({
          validForScoring: true,
          skillSha256: loaded.manifest.skill.snapshotSha256,
        });
        expect(mine.grading).toMatchObject({ kind: "execution", graded: true, passed: true });
        const old = trialOf(loaded, "exec-1", "previous_skill", trial);
        expect(old.run).toMatchObject({
          status: "completed",
          validForScoring: true,
          skillName: "demo-skill",
          skillSha256: baseline.treeSha256,
          skillMdSha256: baseline.skillMdSha256,
          activation: { verdict: "invoked" },
          isolation: { sourceFixtureUnchanged: true, snapshotUnchanged: true },
        });
        expect(old.grading).toMatchObject({ kind: "execution", graded: true, passed: false });
      }
      const summary = summarizeBenchmark({
        manifest: loaded.manifest,
        suite: loaded.suite,
        trials: loaded.trials,
        generatedAt: "2026-01-01T00:00:00.000Z",
      });
      expect(summary.execution?.comparison).toMatchObject({
        referenceArm: "previous_skill",
        nWithSkill: 2,
        nWithoutSkill: 2,
        passRateDelta: 1,
      });
    });

    it("refuses a comparison with an identical version rather than spending on chance", async () => {
      const project = await makeProject(temp);
      const same = await makeBaseline(project, {
        body: "# Demo\n\nRead data.csv and write report.json with the number of rows as total.\n",
      });
      const { runner, preflight } = versionRunner();
      await expect(
        executeBenchmark(
          options(project, {
            arms: ["with_skill", "previous_skill"],
            baseline: { skill: same, storeSnapshotId: null },
          }),
          deps(project, runner),
        ),
      ).rejects.toThrow("identical to the candidate");
      expect(preflight).not.toHaveBeenCalled();
    });

    it("marks an earlier-version trial invalid when its snapshot changes while it runs", async () => {
      const project = await makeProject(temp);
      const baseline = await makeBaseline(project);
      const { runner } = stubRunner(async (request) => {
        const skillMd = request.expectedSkill?.skillMdPath;
        if (!skillMd) throw new Error("both arms should be offered a skill");
        if (skillMd.includes("baseline.snapshot")) {
          await writeFile(skillMd, `${await readFile(skillMd, "utf8")}\nAn edit.\n`);
        }
        return runResult(request, true);
      });

      const result = await executeBenchmark(
        options(project, {
          arms: ["with_skill", "previous_skill"],
          baseline: { skill: baseline, storeSnapshotId: null },
        }),
        deps(project, runner),
      );

      const loaded = await readBenchmark(result.runDir);
      const old = trialOf(loaded, "exec-1", "previous_skill");
      expect(old.run.isolation.snapshotUnchanged).toBe(false);
      expect(old.run.validForScoring).toBe(false);
      expect(old.run.invalidReasons).toContain("the baseline snapshot changed while the trial ran");
      expect(loaded.warnings.join(" ")).toMatch(/baseline snapshot no longer matches/);
    });

    it("refuses arms and a baseline that do not go together, or a baseline of another skill", async () => {
      const project = await makeProject(temp);
      const baseline = await makeBaseline(project);
      const other = await makeBaseline(project, { name: "other-skill" });
      const { runner, preflight } = versionRunner();
      const attempts: Array<[Partial<ExecuteOptions>, RegExp]> = [
        [{ arms: ["with_skill", "previous_skill"] }, /exactly when the previous_skill arm/],
        [
          {
            arms: ["with_skill", "without_skill"],
            baseline: { skill: baseline, storeSnapshotId: null },
          },
          /exactly when the previous_skill arm/,
        ],
        [
          {
            arms: ["with_skill", "previous_skill"],
            baseline: { skill: other, storeSnapshotId: null },
          },
          /"other-skill" does not match the candidate name "demo-skill"/,
        ],
      ];

      for (const [overrides, message] of attempts) {
        const error = await rejection(
          executeBenchmark(options(project, overrides), deps(project, runner)),
        );
        expect(error.code).toBe("USAGE");
        expect(error.message).toMatch(message);
      }
      expect(preflight).not.toHaveBeenCalled();
    });
  });

  describe("file tools the permission policy was not asked about", () => {
    const ZERO = { sessionFolder: 0, inScope: 0, outside: 0 };

    it("marks a trial invalid, in either arm, when one ran outside the allowed folders", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) =>
        runResult(request, request.expectedSkill !== undefined, {
          mediation: {
            fileCalls: 2,
            mediated: 1,
            unmediated: { ...ZERO, outside: 1 },
            sessionFolderWrites: 0,
            calls: [{ tool: "view", place: "outside", path: "D:\\elsewhere\\notes.txt" }],
          },
        }),
      );

      const result = await executeBenchmark(options(project), deps(project, runner));

      expect(result).toMatchObject({ planned: 2, recorded: 2, invalid: 2 });
      const loaded = await readBenchmark(result.runDir);
      for (const arm of ["with_skill", "without_skill"] as const) {
        const { run, grading } = trialOf(loaded, "exec-1", arm);
        expect(run.validForScoring).toBe(false);
        expect(run.invalidReasons).toEqual([
          "the permission policy was not asked about 1 file-tool call that ran outside the allowed folders: view D:\\elsewhere\\notes.txt",
        ]);
        expect(run.mediation?.unmediated.outside).toBe(1);
        expect(grading).toMatchObject({ graded: false });
      }
    });

    it("keeps a trial valid when only the runtime's own session folder was used, records it and warns about a write", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) => {
        const sessionFolder = path.join(request.runtimeHomeDir, "session-state", "abc");
        return runResult(request, true, {
          mediation: {
            fileCalls: 5,
            mediated: 3,
            unmediated: { ...ZERO, sessionFolder: 2 },
            sessionFolderWrites: 1,
            calls: [
              {
                tool: "create",
                place: "session-folder",
                path: path.join(sessionFolder, "files", "report.json"),
              },
              { tool: "view", place: "session-folder", path: path.join(sessionFolder, "plan.md") },
            ],
          },
        });
      });

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ planned: 1, recorded: 1, invalid: 0 });
      const { run } = at((await readBenchmark(result.runDir)).trials, 0);
      expect(run.validForScoring).toBe(true);
      expect(run.mediation).toMatchObject({
        fileCalls: 5,
        mediated: 3,
        unmediated: { ...ZERO, sessionFolder: 2 },
        sessionFolderWrites: 1,
      });
      expect(run.mediation?.calls.map((entry) => [entry.tool, entry.place])).toEqual([
        ["create", "session-folder"],
        ["view", "session-folder"],
      ]);
      expect(run.warnings).toContain(
        "1 file-tool call wrote into the runtime's own session folder, which is not collected as outputs.",
      );
    });

    it("keeps the sandbox and the user's own folders out of what it records about those calls", async () => {
      const project = await makeProject(temp);
      let sandbox = "";
      const { runner } = stubRunner(async (request) => {
        sandbox = path.dirname(request.workspaceDir);
        return runResult(request, true, {
          mediation: {
            fileCalls: 2,
            mediated: 0,
            unmediated: { sessionFolder: 1, inScope: 0, outside: 1 },
            sessionFolderWrites: 1,
            calls: [
              {
                tool: "view",
                place: "outside",
                path: path.join(project.home, "Documents", "notes.txt"),
              },
              {
                tool: "create",
                place: "session-folder",
                path: path.join(request.runtimeHomeDir, "session-state", "abc", "files", "a.json"),
              },
            ],
          },
        });
      });

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner),
      );

      const once = (value: string) => JSON.stringify(value).slice(1, -1);
      const texts = await artifactTexts(result.runDir);
      const recorded =
        texts.find((entry) => entry.file.endsWith("with_skill/trial-001/run.json"))?.text ?? "";
      expect(recorded).toContain("<sandbox>");
      expect(recorded).toContain(homePlaceholder(process.platform));
      for (const { file, text } of texts) {
        for (const leaked of [sandbox, project.home, result.runDir]) {
          for (const spelling of [leaked, once(leaked), once(once(leaked))]) {
            expect(text, `${file} must not contain ${spelling}`).not.toContain(spelling);
          }
        }
      }
    });
  });

  it("marks a trial invalid when the source fixture changes while it runs", async () => {
    const project = await makeProject(temp);
    const { runner } = stubRunner(async (request) => {
      await writeFile(path.join(project.fixtureDir, "data.csv"), "sku,qty\nA,1\nB,2\nC,3\n");
      return runResult(request, true);
    });

    const result = await executeBenchmark(
      options(project, { arms: ["with_skill"] }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ planned: 1, recorded: 1, invalid: 1 });
    const { run, grading } = at((await readBenchmark(result.runDir)).trials, 0);
    expect(run.isolation.sourceFixtureUnchanged).toBe(false);
    expect(run.invalidReasons).toContain("the source fixture changed while the trial ran");
    expect(grading).toMatchObject({ graded: false });
  });

  it("marks a trial invalid when the candidate snapshot changes while it runs", async () => {
    const project = await makeProject(temp);
    const { runner } = stubRunner(async (request) => {
      const skillMd = request.expectedSkill?.skillMdPath;
      if (!skillMd) throw new Error("the with-skill arm should have a snapshot");
      await writeFile(
        skillMd,
        `${await readFile(skillMd, "utf8")}\nAn edit made during the trial.\n`,
      );
      return runResult(request, true);
    });

    const result = await executeBenchmark(
      options(project, { arms: ["with_skill"] }),
      deps(project, runner),
    );

    const { run } = at((await readBenchmark(result.runDir)).trials, 0);
    expect(run.isolation.snapshotUnchanged).toBe(false);
    expect(run).toMatchObject({ validForScoring: false });
    expect(run.invalidReasons).toContain("the candidate snapshot changed while the trial ran");
  });

  it("marks the previous-skill trial invalid when its snapshot changes during the trial", async () => {
    const project = await makeProject(temp);
    const baseline = { skill: await previousSkill(project), storeSnapshotId: null };
    const { runner } = stubRunner(async (request) => {
      if (request.runId.includes("/previous_skill/") && request.expectedSkill) {
        await writeFile(request.expectedSkill.skillMdPath, "changed");
      }
      return runResult(request, true);
    });
    const result = await executeBenchmark(
      options(project, { arms: VERSION_ARMS, baseline }),
      deps(project, runner),
    );
    expect(result).toMatchObject({ recorded: 2, invalid: 1 });
    const { run, grading } = trialOf(
      await readBenchmark(result.runDir),
      "exec-1",
      "previous_skill",
    );
    expect(run.isolation.snapshotUnchanged).toBe(false);
    expect(run.invalidReasons).toContain("the baseline snapshot changed while the trial ran");
    expect(grading).toMatchObject({ graded: false, passed: null });

    const warning =
      "The baseline snapshot no longer matches the hash in the manifest, so it may have been changed after the run.";
    const report = await finalizeBenchmark(result.runDir);
    expect(report.notes.warnings).toEqual([warning]);
    expect(await readFile(report.files.markdown, "utf8")).toContain(`- **Note:** ${warning}`);
  });

  it("records a trial whose session threw as invalid and carries on", async () => {
    const project = await makeProject(temp);
    const { runner, requests } = stubRunner(async (request, call) => {
      if (call === 0) throw new Error("the runtime exploded");
      return runResult(request, request.expectedSkill !== undefined);
    });

    const result = await executeBenchmark(options(project, { repeats: 2 }), deps(project, runner));

    expect(requests).toHaveLength(4);
    expect(result).toMatchObject({ planned: 4, recorded: 4, invalid: 1 });
    const loaded = await readBenchmark(result.runDir);
    const failed = at(loaded.trials, 0);
    expect(failed.run).toMatchObject({
      status: "failed",
      validForScoring: false,
      activation: { verdict: "unknown" },
      errors: [{ code: "INTERNAL", message: "Could not run the session: the runtime exploded" }],
      cleanup: { sandboxRemoved: true },
    });
    expect(failed.run.invalidReasons).toContain(
      "harness error: Could not run the session: the runtime exploded",
    );
    expect(failed.grading).toMatchObject({ graded: false });
    expect(loaded.trials.slice(1).every((trial) => trial.run.validForScoring)).toBe(true);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("does not call a session that threw a leftover: the runner throws only before it makes a runtime", async () => {
    const project = await makeProject(temp);
    const { runner } = stubRunner(async (request, call) => {
      if (call === 0) throw new Error("the runtime exploded");
      return runResult(request, request.expectedSkill !== undefined);
    });

    const result = await executeBenchmark(options(project, { repeats: 2 }), deps(project, runner));

    expect(result.leftovers).toEqual([]);
    const { run } = at((await readBenchmark(result.runDir)).trials, 0);
    expect(run.cleanup).toMatchObject({ stopped: null, sandboxRemoved: true });
    expect(run.warnings.join(" ")).not.toContain("copilot process");
  });

  it("records a trial whose workspace could not be prepared, without starting a session", async () => {
    const project = await makeProject(temp);
    await rm(project.fixtureDir, { recursive: true });
    const { runner, requests } = stubRunner(async (request) => runResult(request, true));

    const result = await executeBenchmark(
      options(project, { arms: ["with_skill"] }),
      deps(project, runner),
    );

    expect(requests).toHaveLength(0);
    expect(result).toMatchObject({ planned: 1, recorded: 1, invalid: 1 });
    const { run } = at((await readBenchmark(result.runDir)).trials, 0);
    expect(run.errors).toEqual([
      expect.objectContaining({
        code: "NOT_FOUND",
        message: expect.stringMatching(/^Could not prepare the trial's workspace/),
      }),
    ]);
    expect(run.isolation.sourceFixtureUnchanged).toBe(false);
    expect(run.cleanup.sandboxRemoved).toBe(true);
    expect(run.warnings.join(" ")).toMatch(/source fixture could not be checked/);
  });

  it("does not claim fixture files were deleted when the workspace could not be read", async () => {
    const project = await makeProject(temp);
    const { runner } = stubRunner(async (request) => {
      await writeFile(path.join(request.workspaceDir, "huge.bin"), Buffer.alloc(11 * 1024 * 1024));
      return runResult(request, true);
    });

    const result = await executeBenchmark(
      options(project, { arms: ["with_skill"] }),
      deps(project, runner),
    );

    const { run, grading } = at((await readBenchmark(result.runDir)).trials, 0);
    expect(run).toMatchObject({ validForScoring: false, outputs: [], deletedFixtureFiles: [] });
    expect(run.errors[0]).toMatchObject({ code: "OUTPUT_TOO_LARGE" });
    expect(run.errors[0]?.message).toMatch(/^Could not collect the trial's output files/);
    expect(grading).toMatchObject({ kind: "execution", graded: false, passed: null });
  });

  it("does not let permission denials invalidate a completed trial", async () => {
    const project = await makeProject(temp);
    const { runner } = stubRunner(async (request) =>
      runResult(request, true, {
        permissionDecisions: [
          {
            at: "2026-01-01T00:00:01.000Z",
            kind: "shell",
            target: "rm -rf /",
            decision: "reject",
            reason: "Shell commands are not allowed in a benchmark.",
            managedApprovalRequired: false,
          },
        ],
      }),
    );

    const result = await executeBenchmark(
      options(project, {
        kind: "trigger",
        arms: ["with_skill"],
        selection: { caseIds: ["t-pos"], tags: [] },
      }),
      deps(project, runner),
    );

    const { run } = at((await readBenchmark(result.runDir)).trials, 0);
    expect(run.validForScoring).toBe(true);
    expect(run.permissions).toMatchObject({ total: 1, rejected: 1 });
  });

  it("runs trials side by side up to the concurrency limit, each into its own folder", async () => {
    const project = await makeProject(temp);
    let active = 0;
    let peak = 0;
    const waiting: Array<() => void> = [];
    const workspaces = new Set<string>();
    const { runner } = stubRunner(async (request) => {
      workspaces.add(request.workspaceDir);
      active += 1;
      peak = Math.max(peak, active);
      // Hold each trial until three are running at once; a serial executor never gets there.
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === 3) for (const release of waiting.splice(0)) release();
        else setTimeout(resolve, 400);
      });
      active -= 1;
      return runResult(request, request.expectedSkill !== undefined);
    });

    const result = await executeBenchmark(
      options(project, { repeats: 3, concurrency: 3 }),
      deps(project, runner),
    );

    expect(peak).toBe(3);
    expect(workspaces.size).toBe(6);
    expect(result).toMatchObject({ planned: 6, recorded: 6, invalid: 0 });
    const loaded = await readBenchmark(result.runDir);
    expect(new Set(loaded.trials.map((trial) => trial.run.runId)).size).toBe(6);
    expect(loaded.warnings).toEqual([]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("never lets a failing progress callback cost the results", async () => {
    const project = await makeProject(temp);
    const { runner } = stubRunner(async (request) => runResult(request, true));

    const result = await executeBenchmark(
      options(project, { arms: ["with_skill"] }),
      deps(project, runner, {
        onProgress: () => {
          throw new Error("the progress display broke");
        },
      }),
    );

    expect(result).toMatchObject({ planned: 1, recorded: 1 });
  });

  describe("failures that stop the benchmark", () => {
    it.each(["candidate", "baseline"] as const)(
      "refuses to start trials when the loaded %s changed before it was copied",
      async (version) => {
        const project = await makeProject(temp);
        const baseline = { skill: await previousSkill(project), storeSnapshotId: "snapshot-1" };
        const { skillMdPath } = version === "candidate" ? project.skill : baseline.skill;
        await writeFile(skillMdPath, `${await readFile(skillMdPath, "utf8")}\nLate edit.\n`);
        const { runner, requests } = stubRunner(async (request) => runResult(request, true));
        await expect(
          executeBenchmark(
            options(project, { arms: VERSION_ARMS, baseline }),
            deps(project, runner),
          ),
        ).rejects.toMatchObject({
          code: "INVALID_SKILL",
          message: expect.stringContaining("changed after it was loaded"),
        });
        expect(requests).toEqual([]);
        expect(await listDir(project.base)).toEqual([]);
      },
    );

    it("refuses a suite copy added after loading the candidate in a no-skill comparison", async () => {
      const project = await makeProject(temp);
      const { runner, requests, preflight } = stubRunner(async (request) =>
        runResult(request, true),
      );
      preflight.mockImplementationOnce(async () => {
        await writeTree(project.skillDir, { "notes/answers.json": project.suite.rawText });
        return preflightReport();
      });
      await expect(executeBenchmark(options(project), deps(project, runner))).rejects.toMatchObject(
        {
          code: "INVALID_SUITE",
          exitCode: 3,
          message: expect.stringContaining(
            'The candidate skill file "notes/answers.json" is a byte-for-byte copy',
          ),
        },
      );
      expect(requests).toEqual([]);
      expect(await listDir(project.base)).toEqual([]);
    });

    it("reports where the partial results are when a trial's artifacts cannot be written", async () => {
      const project = await makeProject(temp);
      const plan = buildPlan(project.suite, {
        kind: "eval",
        repeats: 2,
        arms: ["with_skill", "without_skill"],
        seed: 7,
        selection: { caseIds: [], tags: [] },
        maxRuns: 60,
      });
      const runDir = path.join(await canonicalize(project.base), "fixed-id");
      const { runner, requests } = stubRunner(async (request, call) => {
        if (call === 1) {
          // The second trial's grading file already exists, as if something else had written it.
          const planned = at(plan.trials, call);
          const paths = trialPaths(runDir, planned.evalId, planned.arm, planned.trial);
          await mkdir(paths.dir, { recursive: true });
          await writeFile(paths.gradingFile, "{}");
        }
        return runResult(request, request.expectedSkill !== undefined);
      });

      const error = await rejection(
        executeBenchmark(
          options(project, { repeats: 2 }),
          deps(project, runner, { benchmarkId: "fixed-id" }),
        ),
      );

      expect(error.code).toBe("ARTIFACT_EXISTS");
      expect(error.message).toContain(`The trials recorded so far are in ${runDir}`);
      expect(error.details).toMatchObject({ runDir, benchmarkId: "fixed-id" });
      expect(requests).toHaveLength(2);
      const loaded = await readBenchmark(runDir);
      expect(loaded.trials).toHaveLength(1);
      expect(loaded.interrupted).toHaveLength(1);
      expect(await listDir(project.sandboxRoot)).toEqual([]);
    });

    it("treats a record that breaks its own schema as a defect, not as a bad trial", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) =>
        runResult(request, true, { status: "bogus" as unknown as RunStatus }),
      );

      const error = await rejection(
        executeBenchmark(options(project, { arms: ["with_skill"] }), deps(project, runner)),
      );

      expect(error.code).toBe("INTERNAL");
      expect(error.message).toMatch(/did not match its own schema/);
      expect(error.message).toMatch(/status/);
      expect(error.message).toContain("The trials recorded so far are in");
      expect(await listDir(project.sandboxRoot)).toEqual([]);
    });

    it("refuses to reuse a benchmark id", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) => runResult(request, true));
      const run = () =>
        executeBenchmark(
          options(project, { arms: ["with_skill"] }),
          deps(project, runner, { benchmarkId: "fixed-id" }),
        );

      await run();
      const error = await rejection(run());

      expect(error.code).toBe("ARTIFACT_EXISTS");
    });
  });

  describe("cleanup that did not finish", () => {
    const runtimeStuck: CleanupReport = {
      disconnected: true,
      sessionDeleted: true,
      stopped: false,
      forced: false,
      errors: ["stop: EPERM: operation not permitted", "forceStop: EPERM: cannot terminate"],
    };
    const neverStarted: CleanupReport = {
      disconnected: false,
      sessionDeleted: false,
      stopped: null,
      forced: false,
      errors: [],
    };
    const CHECK = "the runtime check before the run";
    const TRIAL = "exec-1, with skill, trial 1";

    async function caveatCodes(runDir: string): Promise<string[]> {
      const loaded = await readBenchmark(runDir);
      return summarizeBenchmark({
        manifest: loaded.manifest,
        suite: loaded.suite,
        trials: loaded.trials,
        generatedAt: "2026-01-01T00:00:00.000Z",
      }).caveats.map((caveat) => caveat.code);
    }

    /** Makes every temporary workspace impossible to remove, as an open file handle would. */
    async function lockSandboxes(project: Project) {
      return failRemovalUnder(await canonicalize(project.sandboxRoot));
    }

    const spellings = (value: string) => [value, JSON.stringify(value).slice(1, -1)];

    it("lists a runtime that would not stop, and still counts the trial it belongs to", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) =>
        runResult(request, true, { cleanup: runtimeStuck }),
      );

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ planned: 1, recorded: 1, invalid: 0 });
      expect(result.leftovers).toEqual([
        { source: TRIAL, runtimeNotStopped: true, sandboxDir: null, reasons: runtimeStuck.errors },
      ]);
      const { run } = at((await readBenchmark(result.runDir)).trials, 0);
      expect(run.validForScoring).toBe(true);
      expect(run.cleanup).toMatchObject({ stopped: false, sandboxRemoved: true });
      expect(run.warnings.join(" ")).toContain("a copilot process may still be running");
      expect(await caveatCodes(result.runDir)).toContain("CLEANUP_FAILED");
    });

    it("lists a workspace that could not be removed by its real path, and keeps that path out of every artifact", async () => {
      const project = await makeProject(temp);
      const locked = await lockSandboxes(project);
      try {
        const { runner } = stubRunner(async (request) => runResult(request, true));

        const result = await executeBenchmark(
          options(project, { arms: ["with_skill"] }),
          deps(project, runner),
        );

        const root = await canonicalize(project.sandboxRoot);
        expect(result).toMatchObject({ planned: 1, recorded: 1, invalid: 0 });
        expect(result.leftovers.map((leftover) => leftover.source)).toEqual([CHECK, TRIAL]);
        const folders = result.leftovers.map((leftover) => leftover.sandboxDir ?? "");
        for (const [index, leftover] of result.leftovers.entries()) {
          expect(leftover.runtimeNotStopped).toBe(false);
          expect(folders[index]?.startsWith(root + path.sep)).toBe(true);
          expect(leftover.reasons.join(" ")).toContain("EBUSY");
        }
        expect(locked.attempts).toEqual(expect.arrayContaining(folders));

        const loaded = await readBenchmark(result.runDir);
        const { run } = at(loaded.trials, 0);
        expect(run.validForScoring).toBe(true);
        expect(run.cleanup.sandboxRemoved).toBe(false);
        expect(run.warnings.join(" ")).toContain("The temporary workspace could not be removed");
        expect(await caveatCodes(result.runDir)).toContain("CLEANUP_FAILED");
        for (const { file, text } of await artifactTexts(result.runDir)) {
          for (const folder of folders) {
            for (const spelling of spellings(folder)) {
              expect(text, file).not.toContain(spelling);
            }
          }
        }
      } finally {
        locked.restore();
      }
    });

    it("keeps the real reason a workspace could not be prepared when the half-made one cannot be removed either", async () => {
      const project = await makeProject(temp);
      await rm(project.fixtureDir, { recursive: true });
      const locked = await lockSandboxes(project);
      try {
        const { runner, requests } = stubRunner(async (request) => runResult(request, true));

        const result = await executeBenchmark(
          options(project, { arms: ["with_skill"] }),
          deps(project, runner),
        );

        expect(requests).toHaveLength(0);
        expect(result).toMatchObject({ planned: 1, recorded: 1, invalid: 1 });
        const { run } = at((await readBenchmark(result.runDir)).trials, 0);
        expect(run.errors).toEqual([
          expect.objectContaining({
            code: "NOT_FOUND",
            message: expect.stringMatching(
              /^Could not prepare the trial's workspace.*Fixture not found/s,
            ),
          }),
        ]);
        expect(run.errors[0]?.message).toContain("could not be removed either");
        expect(run.cleanup.sandboxRemoved).toBe(false);
        const mine = result.leftovers.find((leftover) => leftover.source === TRIAL);
        expect(mine?.sandboxDir).toEqual(expect.any(String));
        expect(await caveatCodes(result.runDir)).toContain("CLEANUP_FAILED");
      } finally {
        locked.restore();
      }
    });

    it("keeps the real path of a half-made workspace that could not be removed out of every artifact", async () => {
      const project = await makeProject(temp);
      await rm(project.fixtureDir, { recursive: true });
      const locked = await lockSandboxes(project);
      try {
        const { runner } = stubRunner(async (request) => runResult(request, true));

        const result = await executeBenchmark(
          options(project, { arms: ["with_skill"] }),
          deps(project, runner),
        );

        const folder = result.leftovers.find((leftover) => leftover.source === TRIAL)?.sandboxDir;
        expect(folder).toEqual(expect.any(String));
        const { run } = at((await readBenchmark(result.runDir)).trials, 0);
        expect(run.errors[0]?.message).toContain("<sandbox>");
        for (const { file, text } of await artifactTexts(result.runDir)) {
          for (const spelling of spellings(folder ?? "")) {
            expect(text, file).not.toContain(spelling);
          }
        }
      } finally {
        locked.restore();
      }
    });

    it("lists nothing for a trial that never started a runtime", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) =>
        runResult(request, false, { status: "blocked", cleanup: neverStarted }),
      );

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ recorded: 1, leftovers: [] });
      const { run } = at((await readBenchmark(result.runDir)).trials, 0);
      expect(run.cleanup.stopped).toBeNull();
      expect(await caveatCodes(result.runDir)).not.toContain("CLEANUP_FAILED");
    });

    it("lists a runtime a force-stop did stop as nothing left behind", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) =>
        runResult(request, true, {
          cleanup: {
            disconnected: true,
            sessionDeleted: true,
            stopped: true,
            forced: true,
            errors: ["stop: timed out"],
          },
        }),
      );

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ recorded: 1, invalid: 0, leftovers: [] });
      expect(await caveatCodes(result.runDir)).not.toContain("CLEANUP_FAILED");
    });

    it("lists what the check before the run could not clean up, and says where it came from", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(
        async (request) => runResult(request, true),
        preflightReport({ cleanup: runtimeStuck }),
      );

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ recorded: 1, invalid: 0 });
      expect(result.leftovers).toEqual([
        { source: CHECK, runtimeNotStopped: true, sandboxDir: null, reasons: runtimeStuck.errors },
      ]);
      // The same problem is not also reported as a general warning about the check.
      expect(result.warnings.join("\n")).not.toContain("Runtime shutdown");
    });

    it("finds a runtime the real runner could not stop, in the check and again in the trial", async () => {
      const project = await makeProject(temp);
      const script: FakeScript = async (ctx) => {
        ctx.usage();
        ctx.invokeSkill("demo-skill");
        await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: 2 }));
        ctx.assistantSays("done");
      };
      const { runner } = fakeRuntime({
        script,
        stopThrows: new Error("EPERM: stop"),
        forceStopError: new Error("EPERM: cannot terminate"),
      });

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner),
      );

      expect(result).toMatchObject({ recorded: 1, invalid: 0 });
      expect(
        result.leftovers.map((leftover) => [leftover.source, leftover.runtimeNotStopped]),
      ).toEqual([
        [CHECK, true],
        [TRIAL, true],
      ]);
      const { run } = at((await readBenchmark(result.runDir)).trials, 0);
      expect(run).toMatchObject({ validForScoring: true, cleanup: { stopped: false } });
      expect(run.cleanup.errors).toEqual(
        expect.arrayContaining(["stop: EPERM: stop", "forceStop: EPERM: cannot terminate"]),
      );
    });

    it("does not lose a leftover when a later failure ends the benchmark", async () => {
      const project = await makeProject(temp);
      const plan = buildPlan(project.suite, {
        kind: "eval",
        repeats: 2,
        arms: ["with_skill", "without_skill"],
        seed: 7,
        selection: { caseIds: [], tags: [] },
        maxRuns: 60,
      });
      const first = at(plan.trials, 0);
      const runDir = path.join(await canonicalize(project.base), "fixed-id");
      const { runner } = stubRunner(async (request, call) => {
        if (call === 1) {
          const planned = at(plan.trials, call);
          const paths = trialPaths(runDir, planned.evalId, planned.arm, planned.trial);
          await mkdir(paths.dir, { recursive: true });
          await writeFile(paths.gradingFile, "{}");
        }
        return runResult(request, request.expectedSkill !== undefined, { cleanup: runtimeStuck });
      });

      const error = await rejection(
        executeBenchmark(
          options(project, { repeats: 2 }),
          deps(project, runner, { benchmarkId: "fixed-id" }),
        ),
      );

      expect(error.code).toBe("ARTIFACT_EXISTS");
      expect(error.message).toContain(`The trials recorded so far are in ${runDir}`);
      expect(error.message).toContain(
        `${first.evalId}, ${first.arm === "with_skill" ? "with skill" : "without skill"}, trial ${first.trial}`,
      );
      expect(error.message).toContain("may still be running");
    });
  });

  describe("cancellation", () => {
    it("does not start when it is already cancelled", async () => {
      const project = await makeProject(temp);
      const controller = new AbortController();
      controller.abort();
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(options(project), deps(project, runner, { signal: controller.signal })),
      );

      expect(error.code).toBe("CANCELLED");
      expect(preflight).not.toHaveBeenCalled();
      expect(await listDir(project.base)).toEqual([]);
    });

    it("leaves nothing behind when it is cancelled while the runtime is being checked", async () => {
      const project = await makeProject(temp);
      const controller = new AbortController();
      const { runner, preflight, requests } = stubRunner(async (request) =>
        runResult(request, true),
      );
      preflight.mockImplementation(async () => {
        controller.abort();
        return preflightReport();
      });

      const error = await rejection(
        executeBenchmark(options(project), deps(project, runner, { signal: controller.signal })),
      );

      expect(error.code).toBe("CANCELLED");
      expect(requests).toHaveLength(0);
      expect(await listDir(project.base)).toEqual([]);
      expect(await listDir(project.sandboxRoot)).toEqual([]);
    });

    it("records the trial in flight as cancelled and starts no further ones", async () => {
      const project = await makeProject(temp);
      const controller = new AbortController();
      const { runner, requests } = stubRunner(async (request, call) => {
        if (call < 1) return runResult(request, request.expectedSkill !== undefined);
        controller.abort();
        return runResult(request, false, {
          status: "cancelled",
          activation: {
            verdict: "unknown",
            reason: "The run was cancelled.",
            expected: request.expectedSkill ?? null,
            matching: [],
            unrelated: [],
            firstToolCall: null,
            firstToolVerdict: { verdict: "unknown", reason: "The run was cancelled." },
          },
          error: { code: "CANCELLED", message: "The run was cancelled." },
        });
      });

      const result = await executeBenchmark(
        options(project, { repeats: 2 }),
        deps(project, runner, { signal: controller.signal }),
      );

      expect(requests).toHaveLength(2);
      expect(result).toMatchObject({ planned: 4, recorded: 2, invalid: 1, aborted: true });
      const loaded = await readBenchmark(result.runDir);
      expect(at(loaded.trials, 1).run).toMatchObject({
        status: "cancelled",
        validForScoring: false,
      });
      expect(
        summarizeBenchmark({
          manifest: loaded.manifest,
          suite: loaded.suite,
          trials: loaded.trials,
          generatedAt: "2026-01-01T00:00:00.000Z",
        }),
      ).toMatchObject({ status: "incomplete", progress: { planned: 4, recorded: 2, missing: 2 } });
    });
  });

  describe("the preflight", () => {
    const refusals: Array<[string, Partial<PreflightReport>, string, RegExp]> = [
      [
        "the runtime did not start",
        { runtime: { state: "failed", failure: { code: "ENVIRONMENT", message: "spawn failed" } } },
        "ENVIRONMENT",
        /^Copilot runtime: .*spawn failed/s,
      ],
      [
        "no one is signed in",
        { auth: { state: "ok", value: { isAuthenticated: false, authType: null } } },
        "AUTH_MISSING",
        /^Authentication: .*no one is signed in.*gh auth login/s,
      ],
      [
        "the sign-in status cannot be read",
        { auth: { state: "failed", failure: { code: "TIMEOUT", message: "no reply" } } },
        "TIMEOUT",
        /^Authentication: /,
      ],
      [
        "the model is not offered",
        { models: { state: "ok", value: [{ id: "other-model", name: "Other", enabled: true }] } },
        "MODEL_UNAVAILABLE",
        /^Model: .*claude-haiku-4\.5.*other-model/s,
      ],
      [
        "the model is disabled by policy",
        { models: { state: "ok", value: [{ id: DEMO_MODEL, name: "Haiku", enabled: false }] } },
        "MODEL_UNAVAILABLE",
        /^Model: .*disabled by policy/s,
      ],
      [
        "an isolated session lists a skill",
        {
          catalog: {
            state: "ok",
            value: [
              {
                name: "leaky",
                description: "A skill nobody asked for.",
                path: "elsewhere/leaky/SKILL.md",
                source: "builtin",
                enabled: true,
                userInvocable: true,
              },
            ],
          },
        },
        "CONTAMINATED_CATALOG",
        /^Isolated session: .*leaky/s,
      ],
      [
        "the surface breaks the isolation policy",
        {
          surface: {
            state: "ok",
            value: {
              tools: ["bash"],
              mcpServers: [],
              ok: false,
              problems: ["A shell is offered."],
            },
          },
        },
        "CONTAMINATED_SURFACE",
        /^Tool and MCP surface: A shell is offered\./,
      ],
    ];

    it.each(refusals)(
      "refuses to start when %s, before anything is written",
      async (_name, override, code, message) => {
        const project = await makeProject(temp);
        const { runner, requests, preflight } = stubRunner(
          async (request) => runResult(request, true),
          preflightReport(override),
        );

        const error = await rejection(executeBenchmark(options(project), deps(project, runner)));

        expect(error.code).toBe(code);
        expect(error.message).toMatch(message);
        expect(preflight).toHaveBeenCalledTimes(1);
        expect(requests).toHaveLength(0);
        expect(await listDir(project.base)).toEqual([]);
        expect(await listDir(project.sandboxRoot)).toEqual([]);
      },
    );

    it("goes ahead, and says so, when the runtime is not the verified one", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(
        async (request) => runResult(request, true),
        preflightReport({
          runtime: { state: "ok", value: { version: "9.9.9", protocolVersion: 3 } },
        }),
      );

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner),
      );

      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/9\.9\.9/);
      expect((await readBenchmark(result.runDir)).manifest.runtime.runtimeVersion).toBe("9.9.9");
    });

    it("records what of the host can change a run, by name only and without the home folder", async () => {
      const project = await makeProject(temp);
      const { runner } = stubRunner(async (request) => runResult(request, true));
      const ghDir = path.join(project.home, "AppData", "Local", "Programs", "GitHub CLI");

      const custom = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner, {
          tokenSource: "GH_TOKEN",
          runtimeVariables: ["TZ", "HTTPS_PROXY"],
          addedPathDirs: [ghDir, "D:\\tools"],
        }),
      );
      const { sandboxRoot: _customRoot, ...defaultRoot } = options(project, {
        arms: ["with_skill"],
      });
      const plain = await executeBenchmark(defaultRoot, deps(project, runner));

      expect((await readBenchmark(custom.runDir)).manifest.environment).toEqual({
        os: "test-os",
        node: "v0.0.0",
        tokenSource: "GH_TOKEN",
        variables: ["HTTPS_PROXY", "TZ"],
        addedPathDirs: [
          path.join(
            homePlaceholder(process.platform),
            "AppData",
            "Local",
            "Programs",
            "GitHub CLI",
          ),
          "D:\\tools",
        ],
        sandboxRoot: "custom",
      });
      expect((await readBenchmark(plain.runDir)).manifest.environment).toEqual({
        os: "test-os",
        node: "v0.0.0",
        tokenSource: null,
        variables: [],
        addedPathDirs: [],
        sandboxRoot: "default",
      });
    });

    it("removes the preflight's workspace even when the preflight itself throws", async () => {
      const project = await makeProject(temp);
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
      preflight.mockRejectedValue(new Error("the preflight broke"));

      await expect(executeBenchmark(options(project), deps(project, runner))).rejects.toThrow(
        "the preflight broke",
      );

      expect(await listDir(project.sandboxRoot)).toEqual([]);
      expect(await listDir(project.base)).toEqual([]);
    });
  });

  describe("refusals that need no runtime", () => {
    it.each([
      ["a home folder", (p: Project) => p.home],
      ["a parent of the home folder", (p: Project) => path.dirname(p.home)],
      ["a drive root", (p: Project) => path.parse(p.root).root],
    ])("refuses %s as the sandbox folder", async (_name, pick) => {
      const project = await makeProject(temp);
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(options(project, { sandboxRoot: pick(project) }), deps(project, runner)),
      );

      expect(error.code).toBe("UNSAFE_WORKSPACE");
      expect(preflight).not.toHaveBeenCalled();
    });

    it("refuses an output folder inside the skill folder and leaves the skill untouched", async () => {
      const project = await makeProject(temp);
      const before = (await hashTree(project.skillDir)).sha256;
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(
          options(project, { baseDir: path.join(project.skillDir, ".skillforge", "runs") }),
          deps(project, runner),
        ),
      );

      expect(error.code).toBe("USAGE");
      expect(error.message).toMatch(/inside the skill folder/);
      expect(error.message).toMatch(/--out/);
      expect(preflight).not.toHaveBeenCalled();
      expect((await hashTree(project.skillDir)).sha256).toBe(before);
    });

    it("requires a baseline exactly when the previous-skill arm is present", async () => {
      const project = await makeProject(temp);
      const baseline = { skill: await previousSkill(project), storeSnapshotId: null };
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
      for (const overrides of [{ arms: VERSION_ARMS }, { baseline }]) {
        await expect(
          executeBenchmark(options(project, overrides), deps(project, runner)),
        ).rejects.toMatchObject({
          code: "USAGE",
          message: expect.stringContaining("previous_skill"),
        });
      }
      expect(preflight).not.toHaveBeenCalled();
      expect(await exists(project.base)).toBe(false);
    });

    it("refuses a baseline with a different skill name", async () => {
      const project = await makeProject(temp);
      const skill = await previousSkill(
        project,
        path.join(project.root, "previous", "other-skill"),
      );
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
      const opts = options(project, {
        arms: VERSION_ARMS,
        // Even when the supplied hashes match, name mismatch is the first reason.
        baseline: {
          skill: { ...skill, treeSha256: project.skill.treeSha256 },
          storeSnapshotId: null,
        },
      });
      await expect(executeBenchmark(opts, deps(project, runner))).rejects.toMatchObject({
        code: "USAGE",
        message: 'Skill "other-skill" does not match the candidate name "demo-skill".',
      });
      expect(preflight).not.toHaveBeenCalled();
    });

    it("refuses a different folder whose skill contents differ only under evals/", async () => {
      const project = await makeProject(temp);
      const dir = path.join(project.root, "previous", project.skill.name);
      await writeTree(dir, {
        "SKILL.md": await readFile(project.skill.skillMdPath, "utf8"),
        "evals/old-suite.json": "{}",
      });
      const baseline = { skill: await loadSkill(dir), storeSnapshotId: null };
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
      await expect(
        executeBenchmark(options(project, { arms: VERSION_ARMS, baseline }), deps(project, runner)),
      ).rejects.toMatchObject({
        code: "USAGE",
        message: "The skill is identical to the candidate (ignoring evals/).",
      });
      expect(preflight).not.toHaveBeenCalled();
    });

    it.each(["baseline", "candidate"] as const)(
      "refuses when the %s folder is nested inside the other skill",
      async (nested) => {
        const project = await makeProject(temp);
        const outer = path.join(project.root, "versions", project.skill.name);
        await previousSkill(project, outer);
        const inner = await previousSkill(project, path.join(outer, "nested", project.skill.name));
        const enclosing = await loadSkill(outer);
        const [skill, earlier] = nested === "baseline" ? [enclosing, inner] : [inner, enclosing];
        const baseline = { skill: earlier, storeSnapshotId: null };
        const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
        await expect(
          executeBenchmark(
            options(project, { skill, arms: VERSION_ARMS, baseline }),
            deps(project, runner),
          ),
        ).rejects.toMatchObject({
          code: "USAGE",
          message: expect.stringContaining("inside one another"),
        });
        expect(preflight).not.toHaveBeenCalled();
      },
    );

    it.each(["eval", "trigger"] as const)("%s refuses output inside the baseline", async (kind) => {
      const project = await makeProject(temp);
      const baseline = { skill: await previousSkill(project), storeSnapshotId: null };
      const baseDir = path.join(baseline.skill.dir, "runs");
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
      await expect(
        executeBenchmark(
          options(project, { kind, arms: VERSION_ARMS, baseline, baseDir }),
          deps(project, runner),
        ),
      ).rejects.toMatchObject({
        code: "USAGE",
        message: expect.stringContaining("inside the baseline skill folder"),
      });
      expect(preflight).not.toHaveBeenCalled();
      expect(await exists(baseDir)).toBe(false);
    });

    it.each(["eval", "trigger"] as const)("%s refuses an exposed baseline suite", async (kind) => {
      const project = await makeProject(temp);
      const { dir } = await previousSkill(project);
      await writeTree(dir, {
        "checks.json": project.suite.rawText,
        "fixtures/data/data.csv": await readFile(path.join(project.fixtureDir, "data.csv"), "utf8"),
      });
      const suite = await loadSuite(path.join(dir, "checks.json"), { skillDir: project.skillDir });
      const baseline = { skill: await loadSkill(dir), storeSnapshotId: null };
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
      await expect(
        executeBenchmark(
          options(project, { kind, arms: VERSION_ARMS, baseline, suite }),
          deps(project, runner),
        ),
      ).rejects.toMatchObject({
        code: "INVALID_SUITE",
        message: expect.stringContaining("outside evals/"),
      });
      expect(preflight).not.toHaveBeenCalled();
    });

    it("accepts a suite file under the baseline's evals/", async () => {
      const project = await makeProject(temp);
      const skill = await previousSkill(project);
      const evals = path.join(skill.dir, "evals");
      await writeTree(evals, {
        "evals.json": project.suite.rawText,
        "fixtures/data/data.csv": await readFile(path.join(project.fixtureDir, "data.csv"), "utf8"),
      });
      const suite = await loadSuite(path.join(evals, "evals.json"), { skillDir: project.skillDir });
      const baseline = { skill: await loadSkill(skill.dir), storeSnapshotId: null };
      const { runner, requests } = stubRunner(async (request) => runResult(request, true));
      const result = await executeBenchmark(
        options(project, { arms: VERSION_ARMS, baseline, suite }),
        deps(project, runner),
      );
      expect(result).toMatchObject({ recorded: 2, invalid: 0 });
      expect(requests).toHaveLength(2);
      expect(await listDir(path.join(result.runDir, BASELINE_SNAPSHOT_DIR, skill.name))).toEqual([
        "SKILL.md",
      ]);
    });

    it.each(["candidate", "baseline"] as const)(
      "refuses a byte copy of the suite in the %s skill",
      async (version) => {
        const project = await makeProject(temp);
        const original = version === "candidate" ? project.skill : await previousSkill(project);
        await writeTree(original.dir, { "notes/answers.json": project.suite.rawText });
        const edited = await loadSkill(original.dir);
        const overrides =
          version === "candidate"
            ? { skill: edited }
            : { arms: VERSION_ARMS, baseline: { skill: edited, storeSnapshotId: null } };
        const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
        await expect(
          executeBenchmark(options(project, overrides), deps(project, runner)),
        ).rejects.toMatchObject({
          code: "INVALID_SUITE",
          exitCode: 3,
          message: expect.stringContaining(
            `The ${version} skill file "notes/answers.json" is a byte-for-byte copy`,
          ),
        });
        expect(preflight).not.toHaveBeenCalled();
      },
    );

    it.for([
      ["candidate", "parent folder"],
      ["candidate", "skill folder itself"],
      ["baseline", "parent folder"],
      ["baseline", "skill folder itself"],
      ["baseline", "linked skill folder"],
    ] as const)(
      "refuses a fixture that is the %s's %s",
      async ([version, fixtureFolder], { skip }) => {
        const project = await makeProject(temp);
        const earlier = version === "baseline" ? await previousSkill(project) : null;
        const skillDir = earlier?.dir ?? project.skill.dir;
        const fixtureDir = fixtureFolder === "parent folder" ? path.dirname(skillDir) : skillDir;
        const linked = fixtureFolder === "linked skill folder";
        const fixture = linked ? "fixtures/data" : toPosix(path.relative(project.root, fixtureDir));
        if (linked) {
          const junction = path.join(project.root, "fixtures", "data");
          await mkdir(path.dirname(junction), { recursive: true });
          if (!(await tryLinkDir(fixtureDir, junction)))
            skip("cannot create a directory link here");
        }
        const suiteFile = path.join(project.root, "comparison.json");
        await writeFile(
          suiteFile,
          JSON.stringify({
            ...project.suite.suite,
            cases: project.suite.suite.cases.map((testCase) =>
              testCase.kind === "execution" ? { ...testCase, fixture } : testCase,
            ),
          }),
        );
        const suite = await loadSuite(suiteFile, { skillDir: project.skill.dir });
        const overrides =
          earlier === null
            ? { suite }
            : { suite, arms: VERSION_ARMS, baseline: { skill: earlier, storeSnapshotId: null } };
        const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
        await expect(
          executeBenchmark(options(project, overrides), deps(project, runner)),
        ).rejects.toMatchObject({
          code: "INVALID_SUITE",
          exitCode: 3,
          message: `case "exec-1": fixture "${fixture}" is or contains the ${version} skill folder. A fixture is copied into the workspace the model can read. Keep fixtures in a folder of their own beside the suite file.`,
        });
        expect(preflight).not.toHaveBeenCalled();
      },
    );
    it("refuses an output folder inside the earlier version's folder", async () => {
      const project = await makeProject(temp);
      const baseline = await makeBaseline(project);
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(
          options(project, {
            arms: ["with_skill", "previous_skill"],
            baseline: { skill: baseline, storeSnapshotId: null },
            baseDir: path.join(baseline.dir, "runs"),
          }),
          deps(project, runner),
        ),
      );

      expect(error.code).toBe("USAGE");
      expect(error.message).toMatch(/inside the baseline skill folder/);
      expect(preflight).not.toHaveBeenCalled();
    });

    it("refuses an output folder inside a fixture", async () => {
      const project = await makeProject(temp, { suiteOutsideSkill: true });
      const { runner } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(
          options(project, { baseDir: path.join(project.fixtureDir, "out") }),
          deps(project, runner),
        ),
      );

      expect(error.code).toBe("USAGE");
      expect(error.message).toMatch(/inside the fixture of case "exec-1"/);
      expect(await exists(path.join(project.fixtureDir, "out"))).toBe(false);
    });

    it("refuses a sandbox folder inside a fixture", async () => {
      const project = await makeProject(temp, { suiteOutsideSkill: true });
      const { runner } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(
          options(project, { sandboxRoot: path.join(project.fixtureDir, "sandbox") }),
          deps(project, runner),
        ),
      );

      expect(error.code).toBe("USAGE");
      expect(error.message).toMatch(/inside the fixture of case "exec-1"/);
      expect(error.message).toMatch(/--sandbox-root/);
    });

    it("only guards the fixtures of the cases it will run", async () => {
      const project = await makeProject(temp, { suiteOutsideSkill: true });
      const { runner } = stubRunner(async (request) => runResult(request, true));

      const result = await executeBenchmark(
        options(project, {
          kind: "trigger",
          arms: ["with_skill"],
          baseDir: path.join(project.fixtureDir, "out"),
          selection: { caseIds: ["t-pos"], tags: [] },
        }),
        deps(project, runner),
      );

      expect(result.recorded).toBe(1);
    });

    it("refuses a suite whose text does not match its recorded hash", async () => {
      const project = await makeProject(temp);
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));
      const suite = { ...project.suite, sha256: sha256Hex("some other bytes") };

      const error = await rejection(
        executeBenchmark(options(project, { suite }), deps(project, runner)),
      );

      expect(error.code).toBe("INVALID_SUITE");
      expect(error.message).toMatch(/UTF-8/);
      expect(preflight).not.toHaveBeenCalled();
    });

    it("refuses a plan over --max-runs before it touches the runtime", async () => {
      const project = await makeProject(temp);
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(options(project, { repeats: 2, maxRuns: 3 }), deps(project, runner)),
      );

      expect(error.code).toBe("USAGE");
      expect(preflight).not.toHaveBeenCalled();
      expect(await listDir(project.base)).toEqual([]);
    });

    it.each([
      ["a concurrency of 0", { concurrency: 0 }],
      ["a concurrency above the cap", { concurrency: 9 }],
      ["a fractional concurrency", { concurrency: 1.5 }],
      ["a timeout of 0", { timeoutMs: 0 }],
      ["a startup timeout of 0", { startupTimeoutMs: 0 }],
    ])("refuses %s", async (_name, overrides) => {
      const project = await makeProject(temp);
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(options(project, overrides), deps(project, runner)),
      );

      expect(error.code).toBe("USAGE");
      expect(preflight).not.toHaveBeenCalled();
    });

    it("refuses to inject the skill into a trigger benchmark", async () => {
      const project = await makeProject(temp);
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(
          options(project, { kind: "trigger", arms: ["with_skill"], activationMode: "forced" }),
          deps(project, runner),
        ),
      );

      expect(error.code).toBe("USAGE");
      expect(error.message).toMatch(/applies only to eval run/);
      expect(preflight).not.toHaveBeenCalled();
      expect(await listDir(project.base)).toEqual([]);
    });

    it("refuses to inject a skill that cannot be invoked as a command", async () => {
      const project = await makeProject(temp);
      const skill = {
        ...project.skill,
        frontmatter: { ...project.skill.frontmatter, "user-invocable": false },
      };
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(
          options(project, { skill, activationMode: "forced" }),
          deps(project, runner),
        ),
      );

      expect(error.code).toBe("USAGE");
      expect(error.message).toMatch(/demo-skill.*user-invocable: false/);
      expect(preflight).not.toHaveBeenCalled();
    });

    it("refuses to inject an earlier version that cannot be invoked as a command", async () => {
      const project = await makeProject(temp);
      const loaded = await makeBaseline(project);
      const baseline = {
        ...loaded,
        frontmatter: { ...loaded.frontmatter, "user-invocable": false },
      };
      const { runner, preflight } = stubRunner(async (request) => runResult(request, true));

      const error = await rejection(
        executeBenchmark(
          options(project, {
            arms: ["with_skill", "previous_skill"],
            baseline: { skill: baseline, storeSnapshotId: null },
            activationMode: "forced",
          }),
          deps(project, runner),
        ),
      );

      expect(error.code).toBe("USAGE");
      expect(error.message).toMatch(/baseline.*user-invocable: false/);
      expect(preflight).not.toHaveBeenCalled();
    });

    it("still runs a skill with user-invocable: false when nothing is injected", async () => {
      const project = await makeProject(temp);
      const skill = {
        ...project.skill,
        frontmatter: { ...project.skill.frontmatter, "user-invocable": false },
      };
      const { runner } = stubRunner(async (request) => runResult(request, true));

      const result = await executeBenchmark(options(project, { skill }), deps(project, runner));

      expect(result.recorded).toBe(2);
    });
  });
});

describe("executeBenchmark with the real runner on a scripted runtime", () => {
  it("runs a paired benchmark: the skill's activation is in the events, and the baseline has none", async () => {
    const project = await makeProject(temp);
    const atStart: string[][] = [];
    const script: FakeScript = async (ctx) => {
      atStart.push(await listDir(ctx.workspaceDir));
      const withSkill = ctx.options.skillDirectories.length > 0;
      ctx.usage();
      if (withSkill) ctx.invokeSkill("demo-skill");
      const csv = await readFile(path.join(ctx.workspaceDir, "data.csv"), "utf8");
      const rows = csv.trim().split("\n").length - 1;
      await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: withSkill ? rows : 0 }));
      ctx.assistantSays(withSkill ? "Used the skill." : "Did it by hand.");
    };
    const { runner } = fakeRuntime({ script });

    const result = await executeBenchmark(
      options(project, { repeats: 2, seed: 3 }),
      deps(project, runner),
    );

    expect(result).toMatchObject({
      planned: 4,
      recorded: 4,
      invalid: 0,
      aborted: false,
      warnings: [],
    });
    expect(atStart).toEqual([["data.csv"], ["data.csv"], ["data.csv"], ["data.csv"]]);
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.warnings).toEqual([]);

    for (const trial of [1, 2]) {
      const mine = trialOf(loaded, "exec-1", "with_skill", trial);
      expect(mine.run).toMatchObject({
        status: "completed",
        validForScoring: true,
        activation: { verdict: "invoked" },
        catalog: {
          ok: true,
          expected: [{ name: "demo-skill", path: "candidate.snapshot/demo-skill/SKILL.md" }],
        },
      });
      expect(mine.run.activatedSkills).toEqual([
        expect.objectContaining({
          name: "demo-skill",
          trigger: "agent-invoked",
          matchesExpected: true,
        }),
      ]);
      expect(mine.run.tokenUsage).not.toBeNull();
      expect(mine.grading).toMatchObject({ kind: "execution", passed: true });
      const eventsFile = trialPaths(result.runDir, "exec-1", "with_skill", trial).eventsFile;
      const invoked = (await readFile(eventsFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string; data: { name?: string } })
        .filter((event) => event.type === "skill.invoked");
      expect(invoked.map((event) => event.data.name)).toEqual(["demo-skill"]);

      const theirs = trialOf(loaded, "exec-1", "without_skill", trial);
      expect(theirs.run).toMatchObject({
        status: "completed",
        validForScoring: true,
        activation: { verdict: "not_invoked" },
        activatedSkills: [],
        catalog: { ok: true, expected: [], actual: [] },
      });
      expect(theirs.grading).toMatchObject({ kind: "execution", passed: false });
      const baselineEvents = await readFile(
        trialPaths(result.runDir, "exec-1", "without_skill", trial).eventsFile,
        "utf8",
      );
      expect(baselineEvents).not.toContain("skill.invoked");
      expect(baselineEvents).not.toContain("demo-skill");
    }
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("compares two versions with the same inputs and access only to each arm's own snapshot", async () => {
    const project = await makeProject(temp);
    const baseline = { skill: await previousSkill(project), storeSnapshotId: "snapshot-1" };
    const relativeSkillMd = `${project.skill.name}/SKILL.md`;
    const { runner, fake } = fakeRuntime({
      script: async (ctx) => {
        const own = at(ctx.options.skillDirectories, 0);
        const other =
          path.basename(own) === SKILL_SNAPSHOT_DIR ? BASELINE_SNAPSHOT_DIR : SKILL_SNAPSHOT_DIR;
        const ownMd = path.join(own, relativeSkillMd);
        expect(await ctx.fileCall("view", { path: ownMd })).toBe(true);
        expect(
          await ctx.fileCall("view", {
            path: path.join(path.dirname(own), other, relativeSkillMd),
          }),
        ).toBe(false);
        expect(await ctx.fileCall("edit", { path: ownMd, file_text: "changed" })).toBe(false);
        ctx.invokeSkill(project.skill.name, { content: "Injected text, not the disk file." });
        const csv = await readFile(path.join(ctx.workspaceDir, "data.csv"), "utf8");
        await ctx.writeWorkspaceFile(
          "report.json",
          JSON.stringify({ total: csv.trim().split("\n").length - 1 }),
        );
      },
    });
    const result = await executeBenchmark(
      options(project, { arms: VERSION_ARMS, baseline }),
      deps(project, runner),
    );
    expect(result).toMatchObject({ planned: 2, recorded: 2, invalid: 0 });
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.manifest.baseline).toEqual({
      name: baseline.skill.name,
      snapshotDir: BASELINE_SNAPSHOT_DIR,
      snapshotSha256: baseline.skill.treeSha256,
      skillMdSha256: baseline.skill.skillMdSha256,
      storeSnapshotId: baseline.storeSnapshotId,
    });
    const baselineCopy = path.join(result.runDir, BASELINE_SNAPSHOT_DIR, baseline.skill.name);
    expect(await listDir(baselineCopy)).toEqual(["SKILL.md"]);
    expect(await readFile(path.join(baselineCopy, "SKILL.md"))).toEqual(
      await readFile(baseline.skill.skillMdPath),
    );

    const versions = {
      with_skill: { dir: SKILL_SNAPSHOT_DIR, skill: project.skill },
      previous_skill: { dir: BASELINE_SNAPSHOT_DIR, skill: baseline.skill },
    };
    const ports = fake.ports.slice(1); // The first port only ran the preflight.
    expect(ports).toHaveLength(2);
    expect(ports[0]?.sessionOptions?.availableTools).toEqual(
      ports[1]?.sessionOptions?.availableTools,
    );
    expect(ports[0]?.prompts).toEqual(ports[1]?.prompts);
    for (const arm of VERSION_ARMS) {
      const { dir, skill } = versions[arm];
      const port = at(
        ports,
        loaded.manifest.plan.findIndex((entry) => entry.arm === arm),
      );
      expect(port.sessionOptions?.skillDirectories).toEqual([path.join(result.runDir, dir)]);
      expect(port.sessionOptions?.model).toBe(DEMO_MODEL);
      const { run, grading } = trialOf(loaded, "exec-1", arm);
      expect(run).toMatchObject({
        validForScoring: true,
        skillName: skill.name,
        skillSha256: skill.treeSha256,
        skillMdSha256: skill.skillMdSha256,
        activation: { verdict: "invoked" },
        skillFilesRead: ["SKILL.md"],
        permissions: { rejected: 2 },
        isolation: { snapshotUnchanged: true, sourceFixtureUnchanged: true },
        catalog: { ok: true, expected: [{ name: skill.name, path: `${dir}/${relativeSkillMd}` }] },
      });
      expect(grading).toMatchObject({ graded: true, passed: true });
      const transcript = await readFile(
        trialPaths(result.runDir, "exec-1", arm, 1).transcriptFile,
        "utf8",
      );
      expect(transcript).toContain(`| Skill snapshot | ${dir}/${skill.name} |`);
      expect(transcript).toContain(`| Skill snapshot SHA-256 | ${skill.treeSha256} |`);
    }
  });

  it.each([
    ["eval", "previous_skill", "candidate", false],
    ["eval", "previous_skill", "other", true],
    ["eval", "with_skill", "baseline", true],
    ["eval", "with_skill", "other", true],
    ["trigger", "previous_skill", "candidate", false],
    ["trigger", "with_skill", "baseline", true],
  ] as const)(
    "%s invalidates %s when it activates the %s skill (with its own: %s)",
    async (kind, arm, wrong, alsoOwn) => {
      const project = await makeProject(temp);
      const baseline = { skill: await previousSkill(project), storeSnapshotId: null };
      const evalId = kind === "trigger" ? "t-pos" : "exec-1";
      const target = arm === "previous_skill" ? BASELINE_SNAPSHOT_DIR : SKILL_SNAPSHOT_DIR;
      const { runner } = fakeRuntime({
        script: async (ctx) => {
          const root = at(ctx.options.skillDirectories, 0);
          const isTarget = path.basename(root) === target;
          if (!isTarget || alsoOwn) ctx.invokeSkill(project.skill.name);
          if (isTarget) {
            if (wrong !== "other") {
              ctx.invokeSkill(project.skill.name, {
                path: path.join(
                  path.dirname(root),
                  wrong === "candidate" ? SKILL_SNAPSHOT_DIR : BASELINE_SNAPSHOT_DIR,
                  project.skill.name,
                  "SKILL.md",
                ),
              });
            } else {
              ctx.invokeSkill("other-skill", {
                path: path.join(project.root, "other-skill", "SKILL.md"),
              });
            }
          }
          await ctx.writeWorkspaceFile("report.json", '{"total":2}');
        },
      });
      const result = await executeBenchmark(
        options(project, {
          kind,
          arms: VERSION_ARMS,
          baseline,
          selection: { caseIds: [evalId], tags: [] },
        }),
        deps(project, runner),
      );
      expect(result).toMatchObject({ recorded: 2, invalid: 1 });
      const loaded = await readBenchmark(result.runDir);
      const { run, grading } = trialOf(loaded, evalId, arm);
      expect(run).toMatchObject({
        status: "completed",
        validForScoring: false,
        catalog: { ok: true },
        activation: { verdict: "unknown" },
      });
      expect(run.activatedSkills.map((entry) => entry.matchesExpected)).toEqual(
        alsoOwn ? [true, false] : [false],
      );
      expect(run.invalidReasons).toEqual([expect.stringContaining("unexpected skill")]);
      expect(grading).toMatchObject(
        kind === "trigger"
          ? { graded: false, outcome: "invalid" }
          : { graded: false, passed: null },
      );
    },
  );

  it("injects the skill as /name would, and the runtime's record of it makes the verdict", async () => {
    const project = await makeProject(temp);
    const prompts: string[] = [];
    const script: FakeScript = async (ctx) => {
      prompts.push(ctx.prompt);
      const withSkill = ctx.options.skillDirectories.length > 0;
      ctx.usage();
      await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: withSkill ? 2 : 0 }));
      ctx.assistantSays("Done.");
    };
    const { runner } = fakeRuntime({ script });

    const result = await executeBenchmark(
      options(project, { activationMode: "forced" }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ planned: 2, recorded: 2, invalid: 0, warnings: [] });
    const loaded = await readBenchmark(result.runDir);
    const mine = trialOf(loaded, "exec-1", "with_skill");
    expect(mine.run).toMatchObject({
      activationMode: "forced",
      validForScoring: true,
      activation: { verdict: "forced" },
    });
    expect(mine.run.activatedSkills).toEqual([
      expect.objectContaining({ name: "demo-skill", trigger: "user-invoked" }),
    ]);
    expect(mine.grading).toMatchObject({ kind: "execution", graded: true, passed: true });
    const theirs = trialOf(loaded, "exec-1", "without_skill");
    expect(theirs.run).toMatchObject({
      activationMode: "auto",
      validForScoring: true,
      activation: { verdict: "not_invoked" },
    });

    const casePrompt = "Produce the demo report from data.csv.";
    expect(
      prompts.filter((prompt) => prompt.includes('explicitly invoked the "/demo-skill"')),
    ).toEqual([expect.stringContaining(casePrompt)]);
    expect(prompts).toContain(casePrompt);
  });

  it("refuses to start on a runtime that leaks skills into an isolated session", async () => {
    const project = await makeProject(temp);
    const { runner } = fakeRuntime({ catalogExtra: [builtinSkillEntry("pr-stack")] });

    const error = await rejection(executeBenchmark(options(project), deps(project, runner)));

    expect(error.code).toBe("CONTAMINATED_CATALOG");
    expect(error.message).toContain("pr-stack");
    expect(await listDir(project.base)).toEqual([]);
  });

  it("refuses to start when no one is signed in, and when the model is not offered", async () => {
    const project = await makeProject(temp);

    const signedOut = fakeRuntime({ auth: { isAuthenticated: false, authType: null } });
    expect(
      (await rejection(executeBenchmark(options(project), deps(project, signedOut.runner)))).code,
    ).toBe("AUTH_MISSING");

    const noModel = fakeRuntime({
      models: [{ id: "another-model", name: "Another", enabled: true }],
    });
    expect(
      (await rejection(executeBenchmark(options(project), deps(project, noModel.runner)))).code,
    ).toBe("MODEL_UNAVAILABLE");

    expect(await listDir(project.base)).toEqual([]);
  });

  it("marks a baseline trial invalid when the runtime activates a skill in it", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      ctx.usage();
      if (ctx.options.skillDirectories.length === 0) {
        ctx.invokeSkill("demo-skill", { path: path.join(project.skillDir, "SKILL.md") });
      } else {
        ctx.invokeSkill("demo-skill");
      }
      ctx.assistantSays("done");
    };
    const { runner } = fakeRuntime({ script });

    const result = await executeBenchmark(
      options(project, { kind: "trigger", arms: ["with_skill"] }),
      deps(project, runner),
    );
    expect(result.invalid).toBe(0);

    const paired = await executeBenchmark(
      options(project, { selection: { caseIds: ["exec-1"], tags: [] } }),
      deps(project, runner),
    );

    expect(paired).toMatchObject({ planned: 2, recorded: 2, invalid: 1 });
    const baseline = trialOf(await readBenchmark(paired.runDir), "exec-1", "without_skill");
    expect(baseline.run.validForScoring).toBe(false);
    expect(baseline.run.invalidReasons.join(" ")).toMatch(/baseline was contaminated/);
  });

  it("records a timed-out trial as invalid, never as a failure of the skill", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => ctx.hang();
    const { runner } = fakeRuntime({ script });

    const result = await executeBenchmark(
      options(project, {
        kind: "trigger",
        arms: ["with_skill"],
        repeats: 2,
        timeoutMs: 150,
        selection: { caseIds: ["t-pos"], tags: [] },
      }),
      deps(project, runner),
    );

    expect(result).toMatchObject({ planned: 2, recorded: 2, invalid: 2, aborted: false });
    const loaded = await readBenchmark(result.runDir);
    for (const { run, grading } of loaded.trials) {
      expect(run).toMatchObject({ status: "timed_out", validForScoring: false });
      expect(run.errors.map((error) => error.code)).toContain("TIMEOUT");
      expect(grading).toMatchObject({ kind: "trigger", outcome: "invalid" });
    }
  });

  it("records a cancelled trial and starts no more when the signal fires mid-run", async () => {
    const project = await makeProject(temp);
    const controller = new AbortController();
    const script: FakeScript = async (ctx) => {
      controller.abort();
      return ctx.hang();
    };
    const { runner } = fakeRuntime({ script });

    const result = await executeBenchmark(
      options(project, {
        kind: "trigger",
        arms: ["with_skill"],
        repeats: 3,
        selection: { caseIds: ["t-pos"], tags: [] },
      }),
      deps(project, runner, { signal: controller.signal }),
    );

    expect(result).toMatchObject({ planned: 3, recorded: 1, invalid: 1, aborted: true });
    expect(at((await readBenchmark(result.runDir)).trials, 0).run).toMatchObject({
      status: "cancelled",
      validForScoring: false,
    });
  });

  it("keeps trials that run side by side apart", async () => {
    const project = await makeProject(temp);
    let active = 0;
    let peak = 0;
    const waiting: Array<() => void> = [];
    const script: FakeScript = async (ctx) => {
      active += 1;
      peak = Math.max(peak, active);
      // Hold each session until two are running together; a serial executor never gets there.
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === 2) for (const release of waiting.splice(0)) release();
        else setTimeout(resolve, 400);
      });
      active -= 1;
      ctx.usage();
      if (/report/.test(ctx.prompt)) ctx.invokeSkill("demo-skill");
      ctx.assistantSays("ok");
    };
    const { runner, fake } = fakeRuntime({ script });

    const result = await executeBenchmark(
      options(project, { kind: "trigger", arms: ["with_skill"], repeats: 2, concurrency: 2 }),
      deps(project, runner),
    );

    expect(peak).toBe(2);
    expect(result).toMatchObject({ planned: 4, recorded: 4, invalid: 0 });
    const loaded = await readBenchmark(result.runDir);
    expect(loaded.warnings).toEqual([]);
    expect(new Set(loaded.trials.map((trial) => trial.run.runId)).size).toBe(4);
    expect(loaded.trials.map((trial) => trial.run.activation.verdict).toSorted()).toEqual([
      "invoked",
      "invoked",
      "not_invoked",
      "not_invoked",
    ]);
    expect(fake.ports.length).toBeGreaterThanOrEqual(5);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  describe("what reaches the artifacts", () => {
    const SECRET = "hunter2-but-longer-than-six";
    const TOKEN = `gh${"p"}_${"A1b2C3d4".repeat(5)}`;

    it("replaces paths and removes secrets from every file the tool writes", async () => {
      const project = await makeProject(temp);
      let workspace = "";
      const script: FakeScript = async (ctx) => {
        workspace = ctx.workspaceDir;
        ctx.usage();
        ctx.emit("tool.execution_start", {
          toolCallId: "call-view",
          toolName: "view",
          arguments: { path: path.join(ctx.workspaceDir, "data.csv") },
        });
        ctx.emit("tool.execution_complete", {
          toolCallId: "call-view",
          success: true,
          result: { content: `read ${path.join(project.home, "Documents", "notes.txt")}` },
          toolTelemetry: {
            restrictedProperties: {
              filePaths: JSON.stringify([path.join(ctx.workspaceDir, "data.csv")]),
            },
          },
        });
        ctx.assistantSays(
          `Workspace ${ctx.workspaceDir}; home ${project.home}; key ${SECRET}; token ${TOKEN}.`,
        );
        await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: 2 }));
      };
      const { runner } = fakeRuntime({ script });

      const result = await executeBenchmark(
        options(project, { arms: ["with_skill"] }),
        deps(project, runner, { knownSecrets: [SECRET] }),
      );

      expect(result).toMatchObject({ recorded: 1, invalid: 0 });
      const sandbox = path.dirname(workspace);
      const texts = await artifactTexts(result.runDir);
      expect(texts.map((entry) => entry.file)).toEqual(
        expect.arrayContaining([
          "manifest.json",
          "suite.snapshot.json",
          "cases/exec-1/with_skill/trial-001/run.json",
          "cases/exec-1/with_skill/trial-001/grading.json",
          "cases/exec-1/with_skill/trial-001/events.jsonl",
          "cases/exec-1/with_skill/trial-001/transcript.md",
        ]),
      );
      // Runtime telemetry holds JSON text inside a JSON string, so a path can be escaped twice.
      const once = (value: string) => JSON.stringify(value).slice(1, -1);
      const spellings = (value: string) => [value, once(value), once(once(value))];
      for (const { file, text } of texts) {
        for (const leaked of [workspace, sandbox, project.home, result.runDir, SECRET, TOKEN]) {
          for (const spelling of spellings(leaked)) {
            expect(text, `${file} must not contain ${spelling}`).not.toContain(spelling);
          }
        }
      }

      const events = texts.find((entry) => entry.file.endsWith("events.jsonl"))?.text ?? "";
      const transcript = texts.find((entry) => entry.file.endsWith("transcript.md"))?.text ?? "";
      for (const text of [events, transcript]) {
        expect(text).toContain("<sandbox>");
        expect(text).toContain("[REDACTED");
      }
      expect(events).toContain(homePlaceholder(process.platform));
    });
  });
});
