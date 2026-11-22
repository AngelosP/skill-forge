import type { CliContext, Prompter } from "../../src/cli/context.ts";
import type { FakeConfig } from "./fake-port.ts";
import { fakeRuntime, type Project } from "./project.ts";

type FakeRuntime = ReturnType<typeof fakeRuntime>;

/** The lines a command printed as `warning: ...` on standard error. */
export function warningLines(stderr: string): string[] {
  return stderr.split("\n").filter((line) => line.startsWith("warning: "));
}

export interface CliHarness {
  ctx: CliContext;
  stdout(): string;
  stderr(): string;
  /** How many times the command asked for a runtime. */
  loads(): number;
  /** What `--open` asked the system to open. */
  opened(): string[];
  /** The scripted runtime the command loaded, or null if it never loaded one. */
  fake(): FakeRuntime["fake"] | null;
  /** Every prompt the command showed to the person, in order. */
  asked(): string[];
  /** How many times the command let go of the prompter. */
  closed(): number;
}

export interface ScriptedPrompter {
  /** Whether a person is at the keyboard. Default false, like piped input. */
  interactive?: boolean;
  /** The lines typed, in order; null stands for the input ending. Once spent, the input has ended. */
  lines?: readonly (string | null)[];
  /** Runs as each question is put, before the answer is returned. */
  onAsk?: (prompt: string) => void;
}

export interface CliHarnessOptions {
  /** The scripted runtime. Leave it out for a command that must never start one. */
  runtime?: FakeConfig;
  env?: NodeJS.ProcessEnv;
  /** The folder commands run from; the project's root by default. */
  cwd?: string;
  signal?: AbortSignal;
  tokenSource?: string | null;
  /** What the loaded runtime reports as the variables that can change a run. */
  runtimeVariables?: string[];
  /** What the loaded runtime reports as appended to its PATH. */
  addedPathDirs?: string[];
  /** Replaces the opener; it records the target and succeeds by default. */
  open?: (target: string) => Promise<void>;
  /** Gives the command a way to ask questions. Without it, the context has no prompter at all. */
  prompter?: ScriptedPrompter;
}

/** A command context rooted in a project's folder, with a scripted runtime and captured output. */
export function cliHarness(project: Project, options: CliHarnessOptions = {}): CliHarness {
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  const asked: string[] = [];
  let loads = 0;
  let closed = 0;
  let runtime: FakeRuntime | null = null;

  const queue = [...(options.prompter?.lines ?? [])];
  const prompter: Prompter | null = options.prompter
    ? {
        isInteractive: () => options.prompter?.interactive ?? false,
        ask: async (prompt) => {
          asked.push(prompt);
          options.prompter?.onAsk?.(prompt);
          return queue.shift() ?? null;
        },
        close: () => {
          closed += 1;
        },
      }
    : null;

  const ctx: CliContext = {
    io: { stdout: (text) => out.push(text), stderr: (text) => err.push(text) },
    env: options.env ?? {},
    cwd: options.cwd ?? project.root,
    platform: process.platform,
    nodeVersion: process.versions.node,
    version: "9.9.9-test",
    home: project.home,
    open:
      options.open ??
      (async (target) => {
        opened.push(target);
      }),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(prompter ? { prompter } : {}),
    loadRuntime: async () => {
      loads += 1;
      if (!options.runtime) throw new Error("loadRuntime must not be called here");
      runtime = fakeRuntime(options.runtime);
      return {
        runner: runtime.runner,
        sdkVersion: "1.0.34",
        addedPathDirs: options.addedPathDirs ?? [],
        influentialVariables: options.runtimeVariables ?? [],
        tokenSource: options.tokenSource ?? null,
      };
    },
  };
  return {
    ctx,
    stdout: () => out.join(""),
    stderr: () => err.join(""),
    loads: () => loads,
    opened: () => opened,
    fake: () => runtime?.fake ?? null,
    asked: () => asked,
    closed: () => closed,
  };
}
