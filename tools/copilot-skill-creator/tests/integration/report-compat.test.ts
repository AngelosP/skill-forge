import { cp, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { main } from "../../src/cli/main.ts";
import { readBenchmark } from "../../src/evals/artifacts.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { cliHarness } from "../support/cli.ts";
import { makeProject } from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());
afterEach(() => {
  vi.useRealTimers();
});

const REPORT_FILES = ["benchmark.json", "benchmark.md", "review.html"];

it.each(["execution-v1", "trigger-v1", "execution-version-v1"])(
  "rebuilds the frozen %s reports byte for byte",
  async (name) => {
    const fixture = path.join(import.meta.dirname, "..", "fixtures", "runs", name);
    const runDir = path.join(await temp.make("report-compat"), name);
    await cp(fixture, runDir, { recursive: true });

    // Reading checks the suite hash; a snapshot hash mismatch is reported as a warning.
    const { dir, warnings } = await readBenchmark(runDir);
    expect(warnings).toEqual([]);
    const project = await makeProject(temp);
    const expectedFiles = (await readdir(fixture)).sort();

    // Freeze generatedAt at the golden's rebuild time; keep all recorded timings as-is.
    vi.setSystemTime(new Date("2026-01-02T00:00:00.000Z"));
    for (const json of [false, true]) {
      for (const file of REPORT_FILES) await rm(path.join(runDir, file));

      const harness = cliHarness(project);
      const code = await main(["report", runDir, ...(json ? ["--json"] : [])], harness.ctx);
      expect(code, harness.stderr()).toBe(ExitCode.Ok);
      expect(harness.stderr()).toBe("");
      expect(harness.loads()).toBe(0);

      const stdoutGolden = await readFile(
        path.join(fixture, json ? "stdout.json" : "console.txt"),
        "utf8",
      );
      const encode = (text: string) => (json ? JSON.stringify(text).slice(1, -1) : text);
      // Substitute only the displayed run directory and its trailing separator in stdout.
      const expectedStdout = stdoutGolden
        .replaceAll("<run-dir>/", () => encode(dir + path.sep))
        .replaceAll("<run-dir>", () => encode(dir));
      expect(harness.stdout()).toBe(expectedStdout);

      expect((await readdir(runDir)).sort()).toEqual(expectedFiles);
      for (const file of REPORT_FILES) {
        expect(await readFile(path.join(runDir, file)), file).toEqual(
          await readFile(path.join(fixture, file)),
        );
      }
    }
  },
);
