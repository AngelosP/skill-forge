import { mkdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createScrubber,
  folderAndHomeMappings,
  homePlaceholder,
  scrubDeep,
} from "../../src/evals/scrub.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import { TempDirs, tryLinkDir } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const HOME = "C:\\Users\\jane doe";
const SANDBOX = "C:\\Users\\jane doe\\AppData\\Local\\Temp\\skillforge\\1a2b3c4d";
const BENCHMARK = "C:\\Users\\jane doe\\work\\.skillforge\\runs\\20261115-eval-demo-ab12";

const scrub = createScrubber([
  { path: HOME, replacement: "%USERPROFILE%" },
  { path: BENCHMARK, replacement: "<benchmark>" },
  { path: SANDBOX, replacement: "<sandbox>" },
]);

describe("createScrubber", () => {
  it("replaces the most specific directory first, whatever order the mappings were given in", () => {
    expect(scrub(`${SANDBOX}\\ws\\report.json`)).toBe("<sandbox>\\ws\\report.json");
    expect(scrub(`${BENCHMARK}\\candidate.snapshot\\demo\\SKILL.md`)).toBe(
      "<benchmark>\\candidate.snapshot\\demo\\SKILL.md",
    );
    expect(scrub(`${HOME}\\notes.txt`)).toBe("%USERPROFILE%\\notes.txt");
  });

  it("recognises forward slashes, escaped backslashes and letter case", () => {
    expect(scrub("C:/Users/jane doe/AppData/Local/Temp/skillforge/1a2b3c4d/ws/a.txt")).toBe(
      "<sandbox>/ws/a.txt",
    );
    const escaped = JSON.stringify({ path: `${SANDBOX}\\ws` });
    expect(scrub(escaped)).toBe('{"path":"<sandbox>\\\\ws"}');
    expect(scrub("c:\\users\\JANE DOE\\x")).toBe("%USERPROFILE%\\x");
  });

  it("finds a path in JSON text that sits inside a JSON string, as runtime telemetry has it", () => {
    const line = (file: string) =>
      JSON.stringify({
        type: "tool.execution_complete",
        data: { toolTelemetry: { restrictedProperties: { filePaths: JSON.stringify([file]) } } },
      });
    expect(scrub(line(`${SANDBOX}\\ws\\report.md`))).toBe(line("<sandbox>\\ws\\report.md"));
    expect(scrub(line(`${HOME}\\Documents\\notes.txt`))).toBe(
      line("%USERPROFILE%\\Documents\\notes.txt"),
    );
    expect(scrub(line(`\\\\?\\${BENCHMARK}\\x`))).toBe(line("<benchmark>\\x"));
  });

  it("drops the extended-length prefix the runtime puts on Windows paths", () => {
    expect(scrub(`\\\\?\\${BENCHMARK}\\candidate.snapshot\\demo\\SKILL.md`)).toBe(
      "<benchmark>\\candidate.snapshot\\demo\\SKILL.md",
    );
    expect(scrub(`\\\\?\\${HOME}\\x`)).toBe("%USERPROFILE%\\x");
  });

  it("leaves text without those paths, and other users' directories, alone", () => {
    const text = "C:\\Users\\someone else\\x and D:\\data and C:\\Users\\jane doe2\\y";
    expect(scrub(text)).toBe(text);
  });

  it("ignores a path too short to be meaningful rather than rewriting everything", () => {
    expect(createScrubber([{ path: "C", replacement: "<x>" }])("C and C:\\x")).toBe("C and C:\\x");
  });

  it("scrubs every occurrence", () => {
    expect(scrub(`${SANDBOX} ${SANDBOX}\\ws`)).toBe("<sandbox> <sandbox>\\ws");
  });
});

describe("scrubDeep", () => {
  it("scrubs strings at any depth and leaves other values and the input untouched", () => {
    const input = {
      a: `${SANDBOX}\\ws`,
      list: [HOME, 3, null, true, { nested: `${BENCHMARK}\\x` }],
      count: 4,
    };
    const snapshot = structuredClone(input);
    expect(scrubDeep(input, scrub)).toEqual({
      a: "<sandbox>\\ws",
      list: ["%USERPROFILE%", 3, null, true, { nested: "<benchmark>\\x" }],
      count: 4,
    });
    expect(input).toEqual(snapshot);
  });
});

describe("homePlaceholder", () => {
  it("uses the spelling the platform uses", () => {
    expect(homePlaceholder("win32")).toBe("%USERPROFILE%");
    expect(homePlaceholder("linux")).toBe("~");
    expect(homePlaceholder("darwin")).toBe("~");
  });
});

describe("folderAndHomeMappings", () => {
  const folder = { path: "C:\\work\\.skillforge\\authoring\\run-1", replacement: "<record>" };

  it("keeps the folder first and maps the home directory to the platform's placeholder", async () => {
    const home = await temp.make("home");

    const windows = await folderAndHomeMappings(folder, home, "win32");
    const posix = await folderAndHomeMappings(folder, home, "linux");

    expect(windows[0]).toEqual(folder);
    expect(windows).toContainEqual({ path: home, replacement: "%USERPROFILE%" });
    expect(windows.slice(1).every((mapping) => mapping.replacement === "%USERPROFILE%")).toBe(true);
    expect(posix).toContainEqual({ path: home, replacement: "~" });
  });

  it("still maps a home directory that cannot be resolved", async () => {
    const root = await temp.make("nohome");
    const missing = path.join(root, "does-not-exist");

    const mappings = await folderAndHomeMappings(folder, missing, "win32");

    expect(mappings).toEqual([folder, { path: missing, replacement: "%USERPROFILE%" }]);
  });

  it("also maps the resolved spelling when the home directory is reached through a link", async ({
    skip,
  }) => {
    const root = await temp.make("linked-home");
    const real = path.join(root, "real-home");
    const linked = path.join(root, "linked-home");
    await mkdir(real);
    if (!(await tryLinkDir(real, linked))) skip("cannot create a directory link here");

    const mappings = await folderAndHomeMappings(folder, linked, "win32");

    const resolved = await canonicalize(real);
    expect(mappings.map((mapping) => mapping.path)).toEqual(
      expect.arrayContaining([linked, resolved]),
    );
    const scrub = createScrubber(mappings);
    expect(scrub(path.join(linked, "a.txt"))).toBe(`%USERPROFILE%${path.sep}a.txt`);
    expect(scrub(path.join(resolved, "a.txt"))).toBe(`%USERPROFILE%${path.sep}a.txt`);
  });
});
