import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run this script with npm run release.");

const manifest: Record<string, unknown> = JSON.parse(readFileSync("package.json", "utf8"));
const lockText = readFileSync("package-lock.json", "utf8");
const lock: {
  name?: unknown;
  version?: unknown;
  lockfileVersion?: unknown;
  packages?: Record<string, Record<string, unknown>>;
} = JSON.parse(lockText);

if (lock.lockfileVersion !== 3) {
  throw new Error("The release needs a version 3 package-lock.json.");
}
if (lock.name !== manifest.name || lock.version !== manifest.version) {
  throw new Error("package-lock.json is out of sync with package.json (name or version).");
}
for (const key of [
  "name",
  "version",
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "engines",
]) {
  if (!isDeepStrictEqual(manifest[key], lock.packages?.[""]?.[key])) {
    throw new Error(`package-lock.json is out of sync with package.json (${key}).`);
  }
}
if (!Array.isArray(manifest.files) || !manifest.files.includes("npm-shrinkwrap.json")) {
  throw new Error('package.json must include "npm-shrinkwrap.json" in its files list.');
}

// Keep package-lock.json authoritative; never replace or clean up someone else's shrinkwrap.
writeFileSync("npm-shrinkwrap.json", lockText, { flag: "wx" });
try {
  mkdirSync("release", { recursive: true });
  const result = spawnSync(process.execPath, [npmCli, "pack", "--pack-destination", "release"], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.signal || result.status === null) {
    throw new Error(`npm pack did not finish normally (${result.signal ?? "no exit status"}).`);
  }
  process.exitCode = result.status;
} finally {
  unlinkSync("npm-shrinkwrap.json");
}
