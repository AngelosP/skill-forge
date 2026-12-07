import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  encodePackage,
  LeftOutRules,
  leftOutReason,
  PACKAGE_MANIFEST,
  type PackageFile,
  readPackage,
  selectFromFiles,
  selectFromFolder,
  selectionWarnings,
} from "../../src/publish/package.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { encodeZip, readZip, writeZip } from "../../src/utils/zip.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());

const text = (value: string) => Buffer.from(value, "utf8");
const SKILL_MD = "---\nname: demo-skill\ndescription: Use when testing packages.\n---\n# Demo\n";

function files(record: Record<string, string>): PackageFile[] {
  return Object.entries(record).map(([p, content]) => ({ path: p, data: text(content) }));
}

function refusal(run: () => unknown): SkillforgeError {
  try {
    run();
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

const VALID = { ok: true, errors: 0, warnings: 0 };

function packageOf(record: Record<string, string>, format: "zip" | "skill" = "zip") {
  return encodePackage({
    name: "demo-skill",
    description: "Use when testing packages.",
    files: files(record),
    leftOut: [{ path: "evals", kind: "folder", reason: "evals" }],
    validation: VALID,
    toolVersion: "9.9.9-test",
    format,
  });
}

describe("leftOutReason", () => {
  it("leaves out the skill's own evals folder, at the root only", () => {
    expect(leftOutReason("evals")).toBe("evals");
    expect(leftOutReason("Evals/fixtures/data.csv")).toBe("evals");
    expect(leftOutReason("references/evals")).toBeNull();
  });

  it("leaves out files that commonly hold secrets, anywhere, in any case", () => {
    for (const secret of [
      ".env",
      ".ENV.local",
      "config/.env.production",
      "certs/server.pem",
      "certs/server.KEY",
      "keys/id_ed25519",
      "id_rsa",
      ".npmrc",
      "store.pfx",
    ]) {
      expect([secret, leftOutReason(secret)]).toEqual([secret, "secret"]);
    }
    expect(leftOutReason(".env.example")).toBeNull();
    expect(leftOutReason("references/env.md")).toBeNull();
  });

  it("leaves out clutter, including whatever is beneath a clutter folder", () => {
    for (const clutter of [
      ".DS_Store",
      "Thumbs.db",
      "node_modules",
      "node_modules/pkg/index.js",
      "scripts/__pycache__/tool.cpython-312.pyc",
      "scripts/tool.pyc",
      ".git",
      ".skillforge/packages/a.zip",
      "__MACOSX/._SKILL.md",
    ]) {
      expect([clutter, leftOutReason(clutter)]).toEqual([clutter, "clutter"]);
    }
  });

  it("keeps everything a skill normally holds", () => {
    for (const kept of ["SKILL.md", "references/guide.md", "scripts/build.py", "assets/logo.png"]) {
      expect(leftOutReason(kept)).toBeNull();
    }
  });
});

describe("LeftOutRules with --include", () => {
  it("keeps a left-out folder, everything in it, and nothing else", () => {
    const rules = new LeftOutRules(["evals"]);
    const selection = selectFromFiles(
      files({ "SKILL.md": SKILL_MD, "evals/evals.json": "{}", ".env": "TOKEN=1" }),
      rules,
    );
    expect(selection.files.map((file) => file.path)).toEqual(["SKILL.md", "evals/evals.json"]);
    expect(selection.leftOut).toEqual([{ path: ".env", kind: "file", reason: "secret" }]);
    expect(rules.unused()).toEqual([]);
  });

  it("keeps one file of a left-out folder and lists the rest at the shallowest level", () => {
    const rules = new LeftOutRules(["evals\\evals.json"]);
    const selection = selectFromFiles(
      files({
        "SKILL.md": SKILL_MD,
        "evals/evals.json": "{}",
        "evals/fixtures/a/data.csv": "x",
        "evals/fixtures/b/data.csv": "y",
        "evals/logs/run.txt": "z",
      }),
      rules,
    );
    expect(selection.files.map((file) => file.path)).toEqual(["SKILL.md", "evals/evals.json"]);
    expect(selection.leftOut).toEqual([
      { path: "evals/fixtures", kind: "folder", reason: "evals" },
      { path: "evals/logs", kind: "folder", reason: "evals" },
    ]);
  });

  it("does not warn when the examples store is left out, even with a similar path kept", () => {
    const selection = selectFromFiles(
      files({
        "SKILL.md": SKILL_MD,
        "evals/examples.json": "private",
        "evals/evals.json": "{}",
        "references/evals/examples.json": "public",
      }),
      new LeftOutRules(["evals/evals.json"]),
    );
    expect(selectionWarnings(selection.files)).toEqual([]);
  });

  it("matches case-insensitively and reports an include that matched nothing left out", () => {
    const rules = new LeftOutRules(["EVALS/", "./references/guide.md", "nothing-here"]);
    selectFromFiles(
      files({ "SKILL.md": SKILL_MD, "evals/evals.json": "{}", "references/guide.md": "g" }),
      rules,
    );
    expect(rules.unused()).toEqual(["./references/guide.md", "nothing-here"]);
  });

  it("refuses an include that is not a plain relative path", () => {
    for (const bad of ["../outside", "C:/abs", "/root", "", "a/../b"]) {
      const error = refusal(() => new LeftOutRules([bad]));
      expect([bad, error.code]).toEqual([bad, "USAGE"]);
    }
  });
});

describe("selectFromFolder", () => {
  it("reads the kept files, prunes left-out folders without looking inside them", async () => {
    const root = await temp.make("pkg");
    const skill = path.join(root, "demo-skill");
    await writeTree(skill, {
      "SKILL.md": SKILL_MD,
      "references/guide.md": "guide",
      "evals/evals.json": "{}",
      ".env": "TOKEN=secret",
      "node_modules/pkg/index.js": "x",
    });
    await mkdir(path.join(root, "elsewhere"), { recursive: true });
    await tryLinkDir(path.join(root, "elsewhere"), path.join(skill, "node_modules", ".bin"));

    const selection = await selectFromFolder(skill, new LeftOutRules());

    expect(selection.files.map((file) => [file.path, file.data.toString()])).toEqual([
      ["SKILL.md", SKILL_MD],
      ["references/guide.md", "guide"],
    ]);
    expect(selection.leftOut).toEqual([
      { path: ".env", kind: "file", reason: "secret" },
      { path: "evals", kind: "folder", reason: "evals" },
      { path: "node_modules", kind: "folder", reason: "clutter" },
    ]);
  });

  it("refuses a link among the kept files", async () => {
    const root = await temp.make("pkg");
    const skill = path.join(root, "demo-skill");
    await writeTree(skill, { "SKILL.md": SKILL_MD });
    await mkdir(path.join(root, "outside"), { recursive: true });
    await writeFile(path.join(root, "outside", "secret.txt"), "s");
    if (!(await tryLinkDir(path.join(root, "outside"), path.join(skill, "references")))) return;

    await expect(selectFromFolder(skill, new LeftOutRules())).rejects.toMatchObject({
      code: "LINK_REFUSED",
    });
  });
});

describe("encodePackage and readPackage", () => {
  it("puts the skill under its own folder, with a manifest at the root, the same bytes every time", () => {
    const record = { "SKILL.md": SKILL_MD, "references/guide.md": "guide", "empty.txt": "" };
    const first = packageOf(record);
    const second = packageOf(record);
    expect(first.bytes.equals(second.bytes)).toBe(true);

    expect(readZip(first.bytes).map((entry) => entry.path)).toEqual([
      "demo-skill/SKILL.md",
      "demo-skill/empty.txt",
      "demo-skill/references/guide.md",
      PACKAGE_MANIFEST,
    ]);
    expect(first.manifest).toMatchObject({
      schemaVersion: 1,
      kind: "skillforge-package",
      name: "demo-skill",
      description: "Use when testing packages.",
      leftOut: [{ path: "evals", kind: "folder", reason: "evals" }],
      validation: VALID,
      tool: { name: "skillforge", version: "9.9.9-test" },
    });
    expect(first.manifest?.files).toEqual([
      { path: "SKILL.md", sha256: sha256Hex(SKILL_MD), bytes: Buffer.byteLength(SKILL_MD) },
      { path: "empty.txt", sha256: sha256Hex(""), bytes: 0 },
      { path: "references/guide.md", sha256: sha256Hex("guide"), bytes: 5 },
    ]);
    expect(JSON.stringify(first.manifest)).not.toMatch(/[A-Za-z]:\\|"\/(?:home|Users|tmp)/u);

    const opened = readPackage(first.bytes);
    expect(opened.name).toBe("demo-skill");
    expect(opened.manifest).toEqual(first.manifest);
    expect(opened.files.map((file) => [file.path, file.data.toString()])).toEqual([
      ["SKILL.md", SKILL_MD],
      ["empty.txt", ""],
      ["references/guide.md", "guide"],
    ]);
  });

  it("writes a .skill archive as Anthropic's packager does: the skill's folder and nothing else", () => {
    const { bytes, manifest } = packageOf({ "SKILL.md": SKILL_MD }, "skill");
    expect(manifest).toBeNull();
    expect(readZip(bytes).map((entry) => entry.path)).toEqual(["demo-skill/SKILL.md"]);
    expect(readPackage(bytes)).toMatchObject({ name: "demo-skill", manifest: null });
  });

  it("refuses a package whose files do not match its manifest", () => {
    const { bytes } = packageOf({ "SKILL.md": SKILL_MD, "references/guide.md": "guide" });
    const entries = readZip(bytes);
    const rebuild = (change: (list: { path: string; data: Buffer }[]) => void) => {
      const list = entries.map((entry) => ({ path: entry.path, data: entry.data }));
      change(list);
      return writeZip(list);
    };

    const tampered = rebuild((list) => {
      const guide = list.find((entry) => entry.path === "demo-skill/references/guide.md");
      if (guide) guide.data = text("GUIDE");
    });
    expect(refusal(() => readPackage(tampered)).message).toMatch(
      /references\/guide\.md.*does not match the manifest/u,
    );

    const extra = rebuild((list) =>
      list.push({ path: "demo-skill/scripts/run.ps1", data: text("x") }),
    );
    expect(refusal(() => readPackage(extra)).message).toMatch(
      /scripts\/run\.ps1.*not in the manifest/u,
    );

    const missing = rebuild((list) =>
      list.splice(
        list.findIndex((e) => e.path.endsWith("guide.md")),
        1,
      ),
    );
    expect(refusal(() => readPackage(missing)).message).toMatch(/references\/guide\.md.*missing/u);

    const outside = rebuild((list) => list.push({ path: "other/SKILL.md", data: text("x") }));
    expect(refusal(() => readPackage(outside)).message).toMatch(/other\/SKILL\.md.*outside/u);

    const badManifest = rebuild((list) => {
      const manifest = list.find((entry) => entry.path === PACKAGE_MANIFEST);
      if (manifest) manifest.data = text("{ not json");
    });
    expect(refusal(() => readPackage(badManifest)).code).toBe("INVALID_ARTIFACT");
  });

  it("refuses a manifest that names an unsafe skill or a mismatched tree hash", () => {
    const { bytes, manifest } = packageOf({ "SKILL.md": SKILL_MD });
    if (!manifest) throw new Error("expected a manifest");
    const withManifest = (value: unknown) =>
      writeZip([
        { path: "demo-skill/SKILL.md", data: text(SKILL_MD) },
        { path: PACKAGE_MANIFEST, data: text(JSON.stringify(value)) },
      ]);
    expect(readPackage(withManifest(manifest)).name).toBe("demo-skill");
    expect(refusal(() => readPackage(withManifest({ ...manifest, name: "../demo" }))).code).toBe(
      "INVALID_ARTIFACT",
    );
    expect(
      refusal(() => readPackage(withManifest({ ...manifest, treeSha256: "0".repeat(64) }))).message,
    ).toMatch(/tree hash/u);
    expect(bytes.length).toBeGreaterThan(0);
  });

  it("reads an archive made elsewhere: one top folder, or SKILL.md at the root", () => {
    const folder = writeZip([
      { path: "demo-skill/SKILL.md", data: text(SKILL_MD) },
      { path: "__MACOSX/demo-skill/._SKILL.md", data: text("x") },
    ]);
    expect(readPackage(folder)).toMatchObject({
      name: "demo-skill",
      manifest: null,
      ignored: ["__MACOSX/demo-skill/._SKILL.md"],
    });

    const flat = encodeZip([
      { name: "SKILL.md", data: text(SKILL_MD) },
      { name: "references\\guide.md", data: text("g") },
    ]);
    const opened = readPackage(flat);
    expect(opened.name).toBe("demo-skill");
    expect(opened.files.map((file) => file.path)).toEqual(["SKILL.md", "references/guide.md"]);
  });

  it("refuses an archive that does not hold exactly one skill", () => {
    const two = writeZip([
      { path: "one/SKILL.md", data: text(SKILL_MD) },
      { path: "two/SKILL.md", data: text(SKILL_MD) },
    ]);
    expect(refusal(() => readPackage(two)).message).toMatch(/one folder with a SKILL\.md/u);

    const unnamed = writeZip([{ path: "SKILL.md", data: text("---\ndescription: x\n---\n") }]);
    expect(refusal(() => readPackage(unnamed)).message).toMatch(/name/u);

    const badFolder = writeZip([{ path: "Not A Name/SKILL.md", data: text(SKILL_MD) }]);
    expect(refusal(() => readPackage(badFolder)).message).toMatch(/not a skill name/u);
  });
});
