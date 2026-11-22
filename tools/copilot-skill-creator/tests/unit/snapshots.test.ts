import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { snapshotManifestSchema } from "../../src/schemas/snapshot.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import {
  createSnapshot,
  listSnapshots,
  resolveSkillVersion,
  snapshotOf,
  verifySnapshot,
} from "../../src/skills/snapshots.ts";
import { copyTreeSafe, hashTree } from "../../src/utils/fs-safe.ts";
import { makeProject } from "../support/project.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const AT = (seconds: number) => () => new Date(Date.UTC(2026, 0, 2, 3, 4, seconds));

async function setup() {
  const project = await makeProject(temp);
  const store = path.join(project.root, ".skillforge", "snapshots");
  return { project, store };
}

describe("createSnapshot", () => {
  it("archives every file, evals included, with a manifest, and leaves the source alone", async () => {
    const { project, store } = await setup();
    const before = await hashTree(project.skillDir);
    const made = await createSnapshot(project.skillDir, {
      store,
      reason: "manual",
      note: "first",
      toolVersion: "9.9.9",
      now: AT(5),
    });
    expect(made.created).toBe(true);
    const { manifest } = made;
    expect(manifest.id).toBe(`20260102-030405-${before.sha256.slice(0, 8)}`);
    expect(made.dir).toBe(path.join(store, "demo-skill", manifest.id));
    expect(made.skillDir).toBe(path.join(made.dir, "demo-skill"));
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      name: "demo-skill",
      createdAt: "2026-01-02T03:04:05.000Z",
      reason: "manual",
      note: "first",
      treeSha256: before.sha256,
      offeredSha256: project.skill.treeSha256,
      valid: true,
      tool: { name: "skillforge", version: "9.9.9" },
    });
    expect(manifest.files.map((file) => file.relativePath)).toEqual([
      "SKILL.md",
      "evals/evals.json",
      "evals/fixtures/data/data.csv",
    ]);
    expect(manifest.bytes).toBe(before.files.reduce((sum, file) => sum + file.bytes, 0));
    expect((await hashTree(made.skillDir)).sha256).toBe(before.sha256);
    expect((await hashTree(project.skillDir)).sha256).toBe(before.sha256);
    const written = JSON.parse(await readFile(path.join(made.dir, "snapshot.json"), "utf8"));
    expect(snapshotManifestSchema.parse(written)).toEqual(manifest);
    expect(await readdir(path.join(store, "demo-skill"))).toEqual([manifest.id]);
    expect((await readdir(made.dir)).toSorted()).toEqual(["demo-skill", "snapshot.json"]);
  });

  it("returns the existing snapshot when nothing changed, and makes a new one after a change", async () => {
    const { project, store } = await setup();
    const base = { store, reason: "manual" as const, toolVersion: "1" };
    const first = await createSnapshot(project.skillDir, { ...base, now: AT(1) });
    const again = await createSnapshot(project.skillDir, { ...base, now: AT(2) });
    expect(again.created).toBe(false);
    expect(again.manifest).toEqual(first.manifest);
    await writeTree(project.skillDir, { "references/extra.md": "more\n" });
    const changed = await createSnapshot(project.skillDir, { ...base, now: AT(3) });
    expect(changed.created).toBe(true);
    expect(changed.manifest.id).not.toBe(first.manifest.id);
    expect(changed.manifest.note).toBeNull();
  });

  it("does not reuse a snapshot whose copy no longer matches its manifest", async () => {
    const { project, store } = await setup();
    const base = { store, reason: "manual" as const, toolVersion: "1" };
    const first = await createSnapshot(project.skillDir, { ...base, now: AT(1) });
    await writeFile(path.join(first.skillDir, "SKILL.md"), "tampered\n");
    const second = await createSnapshot(project.skillDir, { ...base, now: AT(2) });
    expect(second.created).toBe(true);
    expect(second.manifest.id).not.toBe(first.manifest.id);
  });

  it("archives a skill that fails validation and records that it did", async () => {
    const root = await temp.make("invalid");
    const skillDir = path.join(root, "broken-skill");
    await writeTree(skillDir, { "SKILL.md": "---\nname: broken-skill\n---\nNo description.\n" });
    const made = await createSnapshot(skillDir, {
      store: path.join(root, "store"),
      reason: "import",
      toolVersion: "1",
    });
    expect(made.manifest.valid).toBe(false);
    expect(made.manifest.reason).toBe("import");
  });

  it("refuses a folder that is not a skill folder", async () => {
    const root = await temp.make("refuse");
    const store = path.join(root, "store");
    const options = { store, reason: "manual" as const, toolVersion: "1" };
    await writeTree(path.join(root, "no-skill-md"), { "README.md": "x\n" });
    await expect(createSnapshot(path.join(root, "no-skill-md"), options)).rejects.toMatchObject({
      code: "INVALID_SKILL",
    });
    await writeTree(path.join(root, "Bad Name"), { "SKILL.md": "x\n" });
    await expect(createSnapshot(path.join(root, "Bad Name"), options)).rejects.toMatchObject({
      code: "INVALID_SKILL",
    });
    await expect(createSnapshot(path.join(root, "missing"), options)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses a store inside the skill, and a skill inside the store", async () => {
    const { project, store } = await setup();
    const options = { reason: "manual" as const, toolVersion: "1" };
    await expect(
      createSnapshot(project.skillDir, { ...options, store: path.join(project.skillDir, "s") }),
    ).rejects.toMatchObject({ code: "POLICY_REFUSED" });
    const made = await createSnapshot(project.skillDir, { ...options, store });
    await expect(createSnapshot(made.skillDir, { ...options, store })).rejects.toMatchObject({
      code: "POLICY_REFUSED",
    });
  });

  it("refuses a link inside the skill", async () => {
    const { project, store } = await setup();
    const elsewhere = await temp.make("elsewhere");
    if (!(await tryLinkDir(elsewhere, path.join(project.skillDir, "linked")))) return;
    await expect(
      createSnapshot(project.skillDir, { store, reason: "manual", toolVersion: "1" }),
    ).rejects.toMatchObject({ code: "LINK_REFUSED" });
    expect(await readdir(path.join(store, "demo-skill")).catch(() => [])).toEqual([]);
  });

  it("leaves nothing behind when the final move fails", async () => {
    const { project, store } = await setup();
    const failing = async () => {
      throw Object.assign(new Error("disk said no"), { code: "EIO" });
    };
    await expect(
      createSnapshot(project.skillDir, {
        store,
        reason: "manual",
        toolVersion: "1",
        rename: failing,
      }),
    ).rejects.toThrow(/disk said no/);
    expect(await readdir(path.join(store, "demo-skill"))).toEqual([]);
  });
});

describe("listSnapshots", () => {
  it("lists snapshots oldest first, by skill, and reports entries it cannot read", async () => {
    const { project, store } = await setup();
    const base = { store, reason: "manual" as const, toolVersion: "1" };
    const first = await createSnapshot(project.skillDir, { ...base, now: AT(1) });
    await writeTree(project.skillDir, { "references/extra.md": "more\n" });
    const second = await createSnapshot(project.skillDir, { ...base, now: AT(2) });
    const other = path.join(project.root, "skills", "other-skill");
    await writeTree(other, {
      "SKILL.md": "---\nname: other-skill\ndescription: Use for other things.\n---\nBody.\n",
    });
    const third = await createSnapshot(other, { ...base, now: AT(3) });

    await writeTree(path.join(store, "demo-skill", "20260101-000000-deadbeef"), {
      "snapshot.json": "{ not json",
    });
    await writeTree(path.join(store, "demo-skill", "20260101-000001-deadbeef"), {
      "snapshot.json": JSON.stringify({ ...first.manifest, id: "20260101-000009-deadbeef" }),
    });
    await writeTree(path.join(store, "demo-skill", ".partial-left-over"), { "x.txt": "x" });
    await writeTree(path.join(store, "demo-skill", "no-manifest"), { "x.txt": "x" });

    const all = await listSnapshots(store);
    expect(all.snapshots.map((s) => s.manifest.id)).toEqual([
      first.manifest.id,
      second.manifest.id,
      third.manifest.id,
    ]);
    expect(all.problems.map((p) => path.basename(p.path)).toSorted()).toEqual([
      "20260101-000000-deadbeef",
      "20260101-000001-deadbeef",
      "no-manifest",
    ]);
    const mine = await listSnapshots(store, "other-skill");
    expect(mine.snapshots.map((s) => s.skillDir)).toEqual([third.skillDir]);
    expect(mine.problems).toEqual([]);
  });

  it("finds nothing in a store that does not exist yet", async () => {
    const root = await temp.make("empty");
    expect(await listSnapshots(path.join(root, "none"))).toEqual({ snapshots: [], problems: [] });
    expect(await listSnapshots(path.join(root, "none"), "demo-skill")).toEqual({
      snapshots: [],
      problems: [],
    });
  });

  it("refuses a name that could lead out of the store", async () => {
    const root = await temp.make("escape");
    await expect(listSnapshots(root, "..")).rejects.toMatchObject({ code: "USAGE" });
  });
});

describe("verifySnapshot and snapshotOf", () => {
  it("confirms an intact copy and names what changed in a tampered one", async () => {
    const { project, store } = await setup();
    const made = await createSnapshot(project.skillDir, {
      store,
      reason: "manual",
      toolVersion: "1",
    });
    expect(await verifySnapshot(made)).toEqual({ ok: true, problem: null });
    await rm(path.join(made.skillDir, "evals", "evals.json"));
    const broken = await verifySnapshot(made);
    expect(broken.ok).toBe(false);
    expect(broken.problem).toMatch(/does not match its manifest/);
    await rm(made.skillDir, { recursive: true });
    expect((await verifySnapshot(made)).problem).toMatch(/not a directory|does not exist/i);
  });

  it("recognises the copy inside a snapshot, and nothing else", async () => {
    const { project, store } = await setup();
    const made = await createSnapshot(project.skillDir, {
      store,
      reason: "manual",
      toolVersion: "1",
    });
    expect((await snapshotOf(made.skillDir))?.manifest).toEqual(made.manifest);
    expect(await snapshotOf(project.skillDir)).toBeNull();
    expect(await snapshotOf(made.dir)).toBeNull();
  });

  it("matches a loaded skill's hash to the snapshot's offered hash", async () => {
    const { project, store } = await setup();
    const made = await createSnapshot(project.skillDir, {
      store,
      reason: "manual",
      toolVersion: "1",
    });
    expect((await loadSkill(made.skillDir)).treeSha256).toBe(made.manifest.offeredSha256);
  });
});

describe("resolveSkillVersion", () => {
  async function archive() {
    const { project, store } = await setup();
    const made = await createSnapshot(project.skillDir, {
      store,
      reason: "manual",
      toolVersion: "1",
    });
    return { project, made };
  }

  it.each(["demo-skill", "20260102-030405-deadbeef"])(
    "treats %s as a plain skill even with a file named snapshot.json",
    async (name) => {
      const root = await temp.make("plain");
      const skillDir = path.join(root, name);
      await writeTree(skillDir, {
        "SKILL.md": `---\nname: ${name}\ndescription: Use for plain skill tests.\n---\nBody.\n`,
        "snapshot.json": "not a store manifest",
      });
      expect(await resolveSkillVersion(skillDir)).toEqual({
        skillDir,
        storeSnapshotId: null,
        offeredSha256: null,
      });
    },
  );

  it("resolves either the snapshot folder or its archived skill folder", async () => {
    const { made } = await archive();
    for (const folder of [made.dir, made.skillDir]) {
      expect(await resolveSkillVersion(folder + path.sep)).toEqual({
        skillDir: made.skillDir,
        storeSnapshotId: made.manifest.id,
        offeredSha256: made.manifest.offeredSha256,
      });
    }
  });

  it("rejects changes even to archived files that the model is not offered", async () => {
    const { made } = await archive();
    await rm(path.join(made.skillDir, "evals", "evals.json"));
    for (const folder of [made.dir, made.skillDir]) {
      await expect(resolveSkillVersion(folder)).rejects.toMatchObject({
        code: "INVALID_ARTIFACT",
        message: expect.stringContaining(`Snapshot at ${folder} is damaged:`),
      });
    }
  });

  it.each(["missing", "malformed"] as const)(
    "does not treat a snapshot with a %s manifest as an ordinary folder",
    async (problem) => {
      const { made } = await archive();
      const manifestFile = path.join(made.dir, "snapshot.json");
      if (problem === "missing") await rm(manifestFile);
      else await writeFile(manifestFile, "{ not json");
      for (const folder of [made.dir, made.skillDir]) {
        await expect(resolveSkillVersion(folder)).rejects.toMatchObject({
          code: "INVALID_ARTIFACT",
          message: expect.stringContaining(
            problem === "missing" ? "no snapshot.json" : "snapshot.json is not JSON",
          ),
        });
      }
    },
  );

  it("refuses a snapshot copied to a folder with a different id", async () => {
    const { made } = await archive();
    const folder = path.join(path.dirname(made.dir), "20260103-030405-deadbeef");
    await copyTreeSafe(made.dir, folder);
    await expect(resolveSkillVersion(folder)).rejects.toMatchObject({
      code: "INVALID_ARTIFACT",
      message: `Snapshot at ${folder} is damaged: the manifest requires a snapshot folder at ${made.dir}`,
    });
  });

  it("refuses a path to the wrong subfolder of a snapshot", async () => {
    const { made } = await archive();
    const folder = path.join(made.dir, "other-skill");
    await expect(resolveSkillVersion(folder)).rejects.toMatchObject({
      code: "INVALID_ARTIFACT",
      message: `Snapshot at ${folder} is damaged: the archived skill folder is ${made.skillDir}`,
    });
  });

  it("refuses a junction in place of the archived skill folder", async ({ skip }) => {
    const { project, made } = await archive();
    await rm(made.skillDir, { recursive: true });
    if (!(await tryLinkDir(project.skillDir, made.skillDir)))
      skip("cannot create a directory link here");
    // The junction points at the unchanged source, so checking only the hash would pass.
    await expect(resolveSkillVersion(made.skillDir)).rejects.toMatchObject({
      code: "INVALID_ARTIFACT",
      message: `Snapshot at ${made.skillDir} is damaged: the archived skill must be a directory, not a file or link: ${made.skillDir}`,
    });
  });

  it("verifies archived copies reached through a folder alias", async () => {
    const { project, made } = await archive();
    const alias = path.join(project.root, "v1");
    if (!(await tryLinkDir(made.skillDir, alias))) return;
    await writeFile(path.join(made.skillDir, "SKILL.md"), "changed\n");
    await expect(resolveSkillVersion(alias)).rejects.toMatchObject({
      code: "INVALID_ARTIFACT",
      message: expect.stringContaining("does not match its manifest"),
    });
  });
});
