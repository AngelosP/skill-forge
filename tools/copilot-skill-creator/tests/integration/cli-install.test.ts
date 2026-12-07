import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.ts";
import { listSnapshots } from "../../src/skills/snapshots.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { encodeZip, readZip, writeZip } from "../../src/utils/zip.ts";
import { cliHarness } from "../support/cli.ts";
import { listDir, makeProject, type Project } from "../support/project.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());

async function cli(project: Project, args: string[], cwd?: string) {
  const harness = cliHarness(project, cwd ? { cwd } : {});
  const code = await main(args, harness.ctx);
  return { code, out: harness.stdout(), err: harness.stderr(), loads: harness.loads() };
}

function installedIn(project: Project): string {
  return path.join(project.root, ".github", "skills", "demo-skill");
}

async function packageOf(project: Project): Promise<string> {
  const { code, out, err } = await cli(project, ["package", "skills/demo-skill", "--json"]);
  expect(code, err).toBe(ExitCode.Ok);
  return JSON.parse(out).file as string;
}

async function editBody(dir: string): Promise<void> {
  const file = path.join(dir, "SKILL.md");
  await writeFile(file, (await readFile(file, "utf8")).replace("# Demo", "# Demo, improved"));
}

const SKILL_MD = "---\nname: demo-skill\ndescription: Use when testing installs.\n---\n# Demo\n";

const EXAMPLES_WARNING =
  "evals/examples.json holds your labelled examples. They are private by default; including this file will share them.";

describe("skillforge install", () => {
  it("previews by default: shows the destination and the files, and writes nothing", async () => {
    const project = await makeProject(temp);

    const { code, out, err, loads } = await cli(project, ["install", "skills/demo-skill"]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(loads).toBe(0);
    expect(out).toContain("preview: nothing was written");
    expect(out).toContain(installedIn(project));
    expect(out).toContain("SKILL.md");
    expect(out).toMatch(/evals\/\s+the skill's tests/u);
    expect(out).toContain("--apply");
    expect(await listDir(path.join(project.root, ".github"))).toEqual([]);

    const dryRun = await cli(project, ["install", "skills/demo-skill", "--dry-run"]);
    expect(dryRun.code, dryRun.err).toBe(ExitCode.Ok);
    expect(dryRun.out).toContain("preview: nothing was written");
    expect(await listDir(path.join(project.root, ".github"))).toEqual([]);
  });

  it("--apply installs the folder without its tests, and a second run has nothing to do", async () => {
    const project = await makeProject(temp);
    await writeTree(project.skillDir, { "references/guide.md": "# Guide\n" });

    const first = await cli(project, ["install", "skills/demo-skill", "--apply"]);

    expect(first.code, first.err).toBe(ExitCode.Ok);
    expect(await listDir(installedIn(project))).toEqual(["SKILL.md", "references"]);
    expect(first.out).toContain("Installed");
    expect(first.out).toContain("new chat");

    const second = await cli(project, ["install", "skills/demo-skill", "--apply", "--json"]);
    expect(second.code, second.err).toBe(ExitCode.Ok);
    expect(JSON.parse(second.out)).toMatchObject({
      command: "install",
      state: "identical",
      applied: false,
    });
  });

  it("warns on stderr when a dry run would install labelled examples from a folder", async () => {
    const project = await makeProject(temp);
    await writeTree(project.skillDir, { "evals/examples.json": "{}\n" });

    const { code, out, err } = await cli(project, [
      "install",
      "skills/demo-skill",
      "--dry-run",
      "--include",
      "evals",
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(err).toBe(`warning: ${EXAMPLES_WARNING}\n`);
    expect(out).toContain("evals/examples.json");
    expect(out).not.toContain(EXAMPLES_WARNING);
    expect(await listDir(path.join(project.root, ".github"))).toEqual([]);
  });

  it("leaves archive examples out by default, and warns in JSON when included regardless of case", async () => {
    const project = await makeProject(temp);
    const archive = path.join(project.root, "demo-skill.skill");
    const archivedPath = "Evals/Examples.JSON";
    await writeFile(
      archive,
      writeZip([
        { path: "demo-skill/SKILL.md", data: Buffer.from(SKILL_MD) },
        { path: `demo-skill/${archivedPath}`, data: Buffer.from("{}\n") },
      ]),
    );

    const preview = await cli(project, ["install", archive, "--dry-run", "--json"]);
    expect(preview.code, preview.err).toBe(ExitCode.Ok);
    expect(preview.err).toBe("");
    const result = JSON.parse(preview.out);
    expect(result.files).toEqual([expect.objectContaining({ path: "SKILL.md" })]);
    expect(result).not.toHaveProperty("warnings");

    const applied = await cli(project, [
      "install",
      archive,
      "--apply",
      "--include",
      "evals",
      "--json",
    ]);
    expect(applied.code, applied.err).toBe(ExitCode.Ok);
    expect(applied.err).toBe("");
    expect(JSON.parse(applied.out)).toMatchObject({ applied: true, warnings: [EXAMPLES_WARNING] });
    expect(
      await readFile(path.join(installedIn(project), ...archivedPath.split("/")), "utf8"),
    ).toBe("{}\n");
  });

  it("installs a package after checking it against its manifest", async () => {
    const project = await makeProject(temp);
    const file = await packageOf(project);

    const { code, out, err } = await cli(project, ["install", file, "--apply", "--json"]);

    expect(code, err).toBe(ExitCode.Ok);
    const result = JSON.parse(out);
    expect(result).toMatchObject({
      sourceKind: "package",
      manifest: true,
      state: "new",
      applied: true,
    });
    expect((await hashTree(installedIn(project))).sha256).toBe(result.treeSha256);
    expect(await listDir(installedIn(project))).toEqual(["SKILL.md"]);
  });

  it("refuses a package that was changed after it was made, and writes nothing", async () => {
    const project = await makeProject(temp);
    const file = await packageOf(project);
    const entries = readZip(await readFile(file)).map((entry) => ({
      path: entry.path,
      data: entry.path.endsWith("SKILL.md") ? Buffer.from(SKILL_MD) : entry.data,
    }));
    await writeFile(file, writeZip(entries));

    const { code, err } = await cli(project, ["install", file, "--apply"]);

    expect(code).toBe(ExitCode.Invalid);
    expect(err).toContain("does not match the manifest");
    expect(await listDir(path.join(project.root, ".github"))).toEqual([]);
  });

  it("installs a .skill made elsewhere, leaving out its secrets", async () => {
    const project = await makeProject(temp);
    const archive = path.join(project.root, "demo-skill.skill");
    await writeFile(
      archive,
      writeZip([
        { path: "demo-skill/SKILL.md", data: Buffer.from(SKILL_MD) },
        { path: "demo-skill/.env", data: Buffer.from("TOKEN=secret") },
        { path: "__MACOSX/demo-skill/._SKILL.md", data: Buffer.from("x") },
      ]),
    );

    const { code, out, err } = await cli(project, ["install", archive, "--apply"]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(await listDir(installedIn(project))).toEqual(["SKILL.md"]);
    expect(out).toMatch(/\.env\s+may hold a secret/u);
    expect(out).toContain("__MACOSX/demo-skill/._SKILL.md");
  });

  it("refuses an archive with a link in it", async () => {
    const project = await makeProject(temp);
    const archive = path.join(project.root, "linked.zip");
    await writeFile(
      archive,
      encodeZip([
        { name: "demo-skill/SKILL.md", data: Buffer.from(SKILL_MD) },
        {
          name: "demo-skill/references",
          data: Buffer.from("C:/Users"),
          externalAttributes: (0o120777 << 16) >>> 0,
        },
      ]),
    );

    const { code, err } = await cli(project, ["install", archive, "--apply"]);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toContain("demo-skill/references");
    expect(await listDir(path.join(project.root, ".github"))).toEqual([]);
  });

  it("never overwrites silently: shows the diff, refuses --apply alone, and --replace archives first", async () => {
    const project = await makeProject(temp);
    expect((await cli(project, ["install", "skills/demo-skill", "--apply"])).code).toBe(
      ExitCode.Ok,
    );
    const original = (await hashTree(installedIn(project))).sha256;
    await editBody(project.skillDir);

    const preview = await cli(project, ["install", "skills/demo-skill"]);
    expect(preview.code, preview.err).toBe(ExitCode.Ok);
    expect(preview.out).toContain("+# Demo, improved");
    expect(preview.out).toContain("--apply --replace");

    const refused = await cli(project, ["install", "skills/demo-skill", "--apply"]);
    expect(refused.code).toBe(ExitCode.Refused);
    expect(refused.out).toContain("--replace");
    expect((await hashTree(installedIn(project))).sha256).toBe(original);

    const replaced = await cli(project, [
      "install",
      "skills/demo-skill",
      "--apply",
      "--replace",
      "--json",
    ]);
    expect(replaced.code, replaced.err).toBe(ExitCode.Ok);
    const result = JSON.parse(replaced.out);
    expect(result).toMatchObject({ state: "different", applied: true, replaced: true });
    expect(await readFile(path.join(installedIn(project), "SKILL.md"), "utf8")).toContain(
      "# Demo, improved",
    );
    const { snapshots } = await listSnapshots(path.join(project.root, ".skillforge", "snapshots"));
    expect(snapshots.map((s) => [s.manifest.reason, s.manifest.treeSha256])).toEqual([
      ["before-install", original],
    ]);

    expect(result.undo).toContain("skillforge apply");
    const restored = await cli(project, [
      "apply",
      result.snapshot.skillDir,
      "--to",
      installedIn(project),
      "--apply",
    ]);
    expect(restored.code, restored.err).toBe(ExitCode.Ok);
    expect((await hashTree(installedIn(project))).sha256).toBe(original);
  });

  it("refuses to install over a folder that is not a skill, even with --replace", async () => {
    const project = await makeProject(temp);
    await writeTree(installedIn(project), { "notes.txt": "mine" });

    const { code, out, err } = await cli(project, [
      "install",
      "skills/demo-skill",
      "--apply",
      "--replace",
    ]);

    expect(code).toBe(ExitCode.Refused);
    expect(`${out}${err}`).toContain("no SKILL.md");
    expect(await listDir(installedIn(project))).toEqual(["notes.txt"]);
  });

  it("--scope personal installs under ~/.copilot/skills, and --target anywhere", async () => {
    const project = await makeProject(temp);

    const personal = await cli(project, [
      "install",
      "skills/demo-skill",
      "--scope",
      "personal",
      "--apply",
    ]);
    expect(personal.code, personal.err).toBe(ExitCode.Ok);
    expect(await listDir(path.join(project.home, ".copilot", "skills", "demo-skill"))).toEqual([
      "SKILL.md",
    ]);

    const target = await cli(project, [
      "install",
      "skills/demo-skill",
      "--target",
      "shared",
      "--apply",
    ]);
    expect(target.code, target.err).toBe(ExitCode.Ok);
    expect(await listDir(path.join(project.root, "shared", "demo-skill"))).toEqual(["SKILL.md"]);
  });

  it("finds the project from the nearest folder with .git", async () => {
    const project = await makeProject(temp);
    await mkdir(path.join(project.root, ".git"));
    const deep = path.join(project.root, "src", "deep");
    await mkdir(deep, { recursive: true });

    const { code, err } = await cli(
      project,
      ["install", path.join(project.skillDir), "--apply"],
      deep,
    );

    expect(code, err).toBe(ExitCode.Ok);
    expect(await listDir(installedIn(project))).toEqual(["SKILL.md"]);
  });

  it("warns about a skill of the same name installed elsewhere", async () => {
    const project = await makeProject(temp);
    await writeTree(path.join(project.home, ".copilot", "skills", "demo-skill"), {
      "SKILL.md": SKILL_MD,
    });

    const { code, out, err } = await cli(project, ["install", "skills/demo-skill"]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(out).toContain("NAME_COLLISION");
    expect(out).toContain(path.join(project.home, ".copilot", "skills", "demo-skill"));
  });

  it("refuses bad arguments with a usage error and writes nothing", async () => {
    const project = await makeProject(temp);
    const cases: string[][] = [
      ["install"],
      ["install", "skills/demo-skill", "--scope", "global"],
      ["install", "skills/demo-skill", "--scope", "personal", "--target", "x"],
      ["install", "skills/demo-skill", "--scope", "personal", "--project", "."],
      ["install", "skills/demo-skill", "--target", "skills"],
      ["install", "skills/demo-skill", "--include", "nothing-left-out"],
      ["install", "skills/demo-skill", "--dry-run", "--apply"],
    ];
    for (const args of cases) {
      const { code, err } = await cli(project, args);
      expect([args.join(" "), code]).toEqual([args.join(" "), ExitCode.Usage]);
      expect(err).toMatch(/\S/u);
    }
    expect(await listDir(path.join(project.root, ".github"))).toEqual([]);
  });
});
