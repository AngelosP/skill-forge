import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBenchmark } from "../../src/evals/artifacts.ts";
import { executeBenchmark } from "../../src/evals/executor.ts";
import { stubFsPromises } from "../support/fs-stub.ts";
import {
  executeDeps,
  executeOptions,
  fakeRuntime,
  makeBaseline,
  makeProject,
} from "../support/project.ts";
import { TINY_EXAMPLES } from "../support/taste.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

describe("private examples at the last copy boundary", () => {
  it("rehashes a fixture changed after preparation and before trial creation", async () => {
    const p = await makeProject(temp);
    const examples = JSON.stringify(TINY_EXAMPLES);
    await writeTree(p.skillDir, { "evals/examples.json": examples });
    const runtime = fakeRuntime();
    const runner = {
      run: runtime.runner.run.bind(runtime.runner),
      preflight: async (...args: Parameters<typeof runtime.runner.preflight>) => {
        const result = await runtime.runner.preflight(...args);
        await writeFile(path.join(p.fixtureDir, "data.csv"), examples);
        return result;
      },
    };
    const result = await executeBenchmark(executeOptions(p), executeDeps(p, runner));
    expect(result.invalid).toBe(2);
    expect(runtime.fake.ports.flatMap((port) => port.prompts)).toEqual([]);
    const saved = await readBenchmark(result.runDir);
    expect(saved.trials[0]?.run.errors[0]?.message).toContain("private examples");
  });

  it("detects extra copied workspace bytes even when copyTreeSafe's cached digests still match", async () => {
    const p = await makeProject(temp);
    const examples = JSON.stringify(TINY_EXAMPLES);
    await writeTree(p.skillDir, { "evals/examples.json": examples });
    const runtime = fakeRuntime();
    let injected = 0;
    const restore = stubFsPromises("copyFile", (original) => async (from, to, ...args) => {
      const result = await original(from, to, ...args);
      if (String(from) === path.join(p.fixtureDir, "data.csv")) {
        await writeFile(path.join(path.dirname(String(to)), "private-copy.json"), examples);
        injected += 1;
      }
      return result;
    });
    try {
      const result = await executeBenchmark(executeOptions(p), executeDeps(p, runtime.runner));
      expect(injected).toBe(2);
      expect(result.invalid).toBe(2);
      expect(runtime.fake.ports.flatMap((port) => port.prompts)).toEqual([]);
    } finally {
      restore();
    }
  });

  it.each(["candidate", "baseline"] as const)(
    "checks current and previously loaded %s stores during fixture copying",
    async (version) => {
      const p = await makeProject(temp);
      const baseline = await makeBaseline(p);
      const source = version === "candidate" ? p.skill : baseline;
      const originalStore = JSON.stringify(TINY_EXAMPLES);
      const changedStore = JSON.stringify({
        ...TINY_EXAMPLES,
        styleNote: "Changed after preparation.",
      });
      await writeTree(source.dir, { "evals/examples.json": originalStore });
      const runtime = fakeRuntime();
      let copies = 0;
      const restore = stubFsPromises("copyFile", (original) => async (from, to, ...args) => {
        const result = await original(from, to, ...args);
        if (String(from) === path.join(p.fixtureDir, "data.csv")) {
          await writeFile(path.join(source.dir, "evals", "examples.json"), changedStore);
          // First checks the original loaded digest; second checks the freshly changed store.
          await writeFile(
            path.join(path.dirname(String(to)), "private.json"),
            copies++ === 0 ? originalStore : changedStore,
          );
        }
        return result;
      });
      try {
        const result = await executeBenchmark(
          executeOptions(p, {
            baseline: { skill: baseline, storeSnapshotId: null },
            arms: ["with_skill", "previous_skill"],
          }),
          executeDeps(p, runtime.runner),
        );
        expect(result.invalid).toBe(2);
        expect(runtime.fake.ports.flatMap((port) => port.prompts)).toEqual([]);
      } finally {
        restore();
      }
    },
  );

  it.each(["candidate", "baseline"] as const)(
    "rechecks the offered %s snapshot after copy verification",
    async (version) => {
      const p = await makeProject(temp);
      const baseline = await makeBaseline(p);
      const source = version === "candidate" ? p.skill : baseline;
      const examples = JSON.stringify(TINY_EXAMPLES);
      await writeTree(source.dir, { "evals/examples.json": examples });
      const runtime = fakeRuntime();
      let copiedSnapshot: string | null = null;
      const restore = stubFsPromises("copyFile", (original) => async (from, to, ...args) => {
        const result = await original(from, to, ...args);
        if (String(from) === source.skillMdPath) copiedSnapshot = path.dirname(String(to));
        if (String(from) === path.join(p.fixtureDir, "data.csv") && copiedSnapshot !== null) {
          await writeFile(path.join(copiedSnapshot, "private.json"), examples);
        }
        return result;
      });
      try {
        const result = await executeBenchmark(
          executeOptions(p, {
            baseline: { skill: baseline, storeSnapshotId: null },
            arms: ["with_skill", "previous_skill"],
          }),
          executeDeps(p, runtime.runner),
        );
        expect(result.invalid).toBe(1);
        expect(runtime.fake.ports.flatMap((port) => port.prompts)).toHaveLength(1);
        expect(
          await readFile(
            path.join(
              result.runDir,
              `${version === "candidate" ? "candidate" : "baseline"}.snapshot`,
              p.skill.name,
              "private.json",
            ),
            "utf8",
          ),
        ).toBe(examples);
      } finally {
        restore();
      }
    },
  );
});
