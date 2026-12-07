import { readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EVAL_GENERATE_HELP } from "../../src/cli/commands/eval-generate.ts";
import { main } from "../../src/cli/main.ts";
import { loadSuite } from "../../src/evals/suite.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { cliHarness } from "../support/cli.ts";
import type { FakeScript, FakeScriptContext } from "../support/fake-port.ts";
import { listDir, makeProject, type Project } from "../support/project.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const NAME = "demo-skill";
const CSV = "sku,qty\nA,1\nB,2\n";

const POSITIVE_REPORT = {
  id: "pos-report",
  kind: "trigger",
  prompt: "Build the usual report from the CSV export in this folder.",
  shouldInvoke: true,
  tags: ["core"],
  fixture: "fixtures/export.csv",
};
const POSITIVE_COUNT = {
  id: "pos-count",
  kind: "trigger",
  prompt: "Count the rows of export.csv and save that as report.json.",
  shouldInvoke: true,
  tags: ["core"],
  fixture: "fixtures/export.csv",
};
const NEAR_MISS = {
  id: "near-convert",
  kind: "trigger",
  prompt: "Convert the CSV export to an Excel workbook.",
  shouldInvoke: false,
  tags: ["near-miss"],
};
const UNRELATED = {
  id: "unrelated-capital",
  kind: "trigger",
  prompt: "What is the capital of France?",
  shouldInvoke: false,
  tags: ["unrelated"],
};
const TOTAL_IS_TWO = {
  id: "total-is-two",
  type: "json-equals",
  path: "report.json",
  pointer: "/total",
  expected: 2,
};
const EXECUTION = {
  id: "exec-report",
  kind: "execution",
  prompt: "Make the report from data.csv.",
  tags: ["execution", "smoke"],
  fixture: "fixtures/execution-1",
  expectedArtifacts: ["report.json"],
  assertions: [
    TOTAL_IS_TWO,
    {
      id: "has-total",
      type: "json-schema",
      path: "report.json",
      schema: { type: "object", required: ["total"] },
    },
  ],
};
const GOOD_CASES = [POSITIVE_REPORT, POSITIVE_COUNT, NEAR_MISS, UNRELATED, EXECUTION];
const GOOD_FILES: Record<string, string> = {
  "suite/fixtures/export.csv": CSV,
  "suite/fixtures/execution-1/data.csv": CSV,
  "suite/reference/execution-1/report.json": '{ "total": 2 }\n',
};

/** Two of each kind of trigger case, one of them a near-miss, and one execution case. */
const SMALL = ["--positives", "2", "--negatives", "2", "--near-misses", "1", "--executions", "1"];

function suiteText(cases: readonly unknown[], skillName = NAME): string {
  return JSON.stringify(
    { schemaVersion: 1, skillName, description: "Generated in a test.", cases },
    null,
    2,
  );
}

async function writeAll(ctx: FakeScriptContext, files: Record<string, string>): Promise<void> {
  for (const [file, content] of Object.entries(files)) await ctx.writeWorkspaceFile(file, content);
}

/** A model that writes the suite file and the given files, the same way in every session. */
function writes(cases: readonly unknown[], files: Record<string, string> = GOOD_FILES): FakeScript {
  return async (ctx) => {
    await writeAll(ctx, { ...files, "suite/evals.json": suiteText(cases) });
    ctx.usage();
    ctx.assistantSays("Wrote the suite.");
    return undefined;
  };
}

/** A model whose n-th session (from 0) runs `scripts[n]`. */
function sessions(...scripts: FakeScript[]): FakeScript {
  let call = 0;
  return async (ctx) => {
    const script = scripts[Math.min(call, scripts.length - 1)];
    call += 1;
    return script ? script(ctx) : undefined;
  };
}

async function exists(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null)) !== null;
}

async function walk(dir: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await walk(path.join(dir, entry.name), relative)));
    else found.push(relative);
  }
  return found.toSorted();
}

/** The demo project, with the skill's own evals/ folder taken away so the default place is free. */
async function freshProject(): Promise<Project> {
  const project = await makeProject(temp);
  await rm(path.join(project.skillDir, "evals"), { recursive: true });
  return project;
}

const OUT = path.join("suites", "demo", "evals.json");

function generateArgs(project: Project, extra: string[] = []): string[] {
  return [
    "eval",
    "generate",
    path.join("skills", NAME),
    "--record",
    "record",
    "--sandbox-root",
    project.sandboxRoot,
    ...SMALL,
    ...extra,
  ];
}

async function recordDir(project: Project): Promise<string> {
  const base = path.join(project.root, "record");
  const [only, ...rest] = await listDir(base);
  expect(only, "a record folder").toBeDefined();
  expect(rest).toEqual([]);
  return path.join(base, only ?? "");
}

describe("skillforge eval generate", () => {
  it("writes a checked suite into the skill's evals folder and leaves the skill as it was", async () => {
    const project = await freshProject();
    const before = (await loadSkill(project.skillDir)).treeSha256;
    let seen: string[] = [];
    const script: FakeScript = async (ctx) => {
      seen = await walk(ctx.workspaceDir);
      return writes(GOOD_CASES)(ctx);
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(generateArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const evalsDir = path.join(project.skillDir, "evals");
    const suiteFile = path.join(evalsDir, "evals.json");
    expect(await walk(evalsDir)).toEqual([
      "evals.json",
      "fixtures/execution-1/data.csv",
      "fixtures/export.csv",
      "reference/execution-1/report.json",
    ]);
    expect(JSON.parse(await readFile(suiteFile, "utf8")).cases).toHaveLength(5);
    // What the benchmark commands will load, with the checks that need the skill's folder.
    const suite = await loadSuite(suiteFile, { skillName: NAME, skillDir: project.skillDir });
    expect(suite.executionCases.map((c) => c.id)).toEqual(["exec-report"]);
    // The model is offered what the benchmark offers: the skill without its evals/ folder.
    expect(seen).toEqual([`${NAME}/SKILL.md`]);
    expect((await loadSkill(project.skillDir)).treeSha256).toBe(before);
    expect(await listDir(project.sandboxRoot)).toEqual([]);

    const text = h.stdout();
    expect(text).toContain(`Wrote a suite for "${NAME}" to ${suiteFile}`);
    expect(text).toContain(
      "5 cases: 4 trigger (2 positive, 2 negative, 1 near-miss), 1 execution with 3 checks",
    );
    expect(text).toContain(
      "every check fails on the untouched fixture and passes on the reference output",
    );
    expect(text).toContain("is a valid suite");
    expect(text).toMatch(/\+ pos-report\s+Build the usual report from the CSV export/);
    expect(text).toMatch(
      /- near-convert\s+Convert the CSV export to an Excel workbook\. \(near-miss\)/,
    );
    expect(text).toMatch(/= exec-report\s+Make the report from data\.csv\. \(3 checks\)/);
    expect(text).toContain("Authoring used 1 session, 0.33 premium requests.");
    // The default suite is where the benchmark commands look, so they need no --suite.
    expect(text).toContain(`skillforge trigger test "${project.skillDir}" --dry-run\n`);
    expect(text).toContain(`skillforge eval run "${project.skillDir}" --dry-run\n`);
    expect(h.stderr()).toContain("Writing the suite.");
    expect(h.stderr()).toContain("Attempt 1 passes every check.");

    const prompt = h.fake()?.ports[1]?.prompts[0] ?? "";
    expect(prompt).toContain("Read data.csv and write report.json");
    expect(prompt).toContain("`suite/fixtures/execution-1/`");
    expect(prompt).toContain("`suite/reference/execution-1/`");
    expect(prompt).not.toContain("execution-2");

    const record = await walk(await recordDir(project));
    expect(record).toContain("sessions/01-generate/session.json");
    expect(record).toContain("attempts/1/suite/evals.json");
    expect(record).toContain(`attempts/1/${NAME}/SKILL.md`);
  });

  it("names the suite file as --out says and tells the benchmark commands where it is", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, {
      runtime: { script: writes(GOOD_CASES) },
    });

    const code = await main(
      generateArgs(project, ["--out", path.join("suites", "demo", "gen.json")]),
      h.ctx,
    );

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const suiteFile = path.join(project.root, "suites", "demo", "gen.json");
    expect(await walk(path.dirname(suiteFile))).toEqual([
      "fixtures/execution-1/data.csv",
      "fixtures/export.csv",
      "gen.json",
      "reference/execution-1/report.json",
    ]);
    await loadSuite(suiteFile, { skillName: NAME, skillDir: project.skillDir });
    expect(h.stdout()).toContain(
      `skillforge trigger test "${project.skillDir}" --suite "${suiteFile}" --dry-run`,
    );
  });

  it("writes a suite of trigger cases only when no execution cases are asked for", async () => {
    const project = await freshProject();
    const h = cliHarness(project, {
      runtime: {
        script: writes([POSITIVE_REPORT, POSITIVE_COUNT, NEAR_MISS, UNRELATED], {
          "suite/fixtures/export.csv": CSV,
        }),
      },
    });

    const code = await main(generateArgs(project, ["--executions", "0"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(await walk(path.join(project.skillDir, "evals"))).toEqual([
      "evals.json",
      "fixtures/export.csv",
    ]);
    const text = h.stdout();
    expect(text).toContain(
      "4 cases: 4 trigger (2 positive, 2 negative, 1 near-miss), no execution cases",
    );
    expect(text).not.toContain("every check fails");
    const prompt = h.fake()?.ports[1]?.prompts[0] ?? "";
    expect(prompt).toContain("None: no execution cases are wanted");
    expect(prompt).not.toContain("suite/fixtures/execution-1/");
  });

  it("refuses an execution case when none were asked for", async () => {
    const project = await freshProject();
    const extra = { ...EXECUTION, fixture: "fixtures/export.csv" };
    const h = cliHarness(project, {
      runtime: {
        script: writes([POSITIVE_REPORT, POSITIVE_COUNT, NEAR_MISS, UNRELATED, extra], {
          "suite/fixtures/export.csv": CSV,
        }),
      },
    });

    const code = await main(
      generateArgs(project, ["--executions", "0", "--max-repairs", "0"]),
      h.ctx,
    );

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      'case "exec-report": no execution cases were asked for, so there is no prepared folder for it. Remove the case.',
    );
  });

  it("prints the result as JSON", async () => {
    const project = await freshProject();
    const h = cliHarness(project, { runtime: { script: writes(GOOD_CASES) } });

    const code = await main(generateArgs(project, ["--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const result = JSON.parse(h.stdout());
    expect(result).toMatchObject({
      schemaVersion: 1,
      command: "eval generate",
      exitCode: 0,
      name: NAME,
      suiteFile: path.join(project.skillDir, "evals", "evals.json"),
      files: 4,
      counts: { trigger: 4, positive: 2, negative: 2, nearMiss: 1, execution: 1, checks: 3 },
      validation: { ok: true },
      chosenAttempt: 1,
      problems: [],
      usage: { sessions: 1, premiumRequests: 0.33, unreported: 0 },
    });
    expect(result.cases.map((c: { id: string }) => c.id)).toEqual(GOOD_CASES.map((c) => c.id));
    expect(result.cases.map((c: { fixture: unknown }) => c.fixture)).toEqual([
      "fixtures/export.csv",
      "fixtures/export.csv",
      null,
      null,
      "fixtures/execution-1",
    ]);
  });

  it("asks for a repair when a check passes before anything is done, starting from the first attempt", async () => {
    const project = await freshProject();
    const idle = {
      ...EXECUTION,
      assertions: [
        ...EXECUTION.assertions,
        { id: "has-data", type: "file-exists", path: "data.csv" },
      ],
    };
    let repairSaw: string[] = [];
    const repair: FakeScript = async (ctx) => {
      repairSaw = await walk(ctx.workspaceDir);
      return writes(GOOD_CASES, {})(ctx);
    };
    const h = cliHarness(project, {
      runtime: { script: sessions(writes([...GOOD_CASES.slice(0, 4), idle]), repair) },
    });

    const code = await main(generateArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const ports = h.fake()?.ports ?? [];
    const repairPrompt = ports.at(-1)?.prompts[0] ?? "";
    expect(repairPrompt).toContain(
      'case "exec-report" check "has-data" already passes on the untouched fixture',
    );
    // The repair starts from what the first attempt left, and from the skill as it is.
    expect(repairSaw).toEqual([
      `${NAME}/SKILL.md`,
      "suite/evals.json",
      "suite/fixtures/execution-1/data.csv",
      "suite/fixtures/export.csv",
      "suite/reference/execution-1/report.json",
    ]);
    expect(h.stdout()).toContain("from attempt 2 of 2");
    const written = JSON.parse(
      await readFile(path.join(project.skillDir, "evals", "evals.json"), "utf8"),
    );
    expect(written.cases.at(-1).assertions.map((a: { id: string }) => a.id)).toEqual([
      "total-is-two",
      "has-total",
    ]);
  });

  it("writes nothing when a check fails on the reference output", async () => {
    const project = await freshProject();
    const wrong = {
      ...EXECUTION,
      assertions: [{ ...TOTAL_IS_TWO, id: "total-is-three", expected: 3 }],
    };
    const h = cliHarness(project, {
      runtime: { script: writes([...GOOD_CASES.slice(0, 4), wrong]) },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stdout()).toBe("");
    expect(h.stderr()).toContain(
      'case "exec-report" check "total-is-three" fails on the reference output in suite/reference/execution-1/',
    );
    expect(h.stderr()).toContain("Nothing was written.");
    expect(await exists(path.join(project.skillDir, "evals"))).toBe(false);
  });

  it("refuses to write a generated suite containing a taste check", async () => {
    const project = await freshProject();
    const withTaste = {
      ...EXECUTION,
      assertions: [...EXECUTION.assertions, { id: "sounds-like-me", type: "taste" }],
    };
    const h = cliHarness(project, {
      runtime: { script: writes([...GOOD_CASES.slice(0, 4), withTaste]) },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      '[TASTE_NOT_SUPPORTED] case "exec-report" assertion "sounds-like-me": taste checks are not supported yet',
    );
    expect(await exists(path.join(project.skillDir, "evals"))).toBe(false);
  });

  it("writes nothing for an execution case without a reference output", async () => {
    const project = await freshProject();
    const files = { ...GOOD_FILES };
    delete files["suite/reference/execution-1/report.json"];
    const h = cliHarness(project, { runtime: { script: writes(GOOD_CASES, files) } });

    const code = await main(generateArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      'case "exec-report" has no reference output: write into `suite/reference/execution-1/`',
    );
    expect(await exists(path.join(project.skillDir, "evals"))).toBe(false);
  });

  it("requires the reference output to produce every expected artifact", async () => {
    const project = await freshProject();
    const more = { ...EXECUTION, expectedArtifacts: ["report.json", "summary.md"] };
    const h = cliHarness(project, {
      runtime: { script: writes([...GOOD_CASES.slice(0, 4), more]) },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      'case "exec-report" expects "summary.md" to be produced, but the reference output does not create or change it',
    );
  });

  it("keeps each execution case in a prepared folder of its own, with input files", async () => {
    const project = await freshProject();
    const loose = { ...EXECUTION, id: "exec-loose", fixture: "fixtures/export.csv" };
    const twin = { ...EXECUTION, id: "exec-twin" };
    const empty = { ...EXECUTION, id: "exec-empty", fixture: "fixtures/execution-3" };
    const h = cliHarness(project, {
      runtime: {
        script: writes([...GOOD_CASES.slice(0, 4), EXECUTION, loose, twin, empty], {
          ...GOOD_FILES,
          "suite/reference/execution-3/report.json": '{ "total": 2 }\n',
        }),
      },
    });

    const code = await main(
      generateArgs(project, ["--executions", "3", "--max-repairs", "0"]),
      h.ctx,
    );

    expect(code).toBe(ExitCode.Invalid);
    const err = h.stderr();
    expect(err).toContain(
      'case "exec-loose": its fixture must be one of the prepared folders, "fixtures/execution-1" to "fixtures/execution-3", not "fixtures/export.csv"',
    );
    expect(err).toContain('cases "exec-report" and "exec-twin" both use "fixtures/execution-1"');
    expect(err).toContain(
      'case "exec-empty": its fixture folder `suite/fixtures/execution-3/` has no files',
    );
  });

  it("does not let a trigger case use the reference outputs as its fixture", async () => {
    const project = await freshProject();
    const peek = { ...POSITIVE_COUNT, fixture: "reference/execution-1" };
    const h = cliHarness(project, {
      runtime: { script: writes([POSITIVE_REPORT, peek, NEAR_MISS, UNRELATED, EXECUTION]) },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      'case "pos-count": its fixture "reference/execution-1" is under reference/, which holds the answers',
    );
  });

  it("says where the files went when the suite file is not where it belongs", async () => {
    const project = await freshProject();
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile("evals.json", suiteText(GOOD_CASES));
      ctx.usage();
      return undefined;
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(generateArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      "Nothing was written to `suite/evals.json`. These files were written elsewhere: `evals.json`.",
    );
  });

  it("passes on the suite validator's errors, with paths as the model knows them", async () => {
    const project = await freshProject();
    const h = cliHarness(project, {
      runtime: { script: writes([{ ...POSITIVE_REPORT, fixture: "fixtures/missing.csv" }]) },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      '[FIXTURE_NOT_FOUND] case "pos-report": fixture "fixtures/missing.csv" does not exist',
    );
    const record = await recordDir(project);
    expect(h.stderr()).not.toContain(path.join(record, "attempts"));
  });

  it("writes a suite whose only faults are counts and wording, and lists what is left to fix", async () => {
    const project = await freshProject();
    const named = {
      ...POSITIVE_COUNT,
      prompt: "Run demo-skill on data.csv and save the row count.",
    };
    const slash = {
      ...NEAR_MISS,
      prompt: "/convert the CSV export to Excel with my spreadsheet skill",
    };
    const h = cliHarness(project, {
      runtime: { script: writes([POSITIVE_REPORT, named, slash, EXECUTION]) },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0", "--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const result = JSON.parse(h.stdout());
    expect(result.problems).toEqual([
      'Found 1 negative trigger case ("shouldInvoke": false); write at least 2.',
      'case "pos-count": the prompt names the skill ("demo-skill"). Describe the task the way a user would, without naming the skill.',
      'case "near-convert": the prompt starts with "/", which is how a person calls a skill by hand. Write the request in plain words.',
      'case "near-convert": the prompt says "skill". Describe only the task: whether Copilot picks the skill on its own is what is measured.',
    ]);
    expect(await exists(path.join(project.skillDir, "evals", "evals.json"))).toBe(true);
  });

  it("asks for a fixture when a trigger prompt names a file that its empty workspace would lack", async () => {
    const project = await freshProject();
    const bare = { ...POSITIVE_COUNT, fixture: undefined };
    const wordsOnly = {
      ...UNRELATED,
      prompt: "Is Node.js 22 or v2.1 of the CSV export tool newer, e.g. by release date?",
    };
    const h = cliHarness(project, {
      runtime: { script: writes([POSITIVE_REPORT, bare, NEAR_MISS, wordsOnly, EXECUTION]) },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0", "--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(JSON.parse(h.stdout()).problems).toEqual([
      'case "pos-count": the prompt names `export.csv` and `report.json`, but the case has no fixture, so its trial starts in an empty folder, where a model that cannot find a file usually stops to ask for it instead of choosing a skill. Give the case a `fixture` in `suite/fixtures/` that holds the input files it refers to.',
    ]);
  });

  it("counts near-misses among the negatives and refuses too few execution cases", async () => {
    const project = await freshProject();
    const h = cliHarness(project, {
      runtime: {
        script: writes([POSITIVE_REPORT, POSITIVE_COUNT, { ...NEAR_MISS, tags: [] }, UNRELATED]),
      },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0", "--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(JSON.parse(h.stdout()).problems).toEqual([
      'Only 0 of the negative trigger cases are tagged "near-miss"; at least 1 should be.',
      "Found 0 execution cases; write 1, one for each prepared pair of folders.",
    ]);
  });

  it("accepts a near-miss tag in capitals and a prepared folder written with a trailing slash", async () => {
    const project = await freshProject();
    const capitals = { ...NEAR_MISS, tags: ["Near-Miss"] };
    const slash = { ...EXECUTION, fixture: "fixtures/execution-1/" };
    const h = cliHarness(project, {
      runtime: { script: writes([POSITIVE_REPORT, POSITIVE_COUNT, capitals, UNRELATED, slash]) },
    });

    const code = await main(generateArgs(project, ["--max-repairs", "0", "--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const result = JSON.parse(h.stdout());
    expect(result.problems).toEqual([]);
    expect(result.counts).toMatchObject({ nearMiss: 1, execution: 1, checks: 3 });
  });

  it("does not hold a one-word skill name against a prompt that uses the word", async () => {
    const project = await freshProject();
    await writeTree(path.join(project.root, "skills", "report"), {
      "SKILL.md":
        "---\nname: report\ndescription: Use when the user asks for a report built from a CSV export. Writes report.json.\n---\n# Report\n\nRead data.csv and write report.json with the number of rows as total.\n",
    });
    const script: FakeScript = async (ctx) => {
      await writeAll(ctx, { ...GOOD_FILES, "suite/evals.json": suiteText(GOOD_CASES, "report") });
      ctx.usage();
      return undefined;
    };
    const h = cliHarness(project, { runtime: { script } });
    const args = generateArgs(project, ["--max-repairs", "0", "--json"]);
    args[2] = path.join("skills", "report");

    const code = await main(args, h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(JSON.parse(h.stdout()).problems).toEqual([]);
  });

  it("throws away changes the model makes to the skill, and says so", async () => {
    const project = await freshProject();
    const original = await readFile(path.join(project.skillDir, "SKILL.md"), "utf8");
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, "rewritten");
      await ctx.writeWorkspaceFile(`${NAME}/extra.md`, "added");
      return writes(GOOD_CASES)(ctx);
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(generateArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.stdout()).toContain(
      `The model changed 2 files of the skill, which it was told not to touch. The changes were thrown away: \`${NAME}/SKILL.md\`, \`${NAME}/extra.md\`.`,
    );
    expect(await readFile(path.join(project.skillDir, "SKILL.md"), "utf8")).toBe(original);
    const record = await recordDir(project);
    expect(await readFile(path.join(record, "attempts", "1", NAME, "SKILL.md"), "utf8")).toBe(
      original,
    );
  });
});

describe("skillforge eval generate: before any session", () => {
  it("shows the plan on a dry run without loading the runtime", async () => {
    const project = await freshProject();
    const h = cliHarness(project);

    const code = await main(generateArgs(project, ["--dry-run", "--max-repairs", "1"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.loads()).toBe(0);
    const text = h.stdout();
    expect(text).toContain("skillforge eval generate (dry run)");
    expect(text).toContain(path.join(project.skillDir, "evals", "evals.json"));
    expect(text).toMatch(/Cases\s+2 positive, 2 negative \(at least 1 near-miss\), 1 execution/);
    expect(text).toMatch(/Sessions\s+at most 2: 1 to write, up to 1 repair/);
    expect(await exists(path.join(project.root, "record"))).toBe(false);
  });

  it("uses about twenty trigger cases and three execution cases by default", async () => {
    const project = await freshProject();
    const h = cliHarness(project);

    const code = await main(
      ["eval", "generate", path.join("skills", NAME), "--dry-run", "--json"],
      h.ctx,
    );

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(JSON.parse(h.stdout())).toMatchObject({
      command: "eval generate",
      dryRun: true,
      name: NAME,
      counts: { positives: 10, negatives: 10, nearMisses: 8, executions: 3 },
      maxRepairs: 2,
      maxSessions: 3,
    });
  });

  it("refuses a suite folder that already has files, before any session", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: writes(GOOD_CASES) } });

    const code = await main(generateArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Refused);
    expect(h.stderr()).toContain(
      `${path.join(project.skillDir, "evals")} already exists and is not empty`,
    );
    expect(h.stderr()).toContain("--out <file>");
    expect(h.loads()).toBe(0);
  });

  it.each([
    [["--out", path.join("skills", NAME, "tests", "evals.json")], "outside evals/"],
    [["--out", path.join("suites", "demo")], "must name a .json file"],
    [["--record", path.join("skills", NAME, "evals", "record")], "inside the skill folder"],
    [["--record", path.join("suites", "demo", "record"), "--out", OUT], "must stay empty"],
    [["--sandbox-root", path.join("suites", "demo", "sandbox"), "--out", OUT], "must stay empty"],
    [["--positives", "0", "--negatives", "0", "--executions", "0"], "at least one case"],
    [["--near-misses", "3"], "--near-misses cannot be more than --negatives (2)"],
    [["--positives", "26"], "--positives must be between 0 and 25"],
    [["--executions", "6"], "--executions must be between 0 and 5"],
    [["--max-repairs", "6"], "--max-repairs must be between 0 and 5"],
  ])("refuses %j before any session", async (extra, message) => {
    const project = await freshProject();
    const h = cliHarness(project);

    const code = await main(generateArgs(project, extra), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain(message);
    expect(h.loads()).toBe(0);
  });

  it("refuses an invalid skill", async () => {
    const project = await freshProject();
    await writeTree(project.skillDir, { "SKILL.md": "no front matter" });
    const h = cliHarness(project);

    const code = await main(generateArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.loads()).toBe(0);
  });

  it("documents every option it accepts", () => {
    for (const flag of [
      "--out",
      "--positives",
      "--negatives",
      "--near-misses",
      "--executions",
      "--model",
      "--timeout",
      "--max-repairs",
      "--record",
      "--sandbox-root",
      "--dry-run",
      "--json",
    ]) {
      expect(EVAL_GENERATE_HELP, flag).toContain(flag);
    }
  });
});
