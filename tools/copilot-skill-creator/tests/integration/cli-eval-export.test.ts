import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { EVAL_EXPORT_HELP } from "../../src/cli/commands/eval-export.ts";
import { main } from "../../src/cli/main.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { toPosix } from "../../src/utils/paths.ts";
import { cliHarness } from "../support/cli.ts";
import { DEMO_SUITE, listDir, makeProject, type Project } from "../support/project.ts";
import { makeTasteProject } from "../support/taste.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

/** Lets one test make the write of one file fail, to see the export undone. */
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

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const TRIGGER_SET = [
  { query: "Build me the demo report from this CSV export", should_trigger: true },
  { query: "What is the capital of France?", should_trigger: false },
];

async function exportEvals(project: Project, args: string[]) {
  const harness = cliHarness(project);
  const code = await main(["eval", "export", "skills/demo-skill", ...args], harness.ctx);
  return { code, out: harness.stdout(), err: harness.stderr(), loads: harness.loads() };
}

/** Every file and folder under `dir`, with each file's text, to show that nothing changed. */
async function tree(dir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    const relative = toPosix(path.relative(dir, full));
    if (entry.isSymbolicLink()) result[relative] = "<link>";
    else result[relative] = entry.isDirectory() ? "<dir>" : await readFile(full, "utf8");
  }
  return result;
}

const suiteOf = (cases: unknown[]) => ({ schemaVersion: 1, skillName: "demo-skill", cases });

describe("skillforge eval export", () => {
  it("gives back Anthropic's evals and trigger eval set after an import", async () => {
    const project = await makeProject(temp);
    const anthropic = {
      skill_name: "demo-skill",
      evals: [
        {
          id: 4,
          prompt: "Build the demo report from data.csv.",
          expected_output: "report.json with a total of 2",
          files: ["evals/files/data.csv"],
          expectations: ["report.json exists", "The total in report.json is 2"],
        },
        {
          id: 9,
          prompt: "Summarise the sales by region.",
          expected_output: "",
          files: ["evals/files/sales.csv", "evals/files/regions.txt"],
          expectations: ["The summary names both regions."],
        },
        {
          id: 12,
          prompt: "Explain the report format.",
          expected_output: "",
          files: [],
          expectations: ["Mentions the total"],
        },
      ],
    };
    await writeFile(project.suiteFile, json(anthropic));
    await writeTree(project.skillDir, {
      "evals/files/data.csv": "sku,qty\nA,1\nB,2\n",
      "evals/files/sales.csv": "region,total\nnorth,3\nsouth,4\n",
      "evals/files/regions.txt": "north\nsouth\n",
    });
    await writeFile(path.join(project.root, "trigger.json"), json(TRIGGER_SET));
    const harness = cliHarness(project);
    const imported = await main(
      ["eval", "import", "skills/demo-skill", "--trigger-set", "trigger.json"],
      harness.ctx,
    );
    expect(imported).toBe(ExitCode.Ok);

    const { code, out, err, loads } = await exportEvals(project, ["--out", "exported"]);

    expect(code).toBe(ExitCode.Ok);
    expect(err).toBe("");
    expect(loads).toBe(0);
    const exported = path.join(project.root, "exported");
    expect(await listDir(exported)).toEqual(["eval_set.json", "evals.json"]);
    expect(await readFile(path.join(exported, "eval_set.json"), "utf8")).toBe(json(TRIGGER_SET));
    expect(await readFile(path.join(exported, "evals.json"), "utf8")).toBe(
      json({
        ...anthropic,
        evals: anthropic.evals.map((e) =>
          e.id === 9
            ? {
                ...e,
                files: ["evals/fixtures/eval-9/sales.csv", "evals/fixtures/eval-9/regions.txt"],
              }
            : e,
        ),
      }),
    );
    expect(out).toContain('Exported the suite of "demo-skill" to Anthropic\'s formats');
    expect(out).toContain(path.join(exported, "evals.json"));
    expect(out).toContain("3 evals (4 expectations)");
    expect(out).toContain("2 queries (1 should trigger, 1 should not)");
    expect(out).not.toContain("warning");
  });

  it("writes a suite's file checks as expectations, and warns about what the formats cannot hold", async () => {
    const project = await makeProject(temp);

    const { code, out, err } = await exportEvals(project, ["--out", "exported"]);

    expect(code).toBe(ExitCode.Ok);
    expect(err).toBe("");
    const exported = path.join(project.root, "exported");
    expect(JSON.parse(await readFile(path.join(exported, "evals.json"), "utf8"))).toEqual({
      skill_name: "demo-skill",
      evals: [
        {
          id: 1,
          prompt: "Produce the demo report from data.csv.",
          expected_output: "",
          files: ["evals/fixtures/data/data.csv"],
          expectations: [
            'The run creates or changes the file "report.json".',
            'The file "report.json" exists.',
            'In the JSON file "report.json", the value at "/total" is 2.',
          ],
        },
      ],
    });
    expect(JSON.parse(await readFile(path.join(exported, "eval_set.json"), "utf8"))).toEqual([
      { query: "Build the demo report from the CSV export.", should_trigger: true },
      { query: "What is the capital of France?", should_trigger: false },
    ]);
    expect(out).toContain("Export (0 errors, 3 warnings, 0 notes)");
    for (const code of [
      "ANTHROPIC_RENUMBERED",
      "ANTHROPIC_CHECKS_AS_TEXT",
      "ANTHROPIC_NOT_EXPORTED",
    ]) {
      expect(out).toContain(code);
    }
  });

  it("writes only the file for the kind of case the suite has", async () => {
    const [triggers, executions] = await Promise.all([
      makeProject(temp, { suite: suiteOf(DEMO_SUITE.cases.slice(0, 2)) }),
      makeProject(temp, { suite: suiteOf(DEMO_SUITE.cases.slice(2)) }),
    ]);

    const fromTriggers = await exportEvals(triggers, ["--out", "exported"]);
    const fromExecutions = await exportEvals(executions, ["--out", "exported"]);

    expect(fromTriggers.code).toBe(ExitCode.Ok);
    expect(await listDir(path.join(triggers.root, "exported"))).toEqual(["eval_set.json"]);
    expect(fromTriggers.out).toContain("no execution cases");
    expect(fromExecutions.code).toBe(ExitCode.Ok);
    expect(await listDir(path.join(executions.root, "exported"))).toEqual(["evals.json"]);
    expect(fromExecutions.out).toContain("no trigger cases");
  });

  it("writes ASCII only, which Anthropic's scripts read in any system encoding", async () => {
    const prompt = "Résumé the “demo” report — 😀";
    const project = await makeProject(temp, {
      suite: suiteOf([
        { ...DEMO_SUITE.cases[0], prompt },
        { ...DEMO_SUITE.cases[2], prompt },
      ]),
    });

    const { code, err } = await exportEvals(project, ["--out", "exported"]);

    expect(code, err).toBe(ExitCode.Ok);
    for (const name of ["eval_set.json", "evals.json"]) {
      const bytes = await readFile(path.join(project.root, "exported", name));
      expect(bytes.every((byte) => byte < 0x80)).toBe(true);
      expect(bytes.toString("utf8")).toContain(String.raw`R\u00e9sum\u00e9`);
    }
    const evals = JSON.parse(
      await readFile(path.join(project.root, "exported", "evals.json"), "utf8"),
    );
    const triggers = JSON.parse(
      await readFile(path.join(project.root, "exported", "eval_set.json"), "utf8"),
    );
    expect(evals.evals[0].prompt).toBe(prompt);
    expect(triggers[0].query).toBe(prompt);
  });

  it("reads the suite --suite names, and warns about input files outside the skill folder", async () => {
    const project = await makeProject(temp, { suiteOutsideSkill: true });

    const { code, out } = await exportEvals(project, [
      "--suite",
      "suites/evals.json",
      "--out",
      "exported",
    ]);

    expect(code).toBe(ExitCode.Ok);
    const evals = JSON.parse(
      await readFile(path.join(project.root, "exported", "evals.json"), "utf8"),
    ) as { evals: { files: string[] }[] };
    expect(evals.evals[0]?.files).toEqual(["../../suites/fixtures/data/data.csv"]);
    expect(out).toContain("ANTHROPIC_FILE_OUTSIDE");
  });

  it("never replaces a file, and writes nothing when one is there", async () => {
    const project = await makeProject(temp);
    const exported = path.join(project.root, "exported");
    await writeTree(exported, { "eval_set.json": "[]\n" });

    const { code, err } = await exportEvals(project, ["--out", "exported"]);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain(path.join(exported, "eval_set.json"));
    expect(await tree(exported)).toEqual({ "eval_set.json": "[]\n" });
  });

  it("refuses a folder inside the skill but outside evals/, where the model would read it", async () => {
    const project = await makeProject(temp);
    const before = await tree(project.skillDir);

    const refused = await exportEvals(project, ["--out", "skills/demo-skill/anthropic"]);
    const linked = path.join(project.root, "linked");
    const viaLink = (await tryLinkDir(project.skillDir, linked))
      ? await exportEvals(project, ["--out", "linked/anthropic"])
      : refused;

    expect(refused.code).toBe(ExitCode.Refused);
    expect(refused.err).toContain("outside evals/");
    expect(viaLink.code).toBe(ExitCode.Refused);
    expect(await tree(project.skillDir)).toEqual(before);

    const allowed = await exportEvals(project, ["--out", "skills/demo-skill/evals/anthropic"]);
    expect(allowed.code).toBe(ExitCode.Ok);
    expect(await listDir(path.join(project.skillDir, "evals", "anthropic"))).toEqual([
      "eval_set.json",
      "evals.json",
    ]);
  });

  it("shows what it would write with --dry-run, and writes nothing", async () => {
    const project = await makeProject(temp);

    const { code, out } = await exportEvals(project, ["--out", "exported", "--dry-run"]);

    expect(code).toBe(ExitCode.Ok);
    expect(out).toContain("skillforge eval export (dry run)");
    expect(out).toContain('Would export the suite of "demo-skill"');
    expect(out).toContain("Nothing was written.");
    expect(await listDir(project.root)).not.toContain("exported");
  });

  it("reports as JSON with --json", async () => {
    const project = await makeProject(temp);
    const exported = path.join(project.root, "exported");

    const { code, out } = await exportEvals(project, ["--out", "exported", "--json"]);

    expect(code).toBe(ExitCode.Ok);
    const report = JSON.parse(out) as Record<string, unknown>;
    expect(report).toMatchObject({
      schemaVersion: 1,
      command: "eval export",
      exitCode: 0,
      dryRun: false,
      name: "demo-skill",
      skillDir: project.skillDir,
      suiteFile: project.suiteFile,
      out: exported,
      files: {
        evals: path.join(exported, "evals.json"),
        evalSet: path.join(exported, "eval_set.json"),
      },
      counts: { evals: 1, expectations: 3, queries: 2, shouldTrigger: 1, shouldNotTrigger: 1 },
    });
    expect((report.diagnostics as { code: string }[]).map((d) => d.code)).toEqual([
      "ANTHROPIC_RENUMBERED",
      "ANTHROPIC_CHECKS_AS_TEXT",
      "ANTHROPIC_NOT_EXPORTED",
    ]);
  });

  it("removes what it wrote when a write fails", async () => {
    const project = await makeProject(temp);

    failures.writeFile = "eval_set.json";
    try {
      const { code, err } = await exportEvals(project, ["--out", "exported/anthropic"]);
      expect(code).toBe(ExitCode.Failure);
      expect(err).toContain("disk full");
    } finally {
      failures.writeFile = null;
    }

    expect(await listDir(project.root)).not.toContain("exported");
  });

  it("needs a suite, and refuses one that is not a skillforge suite", async () => {
    const project = await makeProject(temp);
    await rm(project.suiteFile);

    const missing = await exportEvals(project, ["--out", "exported"]);
    await writeFile(project.suiteFile, json({ skill_name: "demo-skill", evals: [] }));
    const invalid = await exportEvals(project, ["--out", "exported"]);

    expect(missing.code).toBe(ExitCode.Usage);
    expect(missing.err).toContain("--suite <file>");
    expect(invalid.code).toBe(ExitCode.Invalid);
    expect(await listDir(project.root)).not.toContain("exported");
  });

  it("refuses an --out that is a file", async () => {
    const project = await makeProject(temp);
    await mkdir(path.join(project.root, "x"));
    await writeFile(path.join(project.root, "x", "file"), "");

    const { code, err } = await exportEvals(project, ["--out", "x/file"]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain("not a folder");
  });

  it("leaves taste checks out with a warning naming each, and refuses a taste-only case", async () => {
    const mixed = await makeTasteProject(temp);
    const harness = cliHarness(mixed);
    const out = path.join(mixed.root, "exported");
    expect(await main(["eval", "export", mixed.skillDir, "--out", out], harness.ctx)).toBe(
      ExitCode.Ok,
    );
    expect(harness.stdout()).toMatch(/ANTHROPIC_TASTE_LEFT_OUT.*case "reply" check "voice"/);
    const evals = JSON.parse(await readFile(path.join(out, "evals.json"), "utf8"));
    expect(evals.evals[0].expectations).toEqual([
      'The run creates or changes the file "report.json".',
      'The file "report.json" exists.',
    ]);

    const only = await makeTasteProject(
      temp,
      [],
      [
        {
          id: "voice-only",
          kind: "execution",
          prompt: "Say hi.",
          assertions: [{ id: "tone", type: "taste" }],
        },
      ],
    );
    const refused = cliHarness(only);
    const target = path.join(only.root, "exported");
    expect(await main(["eval", "export", only.skillDir, "--out", target], refused.ctx)).toBe(
      ExitCode.Invalid,
    );
    expect(refused.stdout() + refused.stderr()).toMatch(/voice-only/);
    expect(await listDir(only.root)).not.toContain("exported");
  });

  it("explains itself with --help and is listed with the other commands", async () => {
    const project = await makeProject(temp);

    const help = await exportEvals(project, ["--help"]);
    const harness = cliHarness(project);
    await main(["eval", "--help"], harness.ctx);

    expect(help.code).toBe(ExitCode.Ok);
    expect(help.out).toBe(EVAL_EXPORT_HELP);
    expect(EVAL_EXPORT_HELP).toContain("eval_set.json");
    expect(harness.stdout()).toContain("eval export");
  });

  it("needs one skill folder and --out", async () => {
    const project = await makeProject(temp);
    const harness = cliHarness(project);

    const noOut = await exportEvals(project, []);
    const twoSkills = await main(["eval", "export", "a", "b", "--out", "exported"], harness.ctx);

    expect(noOut.code).toBe(ExitCode.Usage);
    expect(noOut.err).toContain("--out <dir>");
    expect(twoSkills).toBe(ExitCode.Usage);
  });
});
