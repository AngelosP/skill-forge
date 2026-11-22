import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { removeDirRobust } from "../../src/utils/fs-safe.ts";

/** Temp directories whose names contain a space and a non-ASCII character, as real profiles do. */
export class TempDirs {
  private readonly dirs: string[] = [];

  async make(label = "t"): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), `skillforge ü ${label}-`));
    this.dirs.push(dir);
    return realpath(dir);
  }

  async cleanup(): Promise<void> {
    for (const dir of this.dirs.splice(0)) await removeDirRobust(dir);
  }
}

/** Writes `files` (forward-slash relative path -> content) beneath `root`. */
export async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, ...relative.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

/**
 * Creates a directory link. A junction needs no privilege on Windows, so it always works there;
 * a true symlink may be refused (EPERM) without developer mode, in which case this returns false.
 */
export async function tryLinkDir(
  target: string,
  link: string,
  kind: "junction" | "dir" = "junction",
): Promise<boolean> {
  try {
    await symlink(target, link, kind);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES" || code === "ENOSYS") return false;
    throw error;
  }
}

export async function tryLinkFile(target: string, link: string): Promise<boolean> {
  try {
    await symlink(target, link, "file");
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES" || code === "ENOSYS") return false;
    throw error;
  }
}
