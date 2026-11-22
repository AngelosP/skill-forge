import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeProblem, draftSkill, relativizeText } from "../../src/authoring/draft.ts";
import { planInterview } from "../../src/authoring/interview.ts";
import {
  type AuthoringDeps,
  AuthoringRun,
  type AuthoringSettings,
  sessionFailure,
  shownPath,
} from "../../src/authoring/session.ts";
import type { AgentRunRequest, AgentRunResult } from "../../src/runtime/copilot/types.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { canonicalize } from "../../src/utils/paths.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { failRemovalUnder } from "../support/fs-stub.ts";
import { mentionsPath } from "../support/leaks.ts";
import { fakeRuntime, listDir, stubRunner } from "../support/project.ts";
import { agentResult } from "../support/results.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const NAME = "api-review";
const DESCRIPTION =
  "Use when the user asks for an API change to be reviewed for breaking compatibility. Writes review.md.";

function skillText(name = NAME, description: string | null = DESCRIPTION): string {
  const field = description === null ? "" : `description: "${description}"\n`;
  return `---\nname: ${name}\n${field}---\n# Review\n\nRead the diff and write review.md.\n`;
}

interface Env {
  base: string;
  sandboxRoot: string;
  home: string;
}

async function makeEnv(): Promise<Env> {
  const root = await temp.make("authoring");
  return {
    base: path.join(root, "record"),
    sandboxRoot: path.join(root, "sandbox"),
    home: path.join(root, "home"),
  };
}

function authoringDeps(
  runner: AuthoringDeps["runner"],
  env: Env,
  overrides: Partial<AuthoringDeps> = {},
): AuthoringDeps {
  return {
    runner,
    sdkVersion: "1.0.34",
    toolVersion: "0.0.0-test",
    platform: process.platform,
    home: env.home,
    ...overrides,
  };
}

function settings(env: Env, overrides: Partial<AuthoringSettings> = {}): AuthoringSettings {
  return {
    model: "claude-haiku-4.5",
    timeoutMs: 20_000,
    sandboxRoot: env.sandboxRoot,
    ...overrides,
  };
}

async function startRun(
  runner: AuthoringDeps["runner"],
  env: Env,
  overrides: Partial<AuthoringDeps> = {},
  settingOverrides: Partial<AuthoringSettings> = {},
): Promise<AuthoringRun> {
  return AuthoringRun.start(
    authoringDeps(runner, env, overrides),
    settings(env, settingOverrides),
    {
      baseDir: env.base,
      kind: "create",
      name: NAME,
    },
  );
}

const OK_SURFACE = { ok: true, tools: ["view"], mcpServers: [], problems: [] };

/** A runner whose sessions complete cleanly, after `handler` has written whatever it likes. */
function scriptedRunner(
  handler: (call: number, request: AgentRunRequest) => Promise<Partial<AgentRunResult> | undefined>,
) {
  return stubRunner(async (request, call) => {
    const overrides = await handler(call, request);
    return agentResult({ runId: request.runId, surface: OK_SURFACE, ...overrides });
  });
}

async function walk(dir: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await walk(path.join(dir, entry.name), relative)));
    else found.push(relative);
  }
  return found.toSorted();
}

async function rejection(promise: Promise<unknown>): Promise<SkillforgeError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SkillforgeError);
    return error as SkillforgeError;
  }
  throw new Error("expected a rejection");
}

describe("AuthoringRun.session", () => {
  it("runs in a throwaway workspace, hands the files to the caller, and records a scrubbed copy", async () => {
    const env = await makeEnv();
    let workspace = "";
    const script: FakeScript = async (ctx) => {
      workspace = ctx.workspaceDir;
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
      ctx.assistantSays(`Wrote it in ${ctx.workspaceDir}, for ${env.home}.`);
      ctx.usage();
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const seen = await run.session(
      { label: "draft", prompt: "Write the skill.", folders: [NAME] },
      async (s) => ({
        files: s.outputs.map((output) => `${output.status}:${output.relativePath}`),
        exists: (await stat(s.workspaceDir)).isDirectory(),
        answer: s.finalAnswer,
        elsewhere: s.writtenElsewhere,
      }),
    );

    expect(seen.files).toEqual([`created:${NAME}/SKILL.md`]);
    expect(seen.elsewhere).toEqual([]);
    expect(seen.exists).toBe(true);
    expect(seen.answer).toContain("Wrote it in");
    // The workspace is gone as soon as the caller has finished with it.
    expect(await listDir(env.sandboxRoot)).toEqual([]);
    expect(run.summaries).toHaveLength(1);
    expect(run.summaries[0]).toMatchObject({
      label: "draft",
      folder: "01-draft",
      status: "completed",
      usable: true,
      failure: null,
      filesWritten: 1,
    });

    const sessionDir = path.join(run.dir, "sessions", "01-draft");
    expect(await walk(sessionDir)).toEqual([
      "answer.md",
      "events.jsonl",
      `files/${NAME}/SKILL.md`,
      "prompt.md",
      "session.json",
    ]);
    const meta = JSON.parse(await readFile(path.join(sessionDir, "session.json"), "utf8"));
    expect(meta).toMatchObject({
      schemaVersion: 1,
      usable: true,
      model: "claude-haiku-4.5",
      files: [{ path: `${NAME}/SKILL.md`, status: "created" }],
      writtenElsewhere: [],
    });
    expect(meta.tool).toEqual({ version: "0.0.0-test", sdkVersion: "1.0.34" });
    expect(await readFile(path.join(sessionDir, "prompt.md"), "utf8")).toBe("Write the skill.");

    // Neither the sandbox nor the home folder survives in anything the record wrote about the run.
    expect(workspace).not.toBe("");
    for (const file of ["answer.md", "events.jsonl", "session.json", "prompt.md"]) {
      const text = await readFile(path.join(sessionDir, file), "utf8");
      expect(mentionsPath(text, workspace)).toBe(false);
      expect(mentionsPath(text, env.home)).toBe(false);
    }
    const answer = await readFile(path.join(sessionDir, "answer.md"), "utf8");
    expect(answer).toContain("<sandbox>");
    expect(answer).toContain(process.platform === "win32" ? "%USERPROFILE%" : "~");
    expect(await readFile(path.join(sessionDir, "files", NAME, "SKILL.md"), "utf8")).toBe(
      skillText(),
    );
  });

  it("removes known secrets from the prompt, the answer and the events", async () => {
    const env = await makeEnv();
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const script: FakeScript = async (ctx) => {
      ctx.assistantSays(`The key is ${secret}.`);
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env, { knownSecrets: [secret] });

    await run.session({ label: "draft", prompt: `Use key ${secret}.` }, async () => undefined);

    const sessionDir = path.join(run.dir, "sessions", "01-draft");
    for (const file of await walk(sessionDir)) {
      expect(await readFile(path.join(sessionDir, file), "utf8")).not.toContain(secret);
    }
  });

  it("seeds the workspace from a folder and tells new files from changed and untouched ones", async () => {
    const env = await makeEnv();
    const seed = path.join(await temp.make("seed"), "seed");
    await writeTree(seed, {
      [`${NAME}/SKILL.md`]: skillText(),
      [`${NAME}/references/guide.md`]: "# Guide\n",
    });
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(
        `${NAME}/SKILL.md`,
        skillText(NAME, "A different description, long enough."),
      );
      await ctx.writeWorkspaceFile(`${NAME}/references/extra.md`, "# Extra\n");
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const statuses = await run.session(
      { label: "repair", prompt: "Fix it.", seedDir: seed },
      async (s) =>
        Object.fromEntries(s.outputs.map((output) => [output.relativePath, output.status])),
    );

    expect(statuses).toEqual({
      [`${NAME}/SKILL.md`]: "modified",
      [`${NAME}/references/guide.md`]: "unchanged",
      [`${NAME}/references/extra.md`]: "created",
    });
    // The seed itself is never touched.
    expect(await readFile(path.join(seed, NAME, "SKILL.md"), "utf8")).toBe(skillText());
  });

  it("numbers sessions in order and reports the premium requests they used", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      ctx.usage();
    };
    const { runner } = fakeRuntime({ script, premiumRequests: 0.33 });
    const run = await startRun(runner, env);

    await run.session({ label: "interview", prompt: "a" }, async () => undefined);
    await run.session({ label: "draft", prompt: "b" }, async () => undefined);

    expect(run.summaries.map((summary) => summary.folder)).toEqual(["01-interview", "02-draft"]);
    expect(run.usage()).toEqual({ sessions: 2, premiumRequests: 0.66, unreported: 0 });
  });

  it("counts a session that reported no usage as unreported instead of as free", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => ({ tokenUsage: null }));
    const run = await startRun(runner, env);

    await run.session({ label: "draft", prompt: "a" }, async () => undefined);

    expect(run.usage()).toEqual({ sessions: 1, premiumRequests: 0, unreported: 1 });
  });

  it("lists what the model asked to do and was refused", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => ({
      permissionDecisions: [
        {
          kind: "shell",
          target: "rm -rf /",
          decision: "reject",
          reason: "no shell",
          at: "2026-01-01T00:00:00.000Z",
          managedApprovalRequired: false,
        },
      ],
    }));
    const run = await startRun(runner, env);

    const rejected = await run.session({ label: "draft", prompt: "a" }, async (s) => s.rejected);

    expect(rejected).toEqual(["shell rm -rf /"]);
    expect(run.summaries[0]?.rejectedPermissions).toBe(1);
  });

  it("reports a file the model wrote outside the workspace, where nothing is kept, and records where", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile("kept.txt", "kept");
      await ctx.writeSessionFile("questions.json", "{}");
      await ctx.writeSessionFile("notes/plan.md", "plan");
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const seen = await run.session({ label: "draft", prompt: "a" }, async (s) => ({
      elsewhere: s.writtenElsewhere,
      collected: s.outputs.map((output) => output.relativePath),
    }));

    // Named as a person would, without the runtime's own folder; none of it is collected.
    expect(seen).toEqual({
      elsewhere: ["questions.json", "notes/plan.md"],
      collected: ["kept.txt"],
    });
    const text = await readFile(path.join(run.dir, "sessions", "01-draft", "session.json"), "utf8");
    const meta = JSON.parse(text);
    expect(meta.writtenElsewhere).toHaveLength(2);
    expect(meta.writtenElsewhere[0]).toContain("session-state");
    expect(meta.writtenElsewhere[0]).toContain("questions.json");
    expect(meta.mediation).toMatchObject({
      unmediated: { sessionFolder: 2, inScope: 0, outside: 0 },
      sessionFolderWrites: 2,
    });
    expect(mentionsPath(text, env.sandboxRoot)).toBe(false);
    expect(run.warnings).toEqual([]);
  });

  it("records the file calls the policy was not asked about, and warns when one ran outside the allowed folders", async () => {
    const env = await makeEnv();
    const stray = path.join(env.home, "Documents", "notes.txt");
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile("kept.txt", "kept");
      await ctx.fileCall("view", { path: "kept.txt" });
      await ctx.fileCall("view", { path: stray }, { asked: false });
      await ctx.writeSessionFile("questions.json", "{}");
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    await run.session({ label: "draft", prompt: "a" }, async () => undefined);

    const text = await readFile(path.join(run.dir, "sessions", "01-draft", "session.json"), "utf8");
    expect(JSON.parse(text).mediation).toMatchObject({
      fileCalls: 4,
      mediated: 2,
      unmediated: { sessionFolder: 1, inScope: 0, outside: 1 },
      sessionFolderWrites: 1,
    });
    expect(mentionsPath(text, env.home)).toBe(false);
    expect(run.warnings).toEqual([
      "In the draft session, the permission policy was not asked about 1 file-tool call that ran outside the allowed folders: view notes.txt",
    ]);
  });

  it("does not report a write that failed, such as one into a folder that does not exist", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      // What the model tried in the live runs: a root-style path whose folder the runtime lacks.
      await ctx
        .writeWorkspaceFile("/home/session-state/abc/questions.json", "x")
        .catch(() => undefined);
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const elsewhere = await run.session(
      { label: "draft", prompt: "a" },
      async (s) => s.writtenElsewhere,
    );

    expect(elsewhere).toEqual([]);
  });
});

describe("AuthoringRun.session: what a session leaves behind", () => {
  const stuck = {
    disconnected: true,
    sessionDeleted: true,
    stopped: false,
    forced: false,
    errors: ["stop: EPERM: stop", "forceStop: EPERM: cannot terminate"],
  };

  it("says so, and names the folder, when the throwaway workspace could not be removed", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => undefined);
    const run = await startRun(runner, env);
    const locked = failRemovalUnder(await canonicalize(env.sandboxRoot));
    try {
      const value = await run.session({ label: "draft", prompt: "a" }, async () => 42);

      expect(value).toBe(42);
      const [folder] = locked.attempts;
      expect(folder).toBeDefined();
      expect(run.warnings).toHaveLength(1);
      expect(run.warnings[0]).toContain("the draft session");
      expect(run.warnings[0]).toContain(String(folder));
      expect(run.warnings[0]).toContain("could not be removed");
      expect(run.warnings[0]).toContain("EBUSY");
      expect(run.warnings[0]).not.toContain("copilot process");
    } finally {
      locked.restore();
    }
  });

  it("says so, with what went wrong, when the runtime was not confirmed stopped", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => ({ cleanup: stuck }));
    const run = await startRun(runner, env);

    await run.session({ label: "draft", prompt: "a" }, async () => 1);

    expect(run.warnings).toHaveLength(1);
    expect(run.warnings[0]).toContain("the draft session");
    expect(run.warnings[0]).toContain("a copilot process may still be running");
    expect(run.warnings[0]).toContain("EPERM: cannot terminate");
    expect(run.warnings[0]).not.toContain("workspace");
  });

  it("makes one warning of it when both the runtime and the workspace were left", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => ({ cleanup: stuck }));
    const run = await startRun(runner, env);
    const locked = failRemovalUnder(await canonicalize(env.sandboxRoot));
    try {
      await run.session({ label: "repair", prompt: "a" }, async () => 1);

      expect(run.warnings).toHaveLength(1);
      expect(run.warnings[0]).toContain("the repair session");
      expect(run.warnings[0]).toContain("a copilot process may still be running");
      expect(run.warnings[0]).toContain(String(locked.attempts[0]));
      expect(run.warnings[0]).toContain("could not be removed");
    } finally {
      locked.restore();
    }
  });

  it.each([
    ["stopped cleanly", { stopped: true, forced: false, errors: [] }],
    ["stopped by force", { stopped: true, forced: true, errors: ["stop: timed out"] }],
    ["never started", { stopped: null, forced: false, errors: [] }],
  ])("stays quiet when the runtime %s", async (_name, cleanup) => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => ({
      cleanup: { disconnected: true, sessionDeleted: true, ...cleanup },
    }));
    const run = await startRun(runner, env);

    await run.session({ label: "draft", prompt: "a" }, async () => 1);

    expect(run.warnings).toEqual([]);
    expect(await listDir(env.sandboxRoot)).toEqual([]);
  });

  it("keeps the failure that matters, and still says what was left, when the session fails", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => undefined);
    const run = await startRun(runner, env);
    const locked = failRemovalUnder(await canonicalize(env.sandboxRoot));
    try {
      const error = await rejection(
        run.session({ label: "draft", prompt: "a" }, async () => {
          throw new SkillforgeError("INVALID_SKILL", "The copy failed.");
        }),
      );

      expect(error.code).toBe("INVALID_SKILL");
      expect(error.message).toBe("The copy failed.");
      expect(run.warnings).toHaveLength(1);
      expect(run.warnings[0]).toContain("could not be removed");
    } finally {
      locked.restore();
    }
  });
});

describe("shownPath", () => {
  it.each([
    [
      "C:\\Temp\\skillforge\\run\\home\\session-state\\1f2e\\files\\questions.json",
      "questions.json",
    ],
    ["/tmp/skillforge/run/home/session-state/1f2e/files/notes/plan.md", "notes/plan.md"],
    ["/home/session-state/1f2e/SKILL.md", "SKILL.md"],
    ["C:\\Users\\someone\\Documents\\draft.txt", "draft.txt"],
    ["/questions.json", "questions.json"],
    ["/", "/"],
  ])("shows %s as %s", (raw, shown) => {
    expect(shownPath(raw)).toBe(shown);
  });
});

describe("a session that cannot be trusted", () => {
  const cases: Array<{
    name: string;
    result: Partial<AgentRunResult>;
    code: string;
  }> = [
    { name: "failed without details", result: { status: "failed" }, code: "SDK_ERROR" },
    {
      name: "timed out",
      result: { status: "timed_out", error: { code: "TIMEOUT", message: "No answer in 300 s." } },
      code: "TIMEOUT",
    },
    { name: "was cancelled", result: { status: "cancelled" }, code: "CANCELLED" },
    {
      name: "could not start",
      result: { status: "blocked", error: { code: "AUTH_MISSING", message: "Not signed in." } },
      code: "AUTH_MISSING",
    },
    {
      name: "saw other skills",
      result: {
        catalog: { ok: false, expected: [], actual: [], problems: ["pr-stack was offered"] },
      },
      code: "CONTAMINATED_CATALOG",
    },
    { name: "has no tool attestation", result: { surface: null }, code: "CONTAMINATED_SURFACE" },
    {
      name: "had a tool it should not",
      result: { surface: { ok: false, tools: ["bash"], mcpServers: [], problems: ["bash"] } },
      code: "CONTAMINATED_SURFACE",
    },
  ];

  it.each(cases)(
    "fails with $code when it $name, without handing over its files",
    async ({ result, code }) => {
      const env = await makeEnv();
      let used = false;
      const { runner } = scriptedRunner(async (_call, request) => {
        await writeTree(request.workspaceDir, { [`${NAME}/SKILL.md`]: skillText() });
        return result;
      });
      const run = await startRun(runner, env);

      const error = await rejection(
        run.session({ label: "draft", prompt: "a" }, async () => {
          used = true;
        }),
      );

      expect(error.code).toBe(code);
      expect(used).toBe(false);
      expect(run.summaries[0]).toMatchObject({ usable: false, failure: { code } });
      const meta = JSON.parse(
        await readFile(path.join(run.dir, "sessions", "01-draft", "session.json"), "utf8"),
      );
      expect(meta.usable).toBe(false);
      expect(meta.failure.code).toBe(code);
      expect(await listDir(env.sandboxRoot)).toEqual([]);
    },
  );

  it("explains a completed-but-unverified session in the words the user will read", () => {
    const error = sessionFailure(agentResult({ surface: null }));
    expect(error?.message).toMatch(/tools could not be verified/);
    expect(sessionFailure(agentResult({ surface: OK_SURFACE }))).toBeNull();
  });

  it("removes the workspace when the caller's callback throws, and still records the session", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => undefined);
    const run = await startRun(runner, env);

    const error = await rejection(
      run.session({ label: "draft", prompt: "a" }, async () => {
        throw new SkillforgeError("INVALID_SKILL", "The copy failed.");
      }),
    );

    expect(error.code).toBe("INVALID_SKILL");
    expect(await listDir(env.sandboxRoot)).toEqual([]);
    expect(run.summaries[0]).toMatchObject({ usable: false, failure: { code: "INVALID_SKILL" } });
  });

  it("removes the workspace and propagates when the runner itself throws", async () => {
    const env = await makeEnv();
    const { runner } = stubRunner(async () => {
      throw new Error("the runtime died");
    });
    const run = await startRun(runner, env);

    await expect(run.session({ label: "draft", prompt: "a" }, async () => 1)).rejects.toThrow(
      "the runtime died",
    );

    expect(await listDir(env.sandboxRoot)).toEqual([]);
  });

  it("does not start a session once the command was cancelled", async () => {
    const env = await makeEnv();
    const controller = new AbortController();
    const stub = scriptedRunner(async () => undefined);
    const run = await startRun(stub.runner, env, { signal: controller.signal });
    controller.abort();

    const error = await rejection(run.session({ label: "draft", prompt: "a" }, async () => 1));

    expect(error.code).toBe("CANCELLED");
    expect(stub.requests).toHaveLength(0);
    expect(await listDir(env.sandboxRoot)).toEqual([]);
  });

  it("ignores a progress callback that throws", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => undefined);
    const run = await startRun(runner, env, {
      onProgress: () => {
        throw new Error("the terminal closed");
      },
    });

    expect(() => run.say("working")).not.toThrow();
  });

  it("makes the folders it is given before the model starts, because the model's tools cannot make one", async () => {
    const env = await makeEnv();
    const found: string[] = [];
    const script: FakeScript = async (ctx) => {
      for (const folder of ["a", "a/b", "a/c"]) {
        const info = await stat(path.join(ctx.workspaceDir, ...folder.split("/"))).catch(
          () => null,
        );
        found.push(`${folder}:${info?.isDirectory() ?? false}`);
      }
      await ctx.writeWorkspaceFile("a/b/one.txt", "1");
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const outputs = await run.session(
      { label: "draft", prompt: "Write.", folders: ["a/b", "a/c"] },
      async (s) => s.outputs.map((output) => `${output.status}:${output.relativePath}`),
    );

    expect(found).toEqual(["a:true", "a/b:true", "a/c:true"]);
    // A folder that stayed empty is not a file, so it is not an output.
    expect(outputs).toEqual(["created:a/b/one.txt"]);
  });

  it("refuses a folder that would leave the workspace, before the model starts", async () => {
    const env = await makeEnv();
    const { runner, fake } = fakeRuntime({ script: async () => undefined });
    const run = await startRun(runner, env);

    const error = await rejection(
      run.session(
        { label: "draft", prompt: "Write.", folders: ["a", "../outside"] },
        async () => undefined,
      ),
    );

    expect(error.code).toBe("PATH_ESCAPE");
    expect(fake.ports).toHaveLength(0);
    expect(await listDir(env.sandboxRoot)).toEqual([]);
  });

  it("goes on when a file already has the name of a folder it was asked to make", async () => {
    const env = await makeEnv();
    const seed = path.join(await temp.make("seed"), "seed");
    await writeTree(seed, { [`${NAME}/references`]: "a file, not a folder" });
    const { runner } = fakeRuntime({ script: async () => undefined });
    const run = await startRun(runner, env);

    const files = await run.session(
      {
        label: "repair",
        prompt: "Fix it.",
        seedDir: seed,
        folders: [`${NAME}/references`, `${NAME}/references/deeper`, `${NAME}/assets`],
      },
      async (s) => s.outputs.map((output) => output.relativePath),
    );

    expect(files).toEqual([`${NAME}/references`]);
  });
});

describe("relativizeText", () => {
  it("shows the model its own folder name, whichever way the path was written", () => {
    const root = path.join(path.sep, "work", "record", "attempts", "1", NAME);
    const posix = root.split(path.sep).join("/");
    const text = `Missing ${root}${path.sep}references${path.sep}a.md; also ${posix}/SKILL.md`;

    const shown = relativizeText(text, root, NAME);

    expect(shown).toBe(
      `Missing ${NAME}${path.sep}references${path.sep}a.md; also ${NAME}/SKILL.md`,
    );
  });

  it("keeps the code, the line and the hint when describing a diagnostic", () => {
    const text = describeProblem(
      {
        severity: "error",
        code: "RESOURCE_MISSING",
        message: "Links to /w/a/api-review/references/x.md, which does not exist.",
        line: 12,
        hint: "Create it or remove the link.",
      },
      "/w/a/api-review",
      NAME,
    );

    expect(text).toBe(
      "[RESOURCE_MISSING] Links to api-review/references/x.md, which does not exist. (line 12) Create it or remove the link.",
    );
  });
});

describe("draftSkill", () => {
  const input = (overrides: Partial<Parameters<typeof draftSkill>[1]> = {}) => ({
    name: NAME,
    request: "Review API changes for breaking compatibility.",
    context: "none",
    maxRepairs: 2,
    ...overrides,
  });

  it("keeps a first draft that validates, with the assumptions the model recorded", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
      await ctx.writeWorkspaceFile("assumptions.md", "- Reviews REST APIs only.\n");
      ctx.assistantSays("Built it.");
    };
    const { runner, fake } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(draft.loop.attempts).toHaveLength(1);
    expect(draft.loop.chosen?.n).toBe(1);
    expect(draft.loop.stoppedBy).toBeNull();
    expect(draft.skillDir).toBe(path.join(run.dir, "attempts", "1", NAME));
    expect(draft.assumptions).toBe("- Reviews REST APIs only.");
    expect(draft.loop.chosen?.value.report.ok).toBe(true);
    expect(run.summaries).toHaveLength(1);
    expect(await walk(path.join(run.dir, "attempts", "1"))).toEqual([
      `${NAME}/SKILL.md`,
      "assumptions.md",
    ]);
    // The first prompt carries the user's words and the folder name, nothing unresolved.
    const prompt = fake.ports[0]?.prompts[0] ?? "";
    expect(prompt).toContain("Review API changes for breaking compatibility.");
    expect(prompt).toContain(`\`${NAME}\``);
    expect(prompt).not.toMatch(/\{\{/);
  });

  it("gives the draft and every repair the skill's folders, because the model's tools cannot make one", async () => {
    const env = await makeEnv();
    const folders: string[][] = [];
    let calls = 0;
    const script: FakeScript = async (ctx) => {
      calls += 1;
      folders.push((await readdir(path.join(ctx.workspaceDir, NAME))).toSorted());
      await ctx.writeWorkspaceFile(
        `${NAME}/SKILL.md`,
        skillText(NAME, calls === 1 ? null : DESCRIPTION),
      );
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(draft.loop.attempts).toHaveLength(2);
    // The repair had only SKILL.md to start from, yet still has somewhere to put a reference.
    expect(folders).toEqual([
      ["assets", "references", "scripts"],
      ["SKILL.md", "assets", "references", "scripts"],
    ]);
  });

  it("tells the model, in the draft and in a repair, that those folders exist and it cannot make more", async () => {
    const env = await makeEnv();
    const prompts: string[] = [];
    const script: FakeScript = async (ctx) => {
      prompts.push(ctx.prompt);
      await ctx.writeWorkspaceFile(
        `${NAME}/SKILL.md`,
        skillText(NAME, prompts.length === 1 ? null : DESCRIPTION),
      );
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    await draftSkill(run, input());

    expect(prompts).toHaveLength(2);
    const [draftPrompt = "", repairPrompt = ""] = prompts;
    for (const folder of ["", "references/", "assets/", "scripts/"]) {
      expect(draftPrompt).toContain(`\`${NAME}/${folder}\``);
    }
    expect(draftPrompt).toContain("can create a file but not a folder");
    for (const folder of ["", "references/", "assets/", "scripts/"]) {
      expect(repairPrompt).toContain(`\`${NAME}/${folder}\``);
    }
    expect(repairPrompt).toContain("can create a file but not a folder");
  });

  it("tells the model its skill folder exists when it wrote nothing in it, instead of calling it missing", async () => {
    const env = await makeEnv();
    const prompts: string[] = [];
    const script: FakeScript = async (ctx) => {
      prompts.push(ctx.prompt);
      if (prompts.length === 1) {
        await ctx.writeWorkspaceFile("assumptions.md", "- None.\n");
        return;
      }
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(draft.loop.attempts[0]?.problems).toEqual([
      `Nothing was written inside \`${NAME}/\`, which exists and is empty. Write the skill to \`${NAME}/SKILL.md\`.`,
    ]);
    expect(prompts[1]).not.toContain("SKILL_DIR_MISSING");
    expect(draft.loop.chosen?.n).toBe(2);
  });

  it("repairs a draft that fails validation, starting from the files it wrote", async () => {
    const env = await makeEnv();
    const prompts: string[] = [];
    const seenOnRepair: string[] = [];
    const script: FakeScript = async (ctx) => {
      prompts.push(ctx.prompt);
      if (prompts.length === 1) {
        await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText(NAME, null));
        return;
      }
      seenOnRepair.push(await readFile(path.join(ctx.workspaceDir, NAME, "SKILL.md"), "utf8"));
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(
      draft.loop.attempts.map((attempt) => [attempt.n, attempt.blocking, attempt.problems.length]),
    ).toEqual([
      [1, true, 1],
      [2, false, 0],
    ]);
    expect(draft.loop.chosen?.n).toBe(2);
    expect(draft.skillDir).toBe(path.join(run.dir, "attempts", "2", NAME));
    expect(seenOnRepair).toEqual([skillText(NAME, null)]);
    const repairPrompt = prompts[1] ?? "";
    expect(repairPrompt).toContain("[DESCRIPTION_MISSING]");
    expect(repairPrompt).toContain("Review API changes for breaking compatibility.");
    // The model is told about `api-review/SKILL.md`, never about where the tool keeps drafts.
    expect(mentionsPath(repairPrompt, run.dir)).toBe(false);
    expect(run.summaries.map((summary) => summary.folder)).toEqual(["01-draft", "02-repair"]);
  });

  it("gives up after its repair budget and says how close the best attempt came", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText(NAME, null));
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input({ maxRepairs: 1 }));

    expect(draft.loop.attempts).toHaveLength(2);
    expect(draft.loop.chosen).toBeNull();
    expect(draft.skillDir).toBeNull();
    expect(draft.loop.closest?.n).toBe(2);
    // The attempts stay in the record for the user to read.
    expect(await listDir(path.join(run.dir, "attempts"))).toEqual(["1", "2"]);
  });

  it("does not choose an attempt that wrote nothing, and says each time what was missing", async () => {
    const env = await makeEnv();
    const { runner } = fakeRuntime({ script: async () => undefined });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input({ maxRepairs: 1 }));

    expect(draft.loop.attempts).toHaveLength(2);
    expect(draft.loop.attempts.map((attempt) => attempt.blocking)).toEqual([true, true]);
    expect(draft.loop.attempts.map((attempt) => attempt.problems)).toEqual([
      [
        "Nothing was written inside `api-review/`, which exists and is empty. Write the skill to `api-review/SKILL.md`.",
      ],
      [
        "Nothing was written inside `api-review/`, which exists and is empty. Write the skill to `api-review/SKILL.md`.",
      ],
    ]);
    expect(draft.loop.chosen).toBeNull();
    expect(draft.skillDir).toBeNull();
  });

  it("makes no repair request when repairs are switched off", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText(NAME, null));
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input({ maxRepairs: 0 }));

    expect(draft.loop.attempts).toHaveLength(1);
    expect(draft.loop.chosen).toBeNull();
    expect(run.summaries).toHaveLength(1);
  });

  it("accepts a draft that has only warnings once the repairs did not clear them", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText(NAME, "Too short."));
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input({ maxRepairs: 1 }));

    expect(draft.loop.attempts).toHaveLength(2);
    expect(draft.loop.attempts.every((attempt) => !attempt.blocking)).toBe(true);
    expect(draft.loop.chosen?.problems[0]).toContain("[DESCRIPTION_SHORT]");
    expect(draft.skillDir).toBe(path.join(run.dir, "attempts", "2", NAME));
  });

  it("does not spend a repair on a warning the user should decide about", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      const text = `---\nname: ${NAME}\ndescription: "${DESCRIPTION}"\nallowed-tools: shell\n---\n# Review\n\nWrite review.md.\n`;
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, text);
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(draft.loop.attempts).toHaveLength(1);
    expect(draft.loop.chosen?.n).toBe(1);
    const codes = draft.loop.chosen?.value.report.diagnostics.map((d) => d.code) ?? [];
    expect(codes).toContain("ALLOWED_TOOLS_NOT_GRANTED");
  });

  it("keeps the earlier draft when a repair session fails, and says why it stopped", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async (call, request) => {
      if (call === 0) {
        await writeTree(request.workspaceDir, {
          [`${NAME}/SKILL.md`]: skillText(NAME, "Too short."),
        });
        return undefined;
      }
      return { status: "timed_out", error: { code: "TIMEOUT", message: "No answer in 300 s." } };
    });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(draft.loop.attempts).toHaveLength(1);
    expect(draft.loop.stoppedBy?.code).toBe("TIMEOUT");
    expect(draft.loop.chosen?.n).toBe(1);
    expect(run.summaries.map((summary) => summary.usable)).toEqual([true, false]);
  });

  it("fails outright when the first session fails, because there is nothing to keep", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => ({
      status: "blocked",
      error: { code: "RATE_LIMITED", message: "Slow down." },
    }));
    const run = await startRun(runner, env);

    const error = await rejection(draftSkill(run, input()));

    expect(error.code).toBe("RATE_LIMITED");
  });

  it("stops at once when the command is cancelled during a repair", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async (call, request) => {
      if (call === 0) {
        await writeTree(request.workspaceDir, { [`${NAME}/SKILL.md`]: skillText(NAME, null) });
        return undefined;
      }
      return { status: "cancelled" };
    });
    const run = await startRun(runner, env);

    const error = await rejection(draftSkill(run, input()));

    expect(error.code).toBe("CANCELLED");
  });

  it("drops tool-side files and strays, and tells the model where the skill belongs", async () => {
    const env = await makeEnv();
    const prompts: string[] = [];
    const script: FakeScript = async (ctx) => {
      prompts.push(ctx.prompt);
      if (prompts.length === 1) {
        await ctx.writeWorkspaceFile("SKILL.md", skillText());
        await ctx.writeWorkspaceFile("notes.txt", "scratch");
        return;
      }
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
      // A model has no tool that makes `evals/`; this proves the defence regardless.
      await ctx.writeWorkspaceFile(`${NAME}/evals/evals.json`, "{}", { makeFolders: true });
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(draft.loop.attempts[0]?.value.work.stray).toEqual(["SKILL.md", "notes.txt"]);
    expect(prompts[1]).toContain("Nothing was written inside `api-review/`");
    expect(prompts[1]).toContain("`SKILL.md`");
    const second = draft.loop.attempts[1];
    expect(second?.value.work.droppedToolSide).toEqual([`${NAME}/evals/evals.json`]);
    expect(await walk(path.join(run.dir, "attempts", "2"))).toEqual([`${NAME}/SKILL.md`]);
    expect(draft.skillDir).toBe(path.join(run.dir, "attempts", "2", NAME));
  });

  it("lists at most ten of the files written in the wrong place, so a prompt stays small", async () => {
    const env = await makeEnv();
    const prompts: string[] = [];
    const script: FakeScript = async (ctx) => {
      prompts.push(ctx.prompt);
      if (prompts.length === 1) {
        for (let n = 1; n <= 12; n++) {
          await ctx.writeWorkspaceFile(`stray-${String(n).padStart(2, "0")}.txt`, "scratch");
        }
        return;
      }
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(draft.loop.attempts[0]?.value.work.stray).toHaveLength(12);
    expect(prompts[1]).toContain("`stray-10.txt`");
    expect(prompts[1]).not.toContain("stray-11.txt");
  });

  it("names the files the model wrote outside its working directory when it wrote nothing in the skill folder", async () => {
    const env = await makeEnv();
    const prompts: string[] = [];
    const script: FakeScript = async (ctx) => {
      prompts.push(ctx.prompt);
      if (prompts.length === 1) {
        await ctx.writeSessionFile(`${NAME}/SKILL.md`, skillText());
        await ctx.writeSessionFile("assumptions.md", "- None.\n");
        return;
      }
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    const first = draft.loop.attempts[0];
    expect(first?.problems).toEqual([
      `Nothing was written inside \`${NAME}/\`, which exists and is empty. These files were written elsewhere: \`${NAME}/SKILL.md\`, \`assumptions.md\`. Write the skill to \`${NAME}/SKILL.md\`.`,
    ]);
    expect(first?.value.work.writtenElsewhere).toEqual([`${NAME}/SKILL.md`, "assumptions.md"]);
    expect(prompts[1]).toContain("These files were written elsewhere");
    expect(prompts[1]).toContain("`assumptions.md`");
    expect(draft.loop.chosen?.n).toBe(2);
  });

  it("counts the files written in the wrong place together when it limits the list to ten", async () => {
    const env = await makeEnv();
    const prompts: string[] = [];
    const script: FakeScript = async (ctx) => {
      prompts.push(ctx.prompt);
      if (prompts.length === 1) {
        for (let n = 1; n <= 8; n++) {
          await ctx.writeWorkspaceFile(`stray-${String(n).padStart(2, "0")}.txt`, "scratch");
        }
        for (let n = 1; n <= 5; n++) await ctx.writeSessionFile(`session-${n}.txt`, "scratch");
        return;
      }
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    await draftSkill(run, input());

    expect(prompts[1]).toContain("`stray-08.txt`");
    expect(prompts[1]).toContain("`session-2.txt`");
    expect(prompts[1]).not.toContain("session-3.txt");
  });

  it("does not spend a repair on a file written elsewhere when the skill itself is fine", async () => {
    const env = await makeEnv();
    const script: FakeScript = async (ctx) => {
      await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, skillText());
      await ctx.writeSessionFile("scratch.md", "thinking");
    };
    const { runner } = fakeRuntime({ script });
    const run = await startRun(runner, env);

    const draft = await draftSkill(run, input());

    expect(draft.loop.attempts).toHaveLength(1);
    expect(draft.loop.chosen?.problems).toEqual([]);
    expect(draft.loop.chosen?.value.work.writtenElsewhere).toEqual(["scratch.md"]);
  });
});

describe("planInterview", () => {
  const request = { request: "Review API changes for breaking compatibility.", context: "none" };

  /** The model writes `questions.json` with `contents`, or writes nothing when `contents` is null. */
  function writing(contents: string | null): FakeScript {
    return async (ctx) => {
      if (contents !== null) await ctx.writeWorkspaceFile("questions.json", contents);
    };
  }

  it("returns the questions the model wrote, and records the session as the interview", async () => {
    const env = await makeEnv();
    const questions = [{ question: "Which APIs?", default: "Public ones." }];
    const { runner, fake } = fakeRuntime({ script: writing(JSON.stringify({ questions })) });
    const run = await startRun(runner, env);

    const plan = await planInterview(run, request);

    expect(plan).toEqual({
      questions: [{ id: "question-1", question: "Which APIs?", default: "Public ones." }],
      warnings: [],
    });
    expect(run.summaries[0]).toMatchObject({
      label: "interview",
      folder: "01-interview",
      usable: true,
    });
    const prompt = fake.ports[0]?.prompts[0] ?? "";
    expect(prompt).toContain("Decide whether you need to ask them anything first");
    expect(prompt).toContain(request.request);
    expect(prompt).toContain("Ask at most 4 questions");
  });

  it("tells the model the limit it was given, not the default", async () => {
    const env = await makeEnv();
    const { runner, fake } = fakeRuntime({ script: writing(JSON.stringify({ questions: [] })) });
    const run = await startRun(runner, env);

    await planInterview(run, { ...request, maxQuestions: 2 });

    expect(fake.ports[0]?.prompts[0]).toContain("Ask at most 2 questions");
    expect(fake.ports[0]?.prompts[0]).not.toContain("Ask at most 4 questions");
  });

  it("keeps only that many questions when the model lists more, and says so", async () => {
    const env = await makeEnv();
    const three = ["a", "b", "c"].map((id) => ({ question: `Question ${id}?`, default: id }));
    const { runner } = fakeRuntime({ script: writing(JSON.stringify({ questions: three })) });
    const run = await startRun(runner, env);

    const plan = await planInterview(run, { ...request, maxQuestions: 2 });

    expect(plan.questions.map((q) => q.question)).toEqual(["Question a?", "Question b?"]);
    // Questions remain, so the warning must not claim that nothing was asked.
    expect(plan.warnings).toEqual(["The model listed 3 questions; only the first 2 are asked."]);
  });

  it("accepts an empty list without complaint", async () => {
    const env = await makeEnv();
    const { runner } = fakeRuntime({ script: writing(JSON.stringify({ questions: [] })) });
    const run = await startRun(runner, env);

    expect(await planInterview(run, request)).toEqual({ questions: [], warnings: [] });
  });

  it("asks nothing, and says why, when the file is not JSON", async () => {
    const env = await makeEnv();
    const { runner } = fakeRuntime({ script: writing("Sure! Here are my questions:") });
    const run = await startRun(runner, env);

    const plan = await planInterview(run, request);

    expect(plan.questions).toEqual([]);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toMatch(
      /^questions\.json is not valid JSON \(.+\)\. Nothing was asked\.$/,
    );
  });

  it("asks nothing, and says why, when the model wrote no file", async () => {
    const env = await makeEnv();
    const { runner } = fakeRuntime({ script: writing(null) });
    const run = await startRun(runner, env);

    expect(await planInterview(run, request)).toEqual({
      questions: [],
      warnings: ["The interview session did not write questions.json, so nothing was asked."],
    });
  });

  it("says where the questions went when the model wrote them outside its working directory", async () => {
    const env = await makeEnv();
    const { runner } = fakeRuntime({
      script: async (ctx) => {
        await ctx.writeSessionFile("questions.json", JSON.stringify({ questions: [] }));
      },
    });
    const run = await startRun(runner, env);

    expect(await planInterview(run, request)).toEqual({
      questions: [],
      warnings: [
        "The interview session did not write questions.json, so nothing was asked. It wrote `questions.json` outside its working directory instead, where nothing is kept.",
      ],
    });
  });

  it("names at most five of the files it wrote outside its working directory", async () => {
    const env = await makeEnv();
    const { runner } = fakeRuntime({
      script: async (ctx) => {
        for (let n = 1; n <= 7; n++) await ctx.writeSessionFile(`q${n}.json`, "{}");
      },
    });
    const run = await startRun(runner, env);

    const plan = await planInterview(run, request);

    expect(plan.warnings[0]).toContain("`q5.json`");
    expect(plan.warnings[0]).not.toContain("q6.json");
  });

  it("cuts a long file name, so that the names after it still fit on the line", async () => {
    const env = await makeEnv();
    const { runner } = fakeRuntime({
      script: async (ctx) => {
        // The model chooses the name, so a name is cut and never trusted to be short.
        const toolCallId = "long-name";
        ctx.emit("tool.execution_start", {
          toolCallId,
          toolName: "create",
          arguments: {
            path: `/home/session-state/abc/files/${"long".repeat(60)}.json`,
            file_text: "{}",
          },
        });
        ctx.emit("tool.execution_complete", { toolCallId, success: true });
        await ctx.writeSessionFile("q.json", "{}");
      },
    });
    const run = await startRun(runner, env);

    const plan = await planInterview(run, request);

    expect(plan.warnings[0]).toContain(`\`${"long".repeat(30)}\u2026\`, \`q.json\``);
  });

  it("asks nothing, and says so, when the session fails", async () => {
    const env = await makeEnv();
    const { runner } = fakeRuntime({
      script: async () => {
        throw new Error("the model service hiccuped");
      },
    });
    const run = await startRun(runner, env);

    const plan = await planInterview(run, request);

    expect(plan.questions).toEqual([]);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toMatch(/^The interview session failed, so nothing was asked: /);
  });

  it("stops the command, rather than carrying on without questions, when it is cancelled", async () => {
    const env = await makeEnv();
    const { runner } = scriptedRunner(async () => ({ status: "cancelled" }));
    const run = await startRun(runner, env);

    const error = await rejection(planInterview(run, request));

    expect(error.code).toBe("CANCELLED");
  });
});
