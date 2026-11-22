import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { summarizeBenchmark } from "../../evals/analytics.ts";
import { type LoadedBenchmark, readBenchmark } from "../../evals/artifacts.ts";
import { type CompareInput, compareBenchmarks, type RunToCompare } from "../../evals/compare.ts";
import { recordedParts } from "../../reporting/anthropic-export.ts";
import {
  type CompareReport,
  renderCompareConsole,
  renderCompareHtml,
  renderCompareMarkdown,
} from "../../reporting/compare.ts";
import { versionOf } from "../../reporting/review-data.ts";
import { diffTrees } from "../../skills/diff.ts";
import { ExitCode, errorMessage, SkillforgeError } from "../../utils/errors.ts";
import { canonicalize, isInside, samePath } from "../../utils/paths.ts";
import { oneLine } from "../../utils/text.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";

export const COMPARE_HELP = `Usage: skillforge compare <before-run> <after-run> [options]

Compares two benchmark folders of the same kind, usually the same suite run before and after a
change to the skill. Cases are matched by id and compared only where both runs ran the same task:
the same prompt, checks and fixture files. Each run's figures are shown side by side, with what
changed in the skill files each run tested. Nothing is folded into one score and no difference is
called significant. It starts no model session and changes neither folder.

Options:
  --out <dir>  Also write compare.json, compare.md and compare.html into <dir>, which must be new
               or empty and outside both benchmarks' recorded trials and snapshots.
  --open       Open compare.html in the default browser. Needs --out.
  --json       Print the comparison as JSON.
  -h, --help   Show this help.

Exit codes: 0 compared, 1 writing the files failed (what was written is removed), 2 usage error
(also: not two folders, the same folder twice, a trigger test and an evaluation, --open without
--out, or --out names a file), 3 a folder is missing or is not a benchmark, 6 refused because the
--out folder is not empty or lies inside a benchmark's recorded trials or snapshots.
`;

export const COMPARE_FILES = {
  json: "compare.json",
  markdown: "compare.md",
  html: "compare.html",
} as const;

type WrittenFiles = { json: string; markdown: string; html: string };

/** The folder holding the copy of the skill a benchmark tested. */
function testedSkillDir(loaded: LoadedBenchmark): string {
  const { skill } = loaded.manifest;
  return path.join(loaded.dir, skill.snapshotDir, skill.name);
}

type PreparedRun = RunToCompare & { snapshotProblem: string | null };

async function runToCompare(loaded: LoadedBenchmark, generatedAt: string): Promise<PreparedRun> {
  const summary = summarizeBenchmark({
    manifest: loaded.manifest,
    suite: loaded.suite,
    trials: loaded.trials,
    comparisons: loaded.comparisons,
    generatedAt,
  });
  try {
    const { description } = await versionOf(testedSkillDir(loaded), loaded.manifest.skill.name);
    return { loaded, summary, description, snapshotProblem: null };
  } catch (error) {
    return {
      loaded,
      summary,
      description: null,
      snapshotProblem: oneLine(errorMessage(error), 400),
    };
  }
}

async function filesOf(before: PreparedRun, after: PreparedRun): Promise<CompareInput["files"]> {
  const problem = before.snapshotProblem ?? after.snapshotProblem;
  if (problem !== null) return { problem };
  try {
    return await diffTrees(testedSkillDir(before.loaded), testedSkillDir(after.loaded));
  } catch (error) {
    return { problem: oneLine(errorMessage(error), 400) };
  }
}

/** Refuses, before anything is written, an output folder that is a file, not empty, or inside a run. */
async function checkOut(out: string, runs: readonly LoadedBenchmark[]): Promise<void> {
  const info = await stat(out).catch(() => null);
  if (info !== null && !info.isDirectory()) {
    throw new SkillforgeError("USAGE", `--out ${out} is not a folder.`);
  }
  const real = await canonicalize(out);
  for (const loaded of runs) {
    const runReal = await canonicalize(loaded.dir);
    for (const part of recordedParts(loaded)) {
      if (isInside(path.join(runReal, part), real)) {
        throw new SkillforgeError(
          "POLICY_REFUSED",
          `Refusing to write into ${out}: it is inside ${part}/ of ${loaded.dir}, which skillforge reads back and checks. Choose a folder outside it.`,
        );
      }
    }
  }
  if (info !== null && (await readdir(out)).length > 0) {
    throw new SkillforgeError(
      "ARTIFACT_EXISTS",
      `${out} is not empty, and a comparison never replaces a file. Nothing was written: choose a new or empty folder.`,
    );
  }
}

/** Writes the three files, each only if it does not exist; on failure, removes what it wrote. */
async function writeComparison(out: string, report: CompareReport): Promise<WrittenFiles> {
  const files: WrittenFiles = {
    json: path.join(out, COMPARE_FILES.json),
    markdown: path.join(out, COMPARE_FILES.markdown),
    html: path.join(out, COMPARE_FILES.html),
  };
  const contents: [string, string][] = [
    [files.json, `${JSON.stringify(report.comparison, null, 2)}\n`],
    [files.markdown, renderCompareMarkdown(report)],
    [files.html, renderCompareHtml(report)],
  ];
  const made = await mkdir(out, { recursive: true });
  const written: string[] = [];
  try {
    for (const [file, text] of contents) {
      await writeFile(file, text, { flag: "wx" });
      written.push(file);
    }
  } catch (error) {
    const left: string[] = [];
    const remove = (target: string) =>
      rm(target, { recursive: true, force: true }).catch(() => {
        left.push(target);
      });
    if (made !== undefined) await remove(made);
    else for (const target of written) await remove(target);
    const after =
      left.length === 0
        ? "Everything it wrote was removed again."
        : `These could not be removed: ${left.join(", ")}`;
    throw new Error(`Writing the comparison failed: ${errorMessage(error)}. ${after}`, {
      cause: error,
    });
  }
  return files;
}

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        out: { type: "string" },
        open: { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(COMPARE_HELP);
    return ExitCode.Ok;
  }
  const [beforeArg, afterArg, ...extra] = positionals;
  if (beforeArg === undefined || afterArg === undefined || extra.length > 0) {
    throw new SkillforgeError(
      "USAGE",
      "Give two benchmark folders, the earlier run first: skillforge compare <before-run> <after-run>.",
    );
  }
  if (values.out?.trim() === "") {
    throw new SkillforgeError("USAGE", "Give the folder to write to: --out <dir>.");
  }
  if (values.open && values.out === undefined) {
    throw new SkillforgeError(
      "USAGE",
      "--open opens compare.html, which only --out writes: add --out <dir>.",
    );
  }

  const beforeDir = path.resolve(ctx.cwd, beforeArg);
  const afterDir = path.resolve(ctx.cwd, afterArg);
  const outDir = values.out === undefined ? null : path.resolve(ctx.cwd, values.out);
  const before = await readBenchmark(beforeDir);
  const after = await readBenchmark(afterDir);
  if (samePath(await canonicalize(before.dir), await canonicalize(after.dir))) {
    throw new SkillforgeError(
      "USAGE",
      `Both arguments name ${before.dir}. Give the run before the change and the run after it.`,
    );
  }

  const generatedAt = new Date().toISOString();
  const beforeRun = await runToCompare(before, generatedAt);
  const afterRun = await runToCompare(after, generatedAt);
  const files = await filesOf(beforeRun, afterRun);
  const comparison = compareBenchmarks({
    before: beforeRun,
    after: afterRun,
    files,
    generatedAt,
  });
  const report: CompareReport = { comparison, files };

  let written: WrittenFiles | null = null;
  if (outDir !== null) {
    await checkOut(outDir, [before, after]);
    written = await writeComparison(outDir, report);
  }

  if (values.json) {
    ctx.io.stdout(`${JSON.stringify({ ...comparison, outputFiles: written }, null, 2)}\n`);
  } else {
    ctx.io.stdout(renderCompareConsole(report, written === null ? {} : { files: written }));
  }

  if (values.open && written !== null) {
    try {
      await ctx.open(written.html);
    } catch (error) {
      ctx.io.stderr(
        `warning: could not open the comparison (${oneLine(errorMessage(error), 300)}). Open ${written.html} in a browser yourself.\n`,
      );
    }
  }
  return ExitCode.Ok;
}

export const compareCommand: Command = {
  summary: "Compare two benchmark folders of the same kind, case by case, without one score.",
  run,
};
