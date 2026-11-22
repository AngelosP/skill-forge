import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { REPORT_HELP } from "../../src/cli/commands/report.ts";
import { main } from "../../src/cli/main.ts";
import { CASES_DIR, trialPaths } from "../../src/evals/artifacts.ts";
import { SKILL_SNAPSHOT_DIR } from "../../src/schemas/run.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import { createSnapshot } from "../../src/skills/snapshots.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { produceBenchmark } from "../support/benchmark.ts";
import { type CliHarnessOptions, cliHarness } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { DEMO_SUITE, listDir, makeProject, type Project } from "../support/project.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

/** Lets one test make the write of one file fail, to see the Anthropic export undone. */
const failures = vi.hoisted(() => ({ writeFile: null as string | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const writeFile: typeof actual.writeFile = async (file, data, options) => {
    if (failures.writeFile !== null && String(file).endsWith(failures.writeFile)) {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    }
    return actual.writeFile(file, data, options);
  };
  return { ...actual, writeFile, default: { ...actual, writeFile } };
});

const temp = new TempDirs();
afterAll(() => temp.cleanup());

/** Uses the skill when it is installed, and only then gets the total right. */
const pairedScript: FakeScript = async (ctx) => {
  const withSkill = ctx.options.skillDirectories.length > 0;
  ctx.usage();
  if (withSkill) ctx.invokeSkill("demo-skill");
  await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: withSkill ? 2 : 0 }));
  ctx.assistantSays(withSkill ? "Wrote the report with the skill." : "Wrote the report by hand.");
  return undefined;
};

/** Invokes the skill for the prompt that asks for the demo report, and for no other. */
const triggerScript: FakeScript = async (ctx) => {
  ctx.usage();
  if (ctx.prompt.includes("demo report")) ctx.invokeSkill("demo-skill");
  ctx.assistantSays("ok");
  return undefined;
};

async function report(project: Project, args: string[], options: CliHarnessOptions = {}) {
  const harness = cliHarness(project, options);
  const code = await main(["report", ...args], harness.ctx);
  return {
    code,
    out: harness.stdout(),
    err: harness.stderr(),
    loads: harness.loads(),
    opened: harness.opened(),
  };
}

/** A finished evaluation: one case, with and without the skill. */
const evaluation = () => produceBenchmark(temp, { script: pairedScript });

/** A finished trigger test: two cases, two repeats each. */
const triggerTest = () =>
  produceBenchmark(temp, {
    script: triggerScript,
    options: { kind: "trigger", arms: ["with_skill"], repeats: 2 },
  });

const reportFiles = (runDir: string) => ({
  json: path.join(runDir, "benchmark.json"),
  markdown: path.join(runDir, "benchmark.md"),
  html: path.join(runDir, "review.html"),
});

describe("rebuilding the reports of a benchmark folder", () => {
  it("writes the three reports and prints the summary, without starting a model session", async () => {
    const { project, runDir } = await evaluation();
    const before = await listDir(runDir);

    const { code, out, err, loads } = await report(project, [runDir]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(loads).toBe(0);
    expect(out).toMatch(/^Skillforge a\/b evaluation: demo-skill\n/);
    expect(out).toContain(reportFiles(runDir).html);
    const added = (await listDir(runDir)).filter((name) => !before.includes(name));
    expect(added).toEqual(["benchmark.json", "benchmark.md", "review.html"]);
  });

  it("describes a trigger test as one", async () => {
    const { project, runDir } = await triggerTest();

    const { code, out, err } = await report(project, [runDir]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(out).toMatch(/^Skillforge trigger test: demo-skill\n/);
    expect(out).toContain("TP 2  FN 0  FP 0  TN 2");
  });

  it("puts back reports that were deleted or damaged after a run", async () => {
    const project = await makeProject(temp);
    const harness = cliHarness(project, { runtime: { script: pairedScript } });
    const ran = await main(
      [
        "eval",
        "run",
        "skills/demo-skill",
        "--case",
        "exec-1",
        "--repeats",
        "1",
        "--out",
        project.base,
        "--sandbox-root",
        project.sandboxRoot,
      ],
      harness.ctx,
    );
    expect(ran, harness.stderr()).toBe(ExitCode.Ok);
    const [name] = await listDir(project.base);
    const runDir = path.join(project.base, name ?? "");
    const files = reportFiles(runDir);
    const original = JSON.parse(await readFile(files.json, "utf8"));
    await rm(files.markdown);
    await writeFile(files.html, "stale");
    await writeFile(files.json, "{}");

    const { code, err } = await report(project, [runDir]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(await readFile(files.markdown, "utf8")).toContain("demo-skill");
    expect(await readFile(files.html, "utf8")).toMatch(/^<!doctype html>/i);
    const rebuilt = JSON.parse(await readFile(files.json, "utf8"));
    expect({ ...rebuilt, generatedAt: null }).toEqual({ ...original, generatedAt: null });
  });

  it("rebuilds the reports of an evaluation against an archived skill version", async () => {
    const project = await makeProject(temp);
    const snapshot = await createSnapshot(project.skillDir, {
      store: path.join(project.root, "archive"),
      reason: "manual",
      toolVersion: "1",
    });
    const skillMd = path.join(project.skillDir, "SKILL.md");
    const previousBody = await readFile(skillMd, "utf8");
    await writeFile(skillMd, previousBody.replace("# Demo", "# Demo, improved"));

    const harness = cliHarness(project, {
      runtime: {
        script: async (ctx) => {
          const offered = ctx.options.skillDirectories[0];
          if (offered === undefined) throw new Error("a version comparison must offer a skill");
          const isNew = path.basename(offered) === SKILL_SNAPSHOT_DIR;
          ctx.usage();
          ctx.invokeSkill("demo-skill");
          await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: isNew ? 2 : 0 }));
        },
      },
    });
    const ran = await main(
      [
        "eval",
        "run",
        "skills/demo-skill",
        "--case",
        "exec-1",
        "--repeats",
        "1",
        "--baseline",
        path.relative(project.root, snapshot.dir),
        "--out",
        project.base,
        "--sandbox-root",
        project.sandboxRoot,
      ],
      harness.ctx,
    );
    expect(ran, harness.stderr()).toBe(ExitCode.Ok);
    expect(harness.stderr()).toMatch(
      /^\[[12]\/2\] exec-1, new version, trial 1: passed every check \(/m,
    );
    expect(harness.stdout()).toMatch(/new version\s+previous version/i);
    expect(harness.stdout()).toContain(
      "only the new version passed 1, only the previous version passed 0",
    );

    const [name] = await listDir(project.base);
    const runDir = path.join(project.base, name ?? "");
    const manifest = JSON.parse(await readFile(path.join(runDir, "manifest.json"), "utf8"));
    expect(manifest).toHaveProperty("baseline.storeSnapshotId", snapshot.manifest.id);
    expect(
      await readFile(path.join(runDir, "baseline.snapshot", "demo-skill", "SKILL.md"), "utf8"),
    ).toBe(previousBody);

    const files = reportFiles(runDir);
    const json = await readFile(files.json, "utf8");
    const { generatedAt } = JSON.parse(json) as { generatedAt: string };
    const rebuiltAt = new Date(Date.parse(generatedAt) + 60_000);
    const originals = [
      { file: files.json, text: json, timestamp: (at: string) => `  "generatedAt": "${at}",` },
      {
        file: files.markdown,
        text: await readFile(files.markdown, "utf8"),
        timestamp: (at: string) => `| Report generated | ${at} |`,
      },
      {
        file: files.html,
        text: await readFile(files.html, "utf8"),
        timestamp: (at: string) => `<dt>Report generated</dt><dd>${at}</dd>`,
      },
    ];
    await Promise.all(originals.map(({ file }) => rm(file)));

    vi.setSystemTime(rebuiltAt);
    try {
      const { code, err, loads } = await report(project, [runDir]);
      expect(code, err).toBe(ExitCode.Ok);
      expect(loads).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    for (const { file, text, timestamp } of originals) {
      const previousTime = timestamp(generatedAt);
      expect(text, file).toContain(previousTime);
      expect(await readFile(file, "utf8"), file).toBe(
        text.replace(previousTime, timestamp(rebuiltAt.toISOString())),
      );
    }
  });

  it("finds a relative folder from the folder the command runs in", async () => {
    const { project, runDir } = await evaluation();
    const relative = path.relative(project.root, runDir);
    expect(path.isAbsolute(relative)).toBe(false);

    const { code, err } = await report(project, [relative]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(await listDir(runDir)).toEqual(expect.arrayContaining(["review.html"]));
  });

  it("says what is missing from a benchmark that did not finish", async () => {
    const { project, runDir } = await triggerTest();
    const folder = "cases/t-neg/with_skill/trial-002";
    await rm(path.join(runDir, ...folder.split("/"), "run.json"));

    const { code, out, err } = await report(project, [runDir]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(out).toContain("INCOMPLETE: 3 of 4 trials recorded");
    expect(out).toContain(`${folder} started but never finished`);
    expect(out).toContain("TP 2  FN 0  FP 0  TN 1");
  });
});

describe("--json", () => {
  it("warns about a previous trial's altered skill identity without changing its scores", async () => {
    const project = await makeProject(temp);
    const name = "execution-version-v1";
    const runDir = path.join(project.root, name);
    await cp(path.join(import.meta.dirname, "..", "fixtures", "runs", name), runDir, {
      recursive: true,
    });

    const clean = await report(project, [runDir, "--json"]);
    expect(clean.code, clean.err).toBe(ExitCode.Ok);
    const before = JSON.parse(clean.out);
    expect(before.notes.warnings).toEqual([]);
    expect(before.summary.execution).toMatchObject({
      arms: { with_skill: { passRate: 1 }, previous_skill: { passRate: 0 } },
      comparison: {
        pairedTally:
          "only the new version passed 1, only the previous version passed 0, both passed 0, neither passed 0",
      },
    });

    const trial = "count-items/previous_skill/trial-001";
    const file = path.join(runDir, "cases", trial, "run.json");
    const record = JSON.parse(await readFile(file, "utf8"));
    await writeFile(
      file,
      JSON.stringify({ ...record, skillName: "other", skillSha256: "0".repeat(64) }),
    );

    const rebuilt = await report(project, [runDir, "--json"]);
    expect(rebuilt.code, rebuilt.err).toBe(ExitCode.Ok);
    const after = JSON.parse(rebuilt.out);
    const [warning] = after.notes.warnings;
    expect(warning).toContain(trial);
    expect(warning).toContain("skillName");
    expect(warning).toContain("skillSha256");
    expect(after.summary.execution).toEqual(before.summary.execution);
    expect(await readFile(reportFiles(runDir).html, "utf8")).toContain(warning);
    const consoleReport = await report(project, [runDir]);
    expect(consoleReport.code, consoleReport.err).toBe(ExitCode.Ok);
    expect(consoleReport.out).toContain(warning);
  });

  it("identifies the previous version and describes the same comparison on stdout and disk", async () => {
    const baselineDir = path.join(await temp.make("prior"), "demo-skill");
    await writeTree(baselineDir, {
      "SKILL.md":
        "---\nname: demo-skill\ndescription: Builds a demo report from CSV.\n---\nWrite a report.json file.\n",
    });
    const skill = await loadSkill(baselineDir);
    const storeSnapshotId = "demo-skill-20261114-abcd";
    const { project, runDir } = await produceBenchmark(temp, {
      options: { arms: ["with_skill", "previous_skill"], baseline: { skill, storeSnapshotId } },
      script: async (ctx) => {
        const offered = ctx.options.skillDirectories[0];
        if (offered === undefined) throw new Error("a version comparison must offer a skill");
        const isNew = path.basename(offered) === SKILL_SNAPSHOT_DIR;
        ctx.invokeSkill("demo-skill");
        await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: isNew ? 2 : 0 }));
      },
    });

    const { code, out, err, loads } = await report(project, [runDir, "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(loads).toBe(0);
    const { summary } = JSON.parse(out);
    expect(summary).toMatchObject({
      baseline: { name: "demo-skill", storeSnapshotId, shortHash: skill.treeSha256.slice(0, 12) },
      execution: {
        arms: { with_skill: { passRate: 1 }, previous_skill: { passRate: 0 } },
        comparison: {
          referenceArm: "previous_skill",
          armLabels: { with_skill: "New version", previous_skill: "Previous version" },
          passRateDelta: 1,
          pairedTally:
            "only the new version passed 1, only the previous version passed 0, both passed 0, neither passed 0",
        },
      },
    });
    const onDisk = JSON.parse(await readFile(reportFiles(runDir).json, "utf8"));
    expect(onDisk).toEqual({ ...summary, artifacts: { interruptedTrials: [], warnings: [] } });
  });

  it("prints one document, and nothing else on stdout", async () => {
    const { project, runDir } = await evaluation();

    const { code, out, err } = await report(project, [runDir, "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(out.endsWith("}\n")).toBe(true);
    const document = JSON.parse(out) as Record<string, unknown>;
    expect(Object.keys(document).sort()).toEqual([
      "files",
      "notes",
      "runDir",
      "schemaVersion",
      "summary",
    ]);
    expect(document.schemaVersion).toBe(1);
    expect(document.files).toEqual(reportFiles(document.runDir as string));
    expect(document.notes).toEqual({ interrupted: [], warnings: [] });
    expect(document.summary).toMatchObject({
      kind: "eval",
      status: "complete",
      progress: { planned: 2, recorded: 2, missing: 0 },
    });
  });
});

describe("--open", () => {
  it("opens review.html once, and only when asked", async () => {
    const { project, runDir } = await evaluation();

    const quiet = await report(project, [runDir]);
    const asked = await report(project, [runDir, "--open"]);

    expect(quiet.opened).toEqual([]);
    expect(asked.code, asked.err).toBe(ExitCode.Ok);
    expect(asked.opened).toEqual([reportFiles(runDir).html]);
    expect(asked.err).toBe("");
  });

  it("only warns when the browser cannot be opened, and still reports", async () => {
    const { project, runDir } = await evaluation();
    const open = async () => {
      throw new Error("no   browser\nis registered");
    };

    const { code, out, err } = await report(project, [runDir, "--open"], { open });

    expect(code).toBe(ExitCode.Ok);
    expect(err).toBe(
      `warning: could not open the report (no browser is registered). Open ${reportFiles(runDir).html} in a browser yourself.\n`,
    );
    expect(out).toMatch(/^Skillforge a\/b evaluation: demo-skill\n/);
  });

  it("keeps a long reason from the system to one short line", async () => {
    const { project, runDir } = await evaluation();
    const open = async () => {
      throw new Error(`reason ${"x".repeat(2_000)}`);
    };

    const { err } = await report(project, [runDir, "--open"], { open });

    expect(err.split("\n")).toHaveLength(2);
    expect(err.length).toBeLessThan(600);
  });

  it("keeps the JSON document clean when the browser cannot be opened", async () => {
    const { project, runDir } = await evaluation();
    const open = async () => {
      throw new Error("no browser");
    };

    const { code, out, err } = await report(project, [runDir, "--json", "--open"], { open });

    expect(code).toBe(ExitCode.Ok);
    expect(JSON.parse(out)).toMatchObject({ schemaVersion: 1 });
    expect(err).toContain("warning: could not open the report (no browser).");
  });

  it("does not try to open a report that was not written", async () => {
    const project = await makeProject(temp);
    const folder = await temp.make("not-a-benchmark");

    const { code, opened } = await report(project, [folder, "--open"]);

    expect(code).toBe(ExitCode.Invalid);
    expect(opened).toEqual([]);
  });
});

describe("--anthropic", () => {
  const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8"));
  const exportTarget = async () => path.join(await temp.make("anthropic"), "export");

  it("exports the evaluation in Anthropic's layout, next to the native reports", async () => {
    const { project, runDir } = await evaluation();
    const out = await exportTarget();

    const { code, out: stdout, err, loads } = await report(project, [runDir, "--anthropic", out]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(loads).toBe(0);
    expect(await listDir(runDir)).toEqual(
      expect.arrayContaining(["benchmark.json", "benchmark.md", "review.html"]),
    );
    expect(await listDir(out)).toEqual(["benchmark.json", "benchmark.md", "eval-1"]);
    expect(await listDir(path.join(out, "eval-1"))).toEqual([
      "eval_metadata.json",
      "with_skill",
      "without_skill",
    ]);
    const runFolder = path.join(out, "eval-1", "with_skill", "run-1");
    expect(await listDir(runFolder)).toEqual([
      "eval_metadata.json",
      "grading.json",
      "outputs",
      "timing.json",
    ]);
    const saved = trialPaths(runDir, "exec-1", "with_skill", 1).outputsDir;
    expect(await readFile(path.join(runFolder, "outputs", "report.json"))).toEqual(
      await readFile(path.join(saved, "report.json")),
    );
    expect((await readJson(path.join(runFolder, "grading.json"))).summary).toEqual({
      passed: 3,
      failed: 0,
      total: 3,
      pass_rate: 1,
    });

    const benchmark = await readJson(path.join(out, "benchmark.json"));
    expect(benchmark.metadata).toMatchObject({ skill_name: "demo-skill", evals_run: [1] });
    // skill_path leads from the export to the skill as it was run, which the viewer shows.
    expect(
      await readFile(path.join(out, benchmark.metadata.skill_path, "SKILL.md"), "utf8"),
    ).toContain("name: demo-skill");
    expect(benchmark.runs.map((run: { configuration: string }) => run.configuration)).toEqual([
      "with_skill",
      "without_skill",
    ]);
    expect(benchmark.run_summary.delta.pass_rate).toBe("+0.33");

    expect(stdout).toContain("\nAnthropic export\n");
    expect(stdout).toContain("1 eval, 2 runs (with_skill, without_skill)");
    expect(stdout).toContain("[ANTHROPIC_RENUMBERED]");
    expect(stdout).toContain(`--benchmark "${path.join(out, "benchmark.json")}"`);
  });

  it("exports into an empty folder that is already there", async () => {
    const { project, runDir } = await evaluation();
    const out = await temp.make("empty export");

    const { code, err } = await report(project, [runDir, "--anthropic", out]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(await listDir(out)).toEqual(["benchmark.json", "benchmark.md", "eval-1"]);
  });

  it("adds the export to the JSON document, and only when asked", async () => {
    const { project, runDir } = await evaluation();
    const out = await exportTarget();

    const {
      code,
      out: stdout,
      err,
    } = await report(project, [runDir, "--json", "--anthropic", out]);

    expect(code, err).toBe(ExitCode.Ok);
    const document = JSON.parse(stdout) as Record<string, unknown>;
    expect(Object.keys(document)).toContain("anthropic");
    expect(document.anthropic).toMatchObject({
      dir: out,
      files: { json: path.join(out, "benchmark.json"), markdown: path.join(out, "benchmark.md") },
      evals: 1,
      runs: 2,
      leftOut: [],
      configurations: ["with_skill", "without_skill"],
    });
  });

  it("writes JSON in ASCII only, which Anthropic's scripts read in any system encoding", async () => {
    const prompt = "Produce the “demo” report from data.csv — 😀";
    const suite = {
      ...DEMO_SUITE,
      cases: DEMO_SUITE.cases.map((c) => (c.id === "exec-1" ? { ...c, prompt } : c)),
    };
    const { project, runDir } = await produceBenchmark(temp, { script: pairedScript, suite });
    const out = await exportTarget();

    const { code, err } = await report(project, [runDir, "--anthropic", out]);

    expect(code, err).toBe(ExitCode.Ok);
    const files = (await readdir(out, { recursive: true })).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(4);
    for (const file of files) {
      const bytes = await readFile(path.join(out, file));
      expect(
        bytes.every((byte) => byte < 0x80),
        file,
      ).toBe(true);
    }
    expect((await readJson(path.join(out, "eval-1", "eval_metadata.json"))).prompt).toBe(prompt);
  });

  it("notes a saved output that no longer matches its hash, and leaves it out", async () => {
    const { project, runDir } = await evaluation();
    const saved = trialPaths(runDir, "exec-1", "with_skill", 1).outputsDir;
    await writeFile(path.join(saved, "report.json"), JSON.stringify({ total: 3 }));
    const out = await exportTarget();

    const { code, err } = await report(project, [runDir, "--anthropic", out]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(await listDir(path.join(out, "eval-1", "with_skill", "run-1", "outputs"))).toEqual([]);
    const { notes } = await readJson(path.join(out, "benchmark.json"));
    expect(notes).toContain(
      'The copy of "report.json" in eval 1, with_skill, run 1 did not match its recorded hash and was removed.',
    );
  });

  describe("refuses, before it writes anything", () => {
    it("a folder that is not empty", async () => {
      const { project, runDir } = await evaluation();
      const before = await listDir(runDir);
      const out = await temp.make("taken");
      await writeFile(path.join(out, "mine.txt"), "mine");

      const { code, out: stdout, err } = await report(project, [runDir, "--anthropic", out]);

      expect(code).toBe(ExitCode.Refused);
      expect(stdout).toBe("");
      expect(err).toBe(
        `skillforge: ${out} is not empty, and an export never replaces a file. Nothing was written: choose a new or empty folder.\n`,
      );
      expect(await listDir(out)).toEqual(["mine.txt"]);
      expect(await listDir(runDir)).toEqual(before);
    });

    it("a file", async () => {
      const { project, runDir } = await evaluation();
      const file = path.join(await temp.make("holder"), "export.txt");
      await writeFile(file, "mine");

      const { code, err } = await report(project, [runDir, "--anthropic", file]);

      expect(code).toBe(ExitCode.Usage);
      expect(err).toBe(`skillforge: --anthropic ${file} is not a folder.\n`);
      expect(await readFile(file, "utf8")).toBe("mine");
    });

    it.each([CASES_DIR, SKILL_SNAPSHOT_DIR])(
      "a folder inside %s/ of the benchmark, which skillforge reads back",
      async (part) => {
        const { project, runDir } = await evaluation();
        const before = await listDir(path.join(runDir, part));
        const out = path.join(runDir, part, "anthropic");

        const { code, err } = await report(project, [runDir, "--anthropic", out]);

        expect(code).toBe(ExitCode.Refused);
        expect(err).toContain(`it is inside ${part}/ of the benchmark folder`);
        expect(await listDir(path.join(runDir, part))).toEqual(before);
      },
    );

    it("a trigger test, and names the command for its cases", async () => {
      const { project, runDir } = await triggerTest();
      const out = await exportTarget();

      const { code, err } = await report(project, [runDir, "--anthropic", out]);

      expect(code).toBe(ExitCode.Usage);
      expect(err).toContain("is a trigger test");
      expect(err).toContain("skillforge eval export <skilldir> --out <dir>");
      expect(await listDir(path.dirname(out))).toEqual([]);
    });

    it("an empty folder name", async () => {
      const project = await makeProject(temp);

      const { code, err, loads } = await report(project, ["no-such-run", "--anthropic", " "]);

      expect(code).toBe(ExitCode.Usage);
      expect(err).toBe("skillforge: Give the folder to export to: --anthropic <dir>.\n");
      expect(loads).toBe(0);
    });
  });

  it.each([
    ["a folder it made", false],
    ["an empty folder it was given", true],
  ])("removes everything it wrote when a write fails, in %s", async (_label, existing) => {
    const { project, runDir } = await evaluation();
    const holder = await temp.make("holder");
    const out = path.join(holder, "export");
    if (existing) await mkdir(out);

    failures.writeFile = "timing.json";
    const result = await report(project, [runDir, "--anthropic", out]).finally(() => {
      failures.writeFile = null;
    });

    expect(result.code).toBe(ExitCode.Failure);
    expect(result.err).toBe(
      "skillforge: The export failed: disk full. Everything it wrote was removed again.\n",
    );
    expect(await listDir(holder)).toEqual(existing ? ["export"] : []);
    expect(await listDir(out)).toEqual([]);
  });
});

describe("a folder it cannot report on", () => {
  it("names a folder that is not there", async () => {
    const project = await makeProject(temp);
    const missing = path.join(await temp.make("holder"), "no-such-run");

    const { code, out, err } = await report(project, [missing]);

    expect(code).toBe(ExitCode.Invalid);
    expect(out).toBe("");
    expect(err).toBe(`skillforge: Benchmark folder not found: ${missing}\n`);
  });

  it("says a folder with no manifest is not a benchmark, and writes nothing in it", async () => {
    const project = await makeProject(temp);
    const folder = await temp.make("not-a-benchmark");
    await writeFile(path.join(folder, "notes.txt"), "mine");

    const { code, out, err } = await report(project, [folder]);

    expect(code).toBe(ExitCode.Invalid);
    expect(out).toBe("");
    expect(err).toBe(
      `skillforge: ${folder} is not a benchmark folder: manifest.json is missing.\n`,
    );
    expect(await listDir(folder)).toEqual(["notes.txt"]);
  });

  it("refuses a damaged trial record and writes nothing", async () => {
    const { project, runDir } = await evaluation();
    const before = await listDir(runDir);
    await writeFile(
      path.join(runDir, "cases", "exec-1", "with_skill", "trial-001", "run.json"),
      "{ not json",
    );

    const { code, out, err } = await report(project, [runDir]);

    expect(code).toBe(ExitCode.Invalid);
    expect(out).toBe("");
    expect(err).toMatch(/^skillforge: .*run\.json/);
    expect(await listDir(runDir)).toEqual(before);
  });

  it("never writes through a link that stands where a report belongs", async () => {
    const { project, runDir } = await evaluation();
    const elsewhere = await temp.make("elsewhere");
    if (!(await tryLinkDir(elsewhere, reportFiles(runDir).markdown))) return;

    const { code, err } = await report(project, [runDir]);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain("benchmark.md");
    expect(await listDir(elsewhere)).toEqual([]);
  });

  it("refuses a folder that stands where a report belongs, and names it", async () => {
    const { project, runDir } = await evaluation();
    await mkdir(reportFiles(runDir).html);

    const { code, err } = await report(project, [runDir]);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain("review.html");
    expect(await listDir(reportFiles(runDir).html)).toEqual([]);
  });
});

describe("using the command wrongly", () => {
  const GIVE_ONE = "Give exactly one benchmark folder: skillforge report <run-dir>.";

  it.each<[string, string[], string]>([
    ["no folder", [], GIVE_ONE],
    ["two folders", ["a", "b"], GIVE_ONE],
    ["an option it does not have", ["a", "--bogus"], "Unknown option '--bogus'"],
  ])("rejects %s before it looks at anything", async (_label, args, message) => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await report(project, args);

    expect(code).toBe(ExitCode.Usage);
    expect(out).toBe("");
    expect(err).toBe(`skillforge: ${message}\n`);
    expect(loads).toBe(0);
  });

  it.each(["--help", "-h"])(
    "shows its help for %s, even for a folder that is not there",
    async (flag) => {
      const project = await makeProject(temp);

      const { code, out, err } = await report(project, ["no-such-run", flag]);

      expect(code).toBe(ExitCode.Ok);
      expect(err).toBe("");
      expect(out).toBe(REPORT_HELP);
      expect(out).toMatch(/^Usage: skillforge report <run-dir> \[options\]\n/);
    },
  );
});
