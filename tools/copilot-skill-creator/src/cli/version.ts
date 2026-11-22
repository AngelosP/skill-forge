import { readFileSync } from "node:fs";

/** Both `src/cli` and `dist/cli` sit two levels below the package root. */
export function readPackageVersion(): string {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
    if (typeof parsed === "object" && parsed !== null && "version" in parsed) {
      const { version } = parsed as { version: unknown };
      if (typeof version === "string") return version;
    }
  } catch {
    // A missing package.json only costs the version string.
  }
  return "unknown";
}
