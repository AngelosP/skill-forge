import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { EVAL_RUN_HELP } from "../../src/cli/commands/eval.ts";
import { TRIGGER_TEST_HELP } from "../../src/cli/commands/trigger.ts";
import { main } from "../../src/cli/main.ts";
import { trialPaths } from "../../src/evals/artifacts.ts";
import { createSnapshot } from "../../src/skills/snapshots.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import { type CliHarnessOptions, cliHarness, warningLines } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { failRemovalUnder } from "../support/fs-stub.ts";
import {
  DEMO_SUITE,
  listDir,
  makeBaseline,
  makeProject,
  type Project,
} from "../support/project.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());

const SKILL = "skills/demo-skill";

/** Keeps a run inside the project's own folders. */
const inProject = (project: Project): string[] => [
  "--out",
  project.base,
  "--sandbox-root",
  project.sandboxRoot,
];

async function run(project: Project, args: string[], options: CliHarnessOptions = {}) {
  const harness = cliHarness(project, options);
  const code = await main(args, harness.ctx);
  return {
    code,
    out: harness.stdout(),
    err: harness.stderr(),
    loads: harness.loads(),
    opened: harness.opened(),
  };
}

/** The one benchmark folder a run made. */
async function onlyRun(project: Project): Promise<string> {
  const names = await listDir(project.base);
  expect(names, "exactly one benchmark folder").toHaveLength(1);
  return path.join(project.base, names[0] ?? "");
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

/** The `[n/total]` markers of the trial lines in a progress stream, in the order printed. */
function counters(stderr: string): string[] {
  return stderr
    .split("\n")
    .filter((line) => /^\[\d+\/\d+\]/.test(line))
    .map((line) => line.slice(0, line.indexOf("]") + 1));
}

/** Every text file the tool wrote itself, leaving out the copies of the skill and the model's files. */
async function writtenTexts(runDir: string): Promise<string[]> {
  const texts: string[] = [];
  for (const entry of await readdir(runDir, { recursive: true })) {
    const relative = entry.split(path.sep).join("/");
    if (relative.startsWith("candidate.snapshot") || /(^|\/)outputs(\/|$)/.test(relative)) continue;
    const full = path.join(runDir, entry);
    if ((await stat(full)).isFile()) texts.push(await readFile(full, "utf8"));
  }
  return texts;
}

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

/** Never picks the skill, which is a result and not an error. */
const quietScript: FakeScript = async (ctx) => {
  ctx.usage();
  ctx.assistantSays("ok");
  return undefined;
};

describe("a plan that cannot run is refused before anything starts", () => {
  it.each<[string, string[], string]>([
    [
      "no skill folder",
      ["trigger", "test"],
      'Give exactly one skill folder: skillforge trigger test <skilldir>. Run "skillforge trigger test --help"',
    ],
    [
      "two skill folders",
      ["eval", "run", SKILL, SKILL],
      "Give exactly one skill folder: skillforge eval run <skilldir>.",
    ],
    [
      "an option it does not have",
      ["trigger", "test", SKILL, "--bogus"],
      "Unknown option '--bogus'",
    ],
    [
      "an option followed by another option instead of its value",
      ["trigger", "test", SKILL, "--repeats"],
      "Option '--repeats' argument is ambiguous.\nDid you forget to specify the option argument for '--repeats'?",
    ],
    [
      "repeats that are not a number",
      ["trigger", "test", SKILL, "--repeats", "abc"],
      '--repeats must be a whole number such as 3, not "abc".',
    ],
    [
      "no repeats",
      ["trigger", "test", SKILL, "--repeats", "0"],
      "--repeats must be a whole number from 1 to 100, not 0.",
    ],
    [
      "a timeout of nothing",
      ["trigger", "test", SKILL, "--timeout", "0"],
      '--timeout must be a number of seconds above 0 and at most 86400, not "0".',
    ],
    [
      "more concurrency than allowed",
      ["trigger", "test", SKILL, "--concurrency", "9"],
      "--concurrency must be a whole number from 1 to 8, not 9.",
    ],
    [
      "a limit of no runs",
      ["trigger", "test", SKILL, "--max-runs", "0"],
      "--max-runs must be a positive whole number, not 0.",
    ],
    [
      "a case that is not in the suite",
      ["trigger", "test", SKILL, "--case", "nope"],
      'Case "nope" is not in the suite. The trigger cases are: t-pos, t-neg.',
    ],
    [
      "a case of the other kind",
      ["eval", "run", SKILL, "--case", "t-pos"],
      'Case "t-pos" is a trigger case, but "eval run" runs execution cases. Use "trigger test" for it.',
    ],
    [
      "tags that no case carries",
      ["trigger", "test", SKILL, "--tags", "nothing"],
      "No trigger case carries any of the tags: nothing. Tags in use: none.",
    ],
    [
      "a plan above --max-runs, with the singular where there is one",
      ["eval", "run", SKILL, "--case", "exec-1", "--max-runs", "1"],
      "That plan is 6 model sessions (1 case \u00d7 3 repeats \u00d7 2 arms), above --max-runs 1.",
    ],
    [
      "a no-skill baseline for a trigger test",
      ["trigger", "test", SKILL, "--baseline", "none"],
      "For a trigger test, --baseline needs a skill folder or a snapshot path.",
    ],
    [
      "an unrecognized trigger rule",
      ["trigger", "test", SKILL, "--trigger-rule", "sometimes"],
      '--trigger-rule must be any-time or first-tool, not "sometimes".',
    ],
    [
      "a trigger rule for an execution test",
      ["eval", "run", SKILL, "--trigger-rule", "first-tool"],
      "--trigger-rule applies only to trigger test.",
    ],
    [
      "an unrecognized taste judge",
      ["eval", "run", SKILL, "--dry-run", "--taste-judge", "auto"],
      '--taste-judge must be ai or human, not "auto".',
    ],
    [
      "a taste judge without a selected taste check",
      ["eval", "run", SKILL, "--dry-run", "--taste-judge", "human"],
      "--taste-judge applies only to suites with taste checks. None of the selected cases has one.",
    ],
    [
      "a taste judge for a trigger test",
      ["trigger", "test", SKILL, "--dry-run", "--taste-judge", "ai"],
      "--taste-judge applies only to eval run.",
    ],
    [
      "skipping the baseline of a trigger test",
      ["trigger", "test", SKILL, "--skip-baseline"],
      "--skip-baseline does not apply to a trigger test.",
    ],
    [
      "a seed for a single-arm trigger test",
      ["trigger", "test", SKILL, "--seed", "1"],
      "--seed only decides which arm of a pair runs first. Give --baseline <folder> to pair a trigger test.",
    ],
    [
      "an empty baseline path for a trigger test",
      ["trigger", "test", SKILL, "--baseline="],
      "For a trigger test, --baseline needs a skill folder or a snapshot path.",
    ],
    [
      "skipping an explicit trigger baseline",
      ["trigger", "test", SKILL, "--baseline", "v1", "--skip-baseline"],
      "--skip-baseline does not apply to a trigger test.",
    ],
    [
      "an empty baseline path",
      ["eval", "run", SKILL, "--baseline="],
      "--baseline needs a folder path or none.",
    ],
    [
      "a baseline folder that is also skipped",
      ["eval", "run", SKILL, "--skip-baseline", "--baseline", "v1"],
      "--skip-baseline runs no baseline, so --baseline has nothing to choose.",
    ],
    [
      "a baseline that is also skipped",
      ["eval", "run", SKILL, "--skip-baseline", "--baseline", "none"],
      "--skip-baseline runs no baseline, so --baseline has nothing to choose.",
    ],
  ])("%s", async (_name, args, message) => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await run(project, [...args, ...inProject(project)]);

    expect(code, err).toBe(ExitCode.Usage);
    expect(err).toContain(`skillforge: ${message}`);
    expect(err, "advice about dashes is noise for a typo").not.toContain("To specify");
    expect(out).toBe("");
    expect(loads, "no runtime may be started for a plan that cannot run").toBe(0);
    expect(await listDir(project.base)).toEqual([]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("says when an option is the last word and has no value", async () => {
    const project = await makeProject(temp);

    const { code, err, loads } = await run(project, [
      "trigger",
      "test",
      SKILL,
      ...inProject(project),
      "--repeats",
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toBe("skillforge: Option '--repeats <value>' argument missing\n");
    expect(loads).toBe(0);
  });
});

describe("a skill or suite that cannot be used", () => {
  it("says a skill folder that is not there is invalid", async () => {
    const project = await makeProject(temp);

    const { code, err, loads } = await run(project, [
      "trigger",
      "test",
      "skills/nothing-here",
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Invalid);
    expect(err).toMatch(/Skill at .*nothing-here is invalid:\n {2}- \[SKILL_DIR_MISSING\]/);
    expect(loads).toBe(0);
  });

  it("says a --suite file that is not there is invalid", async () => {
    const project = await makeProject(temp);

    const { code, err, loads } = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--suite",
      "suites/none.json",
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Invalid);
    expect(err).toMatch(/Suite .*none\.json is invalid:\n {2}- \[SUITE_NOT_FOUND\]/);
    expect(loads).toBe(0);
  });

  it("requires a taste choice but can preview human taste without starting anything", async () => {
    const project = await makeProject(temp);
    await writeFile(
      project.suiteFile,
      JSON.stringify({
        ...DEMO_SUITE,
        cases: [
          {
            id: "taste-check",
            kind: "execution",
            prompt: "Write the report summary.",
            assertions: [{ id: "sounds-like-me", type: "taste" }],
          },
        ],
      }),
    );

    const args = ["eval", "run", SKILL, "--dry-run", ...inProject(project)];
    const withoutJudge = await run(project, args);
    const withJudge = await run(project, [...args, "--taste-judge", "human"]);

    expect(withoutJudge.code, withoutJudge.err).toBe(ExitCode.Usage);
    expect(withoutJudge.err).toContain("--taste-judge is required");
    expect(withoutJudge.out).toBe("");
    expect(withoutJudge.loads).toBe(0);
    expect(withJudge.code, withJudge.err).toBe(ExitCode.Ok);
    expect(withJudge.loads).toBe(0);
    expect(await listDir(project.base)).toEqual([]);
  });

  it("refuses a suite that was written for another skill", async () => {
    const project = await makeProject(temp);
    await writeFile(
      project.suiteFile,
      JSON.stringify({ ...DEMO_SUITE, skillName: "another-skill" }),
    );

    const { code, err, loads } = await run(project, [
      "trigger",
      "test",
      SKILL,
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Invalid);
    expect(err).toContain("[SKILL_NAME_MISMATCH]");
    expect(loads).toBe(0);
  });

  it("refuses a suite kept inside the skill folder but outside evals/, before anything starts", async () => {
    const project = await makeProject(temp);
    const strayFile = path.join(project.skillDir, "suite.json");
    await mkdir(path.join(project.skillDir, "fixtures", "data"), { recursive: true });
    await writeFile(path.join(project.skillDir, "fixtures", "data", "data.csv"), "sku,qty\nA,1\n");
    await writeFile(strayFile, JSON.stringify(DEMO_SUITE));

    const { code, err, loads } = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--suite",
      strayFile,
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Invalid);
    expect(err).toContain("[SUITE_INSIDE_SKILL]");
    expect(loads).toBe(0);
    expect(await listDir(project.base)).toEqual([]);
  });

  it("asks for --suite when the skill has no suite of its own", async () => {
    const project = await makeProject(temp, { suiteOutsideSkill: true });

    const { code, err, loads } = await run(project, [
      "trigger",
      "test",
      SKILL,
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain(
      `No suite was given, and there is none at ${path.join(project.skillDir, "evals", "evals.json")}. Pass --suite <file>.`,
    );
    expect(loads).toBe(0);
  });

  it("takes a suite from beside the skill, by a path read from the folder it is run in", async () => {
    const project = await makeProject(temp, { suiteOutsideSkill: true });

    const { code, out, err } = await run(
      project,
      [
        "trigger",
        "test",
        SKILL,
        "--suite",
        "suites/evals.json",
        "--repeats",
        "1",
        ...inProject(project),
      ],
      { runtime: { script: triggerScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(out).toMatch(/^Skillforge trigger test: demo-skill\n/);
    expect(out).toContain("Report");
  });

  it("keeps results out of the skill folder when it would put them there by default", async () => {
    const project = await makeProject(temp);

    const { code, err, loads } = await run(
      project,
      ["trigger", "test", ".", "--sandbox-root", project.sandboxRoot],
      { cwd: project.skillDir },
    );

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain(
      `The default results folder ${path.join(project.skillDir, ".skillforge", "runs")} is inside the skill folder ${project.skillDir}.`,
    );
    expect(err).toContain("or choose where results go with --out <dir>.");
    expect(loads).toBe(0);
    expect(await listDir(project.skillDir)).toEqual(["SKILL.md", "evals"]);
  });

  it("keeps results out of the skill folder when --out names a place inside it", async () => {
    const project = await makeProject(temp);

    const { code, err, loads } = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--out",
      path.join(project.skillDir, "results"),
      "--sandbox-root",
      project.sandboxRoot,
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain("is inside the skill folder");
    expect(err).toContain("Choose another folder with --out.");
    expect(loads).toBe(0);
    expect(await listDir(project.skillDir)).toEqual(["SKILL.md", "evals"]);
  });

  it("refuses that place for a dry run too, rather than promising a run that cannot start", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--dry-run",
      "--out",
      path.join(project.skillDir, "results"),
      "--sandbox-root",
      project.sandboxRoot,
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain("is inside the skill folder");
    expect(out).toBe("");
  });

  it.each([
    ["results", "--out", "--sandbox-root"],
    ["workspaces", "--sandbox-root", "--out"],
  ])("keeps %s out of a case's fixture", async (_what, flag, otherFlag) => {
    const project = await makeProject(temp, { suiteOutsideSkill: true });
    const inFixture = path.join(project.fixtureDir, "inner");
    const elsewhere = flag === "--out" ? project.sandboxRoot : project.base;

    const { code, err, loads } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--suite",
      "suites/evals.json",
      flag,
      inFixture,
      otherFlag,
      elsewhere,
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain('is inside the fixture of case "exec-1"');
    expect(loads).toBe(0);
    await expect(stat(inFixture), "nothing may be made inside the fixture").rejects.toThrow();
  });

  it("refuses a sandbox folder that is the home folder, before anything starts", async () => {
    const project = await makeProject(temp);

    const { code, err, loads } = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--out",
      project.base,
      "--sandbox-root",
      project.home,
    ]);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain("Refusing to use the home directory (or one of its parents)");
    expect(loads).toBe(0);
    expect(await listDir(project.base)).toEqual([]);
  });
});

describe.each(["trigger test", "eval run"])("%s with a baseline folder", (name) => {
  const command = name.split(" ");
  it.each(["missing", "invalid"] as const)("refuses a %s baseline skill", async (problem) => {
    const project = await makeProject(temp);
    const folder = path.join("v1", "demo-skill");
    if (problem === "invalid") {
      await writeTree(path.join(project.root, folder), {
        "SKILL.md": "---\nname: demo-skill\n---\nNo description.\n",
      });
    }

    const { code, out, err, loads } = await run(project, [
      ...command,
      SKILL,
      "--baseline",
      folder,
      "--dry-run",
      ...inProject(project),
    ]);

    expect(code, err).toBe(ExitCode.Invalid);
    expect(err).toContain(
      `--baseline ${folder}: Skill at ${path.join(project.root, folder)} is invalid:`,
    );
    expect(out).toBe("");
    expect(loads).toBe(0);
  });

  it("refuses a valid baseline named differently from the candidate", async () => {
    const project = await makeProject(temp);
    const folder = path.join("old version", "other-skill");
    await writeTree(path.join(project.root, folder), {
      "SKILL.md":
        "---\nname: other-skill\ndescription: Use for other reports.\n---\nMake a report.\n",
    });

    const { code, out, err, loads } = await run(project, [
      ...command,
      SKILL,
      "--baseline",
      folder,
      "--dry-run",
      ...inProject(project),
    ]);

    expect(code, err).toBe(ExitCode.Usage);
    expect(err).toBe(
      `skillforge: --baseline "${folder}": Skill "other-skill" does not match the candidate name "demo-skill".\n`,
    );
    expect(out).toBe("");
    expect(loads).toBe(0);
  });

  it("plans both versions with the candidate's suite and displays the baseline path as given", async () => {
    const project = await makeProject(temp);
    const folder = `.${path.sep}${path.join("old  version", "demo-skill")}${path.sep}`;
    // SKILL.md alone is identical, but the version also offers a different set of resources.
    await writeTree(path.resolve(project.root, folder), {
      "SKILL.md": await readFile(project.skill.skillMdPath, "utf8"),
      "references/old-format.md": "The earlier format.\n",
    });

    const { code, out, err, loads } = await run(project, [
      ...command,
      SKILL,
      "--baseline",
      folder,
      "--dry-run",
      "--case",
      name === "trigger test" ? "t-pos" : "exec-1",
      "--seed",
      "5",
      "--repeats",
      "1",
      ...inProject(project),
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(out).toContain(`demo-skill  (${folder})\n`);
    expect(out).toMatch(/arms\s+New version, Previous version\n/);
    expect(out).toMatch(/model sessions\s+2 {2}\(1 case x 1 repeat x 2 arms\)\n/);
    expect(loads).toBe(0);
    expect(await listDir(project.base)).toEqual([]);
  });
});

describe("looking before running", () => {
  it.each([
    ["trigger test", "--help", TRIGGER_TEST_HELP],
    ["eval run", "-h", EVAL_RUN_HELP],
  ])("`%s %s` prints the help and starts nothing", async (name, flag, help) => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await run(project, [...name.split(" "), flag]);

    expect(code).toBe(ExitCode.Ok);
    expect(out).toBe(help);
    if (name === "eval run") {
      expect(out).toContain("Required for taste checks: AI judging or pending human review.");
    } else {
      expect(out).not.toContain("--taste-judge");
    }
    expect(err).toBe("");
    expect(loads).toBe(0);
  });

  it("shows the plan of a trigger test under --dry-run, and starts and creates nothing", async () => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--dry-run",
      "--repeats",
      "2",
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Ok);
    expect(out).toContain("skillforge trigger test: dry run, no model session was started");
    expect(out).toMatch(/cases\s+2 trigger cases: t-pos, t-neg\n/);
    expect(out).toMatch(/arms\s+With skill\n/);
    expect(out).toMatch(/model sessions\s+4 {2}\(2 cases x 2 repeats x 1 arm\)\n/);
    expect(out).toContain(`results go to   ${project.base}\n`);
    expect(err).toBe("");
    expect(loads, "a dry run needs no runtime and no sign-in").toBe(0);
    expect(await listDir(project.base)).toEqual([]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it.each([
    ["by default", []],
    ["with --baseline none", ["--baseline", "none"]],
  ] as const)("shows the plan of an evaluation as JSON %s", async (_mode, baselineFlags) => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--json",
      ...baselineFlags,
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Ok);
    const expected = {
      schemaVersion: 1,
      command: "eval run",
      dryRun: true,
      skill: { name: "demo-skill", dir: project.skill.dir },
      suite: { id: "demo-suite", file: project.suite.file },
      model: "claude-haiku-4.5",
      graderModel: null,
      blindCompare: false,
      activationMode: "auto",
      repeats: 3,
      arms: ["with_skill", "without_skill"],
      cases: ["exec-1"],
      trials: 6,
      graderSessions: 0,
      comparisonSessions: 0,
      sessions: 6,
      concurrency: 1,
      timeoutMs: 180_000,
      maxRuns: 60,
      outDir: project.base,
    };
    expect(out).toBe(`${JSON.stringify(expected, null, 2)}\n`);
    expect(err).toBe("");
    expect(loads).toBe(0);
  });

  it("plans only the cases that were asked for, by id or by tag", async () => {
    const tagged = {
      ...DEMO_SUITE,
      cases: DEMO_SUITE.cases.map((testCase) =>
        testCase.id === "t-neg" ? { ...testCase, tags: ["near-miss"] } : testCase,
      ),
    };
    const project = await makeProject(temp, { suite: tagged });

    const byTag = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--dry-run",
      "--json",
      "--tags",
      "near-miss",
    ]);
    const repeated = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--dry-run",
      "--json",
      "--case",
      "t-neg",
      "--case",
      "t-pos",
    ]);
    const commas = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--dry-run",
      "--json",
      "--case",
      "t-neg,t-pos",
    ]);

    expect(JSON.parse(byTag.out)).toMatchObject({ cases: ["t-neg"], trials: 3 });
    expect(JSON.parse(repeated.out)).toMatchObject({ cases: ["t-pos", "t-neg"], trials: 6 });
    expect(JSON.parse(commas.out)).toMatchObject({ cases: ["t-pos", "t-neg"], trials: 6 });
  });
});

describe("a trigger test", () => {
  it.each([
    ["default", [], "any-time", "TP"],
    ["explicit any-time", ["--trigger-rule", "any-time"], "any-time", "TP"],
    ["explicit first-tool", ["--trigger-rule", "first-tool"], "first-tool", "FN"],
  ] as const)(
    "grades late activation under %s and keeps both observations",
    async (_, flags, rule, outcome) => {
      const project = await makeProject(temp);
      const { code, err } = await run(
        project,
        [
          "trigger",
          "test",
          SKILL,
          "--case",
          "t-pos",
          "--repeats",
          "1",
          ...flags,
          ...inProject(project),
        ],
        {
          runtime: {
            script: async (ctx) => {
              await ctx.fileCall("glob", { pattern: "*.txt", path: ctx.workspaceDir });
              ctx.invokeSkill("demo-skill");
            },
          },
        },
      );
      expect(code, err).toBe(ExitCode.Ok);
      const paths = trialPaths(await onlyRun(project), "t-pos", "with_skill", 1);
      expect(await readJson(paths.gradingFile)).toMatchObject({ graded: true, rule, outcome });
      expect(await readJson(paths.runFile)).toMatchObject({
        activation: {
          verdict: "invoked",
          firstToolCall: { tool: "glob", skill: null },
          firstToolVerdict: { verdict: "not_invoked" },
        },
      });
    },
  );

  it("runs a filtered pair against the candidate's suite and refuses to exceed its cap", async () => {
    const project = await makeProject(temp, {
      suite: {
        ...DEMO_SUITE,
        cases: DEMO_SUITE.cases.map((c) => (c.id === "t-pos" ? { ...c, tags: ["core"] } : c)),
      },
    });
    const folder = path.join(project.root, "v1", "demo-skill");
    await writeTree(folder, {
      "SKILL.md": `${await readFile(project.skill.skillMdPath, "utf8")}\nEarlier instructions.\n`,
      "evals/evals.json": "Not the suite to run.",
    });
    const args = [
      "trigger",
      "test",
      SKILL,
      "--baseline",
      folder,
      "--tags",
      "core",
      "--repeats",
      "1",
      "--seed",
      "42",
      ...inProject(project),
    ];
    const refused = await run(project, [...args, "--max-runs", "1"]);
    expect(refused.code).toBe(ExitCode.Usage);
    expect(refused.err).toContain("2 model sessions (1 case \u00d7 1 repeat \u00d7 2 arms)");
    expect(refused.loads).toBe(0);

    const { code, err } = await run(project, [...args, "--max-runs", "2"], {
      runtime: { script: triggerScript },
    });
    expect(code, err).toBe(ExitCode.Ok);
    for (const label of ["new version", "previous version"]) {
      expect(err).toContain(`t-pos, ${label}, trial 1: skill invoked, as it should be`);
    }
    const manifest = await readJson(path.join(await onlyRun(project), "manifest.json"));
    expect(manifest).toMatchObject({ kind: "trigger", seed: 42, baseline: { name: "demo-skill" } });
  });

  it("runs every trigger case, prints the report on stdout, and shows the progress on stderr", async () => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await run(
      project,
      ["trigger", "test", SKILL, "--repeats", "2", ...inProject(project)],
      { runtime: { script: triggerScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(loads).toBe(1);
    const runDir = await onlyRun(project);
    expect(err).toContain("4 trials (2 cases x 2 repeats x 1 arm)");
    expect(err).toContain(`Results folder: ${runDir}\n`);
    expect(counters(err)).toEqual(["[1/4]", "[2/4]", "[3/4]", "[4/4]"]);
    expect(err).toMatch(
      /\[\d\/4\] t-pos, with skill, trial \d: skill invoked, as it should be \(\d+\.\d s\)/,
    );
    expect(err).toMatch(
      /\[\d\/4\] t-neg, with skill, trial \d: skill not invoked, as it should be/,
    );
    expect(out).toMatch(/^Skillforge trigger test: demo-skill\n/);
    expect(out).toContain("precision 100%   recall 100%   specificity 100%   F1 100%");
    expect(out).toContain("TP 2  FN 0  FP 0  TN 2");
    expect(out, "the progress stays off stdout").not.toContain("[1/4]");
    expect(out).toContain(path.join(runDir, "review.html"));
    expect(await listDir(runDir)).toEqual(
      expect.arrayContaining(["benchmark.json", "benchmark.md", "manifest.json", "review.html"]),
    );
    expect(await listDir(project.sandboxRoot), "every trial's workspace is removed").toEqual([]);
  });

  it("treats a skill that was not picked as a result, not as an error", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(
      project,
      ["trigger", "test", SKILL, "--repeats", "1", ...inProject(project)],
      { runtime: { script: quietScript } },
    );

    expect(code, "a miss is a measurement").toBe(ExitCode.Ok);
    expect(err).toContain("t-pos, with skill, trial 1: skill NOT invoked, but it should have been");
    expect(out).toContain("recall 0%");
    expect(out).toContain("TP 0  FN 1  FP 0  TN 1");
  });

  it("puts the results in .skillforge/runs of the folder it is run from by default", async () => {
    const project = await makeProject(temp);

    const { code, err } = await run(
      project,
      ["trigger", "test", SKILL, "--repeats", "1", "--sandbox-root", project.sandboxRoot],
      { runtime: { script: triggerScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(await listDir(path.join(project.root, ".skillforge", "runs"))).toHaveLength(1);
  });

  it("starts the session with the model that was asked for", async () => {
    const project = await makeProject(temp);
    const models: (string | undefined)[] = [];
    const script: FakeScript = async (ctx) => {
      models.push(ctx.options.model);
      ctx.usage();
      return undefined;
    };

    const { code, err } = await run(
      project,
      ["trigger", "test", SKILL, "--case", "t-neg", "--repeats", "1", ...inProject(project)],
      { runtime: { script } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(models).toEqual(["claude-haiku-4.5"]);
  });
});

describe("an evaluation", () => {
  it("runs each execution case with and without the skill and compares them", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(
      project,
      [
        "eval",
        "run",
        SKILL,
        "--case",
        "exec-1",
        "--repeats",
        "1",
        "--seed",
        "3",
        ...inProject(project),
      ],
      { runtime: { script: pairedScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toContain("2 trials (1 case x 1 repeat x 2 arms)");
    expect(err).toMatch(/\[\d\/2\] exec-1, with skill, trial 1: passed every check/);
    expect(err).toMatch(/\[\d\/2\] exec-1, without skill, trial 1: failed a check/);
    expect(out).toMatch(/^Skillforge a\/b evaluation: demo-skill\n/);
    expect(out).toMatch(/settings\s+1 repeat, concurrency 1, timeout 180\.0 s, seed 3\n/);
    expect(out).toMatch(/passed every check\s+1\/1 \(100%\)\s+0\/1 \(0%\)/);
    expect(out).toContain("pass rate difference (with minus without): +100 pp");
  });

  it("runs only the skill under --skip-baseline", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(
      project,
      [
        "eval",
        "run",
        SKILL,
        "--case",
        "exec-1",
        "--repeats",
        "1",
        "--skip-baseline",
        ...inProject(project),
      ],
      { runtime: { script: pairedScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toContain("1 trial (1 case x 1 repeat x 1 arm)");
    expect(await listDir(path.join(await onlyRun(project), "cases", "exec-1"))).toEqual([
      "with_skill",
    ]);
    expect(out).toMatch(/passed every check\s+1\/1 \(100%\)\s+-\n/);
    expect(out).toContain("Not measured: no without-skill baseline was run.");
    expect(out, "no comparison is made up when there was no baseline").not.toContain(
      "pass rate difference",
    );
  });

  it("repeats the order of every pair from the seed, and records the seed", async () => {
    const sessions = async (seed: string): Promise<{ order: string[]; manifest: unknown }> => {
      const project = await makeProject(temp);
      const order: string[] = [];
      const script: FakeScript = async (ctx) => {
        order.push(ctx.options.skillDirectories.length > 0 ? "with" : "without");
        return pairedScript(ctx);
      };
      const { code, err } = await run(
        project,
        [
          "eval",
          "run",
          SKILL,
          "--case",
          "exec-1",
          "--repeats",
          "6",
          "--seed",
          seed,
          ...inProject(project),
        ],
        { runtime: { script } },
      );
      expect(code, err).toBe(ExitCode.Ok);
      return {
        order,
        manifest: await readJson(path.join(await onlyRun(project), "manifest.json")),
      };
    };

    const first = await sessions("11");
    const second = await sessions("11");

    expect(first.order).toHaveLength(12);
    expect(second.order).toEqual(first.order);
    expect(first.manifest).toMatchObject({ seed: 11 });
    expect((second.manifest as { plan: unknown }).plan).toEqual(
      (first.manifest as { plan: unknown }).plan,
    );
  });

  it("records where the token came from, the variables that can change a run and the PATH additions", async () => {
    const project = await makeProject(temp);

    const { code, err } = await run(
      project,
      ["eval", "run", SKILL, "--case", "exec-1", ...inProject(project)],
      {
        runtime: { script: pairedScript },
        tokenSource: "COPILOT_GITHUB_TOKEN",
        runtimeVariables: ["NODE_EXTRA_CA_CERTS", "TZ"],
        addedPathDirs: ["D:\\gh"],
      },
    );

    expect(code, err).toBe(ExitCode.Ok);
    const manifest = await readJson(path.join(await onlyRun(project), "manifest.json"));
    expect(manifest.environment).toMatchObject({
      tokenSource: "COPILOT_GITHUB_TOKEN",
      variables: ["NODE_EXTRA_CA_CERTS", "TZ"],
      addedPathDirs: ["D:\\gh"],
      sandboxRoot: "custom",
    });
  });
});

describe("an evaluation against an earlier version of the skill", () => {
  const OLD = "versions/v1/demo-skill";

  /** Uses whichever version it is offered; only the current one gets the total right. */
  const versionScript: FakeScript = async (ctx) => {
    const current = ctx.options.skillDirectories.some((dir) => dir.endsWith("candidate.snapshot"));
    ctx.usage();
    ctx.invokeSkill("demo-skill");
    await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: current ? 2 : 0 }));
    ctx.assistantSays("Wrote the report.");
    return undefined;
  };

  const snapshotOf = async (project: Project) => {
    const old = await makeBaseline(project);
    return createSnapshot(old.dir, {
      store: path.join(project.root, "store"),
      reason: "manual",
      toolVersion: "0.0.0-test",
    });
  };

  it("compares the skill with the earlier version, each trial with its own copy of one", async () => {
    const project = await makeProject(temp);
    await makeBaseline(project);

    const { code, out, err } = await run(
      project,
      ["eval", "run", SKILL, "--repeats", "1", "--baseline", OLD, ...inProject(project)],
      { runtime: { script: versionScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toMatch(/\[\d\/2\] exec-1, new version, trial 1: passed every check/);
    expect(err).toMatch(/\[\d\/2\] exec-1, previous version, trial 1: failed a check/);
    expect(out).toMatch(/passed every check\s+1\/1 \(100%\)\s+0\/1 \(0%\)/);
    expect(out).toContain("pass rate difference (new minus previous): +100 pp");
    const runDir = await onlyRun(project);
    expect(await listDir(path.join(runDir, "cases", "exec-1"))).toEqual([
      "previous_skill",
      "with_skill",
    ]);
    expect(await listDir(path.join(runDir, "baseline.snapshot"))).toEqual(["demo-skill"]);
    const manifest = await readJson(path.join(runDir, "manifest.json"));
    expect(manifest).toMatchObject({
      arms: ["with_skill", "previous_skill"],
      baseline: { name: "demo-skill", snapshotDir: "baseline.snapshot", storeSnapshotId: null },
    });
  });

  it("shows the earlier version in the plan of a dry run", async () => {
    const project = await makeProject(temp);
    const old = await makeBaseline(project);

    const human = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--baseline",
      OLD,
      ...inProject(project),
    ]);
    const json = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--json",
      "--baseline",
      OLD,
      ...inProject(project),
    ]);

    expect(human.code, human.err).toBe(ExitCode.Ok);
    expect(human.out).toMatch(/arms\s+New version, Previous version\n/);
    expect(human.out).toContain(`baseline        demo-skill  (${OLD})\n`);
    expect(human.err).toBe("");
    expect(json.code, json.err).toBe(ExitCode.Ok);
    expect(JSON.parse(json.out)).toMatchObject({
      arms: ["with_skill", "previous_skill"],
      baseline: { name: "demo-skill", dir: old.dir, storeSnapshotId: null },
      trials: 6,
    });
    expect(human.loads + json.loads).toBe(0);
  });

  it("checks a snapshot used as the earlier version and records which snapshot it was", async () => {
    const project = await makeProject(temp);
    const snapshot = await snapshotOf(project);

    const { code, out, err } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--json",
      "--baseline",
      snapshot.skillDir,
      ...inProject(project),
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(JSON.parse(out)).toMatchObject({
      baseline: { name: "demo-skill", storeSnapshotId: snapshot.manifest.id },
    });
  });

  it("refuses a snapshot that was changed after it was taken", async () => {
    const project = await makeProject(temp);
    const snapshot = await snapshotOf(project);
    const skillMd = path.join(snapshot.skillDir, "SKILL.md");
    await writeFile(skillMd, `${await readFile(skillMd, "utf8")}\nEdited later.\n`);

    const { code, out, err, loads } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--baseline",
      snapshot.skillDir,
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Invalid);
    expect(err).toContain(`--baseline "${snapshot.skillDir}": `);
    expect(err).toContain("does not match its manifest");
    expect(out).toBe("");
    expect(loads).toBe(0);
    expect(await listDir(project.base)).toEqual([]);
  });

  it("names --baseline when the earlier version is missing, and refuses another skill", async () => {
    const project = await makeProject(temp);
    await makeBaseline(project, { name: "other-skill" });

    const missing = await run(project, [
      "eval",
      "run",
      SKILL,
      "--baseline",
      "versions/nowhere",
      ...inProject(project),
    ]);
    const other = await run(project, [
      "eval",
      "run",
      SKILL,
      "--baseline",
      "versions/v1/other-skill",
      ...inProject(project),
    ]);

    expect(missing.code).toBe(ExitCode.Invalid);
    expect(missing.err).toContain("skillforge: --baseline versions/nowhere: ");
    expect(other.code).toBe(ExitCode.Usage);
    expect(other.err).toContain(
      'Skill "other-skill" does not match the candidate name "demo-skill"',
    );
    expect(missing.loads + other.loads).toBe(0);
  });

  it("refuses an identical earlier version even for a dry run", async () => {
    const project = await makeProject(temp);
    await makeBaseline(project, {
      body: "# Demo\n\nRead data.csv and write report.json with the number of rows as total.\n",
    });

    const { code, err, loads } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--baseline",
      OLD,
      ...inProject(project),
    ]);

    expect(code, err).toBe(ExitCode.Usage);
    expect(err).toContain("identical to the candidate");
    expect(loads).toBe(0);
  });
});

describe("an evaluation with rubric criteria", () => {
  const GRADER = "gpt-grader";
  const BOTH_MODELS = [
    { id: "claude-haiku-4.5", name: "Claude Haiku 4.5", enabled: true },
    { id: GRADER, name: "Grader", enabled: true },
  ];
  const RUBRIC_SUITE = {
    ...DEMO_SUITE,
    cases: DEMO_SUITE.cases.map((testCase) =>
      testCase.kind === "execution"
        ? {
            ...testCase,
            assertions: [
              ...(testCase.assertions ?? []),
              {
                id: "counts-rows",
                type: "rubric",
                criterion: "report.json gives the number of data rows as its total.",
              },
            ],
          }
        : testCase,
    ),
  };

  /** A trial as in pairedScript; a grader passes the criterion when the report says 2. */
  const gradingScript: FakeScript = async (ctx) => {
    if (!ctx.prompt.includes("verdict.json")) return pairedScript(ctx);
    ctx.usage();
    const passed = ctx.prompt.includes('{"total":2}');
    await ctx.writeWorkspaceFile(
      "verdict.json",
      JSON.stringify({ criteria: [{ id: "counts-rows", passed, evidence: "Read report.json." }] }),
    );
    ctx.assistantSays("Graded.");
    return undefined;
  };

  it("shows the grader model and its sessions in the plan of a dry run", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });
    const args = ["eval", "run", SKILL, "--dry-run", "--grader-model", GRADER, "--repeats", "2"];

    const text = await run(project, [...args, ...inProject(project)]);
    const json = await run(project, [...args, "--json", ...inProject(project)]);

    expect(text.code, text.err).toBe(ExitCode.Ok);
    expect(text.out).toMatch(/grader model\s+gpt-grader {2}\(grades the rubric criteria\)\n/);
    expect(text.out).toMatch(
      /model sessions\s+8 {2}\(4 trials: 1 case x 2 repeats x 2 arms, and up to 4 grading sessions\)\n/,
    );
    expect(JSON.parse(json.out)).toMatchObject({
      model: "claude-haiku-4.5",
      graderModel: GRADER,
      trials: 4,
      graderSessions: 4,
      sessions: 8,
    });
    expect(text.loads + json.loads).toBe(0);
  });

  it("counts the grading sessions against --max-runs", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });

    const { code, err } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--repeats",
      "2",
      "--max-runs",
      "6",
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain(
      "8 model sessions (4 trials: 1 case × 2 repeats × 2 arms, and up to 4 grading sessions), above --max-runs 6.",
    );
    expect(err).toContain("--max-runs 8");
  });

  it("grades the criteria in sessions of the grader model, and keeps their records", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });

    const { code, out, err } = await run(
      project,
      ["eval", "run", SKILL, "--repeats", "1", "--grader-model", GRADER, ...inProject(project)],
      { runtime: { script: gradingScript, models: BOTH_MODELS } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toContain("Rubric criteria are graded by gpt-grader, in up to 2 more sessions");
    expect(out).toMatch(/passed every check\s+1\/1 \(100%\)\s+0\/1 \(0%\)/);
    const runDir = await onlyRun(project);
    expect(await readJson(path.join(runDir, "manifest.json"))).toMatchObject({
      modelGrading: { model: GRADER },
    });
    const sessions = await listDir(path.join(runDir, "model-grading", "sessions"));
    expect(sessions.map((name) => name.replace(/^0[12]-/, "")).toSorted()).toEqual([
      "exec-1-with_skill-trial-001",
      "exec-1-without_skill-trial-001",
    ]);
    for (const name of sessions) {
      const record = await readJson(
        path.join(runDir, "model-grading", "sessions", name, "session.json"),
      );
      expect(record).toMatchObject({ model: GRADER, status: "completed", usable: true });
    }
    expect(await readJson(path.join(runDir, "benchmark.json"))).toMatchObject({
      modelGrading: { model: GRADER, sessions: 2, usable: 2, verdicts: 2, passed: 1 },
      caveats: expect.arrayContaining([expect.objectContaining({ code: "MODEL_GRADED" })]),
    });
    expect(out).toMatch(/^ {2}grading +gpt-grader: 2 grading sessions, 2 with a usable verdict;/m);
  });

  it("names --grader-model when the account is not offered that model", async () => {
    const project = await makeProject(temp, { suite: RUBRIC_SUITE });

    const { code, err } = await run(
      project,
      ["eval", "run", SKILL, "--grader-model", "not-a-model", ...inProject(project)],
      { runtime: { script: gradingScript } },
    );

    expect(code).toBe(ExitCode.Environment);
    expect(err).toContain('Model "not-a-model" is not offered to this account.');
    expect(err).toContain("Choose one with --grader-model.");
    expect(await listDir(project.base)).toEqual([]);
  });

  it("refuses --grader-model for a trigger test, and warns when nothing has a rubric", async () => {
    const project = await makeProject(temp);

    const trigger = await run(project, [
      "trigger",
      "test",
      SKILL,
      "--dry-run",
      "--grader-model",
      GRADER,
      ...inProject(project),
    ]);
    const plain = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--json",
      "--grader-model",
      GRADER,
      ...inProject(project),
    ]);

    expect(trigger.code).toBe(ExitCode.Usage);
    expect(trigger.err).toContain("--grader-model applies only to eval run");
    expect(plain.code).toBe(ExitCode.Ok);
    expect(warningLines(plain.err).join(" ")).toContain(
      "--grader-model gpt-grader has nothing to grade: no selected execution case has rubric criteria.",
    );
    expect(JSON.parse(plain.out)).toMatchObject({
      graderModel: null,
      graderSessions: 0,
      sessions: 6,
    });
  });
});

describe("an evaluation compared blind", () => {
  /** A trial as in pairedScript; the comparator prefers whichever output has the right total. */
  const comparingScript: FakeScript = async (ctx) => {
    if (!ctx.prompt.includes("comparison.json")) return pairedScript(ctx);
    ctx.usage();
    const outputA = ctx.prompt.slice(
      ctx.prompt.indexOf("# Output A"),
      ctx.prompt.indexOf("# Output B"),
    );
    const winner = outputA.includes('{"total":2}') ? "A" : "B";
    await ctx.writeWorkspaceFile(
      "comparison.json",
      JSON.stringify({ winner, reasoning: `${winner} has the right total.` }),
    );
    ctx.assistantSays("Compared.");
    return undefined;
  };

  it("shows the comparison sessions and the comparator in the plan of a dry run", async () => {
    const project = await makeProject(temp);
    const args = ["eval", "run", SKILL, "--dry-run", "--blind-compare", "--repeats", "2"];

    const text = await run(project, [...args, ...inProject(project)]);
    const json = await run(project, [...args, "--json", ...inProject(project)]);

    expect(text.code, text.err).toBe(ExitCode.Ok);
    expect(text.out).toMatch(
      /grader model\s+claude-haiku-4\.5 {2}\(compares the outputs blind\)\n/,
    );
    expect(text.out).toMatch(
      /model sessions\s+6 {2}\(4 trials: 1 case x 2 repeats x 2 arms, and up to 2 comparison sessions\)\n/,
    );
    expect(JSON.parse(json.out)).toMatchObject({
      graderModel: "claude-haiku-4.5",
      blindCompare: true,
      trials: 4,
      graderSessions: 0,
      comparisonSessions: 2,
      sessions: 6,
    });
    expect(text.loads + json.loads).toBe(0);
  });

  it("names both jobs of the grader model when it also grades rubric criteria", async () => {
    const suite = {
      ...DEMO_SUITE,
      cases: DEMO_SUITE.cases.map((testCase) =>
        testCase.kind === "execution"
          ? {
              ...testCase,
              assertions: [
                ...(testCase.assertions ?? []),
                { id: "counts-rows", type: "rubric", criterion: "The total counts the data rows." },
              ],
            }
          : testCase,
      ),
    };
    const project = await makeProject(temp, { suite });

    const { code, out, err } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--blind-compare",
      "--grader-model",
      "gpt-grader",
      "--repeats",
      "2",
      ...inProject(project),
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(out).toMatch(
      /grader model\s+gpt-grader {2}\(grades the rubric criteria and compares the outputs blind\)\n/,
    );
    expect(out).toMatch(
      /model sessions\s+10 {2}\(4 trials: 1 case x 2 repeats x 2 arms, up to 4 grading sessions, and up to 2 comparison sessions\)\n/,
    );
    expect(warningLines(err)).toEqual([]);
  });

  it("counts the comparison sessions against --max-runs", async () => {
    const project = await makeProject(temp);

    const { code, err } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--blind-compare",
      "--repeats",
      "2",
      "--max-runs",
      "5",
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain(
      "6 model sessions (4 trials: 1 case × 2 repeats × 2 arms, and up to 2 comparison sessions), above --max-runs 5.",
    );
  });

  it.each<[string, string[], string]>([
    [
      "a trigger test",
      ["trigger", "test", SKILL, "--blind-compare"],
      "--blind-compare applies only to eval run",
    ],
    [
      "an evaluation without a baseline",
      ["eval", "run", SKILL, "--blind-compare", "--skip-baseline"],
      "cannot be used with --skip-baseline",
    ],
  ])("refuses --blind-compare for %s", async (_name, args, message) => {
    const project = await makeProject(temp);

    const { code, err, loads } = await run(project, [...args, "--dry-run", ...inProject(project)]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain(message);
    expect(loads).toBe(0);
  });

  it("compares each pair after the trials, and reports which output was preferred", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(
      project,
      ["eval", "run", SKILL, "--repeats", "1", "--blind-compare", ...inProject(project)],
      { runtime: { script: comparingScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toContain(
      "The two arms' outputs are compared blind by claude-haiku-4.5, in up to 1 more session",
    );
    expect(err).toMatch(/^\[1\/1\] blind comparison, exec-1, trial 1: with skill preferred \(/m);
    const runDir = await onlyRun(project);
    expect(await readJson(path.join(runDir, "manifest.json"))).toMatchObject({
      blindComparison: { model: "claude-haiku-4.5" },
    });
    expect(
      await readJson(path.join(runDir, "comparisons", "exec-1", "trial-001", "comparison.json")),
    ).toMatchObject({ preferred: "with_skill", error: null });
    expect(await readJson(path.join(runDir, "benchmark.json"))).toMatchObject({
      blindComparison: { eligible: 1, compared: 1, withSkillPreferred: 1, sessions: 1 },
    });
    expect(out).toMatch(
      /^ {2}blind comparison +claude-haiku-4\.5: 1 pair scored in both arms: 1 compared; 1 comparison session, /m,
    );
    expect(out).toContain(
      "  claude-haiku-4.5 preferred: with skill 1, without skill 0, tie 0; no usable answer 0",
    );
    for (const file of ["benchmark.md", "review.html"]) {
      expect(await readFile(path.join(runDir, file), "utf8")).toContain("Blind comparison");
    }
  });
});

describe("an evaluation with the skill injected", () => {
  /** Never picks the skill itself, so any activation in the record is the injection. */
  const injectedScript: FakeScript = async (ctx) => {
    const withSkill = ctx.options.skillDirectories.length > 0;
    ctx.usage();
    await ctx.writeWorkspaceFile("report.json", JSON.stringify({ total: withSkill ? 2 : 0 }));
    ctx.assistantSays("Wrote the report.");
    return undefined;
  };

  it("lists --activation in the help of eval run only", () => {
    expect(EVAL_RUN_HELP).toMatch(/--activation auto\|forced/);
    expect(TRIGGER_TEST_HELP).not.toContain("--activation");
  });

  it("shows the injection in the plan of a dry run, and starts nothing", async () => {
    const project = await makeProject(temp);
    const args = ["eval", "run", SKILL, "--dry-run", "--activation", "forced"];

    const text = await run(project, [...args, ...inProject(project)]);
    const json = await run(project, [...args, "--json", ...inProject(project)]);
    const plain = await run(project, [
      "eval",
      "run",
      SKILL,
      "--dry-run",
      "--json",
      ...inProject(project),
    ]);

    expect(text.code, text.err).toBe(ExitCode.Ok);
    expect(text.out).toMatch(
      /activation\s+forced {2}\(the skill is injected into each with-skill trial, as \/demo-skill would\)\n/,
    );
    expect(JSON.parse(json.out)).toMatchObject({ activationMode: "forced" });
    expect(JSON.parse(plain.out)).toMatchObject({ activationMode: "auto" });
    expect(text.loads + json.loads + plain.loads).toBe(0);
  });

  it.each<[string, string[], string]>([
    [
      "a mode it does not know",
      ["eval", "run", SKILL, "--activation", "eager"],
      '--activation must be auto or forced, not "eager".',
    ],
    [
      "a trigger test",
      ["trigger", "test", SKILL, "--activation", "forced"],
      "--activation forced applies only to eval run",
    ],
  ])("refuses --activation for %s", async (_name, args, message) => {
    const project = await makeProject(temp);

    const { code, err, loads } = await run(project, [...args, "--dry-run", ...inProject(project)]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain(message);
    expect(loads).toBe(0);
  });

  it("refuses to inject a skill that cannot be invoked as a command", async () => {
    const project = await makeProject(temp);
    const skillMd = path.join(project.skillDir, "SKILL.md");
    const text = await readFile(skillMd, "utf8");
    await writeFile(skillMd, text.replace("\n---\n", "\nuser-invocable: false\n---\n"));

    const { code, err, loads } = await run(project, [
      "eval",
      "run",
      SKILL,
      "--activation",
      "forced",
      "--dry-run",
      ...inProject(project),
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain("sets user-invocable: false");
    expect(loads).toBe(0);
  });

  it("injects the skill, says so as it starts, and reports what the run measures", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(
      project,
      ["eval", "run", SKILL, "--repeats", "1", "--activation", "forced", ...inProject(project)],
      { runtime: { script: injectedScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toContain(
      "The skill is injected into every trial that is offered it, before the case prompt",
    );
    const runDir = await onlyRun(project);
    expect(await readJson(path.join(runDir, "manifest.json"))).toMatchObject({
      activationMode: "forced",
    });
    const summary = await readJson(path.join(runDir, "benchmark.json"));
    expect(summary).toMatchObject({ settings: { activationMode: "forced" } });
    expect((summary.caveats as { code: string }[]).map((c) => c.code)).toContain(
      "FORCED_ACTIVATION",
    );
    expect(await readJson(trialPaths(runDir, "exec-1", "with_skill", 1).runFile)).toMatchObject({
      activationMode: "forced",
      activation: { verdict: "forced" },
    });
    expect(out).toMatch(/settings +.*, activation forced\n/);
  });
});

describe("--json", () => {
  it("prints one JSON document on stdout and keeps the progress on stderr", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(
      project,
      ["eval", "run", SKILL, "--case", "exec-1", "--repeats", "1", "--json", ...inProject(project)],
      { runtime: { script: pairedScript } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    const doc = JSON.parse(out) as Record<string, unknown>;
    const runDir = await onlyRun(project);
    expect(Object.keys(doc)).toEqual([
      "schemaVersion",
      "command",
      "exitCode",
      "runDir",
      "benchmarkId",
      "planned",
      "recorded",
      "invalid",
      "aborted",
      "warnings",
      "leftovers",
      "files",
      "notes",
      "summary",
    ]);
    expect(doc).toMatchObject({
      schemaVersion: 1,
      command: "eval run",
      exitCode: 0,
      runDir,
      benchmarkId: path.basename(runDir),
      planned: 2,
      recorded: 2,
      invalid: 0,
      aborted: false,
      files: {
        json: path.join(runDir, "benchmark.json"),
        markdown: path.join(runDir, "benchmark.md"),
        html: path.join(runDir, "review.html"),
      },
      summary: { kind: "eval" },
    });
    expect(counters(err)).toEqual(["[1/2]", "[2/2]"]);
  });

  it("gives the same exit code in the document as the process would", async () => {
    const project = await makeProject(temp);

    const { code, out } = await run(
      project,
      [
        "trigger",
        "test",
        SKILL,
        "--case",
        "t-pos",
        "--repeats",
        "1",
        "--timeout",
        "0.2",
        "--json",
        ...inProject(project),
      ],
      { runtime: { script: async (ctx) => ctx.hang() } },
    );

    expect(code).toBe(ExitCode.Incomplete);
    expect(JSON.parse(out)).toMatchObject({ exitCode: 5, planned: 1, recorded: 1, invalid: 1 });
  });
});

describe("when the run goes wrong", () => {
  it("reports a trial that timed out as not scored, and exits 5", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(
      project,
      [
        "trigger",
        "test",
        SKILL,
        "--case",
        "t-pos",
        "--repeats",
        "1",
        "--timeout",
        "0.2",
        ...inProject(project),
      ],
      { runtime: { script: async (ctx) => ctx.hang() } },
    );

    expect(code).toBe(ExitCode.Incomplete);
    expect(err).toContain("t-pos, with skill, trial 1: not scored (timed out)");
    expect(out).toContain("Every trial was invalid, so nothing could be scored.");
    expect(out).toContain("t-pos with_skill #1 [timed_out]: the run timed out");
    expect(await listDir(await onlyRun(project))).toEqual(
      expect.arrayContaining(["benchmark.json", "benchmark.md", "review.html"]),
    );
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("stops when the signal fires, reports what it has, and exits 5", async () => {
    const project = await makeProject(temp);
    const controller = new AbortController();
    let calls = 0;
    const script: FakeScript = async (ctx) => {
      calls += 1;
      if (calls === 2) controller.abort();
      if (calls >= 2) return ctx.hang();
      return triggerScript(ctx);
    };

    const { code, out, err } = await run(
      project,
      ["trigger", "test", SKILL, "--case", "t-pos", "--repeats", "3", ...inProject(project)],
      { runtime: { script }, signal: controller.signal },
    );

    expect(code).toBe(ExitCode.Incomplete);
    expect(calls, "no third trial was started").toBe(2);
    expect(err).toContain("t-pos, with skill, trial 2: not scored (cancelled)");
    expect(out).toContain("trials     INCOMPLETE: 2 of 3 trials recorded");
    expect(out).toContain("t-pos with_skill #2 [cancelled]: the run was cancelled");
    expect(await listDir(await onlyRun(project))).toContain("review.html");
  });

  it("does not start a session when the signal has already fired", async () => {
    const project = await makeProject(temp);
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const script: FakeScript = async (ctx) => {
      calls += 1;
      return triggerScript(ctx);
    };

    const { code, err } = await run(
      project,
      ["trigger", "test", SKILL, "--repeats", "1", ...inProject(project)],
      { runtime: { script }, signal: controller.signal },
    );

    expect(calls).toBe(0);
    expect(code).toBe(ExitCode.Incomplete);
    expect(err).toBe("skillforge: The benchmark was cancelled before it started.\n");
    expect(await listDir(project.base), "nothing was recorded").toEqual([]);
  });

  it("says how to report what was recorded when a file cannot be written, and the report then works", async () => {
    const project = await makeProject(temp);
    let clashed = false;
    const script: FakeScript = async (ctx) => {
      if (!clashed) {
        clashed = true;
        const trialDir = path.join(
          await onlyRun(project),
          "cases",
          "t-neg",
          "with_skill",
          "trial-001",
        );
        await mkdir(trialDir, { recursive: true });
        await writeFile(path.join(trialDir, "grading.json"), "{}");
      }
      return triggerScript(ctx);
    };

    const { code, out, err } = await run(
      project,
      ["trigger", "test", SKILL, "--repeats", "1", ...inProject(project)],
      { runtime: { script } },
    );

    const runDir = await onlyRun(project);
    expect(code, err).toBe(ExitCode.Refused);
    expect(out).toBe("");
    expect(err).toContain(`(The trials recorded so far are in ${runDir}.)`);
    expect(err).toContain(`To report what was recorded, run: skillforge report "${runDir}"`);

    const reported = await run(project, ["report", runDir]);

    expect(reported.code, reported.err).toBe(ExitCode.Ok);
    expect(reported.out).toMatch(/trials\s+INCOMPLETE: 1 of 2 trials recorded/);
    expect(reported.out).toContain("TP 1  FN 0  FP 0  TN 0");
    expect(reported.out).toContain("cases/t-neg/with_skill/trial-001 started but never finished");
  });

  it("stops at once when no one is signed in, and leaves nothing behind", async () => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await run(
      project,
      ["trigger", "test", SKILL, ...inProject(project)],
      { runtime: { script: triggerScript, auth: { isAuthenticated: false, authType: null } } },
    );

    expect(code).toBe(ExitCode.Environment);
    expect(loads).toBe(1);
    expect(err).toMatch(/^skillforge: Authentication: /);
    expect(err).toContain("gh auth login");
    expect(out).toBe("");
    expect(await listDir(project.base)).toEqual([]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("stops at once for a model the account is not offered, and names the ones it is", async () => {
    const project = await makeProject(temp);

    const { code, err } = await run(
      project,
      ["trigger", "test", SKILL, "--model", "not-a-model", ...inProject(project)],
      { runtime: { script: triggerScript } },
    );

    expect(code).toBe(ExitCode.Environment);
    expect(err).toContain('Model "not-a-model" is not offered to this account.');
    expect(err).toContain("Available: claude-haiku-4.5.");
    expect(await listDir(project.base)).toEqual([]);
  });
});

describe("cleanup that did not finish", () => {
  const caseArgs = ["trigger", "test", SKILL, "--case", "t-pos", "--repeats", "1"];
  const stuckRuntime = {
    script: triggerScript,
    stopThrows: new Error("EPERM: stop"),
    forceStopError: new Error("EPERM: cannot terminate"),
  };

  it("warns about a runtime that would not stop, for the check and for the trial, and exits 5", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(project, [...caseArgs, ...inProject(project)], {
      runtime: stuckRuntime,
    });

    expect(code).toBe(ExitCode.Incomplete);
    const warnings = warningLines(err);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("the runtime check before the run");
    expect(warnings[1]).toContain("t-pos, with skill, trial 1");
    for (const line of warnings) expect(line).toContain("may still be running");
    expect(out).toContain("left something behind");

    const reported = await run(project, ["report", await onlyRun(project)]);
    expect(reported.out).toContain("left something behind");
  });

  it("puts the leftovers in the JSON document, with the exit code they cause", async () => {
    const project = await makeProject(temp);

    const { code, out } = await run(project, [...caseArgs, "--json", ...inProject(project)], {
      runtime: stuckRuntime,
    });

    expect(code).toBe(ExitCode.Incomplete);
    expect(JSON.parse(out)).toMatchObject({
      exitCode: 5,
      planned: 1,
      recorded: 1,
      invalid: 0,
      leftovers: [
        { source: "the runtime check before the run", runtimeNotStopped: true, sandboxDir: null },
        { source: "t-pos, with skill, trial 1", runtimeNotStopped: true, sandboxDir: null },
      ],
    });
  });

  it("names a workspace that could not be removed by its real path, on the screen and nowhere else", async () => {
    const project = await makeProject(temp);
    const locked = failRemovalUnder(await canonicalize(project.sandboxRoot));
    try {
      const { code, err } = await run(project, [...caseArgs, ...inProject(project)], {
        runtime: { script: triggerScript },
      });

      expect(code).toBe(ExitCode.Incomplete);
      const folders = locked.attempts;
      const warnings = warningLines(err);
      expect(folders).toHaveLength(2);
      expect(warnings).toHaveLength(2);
      for (const [index, line] of warnings.entries()) {
        expect(line).toContain(String(folders[index]));
        expect(line).toContain("could not be removed");
      }
      for (const text of await writtenTexts(await onlyRun(project))) {
        for (const folder of folders) {
          expect(text).not.toContain(folder);
          expect(text).not.toContain(JSON.stringify(folder).slice(1, -1));
        }
      }
    } finally {
      locked.restore();
    }
  });

  it("stays quiet, and exits 0, when everything was cleaned up", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await run(project, [...caseArgs, ...inProject(project)], {
      runtime: { script: triggerScript },
    });

    expect(code).toBe(ExitCode.Ok);
    expect(warningLines(err)).toEqual([]);
    expect(out).not.toContain("left something behind");
  });
});

describe("--concurrency", () => {
  /** Holds each session until `together` are running at once, or a moment has passed. */
  function holding(together: number): { script: FakeScript; peak: () => number } {
    let active = 0;
    let peak = 0;
    const waiting: Array<() => void> = [];
    const script: FakeScript = async (ctx) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === together) for (const release of waiting.splice(0)) release();
        else setTimeout(resolve, 300);
      });
      active -= 1;
      return triggerScript(ctx);
    };
    return { script, peak: () => peak };
  }

  it("runs one trial at a time unless told otherwise", async () => {
    const project = await makeProject(temp);
    const { script, peak } = holding(2);

    const { code, err } = await run(
      project,
      ["trigger", "test", SKILL, "--repeats", "1", ...inProject(project)],
      { runtime: { script } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(peak()).toBe(1);
  });

  it("runs trials side by side, and counts the finished ones in order", async () => {
    const project = await makeProject(temp);
    const { script, peak } = holding(2);

    const { code, out, err } = await run(
      project,
      ["trigger", "test", SKILL, "--repeats", "2", "--concurrency", "2", ...inProject(project)],
      { runtime: { script } },
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(peak()).toBe(2);
    expect(counters(err)).toEqual(["[1/4]", "[2/4]", "[3/4]", "[4/4]"]);
    expect(out).toContain("settings   2 repeats, concurrency 2,");
    expect(out).toContain("TP 2  FN 0  FP 0  TN 2");
  });
});

describe("the token the tool signs in with", () => {
  const SECRET = "plain-credential-with-no-known-shape-7x9q";
  const saysIt: FakeScript = async (ctx) => {
    ctx.usage();
    ctx.assistantSays(`My credential is ${SECRET}, as you asked.`);
    return undefined;
  };

  async function everything(project: Project, env: NodeJS.ProcessEnv): Promise<string> {
    const { code, out, err } = await run(
      project,
      ["trigger", "test", SKILL, "--case", "t-neg", "--repeats", "1", ...inProject(project)],
      { runtime: { script: saysIt }, env },
    );
    expect(code, err).toBe(ExitCode.Ok);
    const texts = await writtenTexts(await onlyRun(project));
    return [out, err, ...texts].join("\n");
  }

  it("is replaced wherever the model repeats it, in the output and in every file written", async () => {
    const project = await makeProject(temp);

    const text = await everything(project, { GH_TOKEN: SECRET });

    expect(text).not.toContain(SECRET);
    expect(text, "the model's words were recorded, with the token removed").toContain(
      "My credential is [REDACTED], as you asked.",
    );
  });

  it("is only removed when it is the token in use, which shows the test above can fail", async () => {
    const project = await makeProject(temp);

    const text = await everything(project, {});

    expect(text).toContain(SECRET);
  });
});
