import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPromptTemplate } from "../../src/authoring/prompts.ts";
import { main } from "../../src/cli/main.ts";
import { currentCertainty, partitionExamples, readCertainty } from "../../src/evals/certainty.ts";
import { MAX_TASTE_VERDICT_BYTES } from "../../src/evals/taste-evidence.ts";
import { wilson95 } from "../../src/schemas/certainty.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { cliHarness } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { DEMO_MODEL } from "../support/project.ts";
import { makeTasteProject, TINY_EXAMPLES } from "../support/taste.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const labelLiked: FakeScript = async ({ prompt, options, writeWorkspaceFile }) => {
  expect(options.skillDirectories).toEqual([]);
  expect(prompt).not.toContain("HELD_NOTE_NEVER_SHOW");
  await writeWorkspaceFile("taste.json", JSON.stringify({ label: "liked", evidence: "Direct." }));
  return { finalAnswer: "Judged." };
};

describe("eval certainty", () => {
  it("prints help without loading a runtime", async () => {
    const p = await makeTasteProject(temp);
    const h = cliHarness(p);
    expect(await main(["eval", "certainty", "--help"], h.ctx)).toBe(0);
    expect(h.stdout()).toContain("models x held-aside examples x repeats");
    expect(h.loads()).toBe(0);
  });

  it("refuses a plan whose saved certainty record could exceed its format limit", async () => {
    const p = await makeTasteProject(temp);
    await writeFile(
      path.join(p.skillDir, "evals", "examples.json"),
      JSON.stringify({
        ...TINY_EXAMPLES,
        examples: Array.from({ length: 300 }, (_, index) => ({
          id: `example-${index}`,
          task: `Task ${index}`,
          output: `Output ${index}`,
          verdict: "liked",
        })),
      }),
    );
    const h = cliHarness(p);
    expect(
      await main(
        [
          "eval",
          "certainty",
          p.skillDir,
          "--out",
          path.join(p.root, "certainty"),
          "--repeats",
          "10",
          "--model",
          Array.from({ length: 50 }, (_, i) => `model-${i}`).join(","),
          "--max-runs",
          "150000",
          "--dry-run",
        ],
        h.ctx,
      ),
    ).toBe(2);
    expect(h.stderr()).toContain("1 MiB");
    expect(h.loads()).toBe(0);
  });

  it("plans exact cheap-model sessions, enforces caps and validates inputs before loading runtime", async () => {
    const p = await makeTasteProject(temp);
    const args = [
      "eval",
      "certainty",
      p.skillDir,
      "--out",
      path.join(p.root, "certainty"),
      "--model",
      DEMO_MODEL,
      "--repeats",
      "3",
      "--json",
    ];
    const h = cliHarness(p);
    expect(await main([...args, "--dry-run"], h.ctx)).toBe(0);
    expect(JSON.parse(h.stdout())).toMatchObject({
      sessions: 3,
      heldAside: 1,
      repeats: 3,
      models: [DEMO_MODEL],
    });
    expect(h.loads()).toBe(0);
    const cap = cliHarness(p);
    expect(await main([...args, "--max-runs", "2"], cap.ctx)).toBe(2);
    expect(cap.loads()).toBe(0);
    for (const extra of [
      ["--repeats", "11"],
      ["--anchor-count", "3"],
      ["--min-lower-bound", "2"],
      ["--timeout", "bad"],
    ]) {
      const bad = cliHarness(p);
      expect(await main([...args, ...extra, "--dry-run"], bad.ctx)).toBe(2);
      expect(bad.loads()).toBe(0);
    }
  });

  it("writes repeated labels with one independent denominator, session evidence, and no held guidance leakage", async () => {
    const p = await makeTasteProject(temp);
    const out = path.join(p.root, "certainty");
    const h = cliHarness(p, { runtime: { script: labelLiked } });
    expect(
      await main(
        [
          "eval",
          "certainty",
          p.skillDir,
          "--out",
          out,
          "--repeats",
          "3",
          "--min-held-aside",
          "1",
          "--min-lower-bound",
          "0",
          "--json",
          "--sandbox-root",
          p.sandboxRoot,
        ],
        h.ctx,
      ),
    ).toBe(0);
    const checked = await readCertainty(path.join(out, "certainty.json"), p.skill.name);
    expect(checked.problem).toBeNull();
    expect(checked.certainty?.results[0]).toMatchObject({
      agreed: 1,
      total: 1,
      ...wilson95(1, 1),
      meetsBar: true,
      examples: [{ id: "held-one", labels: ["liked", "liked", "liked"], agrees: true }],
    });
    expect(h.fake()?.ports.flatMap((port) => port.prompts)).toHaveLength(3);
    const evidence = JSON.parse(await readFile(path.join(out, "judgments.json"), "utf8"));
    expect(evidence).toMatchObject({ planned: 3, started: 3, failed: false, aborted: false });
    expect(evidence.judgments[0].session.record).toMatch(/^model-1\/sessions\//);
    const again = cliHarness(p);
    expect(await main(["eval", "certainty", p.skillDir, "--out", out], again.ctx)).toBe(6);
    expect(again.loads()).toBe(0);
  });

  it.each(["missing", "contradictory", "json", "schema", "session", "oversized"] as const)(
    "counts %s repeat judgments conservatively without retries",
    async (kind) => {
      const p = await makeTasteProject(temp);
      const out = path.join(p.root, "certainty");
      let call = 0;
      const h = cliHarness(p, {
        runtime: {
          script: async (ctx) => {
            call += 1;
            if (call === 2) {
              if (kind === "missing") return { finalAnswer: "No file." };
              if (kind === "session") throw new Error("Synthetic judge session failure");
              const valid = JSON.stringify({
                label: kind === "contradictory" ? "not-me" : "liked",
                evidence: "Direct.",
              });
              await ctx.writeWorkspaceFile(
                "taste.json",
                kind === "json"
                  ? "{not JSON"
                  : kind === "schema"
                    ? JSON.stringify({ label: "maybe", evidence: "Direct." })
                    : kind === "oversized"
                      ? `${valid.padEnd(MAX_TASTE_VERDICT_BYTES, " ")}invalid trailing bytes`
                      : valid,
              );
              return { finalAnswer: "Judged." };
            }
            return labelLiked(ctx);
          },
        },
      });
      expect(
        await main(
          [
            "eval",
            "certainty",
            p.skillDir,
            "--out",
            out,
            "--repeats",
            "3",
            "--json",
            "--sandbox-root",
            p.sandboxRoot,
          ],
          h.ctx,
        ),
      ).toBe(kind === "contradictory" ? 0 : 5);
      const result = JSON.parse(h.stdout());
      expect(result.certainty.results[0]).toMatchObject({
        total: 1,
        agreed: 0,
        meetsBar: false,
        examples: [
          { labels: ["liked", kind === "contradictory" ? "not-me" : null, "liked"], agrees: false },
        ],
      });
      expect(result.failed).toBe(kind !== "contradictory");
      expect(call).toBe(3);
      expect(h.fake()?.ports.flatMap((port) => port.prompts)).toHaveLength(3);
      const saved = JSON.parse(await readFile(path.join(out, "judgments.json"), "utf8"));
      if (kind === "oversized") expect(saved.judgments[1].error).toContain("byte limit");
    },
  );

  it("surfaces failed judge-record persistence and cannot verify its missing evidence", async () => {
    const p = await makeTasteProject(temp);
    const out = path.join(p.root, "certainty");
    const h = cliHarness(p, {
      runtime: {
        script: async (ctx) => {
          const result = await labelLiked(ctx);
          await writeFile(path.join(out, "model-1", "sessions"), "Synthetic persistence blocker.");
          return result;
        },
      },
    });
    expect(
      await main(
        [
          "eval",
          "certainty",
          p.skillDir,
          "--out",
          out,
          "--min-held-aside",
          "1",
          "--min-lower-bound",
          "0",
          "--json",
          "--sandbox-root",
          p.sandboxRoot,
        ],
        h.ctx,
      ),
    ).toBe(5);
    const result = JSON.parse(h.stdout());
    expect(result).toMatchObject({ failed: true, aborted: false });
    expect(result.certainty.results[0]).toMatchObject({
      agreed: 0,
      total: 1,
      examples: [{ labels: [null], agrees: false }],
    });
    expect(h.stderr()).toContain("could not be fully written");
    const evidence = JSON.parse(await readFile(path.join(out, "judgments.json"), "utf8"));
    expect(evidence.warnings.join(" ")).toContain("could not be fully written");
    expect(evidence.judgments[0]).toMatchObject({ label: null, session: { usable: false } });
    expect(h.fake()?.ports.flatMap((port) => port.prompts)).toHaveLength(1);
    const status = await currentCertainty(
      path.join(out, "certainty.json"),
      TINY_EXAMPLES,
      partitionExamples(TINY_EXAMPLES).anchors,
      DEMO_MODEL,
      sha256Hex(await loadPromptTemplate("taste-judge")),
      { minHeldAside: 1, minLowerBound: 0 },
    );
    expect(status.state).toBe("below-bar");
    expect(status.reasons.join(" ")).toContain("complete evidence");
  });
  it.each([1, 3])("separates cancellation from judge failure with %i repeats", async (repeats) => {
    const p = await makeTasteProject(temp);
    const controller = new AbortController();
    const h = cliHarness(p, {
      signal: controller.signal,
      runtime: {
        script: async (ctx) => {
          const result = await labelLiked(ctx);
          controller.abort();
          return result;
        },
      },
    });
    expect(
      await main(
        [
          "eval",
          "certainty",
          p.skillDir,
          "--out",
          path.join(p.root, "certainty"),
          "--repeats",
          String(repeats),
          "--json",
          "--sandbox-root",
          p.sandboxRoot,
        ],
        h.ctx,
      ),
    ).toBe(5);
    expect(JSON.parse(h.stdout())).toMatchObject({ aborted: true, failed: false });
    expect(h.fake()?.ports.flatMap((port) => port.prompts)).toHaveLength(1);
  });

  it("compares models on isolated held outputs, never other held labels or notes", async () => {
    const p = await makeTasteProject(temp);
    await writeFile(
      path.join(p.skillDir, "evals", "examples.json"),
      JSON.stringify({
        ...TINY_EXAMPLES,
        examples: [
          ...TINY_EXAMPLES.examples,
          {
            id: "held-two",
            task: "Another task.",
            output: "OTHER_HELD_OUTPUT",
            verdict: "not-me",
            note: "OTHER_HELD_NOTE",
          },
        ],
      }),
    );
    let prompts = 0;
    const h = cliHarness(p, {
      runtime: {
        models: [
          { id: DEMO_MODEL, name: "cheap", enabled: true },
          { id: "cheap-two", name: "cheap two", enabled: true },
        ],
        script: async (ctx) => {
          prompts += 1;
          const target = ctx.prompt.slice(ctx.prompt.indexOf("## Target task"));
          expect(ctx.prompt).not.toContain("OTHER_HELD_NOTE");
          expect(ctx.prompt).not.toContain("HELD_NOTE_NEVER_SHOW");
          expect(
            target.includes("OTHER_HELD_OUTPUT") && target.includes("I will send a copy today."),
          ).toBe(false);
          await ctx.writeWorkspaceFile(
            "taste.json",
            JSON.stringify({
              label: target.includes("OTHER_HELD_OUTPUT") ? "not-me" : "liked",
              evidence: "Judgment.",
            }),
          );
          return { finalAnswer: "done" };
        },
      },
    });
    expect(
      await main(
        [
          "eval",
          "certainty",
          p.skillDir,
          "--out",
          path.join(p.root, "certainty"),
          "--model",
          `${DEMO_MODEL},cheap-two`,
          "--repeats",
          "2",
          "--json",
          "--sandbox-root",
          p.sandboxRoot,
        ],
        h.ctx,
      ),
    ).toBe(0);
    expect(prompts).toBe(8);
    expect(JSON.parse(h.stdout()).certainty.results).toHaveLength(2);
  });
});
