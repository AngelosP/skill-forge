import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_CONTEXT_FILE_BYTES } from "../../src/authoring/context.ts";
import { renderPrompt } from "../../src/authoring/prompts.ts";
import { CREATE_HELP } from "../../src/cli/commands/create.ts";
import { main } from "../../src/cli/main.ts";
import type { ExamplesStore } from "../../src/schemas/examples.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import { cliHarness, warningLines } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { failRemovalUnder } from "../support/fs-stub.ts";
import { mentionsPath } from "../support/leaks.ts";
import { listDir, makeProject, type Project } from "../support/project.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const NAME = "api-review";
const REQUEST = "Review an API change for breaking compatibility and write review.md";
const DESCRIPTION =
  "Use when the user asks for an API change to be reviewed for breaking compatibility. Writes review.md.";
const SKILL = `---\nname: ${NAME}\ndescription: "${DESCRIPTION}"\n---\n# Review\n\nRead the diff and write review.md.\n`;
const SKILL_WITHOUT_DESCRIPTION = `---\nname: ${NAME}\n---\n# Review\n\nRead the diff and write review.md.\n`;
const ASSUMPTIONS = "- Only public API surfaces are reviewed.\n- The review goes to review.md.\n";
const PRIVATE_OUTPUT = "Quiet rivers carry small boats past the old stone bridge every morning";
const EXAMPLES: ExamplesStore = {
  schemaVersion: 1,
  skillName: NAME,
  styleNote: "Write plainly and warmly.",
  examples: [
    {
      id: "liked",
      task: "Describe the river.",
      output: PRIVATE_OUTPUT,
      verdict: "liked",
      note: "Calm.",
    },
    {
      id: "stiff",
      task: "Describe the river.",
      output: "The fluvial entity transports vessels.",
      verdict: "not-me",
      note: "Too formal.",
    },
  ],
};

const writeSkill: FakeScript = async (ctx) => {
  await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, SKILL);
  await ctx.writeWorkspaceFile("assumptions.md", ASSUMPTIONS);
  ctx.usage();
  ctx.assistantSays("Built the skill.");
};

/** The command line for a skill made at <root>/skills/api-review, with the record kept in <root>/record. */
function createArgs(project: Project, extra: string[] = [], request = REQUEST): string[] {
  return [
    "create",
    request,
    "--out",
    path.join("skills", NAME),
    "--record",
    "record",
    "--sandbox-root",
    project.sandboxRoot,
    ...extra,
  ];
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

/** The one run folder `create` made under <root>/record. */
async function recordDir(project: Project): Promise<string> {
  const base = path.join(project.root, "record");
  const [only, ...rest] = await listDir(base);
  expect(only, "a record folder").toBeDefined();
  expect(rest).toEqual([]);
  return path.join(base, only ?? "");
}

describe("skillforge create", () => {
  it("keeps compact examples at the authoring limit usable by a subsequent edit", async () => {
    const project = await makeProject(temp);
    const boundary: ExamplesStore = {
      schemaVersion: 1,
      skillName: NAME,
      styleNote: "Brief.",
      examples: Array.from({ length: 10 }, (_, index) => ({
        id: `example-${index}`,
        task: `Task ${index}`,
        output: "x".repeat(10_000),
        verdict: index % 2 === 0 ? "liked" : "not-me",
      })),
    };
    boundary.styleNote += "x".repeat(
      MAX_CONTEXT_FILE_BYTES - Buffer.byteLength(JSON.stringify(boundary)),
    );
    await writeFile(path.join(project.root, "examples.json"), JSON.stringify(boundary));
    const h = cliHarness(project, { runtime: { script: writeSkill } });
    expect(
      await main(createArgs(project, ["--examples", "examples.json", "--json"]), h.ctx),
      h.stderr(),
    ).toBe(ExitCode.Ok);
    expect(h.fake()?.ports.map((port) => port.prompts.length)).toEqual([0, 1]);
    const skill = path.join(project.root, "skills", NAME);
    const saved = await readFile(path.join(skill, "evals", "examples.json"));
    expect(JSON.parse(saved.toString("utf8"))).toEqual(boundary);
    const edit = cliHarness(project);
    expect(
      await main(
        [
          "edit",
          skill,
          "Clarify the instructions.",
          "--out",
          path.join("candidates", NAME),
          "--sandbox-root",
          project.sandboxRoot,
          "--dry-run",
        ],
        edit.ctx,
      ),
      edit.stderr(),
    ).toBe(ExitCode.Ok);
    expect(edit.loads()).toBe(0);
    expect(saved.length).toBeLessThanOrEqual(MAX_CONTEXT_FILE_BYTES);
  });

  it("preserves the raw 200 KiB context boundary without examples, but budgets guidance when present", async () => {
    const project = await makeProject(temp);
    for (const file of ["one.txt", "two.txt"]) {
      await writeFile(path.join(project.root, file), "x".repeat(MAX_CONTEXT_FILE_BYTES));
    }
    const extra = ["--dry-run", "--context", "one.txt", "--context", "two.txt"];
    const without = cliHarness(project);
    expect(await main(createArgs(project, extra), without.ctx), without.stderr()).toBe(ExitCode.Ok);
    expect(without.loads()).toBe(0);

    await writeFile(path.join(project.root, "examples.json"), JSON.stringify(EXAMPLES));
    const withExamples = cliHarness(project);
    expect(
      await main(createArgs(project, [...extra, "--examples", "examples.json"]), withExamples.ctx),
      withExamples.stderr(),
    ).toBe(ExitCode.Usage);
    expect(withExamples.loads()).toBe(0);
    expect(withExamples.stderr()).toContain("including headers and escaping");
  });

  it("writes the skill, proves the copy, and says what to review and what to run next", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: writeSkill } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const out = path.join(project.root, "skills", NAME);
    expect(await readFile(path.join(out, "SKILL.md"), "utf8")).toBe(SKILL);
    // The folder appeared whole: no half-made sibling is left beside it.
    expect(await listDir(path.join(project.root, "skills"))).toEqual([NAME, "demo-skill"]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);

    const text = h.stdout();
    expect(text).toContain(`Created "${NAME}" in ${out}`);
    expect(text).toContain("1 file,");
    expect(text).toContain("from attempt 1 of 1");
    expect(text).toContain("is a valid skill");
    expect(text).toContain("Only public API surfaces are reviewed.");
    expect(text).toContain("Authoring used 1 session, 0.33 premium requests.");
    // The test folder's name has a space in it, so the commands must be quoted to be pasted back.
    expect(text).toContain(`skillforge eval generate "${out}"`);
    expect(text).toContain(`skillforge trigger test "${out}" --dry-run`);
    // Progress is for stderr, so stdout can be piped.
    expect(text).not.toContain("Drafting the skill.");
    expect(h.stderr()).toContain("Drafting the skill.");
    expect(h.stderr()).toContain("Attempt 1 passes every check.");

    expect(h.loads()).toBe(1);
    const ports = h.fake()?.ports ?? [];
    expect(ports.map((port) => port.prompts.length)).toEqual([0, 1]);
    const prompt = ports[1]?.prompts[0] ?? "";
    expect(prompt).toContain(REQUEST);
    expect(prompt).toContain(`Folder name and skill name: \`${NAME}\``);
    expect(prompt).toMatch(/Context the user supplied \(may be "none"\):\s+none/);
    expect(prompt).toBe(
      await renderPrompt("author", { name: NAME, request: REQUEST, context: "none" }),
    );

    const record = await recordDir(project);
    expect(h.stderr()).toContain(`Record: ${record}`);
    const files = await walk(record);
    expect(files).toContain("sessions/01-draft/session.json");
    expect(files).toContain(`attempts/1/${NAME}/SKILL.md`);
    expect(files).toContain("attempts/1/assumptions.md");
  });

  it("uses full examples for draft and repair, saves only user data after authoring, and warns without extra sessions", async () => {
    const project = await makeProject(temp);
    await writeFile(path.join(project.root, "examples.json"), JSON.stringify(EXAMPLES));
    let calls = 0;
    const script: FakeScript = async (ctx) => {
      calls += 1;
      expect(await exists(path.join(ctx.workspaceDir, NAME, "evals", "examples.json"))).toBe(false);
      expect(ctx.prompt).toContain("Learn the style, don't copy it");
      expect(ctx.prompt).toContain(EXAMPLES.styleNote);
      for (const example of EXAMPLES.examples) {
        expect(ctx.prompt).toContain(example.task);
        expect(ctx.prompt).toContain(example.output);
        expect(ctx.prompt).toContain(example.note);
      }
      await ctx.writeWorkspaceFile(
        `${NAME}/SKILL.md`,
        calls === 1 ? SKILL_WITHOUT_DESCRIPTION : SKILL,
      );
      await ctx.writeWorkspaceFile(`${NAME}/assets/data.txt`, PRIVATE_OUTPUT);
      await ctx.writeWorkspaceFile(`${NAME}/evals/examples.json`, '{"invented":true}', {
        makeFolders: true,
      });
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });
    const code = await main(createArgs(project, ["--examples", "examples.json", "--json"]), h.ctx);
    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(calls).toBe(2);
    expect(h.fake()?.ports.map((port) => port.prompts.length)).toEqual([0, 1, 1]);
    const out = path.join(project.root, "skills", NAME);
    expect(JSON.parse(await readFile(path.join(out, "evals", "examples.json"), "utf8"))).toEqual(
      EXAMPLES,
    );
    const result = JSON.parse(h.stdout());
    expect(result.copyGuard.hits[0]).toMatchObject({
      file: "assets/data.txt",
      exampleId: "liked",
      verdict: "liked",
      matchedWords: 12,
    });
    expect(result.attempts[1].problems).toEqual([]);
    expect(h.stderr()).toContain("Possible example copying");
    expect(h.stdout() + h.stderr()).not.toContain(PRIVATE_OUTPUT);
    const record = await recordDir(project);
    expect(
      (await walk(record)).filter(
        (file) => file.startsWith("attempts/") && file.includes("/evals/"),
      ),
    ).toEqual([]);
    expect(await listDir(path.join(project.root, "skills"))).toEqual([NAME, "demo-skill"]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("suggests a separate eval destination for a new skill that stores examples", async () => {
    const project = await makeProject(temp);
    await writeFile(path.join(project.root, "examples.json"), JSON.stringify(EXAMPLES));
    const h = cliHarness(project, { runtime: { script: writeSkill } });
    expect(
      await main(createArgs(project, ["--examples", "examples.json"]), h.ctx),
      h.stderr(),
    ).toBe(ExitCode.Ok);
    expect(h.stdout()).toMatch(/skillforge eval generate .+ --out /);
  });

  it.each(["invalid", "wrong-name", "large", "combined"])(
    "refuses %s examples in dry-run before loading a runtime",
    async (problem) => {
      const project = await makeProject(temp);
      let text = JSON.stringify(EXAMPLES);
      const extra: string[] = ["--examples", "examples.json", "--dry-run"];
      if (problem === "invalid") text = "{}";
      if (problem === "wrong-name") text = JSON.stringify({ ...EXAMPLES, skillName: "another" });
      if (problem === "large") text = text.padEnd(MAX_CONTEXT_FILE_BYTES + 1, " ");
      if (problem === "combined") {
        text = JSON.stringify({
          ...EXAMPLES,
          examples: [{ ...EXAMPLES.examples[0], output: "\u0001".repeat(10_000) }],
        });
        await writeFile(path.join(project.root, "one.txt"), "x".repeat(90_000));
        await writeFile(path.join(project.root, "two.txt"), "x".repeat(90_000));
        extra.push("--context", "one.txt", "--context", "two.txt");
      }
      await writeFile(path.join(project.root, "examples.json"), text);
      const h = cliHarness(project);
      const code = await main(createArgs(project, extra), h.ctx);
      expect(code, h.stderr()).toBe(
        problem === "invalid" || problem === "wrong-name" ? ExitCode.Invalid : ExitCode.Usage,
      );
      expect(h.loads()).toBe(0);
      expect(await exists(path.join(project.root, "skills", NAME))).toBe(false);
      if (problem === "combined") expect(h.stderr()).toContain("including headers and escaping");
    },
  );

  it("keeps the sandbox path, the home folder and a token out of everything it records", async () => {
    const project = await makeProject(temp);
    const token = "ghp_0123456789abcdefghijklmnopqrstuvwxyzAB";
    let workspace = "";
    const script: FakeScript = async (ctx) => {
      workspace = ctx.workspaceDir;
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, SKILL);
      await ctx.writeWorkspaceFile("assumptions.md", ASSUMPTIONS);
      ctx.assistantSays(`Worked in ${ctx.workspaceDir}; home is ${project.home}; token ${token}.`);
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script }, env: { GITHUB_TOKEN: token } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const record = await recordDir(project);
    const files = await walk(record);
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) {
      const text = await readFile(path.join(record, ...file.split("/")), "utf8");
      expect(mentionsPath(text, workspace), file).toBe(false);
      expect(mentionsPath(text, project.home), file).toBe(false);
      expect(text, file).not.toContain(token);
    }
    expect(h.stdout() + h.stderr()).not.toContain(token);
  });

  it("repairs a draft that fails validation, telling the model what the validator found", async () => {
    const project = await makeProject(temp);
    let call = 0;
    const script: FakeScript = async (ctx) => {
      call += 1;
      await ctx.writeWorkspaceFile(
        `${NAME}/SKILL.md`,
        call === 1 ? SKILL_WITHOUT_DESCRIPTION : SKILL,
      );
      if (call === 1) await ctx.writeWorkspaceFile("assumptions.md", ASSUMPTIONS);
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(await readFile(path.join(project.root, "skills", NAME, "SKILL.md"), "utf8")).toBe(SKILL);
    expect(h.stdout()).toContain("from attempt 2 of 2");
    expect(h.stdout()).toContain("Authoring used 2 sessions, 0.66 premium requests.");
    // The assumptions of the first draft survive a repair that did not rewrite them.
    expect(h.stdout()).toContain("Only public API surfaces are reviewed.");
    expect(h.stderr()).toContain("Attempt 1 has 1 problem to fix.");
    expect(h.stderr()).toContain("Repairing the draft (attempt 2 of at most 3).");
    const repairPrompt = h.fake()?.ports[2]?.prompts[0] ?? "";
    expect(repairPrompt).toContain("[DESCRIPTION_MISSING]");
    expect(repairPrompt).not.toContain(project.root);
  });

  it("writes nothing when no attempt validates, and keeps the record to learn from", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, SKILL_WITHOUT_DESCRIPTION);
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stdout()).toBe("");
    const error = h.stderr();
    expect(error).toContain(
      "No attempt produced a usable skill (3 attempts). Nothing was written.",
    );
    expect(error).toContain("[DESCRIPTION_MISSING]");
    expect(error).toContain("The record, with every prompt and file, is in");
    expect(await listDir(path.join(project.root, "skills"))).toEqual(["demo-skill"]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
    expect(await walk(await recordDir(project))).toContain(`attempts/3/${NAME}/SKILL.md`);
  });

  it("says what the attempts cost and what was missing when the model never writes the skill", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stdout()).toBe("");
    const error = h.stderr();
    expect(error).toContain(
      "No attempt produced a usable skill (3 attempts). Nothing was written.",
    );
    expect(error).toContain(
      `Nothing was written inside \`${NAME}/\`, which exists and is empty. Write the skill to \`${NAME}/SKILL.md\`.`,
    );
    expect(error).toContain("Authoring used 3 sessions, 0.99 premium requests.");
    expect(error).toContain("answer.md");
    expect(error).not.toContain("more specific description");
    expect(error).not.toContain("SKILL_DIR_MISSING");
    expect(await listDir(path.join(project.root, "skills"))).toEqual(["demo-skill"]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });

  it("does not call a session free when the runtime reported no usage for it", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: async () => undefined } });

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain(
      "Authoring used 3 sessions, 0 premium requests (3 reported no usage).",
    );
  });

  it("honours --max-repairs 0 as a single attempt", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, SKILL_WITHOUT_DESCRIPTION);
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(createArgs(project, ["--max-repairs", "0"]), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    expect(h.stderr()).toContain("(1 attempt)");
    expect(h.fake()?.ports.map((port) => port.prompts.length)).toEqual([0, 1]);
  });

  it("leaves out what is not part of a skill and says so", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, SKILL);
      // A model has no tool that makes `evals/`; this proves the defence regardless.
      await ctx.writeWorkspaceFile(`${NAME}/evals/evals.json`, "{}", { makeFolders: true });
      await ctx.writeWorkspaceFile("notes.txt", "thinking");
      await ctx.writeWorkspaceFile("assumptions.md", ASSUMPTIONS);
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const out = path.join(project.root, "skills", NAME);
    expect(await walk(out)).toEqual(["SKILL.md"]);
    const text = h.stdout();
    expect(text).toContain("Notes");
    expect(text).toContain(`\`${NAME}/evals/evals.json\``);
    expect(text).toContain("`notes.txt`");
  });

  it("says when the model wrote files outside its working directory, where nothing is kept", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      await writeSkill(ctx);
      await ctx.writeSessionFile("scratch.md", "thinking");
    };
    const h = cliHarness(project, { runtime: { script } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(await walk(path.join(project.root, "skills", NAME))).toEqual(["SKILL.md"]);
    expect(h.stdout()).toContain(
      "The model wrote 1 file outside its working directory, where nothing is kept: `scratch.md`.",
    );
  });

  it("prints a machine-readable result with --json, and only that on stdout", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: writeSkill } });

    const code = await main(createArgs(project, ["--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const result = JSON.parse(h.stdout());
    const out = path.join(project.root, "skills", NAME);
    expect(result).toMatchObject({
      schemaVersion: 1,
      command: "create",
      exitCode: 0,
      name: NAME,
      skillDir: out,
      files: 1,
      chosenAttempt: 1,
      assumptions: ASSUMPTIONS.trim(),
      interview: null,
      usage: { sessions: 1, premiumRequests: 0.33, unreported: 0 },
    });
    expect(result.treeSha256).toBe((await hashTree(out)).sha256);
    expect(result.validation).toMatchObject({ ok: true, counts: { errors: 0 } });
    expect(result.attempts).toEqual([{ n: 1, session: "01-draft", usable: true, problems: [] }]);
    expect(await exists(result.record)).toBe(true);
  });

  it("takes over an empty folder", async () => {
    const project = await makeProject(temp);
    await mkdir(path.join(project.root, "skills", NAME), { recursive: true });
    const h = cliHarness(project, { runtime: { script: writeSkill } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(await listDir(path.join(project.root, "skills", NAME))).toEqual(["SKILL.md"]);
  });

  it("stops the command when a session is cancelled, and writes nothing", async () => {
    const project = await makeProject(temp);
    const controller = new AbortController();
    controller.abort();
    const h = cliHarness(project, { runtime: { script: writeSkill }, signal: controller.signal });

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Incomplete);
    expect(h.stderr()).toContain("Cancelled before the next session started.");
    expect(await listDir(path.join(project.root, "skills"))).toEqual(["demo-skill"]);
  });
});

describe("skillforge create: refusals before any session", () => {
  it("refuses a destination that already has files, without starting the runtime", async () => {
    const project = await makeProject(temp);
    const out = path.join(project.root, "skills", NAME);
    await mkdir(out, { recursive: true });
    await writeFile(path.join(out, "mine.md"), "precious");
    const h = cliHarness(project);

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Refused);
    expect(h.stderr()).toContain("already exists and is not empty");
    expect(h.loads()).toBe(0);
    expect(await listDir(out)).toEqual(["mine.md"]);
    expect(await exists(path.join(project.root, "record"))).toBe(false);
  });

  it("refuses a destination that is a file", async () => {
    const project = await makeProject(temp);
    await writeFile(path.join(project.root, "skills", NAME), "a file");
    const h = cliHarness(project);

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Refused);
    expect(h.stderr()).toContain("is not a folder");
    expect(h.loads()).toBe(0);
  });

  it.each([
    ["the record", "--record", path.join("skills", NAME, "record")],
    ["the sandboxes", "--sandbox-root", path.join("skills", NAME, "sandbox")],
  ])("refuses to put %s inside the folder that must stay empty", async (_label, flag, place) => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    const code = await main([...createArgs(project), flag, place], h.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain("must stay empty until the skill is placed");
    expect(h.loads()).toBe(0);
  });

  it.each([
    [
      "no description",
      ["create", "--out", "x/api-review"],
      "Give the description as one quoted argument",
    ],
    ["two descriptions", ["create", "a", "b", "--out", "x/api-review"], "one quoted argument"],
    ["a blank description", ["create", "   ", "--out", "x/api-review"], "description is empty"],
    ["no --out", ["create", "do a thing"], "--out <folder> is required"],
    [
      "a name that is not a skill name",
      ["create", "do a thing", "--out", "x/Bad_Name"],
      '"Bad_Name" is not a valid one',
    ],
    [
      "a name that is too long",
      ["create", "do a thing", "--out", `x/${"a".repeat(65)}`],
      "is not a valid one",
    ],
    [
      "a name Windows reserves for a device",
      ["create", "do a thing", "--out", "x/nul"],
      '"nul" is a reserved Windows device name',
    ],
    [
      "a name Windows reserves for a device, and suggests another",
      ["create", "do a thing", "--out", "x/com1"],
      'Choose another name, for example "com1-helper".',
    ],
    [
      "both interview flags",
      ["create", "do a thing", "--out", "x/api-review", "--interview", "--no-interview"],
      "contradict each other",
    ],
    [
      "too many repairs",
      ["create", "do a thing", "--out", "x/api-review", "--max-repairs", "6"],
      "--max-repairs must be between 0 and 5",
    ],
    [
      "a repair count that is not a number",
      ["create", "do a thing", "--out", "x/api-review", "--max-repairs", "two"],
      "--max-repairs must be a whole number",
    ],
    [
      "a zero timeout",
      ["create", "do a thing", "--out", "x/api-review", "--timeout", "0"],
      "--timeout must be a number of seconds above 0",
    ],
    [
      "an unknown option",
      ["create", "do a thing", "--out", "x/api-review", "--frobnicate"],
      "frobnicate",
    ],
    [
      "a missing context file",
      ["create", "do a thing", "--out", "x/api-review", "--context", "nope.md"],
      "--context nope.md is not a file that can be read",
    ],
  ])("rejects %s as a usage error", async (_label, args, message) => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    const code = await main(args, h.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain(message);
    expect(h.loads()).toBe(0);
    expect(h.stdout()).toBe("");
  });

  it("rejects a description over the limit and says what to do instead", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    const code = await main(createArgs(project, [], "x".repeat(16_001)), h.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain("the limit is 16000");
    expect(h.stderr()).toContain("--context");
  });

  it("stops at a runtime that cannot run sessions, before anything is written", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, {
      runtime: { script: writeSkill, auth: { isAuthenticated: false, authType: null } },
    });

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Environment);
    expect(h.loads()).toBe(1);
    expect(h.fake()?.ports.every((port) => port.prompts.length === 0)).toBe(true);
    expect(await listDir(path.join(project.root, "skills"))).toEqual(["demo-skill"]);
    expect(await exists(path.join(project.root, "record"))).toBe(false);
  });
});

describe("skillforge create --dry-run", () => {
  it("shows the plan and starts nothing", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    const code = await main(createArgs(project, ["--dry-run", "--max-repairs", "1"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const text = h.stdout();
    expect(text).toContain("skillforge create (dry run)");
    expect(text).toContain(NAME);
    expect(text).toContain("at most 2: 1 draft, up to 1 repair");
    expect(text).toContain("Nothing was started.");
    expect(h.loads()).toBe(0);
    expect(await exists(path.join(project.root, "record"))).toBe(false);
    expect(await exists(path.join(project.root, "skills", NAME))).toBe(false);
  });

  it("counts the interview as a session, and prints JSON on request", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project);

    const code = await main(createArgs(project, ["--dry-run", "--json", "--interview"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(JSON.parse(h.stdout())).toMatchObject({
      dryRun: true,
      name: NAME,
      interview: true,
      maxRepairs: 2,
      maxSessions: 4,
      contextFiles: [],
    });
  });
});

describe("skillforge create --context", () => {
  it("gives the model each file under its own name, and never its folder", async () => {
    const project = await makeProject(temp);
    await writeTree(project.root, {
      "docs/style guide.md": "Write short sentences.\n",
      "notes.txt": "The team calls breaking changes `majors`.\n",
    });
    const h = cliHarness(project, { runtime: { script: writeSkill } });

    const code = await main(
      createArgs(project, ["--context", "docs/style guide.md", "--context", "notes.txt"]),
      h.ctx,
    );

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const prompt = h.fake()?.ports[1]?.prompts[0] ?? "";
    expect(prompt).toContain("File `style guide.md`:");
    expect(prompt).toContain("Write short sentences.");
    expect(prompt).toContain("File `notes.txt`:");
    expect(prompt).toContain("The team calls breaking changes `majors`.");
    expect(prompt).not.toMatch(/Context the user supplied \(may be "none"\):\s+none/);
    expect(mentionsPath(prompt, project.root)).toBe(false);
  });

  it("lists the files in the plan", async () => {
    const project = await makeProject(temp);
    await writeTree(project.root, { "notes.txt": "abc" });
    const h = cliHarness(project);

    const code = await main(
      createArgs(project, ["--dry-run", "--json", "--context", "notes.txt"]),
      h.ctx,
    );

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(JSON.parse(h.stdout()).contextFiles).toEqual([{ label: "notes.txt", bytes: 3 }]);
  });

  it("refuses a file that is not UTF-8 text before any session starts", async () => {
    const project = await makeProject(temp);
    await writeFile(path.join(project.root, "binary.dat"), Buffer.from([0x68, 0xc3, 0x28, 0x69]));
    const h = cliHarness(project);

    const code = await main(createArgs(project, ["--context", "binary.dat"]), h.ctx);

    expect(code).toBe(ExitCode.Usage);
    expect(h.stderr()).toContain("--context binary.dat is not UTF-8 text.");
    expect(h.loads()).toBe(0);
  });
});

const QUESTIONS = JSON.stringify({
  questions: [
    {
      id: "scope",
      question: "Should internal APIs be reviewed too?",
      default: "Only public APIs.",
    },
    { id: "where", question: "Where should the review go?", default: "review.md" },
  ],
});

/** The interview session writes `questions` (or nothing at all); the draft session writes the skill. */
function interviewScript(questions: string | null): FakeScript {
  return async (ctx) => {
    if (ctx.prompt.includes("Decide whether you need to ask them anything first")) {
      if (questions !== null) await ctx.writeWorkspaceFile("questions.json", questions);
      ctx.usage();
      return;
    }
    await writeSkill(ctx);
  };
}

describe("skillforge create --interview", () => {
  it("asks the model's questions, hands the answers to the draft, and reports them", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, {
      runtime: { script: interviewScript(QUESTIONS) },
      prompter: { interactive: true, lines: ["Include internal APIs too.", ""] },
    });

    const code = await main(createArgs(project, ["--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.asked()).toEqual(["> ", "> "]);
    expect(h.stderr()).toContain("Question 1 of 2: Should internal APIs be reviewed too?");
    expect(h.stderr()).toContain("Press Enter to assume: Only public APIs.");
    expect(h.stderr()).toContain("Question 2 of 2: Where should the review go?");

    // Ports: the preflight probe, the interview, then the draft.
    const prompts = (h.fake()?.ports ?? []).map((port) => port.prompts.length);
    expect(prompts).toEqual([0, 1, 1]);
    const draftPrompt = h.fake()?.ports[2]?.prompts[0] ?? "";
    expect(draftPrompt).toContain("Question: Should internal APIs be reviewed too?");
    expect(draftPrompt).toContain("Answer: Include internal APIs too.");
    expect(draftPrompt).toContain("Question: Where should the review go?");
    expect(draftPrompt).toContain("Answer (skipped; this is an assumption): review.md");

    const result = JSON.parse(h.stdout());
    expect(result.interview).toEqual({
      answers: [
        {
          question: "Should internal APIs be reviewed too?",
          answer: "Include internal APIs too.",
          assumed: false,
        },
        { question: "Where should the review go?", answer: "review.md", assumed: true },
      ],
    });
    expect(result.usage).toMatchObject({ sessions: 2, premiumRequests: 0.66 });
    expect(h.closed()).toBeGreaterThanOrEqual(1);
  });

  it("assumes the rest of the answers when the input ends, and says so", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, {
      runtime: { script: interviewScript(QUESTIONS) },
      prompter: { interactive: false, lines: ["Include internal APIs too."] },
    });

    const code = await main(createArgs(project, ["--json", "--interview"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const { answers } = JSON.parse(h.stdout()).interview;
    expect(answers.map((a: { assumed: boolean }) => a.assumed)).toEqual([false, true]);
    expect(h.stderr()).toContain(
      "warning: The input ended before every question was answered; the rest were assumed.",
    );
  });

  it("asks nothing, but still lets go of the keyboard, when the model has no questions", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, {
      runtime: { script: interviewScript(JSON.stringify({ questions: [] })) },
      prompter: { interactive: true, lines: ["unused"] },
    });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.asked()).toEqual([]);
    expect(h.closed()).toBeGreaterThanOrEqual(1);
    expect(h.stdout()).toContain("from attempt 1 of 1");
    expect(h.stdout()).toContain("Authoring used 2 sessions");
  });

  it("writes the skill from the request alone when the interview leaves no usable questions", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, {
      runtime: { script: interviewScript(null) },
      prompter: { interactive: true },
    });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.asked()).toEqual([]);
    expect(h.stderr()).toContain(
      "warning: The interview session did not write questions.json, so nothing was asked.",
    );
    expect(await listDir(path.join(project.root, "skills", NAME))).toEqual(["SKILL.md"]);
  });

  it("says where the questions went when the interview session wrote them outside its working directory", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      if (ctx.prompt.includes("Decide whether you need to ask them anything first")) {
        await ctx.writeSessionFile("questions.json", QUESTIONS);
        ctx.usage();
        return;
      }
      await writeSkill(ctx);
    };
    const h = cliHarness(project, { runtime: { script }, prompter: { interactive: true } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.asked()).toEqual([]);
    expect(h.stderr()).toContain(
      "warning: The interview session did not write questions.json, so nothing was asked. It wrote `questions.json` outside its working directory instead, where nothing is kept.",
    );
  });

  it("carries on when the interview session itself fails", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      if (ctx.prompt.includes("Decide whether you need to ask them anything first")) {
        throw new Error("the model service hiccuped");
      }
      await writeSkill(ctx);
    };
    const h = cliHarness(project, { runtime: { script }, prompter: { interactive: true } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.stderr()).toContain("warning: The interview session failed, so nothing was asked");
    expect(h.stdout()).toContain("Created");
  });

  it("shows the interview the context files too, so it need not ask what they already say", async () => {
    const project = await makeProject(temp);
    await writeTree(project.root, { "notes.txt": "Reviews always go to review.md.\n" });
    const h = cliHarness(project, {
      runtime: { script: interviewScript(JSON.stringify({ questions: [] })) },
    });

    const code = await main(createArgs(project, ["--interview", "--context", "notes.txt"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const interviewPrompt = h.fake()?.ports[1]?.prompts[0] ?? "";
    expect(interviewPrompt).toContain("Decide whether you need to ask them anything first");
    expect(interviewPrompt).toContain("Reviews always go to review.md.");
  });

  it("asks only when a person is at the keyboard, unless a flag says otherwise", async () => {
    const sessionsFor = async (
      extra: string[],
      prompter?: { interactive: boolean },
    ): Promise<number> => {
      const project = await makeProject(temp);
      const h = cliHarness(project, {
        runtime: { script: interviewScript(JSON.stringify({ questions: [] })) },
        ...(prompter ? { prompter } : {}),
      });
      const code = await main(createArgs(project, ["--json", ...extra]), h.ctx);
      expect(code, h.stderr()).toBe(ExitCode.Ok);
      return JSON.parse(h.stdout()).usage.sessions;
    };

    expect(await sessionsFor([], { interactive: false })).toBe(1);
    expect(await sessionsFor([], { interactive: true })).toBe(2);
    expect(await sessionsFor(["--no-interview"], { interactive: true })).toBe(1);
    expect(await sessionsFor(["--interview"], { interactive: false })).toBe(2);
    // With no way to ask at all, an interview still runs but every question is assumed.
    expect(await sessionsFor(["--interview"])).toBe(2);
  });

  it("does not start the draft when the command is cancelled at a question", async () => {
    const project = await makeProject(temp);
    const controller = new AbortController();
    const h = cliHarness(project, {
      runtime: { script: interviewScript(QUESTIONS) },
      signal: controller.signal,
      prompter: { interactive: true, onAsk: () => controller.abort() },
    });

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Incomplete);
    expect(h.stderr()).toContain("Cancelled before the next session started.");
    // The probe and the interview ran; the draft never did.
    expect((h.fake()?.ports ?? []).map((port) => port.prompts.length)).toEqual([0, 1]);
    expect(await listDir(path.join(project.root, "skills"))).toEqual(["demo-skill"]);
    expect(await listDir(project.sandboxRoot)).toEqual([]);
  });
});

describe("skillforge create: cleanup that did not finish", () => {
  const stuckRuntime = {
    stopThrows: new Error("EPERM: stop"),
    forceStopError: new Error("EPERM: cannot terminate"),
  };

  it("warns about a runtime that would not stop, for the check and for the session, and still succeeds", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: writeSkill, ...stuckRuntime } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const warnings = warningLines(h.stderr());
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("the runtime check before the run");
    expect(warnings[1]).toContain("the draft session");
    for (const line of warnings) expect(line).toContain("may still be running");
    expect(await readFile(path.join(project.root, "skills", NAME, "SKILL.md"), "utf8")).toBe(SKILL);
  });

  it("puts them in the JSON result as well, and keeps stdout to that document", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: writeSkill, ...stuckRuntime } });

    const code = await main(createArgs(project, ["--json"]), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    const { warnings } = JSON.parse(h.stdout());
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) expect(warning).toContain("may still be running");
  });

  it("names a workspace that could not be removed by its real path, on the screen and nowhere else", async () => {
    const project = await makeProject(temp);
    const locked = failRemovalUnder(await canonicalize(project.sandboxRoot));
    try {
      const h = cliHarness(project, { runtime: { script: writeSkill } });

      const code = await main(createArgs(project), h.ctx);

      expect(code, h.stderr()).toBe(ExitCode.Ok);
      const folders = locked.attempts;
      const warnings = warningLines(h.stderr());
      expect(folders).toHaveLength(2);
      expect(warnings).toHaveLength(2);
      for (const [index, line] of warnings.entries()) {
        expect(line).toContain(String(folders[index]));
        expect(line).toContain("could not be removed");
      }
      const record = await recordDir(project);
      for (const file of await walk(record)) {
        const text = await readFile(path.join(record, ...file.split("/")), "utf8");
        for (const folder of folders) {
          expect(text, file).not.toContain(folder);
          expect(text, file).not.toContain(JSON.stringify(folder).slice(1, -1));
        }
      }
    } finally {
      locked.restore();
    }
  });

  it("says so as well when no attempt produced a skill", async () => {
    const project = await makeProject(temp);
    const script: FakeScript = async (ctx) => {
      ctx.usage();
    };
    const h = cliHarness(project, { runtime: { script, ...stuckRuntime } });

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Invalid);
    const warnings = warningLines(h.stderr());
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toContain("the runtime check before the run");
    expect(warnings[1]).toContain("the draft session");
    expect(warnings[2]).toContain("the repair session");
    expect(warnings[3]).toContain("the repair session");
  });

  it("says so as well when the command is cancelled", async () => {
    const project = await makeProject(temp);
    const controller = new AbortController();
    const h = cliHarness(project, {
      runtime: { script: interviewScript(QUESTIONS), ...stuckRuntime },
      signal: controller.signal,
      prompter: { interactive: true, onAsk: () => controller.abort() },
    });

    const code = await main(createArgs(project), h.ctx);

    expect(code).toBe(ExitCode.Incomplete);
    const warnings = warningLines(h.stderr());
    const leftovers = warnings.filter((line) => line.startsWith("warning: Leftover from"));
    expect(leftovers, h.stderr()).toHaveLength(2);
    expect(leftovers[0]).toContain("the runtime check before the run");
    expect(leftovers[1]).toContain("the interview session");
    // The interview's own warning is told as well, though the command did not finish.
    expect(warnings.filter((line) => line.includes("The input ended"))).toHaveLength(1);
  });

  it("stays quiet when everything was cleaned up", async () => {
    const project = await makeProject(temp);
    const h = cliHarness(project, { runtime: { script: writeSkill } });

    const code = await main(createArgs(project), h.ctx);

    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(warningLines(h.stderr())).toEqual([]);
  });
});

describe("skillforge create: help and registration", () => {
  it("prints its help, and appears in the command list", async () => {
    const project = await makeProject(temp);
    const first = cliHarness(project);
    expect(await main(["create", "--help"], first.ctx)).toBe(ExitCode.Ok);
    expect(first.stdout()).toBe(CREATE_HELP);

    const second = cliHarness(project);
    expect(await main(["--help"], second.ctx)).toBe(ExitCode.Ok);
    expect(second.stdout()).toMatch(/^ {2}create +Write a new skill/m);
  });
});
