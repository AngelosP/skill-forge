import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { vi } from "vitest";
import type { ExecuteDeps, ExecuteOptions } from "../../src/evals/executor.ts";
import { type LoadedSuite, loadSuite } from "../../src/evals/suite.ts";
import { CopilotRunner, type RunOutput } from "../../src/runtime/copilot/runner.ts";
import type {
  ActivatedSkill,
  AgentRunRequest,
  AgentRunResult,
  PreflightReport,
} from "../../src/runtime/copilot/types.ts";
import { type LoadedSkill, loadSkill } from "../../src/skills/repository.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { createFakePortFactory, type FakeConfig } from "./fake-port.ts";
import { agentResult, preflightReport } from "./results.ts";
import { type TempDirs, writeTree } from "./tmp.ts";

export const DEMO_MODEL = "claude-haiku-4.5";

const DESCRIPTION =
  "Use when the user asks for a demo report built from a CSV export. Writes report.json.";

/** A suite with two trigger cases and one execution case that reads a fixture and checks a file. */
export const DEMO_SUITE = {
  schemaVersion: 1,
  id: "demo-suite",
  skillName: "demo-skill",
  cases: [
    {
      id: "t-pos",
      kind: "trigger",
      prompt: "Build the demo report from the CSV export.",
      shouldInvoke: true,
    },
    { id: "t-neg", kind: "trigger", prompt: "What is the capital of France?", shouldInvoke: false },
    {
      id: "exec-1",
      kind: "execution",
      prompt: "Produce the demo report from data.csv.",
      fixture: "fixtures/data",
      expectedArtifacts: ["report.json"],
      assertions: [
        { id: "has-report", type: "file-exists", path: "report.json" },
        {
          id: "total-is-two",
          type: "json-equals",
          path: "report.json",
          pointer: "/total",
          expected: 2,
        },
      ],
    },
  ],
};

export interface Project {
  root: string;
  skill: LoadedSkill;
  suite: LoadedSuite;
  skillDir: string;
  suiteFile: string;
  /** The suite's fixture folder, which holds data.csv (two rows). */
  fixtureDir: string;
  /** Where benchmark folders are made; outside the skill, and not created until needed. */
  base: string;
  /** Where each trial's temporary workspace is made; not created until needed. */
  sandboxRoot: string;
  /** A stand-in for the user's home folder. */
  home: string;
}

export interface ProjectOptions {
  suite?: unknown;
  /** Keep the suite and its fixture next to the skill folder instead of inside its evals/ folder. */
  suiteOutsideSkill?: boolean;
}

/** A skill, a suite loaded from its evals/ folder (or from beside it), and a fixture. */
export async function makeProject(temp: TempDirs, options: ProjectOptions = {}): Promise<Project> {
  const root = await temp.make("exec");
  const skillDir = path.join(root, "skills", "demo-skill");
  const suiteDir = options.suiteOutsideSkill
    ? path.join(root, "suites")
    : path.join(skillDir, "evals");
  const suiteFile = path.join(suiteDir, "evals.json");
  await writeTree(skillDir, {
    "SKILL.md": `---\nname: demo-skill\ndescription: ${DESCRIPTION}\n---\n# Demo\n\nRead data.csv and write report.json with the number of rows as total.\n`,
  });
  await writeTree(suiteDir, {
    "evals.json": JSON.stringify(options.suite ?? DEMO_SUITE, null, 2),
    "fixtures/data/data.csv": "sku,qty\nA,1\nB,2\n",
  });
  const home = path.join(root, "home");
  await mkdir(home, { recursive: true });
  return {
    root,
    skillDir,
    suiteFile,
    fixtureDir: path.join(suiteDir, "fixtures", "data"),
    skill: await loadSkill(skillDir),
    suite: await loadSuite(suiteFile, { skillName: "demo-skill" }),
    base: path.join(root, "runs"),
    sandboxRoot: path.join(root, "sandbox"),
    home,
  };
}

/** An earlier version of the demo skill (or of a skill named `name`), in a folder of its own. */
export async function makeBaseline(
  project: Project,
  { name = "demo-skill", body = "# Demo\n\nRead data.csv and write report.json.\n" } = {},
): Promise<LoadedSkill> {
  const dir = path.join(project.root, "versions", "v1", name);
  await writeTree(dir, {
    "SKILL.md": `---\nname: ${name}\ndescription: ${DESCRIPTION}\n---\n${body}`,
  });
  return loadSkill(dir);
}

export function executeOptions(
  project: Project,
  overrides: Partial<ExecuteOptions> = {},
): ExecuteOptions {
  return {
    skill: project.skill,
    suite: project.suite,
    kind: "eval",
    baseDir: project.base,
    model: DEMO_MODEL,
    repeats: 1,
    seed: 7,
    concurrency: 1,
    timeoutMs: 5_000,
    maxRuns: 60,
    arms: ["with_skill", "without_skill"],
    selection: { caseIds: [], tags: [] },
    sandboxRoot: project.sandboxRoot,
    ...overrides,
  };
}

export function executeDeps(
  project: Project,
  runner: ExecuteDeps["runner"],
  overrides: Partial<ExecuteDeps> = {},
): ExecuteDeps {
  return {
    runner,
    sdkVersion: "1.0.34",
    toolVersion: "0.0.0-test",
    environment: { os: "test-os", node: "v0.0.0" },
    platform: process.platform,
    home: project.home,
    ...overrides,
  };
}

export type RunHandler = (
  request: AgentRunRequest,
  call: number,
) => Promise<AgentRunResult | RunOutput>;

/** A runner whose sessions are whatever `handler` makes of each request. */
export function stubRunner(handler: RunHandler, report: PreflightReport = preflightReport()) {
  const requests: AgentRunRequest[] = [];
  const preflight = vi.fn(async (_request: unknown) => report);
  const runner = {
    run: async (request: AgentRunRequest): Promise<RunOutput> => {
      const call = requests.length;
      requests.push(request);
      const produced = await handler(request, call);
      return "rawEvents" in produced ? produced : { result: produced, rawEvents: [] };
    },
    preflight,
  } satisfies ExecuteDeps["runner"];
  return { runner, requests, preflight };
}

/** What the runtime would report for a run of `request`, with the skill used or not. */
export function runResult(
  request: AgentRunRequest,
  invoked: boolean,
  overrides: Partial<AgentRunResult> = {},
): AgentRunResult {
  const expected = request.expectedSkill ?? null;
  const evidence: ActivatedSkill[] =
    invoked && expected
      ? [
          {
            name: expected.name,
            path: expected.skillMdPath,
            contentSha256: sha256Hex("skill text"),
            timestamp: "2026-01-01T00:00:01.000Z",
            trigger: "agent-invoked",
            source: "custom",
            eventId: "evt-1",
            invokedAtTurn: 1,
            matchesExpected: true,
          },
        ]
      : [];
  const verdict = evidence.length > 0 ? "invoked" : "not_invoked";
  const reason =
    evidence.length > 0
      ? "The model invoked the skill."
      : "The run completed and no skill was invoked.";
  return agentResult({
    runId: request.runId,
    activatedSkills: evidence,
    activation: {
      verdict,
      reason,
      expected,
      matching: evidence,
      unrelated: [],
      firstToolCall:
        evidence.length > 0 && expected ? { tool: "skill", skill: expected.name } : null,
      firstToolVerdict: { verdict, reason },
    },
    catalog: {
      ok: true,
      expected: [...request.expectedCatalog],
      actual: request.expectedCatalog.map((entry) => ({
        name: entry.name,
        path: entry.skillMdPath,
        source: "custom",
        enabled: true,
      })),
      problems: [],
    },
    ...overrides,
  });
}

/** The real runner on a scripted fake runtime, with limits generous enough for a loaded machine. */
export function fakeRuntime(config: FakeConfig = {}) {
  const fake = createFakePortFactory(config);
  const runner = new CopilotRunner({
    portFactory: fake.factory,
    sdkVersion: "1.0.34",
    env: { PATH: "C:\\Windows" },
    limits: {
      abortTimeoutMs: 1_000,
      rpcTimeoutMs: 1_000,
      disconnectTimeoutMs: 1_000,
      deleteTimeoutMs: 1_000,
      stopTimeoutMs: 1_000,
      forceStopTimeoutMs: 1_000,
    },
  });
  return { runner, fake };
}

/** The names in a folder, sorted; an empty list when it does not exist. */
export async function listDir(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).toSorted();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
