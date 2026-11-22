import { getEventListeners } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { Prompter } from "../../src/cli/context.ts";
import { createLinePrompter } from "../../src/cli/prompter.ts";

const opened: Prompter[] = [];
afterEach(() => {
  for (const prompter of opened.splice(0)) prompter.close();
});

function setup(options: { signal?: AbortSignal; interactive?: () => boolean } = {}) {
  const input = new PassThrough();
  let written = "";
  const output = new Writable({
    write(chunk, _encoding, done) {
      written += String(chunk);
      done();
    },
  });
  let opens = 0;
  const prompter = createLinePrompter({
    input: () => {
      opens += 1;
      return input;
    },
    output,
    interactive: options.interactive ?? (() => true),
    signal: options.signal,
  });
  opened.push(prompter);
  return { input, prompter, shown: () => written, opens: () => opens };
}

describe("createLinePrompter", () => {
  it("returns one line per question, in order, and shows each prompt where it was asked", async () => {
    const { input, prompter, shown } = setup();
    input.write("first\nsecond\n");

    expect(await prompter.ask("Q1> ")).toBe("first");
    expect(await prompter.ask("Q2> ")).toBe("second");
    expect(shown()).toBe("Q1> Q2> ");
  });

  it("waits for a line that has not been typed yet", async () => {
    const { input, prompter } = setup();
    const answer = prompter.ask("> ");
    setTimeout(() => input.write("late\n"), 25);

    expect(await answer).toBe("late");
  });

  it("treats CRLF as one line break, and returns a last line that has no break", async () => {
    const { input, prompter } = setup();
    input.end("a\r\nb");

    expect(await prompter.ask("> ")).toBe("a");
    expect(await prompter.ask("> ")).toBe("b");
    expect(await prompter.ask("> ")).toBeNull();
  });

  it("treats a CRLF that arrives in two separate reads as one line break", async () => {
    const { input, prompter } = setup();
    input.write("a\r");
    const first = prompter.ask("> ");
    expect(await first).toBe("a");

    // Longer than readline's default 100 ms wait for the "\n" that follows a "\r".
    await new Promise((resolve) => setTimeout(resolve, 150));
    input.write("\nb\n");

    expect(await prompter.ask("> ")).toBe("b");
  });

  it("returns spaces as typed and leaves the trimming to the caller", async () => {
    const { input, prompter } = setup();
    input.write("  spaced  \n\n");

    expect(await prompter.ask("> ")).toBe("  spaced  ");
    expect(await prompter.ask("> ")).toBe("");
  });

  it("reports the end of the input as null, now and for every later question", async () => {
    const { input, prompter } = setup();
    input.end();

    expect(await prompter.ask("> ")).toBeNull();
    expect(await prompter.ask("> ")).toBeNull();
  });

  it("does not touch the input until the first question, and opens it once", async () => {
    const { input, prompter, opens } = setup();
    expect(opens()).toBe(0);
    input.write("x\ny\n");

    await prompter.ask("> ");
    await prompter.ask("> ");

    expect(opens()).toBe(1);
  });

  it("stops asking once closed: nothing is shown and the answer is null", async () => {
    const { input, prompter, shown } = setup();
    input.write("one\ntwo\n");
    expect(await prompter.ask("A> ")).toBe("one");

    prompter.close();

    expect(await prompter.ask("B> ")).toBeNull();
    expect(shown()).toBe("A> ");
  });

  it("can be closed before any question, and closed twice, without opening the input", async () => {
    const { prompter, opens } = setup();

    prompter.close();
    prompter.close();

    expect(await prompter.ask("> ")).toBeNull();
    expect(opens()).toBe(0);
  });

  it("answers a waiting question with null when it is closed", async () => {
    const { prompter } = setup();
    const answer = prompter.ask("> ");

    prompter.close();

    expect(await answer).toBeNull();
  });

  it("gives up waiting when the command is cancelled", async () => {
    const controller = new AbortController();
    const { prompter } = setup({ signal: controller.signal });
    const answer = prompter.ask("> ");

    controller.abort();

    expect(await answer).toBeNull();
  });

  it("does not wait at all when the command was already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const { input, prompter } = setup({ signal: controller.signal });
    input.write("typed\n");

    expect(await prompter.ask("> ")).toBeNull();
  });

  it("leaves no listener on the signal behind after an answer", async () => {
    const controller = new AbortController();
    const { input, prompter } = setup({ signal: controller.signal });
    input.write("a\nb\nc\n");

    await prompter.ask("> ");
    await prompter.ask("> ");
    await prompter.ask("> ");

    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("asks the caller whether a person is at the keyboard each time it is asked", () => {
    let interactive = false;
    const { prompter } = setup({ interactive: () => interactive });

    expect(prompter.isInteractive()).toBe(false);
    interactive = true;
    expect(prompter.isInteractive()).toBe(true);
  });
});
