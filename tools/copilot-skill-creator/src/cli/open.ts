import { spawn } from "node:child_process";
import { SkillforgeError } from "../utils/errors.ts";

export interface OpenCommand {
  command: string;
  args: string[];
}

/**
 * The program that opens a file in its default app. On Windows that is `explorer.exe`, which takes
 * the path as one argument; going through `cmd /c start` would hand the path to a shell that
 * expands `%` and treats `&` as a separator.
 */
export function openCommandFor(platform: NodeJS.Platform, target: string): OpenCommand {
  if (platform === "win32") return { command: "explorer.exe", args: [target] };
  if (platform === "darwin") return { command: "open", args: [target] };
  return { command: "xdg-open", args: [target] };
}

/** Starts the default app for `target` and returns without waiting for it to close. */
export function openInDefaultApp(platform: NodeJS.Platform, target: string): Promise<void> {
  const { command, args } = openCommandFor(platform, target);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.once("error", (error) => {
      reject(new SkillforgeError("ENVIRONMENT", `Could not open ${target}: ${error.message}`));
    });
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
