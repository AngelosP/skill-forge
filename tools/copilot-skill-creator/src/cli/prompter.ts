import { createInterface, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { Prompter } from "./context.ts";

export interface LinePrompterOptions {
  /** Evaluated on the first question, so a command that never asks never touches stdin. */
  input: () => Readable;
  /** Where questions are shown. stderr, so that stdout stays clean for `--json`. */
  output: Writable;
  interactive: () => boolean;
  /** Aborting ends the wait for an answer, as if the input had run out. */
  signal?: AbortSignal;
}

/**
 * Reads answers line by line. A terminal is read in its normal line-editing mode, so Ctrl-C still
 * raises SIGINT and the caller's handler runs; piped input works the same way, and its end is
 * reported as null rather than left hanging.
 */
export function createLinePrompter(options: LinePrompterOptions): Prompter {
  let reader: Interface | null = null;
  let lines: AsyncIterator<string> | null = null;
  let closed = false;

  function nextLine(iterator: AsyncIterator<string>): Promise<string | null> {
    const { signal } = options;
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const onAbort = () => resolve(null);
      signal?.addEventListener("abort", onAbort, { once: true });
      iterator.next().then(
        (result) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(result.done ? null : result.value);
        },
        (error: unknown) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  return {
    isInteractive: options.interactive,
    async ask(prompt) {
      if (closed) return null;
      options.output.write(prompt);
      if (reader === null) {
        reader = createInterface({
          input: options.input(),
          crlfDelay: Number.POSITIVE_INFINITY,
          terminal: false,
        });
        lines = reader[Symbol.asyncIterator]();
      }
      return lines === null ? null : nextLine(lines);
    },
    close() {
      closed = true;
      reader?.close();
      reader = null;
      lines = null;
    },
  };
}
