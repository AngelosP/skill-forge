import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { main } from "../../src/cli/main.ts";
import { shellPath } from "../../src/cli/options.ts";
import * as skillRepository from "../../src/skills/repository.ts";
import { createSnapshot, listSnapshots } from "../../src/skills/snapshots.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { copyTreeSafe, hashTree } from "../../src/utils/fs-safe.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import { cliHarness } from "../support/cli.ts";
import { makeProject, type Project } from "../support/project.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());

async function cli(project: Project, args: string[]) {
  const harness = cliHarness(project);
  const code = await main(args, harness.ctx);
  return { code, out: harness.stdout(), err: harness.stderr(), loads: harness.loads() };
}

function storeOf(project: Project): string {
  return path.join(project.root, ".skillforge", "snapshots");
}

async function treeHash(dir: string): Promise<string> {
  return (await hashTree(dir)).sha256;
}

/** A copy of the project's skill at `<root>/<folder>/demo-skill`, changed as `change` says. */
async function candidateOf(
  project: Project,
  folder: string,
  change: (dir: string) => Promise<void> = async () => undefined,
): Promise<string> {
  const dir = path.join(project.root, folder, "demo-skill");
  await copyTreeSafe(project.skillDir, dir);
  await change(dir);
  return dir;
}

async function editBody(dir: string): Promise<void> {
  const file = path.join(dir, "SKILL.md");
  const text = await readFile(file, "utf8");
  await writeFile(file, text.replace("# Demo", "# Demo, improved"));
}

describe("skillforge import", () => {
  it("archives the source, makes a working copy, and leaves the source alone", async () => {
    const project = await makeProject(temp);
    const before = await treeHash(project.skillDir);

    const { code, out, err, loads } = await cli(project, [
      "import",
      "skills/demo-skill",
      "--out",
      "work/demo-skill",
      "--note",
      "from the team repo",
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(loads).toBe(0);
    expect(await treeHash(project.skillDir)).toBe(before);
    const work = path.join(project.root, "work", "demo-skill");
    expect(await treeHash(work)).toBe(before);
    const { snapshots } = await listSnapshots(storeOf(project));
    expect(
      snapshots.map((s) => [s.manifest.reason, s.manifest.note, s.manifest.treeSha256]),
    ).toEqual([["import", "from the team repo", before]]);
    expect(out).toContain('Imported "demo-skill"');
    expect(out).toContain(`(not changed)`);
    expect(out).toContain('[ok]   "demo-skill" is a valid skill');
    expect(out).toContain(
      `skillforge apply ${shellPath(work)} --to ${shellPath(project.skillDir)}`,
    );
  });

  it("makes the copy of an invalid skill, and says so with exit code 3", async () => {
    const project = await makeProject(temp);
    await writeFile(
      path.join(project.skillDir, "SKILL.md"),
      "---\nname: demo-skill\n---\nNo description.\n",
    );

    const { code, out } = await cli(project, [
      "import",
      "skills/demo-skill",
      "--out",
      "work/demo-skill",
      "--json",
    ]);

    expect(code).toBe(ExitCode.Invalid);
    const result = JSON.parse(out);
    expect(result).toMatchObject({ imported: true, exitCode: 3, validation: { ok: false } });
    expect(await readdir(path.join(project.root, "work", "demo-skill"))).toContain("SKILL.md");
  });

  it("refuses a bad --out or a source that is not a skill folder, and writes nothing", async () => {
    const project = await makeProject(temp);
    await writeTree(path.join(project.root, "full", "demo-skill"), { "x.txt": "x" });
    await writeTree(path.join(project.root, "plain", "notes"), { "README.md": "x" });

    const attempts: Array<[string[], number, RegExp]> = [
      [
        ["skills/demo-skill", "--out", "work/other-name"],
        ExitCode.Usage,
        /must be the skill's name, "demo-skill"/,
      ],
      [
        ["skills/demo-skill", "--out", "skills/demo-skill/demo-skill"],
        ExitCode.Usage,
        /inside the source/,
      ],
      [["skills/demo-skill", "--out", "full/demo-skill"], ExitCode.Refused, /not empty/],
      [["skills/demo-skill/SKILL.md", "--out", "work/SKILL.md"], ExitCode.Usage, /is a file/],
      [["plain/notes", "--out", "work/notes"], ExitCode.Invalid, /no SKILL\.md/],
      [["missing", "--out", "work/missing"], ExitCode.Invalid, /Not a folder/],
      [["skills/demo-skill"], ExitCode.Usage, /--out <folder> is required/],
      [
        ["skills/demo-skill", "--out", ".skillforge/snapshots/demo-skill"],
        ExitCode.Usage,
        /must not be inside each other/,
      ],
      [
        ["skills/demo-skill", "--out", "work/demo-skill", "--store", "work/demo-skill/snaps"],
        ExitCode.Usage,
        /must not be inside each other/,
      ],
    ];
    for (const [args, expected, message] of attempts) {
      const { code, err } = await cli(project, ["import", ...args]);
      expect(code, args.join(" ")).toBe(expected);
      expect(err, args.join(" ")).toMatch(message);
    }
    expect(await readdir(project.root)).not.toContain(".skillforge");
    expect(await readdir(project.root)).not.toContain("work");
  });

  it("--dry-run checks everything and writes nothing", async () => {
    const project = await makeProject(temp);

    const { code, out } = await cli(project, [
      "import",
      "skills/demo-skill",
      "--out",
      "work/demo-skill",
      "--dry-run",
    ]);

    expect(code).toBe(ExitCode.Ok);
    expect(out).toContain("dry run: nothing was written");
    expect(out).toMatch(/Validation\s+valid/);
    expect(await readdir(project.root)).not.toContain(".skillforge");
    expect(await readdir(project.root)).not.toContain("work");
  });
});

describe("skillforge snapshot", () => {
  it("archives once per version, lists the snapshots, and --verify finds a changed copy", async () => {
    const project = await makeProject(temp);

    const first = await cli(project, ["snapshot", "create", "skills/demo-skill", "--note", "v1"]);
    expect(first.code, first.err).toBe(ExitCode.Ok);
    expect(first.out).toMatch(/Archived "demo-skill" as \d{8}-\d{6}-[0-9a-f]{8}/);
    expect(first.out).toContain("Note: v1");

    const again = await cli(project, [
      "snapshot",
      "create",
      "skills/demo-skill",
      "--note",
      "v1 again",
    ]);
    expect(again.code).toBe(ExitCode.Ok);
    expect(again.out).toContain("Nothing changed since snapshot");
    expect(again.out).toContain("The --note was not kept");

    const listed = await cli(project, ["snapshot", "list", "--verify"]);
    expect(listed.code).toBe(ExitCode.Ok);
    expect(listed.out).toContain("demo-skill (1 snapshot)");
    expect(listed.out).toMatch(/manual {2}3 files {2}valid {2}"v1" {2}\[ok\] intact/);
    expect(listed.out).toContain("Every copy matches its manifest.");

    const { snapshots } = await listSnapshots(storeOf(project));
    await writeFile(path.join(snapshots[0]?.skillDir ?? "", "SKILL.md"), "changed\n");
    const verified = await cli(project, ["snapshot", "list", "demo-skill", "--verify", "--json"]);
    expect(verified.code).toBe(ExitCode.Invalid);
    const result = JSON.parse(verified.out);
    expect(result.ok).toBe(false);
    expect(result.snapshots[0].verified.ok).toBe(false);
    expect(result.snapshots[0].files).toBe(3);
  });

  it("lists nothing in an empty store, and refuses a path for a name", async () => {
    const project = await makeProject(temp);
    const empty = await cli(project, ["snapshot", "list", "--verify"]);
    expect(empty.code).toBe(ExitCode.Ok);
    expect(empty.out).toContain("No snapshots.");
    expect(empty.out).not.toContain("Every copy");
    const outside = await cli(project, ["snapshot", "list", ".."]);
    expect(outside.code).toBe(ExitCode.Usage);
    expect(outside.err).toContain("is not a skill name");
  });

  it("warns about an entry it cannot read, and --verify fails because of it", async () => {
    const project = await makeProject(temp);
    await writeTree(path.join(storeOf(project), "demo-skill", "20260101-000000-deadbeef"), {
      "snapshot.json": "{ not json",
    });
    const plain = await cli(project, ["snapshot", "list"]);
    expect(plain.code).toBe(ExitCode.Ok);
    expect(plain.out).toContain("Entries that could not be read");
    const verified = await cli(project, ["snapshot", "list", "--verify"]);
    expect(verified.code).toBe(ExitCode.Invalid);
    expect(verified.out).toContain(
      "0 copies no longer match their manifest; 1 entry could not be read.",
    );
  });

  it("refuses a store inside the skill", async () => {
    const project = await makeProject(temp);
    const { code } = await cli(project, [
      "snapshot",
      "create",
      "skills/demo-skill",
      "--store",
      "skills/demo-skill/.snapshots",
    ]);
    expect(code).toBe(ExitCode.Refused);
  });
});

describe.each(["eval run", "trigger test"])("snapshot baselines for %s", (name) => {
  const command = [...name.split(" "), "skills/demo-skill"];
  const archive = (project: Project) =>
    createSnapshot(project.skillDir, {
      store: path.join(project.root, "archive"),
      reason: "manual",
      toolVersion: "1",
    });

  it("plans against either path to a snapshot from a custom store", async () => {
    const project = await makeProject(temp);
    const made = await archive(project);
    await editBody(project.skillDir);
    const folder = `.${path.sep}${path.relative(project.root, made.dir)}${path.sep}`;
    const copy = `${folder}demo-skill${path.sep}`;
    const args = [...command, "--dry-run", "--repeats", "1"];

    const text = await cli(project, [...args, "--baseline", folder]);
    expect(text.code, text.err).toBe(ExitCode.Ok);
    expect(text.out).toContain(`demo-skill  (${folder}; snapshot ${made.manifest.id})\n`);
    expect(text.out).toMatch(/arms\s+New version, Previous version\n/);
    expect(text.loads).toBe(0);

    const json = await cli(project, [...args, "--baseline", copy, "--json"]);
    expect(json.code, json.err).toBe(ExitCode.Ok);
    expect(JSON.parse(json.out)).toMatchObject({
      baseline: {
        name: "demo-skill",
        dir: await canonicalize(made.skillDir),
        storeSnapshotId: made.manifest.id,
      },
      arms: ["with_skill", "previous_skill"],
      armLabels: { with_skill: "New version", previous_skill: "Previous version" },
      trials: name === "trigger test" ? 4 : 2,
    });
    expect(json.loads).toBe(0);
  });

  it("refuses a changed snapshot before showing a plan", async () => {
    const project = await makeProject(temp);
    const made = await archive(project);
    await editBody(project.skillDir);
    await writeFile(path.join(made.skillDir, "evals", "evals.json"), "tampered\n");
    const folder = path.relative(project.root, made.skillDir);

    const { code, out, err, loads } = await cli(project, [
      ...command,
      "--baseline",
      folder,
      "--dry-run",
    ]);

    expect(code, err).toBe(ExitCode.Invalid);
    expect(err).toContain(`--baseline ${folder}: Snapshot at ${made.skillDir} is damaged:`);
    expect(err).toContain("does not match its manifest");
    expect(out).toBe("");
    expect(loads).toBe(0);
  });

  it("refuses a snapshot whose skill hash changes after verification", async () => {
    const project = await makeProject(temp);
    const made = await archive(project);
    await editBody(project.skillDir);
    const folder = path.relative(project.root, made.dir);
    const archiveDir = await canonicalize(made.skillDir);
    const loadSkill = skillRepository.loadSkill;
    const load = vi.spyOn(skillRepository, "loadSkill").mockImplementation(async (dir, options) => {
      const skill = await loadSkill(dir, options);
      // Let verification succeed, then simulate different offered files at load time.
      return skill.dir === archiveDir ? { ...skill, treeSha256: "0".repeat(64) } : skill;
    });

    try {
      const { code, out, err, loads } = await cli(project, [
        ...command,
        "--baseline",
        folder,
        "--dry-run",
      ]);

      expect(load).toHaveBeenCalledWith(made.skillDir);
      expect(code, err).toBe(ExitCode.Invalid);
      expect(err).toBe(
        `skillforge: --baseline ${shellPath(folder)}: The snapshot changed after it was verified; choose an intact snapshot or create a new one.\n`,
      );
      expect(out).toBe("");
      expect(loads).toBe(0);
    } finally {
      load.mockRestore();
    }
  });

  it("refuses a baseline path that does not name the snapshot's skill folder", async () => {
    const project = await makeProject(temp);
    const made = await archive(project);
    const wrongFolder = path.join(made.dir, "other-skill");
    const folder = path.relative(project.root, wrongFolder);

    const { code, out, err, loads } = await cli(project, [
      ...command,
      "--baseline",
      folder,
      "--dry-run",
    ]);

    expect(code, err).toBe(ExitCode.Invalid);
    expect(err).toBe(
      `skillforge: --baseline ${shellPath(folder)}: Snapshot at ${wrongFolder} is damaged: the archived skill folder is ${made.skillDir}\n`,
    );
    expect(out).toBe("");
    expect(loads).toBe(0);
  });

  it("refuses an intact baseline when only the candidate's evals/ changed", async () => {
    const project = await makeProject(temp);
    const made = await archive(project);
    await writeFile(path.join(project.fixtureDir, "data.csv"), "sku,qty\nX,42\n");
    expect(await treeHash(project.skillDir)).not.toBe(made.manifest.treeSha256);
    const folder = path.relative(project.root, made.dir);

    const { code, out, err, loads } = await cli(project, [
      ...command,
      "--baseline",
      folder,
      "--dry-run",
    ]);

    expect(code, err).toBe(ExitCode.Usage);
    expect(err).toContain(
      `--baseline ${folder}: The skill is identical to the candidate (ignoring evals/).`,
    );
    expect(out).toBe("");
    expect(loads).toBe(0);
  });
});

describe("skillforge diff", () => {
  it("prints the changed files and a unified diff; --stat and --json change the view", async () => {
    const project = await makeProject(temp);
    const after = await candidateOf(project, "cand", async (dir) => {
      await editBody(dir);
      await writeTree(dir, { "references/new.md": "new\n" });
    });

    const text = await cli(project, ["diff", "skills/demo-skill", after]);
    expect(text.code).toBe(ExitCode.Ok);
    expect(text.out).toContain("2 files changed: 1 added, 1 modified; 2 unchanged.");
    expect(text.out).toContain("  M SKILL.md  +1 -1\n  A references/new.md  +1\n");
    expect(text.out).toContain("-# Demo\n+# Demo, improved\n");

    const stat = await cli(project, ["diff", "skills/demo-skill", after, "--stat"]);
    expect(stat.out).not.toContain("+# Demo, improved");

    const json = JSON.parse(
      (await cli(project, ["diff", "skills/demo-skill", after, "--json"])).out,
    );
    expect(json.changes.map((c: { path: string }) => c.path)).toEqual([
      "SKILL.md",
      "references/new.md",
    ]);
    expect(json.changes[0].content.hunks[0].lines).toContain("+# Demo, improved");

    const same = await cli(project, ["diff", "skills/demo-skill", "skills/demo-skill"]);
    expect(same.out).toContain("No differences (3 files).");
  });

  it("exits 3 for a folder that does not exist", async () => {
    const project = await makeProject(temp);
    const { code } = await cli(project, ["diff", "skills/demo-skill", "nowhere/demo-skill"]);
    expect(code).toBe(ExitCode.Invalid);
  });
});

describe("skillforge apply", () => {
  it("only previews without --apply, and writes nothing", async () => {
    const project = await makeProject(temp);
    const before = await treeHash(project.skillDir);
    const candidate = await candidateOf(project, "cand", editBody);

    const { code, out, err } = await cli(project, [
      "apply",
      candidate,
      "--to",
      "skills/demo-skill",
    ]);

    expect(code, err).toBe(ExitCode.Ok);
    expect(out).toContain("preview: nothing was written");
    expect(out).toContain("--- a/SKILL.md\n+++ b/SKILL.md\n");
    expect(out).toMatch(/--to \S.* --apply\n/);
    expect(await treeHash(project.skillDir)).toBe(before);
    expect(await readdir(project.root)).not.toContain(".skillforge");
  });

  it("--apply archives the target, swaps the candidate in, and its undo command restores it", async () => {
    const project = await makeProject(temp);
    const original = await treeHash(project.skillDir);
    const candidate = await candidateOf(project, "cand", async (dir) => {
      await editBody(dir);
      await rm(path.join(dir, "evals", "fixtures"), { recursive: true });
      await writeTree(dir, { "references/new.md": "new\n" });
    });
    const wanted = await treeHash(candidate);

    const applied = await cli(project, [
      "apply",
      candidate,
      "--to",
      "skills/demo-skill",
      "--apply",
      "--json",
    ]);

    expect(applied.code, applied.err).toBe(ExitCode.Ok);
    const result = JSON.parse(applied.out);
    expect(result).toMatchObject({ applied: true, snapshot: { created: true } });
    expect(await treeHash(project.skillDir)).toBe(wanted);
    const { snapshots } = await listSnapshots(storeOf(project));
    expect(snapshots.map((s) => [s.manifest.reason, s.manifest.treeSha256])).toEqual([
      ["before-apply", original],
    ]);
    expect(result.undo).toContain("--apply");

    const undone = await cli(project, [
      "apply",
      result.snapshot.skillDir,
      "--to",
      project.skillDir,
      "--apply",
    ]);
    expect(undone.code, undone.err).toBe(ExitCode.Ok);
    expect(undone.out).toContain("verified");
    expect(await treeHash(project.skillDir)).toBe(original);
    const after = await listSnapshots(storeOf(project));
    expect(after.snapshots.map((s) => s.manifest.treeSha256)).toEqual([original, wanted]);
  });

  it("does nothing, and archives nothing, when the candidate is the same as the target", async () => {
    const project = await makeProject(temp);
    const candidate = await candidateOf(project, "cand");
    const { code, out } = await cli(project, [
      "apply",
      candidate,
      "--to",
      "skills/demo-skill",
      "--apply",
    ]);
    expect(code).toBe(ExitCode.Ok);
    expect(out).toContain("Nothing to apply");
    expect(await readdir(project.root)).not.toContain(".skillforge");
  });

  it("refuses an invalid candidate unless --allow-invalid is given", async () => {
    const project = await makeProject(temp);
    const candidate = await candidateOf(project, "cand", async (dir) => {
      await writeFile(path.join(dir, "SKILL.md"), "---\nname: demo-skill\n---\nNo description.\n");
    });
    const refused = await cli(project, [
      "apply",
      candidate,
      "--to",
      "skills/demo-skill",
      "--apply",
    ]);
    expect(refused.code).toBe(ExitCode.Invalid);
    expect(refused.out).toContain("Refusing to apply a candidate that is not a valid skill");
    const allowed = await cli(project, [
      "apply",
      candidate,
      "--to",
      "skills/demo-skill",
      "--allow-invalid",
    ]);
    expect(allowed.code).toBe(ExitCode.Ok);
    expect(allowed.out).toContain("--apply --allow-invalid");
  });

  it("refuses unsafe or mismatched folders and writes nothing", async () => {
    const project = await makeProject(temp);
    const before = await treeHash(project.skillDir);
    const candidate = await candidateOf(project, "cand", editBody);
    await writeTree(path.join(project.root, "plain", "demo-skill"), { "notes.md": "x" });
    await writeTree(path.join(project.root, "other", "other-skill"), { "SKILL.md": "x" });

    const attempts: Array<[string[], number, RegExp]> = [
      [[candidate, "--to", "plain/demo-skill"], ExitCode.Refused, /no SKILL\.md/],
      [[candidate, "--to", "other/other-skill"], ExitCode.Usage, /same name/],
      [[candidate, "--to", "missing/demo-skill"], ExitCode.Invalid, /no folder to replace/],
      [[candidate, "--to", candidate], ExitCode.Usage, /same folder/],
      [["skills/demo-skill", "--to", "skills"], ExitCode.Usage, /inside each other|same name/],
      [
        [candidate, "--to", "skills/demo-skill", "--store", "skills/demo-skill/.snap"],
        ExitCode.Refused,
        /store .* is inside/,
      ],
      [[candidate], ExitCode.Usage, /--to <skilldir> is required/],
    ];
    for (const [args, expected, message] of attempts) {
      // Every refusal comes before anything is compared, so a preview refuses as well.
      for (const mode of [["--apply"], []]) {
        const { code, err } = await cli(project, ["apply", ...args, ...mode]);
        expect(code, [...args, ...mode].join(" ")).toBe(expected);
        expect(err, [...args, ...mode].join(" ")).toMatch(message);
      }
    }
    expect(await treeHash(project.skillDir)).toBe(before);
    expect(await readdir(project.root)).not.toContain(".skillforge");
  });

  it("refuses to replace a snapshot, and to apply a snapshot that was changed", async () => {
    const project = await makeProject(temp);
    expect((await cli(project, ["snapshot", "create", "skills/demo-skill"])).code).toBe(
      ExitCode.Ok,
    );
    const [snapshot] = (await listSnapshots(storeOf(project))).snapshots;
    const copy = snapshot?.skillDir ?? "";
    const candidate = await candidateOf(project, "cand", editBody);

    const intoStore = await cli(project, ["apply", candidate, "--to", copy, "--apply"]);
    expect(intoStore.code).toBe(ExitCode.Refused);
    expect(intoStore.err).toContain("inside the snapshot store");

    await writeFile(path.join(copy, "SKILL.md"), "tampered\n");
    const tampered = await cli(project, ["apply", copy, "--to", "skills/demo-skill", "--apply"]);
    expect(tampered.code).toBe(ExitCode.Invalid);
    expect(tampered.err).toContain("does not match its manifest");
  });
});
