import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { serializeEvents } from "../../src/runtime/copilot/events.ts";
import type {
  AgentRunRequest,
  AgentRunResult,
  PortEvent,
  PortFactory,
} from "../../src/runtime/copilot/types.ts";
import { createCopilotRunner } from "../../src/runtime/create-runner.ts";
import {
  collectOutputs,
  type OutputFile,
  prepareRun,
} from "../../src/runtime/isolation/workspace.ts";
import { type LoadedSkill, loadSkill, snapshotSkill } from "../../src/skills/repository.ts";

/** Opt-in: these tests start real Copilot runtimes and consume model usage. */
export const LIVE = process.env.SKILLFORGE_LIVE === "1";
export const MODEL = process.env.SKILLFORGE_LIVE_MODEL ?? "claude-haiku-4.5";

export const PROJECT_ROOT = path.resolve(import.meta.dirname, "..", "..");
export const SKILL_NAME = "stock-level-report";
export const EXAMPLE_ROOT = path.join(PROJECT_ROOT, "examples", "stock-level-report");
/** The example skill as authored. Its evals/ folder holds the answers, so the model never gets this path. */
export const EXAMPLE_SKILL_DIR = path.join(EXAMPLE_ROOT, "skills", SKILL_NAME);
export const FIXTURE = path.join(EXAMPLE_SKILL_DIR, "evals", "fixtures", "inventory.csv");
export const EVIDENCE_DIR = path.join(PROJECT_ROOT, ".skillforge", "runs", "live-smoke");

/** Copies the example skill to `<root>/<name>` the way a benchmark does, without its evals/ folder. */
export async function snapshotExample(root: string): Promise<LoadedSkill> {
  return snapshotSkill(await loadSkill(EXAMPLE_SKILL_DIR), root);
}

export const PROMPTS = {
  positive:
    "Our warehouse export is in inventory.csv in this folder. Which items are running low and need reordering? Please put together the report.",
  nearMiss:
    "Convert inventory.csv into a Markdown table I can paste into our wiki. Save it as inventory.md.",
} as const;

export interface LiveRunOptions {
  name: string;
  prompt: string;
  withSkill?: boolean;
  activationMode?: AgentRunRequest["activationMode"];
  model?: string;
  maxWallTimeMs?: number;
  startupTimeoutMs?: number;
  permissionPolicy?: AgentRunRequest["permissionPolicy"];
  toolsProfile?: AgentRunRequest["toolsProfile"];
  signal?: AbortSignal;
  /** Overrides the environment the runner is built from, for example to supply a bad token. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Interposes on the real SDK port, for example to fire the signal at a chosen step. */
  wrapPort?: (factory: PortFactory) => PortFactory;
}

export interface LiveRunOutput {
  result: AgentRunResult;
  rawEvents: PortEvent[];
  outputs: OutputFile[];
  /** Text of each collected output file, keyed by relative path. */
  outputText: Record<string, string>;
  evidenceDir: string;
  /** The workspace the run asked the session to work in; it is deleted by the time the run returns. */
  workspaceDir: string;
}

/** Runs one real session through the production runner, then collects and stores the evidence. */
export async function liveRun(options: LiveRunOptions): Promise<LiveRunOutput> {
  const withSkill = options.withSkill ?? true;
  const { runner } = createCopilotRunner({
    ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}),
    ...(options.wrapPort ? { wrapPort: options.wrapPort } : {}),
  });
  const prepared = await prepareRun({ fixturePath: FIXTURE });
  const skillRoot = await mkdtemp(path.join(tmpdir(), "skillforge-live-skill-"));
  try {
    const copy = await snapshotExample(skillRoot);
    const skill = { name: SKILL_NAME, skillMdPath: copy.skillMdPath };
    const request: AgentRunRequest = {
      runId: `live-${options.name}`,
      prompt: options.prompt,
      workspaceDir: prepared.workspaceDir,
      runtimeHomeDir: prepared.runtimeHomeDir,
      model: options.model ?? MODEL,
      skillPaths: withSkill ? [skillRoot] : [],
      expectedCatalog: withSkill ? [skill] : [],
      ...(withSkill ? { expectedSkill: skill } : {}),
      ...(options.activationMode ? { activationMode: options.activationMode } : {}),
      maxWallTimeMs: options.maxWallTimeMs ?? 180_000,
      ...(options.startupTimeoutMs ? { startupTimeoutMs: options.startupTimeoutMs } : {}),
      permissionPolicy: options.permissionPolicy ?? "sandboxed-write",
      toolsProfile: options.toolsProfile ?? "read-write",
      ...(options.signal ? { signal: options.signal } : {}),
    };
    const { result, rawEvents } = await runner.run(request);
    const outputs = await collectOutputs(prepared.workspaceDir, prepared.fixture.files);
    const outputText: Record<string, string> = {};
    for (const file of outputs) {
      if (file.status !== "unchanged" && file.bytes < 200_000) {
        outputText[file.relativePath] = await readFile(file.absolutePath, "utf8");
      }
    }
    const evidenceDir = path.join(EVIDENCE_DIR, options.name);
    await rm(evidenceDir, { recursive: true, force: true });
    await mkdir(evidenceDir, { recursive: true });
    await writeFile(path.join(evidenceDir, "events.jsonl"), serializeEvents(rawEvents), "utf8");
    await writeFile(
      path.join(evidenceDir, "result.json"),
      `${JSON.stringify({ result, outputs: outputs.map(({ absolutePath: _drop, ...rest }) => rest) }, null, 2)}\n`,
      "utf8",
    );
    for (const [relativePath, text] of Object.entries(outputText)) {
      const target = path.join(evidenceDir, "outputs", relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text, "utf8");
    }
    const line = summarize(options.name, result, outputs);
    await writeFile(path.join(evidenceDir, "summary.txt"), `${line}\n`, "utf8");
    console.log(line);
    return {
      result,
      rawEvents,
      outputs,
      outputText,
      evidenceDir,
      workspaceDir: request.workspaceDir,
    };
  } finally {
    await prepared.cleanup();
    await rm(skillRoot, { recursive: true, force: true });
  }
}

function summarize(name: string, result: AgentRunResult, outputs: readonly OutputFile[]): string {
  const usage = result.tokenUsage;
  return (
    `[live:${name}] status=${result.status} verdict=${result.activation.verdict} ` +
    `activated=${JSON.stringify(result.activatedSkills.map((s) => `${s.name}(${s.trigger})`))} ` +
    `wall=${result.wallTimeMs}ms startup=${result.startupMs}ms ` +
    `tokens=${usage ? `${usage.input}in/${usage.output}out` : "n/a"} ` +
    `premium=${usage?.premiumRequests ?? "n/a"} calls=${usage?.apiCalls ?? "n/a"} ` +
    `error=${result.error ? `${result.error.code}: ${result.error.message}` : "-"} ` +
    `outputs=${JSON.stringify(outputs.map((o) => `${o.relativePath}:${o.status}`))} ` +
    `cleanup=${JSON.stringify(result.cleanup)}`
  );
}
