import { describe, expect, it } from "vitest";
import {
  benchmarkRelative,
  buildRunRecord,
  ISOLATION_DESCRIPTION,
  type RunRecordInput,
  skillFilesRead,
} from "../../src/evals/record.ts";
import type { MediationReport, ToolEventRecord } from "../../src/runtime/copilot/types.ts";
import { MAX_LISTED_CALLS } from "../../src/runtime/isolation/mediation.ts";
import { MAX_RECORDED_REJECTIONS, runRecordSchema } from "../../src/schemas/run.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { BENCHMARK, HASH_A, HASH_B, HASH_C } from "../support/records.ts";
import { agentResult } from "../support/results.ts";

const SKILL_DIR = "/runs/b1/candidate.snapshot/demo-skill";
const SKILL_MD = `${SKILL_DIR}/SKILL.md`;

const SNAPSHOT = {
  name: "demo-skill",
  treeSha256: HASH_A,
  skillMdSha256: HASH_B,
  dir: SKILL_DIR,
  files: [
    { relativePath: "SKILL.md", sha256: HASH_B, bytes: 10 },
    { relativePath: "references/Guide.md", sha256: HASH_C, bytes: 20 },
    { relativePath: "scripts/run.py", sha256: HASH_C, bytes: 30 },
  ],
};

function recordInput(overrides: Partial<RunRecordInput> = {}): RunRecordInput {
  return {
    benchmarkId: BENCHMARK,
    suiteId: "demo-suite",
    runId: `${BENCHMARK}/case-a/with_skill/trial-001`,
    evalId: "case-a",
    caseKind: "execution",
    arm: "with_skill",
    trial: 1,
    prompt: "Which items need reordering?",
    model: "claude-haiku-4.5",
    result: agentResult(),
    validity: { validForScoring: true, invalidReasons: [] },
    snapshot: SNAPSHOT,
    fixtureSha256: HASH_C,
    benchmarkDir: "/runs/b1",
    workspaceDir: "/sandbox/1a2b3c4d/ws",
    platform: "linux",
    environment: { os: "linux 6.1", node: "v26.0.0" },
    permissionsProfile: { policy: "sandboxed-write", toolsProfile: "read-write" },
    isolation: { sourceFixtureUnchanged: true, snapshotUnchanged: true },
    outputs: [],
    savedOutputs: new Set(),
    deletedFixtureFiles: [],
    eventsFile: "cases/case-a/with_skill/trial-001/events.jsonl",
    eventCount: 0,
    executorErrors: [],
    warnings: [],
    sandboxRemoved: true,
    ...overrides,
  };
}

function view(filePath: unknown, overrides: Partial<ToolEventRecord> = {}): ToolEventRecord {
  return {
    toolCallId: `call-${Math.random().toString(16).slice(2)}`,
    tool: "view",
    arguments: { path: filePath },
    startedAt: "2026-01-01T00:00:01.000Z",
    finishedAt: "2026-01-01T00:00:01.100Z",
    success: true,
    error: null,
    resultPreview: null,
    ...overrides,
  };
}

describe("benchmarkRelative", () => {
  it("makes a Windows path inside the benchmark folder relative, however it is spelled", () => {
    const dir = "C:\\Users\\jane\\runs\\b1";
    expect(
      benchmarkRelative(
        "C:\\Users\\jane\\runs\\b1\\candidate.snapshot\\demo\\SKILL.md",
        dir,
        "win32",
      ),
    ).toBe("candidate.snapshot/demo/SKILL.md");
    expect(
      benchmarkRelative("\\\\?\\c:\\USERS\\jane\\runs\\b1\\candidate.snapshot\\x", dir, "win32"),
    ).toBe("candidate.snapshot/x");
    expect(benchmarkRelative(dir, dir, "win32")).toBe(".");
  });

  it("leaves a path outside the folder, a lookalike sibling and a relative path alone", () => {
    const dir = "C:\\Users\\jane\\runs\\b1";
    for (const other of [
      "C:\\Users\\jane\\other\\x",
      "C:\\Users\\jane\\runs\\b10\\x",
      "SKILL.md",
    ]) {
      expect(benchmarkRelative(other, dir, "win32")).toBe(other);
    }
  });

  it("is case sensitive on POSIX", () => {
    expect(benchmarkRelative("/runs/b1/a/b.md", "/runs/b1", "linux")).toBe("a/b.md");
    expect(benchmarkRelative("/RUNS/b1/a/b.md", "/runs/b1", "linux")).toBe("/RUNS/b1/a/b.md");
  });
});

describe("skillFilesRead", () => {
  const read = (events: ToolEventRecord[], platform: NodeJS.Platform = "linux") =>
    skillFilesRead(events, SNAPSHOT, "/sandbox/1a2b3c4d/ws", platform);

  it("lists the snapshot files the model viewed, once each, in the order first read", () => {
    const events = [
      view(`${SKILL_DIR}/references/Guide.md`),
      view(SKILL_MD),
      view(`${SKILL_DIR}/references/Guide.md`),
      view(`${SKILL_DIR}/scripts/run.py`),
    ];
    expect(read(events)).toEqual(["references/Guide.md", "SKILL.md", "scripts/run.py"]);
  });

  it("ignores everything that is not a successful view of a file in the snapshot", () => {
    const events = [
      view(`${SKILL_DIR}/references/Guide.md`, { success: false, error: "denied" }),
      view(`${SKILL_DIR}/references/Guide.md`, { success: null }),
      view(`${SKILL_DIR}/references/Missing.md`),
      view(`${SKILL_DIR}/references`),
      view("/sandbox/1a2b3c4d/ws/inventory.csv"),
      view("./inventory.csv"),
      view("/runs/b1/candidate.snapshot/demo-skill-two/SKILL.md"),
      view(42),
      view(""),
      { ...view(SKILL_MD), arguments: null },
      { ...view(SKILL_MD), arguments: "SKILL.md" },
      { ...view(SKILL_MD), tool: "grep" },
      { ...view(SKILL_MD), tool: "glob" },
      { ...view(SKILL_MD), tool: "skill", arguments: { skill: "demo-skill" } },
    ];
    expect(read(events)).toEqual([]);
  });

  it("resolves a relative path against the workspace, so a path that climbs out and back in counts", () => {
    const events = [view("../../../runs/b1/candidate.snapshot/demo-skill/SKILL.md")];
    expect(read(events)).toEqual(["SKILL.md"]);
    expect(read([view("../../../elsewhere/demo-skill/SKILL.md")])).toEqual([]);
  });

  it("reports the spelling the snapshot uses when Windows paths differ only by case", () => {
    const win = skillFilesRead(
      [
        view("C:\\runs\\B1\\candidate.snapshot\\Demo-Skill\\REFERENCES\\guide.md"),
        view("\\\\?\\C:\\runs\\b1\\candidate.snapshot\\demo-skill\\skill.md"),
      ],
      { dir: "C:\\runs\\b1\\candidate.snapshot\\demo-skill", files: SNAPSHOT.files },
      "C:\\sandbox\\ws",
      "win32",
    );
    expect(win).toEqual(["references/Guide.md", "SKILL.md"]);
  });

  it("does not treat a path that differs only by case as the same file on POSIX", () => {
    expect(read([view(`${SKILL_DIR}/references/guide.md`)])).toEqual([]);
  });
});

describe("buildRunRecord", () => {
  it("produces a record the run schema accepts, carrying the identity and hashes", () => {
    const record = buildRunRecord(recordInput());
    expect(runRecordSchema.parse(record)).toEqual(record);
    expect(record).toMatchObject({
      runId: `${BENCHMARK}/case-a/with_skill/trial-001`,
      benchmarkId: BENCHMARK,
      suiteId: "demo-suite",
      evalId: "case-a",
      caseKind: "execution",
      arm: "with_skill",
      trial: 1,
      status: "completed",
      validForScoring: true,
      sdkVersion: "1.0.34",
      runtimeVersion: "1.0.112",
      protocolVersion: 3,
      skillName: "demo-skill",
      skillSha256: HASH_A,
      skillMdSha256: HASH_B,
      fixtureSha256: HASH_C,
      promptSha256: sha256Hex("Which items need reordering?"),
      eventsFile: "cases/case-a/with_skill/trial-001/events.jsonl",
      eventsRedacted: true,
    });
  });

  it("records the previous version's hashes and counts only reads of that snapshot", () => {
    const dir = "/runs/b1/baseline.snapshot/demo-skill";
    const snapshot = { ...SNAPSHOT, dir, treeSha256: HASH_C, skillMdSha256: HASH_A };
    const expected = { name: snapshot.name, skillMdPath: `${dir}/SKILL.md` };
    const result = agentResult({
      catalog: { ok: true, expected: [expected], actual: [], problems: [] },
      toolEvents: [view(`${SKILL_DIR}/references/Guide.md`), view(expected.skillMdPath)],
    });
    const record = buildRunRecord(
      recordInput({
        arm: "previous_skill",
        runId: `${BENCHMARK}/case-a/previous_skill/trial-001`,
        eventsFile: "cases/case-a/previous_skill/trial-001/events.jsonl",
        snapshot,
        result,
      }),
    );
    expect(runRecordSchema.parse(record)).toMatchObject({
      arm: "previous_skill",
      skillSha256: HASH_C,
      skillMdSha256: HASH_A,
      skillFilesRead: ["SKILL.md"],
      catalog: {
        expected: [{ name: "demo-skill", path: "baseline.snapshot/demo-skill/SKILL.md" }],
      },
    });
  });

  it("records no skill identity for the no-skill arm", () => {
    const record = buildRunRecord(
      recordInput({ arm: "without_skill", snapshot: null, fixtureSha256: null }),
    );
    expect(runRecordSchema.parse(record)).toEqual(record);
    expect(record.skillName).toBeNull();
    expect(record.skillSha256).toBeNull();
    expect(record.skillMdSha256).toBeNull();
    expect(record.skillFilesRead).toEqual([]);
  });

  it("keeps the exact skill.invoked evidence and writes snapshot paths relative to the benchmark", () => {
    const result = agentResult({
      status: "completed",
      activatedSkills: [
        {
          name: "demo-skill",
          path: SKILL_MD,
          contentSha256: HASH_B,
          timestamp: "2026-01-01T00:00:02.000Z",
          trigger: "agent-invoked",
          source: "project",
          eventId: "evt-7",
          invokedAtTurn: 1,
          matchesExpected: true,
        },
      ],
      activation: {
        verdict: "invoked",
        reason: "The model invoked the skill on its own.",
        expected: { name: "demo-skill", skillMdPath: SKILL_MD },
        matching: [],
        unrelated: [],
        firstToolCall: { tool: "glob", skill: null },
        firstToolVerdict: { verdict: "not_invoked", reason: "The first call was glob." },
      },
      catalog: {
        ok: true,
        expected: [{ name: "demo-skill", skillMdPath: SKILL_MD }],
        actual: [{ name: "demo-skill", path: SKILL_MD, source: "project", enabled: true }],
        problems: [],
      },
    });
    const record = buildRunRecord(recordInput({ result }));
    expect(record.activation).toEqual({
      verdict: "invoked",
      reason: "The model invoked the skill on its own.",
      firstToolCall: { tool: "glob", skill: null },
      firstToolVerdict: { verdict: "not_invoked", reason: "The first call was glob." },
    });
    expect(record.activatedSkills).toEqual([
      {
        name: "demo-skill",
        path: "candidate.snapshot/demo-skill/SKILL.md",
        contentSha256: HASH_B,
        timestamp: "2026-01-01T00:00:02.000Z",
        trigger: "agent-invoked",
        source: "project",
        eventId: "evt-7",
        invokedAtTurn: 1,
        matchesExpected: true,
      },
    ]);
    expect(record.catalog.expected).toEqual([
      { name: "demo-skill", path: "candidate.snapshot/demo-skill/SKILL.md" },
    ]);
    expect(record.catalog.actual[0]?.path).toBe("candidate.snapshot/demo-skill/SKILL.md");
  });

  it("maps the surface and token usage field by field, and keeps null for what was not read", () => {
    const withBoth = buildRunRecord(
      recordInput({
        result: agentResult({
          surface: {
            ok: true,
            tools: ["glob", "grep", "view"],
            mcpServers: [{ name: "github-mcp-server", status: "disabled", source: "builtin" }],
            problems: [],
          },
          tokenUsage: {
            input: 100,
            output: 20,
            total: 120,
            cacheRead: 10,
            cacheWrite: 0,
            apiCalls: 4,
            premiumRequests: 0.33,
            models: ["claude-haiku-4.5"],
          },
        }),
      }),
    );
    expect(runRecordSchema.parse(withBoth)).toEqual(withBoth);
    expect(withBoth.surface).toEqual({
      ok: true,
      tools: ["glob", "grep", "view"],
      mcpServers: [{ name: "github-mcp-server", status: "disabled", source: "builtin" }],
      problems: [],
    });
    expect(withBoth.tokenUsage?.premiumRequests).toBe(0.33);

    const neither = buildRunRecord(recordInput());
    expect(neither.surface).toBeNull();
    expect(neither.tokenUsage).toBeNull();
  });

  it("counts permission decisions and lists at most the first 50 rejections", () => {
    const decision = (n: number, decisionKind: "approve-once" | "reject") => ({
      at: "2026-01-01T00:00:03.000Z",
      kind: "shell",
      target: `cmd-${n}`,
      decision: decisionKind,
      reason: `reason ${n}`,
      managedApprovalRequired: false,
    });
    const decisions = [
      decision(0, "approve-once"),
      ...Array.from({ length: MAX_RECORDED_REJECTIONS + 3 }, (_, i) => decision(i + 1, "reject")),
    ];
    const record = buildRunRecord(
      recordInput({ result: agentResult({ permissionDecisions: decisions }) }),
    );
    expect(runRecordSchema.parse(record)).toEqual(record);
    expect(record.permissions).toMatchObject({
      total: MAX_RECORDED_REJECTIONS + 4,
      approved: 1,
      rejected: MAX_RECORDED_REJECTIONS + 3,
    });
    expect(record.permissions.rejections).toHaveLength(MAX_RECORDED_REJECTIONS);
    expect(record.permissions.rejections[0]).toEqual({
      kind: "shell",
      target: "cmd-1",
      reason: "reason 1",
    });
    expect(record.warnings).toContain(
      "3 further permission rejections are counted but not listed.",
    );
  });

  it("records what the file tools did without the policy being asked, and warns about writes in the session folder", () => {
    const mediation: MediationReport = {
      fileCalls: 7,
      mediated: 4,
      unmediated: { sessionFolder: 3, inScope: 0, outside: 0 },
      sessionFolderWrites: 2,
      calls: [
        { tool: "create", place: "session-folder", path: "/h/session-state/s1/files/a.md" },
        { tool: "view", place: "session-folder", path: "/h/session-state/s1/plan.md" },
      ],
    };

    const record = buildRunRecord(recordInput({ result: agentResult({ mediation }) }));

    expect(runRecordSchema.parse(record)).toEqual(record);
    expect(record.mediation).toEqual(mediation);
    expect(record.warnings).toEqual([
      "2 file-tool calls wrote into the runtime's own session folder, which is not collected as outputs.",
    ]);
  });

  it("does not warn when the runtime only read its session folder, or used nothing it was not asked about", () => {
    const readOnly: MediationReport = {
      fileCalls: 4,
      mediated: 0,
      unmediated: { sessionFolder: 4, inScope: 0, outside: 0 },
      sessionFolderWrites: 0,
      calls: [],
    };

    expect(
      buildRunRecord(recordInput({ result: agentResult({ mediation: readOnly }) })).warnings,
    ).toEqual([]);
    expect(buildRunRecord(recordInput()).warnings).toEqual([]);
  });

  it("still reads a record written before mediation was recorded, and refuses a malformed block", () => {
    const record = buildRunRecord(recordInput());
    const { mediation, ...older } = record;

    expect(mediation).toBeDefined();
    expect(runRecordSchema.parse(older)).toEqual(older);
    const refused = (block: unknown) => runRecordSchema.safeParse({ ...record, mediation: block });
    expect(refused({ ...mediation, fileCalls: -1 }).success).toBe(false);
    expect(refused({ ...mediation, extra: true }).success).toBe(false);
    expect(
      refused({ ...mediation, calls: [{ tool: "view", place: "nowhere", path: "x" }] }).success,
    ).toBe(false);
    expect(
      refused({ ...mediation, calls: [{ tool: "view", place: "outside", path: "x" }] }).success,
    ).toBe(true);
    const crowded = Array.from({ length: MAX_LISTED_CALLS + 1 }, () => ({
      tool: "view",
      place: "outside" as const,
      path: "x",
    }));
    expect(refused({ ...mediation, calls: crowded }).success).toBe(false);
    expect(refused({ ...mediation, calls: crowded.slice(1) }).success).toBe(true);
  });

  it("summarises tool calls, counting only a reported failure as failed", () => {
    const events = [
      view("a", { success: true }),
      view("b", { success: false, error: "no" }),
      view("c", { success: null, finishedAt: null }),
      view("d", { tool: "grep", success: true }),
      view("e", { tool: "__proto__", success: true }),
    ];
    const record = buildRunRecord(recordInput({ result: agentResult({ toolEvents: events }) }));
    expect(runRecordSchema.parse(record)).toEqual(record);
    expect(record.toolCalls.total).toBe(5);
    expect(record.toolCalls.failed).toBe(1);
    expect(Object.keys(record.toolCalls.byTool).sort()).toEqual([
      "__proto__ (renamed)",
      "grep",
      "view",
    ]);
    expect(record.toolCalls.byTool.view).toBe(3);
    expect(Object.values(record.toolCalls.byTool).reduce((a, b) => a + b, 0)).toBe(
      record.toolCalls.total,
    );
    expect(Object.getPrototypeOf(record.toolCalls.byTool)).toBe(Object.prototype);
  });

  it("lists the runner's error before the harness's own", () => {
    const record = buildRunRecord(
      recordInput({
        result: agentResult({
          status: "timed_out",
          error: { code: "TIMEOUT", message: "The run exceeded 180000 ms." },
        }),
        executorErrors: [{ code: "OUTPUT_TOO_LARGE", message: "big.bin is too large" }],
        validity: { validForScoring: false, invalidReasons: ["the run ended as timed_out"] },
      }),
    );
    expect(record.errors).toEqual([
      { code: "TIMEOUT", message: "The run exceeded 180000 ms." },
      { code: "OUTPUT_TOO_LARGE", message: "big.bin is too large" },
    ]);
    expect(record.validForScoring).toBe(false);
    expect(record.invalidReasons).toEqual(["the run ended as timed_out"]);
  });

  it("warns when the SDK's own list of invoked skills disagreed with the event stream", () => {
    const disagree = buildRunRecord(
      recordInput({
        result: agentResult({ activationCrossCheck: { agrees: false, rpcSkills: [] } }),
        warnings: ["a copy failed"],
      }),
    );
    expect(disagree.warnings).toEqual([
      "a copy failed",
      "The SDK's own list of invoked skills disagreed with the event stream (it reported: none).",
    ]);
    const agree = buildRunRecord(
      recordInput({
        result: agentResult({ activationCrossCheck: { agrees: true, rpcSkills: ["demo-skill"] } }),
      }),
    );
    expect(agree.warnings).toEqual([]);
  });

  it("records each output with whether it was saved, and the cleanup including the sandbox", () => {
    const outputs = [
      {
        relativePath: "report.json",
        absolutePath: "/sandbox/ws/report.json",
        sha256: HASH_A,
        bytes: 12,
        status: "created" as const,
      },
      {
        relativePath: "inventory.csv",
        absolutePath: "/sandbox/ws/inventory.csv",
        sha256: HASH_C,
        bytes: 99,
        status: "unchanged" as const,
      },
    ];
    const record = buildRunRecord(
      recordInput({
        outputs,
        savedOutputs: new Set(["report.json"]),
        deletedFixtureFiles: ["notes.txt"],
        sandboxRemoved: false,
      }),
    );
    expect(runRecordSchema.parse(record)).toEqual(record);
    expect(record.outputs).toEqual([
      { path: "report.json", sha256: HASH_A, bytes: 12, status: "created", saved: true },
      { path: "inventory.csv", sha256: HASH_C, bytes: 99, status: "unchanged", saved: false },
    ]);
    expect(record.deletedFixtureFiles).toEqual(["notes.txt"]);
    expect(record.cleanup).toEqual({
      disconnected: true,
      sessionDeleted: true,
      stopped: true,
      forced: false,
      errors: [],
      sandboxRemoved: false,
    });
  });

  it("records a run in which no runtime was started as having nothing to stop, and reads it back", () => {
    const record = buildRunRecord(
      recordInput({
        result: agentResult({
          status: "blocked",
          cleanup: {
            disconnected: false,
            sessionDeleted: false,
            stopped: null,
            forced: false,
            errors: [],
          },
        }),
      }),
    );
    expect(runRecordSchema.parse(record)).toEqual(record);
    expect(record.cleanup.stopped).toBeNull();
  });

  it("warns that a runtime that was not confirmed stopped may still be running, and only then", () => {
    const warningsFor = (cleanup: Partial<ReturnType<typeof agentResult>["cleanup"]>) =>
      buildRunRecord(
        recordInput({
          result: agentResult({
            cleanup: {
              disconnected: true,
              sessionDeleted: true,
              stopped: true,
              forced: false,
              errors: [],
              ...cleanup,
            },
          }),
        }),
      ).warnings;

    expect(warningsFor({ stopped: false, errors: ["stop: EPERM"] })).toEqual([
      "The runtime was not confirmed stopped, so a copilot process may still be running (stop: EPERM).",
    ]);
    expect(warningsFor({ stopped: true })).toEqual([]);
    expect(warningsFor({ stopped: true, forced: true, errors: ["stop: late"] })).toEqual([]);
    expect(warningsFor({ stopped: null })).toEqual([]);
  });

  it("states that the isolation is not an operating-system sandbox", () => {
    const record = buildRunRecord(recordInput());
    expect(record.environment.isolation).toBe(ISOLATION_DESCRIPTION);
    expect(ISOLATION_DESCRIPTION).toContain("not an operating-system sandbox");
    expect(record.isolation).toEqual({ sourceFixtureUnchanged: true, snapshotUnchanged: true });
    expect(record.permissionsProfile).toEqual({
      policy: "sandboxed-write",
      toolsProfile: "read-write",
    });
  });

  it("does not depend on the host's path rules", () => {
    const win = buildRunRecord(
      recordInput({
        platform: "win32",
        benchmarkDir: "C:\\runs\\b1",
        workspaceDir: "C:\\sandbox\\1a\\ws",
        snapshot: { ...SNAPSHOT, dir: "C:\\runs\\b1\\candidate.snapshot\\demo-skill" },
        result: agentResult({
          activatedSkills: [
            {
              name: "demo-skill",
              path: "C:\\runs\\b1\\candidate.snapshot\\demo-skill\\SKILL.md",
              contentSha256: HASH_B,
              timestamp: "2026-01-01T00:00:02.000Z",
              trigger: "agent-invoked",
              source: "project",
              eventId: "e1",
              invokedAtTurn: 1,
              matchesExpected: true,
            },
          ],
          toolEvents: [view("C:\\runs\\b1\\candidate.snapshot\\demo-skill\\SKILL.md")],
        }),
      }),
    );
    expect(win.activatedSkills[0]?.path).toBe("candidate.snapshot/demo-skill/SKILL.md");
    expect(win.skillFilesRead).toEqual(["SKILL.md"]);
  });
});
