import { spawnSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());
const script = fileURLToPath(new URL("../../release.ts", import.meta.url));
const manifest = {
  name: "release-test",
  version: "1.0.0",
  dependencies: { example: "1.2.3" },
  files: ["npm-shrinkwrap.json"],
};
const lock = `${JSON.stringify(
  {
    ...manifest,
    lockfileVersion: 3,
    packages: { "": manifest, "node_modules/example": { version: "1.2.3" } },
  },
  null,
  2,
)}\n`;

async function fixture(packScript: string, extra: Record<string, string> = {}): Promise<string> {
  const root = await temp.make("release");
  await writeTree(root, {
    "package.json": JSON.stringify(manifest),
    "package-lock.json": lock,
    "npm.cjs": packScript,
    ...extra,
  });
  return root;
}

function run(root: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "npm_execpath"),
  );
  return spawnSync(process.execPath, [script], {
    cwd: root,
    env: { ...env, npm_execpath: path.join(root, "npm.cjs") },
    encoding: "utf8",
  });
}

describe("release lockfile lifecycle", () => {
  it("packs with an exact copy of the lock, then removes only the generated shrinkwrap", async () => {
    const root = await fixture(`
      const fs = require("node:fs");
      require("node:assert/strict").deepEqual(
        process.argv.slice(2), ["pack", "--pack-destination", "release"]
      );
      fs.copyFileSync("npm-shrinkwrap.json", "release/packed-lock.json");
    `);
    const result = run(root);
    expect(result.status, result.stderr).toBe(0);
    expect(await readFile(path.join(root, "release", "packed-lock.json"), "utf8")).toBe(lock);
    expect(await readFile(path.join(root, "package-lock.json"), "utf8")).toBe(lock);
    await expect(stat(path.join(root, "npm-shrinkwrap.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("propagates a pack failure and removes its temporary shrinkwrap", async () => {
    const root = await fixture('console.error("pack failed"); process.exitCode = 7;');
    const result = run(root);
    expect(result.status).toBe(7);
    expect(result.stderr).toContain("pack failed");
    expect(await readFile(path.join(root, "package-lock.json"), "utf8")).toBe(lock);
    await expect(stat(path.join(root, "npm-shrinkwrap.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("refuses to overwrite or delete an existing shrinkwrap", async () => {
    const root = await fixture('throw new Error("must not pack");', {
      "npm-shrinkwrap.json": "user-owned lockfile\n",
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("EEXIST");
    expect(await readFile(path.join(root, "npm-shrinkwrap.json"), "utf8")).toBe(
      "user-owned lockfile\n",
    );
    await expect(stat(path.join(root, "release"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a stale lock before generating a shrinkwrap or packing", async () => {
    const root = await fixture('throw new Error("must not pack");', {
      "package.json": JSON.stringify({ ...manifest, dependencies: { example: "2.0.0" } }),
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("package-lock.json is out of sync");
    expect(result.stderr).toContain("dependencies");
    await expect(stat(path.join(root, "npm-shrinkwrap.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(path.join(root, "release"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses to pack when the files list would omit the shrinkwrap", async () => {
    const root = await fixture('throw new Error("must not pack");', {
      "package.json": JSON.stringify({ ...manifest, files: ["dist"] }),
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('must include "npm-shrinkwrap.json"');
    await expect(stat(path.join(root, "npm-shrinkwrap.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
