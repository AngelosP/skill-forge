import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { assertFree } from "../../authoring/place.ts";
import { loadPromptTemplate } from "../../authoring/prompts.ts";
import { AuthoringRun } from "../../authoring/session.ts";
import { preflightGate } from "../../doctor/gate.ts";
import { DEFAULT_CERTAINTY_BAR, exampleDigest, partitionExamples } from "../../evals/certainty.ts";
import { loadExamples, styleNoteSha256 } from "../../evals/examples.ts";
import { DEFAULT_TIMEOUT_MS } from "../../evals/executor.ts";
import { DEFAULT_MAX_RUNS } from "../../evals/plan.ts";
import { createScrubber } from "../../evals/scrub.ts";
import { SessionTasteGrader, type TasteResult, tastePrompt } from "../../evals/taste-session.ts";
import { DEFAULT_MODEL } from "../../runtime/compat.ts";
import { resolveGitHubToken } from "../../runtime/isolation/env.ts";
import { describeLeftover, type Leftover } from "../../runtime/isolation/leftover.ts";
import { assertSafeSandboxRoot, defaultSandboxRoot } from "../../runtime/isolation/workspace.ts";
import {
  CERTAINTY_FILE,
  type Certainty,
  certaintySchema,
  MAX_CERTAINTY_BYTES,
  wilson95,
} from "../../schemas/certainty.ts";
import { loadSkill } from "../../skills/repository.ts";
import { ExitCode, errorMessage, SkillforgeError } from "../../utils/errors.ts";
import { writeJsonImmutable } from "../../utils/fs-safe.ts";
import { sha256Hex } from "../../utils/hash.ts";
import { canonicalize, isInside, samePath } from "../../utils/paths.ts";
import { redactText } from "../../utils/redact.ts";
import { usageErrors } from "../args.ts";
import type { Command } from "../context.ts";
import { listValues, parseTimeoutMs, parseWhole } from "../options.ts";
import { warningLine } from "../output.ts";

export const CERTAINTY_OPTIONS = {
  "anchor-count": { type: "string" },
  "min-held-aside": { type: "string" },
  "min-lower-bound": { type: "string" },
} as const;

export function certaintyBar(values: {
  "min-held-aside"?: string;
  "min-lower-bound"?: string;
}): Certainty["bar"] {
  const minHeldAside = parseWhole(
    "--min-held-aside",
    values["min-held-aside"],
    DEFAULT_CERTAINTY_BAR.minHeldAside,
  );
  const minLowerBound =
    values["min-lower-bound"] === undefined
      ? DEFAULT_CERTAINTY_BAR.minLowerBound
      : Number(values["min-lower-bound"]);
  if (
    minHeldAside < 1 ||
    minHeldAside > 300 ||
    !Number.isFinite(minLowerBound) ||
    minLowerBound < 0 ||
    minLowerBound > 1 ||
    values["min-lower-bound"]?.trim() === ""
  ) {
    throw new SkillforgeError(
      "USAGE",
      "The certainty bar needs --min-held-aside 1..300 and --min-lower-bound 0..1.",
    );
  }
  return { minHeldAside, minLowerBound };
}

export const CERTAINTY_HELP = `Usage: skillforge eval certainty <skilldir> --out <new-or-empty-folder> [options]

Measure each judge model against independent human-labelled held-aside examples. The first
--anchor-count examples (default 2) are guidance; every remaining example is judged alone without
its label or note. Duplicate outputs are refused. Repeats never increase the independent count.

Options:
  --model <id>             Judge model; repeat or comma-separate to compare models. Default ${DEFAULT_MODEL}.
  --anchor-count <n>       First n examples are anchors, in store order. Default 2.
  --repeats <n>            Judgments per held-aside example, 1..10. Default 1.
  --min-held-aside <n>     Proposed minimum independent examples. Default 20.
  --min-lower-bound <n>    Proposed minimum Wilson95 lower bound, 0..1. Default 0.8.
  --max-runs <n>           Cap models x held-aside examples x repeats. Default ${DEFAULT_MAX_RUNS}.
  --timeout <seconds>     Per-session limit. Default ${DEFAULT_TIMEOUT_MS / 1000}.
  --sandbox-root <dir>    Temporary workspaces.
  --out <dir>             Required, new or empty results folder.
  --dry-run               Exact plan; no sessions, sign-in or writes.
  --json                  Machine-readable result.
  -h, --help              Show help.

The bar is adjustable, not a guarantee. Agreement requires every repeat to match the human
label; a failed judgment counts as disagreement. No retries or fallback models.
Exit codes: 0 finished (even below bar), 2 usage, 3 invalid inputs, 4 environment,
5 failed/cancelled judgments or incomplete cleanup, 6 refused destination.
`;

export const certaintyCommand: Command = {
  summary: "Check AI taste judges against held-aside human examples.",
  async run(args, ctx) {
    const { values, positionals } = usageErrors(() =>
      parseArgs({
        args: [...args],
        allowPositionals: true,
        strict: true,
        options: {
          ...CERTAINTY_OPTIONS,
          model: { type: "string", multiple: true },
          repeats: { type: "string" },
          "max-runs": { type: "string" },
          timeout: { type: "string" },
          "sandbox-root": { type: "string" },
          out: { type: "string" },
          "dry-run": { type: "boolean" },
          json: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      }),
    );
    if (values.help) {
      ctx.io.stdout(CERTAINTY_HELP);
      return ExitCode.Ok;
    }
    if (positionals.length !== 1 || !positionals[0] || !values.out)
      throw new SkillforgeError(
        "USAGE",
        "Give one skill folder and --out; see eval certainty --help.",
      );
    const repeats = parseWhole("--repeats", values.repeats, 1);
    const maxRuns = parseWhole("--max-runs", values["max-runs"], DEFAULT_MAX_RUNS);
    const timeoutMs = parseTimeoutMs("--timeout", values.timeout, DEFAULT_TIMEOUT_MS);
    if (repeats < 1 || repeats > 10 || maxRuns < 1)
      throw new SkillforgeError(
        "USAGE",
        "--repeats must be 1..10 and --max-runs must be positive.",
      );
    const models =
      values.model === undefined ? [DEFAULT_MODEL] : [...new Set(listValues(values.model))];
    if (
      models.length === 0 ||
      models.length > 50 ||
      models.some((m) => !m.trim() || m.length > 200)
    )
      throw new SkillforgeError(
        "USAGE",
        "Choose 1..50 nonblank model ids of at most 200 characters.",
      );
    const bar = certaintyBar(values);
    const skill = await loadSkill(path.resolve(ctx.cwd, positionals[0]));
    const { store } = await loadExamples(skill.dir);
    const { anchors, heldAside } = partitionExamples(
      store,
      parseWhole("--anchor-count", values["anchor-count"], 2),
    );
    if (heldAside.length === 0)
      throw new SkillforgeError(
        "USAGE",
        "Certainty needs at least one held-aside example after the anchors.",
      );
    const sessions = models.length * heldAside.length * repeats;
    if (sessions > maxRuns)
      throw new SkillforgeError(
        "USAGE",
        `That plan is ${sessions} model sessions, above --max-runs ${maxRuns}.`,
      );
    const requestedOut = path.resolve(ctx.cwd, values.out);
    const out = await canonicalize(requestedOut);
    if (!samePath(out, requestedOut))
      throw new SkillforgeError("LINK_REFUSED", "--out must not pass through a link.");
    await assertFree(out);
    const sandboxRoot = await assertSafeSandboxRoot(
      path.resolve(ctx.cwd, values["sandbox-root"] ?? defaultSandboxRoot()),
      ctx.home,
    );
    if (
      isInside(skill.dir, out) ||
      isInside(skill.dir, sandboxRoot) ||
      isInside(out, sandboxRoot) ||
      isInside(sandboxRoot, out)
    )
      throw new SkillforgeError(
        "USAGE",
        "Certainty results, sandboxes and the source skill must not overlap.",
      );
    const template = await loadPromptTemplate("taste-judge");
    const guidance = {
      template,
      anchors,
      ...(store.styleNote === undefined ? {} : { styleNote: store.styleNote }),
    };
    for (const example of heldAside) tastePrompt(guidance, example);
    const record: Certainty = {
      schemaVersion: 1,
      skill: { name: skill.name },
      createdAt: new Date().toISOString(),
      judge: { promptSha256: sha256Hex(template) },
      styleNoteSha256: styleNoteSha256(store),
      anchors: anchors.map(exampleDigest),
      heldAside: heldAside.map((example) => ({
        ...exampleDigest(example),
        verdict: example.verdict,
      })),
      repeats,
      bar,
      results: [],
    };
    const largestRecord = {
      ...record,
      results: models.map((model) => ({
        model,
        examples: heldAside.map((example) => ({
          id: example.id,
          labels: Array.from({ length: repeats }, () => "not-me"),
          agrees: false,
        })),
        agreed: 0,
        total: heldAside.length,
        ...wilson95(0, heldAside.length),
        meetsBar: false,
      })),
    };
    // Reserve room for longer numeric spellings in the final statistics.
    if (
      Buffer.byteLength(JSON.stringify(largestRecord, null, 2)) + models.length * 200 >
      MAX_CERTAINTY_BYTES
    ) {
      throw new SkillforgeError(
        "USAGE",
        "The planned certainty record exceeds its 1 MiB limit; check fewer models per command or use fewer repeats.",
      );
    }
    const plan = {
      schemaVersion: 1,
      command: "eval certainty",
      dryRun: !!values["dry-run"],
      models,
      anchors: anchors.map((a) => a.id),
      heldAside: heldAside.length,
      repeats,
      sessions,
      maxRuns,
      bar,
      outDir: out,
    };
    if (values["dry-run"]) {
      ctx.io.stdout(
        values.json
          ? `${JSON.stringify(plan, null, 2)}\n`
          : `Certainty dry run: ${models.length} models x ${heldAside.length} held-aside examples x ${repeats} repeats = ${sessions} sessions.\nAnchors: ${anchors.map((a) => a.id).join(", ")}. No sessions started.\n`,
      );
      return ExitCode.Ok;
    }
    if (ctx.signal?.aborted)
      throw new SkillforgeError("CANCELLED", "Certainty was cancelled before it started.");
    const runtime = await ctx.loadRuntime();
    const token = resolveGitHubToken(ctx.env, ctx.platform);
    const leftovers: Leftover[] = [];
    const deps = {
      runner: runtime.runner,
      sdkVersion: runtime.sdkVersion,
      toolVersion: ctx.version,
      platform: ctx.platform,
      home: ctx.home,
      tokenSource: runtime.tokenSource,
      knownSecrets: token ? [token.token] : [],
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      onLeftover: (leftover: Leftover) => {
        leftovers.push(leftover);
      },
    };
    const gate = await preflightGate(
      deps,
      sandboxRoot,
      models[0] ?? DEFAULT_MODEL,
      undefined,
      models.slice(1).map((model) => ({ model, flag: "--model" })),
    );
    leftovers.push(...gate.leftovers);
    await assertFree(out);
    await mkdir(out, { recursive: true });
    const evidence: {
      model: string;
      id: string;
      repeat: number;
      label: TasteResult["label"];
      session: TasteResult["session"];
      error: string | null;
    }[] = [];
    let failed = false;
    let aborted = false;
    const scrub = createScrubber([
      { path: out, replacement: "<certainty>" },
      { path: sandboxRoot, replacement: "<sandbox>" },
      { path: ctx.home, replacement: "<home>" },
    ]);
    const cleanWarning = (warning: string) =>
      scrub(redactText(warning, { knownSecrets: deps.knownSecrets }));
    const warnings: string[] = gate.warnings.map(cleanWarning);
    for (const [modelIndex, model] of models.entries()) {
      if (aborted || ctx.signal?.aborted) {
        aborted = true;
        break;
      }
      const run = await AuthoringRun.start(
        deps,
        { model, timeoutMs, sandboxRoot, noun: "certainty judging session" },
        { baseDir: out, kind: "certainty", name: skill.name, id: `model-${modelIndex + 1}` },
      );
      const judge = new SessionTasteGrader(run, guidance);
      const examples: Certainty["results"][number]["examples"] = [];
      for (const example of heldAside) {
        const labels: TasteResult["label"][] = [];
        for (let repeat = 1; repeat <= repeats; repeat += 1) {
          if (aborted || ctx.signal?.aborted) {
            aborted = true;
            labels.push(null);
            continue;
          }
          const result = await judge.grade(`${example.id}-${repeat}`, {
            task: example.task,
            output: example.output,
          });
          labels.push(result.label);
          if (
            ctx.signal?.aborted ||
            (result.error instanceof SkillforgeError && result.error.code === "CANCELLED")
          ) {
            aborted = true;
          } else if (result.label === null) {
            failed = true;
          }
          if (result.error !== null)
            warnings.push(
              cleanWarning(
                `${model}, ${example.id}, repeat ${repeat}: ${errorMessage(result.error)}`,
              ),
            );
          evidence.push({
            model,
            id: example.id,
            repeat,
            label: result.label,
            session: result.session,
            error: result.error === null ? null : errorMessage(result.error),
          });
        }
        examples.push({
          id: example.id,
          labels,
          agrees: labels.every((label) => label === example.verdict),
        });
      }
      const agreed = examples.filter((e) => e.agrees).length;
      const stats = wilson95(agreed, heldAside.length);
      record.results.push({
        model,
        examples,
        agreed,
        total: heldAside.length,
        ...stats,
        meetsBar: heldAside.length >= bar.minHeldAside && stats.lowerBound >= bar.minLowerBound,
      });
      warnings.push(...run.warnings.map(cleanWarning));
    }
    await writeJsonImmutable(path.join(out, CERTAINTY_FILE), certaintySchema.parse(record));
    await writeJsonImmutable(path.join(out, "judgments.json"), {
      schemaVersion: 1,
      failed,
      aborted,
      planned: sessions,
      started: evidence.filter((e) => e.session !== null).length,
      judgments: evidence,
      warnings,
    });
    for (const warning of warnings) ctx.io.stderr(warningLine(warning));
    for (const leftover of leftovers) ctx.io.stderr(warningLine(describeLeftover(leftover)));
    const exitCode = failed || aborted || leftovers.length > 0 ? ExitCode.Incomplete : ExitCode.Ok;
    ctx.io.stdout(
      values.json
        ? `${JSON.stringify({ ...plan, exitCode, failed, aborted, warnings, certainty: record }, null, 2)}\n`
        : `${record.results.map((r) => `${r.model}: ${r.agreed}/${r.total} independent examples agree; Wilson95 ${(r.lowerBound * 100).toFixed(1)}–${(r.upperBound * 100).toFixed(1)}%; ${r.meetsBar ? "meets" : "below"} proposed bar.`).join("\n")}\nSaved ${path.join(out, CERTAINTY_FILE)}\n`,
    );
    return exitCode;
  },
};
