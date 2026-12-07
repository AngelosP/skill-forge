import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.ts";
import { readPackage } from "../../src/publish/package.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { readZip } from "../../src/utils/zip.ts";
import { cliHarness } from "../support/cli.ts";
import { listDir, makeProject, type Project } from "../support/project.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());

async function cli(project: Project, args: string[]) {
  const harness = cliHarness(project);
  const code = await main(args, harness.ctx);
  return { code, out: harness.stdout(), err: harness.stderr(), loads: harness.loads() };
}

const EXAMPLES_WARNING =
  "evals/examples.json holds your labelled examples. They are private by default; including this file will share them.";

function packagesOf(project: Project): string {
  return path.join(project.root, ".skillforge", "packages");
}

/** The demo skill with a reference, a secret and clutter beside its evals/ folder. */
async function richProject(): Promise<Project> {
  const project = await makeProject(temp);
  await writeTree(project.skillDir, {
    "references/guide.md": "# Guide\n",
    ".env": "TOKEN=do-not-ship\n",
    "scripts/__pycache__/tool.cpython-312.pyc": "bytecode",
  });
  return project;
}

describe("skillforge package", () => {
  it("packs the skill without its tests or secrets, with a manifest and a checksum", async () => {
    const project = await richProject();

    const { code, out, err, loads } = await cli(project, ["package", "skills/demo-skill"]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(loads).toBe(0);
    const names = await listDir(packagesOf(project));
    expect(names).toHaveLength(2);
    const zipName = names.find((name) => name.endsWith(".zip")) ?? "";
    expect(zipName).toMatch(/^demo-skill-[0-9a-f]{8}\.zip$/u);
    const bytes = await readFile(path.join(packagesOf(project), zipName));
    const sha = sha256Hex(bytes);
    expect(zipName).toBe(`demo-skill-${sha.slice(0, 8)}.zip`);
    expect(await readFile(path.join(packagesOf(project), `${zipName}.sha256`), "utf8")).toBe(
      `${sha}  ${zipName}\n`,
    );

    const opened = readPackage(bytes);
    expect(opened.files.map((file) => file.path)).toEqual(["SKILL.md", "references/guide.md"]);
    expect(opened.manifest?.leftOut).toEqual([
      { path: ".env", kind: "file", reason: "secret" },
      { path: "evals", kind: "folder", reason: "evals" },
      { path: "scripts/__pycache__", kind: "folder", reason: "clutter" },
    ]);
    expect(opened.manifest?.validation).toEqual({ ok: true, errors: 0, warnings: 0 });
    expect(opened.manifest?.tool).toEqual({ name: "skillforge", version: "9.9.9-test" });
    expect(bytes.includes(Buffer.from("do-not-ship"))).toBe(false);

    expect(out).toContain('"demo-skill" is a valid skill');
    expect(out).toContain("Packaged 2 files");
    expect(out).toMatch(/\.env\s+may hold a secret/u);
    expect(out).toMatch(/evals\/\s+the skill's tests/u);
    expect(out).toContain(sha);
    expect(out).toContain("skillforge install");
  });

  it("makes the same file again, and says it was already there", async () => {
    const project = await richProject();
    expect((await cli(project, ["package", "skills/demo-skill"])).code).toBe(ExitCode.Ok);
    const before = await listDir(packagesOf(project));

    const again = await cli(project, ["package", "skills/demo-skill", "--json"]);

    expect(again.code, again.err).toBe(ExitCode.Ok);
    expect(await listDir(packagesOf(project))).toEqual(before);
    expect(JSON.parse(again.out)).toMatchObject({
      command: "package",
      reused: true,
      dryRun: false,
      format: "zip",
    });
  });

  it("--include keeps the examples and warns in JSON when packaging them", async () => {
    const project = await richProject();
    await writeTree(project.skillDir, { "evals/examples.json": "{}\n" });

    const { code, out, err } = await cli(project, [
      "package",
      "skills/demo-skill",
      "--include",
      "evals",
      "--json",
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    const result = JSON.parse(out);
    expect(err).toBe("");
    expect(result.warnings).toEqual([EXAMPLES_WARNING]);
    const opened = readPackage(await readFile(result.file));
    expect(opened.files.map((file) => file.path)).toEqual([
      "SKILL.md",
      "evals/evals.json",
      "evals/examples.json",
      "evals/fixtures/data/data.csv",
      "references/guide.md",
    ]);
    expect(result.leftOut.map((entry: { path: string }) => entry.path)).toEqual([
      ".env",
      "scripts/__pycache__",
    ]);
  });

  it("refuses an --include that keeps nothing, and writes nothing", async () => {
    const project = await richProject();

    const { code, err } = await cli(project, [
      "package",
      "skills/demo-skill",
      "--include",
      "references/missing.md",
    ]);

    expect(code).toBe(ExitCode.Usage);
    expect(err).toContain("references/missing.md");
    expect(await listDir(packagesOf(project))).toEqual([]);
  });

  it("refuses an invalid skill unless --allow-invalid, and records the result", async () => {
    const project = await makeProject(temp);
    await writeFile(
      path.join(project.skillDir, "SKILL.md"),
      "---\nname: demo-skill\n---\nNo description.\n",
    );

    const refused = await cli(project, ["package", "skills/demo-skill"]);
    expect(refused.code).toBe(ExitCode.Invalid);
    expect(refused.out).toContain("NOT a valid skill");
    expect(refused.out).toContain("--allow-invalid");
    expect(await listDir(packagesOf(project))).toEqual([]);

    const allowed = await cli(project, [
      "package",
      "skills/demo-skill",
      "--allow-invalid",
      "--json",
    ]);
    expect(allowed.code, allowed.err).toBe(ExitCode.Ok);
    const result = JSON.parse(allowed.out);
    expect(readPackage(await readFile(result.file)).manifest?.validation.ok).toBe(false);
  });

  it("--dry-run leaves out examples by default and warns on stderr when included", async () => {
    const project = await richProject();
    await writeTree(project.skillDir, { "evals/examples.json": "{}\n" });

    const { code, out, err } = await cli(project, [
      "package",
      "skills/demo-skill",
      "--dry-run",
      "--json",
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    const result = JSON.parse(out);
    expect(result).toMatchObject({ dryRun: true, reused: false, name: "demo-skill" });
    expect(result).not.toHaveProperty("warnings");
    expect(err).toBe("");
    expect(result.file).toMatch(/demo-skill-[0-9a-f]{8}\.zip$/u);
    expect(result.files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "references/guide.md",
    ]);
    expect(await listDir(path.join(project.root, ".skillforge"))).toEqual([]);

    const defaultText = await cli(project, ["package", "skills/demo-skill", "--dry-run"]);
    expect(defaultText.code, defaultText.err).toBe(ExitCode.Ok);
    expect(defaultText.err).toBe("");
    expect(defaultText.out).toContain("dry run: nothing was written");
    expect(defaultText.out).toContain("Would write");
    expect(defaultText.out).toMatch(/evals\/\s+the skill's tests: suites, fixtures and logs/u);
    expect(defaultText.out).not.toContain("evals/examples.json");

    const text = await cli(project, [
      "package",
      "skills/demo-skill",
      "--dry-run",
      "--include",
      "evals",
    ]);
    expect(text.code, text.err).toBe(ExitCode.Ok);
    expect(text.err).toBe(`warning: ${EXAMPLES_WARNING}\n`);
    expect(text.out).toContain("dry run: nothing was written");
    expect(text.out).toContain("evals/examples.json");
    expect(text.out).not.toContain(EXAMPLES_WARNING);
    expect(text.out).toContain("Would write");
    expect(await listDir(path.join(project.root, ".skillforge"))).toEqual([]);
  });

  it("warns for a case-variant examples path", async () => {
    const project = await makeProject(temp, { suiteOutsideSkill: true });
    await writeTree(project.skillDir, { "Evals/Examples.json": "{}\n" });

    const { code, out, err } = await cli(project, [
      "package",
      "skills/demo-skill",
      "--dry-run",
      "--include",
      "evals",
      "--json",
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    const result = JSON.parse(out);
    expect(result.files).toContainEqual(expect.objectContaining({ path: "Evals/Examples.json" }));
    expect(result.warnings).toEqual([EXAMPLES_WARNING]);
  });

  it("--format skill writes the folder only, as a .skill file, to --out", async () => {
    const project = await richProject();
    const out = path.join(project.root, "dist");

    const result = await cli(project, [
      "package",
      "skills/demo-skill",
      "--format",
      "skill",
      "--out",
      "dist",
      "--json",
    ]);

    expect(result.code, result.err).toBe(ExitCode.Ok);
    const file = JSON.parse(result.out).file as string;
    expect(path.dirname(file)).toBe(out);
    expect(file).toMatch(/demo-skill-[0-9a-f]{8}\.skill$/u);
    expect(readZip(await readFile(file)).map((entry) => entry.path)).toEqual([
      "demo-skill/SKILL.md",
      "demo-skill/references/guide.md",
    ]);
  });

  it("refuses a link inside the skill, and writes nothing", async () => {
    const project = await makeProject(temp);
    const outside = path.join(project.root, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "private.txt"), "private");
    if (!(await tryLinkDir(outside, path.join(project.skillDir, "references")))) return;

    const { code, err } = await cli(project, ["package", "skills/demo-skill"]);

    expect(code).toBe(ExitCode.Refused);
    expect(err).toMatch(/references/u);
    expect(await listDir(packagesOf(project))).toEqual([]);
  });

  it("refuses bad arguments with a usage error", async () => {
    const project = await makeProject(temp);
    const cases: string[][] = [
      ["package"],
      ["package", "skills/demo-skill", "skills/other"],
      ["package", "skills/demo-skill/SKILL.md"],
      ["package", "skills/demo-skill", "--format", "tar"],
      ["package", "skills/demo-skill", "--out", "skills/demo-skill/dist"],
      ["package", "skills/demo-skill", "--include", "../elsewhere"],
    ];
    for (const args of cases) {
      const { code, err } = await cli(project, args);
      expect([args.join(" "), code]).toEqual([args.join(" "), ExitCode.Usage]);
      expect(err).toMatch(/\S/u);
    }
    expect(await listDir(project.skillDir)).toEqual(["SKILL.md", "evals"]);
    expect(await listDir(path.join(project.root, ".skillforge"))).toEqual([]);
  });
});
