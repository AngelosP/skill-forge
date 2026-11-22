import type { CreatedRunner } from "../runtime/create-runner.ts";

export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

/** How a command asks the person at the keyboard, or whoever pipes lines into stdin, a question. */
export interface Prompter {
  /** True when a person is typing: stdin and stderr, where questions appear, are both terminals. */
  isInteractive(): boolean;
  /** Shows `prompt` and returns the next line, or null once the input has run out or been cancelled. */
  ask(prompt: string): Promise<string | null>;
  /** Lets go of stdin so the process can exit. Asking after this returns null. */
  close(): void;
}

export interface CliContext {
  io: CliIo;
  env: NodeJS.ProcessEnv;
  cwd: string;
  platform: NodeJS.Platform;
  nodeVersion: string;
  /** The skillforge version, for `--version`. */
  version: string;
  /** The user's home folder, replaced by a placeholder in every artifact a benchmark writes. */
  home: string;
  /** Ctrl-C: stops a running benchmark cleanly, and the trials recorded so far are still reported. */
  signal?: AbortSignal;
  /** Opens a file in the user's default app; a report opens in the browser. */
  open(target: string): Promise<void>;
  /** Loads the Copilot runtime on demand, so `--help` and offline commands never import the SDK. */
  loadRuntime(): Promise<CreatedRunner>;
  /** Absent in a context that has no way to ask; a command then takes its defaults. */
  prompter?: Prompter;
}

export interface Command {
  summary: string;
  run(args: readonly string[], ctx: CliContext): Promise<number>;
}
