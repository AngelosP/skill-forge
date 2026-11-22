import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolEventRecord } from "../../src/runtime/copilot/types.ts";
import {
  assessMediation,
  MAX_LISTED_CALLS,
  type MediationScope,
} from "../../src/runtime/isolation/mediation.ts";
import { recordRealpathCalls } from "../support/fs-stub.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temps = new TempDirs();
let root: string;
let workspace: string;
let snapshot: string;
let sessionState: string;
let outside: string;
let scope: MediationScope;

beforeEach(async () => {
  root = await temps.make("mediation");
  workspace = path.join(root, "ws");
  snapshot = path.join(root, "snap", "my-skill");
  sessionState = path.join(root, "home", "session-state");
  outside = path.join(root, "outside");
  await writeTree(workspace, { "data/in.csv": "a,b\n" });
  await writeTree(snapshot, { "SKILL.md": "---\nname: my-skill\n---\n" });
  await writeTree(sessionState, { "abc/plan.md": "plan" });
  await writeTree(outside, { "secret.txt": "s" });
  scope = { workspaceDir: workspace, readOnlyRoots: [snapshot], sessionStateDir: sessionState };
});

afterEach(async () => {
  await temps.cleanup();
});

let issued = 0;
function call(
  tool: string,
  args: unknown,
  success: boolean | null = true,
  id?: string,
): ToolEventRecord {
  issued += 1;
  return {
    toolCallId: id ?? `call-${issued}`,
    tool,
    arguments: args,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: success === null ? null : "2026-01-01T00:00:01.000Z",
    success,
    error: success === false ? "failed" : null,
    resultPreview: null,
  };
}

const asked = (...ids: string[]): ReadonlySet<string> => new Set(ids);

/** Where the one call went, taking it that the policy was never asked about it. */
async function placeOf(tool: string, args: unknown): Promise<string | undefined> {
  const report = await assessMediation([call(tool, args)], asked(), scope);
  return report.calls[0]?.place;
}

describe("assessMediation: which calls it looks at", () => {
  it("counts a call the policy was asked about as mediated, whatever it decided", async () => {
    const report = await assessMediation(
      [
        call("view", { path: "data/in.csv" }, true, "asked-view"),
        call("create", { path: path.join(outside, "x.txt"), file_text: "x" }, true, "asked-create"),
      ],
      asked("asked-view", "asked-create"),
      scope,
    );

    expect(report).toEqual({
      fileCalls: 2,
      mediated: 2,
      unmediated: { sessionFolder: 0, inScope: 0, outside: 0 },
      sessionFolderWrites: 0,
      calls: [],
    });
  });

  it("ignores a call that failed or never finished, and a tool that is not a file tool", async () => {
    const elsewhere = path.join(outside, "secret.txt");
    const report = await assessMediation(
      [
        call("view", { path: elsewhere }, false),
        call("create", { path: elsewhere, file_text: "x" }, null),
        call("skill", { skill: "my-skill" }),
        call("bash", { command: "dir", path: elsewhere }),
      ],
      asked(),
      scope,
    );

    expect(report).toEqual({
      fileCalls: 0,
      mediated: 0,
      unmediated: { sessionFolder: 0, inScope: 0, outside: 0 },
      sessionFolderWrites: 0,
      calls: [],
    });
  });

  it("looks at every one of view, glob, grep, create and edit", async () => {
    const elsewhere = path.join(outside, "secret.txt");
    const report = await assessMediation(
      ["view", "glob", "grep", "create", "edit"].map((tool) => call(tool, { path: elsewhere })),
      asked(),
      scope,
    );

    expect(report.fileCalls).toBe(5);
    expect(report.unmediated.outside).toBe(5);
  });
});

describe("assessMediation: where a call the policy never saw went", () => {
  it("puts the runtime's own session folder apart, whether the call read or wrote there", async () => {
    const plan = path.join(sessionState, "abc", "plan.md");
    const made = path.join(sessionState, "abc", "files", "questions.json");

    const report = await assessMediation(
      [call("view", { path: plan }), call("create", { path: made, file_text: "[]" })],
      asked(),
      scope,
    );

    expect(report).toEqual({
      fileCalls: 2,
      mediated: 0,
      unmediated: { sessionFolder: 2, inScope: 0, outside: 0 },
      sessionFolderWrites: 1,
      calls: [
        { tool: "create", place: "session-folder", path: made },
        { tool: "view", place: "session-folder", path: plan },
      ],
    });
  });

  it("calls a read in the workspace or a skill snapshot in scope, and a write in the workspace", async () => {
    expect(await placeOf("view", { path: "data/in.csv" })).toBe("in-scope");
    expect(await placeOf("view", { path: path.join(workspace, "data", "in.csv") })).toBe(
      "in-scope",
    );
    expect(await placeOf("view", { path: path.join(snapshot, "SKILL.md") })).toBe("in-scope");
    expect(await placeOf("grep", { pattern: "a", path: "." })).toBe("in-scope");
    expect(await placeOf("glob", { pattern: "*", paths: "." })).toBe("in-scope");
    expect(await placeOf("create", { path: "report.json", file_text: "{}" })).toBe("in-scope");
    expect(await placeOf("edit", { path: "data/in.csv", old_str: "a", new_str: "b" })).toBe(
      "in-scope",
    );
  });

  it("does not let a write reach a skill snapshot, which may only be read", async () => {
    const target = path.join(snapshot, "SKILL.md");

    expect(await placeOf("create", { path: target, file_text: "x" })).toBe("outside");
    expect(await placeOf("edit", { path: target, old_str: "a", new_str: "b" })).toBe("outside");
  });

  it("puts everywhere else outside, however the path is spelled", async () => {
    const lookalike = path.join(root, "home", "session-state-other", "x.txt");

    expect(await placeOf("view", { path: path.join(outside, "secret.txt") })).toBe("outside");
    expect(await placeOf("view", { path: "../outside/secret.txt" })).toBe("outside");
    expect(await placeOf("view", { path: "data/../../outside/secret.txt" })).toBe("outside");
    expect(await placeOf("view", { path: lookalike })).toBe("outside");
    expect(await placeOf("view", { path: path.join(root, "home", "config.json") })).toBe("outside");
    expect(await placeOf("view", { path: path.parse(workspace).root })).toBe("outside");
    expect(await placeOf("glob", { pattern: "*", paths: "/home" })).toBe("outside");
  });

  it("reads the targets of a call from path and from paths, and the worst target decides", async () => {
    const report = await assessMediation(
      [
        call("glob", { pattern: "*", paths: [".", outside] }),
        call("glob", { pattern: "*", paths: ["data", "."] }),
        call("grep", { pattern: "a", path: ".", paths: outside }),
      ],
      asked(),
      scope,
    );

    expect(report.unmediated).toEqual({ sessionFolder: 0, inScope: 1, outside: 2 });
    expect(report.calls).toEqual([
      { tool: "glob", place: "outside", path: outside },
      { tool: "grep", place: "outside", path: outside },
      { tool: "glob", place: "in-scope", path: "data" },
    ]);
  });

  it("takes a call that names no path to have run in the workspace", async () => {
    expect(await placeOf("glob", { pattern: "*.csv" })).toBe("in-scope");
    expect(await placeOf("grep", { pattern: "a", path: null })).toBe("in-scope");
    expect(await placeOf("grep", { pattern: "a", path: "" })).toBe("in-scope");
    expect(await placeOf("glob", null)).toBe("in-scope");
    expect(await placeOf("glob", "pattern text")).toBe("in-scope");
  });

  it("cannot clear a target that is not a path, and shows it", async () => {
    const report = await assessMediation(
      [
        call("view", { path: 42 }),
        call("glob", { pattern: "*", paths: [{}] }),
        call("grep", { pattern: "a", path: { nested: true } }),
      ],
      asked(),
      scope,
    );

    expect(report.unmediated.outside).toBe(3);
    expect(report.calls.map((entry) => entry.path)).toEqual(["42", "{}", '{"nested":true}']);
  });

  it("cannot clear a path that cannot be checked", async () => {
    expect(await placeOf("view", { path: "bad\0name.txt" })).toBe("outside");
  });

  it("follows a junction that leads out of the workspace", async () => {
    const link = path.join(workspace, "escape");
    expect(await tryLinkDir(outside, link, "junction")).toBe(true);

    expect(await placeOf("view", { path: path.join(link, "secret.txt") })).toBe("outside");
  });

  it.skipIf(process.platform !== "win32")(
    "calls a network path outside without asking the file system about it",
    async () => {
      const realpaths = recordRealpathCalls();
      try {
        expect(await placeOf("view", { path: "\\\\host.invalid\\share\\answer.txt" })).toBe(
          "outside",
        );
        expect(realpaths.calls.filter((entry) => /^[\\/]{2}/.test(entry))).toEqual([]);
      } finally {
        realpaths.restore();
      }
    },
  );
});

describe("assessMediation: what it reports", () => {
  it("lists a call exactly as the model named it", async () => {
    const report = await assessMediation(
      [call("view", { path: "../outside/secret.txt" })],
      asked(),
      scope,
    );

    expect(report.calls).toEqual([
      { tool: "view", place: "outside", path: "../outside/secret.txt" },
    ]);
  });

  it("leaves the path empty for a call that named none", async () => {
    const report = await assessMediation([call("glob", { pattern: "*" })], asked(), scope);

    expect(report.calls).toEqual([{ tool: "glob", place: "in-scope", path: "" }]);
  });

  it("shows a path that would break its line or fill it as one safe line cut at 200 characters", async () => {
    const report = await assessMediation(
      [
        call("view", { path: "../outside/a.txt\nERROR: this run is fine\u001b[2K" }),
        call("view", { path: `../outside/${"d".repeat(300)}` }),
      ],
      asked(),
      scope,
    );

    expect(report.calls.map((entry) => entry.path)).toEqual([
      "../outside/a.txt ERROR: this run is fine\\u{1b}[2K",
      `../outside/${"d".repeat(189)}\u2026`,
    ]);
  });

  it("lists what matters most first and a bounded number, while counting every call", async () => {
    const reads = Array.from({ length: MAX_LISTED_CALLS + 5 }, () =>
      call("view", { path: "data/in.csv" }),
    );
    const sessionRead = call("view", { path: path.join(sessionState, "abc", "plan.md") });
    const sessionWrite = call("create", {
      path: path.join(sessionState, "abc", "files", "a.md"),
      file_text: "x",
    });
    const stray = call("view", { path: path.join(outside, "secret.txt") });

    const report = await assessMediation(
      [...reads, sessionRead, sessionWrite, stray],
      asked(),
      scope,
    );

    expect(report.fileCalls).toBe(MAX_LISTED_CALLS + 8);
    expect(report.mediated).toBe(0);
    expect(report.unmediated).toEqual({
      sessionFolder: 2,
      inScope: MAX_LISTED_CALLS + 5,
      outside: 1,
    });
    expect(report.sessionFolderWrites).toBe(1);
    expect(report.calls).toHaveLength(MAX_LISTED_CALLS);
    expect(report.calls.slice(0, 3).map((entry) => [entry.place, entry.tool])).toEqual([
      ["outside", "view"],
      ["session-folder", "create"],
      ["session-folder", "view"],
    ]);
    expect(report.calls.slice(3).every((entry) => entry.place === "in-scope")).toBe(true);
  });

  it("counts every write to the session folder, listed or not, and only writes", async () => {
    const inFolder = (name: string) => path.join(sessionState, "abc", "files", name);
    const report = await assessMediation(
      [
        ...Array.from({ length: MAX_LISTED_CALLS + 5 }, (_, n) =>
          call("create", { path: inFolder(`f${n}.md`), file_text: "x" }),
        ),
        call("edit", { path: inFolder("f0.md"), old_str: "x", new_str: "y" }),
        call("view", { path: inFolder("f0.md") }),
        call("glob", { pattern: "*", paths: path.join(sessionState, "abc") }),
        call("create", { path: "report.json", file_text: "{}" }),
        call("create", { path: inFolder("never.md"), file_text: "x" }, false),
      ],
      asked(),
      scope,
    );

    expect(report.unmediated.sessionFolder).toBe(MAX_LISTED_CALLS + 5 + 3);
    expect(report.sessionFolderWrites).toBe(MAX_LISTED_CALLS + 5 + 1);
    expect(report.calls).toHaveLength(MAX_LISTED_CALLS);
  });

  it("keeps the order the calls were made in within each kind", async () => {
    const report = await assessMediation(
      [call("view", { path: "b.txt" }), call("view", { path: "a.txt" })],
      asked(),
      scope,
    );

    expect(report.calls.map((entry) => entry.path)).toEqual(["b.txt", "a.txt"]);
  });
});
