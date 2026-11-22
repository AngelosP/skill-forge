import type { SandboxSweep } from "../runtime/isolation/leftover.ts";
import { errorMessage } from "../utils/errors.ts";
import { oneLine, plural } from "../utils/text.ts";

/** The signals that ask a running command to stop. */
export type InterruptSignal = "SIGINT" | "SIGBREAK" | "SIGHUP" | "SIGTERM";

/**
 * Ctrl-C; Ctrl-Break on Windows; a closed console or terminal; a request to terminate. Windows
 * delivers only the first three to a Node process: a SIGTERM sent there ends the process without
 * calling a listener. Listening for all four is harmless there and needed elsewhere.
 */
const SIGNALS: readonly InterruptSignal[] = ["SIGINT", "SIGBREAK", "SIGHUP", "SIGTERM"];

/** 128 plus the signal's number, which is what a shell reports for a process that a signal ended. */
const EXIT_CODE: Record<InterruptSignal, number> = {
  SIGINT: 130,
  SIGBREAK: 149,
  SIGHUP: 129,
  SIGTERM: 143,
};

/**
 * How long stopping may take before the process quits anyway. Each step of an orderly stop has its
 * own limit in the runner, up to 60 s in all for a runtime that answers none of them; this caps the
 * wait for the person, and quitting removes the workspaces itself. A closed console gets less,
 * because Windows ends the process by itself about 10 s after it closes.
 */
const WAIT_MS: Record<InterruptSignal, number> = {
  SIGINT: 30_000,
  SIGBREAK: 30_000,
  SIGHUP: 8_000,
  SIGTERM: 30_000,
};

const STOPPING = "Stopping: running sessions are cancelled and what was recorded so far is kept.";

const FIRST_MESSAGE: Record<InterruptSignal, string> = {
  SIGINT: `\n${STOPPING} Press Ctrl-C again to quit at once.\n`,
  SIGBREAK: `\n${STOPPING} Press Ctrl-C again to quit at once.\n`,
  SIGHUP: `\nThe terminal was closed. ${STOPPING}\n`,
  SIGTERM: `\nAsked to terminate. ${STOPPING}\n`,
};

/** What `process` offers, narrowed to what is used so that a test can stand in for it. */
export interface SignalSource {
  on(signal: InterruptSignal, listener: () => void): unknown;
  off(signal: InterruptSignal, listener: () => void): unknown;
}

export interface InterruptOptions {
  source: SignalSource;
  /** Must not depend on the event loop: the process may be ended on the next line. */
  write(text: string): void;
  /** Ends the process at once; in production it never returns. */
  exit(code: number): void;
  /** Removes, without waiting, the temporary workspaces this process made and has not yet removed. */
  sweep(): SandboxSweep;
}

export interface Interrupt {
  /** Aborted by the first signal. */
  readonly signal: AbortSignal;
  /** Stops listening and stops waiting; for when the command has returned. */
  dispose(): void;
}

/** What to tell the person about the workspaces a process that was cut short removed. */
function sweepReport(sweep: () => SandboxSweep): string {
  let result: SandboxSweep;
  try {
    result = sweep();
  } catch (error) {
    return `Could not remove the temporary workspaces: ${oneLine(errorMessage(error))}\n`;
  }
  const lines: string[] = [];
  if (result.removed.length > 0) {
    lines.push(`Removed ${plural(result.removed.length, "temporary workspace")}.`);
  }
  for (const left of result.failed) {
    const why = oneLine(left.reason).replace(/\.$/, "");
    lines.push(`Could not remove the temporary workspace ${left.dir}: ${why}. Delete it yourself.`);
  }
  return lines.map((line) => `${line}\n`).join("");
}

/**
 * The first signal asks the running command to stop cleanly, keeping what it recorded, and starts a
 * clock. Whatever comes first ends the process: a second signal, or the clock running out, which
 * is what stops a hung runtime from outliving the person's patience. A process that is cut short
 * removes the temporary workspaces it made on the spot, because nothing else will remove them.
 */
export function installInterrupt(options: InterruptOptions): Interrupt {
  const controller = new AbortController();
  let first: InterruptSignal | null = null;
  let quitting = false;
  let clock: ReturnType<typeof setTimeout> | undefined;

  const say = (text: string): void => {
    try {
      options.write(text);
    } catch {
      // The terminal may be gone, as it is when it was closed.
    }
  };

  const quit = (headline: string, code: number): void => {
    if (quitting) return;
    quitting = true;
    clearTimeout(clock);
    say(headline);
    say(sweepReport(options.sweep));
    options.exit(code);
  };

  const onSignal = (name: InterruptSignal): void => {
    if (first !== null) {
      quit("\nQuitting at once.\n", EXIT_CODE[name]);
      return;
    }
    first = name;
    controller.abort();
    say(FIRST_MESSAGE[name]);
    const wait = WAIT_MS[name];
    clock = setTimeout(
      () =>
        quit(`\nStopping is taking longer than ${wait / 1000} s. Quitting now.\n`, EXIT_CODE[name]),
      wait,
    );
  };

  const listeners = SIGNALS.map((name) => [name, () => onSignal(name)] as const);
  for (const [name, listener] of listeners) options.source.on(name, listener);

  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(clock);
      for (const [name, listener] of listeners) options.source.off(name, listener);
    },
  };
}
