#!/usr/bin/env node
import { writeSync } from "node:fs";
import { homedir } from "node:os";
import { removeActiveSandboxesSync } from "../runtime/isolation/workspace.ts";
import { installInterrupt } from "./interrupt.ts";
import { main } from "./main.ts";
import { openInDefaultApp } from "./open.ts";
import { createLinePrompter } from "./prompter.ts";
import { readPackageVersion } from "./version.ts";

// The first Ctrl-C asks a running command to stop cleanly and keep what it recorded; a second quits.
const interrupt = installInterrupt({
  source: process,
  // Written synchronously: the process may be ended on the next line, and a message must not be lost to that.
  write: (text) => {
    try {
      writeSync(2, text);
    } catch {
      // The terminal may be gone.
    }
  },
  exit: (code) => process.exit(code),
  sweep: removeActiveSandboxesSync,
});

const prompter = createLinePrompter({
  input: () => process.stdin,
  output: process.stderr,
  interactive: () => process.stdin.isTTY === true && process.stderr.isTTY === true,
  signal: interrupt.signal,
});

const code = await main(process.argv.slice(2), {
  io: {
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  },
  env: process.env,
  cwd: process.cwd(),
  platform: process.platform,
  nodeVersion: process.versions.node,
  version: readPackageVersion(),
  home: homedir(),
  signal: interrupt.signal,
  open: (target) => openInDefaultApp(process.platform, target),
  loadRuntime: async () => {
    const { createCopilotRunner } = await import("../runtime/create-runner.ts");
    return createCopilotRunner({ baseEnv: process.env });
  },
  prompter,
});

prompter.close();
interrupt.dispose();
process.exitCode = code;
// A runtime that refused to stop must not leave the terminal hanging; the timer never delays a clean exit.
setTimeout(() => process.exit(code), 5_000).unref();
