import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_CONTEXT_FILE_BYTES } from "../../src/authoring/context.ts";
import { renderPrompt } from "../../src/authoring/prompts.ts";
import { EDIT_HELP } from "../../src/cli/commands/edit.ts";
import { main } from "../../src/cli/main.ts";
import type { ExamplesStore } from "../../src/schemas/examples.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import { cliHarness } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { listDir, makeProject, type Project } from "../support/project.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const NAME = "demo-skill";
const CHANGE = "Check that data.csv has a sku,qty header before counting rows.";
const DESCRIPTION =
  "Use when the user asks for a demo report built from a CSV export. Writes report.json.";
const FRONTMATTER = `---\nname: ${NAME}\ndescription: ${DESCRIPTION}\n---\n`;
const BODY = "# Demo\n\nRead data.csv and write report.json with the number of rows as total.\n";
const EDITED = `${FRONTMATTER}${BODY}\nCheck the header is \`sku,qty\` first; stop if it is not.\n`;
const CHANGES = "- Added a header check before counting, as asked.\n";
const PRIVATE_OUTPUT = "Quiet rivers carry small boats past the old stone bridge every morning";
const EXAMPLES: ExamplesStore = {
  schemaVersion: 1,
  skillName: NAME,
  styleNote: "Plain and calm.",
  examples: [
    {
      id: "stored",
      task: "Describe a river.",
      output: PRIVATE_OUTPUT,
      verdict: "liked",
      note: "Natural.",
    },
  ],
};

/** Edits SKILL.md the way the change asks and says so in changes.md. */
const editSkill: FakeScript = async (ctx) => {
  await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, EDITED);
  await ctx.writeWorkspaceFile("changes.md", CHANGES);
  ctx.usage();
  ctx.assistantSays("Added the header check.");
};

/** The command line for an edit of <root>/skills/demo-skill into <root>/candidates/demo-skill. */
function editArgs(project: Project, extra: string[] = [], change = CHANGE): string[] {
  return [
    "edit",
    path.join("skills", NAME),
    change,
    "--out",
    path.join("candidates", NAME),
    "--record",
    "record",
    "--sandbox-root",
    project.sandboxRoot,
    ...extra,
  ];
}

function outDir(project: Project): string {
  return path.join(project.root, "candidates", NAME);
}

async function exists(file: string): Promise<boolean> {
  return (await stat(file).catch(() => null)) !== null;
}

/** The one run folder `edit` made under <root>/record. */
async function recordDir(project: Project): Promise<string> {
  const base = path.join(project.root, "record");
  const [only, ...rest] = await listDir(base);
  expect(only, "a record folder").toBeDefined();
  expect(rest).toEqual([]);
  return path.join(base, only ?? "");
}

function sessionPrompts(h: ReturnType<typeof cliHarness>): string[] {
  return (h.fake()?.ports ?? []).flatMap((port) => port.prompts);
}

describe("skillforge edit", () => {
  it("preserves the raw 200 KiB context boundary without examples, but budgets guidance when present", async () => {
    const project = await makeProject(temp);
    for (const file of ["one.txt", "two.txt"]) {
      await writeFile(path.join(project.root, file), "x".repeat(MAX_CONTEXT_FILE_BYTES));
    }
    const extra = ["--dry-run", "--context", "one.txt", "--context", "two.txt"];
    const without = cliHarness(project);
    expect(await main(editArgs(project, extra), without.ctx), without.stderr()).toBe(ExitCode.Ok);
    expect(without.loads()).toBe(0);

    await writeFile(
      path.join(project.skillDir, "evals", "examples.json"),
      JSON.stringify(EXAMPLES),
    );
    const withExamples = cliHarness(project);
    expect(await main(editArgs(project, extra), withExamples.ctx), withExamples.stderr()).toBe(
      ExitCode.Usage,
    );
    expect(withExamples.loads()).toBe(0);
    expect(withExamples.stderr()).toContain("including headers and escaping");
  });

  it("keeps the exact old prompt and JSON shape when no examples exist", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: editSkill } });
    expect(await main(editArgs(project, ["--json"]), h.ctx), h.stderr()).toBe(ExitCode.Ok);
    expect(sessionPrompts(h)).toEqual([
      await renderPrompt("improve", { name: NAME, change: CHANGE, context: "none" }),
    ]);
    expect(JSON.parse(h.stdout())).not.toHaveProperty("copyGuard");
  });

  it("automatically uses stored examples for edit and repair while carrying their exact bytes unchanged", async () => {
    const project = await makeProject(temp);
    const file = path.join(project.skillDir, "evals", "examples.json");
    const original = `\ufeff${JSON.stringify(EXAMPLES, null, 2)}\r\n`;
    await writeFile(file, original);
    const before = await hashTree(project.skillDir);
    let calls = 0;
    const script: FakeScript = async (ctx) => {
      calls += 1;
      expect(await exists(path.join(ctx.workspaceDir, NAME, "evals"))).toBe(false);
      expect(ctx.prompt).toContain(PRIVATE_OUTPUT);
      expect(ctx.prompt).toContain("Plain and calm.");
      await ctx.writeWorkspaceFile(
        `${NAME}/SKILL.md`,
        calls === 1 ? `---\nname: ${NAME}\n---\n${BODY}` : EDITED,
      );
      await ctx.writeWorkspaceFile(`${NAME}/assets/sample.txt`, PRIVATE_OUTPUT);
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });
    expect(await main(editArgs(project, ["--json"]), h.ctx), h.stderr()).toBe(ExitCode.Ok);
    expect(calls).toBe(2);
    expect(sessionPrompts(h)).toHaveLength(2);
    expect(await readFile(file, "utf8")).toBe(original);
    expect(await readFile(path.join(outDir(project), "evals", "examples.json"), "utf8")).toBe(
      original,
    );
    expect((await hashTree(project.skillDir)).sha256).toBe(before.sha256);
    expect(JSON.parse(h.stdout()).copyGuard.hits[0]).toMatchObject({
      file: "assets/sample.txt",
      exampleId: "stored",
    });
    expect(h.stderr()).toContain("Possible example copying");
    expect(h.stderr()).not.toContain(PRIVATE_OUTPUT);
  });

  it.each([false, true])(
    "replaces guidance, never the stored file, with an override (empty: %s)",
    async (empty) => {
      const project = await makeProject(temp);
      const original = JSON.stringify(EXAMPLES);
      await writeFile(path.join(project.skillDir, "evals", "examples.json"), original);
      const override = {
        schemaVersion: 1,
        skillName: NAME,
        ...(empty ? {} : { styleNote: "Override note only." }),
        examples: empty
          ? []
          : [
              {
                id: "override",
                task: "Another task.",
                output: "Only this replacement is shown.",
                verdict: "not-me",
              },
            ],
      };
      await writeFile(path.join(project.root, "override.json"), JSON.stringify(override));
      const h = cliHarness(project, { runtime: { script: editSkill } });
      expect(
        await main(editArgs(project, ["--examples", "override.json", "--json"]), h.ctx),
        h.stderr(),
      ).toBe(ExitCode.Ok);
      const prompt = sessionPrompts(h)[0];
      expect(prompt).not.toContain(PRIVATE_OUTPUT);
      expect(prompt).not.toContain(EXAMPLES.styleNote);
      if (!empty) expect(prompt).toContain("Override note only.");
      expect(prompt).toContain(empty ? '"examples": []' : "Only this replacement is shown.");
      for (const root of [project.skillDir, outDir(project)]) {
        expect(await readFile(path.join(root, "evals", "examples.json"), "utf8")).toBe(original);
      }
    },
  );

  it("fails closed on invalid stored examples even with a valid override and dry-run", async () => {
    const project = await makeProject(temp);
    await writeFile(path.join(project.skillDir, "evals", "examples.json"), "{}");
    await writeFile(path.join(project.root, "override.json"), JSON.stringify(EXAMPLES));
    const h = cliHarness(project);
    expect(await main(editArgs(project, ["--examples", "override.json", "--dry-run"]), h.ctx)).toBe(
      ExitCode.Invalid,
    );
    expect(h.loads()).toBe(0);
    expect(h.stderr()).toContain("Stored examples are invalid");
  });

  it("uses an override without creating a stored file when the source has none", async () => {
    const project = await makeProject(temp);
    await writeFile(path.join(project.root, "override.json"), JSON.stringify(EXAMPLES));
    const h = cliHarness(project, { runtime: { script: editSkill } });
    expect(await main(editArgs(project, ["--examples", "override.json"]), h.ctx), h.stderr()).toBe(
      ExitCode.Ok,
    );
    expect(sessionPrompts(h)[0]).toContain(PRIVATE_OUTPUT);
    for (const root of [project.skillDir, outDir(project)]) {
      expect(await exists(path.join(root, "evals", "examples.json"))).toBe(false);
    }
  });

  it.each(["large", "combined"])("rejects %s stored guidance during dry-run", async (problem) => {
    const project = await makeProject(temp);
    let text = JSON.stringify(EXAMPLES);
    const extra = ["--dry-run"];
    if (problem === "large") text = text.padEnd(MAX_CONTEXT_FILE_BYTES + 1, " ");
    else {
      text = JSON.stringify({
        ...EXAMPLES,
        examples: [{ ...EXAMPLES.examples[0], output: "\u0001".repeat(10_000) }],
      });
      await writeFile(path.join(project.root, "one.txt"), "x".repeat(90_000));
      await writeFile(path.join(project.root, "two.txt"), "x".repeat(90_000));
      extra.push("--context", "one.txt", "--context", "two.txt");
    }
    await writeFile(path.join(project.skillDir, "evals", "examples.json"), text);
    const h = cliHarness(project);
    expect(await main(editArgs(project, extra), h.ctx), h.stderr()).toBe(ExitCode.Usage);
    expect(h.loads()).toBe(0);
    expect(await exists(outDir(project))).toBe(false);
  });

  it("refuses a stored-file change between preflight and snapshot before authoring", async () => {
    const project = await makeProject(temp);
    const file = path.join(project.skillDir, "evals", "examples.json");
    await writeFile(file, JSON.stringify(EXAMPLES));
    const h = cliHarness(project, { runtime: { script: editSkill } });
    const loadRuntime = h.ctx.loadRuntime;
    h.ctx.loadRuntime = async () => {
      await writeFile(
        file,
        JSON.stringify({ ...EXAMPLES, styleNote: "Changed during preflight." }),
      );
      return loadRuntime();
    };
    expect(await main(editArgs(project), h.ctx), h.stderr()).toBe(ExitCode.Invalid);
    expect(sessionPrompts(h)).toEqual([]);
    expect(h.stderr()).toContain("between preflight and the source snapshot");
    expect(await exists(outDir(project))).toBe(false);
  });

  it("keeps guidance and carried examples pinned when the live source changes during authoring", async () => {
    const project = await makeProject(temp);
    const file = path.join(project.skillDir, "evals", "examples.json");
    const original = JSON.stringify(EXAMPLES);
    await writeFile(file, original);
    const script: FakeScript = async (ctx) => {
      await writeFile(file, JSON.stringify({ ...EXAMPLES, styleNote: "New source note." }));
      await editSkill(ctx);
    };
    const h = cliHarness(project, { runtime: { script } });
    expect(await main(editArgs(project), h.ctx), h.stderr()).toBe(ExitCode.Ok);
    expect(sessionPrompts(h)[0]).toContain(EXAMPLES.styleNote);
    expect(await readFile(path.join(outDir(project), "evals", "examples.json"), "utf8")).toBe(
      original,
    );
    expect(h.stdout()).toContain("source changed while the model was working");
  });
  it("writes an edited copy, keeps evals/ from the model, and leaves the source alone", async () => {
    const project = await makeProject(temp);
    await writeFile(path.join(project.root, "notes.md"), "The header is always sku,qty.\n");
    const sourceBefore = await hashTree(project.skillDir);
    let sawEvals = true;
    let seedSkill = "";
    const script: FakeScript = async (ctx) => {
      sawEvals = await exists(path.join(ctx.workspaceDir, NAME, "evals"));
      seedSkill = await readFile(path.join(ctx.workspaceDir, NAME, "SKILL.md"), "utf8");
      await editSkill(ctx);
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(editArgs(project, ["--context", "notes.md"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const out = outDir(project);
    const source = await canonicalize(project.skillDir);
    expect(await readFile(path.join(out, "SKILL.md"), "utf8")).toBe(EDITED);
    // The model saw the skill but not its tests, which were carried over untouched.
    expect(sawEvals).toBe(false);
    expect(seedSkill).toBe(`${FRONTMATTER}${BODY}`);
    expect((await hashTree(path.join(out, "evals"))).sha256).toBe(
      (await hashTree(path.join(project.skillDir, "evals"))).sha256,
    );
    expect((await hashTree(project.skillDir)).sha256).toBe(sourceBefore.sha256);
    // The candidate appeared whole, and the sandboxes are gone.
    expect(await listDir(path.join(project.root, "candidates"))).toEqual([NAME]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);

    const prompts = sessionPrompts(h);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(CHANGE);
    expect(prompts[0]).toContain("The header is always sku,qty.");
    expect(prompts[0]).toContain(`Read \`${NAME}/SKILL.md\``);

    const text = h.stdout();
    expect(text).toContain(`Edited "${NAME}" into ${out}`);
    expect(text).toContain(`From ${source} (not changed)`);
    expect(text).toContain("from attempt 1 of 1");
    expect(text).toContain("is a valid skill");
    expect(text).toContain("1 modified");
    expect(text).toContain("+Check the header is `sku,qty` first; stop if it is not.");
    expect(text).toContain("Added a header check before counting, as asked.");
    expect(text).toContain("evals/ (2 files) was copied from the source unchanged");
    expect(text).toContain("Authoring used 1 session, 0.33 premium requests.");
    expect(text).toContain(`skillforge diff "${source}" "${out}"`);
    expect(text).toContain(`skillforge validate "${out}"`);
    expect(text).toContain(`skillforge apply "${out}" --to "${source}"`);
    expect(text).not.toContain("Editing the skill.");
    expect(h.stderr()).toContain("Editing the skill.");

    const record = await recordDir(project);
    expect(h.stderr()).toContain(`Record: ${record}`);
    const kept = await hashTree(record);
    const files = kept.files.map((file) => file.relativePath);
    expect(files).toContain(`source/${NAME}/SKILL.md`);
    expect(files).toContain(`source/${NAME}/evals/evals.json`);
    expect(files).toContain("sessions/01-edit/session.json");
    expect(files).toContain(`attempts/1/${NAME}/SKILL.md`);
    expect(files).toContain("attempts/1/changes.md");
    expect(
      files.filter((file) => file.startsWith("attempts/") && file.includes("/evals/")),
    ).toEqual([]);
  });

  it("does not ask the model to fix the warnings the skill already had", async () => {
    const project = await makeProject(temp);
    const withOwner = `---\nname: ${NAME}\ndescription: ${DESCRIPTION}\nowner: team-a\n---\n${BODY}`;
    await writeFile(path.join(project.skillDir, "SKILL.md"), withOwner);
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, `${withOwner}\nCheck the header first.\n`);
      await ctx.writeWorkspaceFile("changes.md", CHANGES);
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(editArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(sessionPrompts(h)).toHaveLength(1);
    expect(h.stdout()).toContain("FIELD_UNKNOWN");
  });

  it("asks for a repair of a warning the edit brought in, and keeps the change", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      if (ctx.prompt.includes("Problems found")) {
        await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, EDITED);
      } else {
        await ctx.writeWorkspaceFile(
          `${NAME}/SKILL.md`,
          EDITED.replace("---\n#", "owner: team-a\n---\n#"),
        );
        await ctx.writeWorkspaceFile("changes.md", CHANGES);
      }
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(editArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const prompts = sessionPrompts(h);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("FIELD_UNKNOWN");
    expect(prompts[1]).toContain(CHANGE);
    expect(await readFile(path.join(outDir(project), "SKILL.md"), "utf8")).toBe(EDITED);
    expect(h.stdout()).toContain("from attempt 2 of 2");
    expect(h.stdout()).toContain("Authoring used 2 sessions, 0.66 premium requests.");
    expect(await listDir(path.join(await recordDir(project), "sessions"))).toEqual([
      "01-edit",
      "02-repair",
    ]);
  });

  it("asks the model to fix the errors a broken source already had", async () => {
    const project = await makeProject(temp);
    await writeFile(path.join(project.skillDir, "SKILL.md"), `---\nname: ${NAME}\n---\n${BODY}`);
    const script: FakeScript = async (ctx) => {
      if (ctx.prompt.includes("Problems found")) {
        await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, EDITED);
      } else {
        await ctx.writeWorkspaceFile(
          `${NAME}/SKILL.md`,
          `---\nname: ${NAME}\n---\n${BODY}\nCheck the header first.\n`,
        );
      }
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(editArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(sessionPrompts(h)[1]).toContain("DESCRIPTION_MISSING");
    expect(await readFile(path.join(outDir(project), "SKILL.md"), "utf8")).toBe(EDITED);
    expect(h.stdout()).toContain("(the model did not write changes.md)");
  });

  it("writes nothing when no attempt is valid", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, `---\nname: ${NAME}\n---\n${BODY}`);
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(editArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      "No attempt produced a usable edit (1 attempt). Nothing was written.",
    );
    expect(h.stderr()).toContain("DESCRIPTION_MISSING");
    expect(await exists(outDir(project))).toBe(false);
    expect(await listDir(path.join(project.root, "candidates"))).toEqual([]);
  });

  it("leaves out files the model wrote outside the skill, and says so", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      await editSkill(ctx);
      await ctx.writeWorkspaceFile("todo.txt", "remember the header");
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(editArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(await listDir(outDir(project))).toEqual(["SKILL.md", "evals"]);
    expect(h.stdout()).toContain("outside the skill folder. They were left out: `todo.txt`.");
  });

  it("says so when the model changed nothing, and still writes the copy", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile("changes.md", "- No change was needed.\n");
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(editArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.stdout()).toContain("No differences (3 files).");
    expect(h.stdout()).toContain("The model changed nothing");
    expect((await hashTree(outDir(project))).sha256).toBe(
      (await hashTree(project.skillDir)).sha256,
    );
  });

  it("notes a source that changed while the model was working", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      await writeFile(path.join(project.skillDir, "SKILL.md"), `${FRONTMATTER}# Changed\n`);
      await editSkill(ctx);
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(editArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.stdout()).toContain("The source changed while the model was working");
    expect(await readFile(path.join(outDir(project), "SKILL.md"), "utf8")).toBe(EDITED);
  });

  it("prints the result as JSON", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: editSkill } });

    const code = await main(editArgs(project, ["--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const result = JSON.parse(h.stdout());
    expect(result).toMatchObject({
      schemaVersion: 1,
      command: "edit",
      exitCode: 0,
      name: NAME,
      source: await canonicalize(project.skillDir),
      out: outDir(project),
      files: 3,
      validation: { ok: true },
      chosenAttempt: 1,
      attempts: [{ n: 1, usable: true, problems: [] }],
      changes: CHANGES.trim(),
      carried: ["evals/evals.json", "evals/fixtures/data/data.csv"],
      notes: [expect.stringContaining("evals/ (2 files)")],
      usage: { sessions: 1 },
      record: await recordDir(project),
    });
    expect(result.diff.counts).toEqual({ added: 0, removed: 0, modified: 1, unchanged: 2 });
    expect(result.diff.changes[0].path).toBe("SKILL.md");
  });

  it("shows the plan on --dry-run without starting a runtime or writing anything", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    const code = await main(editArgs(project, ["--dry-run", "--max-repairs", "1"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.loads()).toBe(0);
    const text = h.stdout();
    expect(text).toContain("skillforge edit (dry run)");
    expect(text).toContain(await canonicalize(project.skillDir));
    expect(text).toContain(outDir(project));
    expect(text).toContain("at most 2: 1 edit, up to 1 repair");
    expect(text).toContain("1 file, ");
    expect(text).toContain("evals/ (2 files) is kept from the model");
    expect(await exists(path.join(project.root, "candidates"))).toBe(false);
    expect(await exists(path.join(project.root, "record"))).toBe(false);
  });

  it("prints the plan as JSON on --dry-run --json", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    const code = await main(editArgs(project, ["--dry-run", "--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(JSON.parse(h.stdout())).toMatchObject({
      command: "edit",
      dryRun: true,
      name: NAME,
      maxRepairs: 2,
      maxSessions: 3,
      seed: { files: 1 },
      carried: 2,
      validation: { ok: true },
    });
  });

  it("prints its help", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    expect(await main(["edit", "--help"], h.ctx)).toBe(ExitCode.Ok);
    expect(h.stdout()).toBe(EDIT_HELP);
    expect(h.loads()).toBe(0);
  });

  const refusals: Array<{
    name: string;
    code: number;
    message: string;
    args?: (project: Project) => string[];
    setup?: (project: Project) => Promise<void>;
  }> = [
    {
      name: "no --out",
      code: ExitCode.Usage,
      message: "--out <folder> is required",
      args: (project) =>
        editArgs(project).filter((arg, i, all) => arg !== "--out" && all[i - 1] !== "--out"),
    },
    {
      name: "an --out named differently from the skill",
      code: ExitCode.Usage,
      message: `The last part of --out must be the skill's name, "${NAME}"`,
      args: (project) => editArgs(project, ["--out", path.join("candidates", "other")]),
    },
    {
      name: "an --out inside the source",
      code: ExitCode.Usage,
      message: "is inside the source",
      args: (project) => editArgs(project, ["--out", path.join("skills", NAME, "sub", NAME)]),
    },
    {
      name: "an --out that already has files",
      code: ExitCode.Refused,
      message: "already exists and is not empty",
      setup: async (project) => writeTree(outDir(project), { "keep.txt": "mine" }),
    },
    {
      name: "a source that is not a skill",
      code: ExitCode.Invalid,
      message: "it has no SKILL.md",
      args: (project) => [
        "edit",
        "skills",
        CHANGE,
        "--out",
        path.join("candidates", "skills"),
        "--sandbox-root",
        project.sandboxRoot,
      ],
    },
    {
      name: "a source that is a file",
      code: ExitCode.Usage,
      message: "is a file. Edit takes a skill folder.",
      args: (project) =>
        editArgs(project).map((arg) =>
          arg === path.join("skills", NAME) ? path.join("skills", NAME, "SKILL.md") : arg,
        ),
    },
    {
      name: "an empty change",
      code: ExitCode.Usage,
      message: "The change is empty.",
      args: (project) => editArgs(project, [], "   "),
    },
    {
      name: "a record inside the source",
      code: ExitCode.Usage,
      message: "is inside the source",
      args: (project) => editArgs(project, ["--record", path.join("skills", NAME, "record")]),
    },
    {
      name: "a sandbox inside the source",
      code: ExitCode.Usage,
      message: "is inside the source",
      args: (project) =>
        editArgs(project, ["--sandbox-root", path.join(project.skillDir, "sandbox")]),
    },
    {
      name: "too many repairs",
      code: ExitCode.Usage,
      message: "--max-repairs must be between 0 and 5",
      args: (project) => editArgs(project, ["--max-repairs", "6"]),
    },
    {
      name: "a skill too large for the model's workspace",
      code: ExitCode.Refused,
      message: "more than 400 files",
      setup: async (project) => {
        await mkdir(path.join(project.skillDir, "references"));
        await Promise.all(
          Array.from({ length: 400 }, (_, i) =>
            writeFile(path.join(project.skillDir, "references", `r${i}.md`), "x"),
          ),
        );
      },
    },
    {
      name: "a file too large for a model session",
      code: ExitCode.Refused,
      message: "a model session takes files of at most 10 MiB",
      setup: async (project) => {
        await mkdir(path.join(project.skillDir, "references"));
        await writeFile(
          path.join(project.skillDir, "references", "big.md"),
          Buffer.alloc(10 * 1024 * 1024 + 1, 0x61),
        );
      },
    },
  ];

  it.each(refusals)("refuses $name before starting a runtime", async (refusal) => {
    const project = await makeProject(temp);
    await refusal.setup?.(project);
    const before = await hashTree(project.skillDir);
    const h = cliHarness(project);

    const code = await main(refusal.args?.(project) ?? editArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(refusal.code);
    expect(h.stderr()).toContain(refusal.message);
    expect(h.loads()).toBe(0);
    expect(await exists(path.join(project.root, "record"))).toBe(false);
    expect((await hashTree(project.skillDir)).sha256).toBe(before.sha256);
  });
});
