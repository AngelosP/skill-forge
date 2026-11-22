import { mkdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PermissionDecisionRecord, ToolEventRecord } from "../../src/runtime/copilot/types.ts";
import {
  createPermissionHandler,
  decidePermission,
  type PermissionScope,
  TOOL_PROFILES,
  writesOutsideWorkspace,
} from "../../src/runtime/isolation/permissions.ts";
import { recordRealpathCalls } from "../support/fs-stub.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temps = new TempDirs();
let root: string;
let workspace: string;
let snapshot: string;
let outside: string;

function scope(policy: PermissionScope["policy"] = "sandboxed-write"): PermissionScope {
  return { policy, workspaceDir: workspace, readOnlyRoots: [snapshot] };
}

beforeEach(async () => {
  root = await temps.make("perm");
  workspace = path.join(root, "ws");
  snapshot = path.join(root, "snap", "my-skill");
  outside = path.join(root, "outside");
  await writeTree(workspace, { "data/in.csv": "a,b\n", "note.txt": "x" });
  await writeTree(snapshot, { "SKILL.md": "---\nname: my-skill\n---\n" });
  await writeTree(outside, { "secret.txt": "s" });
});

afterEach(async () => {
  await temps.cleanup();
});

describe("decidePermission: reads", () => {
  it("approves reads inside the workspace and inside a read-only skill root", async () => {
    for (const target of [
      path.join(workspace, "data", "in.csv"),
      workspace,
      path.join(snapshot, "SKILL.md"),
    ]) {
      const outcome = await decidePermission({ kind: "read", path: target }, scope("read-only"));
      expect(outcome.result).toEqual({ kind: "approve-once" });
    }
  });

  it("rejects reads outside, including the parent, siblings and a look-alike prefix", async () => {
    const lookalike = `${workspace}-evil`;
    await mkdir(lookalike, { recursive: true });
    for (const target of [
      root,
      path.parse(root).root,
      path.join(outside, "secret.txt"),
      lookalike,
      path.join(workspace, "..", "outside", "secret.txt"),
    ]) {
      const outcome = await decidePermission({ kind: "read", path: target }, scope());
      expect(outcome.result.kind, target).toBe("reject");
    }
  });

  it("resolves relative paths against the workspace, not the process directory", async () => {
    const inside = await decidePermission({ kind: "read", path: "data/in.csv" }, scope());
    expect(inside.result.kind).toBe("approve-once");
    const escaping = await decidePermission(
      { kind: "read", path: "../outside/secret.txt" },
      scope(),
    );
    expect(escaping.result.kind).toBe("reject");
  });

  it("rejects a read with no usable path", async () => {
    expect((await decidePermission({ kind: "read" }, scope())).result.kind).toBe("reject");
    expect((await decidePermission({ kind: "read", path: "" }, scope())).result.kind).toBe(
      "reject",
    );
    expect((await decidePermission({ kind: "read", path: 42 }, scope())).result.kind).toBe(
      "reject",
    );
  });

  it("rejects a junction inside the workspace that points outside", async () => {
    const link = path.join(workspace, "escape");
    expect(await tryLinkDir(outside, link, "junction")).toBe(true);
    const viaLink = await decidePermission(
      { kind: "read", path: path.join(link, "secret.txt") },
      scope(),
    );
    expect(viaLink.result.kind).toBe("reject");
    const write = await decidePermission(
      { kind: "write", fileName: path.join(link, "new.txt") },
      scope(),
    );
    expect(write.result.kind).toBe("reject");
  });
});

describe("decidePermission: writes", () => {
  it("approves writes inside the workspace only under sandboxed-write", async () => {
    const target = path.join(workspace, "out", "report.json");
    expect((await decidePermission({ kind: "write", fileName: target }, scope())).result).toEqual({
      kind: "approve-once",
    });
    const readOnly = await decidePermission(
      { kind: "write", fileName: target },
      scope("read-only"),
    );
    expect(readOnly.result.kind).toBe("reject");
    expect(readOnly.record.reason).toContain("read-only");
  });

  it("rejects writes outside the workspace, in a skill snapshot, and by traversal", async () => {
    for (const fileName of [
      path.join(outside, "new.txt"),
      path.join(snapshot, "SKILL.md"),
      path.join(workspace, "..", "escape.txt"),
      "../escape.txt",
      path.join(root, "ws-evil", "x.txt"),
    ]) {
      const outcome = await decidePermission({ kind: "write", fileName }, scope());
      expect(outcome.result.kind, fileName).toBe("reject");
    }
  });

  it("rejects a write with no file name", async () => {
    expect((await decidePermission({ kind: "write" }, scope())).result.kind).toBe("reject");
  });
});

describe("decidePermission: everything else fails closed", () => {
  it.each([
    "shell",
    "url",
    "mcp",
    "memory",
    "custom-tool",
    "hook",
    "extension-management",
    "workflow",
    "brand-new-kind",
  ])("rejects %s", async (kind) => {
    const outcome = await decidePermission({ kind, path: workspace }, scope());
    expect(outcome.result.kind).toBe("reject");
    expect(outcome.record.decision).toBe("reject");
  });

  it("rejects managed-approval requests even for an in-workspace read", async () => {
    const outcome = await decidePermission(
      { kind: "read", path: path.join(workspace, "note.txt"), managedApprovalRequired: true },
      scope(),
    );
    expect(outcome.result.kind).toBe("reject");
    expect(outcome.record.managedApprovalRequired).toBe(true);
  });

  it("refuses trusted-full for every request, including a harmless read", async () => {
    const outcome = await decidePermission(
      { kind: "read", path: path.join(workspace, "note.txt") },
      scope("trusted-full"),
    );
    expect(outcome.result.kind).toBe("reject");
    expect(outcome.record.reason).toContain("no OS-level sandbox");
  });

  it("only ever returns approve-once or reject, never a persistent approval", async () => {
    const requests = [
      { kind: "read", path: path.join(workspace, "note.txt") },
      { kind: "write", fileName: path.join(workspace, "a.txt") },
      { kind: "shell" },
      { kind: "url" },
      { kind: "mystery" },
    ];
    for (const request of requests) {
      const { result } = await decidePermission(request, scope());
      expect(["approve-once", "reject"]).toContain(result.kind);
    }
  });

  it("explains every rejection in the feedback returned to the model", async () => {
    const outcome = await decidePermission({ kind: "shell", fullCommandText: "dir" }, scope());
    expect(outcome.result).toMatchObject({ kind: "reject" });
    expect((outcome.result as { feedback: string }).feedback).toContain("shell");
    expect(outcome.record.target).toBe("dir");
  });
});

describe("createPermissionHandler", () => {
  it("records every decision with a timestamp, in order", async () => {
    const log: PermissionDecisionRecord[] = [];
    const handler = createPermissionHandler(
      scope(),
      log,
      () => new Date("2026-01-02T03:04:05.000Z"),
    );
    await handler({ kind: "read", path: path.join(workspace, "note.txt") });
    await handler({ kind: "shell", fullCommandText: "rm -rf /" });
    expect(log.map((r) => [r.kind, r.decision])).toEqual([
      ["read", "approve-once"],
      ["shell", "reject"],
    ]);
    expect(log[0]?.at).toBe("2026-01-02T03:04:05.000Z");
  });

  it("fails closed when evaluating a request throws", async () => {
    const log: PermissionDecisionRecord[] = [];
    const handler = createPermissionHandler(scope(), log);
    // realpath rejects a NUL byte with a non-ENOENT error, which the policy must not let escape.
    const result = await handler({ kind: "read", path: path.join(workspace, "bad\0name.txt") });
    expect(result.kind).toBe("reject");
    expect(log).toHaveLength(1);
    expect(log[0]?.decision).toBe("reject");
    expect(log[0]?.reason).toContain("policy evaluation failed");
  });

  it("never throws, even when the request object itself is hostile", async () => {
    const log: PermissionDecisionRecord[] = [];
    const handler = createPermissionHandler(scope(), log);
    const hostile = {
      get kind(): string {
        throw new Error("kind boom");
      },
      get path(): string {
        throw new Error("path boom");
      },
      get managedApprovalRequired(): boolean {
        throw new Error("managed boom");
      },
    };
    const result = await handler(hostile);
    expect(result.kind).toBe("reject");
    expect(log).toHaveLength(1);
    expect(log[0]?.kind).toBe("unknown");
    expect(log[0]?.target).toBeNull();
  });
});

describe("writesOutsideWorkspace", () => {
  let calls = 0;
  function toolEvent(tool: string, args: unknown, success: boolean | null = true): ToolEventRecord {
    calls += 1;
    return {
      toolCallId: `call-${calls}`,
      tool,
      arguments: args,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: success === null ? null : "2026-01-01T00:00:01.000Z",
      success,
      error: success === false ? "failed" : null,
      resultPreview: null,
    };
  }
  const create = (target: unknown, success: boolean | null = true) =>
    toolEvent("create", { path: target, file_text: "x" }, success);

  it("lists what create and edit wrote outside the workspace, as the model named it", async () => {
    const sessionFile = path.join(root, "home", "session-state", "abc", "files", "questions.json");
    const secret = path.join(outside, "secret.txt");
    const events = [
      create(sessionFile),
      toolEvent("edit", { path: secret, old_str: "s", new_str: "t" }),
      create("../escape.txt"),
      create("/questions.json"),
    ];

    expect(await writesOutsideWorkspace(events, workspace)).toEqual([
      sessionFile,
      secret,
      "../escape.txt",
      "/questions.json",
    ]);
  });

  it("does not list a write inside the workspace, however the path is written", async () => {
    const events = [
      create("out.json"),
      create("./nested/new.md"),
      create("data/../note.txt"),
      create(path.join(workspace, "data", "fresh.csv")),
    ];

    expect(await writesOutsideWorkspace(events, workspace)).toEqual([]);
  });

  it("does not list a write that failed or never finished", async () => {
    const events = [
      create(path.join(outside, "a.txt"), false),
      create(path.join(outside, "b.txt"), null),
    ];

    expect(await writesOutsideWorkspace(events, workspace)).toEqual([]);
  });

  it("ignores tools that only read, and calls it cannot read a path from", async () => {
    const elsewhere = path.join(outside, "secret.txt");
    const events = [
      toolEvent("view", { path: elsewhere }),
      toolEvent("grep", { path: elsewhere, pattern: "x" }),
      toolEvent("skill", { skill: "my-skill" }),
      toolEvent("create", null),
      toolEvent("create", "a string"),
      toolEvent("create", { file_text: "no path" }),
      toolEvent("create", { path: "" }),
      toolEvent("create", { path: 42 }),
    ];

    expect(await writesOutsideWorkspace(events, workspace)).toEqual([]);
  });

  it("names a path once, however many times it was written", async () => {
    const target = path.join(outside, "twice.txt");

    expect(await writesOutsideWorkspace([create(target), create(target)], workspace)).toEqual([
      target,
    ]);
  });

  it("counts a write through a junction that leads out of the workspace", async () => {
    const link = path.join(workspace, "escape");
    expect(await tryLinkDir(outside, link, "junction")).toBe(true);
    const target = path.join(link, "new.txt");

    expect(await writesOutsideWorkspace([create(target)], workspace)).toEqual([target]);
  });

  it("lists a path that cannot be checked, because it cannot be shown to be inside", async () => {
    const events = [create("bad\0name.txt"), create("fine.txt")];

    expect(await writesOutsideWorkspace(events, workspace)).toEqual(["bad\0name.txt"]);
  });

  it.skipIf(process.platform !== "win32")(
    "lists a network path without asking the file system about it",
    async () => {
      const realpaths = recordRealpathCalls();
      try {
        const target = "\\\\host.invalid\\share\\answer.txt";

        expect(await writesOutsideWorkspace([create(target)], workspace)).toEqual([target]);
        expect(realpaths.calls.filter((call) => /^[\\/]{2}/.test(call))).toEqual([]);
      } finally {
        realpaths.restore();
      }
    },
  );
});

describe.skipIf(process.platform !== "win32")("Windows path spellings", () => {
  let realpaths: ReturnType<typeof recordRealpathCalls>;

  beforeEach(() => {
    realpaths = recordRealpathCalls();
  });

  afterEach(() => {
    realpaths.restore();
  });

  const networkLookups = () => realpaths.calls.filter((call) => /^[\\/]{2}/.test(call));

  const REMOTE = [
    "\\\\host.invalid\\share\\secret.txt",
    "//host.invalid/share/secret.txt",
    "\\\\?\\UNC\\host.invalid\\share\\secret.txt",
    "\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\secret.txt",
    "\\\\.\\pipe\\skillforge-test",
  ];

  it("watches the file system: a decision about a local path asks it", async () => {
    await decidePermission({ kind: "read", path: path.join(workspace, "note.txt") }, scope());

    expect(realpaths.calls.length).toBeGreaterThan(0);
  });

  it("approves a local path written with the extended-length prefix the runtime uses", async () => {
    const target = `\\\\?\\${path.join(workspace, "note.txt")}`;

    const outcome = await decidePermission({ kind: "read", path: target }, scope());

    expect(outcome.result.kind).toBe("approve-once");
  });

  it("rejects a network or device path without ever asking the file system about it", async () => {
    for (const target of REMOTE) {
      const read = await decidePermission({ kind: "read", path: target }, scope());
      expect(read.result.kind, `read ${target}`).toBe("reject");
      const write = await decidePermission({ kind: "write", fileName: target }, scope());
      expect(write.result.kind, `write ${target}`).toBe("reject");
    }

    expect(networkLookups()).toEqual([]);
  });

  it("judges a network path by its spelling alone when it names a place under a root", async () => {
    const remoteSnapshot = "\\\\nas.invalid\\share\\runs\\candidate.snapshot\\my-skill";
    const remoteScope: PermissionScope = {
      policy: "sandboxed-write",
      workspaceDir: workspace,
      readOnlyRoots: [remoteSnapshot],
    };

    const inside = await decidePermission(
      { kind: "read", path: `${remoteSnapshot}\\SKILL.md` },
      remoteScope,
    );
    expect(inside.result.kind).toBe("approve-once");

    for (const target of [
      "\\\\nas.invalid\\share\\runs\\other\\SKILL.md",
      "\\\\attacker.invalid\\share\\runs\\candidate.snapshot\\my-skill\\SKILL.md",
      `${remoteSnapshot}\\..\\..\\other\\SKILL.md`,
    ]) {
      const outcome = await decidePermission({ kind: "read", path: target }, remoteScope);
      expect(outcome.result.kind, target).toBe("reject");
    }

    expect(
      networkLookups().filter((call) => !/^\\\\nas\.invalid\\share(\\|$)/i.test(call)),
    ).toEqual([]);
  });

  it("does not approve a write into a folder that differs from the workspace by a Kelvin sign", async () => {
    const real = path.join(root, "skillforge");
    const lookalike = path.join(root, "s\u212Aillforge");
    await mkdir(real);
    // NTFS keeps the two names apart; an EEXIST here would mean this volume folds them.
    await mkdir(lookalike);
    const kelvinScope: PermissionScope = {
      policy: "sandboxed-write",
      workspaceDir: real,
      readOnlyRoots: [],
    };

    const inside = await decidePermission(
      { kind: "write", fileName: path.join(real, "ok.txt") },
      kelvinScope,
    );
    const outsideWrite = await decidePermission(
      { kind: "write", fileName: path.join(lookalike, "x.txt") },
      kelvinScope,
    );

    expect(inside.result.kind).toBe("approve-once");
    expect(outsideWrite.result.kind).toBe("reject");
  });
});

describe("TOOL_PROFILES", () => {
  it("never offers shell, web, MCP or sub-agent tools", () => {
    const forbidden = [
      "powershell",
      "read_powershell",
      "stop_powershell",
      "list_powershell",
      "web_fetch",
      "task",
      "read_agent",
      "list_agents",
      "write_agent",
    ];
    for (const tools of Object.values(TOOL_PROFILES)) {
      for (const name of forbidden) expect(tools).not.toContain(name);
      expect(tools).toContain("skill");
    }
  });

  it("only the read-write profile can create or edit files", () => {
    expect(TOOL_PROFILES["read-only"]).not.toContain("create");
    expect(TOOL_PROFILES["read-only"]).not.toContain("edit");
    expect(TOOL_PROFILES["read-write"]).toContain("create");
    expect(TOOL_PROFILES["read-write"]).toContain("edit");
  });
});
