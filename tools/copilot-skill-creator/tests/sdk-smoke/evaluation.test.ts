import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CliContext } from "../../src/cli/context.ts";
import { main } from "../../src/cli/main.ts";
import type { TrialResult } from "../../src/evals/analytics.ts";
import { type LoadedBenchmark, readBenchmark, trialPaths } from "../../src/evals/artifacts.ts";
import { createCopilotRunner } from "../../src/runtime/create-runner.ts";
import { type Arm, SKILL_SNAPSHOT_DIR } from "../../src/schemas/run.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { mentionsPath } from "../support/leaks.ts";
import { TempDirs } from "../support/tmp.ts";
import { leakedSince, listDescendants, type ProcessInfo } from "./processes.ts";
import { EXAMPLE_SKILL_DIR, LIVE, PROJECT_ROOT, SKILL_NAME } from "./support.ts";

/** Benchmark folders are the evidence; they stay under the git-ignored `.skillforge/` folder. */
const RESULTS_DIR = path.join(PROJECT_ROOT, ".skillforge", "runs", "live-cli");
const EXECUTION_CASE = "execution-low-stock-report";
const TOKEN_SHAPES = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/;

interface Invocation {
  code: number;
  stdout: string;
  stderr: string;
  wallMs: number;
  leaked: ProcessInfo[];
}

/** The `--json` document of `eval run` and `trigger test`, reduced to what these tests read. */
interface BenchmarkDocument {
  schemaVersion: number;
  command: string;
  exitCode: number;
  runDir: string;
  benchmarkId: string;
  planned: number;
  recorded: number;
  invalid: number;
  aborted: boolean;
  files: { json: string; markdown: string; html: string };
}

/** Runs a command in-process the way `skillforge` does, with the real runtime loader. */
async function skillforge(
  args: string[],
  options: { runtime?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<Invocation> {
  const env = options.env ?? process.env;
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    io: { stdout: (text) => out.push(text), stderr: (text) => err.push(text) },
    env,
    cwd: PROJECT_ROOT,
    platform: process.platform,
    nodeVersion: process.versions.node,
    version: "live",
    home: os.homedir(),
    open: async () => undefined,
    loadRuntime: async () => {
      if (options.runtime === false) throw new Error("this command must not start a runtime");
      return createCopilotRunner({ baseEnv: env });
    },
  };
  const before = listDescendants();
  const started = Date.now();
  const code = await main(args, ctx);
  const wallMs = Date.now() - started;
  const leaked = await leakedSince(before);
  return { code, stdout: out.join(""), stderr: err.join(""), wallMs, leaked };
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
}

/** Every file under `dir` with its hash, so "nothing changed" is a single comparison. */
async function hashFolder(dir: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const file of await filesUnder(dir)) {
    hashes[path.relative(dir, file)] = sha256Hex(await readFile(file));
  }
  return hashes;
}

function trialOf(benchmark: LoadedBenchmark, arm: Arm, evalId: string): TrialResult {
  const found = benchmark.trials.find((t) => t.run.arm === arm && t.run.evalId === evalId);
  if (!found) throw new Error(`no ${arm} trial was recorded for ${evalId}`);
  return found;
}

async function eventsOf(benchmark: LoadedBenchmark, { run }: TrialResult): Promise<string> {
  const paths = trialPaths(benchmark.dir, run.evalId, run.arm, run.trial);
  return readFile(paths.eventsFile, "utf8");
}

function eventTypes(events: string): string[] {
  return events
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => String((JSON.parse(line) as { type?: unknown }).type));
}

/** The skill text the runtime injected: the `content` of the `skill.invoked` event. */
function injectedText(events: string): string {
  for (const line of events.split("\n")) {
    if (line === "") continue;
    const event = JSON.parse(line) as { type?: unknown; data?: { content?: unknown } };
    if (event.type === "skill.invoked" && typeof event.data?.content === "string") {
      return event.data.content;
    }
  }
  throw new Error("the events hold no skill.invoked event with content");
}

/** The folder is readable by anyone it is shared with, so it must hold no private path or credential. */
async function expectNoLeaks(dir: string, sandboxRoot: string): Promise<void> {
  const places = {
    "home folder": os.homedir(),
    "benchmark folder": dir,
    "sandbox root": sandboxRoot,
  };
  const files = await filesUnder(dir);
  expect(files.length).toBeGreaterThan(10);
  const leaks: string[] = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    const where = path.relative(dir, file);
    for (const [label, place] of Object.entries(places)) {
      if (mentionsPath(text, place)) leaks.push(`${where}: ${label}`);
    }
    if (TOKEN_SHAPES.test(text)) leaks.push(`${where}: token-shaped string`);
  }
  expect(leaks).toEqual([]);
}

/**
 * Milestone M1 live proof: the real `eval run` and `trigger test` commands, the real Copilot
 * runtime, and the artifacts they leave. Opt-in (`npm run test:live`); the four sessions cost
 * about 1.3 premium requests. It asserts what the design makes reliable (evidence, isolation,
 * cleanup, redaction, the shape of the reports) and never whether the model passed its checks.
 */
describe.skipIf(!LIVE)("live: the evaluation commands against the real runtime", () => {
  const temps = new TempDirs();
  let sandboxRoot = "";
  let exampleBefore: Record<string, string> = {};

  beforeAll(async () => {
    await rm(RESULTS_DIR, { recursive: true, force: true });
    await mkdir(RESULTS_DIR, { recursive: true });
    // A name with a space and a non-ASCII character, as real Windows profiles have.
    sandboxRoot = await temps.make("sandboxes");
    exampleBefore = await hashFolder(EXAMPLE_SKILL_DIR);
  });

  afterAll(async () => {
    await temps.cleanup();
  });

  const shared = () => ["--out", RESULTS_DIR, "--sandbox-root", sandboxRoot, "--json"];

  describe("eval run: one command runs a paired with/without-skill test", () => {
    let command: Invocation;
    let document: BenchmarkDocument;
    let benchmark: LoadedBenchmark;
    let withSkill: TrialResult;
    let baseline: TrialResult;

    it("runs both arms and prints one JSON document, and the artifacts load back under the strict schemas", async () => {
      command = await skillforge([
        "eval",
        "run",
        EXAMPLE_SKILL_DIR,
        "--repeats",
        "1",
        "--seed",
        "7",
        ...shared(),
      ]);
      console.log(`[live:eval-run] exit=${command.code} wall=${command.wallMs}ms`);

      expect(command.code).toBe(0);
      // Progress goes to stderr, so stdout is exactly one document.
      document = JSON.parse(command.stdout) as BenchmarkDocument;
      expect(document).toMatchObject({
        schemaVersion: 1,
        command: "eval run",
        exitCode: 0,
        planned: 2,
        recorded: 2,
        invalid: 0,
        aborted: false,
      });
      expect(command.stderr).not.toBe("");
      expect(await readdir(RESULTS_DIR)).toContain(document.benchmarkId);

      benchmark = await readBenchmark(document.runDir);
      expect(benchmark.interrupted).toEqual([]);
      expect(benchmark.warnings).toEqual([]);
      expect(benchmark.trials).toHaveLength(2);
      withSkill = trialOf(benchmark, "with_skill", EXECUTION_CASE);
      baseline = trialOf(benchmark, "without_skill", EXECUTION_CASE);
    });

    it("records the exact skill.invoked evidence for the with-skill trial", async () => {
      const { run } = withSkill;
      expect(run).toMatchObject({
        status: "completed",
        validForScoring: true,
        activationMode: "auto",
        skillName: SKILL_NAME,
      });
      expect(run.activation.verdict).toBe("invoked");
      expect(run.activatedSkills).toHaveLength(1);
      expect(run.activatedSkills[0]).toMatchObject({
        name: SKILL_NAME,
        trigger: "agent-invoked",
        source: "custom",
        matchesExpected: true,
        path: `${SKILL_SNAPSHOT_DIR}/${SKILL_NAME}/SKILL.md`,
      });
      const hash = run.activatedSkills[0]?.contentSha256;
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(run.activationCrossCheck).toEqual({ agrees: true, rpcSkills: [SKILL_NAME] });
      const events = await eventsOf(benchmark, withSkill);
      expect(eventTypes(events).filter((type) => type === "skill.invoked")).toHaveLength(1);
      // The hash covers the text the runtime injected. That text leaves out the front matter, so
      // it is not the hash of SKILL.md.
      expect(hash).toBe(sha256Hex(injectedText(events)));
      expect(hash).not.toBe(run.skillMdSha256);
    });

    it("ties that evidence to a snapshot of the skill kept with the run, identified by hash", async () => {
      const snapshotted = await readFile(
        path.join(benchmark.dir, SKILL_SNAPSHOT_DIR, SKILL_NAME, "SKILL.md"),
      );
      const authored = await readFile(path.join(EXAMPLE_SKILL_DIR, "SKILL.md"));
      const hash = sha256Hex(authored);
      expect(sha256Hex(snapshotted)).toBe(hash);
      expect(withSkill.run.skillMdSha256).toBe(hash);
      expect(benchmark.manifest.skill.skillMdSha256).toBe(hash);
      expect(withSkill.run.skillSha256).toBe(benchmark.manifest.skill.snapshotSha256);
      expect(withSkill.run.isolation).toEqual({
        sourceFixtureUnchanged: true,
        snapshotUnchanged: true,
      });
    });

    it("gives the baseline no skill: an empty catalog, no skill tool, and no skill.invoked event", async () => {
      const { run } = baseline;
      expect(run).toMatchObject({
        status: "completed",
        validForScoring: true,
        skillName: null,
        skillSha256: null,
        skillMdSha256: null,
      });
      expect(run.catalog).toEqual({ ok: true, expected: [], actual: [], problems: [] });
      expect(run.surface?.tools).not.toContain("skill");
      expect(run.activation.verdict).toBe("not_invoked");
      expect(run.activatedSkills).toEqual([]);
      const events = await eventsOf(benchmark, baseline);
      expect(eventTypes(events)).not.toContain("skill.invoked");
      expect(events).not.toContain(SKILL_SNAPSHOT_DIR);
    });

    it("keeps the arms apart: separate sandboxes, the source untouched, nothing left behind", async () => {
      expect(withSkill.run.runId).not.toBe(baseline.run.runId);
      for (const { run } of [withSkill, baseline]) {
        expect(run.isolation.sourceFixtureUnchanged).toBe(true);
        expect(run.deletedFixtureFiles).toEqual([]);
        expect(run.cleanup).toEqual({
          disconnected: true,
          sessionDeleted: true,
          stopped: true,
          forced: false,
          errors: [],
          sandboxRemoved: true,
        });
      }
      expect(await readdir(sandboxRoot)).toEqual([]);
      expect(await hashFolder(EXAMPLE_SKILL_DIR)).toEqual(exampleBefore);
      expect(command.leaked).toEqual([]);
    });

    it("accounts for every file-tool call the model made, and none went outside the policy", () => {
      for (const { run } of [withSkill, baseline]) {
        const { mediation } = run;
        expect(mediation).toBeDefined();
        if (!mediation) continue;
        const { fileCalls, mediated, unmediated } = mediation;
        console.log(
          `[live:mediation] ${run.runId}: ${fileCalls} file calls, ${mediated} asked about, not asked about ${JSON.stringify(unmediated)}`,
        );
        expect(unmediated.outside).toBe(0);
        expect(mediated + unmediated.sessionFolder + unmediated.inScope + unmediated.outside).toBe(
          fileCalls,
        );
      }
    });

    it("writes the JSON, Markdown and HTML reports from the recorded trials", async () => {
      const summary: unknown = JSON.parse(await readFile(document.files.json, "utf8"));
      expect(summary).toMatchObject({
        kind: "eval",
        status: "complete",
        progress: { planned: 2, recorded: 2, missing: 0 },
        settings: { repeats: 1, seed: 7, arms: ["with_skill", "without_skill"] },
        execution: { comparison: { paired: { pairs: 1 } } },
        cost: { trials: 2 },
      });
      const html = await readFile(document.files.html, "utf8");
      expect(html).toContain("Content-Security-Policy");
      expect(html).not.toMatch(/<script/i);
      expect((await readFile(document.files.markdown, "utf8")).length).toBeGreaterThan(500);
    });

    it("is rebuilt by `skillforge report` from the artifacts alone, without starting a session", async () => {
      const again = await skillforge(["report", document.runDir, "--json"], { runtime: false });
      expect(again.code).toBe(0);
      expect(JSON.parse(again.stdout)).toMatchObject({
        schemaVersion: 1,
        summary: { kind: "eval", status: "complete" },
      });
    });

    it("leaves no private path and no credential in any artifact", async () => {
      await expectNoLeaks(benchmark.dir, sandboxRoot);
    });
  });

  describe("trigger test: a positive prompt invokes the skill and a near-miss prompt does not", () => {
    let command: Invocation;
    let document: BenchmarkDocument;
    let benchmark: LoadedBenchmark;

    it("runs one positive and one near-miss case and prints one JSON document", async () => {
      command = await skillforge([
        "trigger",
        "test",
        EXAMPLE_SKILL_DIR,
        "--case",
        "trigger-running-low,near-miss-convert",
        "--repeats",
        "1",
        ...shared(),
      ]);
      console.log(`[live:trigger-test] exit=${command.code} wall=${command.wallMs}ms`);

      expect(command.code).toBe(0);
      document = JSON.parse(command.stdout) as BenchmarkDocument;
      expect(document).toMatchObject({
        schemaVersion: 1,
        command: "trigger test",
        exitCode: 0,
        planned: 2,
        recorded: 2,
        invalid: 0,
        aborted: false,
      });
      benchmark = await readBenchmark(document.runDir);
      expect(benchmark.interrupted).toEqual([]);
      expect(benchmark.warnings).toEqual([]);
    });

    it("counts the positive prompt as a true positive, from a skill.invoked event", async () => {
      const positive = trialOf(benchmark, "with_skill", "trigger-running-low");
      expect(positive.run).toMatchObject({
        status: "completed",
        validForScoring: true,
        activation: { verdict: "invoked" },
      });
      expect(positive.run.activatedSkills).toEqual([
        expect.objectContaining({
          name: SKILL_NAME,
          trigger: "agent-invoked",
          matchesExpected: true,
        }),
      ]);
      expect(positive.grading).toMatchObject({
        kind: "trigger",
        expected: true,
        observed: true,
        outcome: "TP",
      });
      const types = eventTypes(await eventsOf(benchmark, positive));
      expect(types.filter((type) => type === "skill.invoked")).toHaveLength(1);
    });

    it("counts the near-miss prompt as a true negative only because the trial completed without one", async () => {
      const nearMiss = trialOf(benchmark, "with_skill", "near-miss-convert");
      expect(nearMiss.run).toMatchObject({
        status: "completed",
        validForScoring: true,
        activation: { verdict: "not_invoked" },
        activatedSkills: [],
      });
      // The skill was on offer the whole time; the model simply did not use it.
      expect(nearMiss.run.catalog.ok).toBe(true);
      expect(nearMiss.run.catalog.actual.map((skill) => skill.name)).toEqual([SKILL_NAME]);
      expect(nearMiss.grading).toMatchObject({
        kind: "trigger",
        expected: false,
        observed: false,
        outcome: "TN",
      });
      expect(eventTypes(await eventsOf(benchmark, nearMiss))).not.toContain("skill.invoked");
    });

    it("reports the confusion matrix and leaves the source tree, the sandboxes and the process table clean", async () => {
      const summary: unknown = JSON.parse(await readFile(document.files.json, "utf8"));
      expect(summary).toMatchObject({
        kind: "trigger",
        status: "complete",
        trigger: { confusion: { TP: 1, FN: 0, FP: 0, TN: 1 }, forced: 0, invalid: 0 },
      });
      // The near-miss prompt asks for a new file; it must land in the sandbox, not beside the skill.
      expect(await readdir(sandboxRoot)).toEqual([]);
      expect(await hashFolder(EXAMPLE_SKILL_DIR)).toEqual(exampleBefore);
      expect(command.leaked).toEqual([]);
      await expectNoLeaks(benchmark.dir, sandboxRoot);
    });
  });

  describe("a rejected token", () => {
    it("stops the command before any trial: exit 4, advice, no benchmark, no credential printed", async () => {
      const fakeToken = `gho_${"x".repeat(36)}`;
      const results = await temps.make("results");
      const command = await skillforge(
        [
          "trigger",
          "test",
          EXAMPLE_SKILL_DIR,
          "--case",
          "trigger-running-low",
          "--repeats",
          "1",
          "--out",
          results,
          "--sandbox-root",
          sandboxRoot,
        ],
        { env: { ...process.env, SKILLFORGE_GITHUB_TOKEN: fakeToken } },
      );
      console.log(`[live:rejected-token] exit=${command.code} wall=${command.wallMs}ms`);

      expect(command.code).toBe(4);
      expect(command.stderr).toContain(
        "The token read from SKILLFORGE_GITHUB_TOKEN was not accepted.",
      );
      expect(command.stdout + command.stderr).not.toContain(fakeToken);
      // The check runs before the benchmark exists, so nothing was planned, written or sandboxed.
      expect(await readdir(results)).toEqual([]);
      expect(await readdir(sandboxRoot)).toEqual([]);
      expect(command.leaked).toEqual([]);
    });
  });
});
