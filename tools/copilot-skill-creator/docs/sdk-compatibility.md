# SDK compatibility report

Verified on **2026-11-15** against `@github/copilot-sdk` **1.0.34** and the Copilot runtime it bundles (**1.0.112**, protocol 3), on **Windows** with **Node 26** and one model, `claude-haiku-4.5`. Nothing here has been checked on another platform, SDK version or model. Of the other Node majors, only the offline tests were run, on Node 22 and 24 (§15.4).

This is the report required by the [build brief](../COPILOT_SKILL_CREATOR_BUILD_BRIEF.md) §3 (SDK spike) and §20 step 9. It records what the tool observed from the real SDK, what that changed in the implementation, and what is still unverified. Where a behaviour was not observed, this report says so instead of inferring it. Section 12 adds what the M1 evaluation layer showed against the same runtime, section 13 what the M2 authoring commands showed, and section 14 what the M3 description optimizer and improvement loop showed, from runs on 2026-11-16 with the same versions. Section 15 covers M4: where the runtime finds an installed skill, packages, and the review and comparison pages.

The later work on main used the same SDK/runtime. A live run on 2026-11-20 checked that the model was told its working directory; on 2026-11-21, 30 trials with that fix were compared with 30 without it (§3.5, row 26). Subsequent live checks compared [execution against a stored snapshot](evaluation-methodology.md#a-version-comparison) and [automatic triggering against a previous folder](evaluation-methodology.md#a-live-trigger-comparison). The latter (#15) was two sessions on one pear-label prompt: one candidate activation, none for the previous version, 0.66 premium requests. These checks cover isolation and the comparison path, not skill-creator parity.

## 1. Tested environment

| Component             | Version                                                        | Notes                                                                                |
| --------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `@github/copilot-sdk` | 1.0.34                                                         | Exact-pinned in [package.json](../package.json).                                     |
| Bundled runtime       | 1.0.112, protocol 3                                            | Shipped with the SDK in the platform package `@github/copilot-sdk-win32-x64` 1.0.34. |
| Node.js / npm         | 26.13.1 / 11.20.0                                              | Supported range `^22.18.0 \|\| ^24.0.0 \|\| >=26.0.0`. The live runs used Node 26 only; the offline tests also pass on 22.23.5 and 24.22.3 (§15.4). |
| OS / shell            | Windows (win32) / Windows PowerShell 5.1                       | No other platform was exercised.                                                     |
| Model                 | `claude-haiku-4.5`                                             | The default. The account is offered 22 models; no other was exercised.               |
| Authentication        | `gh` CLI sign-in, an explicit `GH_TOKEN`, and a rejected token | All three were exercised (§2, row 12).                                               |

The verified pair is recorded in [compat.ts](../src/runtime/compat.ts). `skillforge doctor` compares the installed pair against it: a different SDK or runtime is a **warning**, never a failure, with the advice to run `npm run test:live` before trusting results.

**Evidence labels** used throughout:

| Label      | Meaning                                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pinned** | Observed against the real runtime and re-checked by a committed test in [tests/sdk-smoke/](../tests/sdk-smoke/). `npm run test:live` re-runs it.     |
| **Live**   | Observed against the real runtime during M0 to M4. The evidence sits under the untracked `.skillforge/` directory; no committed test re-checks it.   |
| **Types**  | Read from the installed SDK's declarations or source. Not exercised.                                                                                 |
| **Docs**   | Stated in the official documentation. Not exercised.                                                                                                 |

Official documentation consulted: the [Node.js README](https://github.com/github/copilot-sdk/blob/main/nodejs/README.md), the [skills guide](https://github.com/github/copilot-sdk/blob/main/docs/features/skills.md) and the [streaming events guide](https://github.com/github/copilot-sdk/blob/main/docs/features/streaming-events.md). These links follow the `main` branch, which moves; facts attributed to them were read on the verification date.

## 2. Spike checklist (brief §3)

| #   | Area                   | What was found                                                                                                                                                                                                                                                                                                                                                                                | Evidence                                                                       |
| --- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | `CopilotClient`        | One client per trial: `new CopilotClient({ mode, baseDirectory, workingDirectory, env, gitHubToken?, logLevel })`, then `start()`; at the end `stop()` (returns a list of errors), with `forceStop()` as the escalation. `env` replaces `process.env` rather than extending it. The SDK exposes no process id. Empty mode refuses to construct without `baseDirectory` or `sessionFs` (§3.1). | Pinned (constructor guard, start and stop); Types (`env`)                      |
| 2   | `createSession`        | `availableTools` is mandatory in empty mode. The config is merged over the mode defaults, so a key that is present but `undefined` replaces a default (§3.1).                                                                                                                                                                                                                                 | Pinned (the `enableSkills` cases); Types (`availableTools`)                    |
| 3   | `skillDirectories`     | Accepts a parent root or a skill's own folder. Every skill under the path loads. Reported paths are the original locations, not copies.                                                                                                                                                                                                                                                       | Pinned                                                                         |
| 4   | `disabledSkills`       | The skill stays in the catalog with `enabled: false`; `skills.enable` and `skills.disable` toggle it at runtime. Disabling is not removal (§3.2).                                                                                                                                                                                                                                             | Pinned                                                                         |
| 5   | `mode`                 | `empty` loads no bundled skills; `copilot-cli` adds three even with an isolated home. `empty` still starts one bundled MCP server (§4).                                                                                                                                                                                                                                                       | Pinned (skills); Live, with the fix Pinned (MCP)                               |
| 6   | `workingDirectory`     | Tool file access resolves against it. Read-only runs left the fixture untouched and created no stray files.                                                                                                                                                                                                                                                                                   | Pinned                                                                         |
| 7   | Skill reload           | Not automatic. `skills.reload()` makes a newly added skill visible (§3.2).                                                                                                                                                                                                                                                                                                                    | Pinned                                                                         |
| 8   | Event callbacks        | `onEvent` delivers the full stream from `session.start` on, including ephemeral events. `getEvents()` is not used.                                                                                                                                                                                                                                                                            | Pinned (every live test consumes the stream); Live (`session.start`)           |
| 9   | Completion and timeout | `sendAndWait` bounds only the wait; it does not abort (§3.4). The runner enforces its own limit, calls `abort()` and reports `timed_out`.                                                                                                                                                                                                                                                     | Types; Pinned (timeout and cancel runs)                                        |
| 10  | Teardown               | `disconnect()`, `deleteSession()` and `stop()`, each bounded, escalating to `forceStop()`. No runtime process survived any run; tests find leaks by listing child processes. `abort()` and `forceStop()` against a genuinely hung runtime are unobserved (§10).                                                                                                                               | Pinned                                                                         |
| 11  | Permissions            | The callback receives a typed request per operation and returns `approve-once` or `reject`. A denial reaches the model as a failed tool result and the run still completes.                                                                                                                                                                                                                   | Pinned                                                                         |
| 12  | Authentication         | `gh` sign-in works when `gh` is on the PATH the runtime receives. An explicit token (`gitHubToken`) works. A rejected token fails at `createSession`, not at `start()`.                                                                                                                                                                                                                       | Pinned (`gh` sign-in, rejected token); Live (valid `GH_TOKEN`, via the doctor) |
| 13  | Token and usage        | Per-call usage events and session totals, including premium requests (§7).                                                                                                                                                                                                                                                                                                                    | Pinned                                                                         |
| 14  | Custom agents          | `customAgents` with `agent` is accepted, and an agent that lists a skill preloads it at startup as `context-load` (§3.3). Prompting a custom agent, `infer` and sub-agent delegation were **not** tested. The tool never uses custom agents.                                                                                                                                                  | Pinned (preload only)                                                          |

## 3. Findings that changed the implementation

### 3.1 Isolation and configuration

| #   | Finding                                                                                                                                                                                                                                                                                                                                                                                                                     | Evidence                                     | What the tool does                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `mode: "empty"` is not complete isolation. It excludes bundled skills, but the runtime still starts its bundled GitHub MCP server and adds that server's guidance to the system prompt (§4).                                                                                                                                                                                                                                | Live; the fix is Pinned                      | Disables the server in every session and attests the MCP surface after every run.                                                                         |
| 2   | Skills are **off** in empty mode (`enableSkills: false`). The SDK merges `{ ...modeDefaults, ...config }`, so a key set to `undefined` replaces the default instead of keeping it: `enableSkills: undefined` **turns skills on**, while omitting the key leaves them off.                                                                                                                                                   | Pinned (four cases); Types (the merge)       | The port passes only defined values and sets `enableSkills: true` explicitly. A comment in [sdk-port.ts](../src/runtime/copilot/sdk-port.ts) records why. |
| 3   | Empty mode requires `baseDirectory` or `sessionFs`. The constructor throws `CopilotClient was created with mode: 'empty' but neither 'baseDirectory' nor 'sessionFs' was set. Empty mode requires an explicit per-session persistence location; pick one.` `baseDirectory` becomes the runtime's `COPILOT_HOME`, and empty mode also turns off the OS keychain (`COPILOT_DISABLE_KEYTAR=1`), so stored logins are not used. | Pinned (constructor); Types (home, keychain) | Gives every trial its own `home` directory and an explicit tool set. Authentication comes from a token or the `gh` CLI.                                   |
| 4   | `mode: "copilot-cli"` with an isolated `baseDirectory` still adds three bundled skills (`customize-cloud-agent`, `github-pr-media`, `pr-stack`). On Windows their paths carry the extended-length `\\?\` prefix.                                                                                                                                                                                                            | Pinned                                       | Uses `empty` mode and compares catalog paths after removing the prefix.                                                                                   |
| 5   | `skillDirectories` takes a parent root (the guide says it is searched recursively) or the skill's own folder. **Every** skill under the path loads. Reported paths are where the skill actually lives.                                                                                                                                                                                                                      | Pinned; Docs (recursive search)              | A trial points at a directory containing exactly the candidate, and the catalog attestation checks that.                                                  |

### 3.2 The skill catalog

| #   | Finding                                                                                                                                                                                                                  | Evidence                                            | What the tool does                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 6   | A disabled skill is **not** an absent skill. `disabledSkills` leaves it listed with `enabled: false`.                                                                                                                    | Pinned                                              | A no-skill baseline is an empty catalog, never a disabled one. The catalog check fails on "present but disabled".             |
| 7   | The catalog is read once. A skill added after the session started stays invisible, even after `ensureLoaded()`, until `skills.reload()`, which returns `{ warnings: [], errors: [] }` and emits `session.skills_loaded`. | Pinned (visibility, return value); Live (the event) | Uses a fresh client per trial. A description optimizer must use a fresh session, or call `skills.reload()`, after every edit. |

### 3.3 Activation evidence

| #   | Finding                                                                                                                                                                                                                                                                                                                                                               | Evidence    | What the tool does                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 8   | The `skill.invoked` payload differs by trigger and is mostly undocumented. The streaming events guide lists only `name`, `path`, `content` and `allowedTools?`. The keys actually observed are in the table below, and `trigger` is optional in the types.                                                                                                            | Live; Types | Requires only `name`, `path` and `content`. A missing or unrecognised `trigger` gives the verdict `unknown`, never `forced` or `invoked`. |
| 9   | Timing differs by trigger. An agent-invoked event arrives **after** the model's `skill` tool call completes. A forced one arrives at startup, **before** `user.message`. A preload arrives at startup with no prompt at all (Appendix A).                                                                                                                             | Live        | Collects events as they arrive and does not depend on a global order.                                                                     |
| 10  | `skills.getInvoked()` lists `agent-invoked` and `user-invoked` skills but **not** `context-load` preloads.                                                                                                                                                                                                                                                            | Pinned      | Uses it only as a cross-check (`activationCrossCheck.agrees`). The event stream is the source of truth.                                   |
| 11  | A forced activation is `commands.invoke` with the skill's name, which is what `/name` does in the CLI. The forced event's `content` begins `The user explicitly invoked the "/<name>" skill. Follow its instructions now.` and continues with the skill's `<skill-context>` block. A prompt that merely starts with `/<name>` is plain text, not a forced activation. `commands.invoke` itself makes no model call: it records the `user-invoked` event and returns an `agent-prompt` whose `prompt` is that text, with the `input` as `ARGUMENTS:` at the end of the block. For a skill with `user-invocable: false` it fails with `Unknown slash command: /<name>` and records nothing. | Pinned      | Forced runs are a separate mode with their own verdict, `forced`, and are never scored as auto-selection. `eval run --activation forced` sends the returned prompt in place of the case prompt, and refuses a skill with `user-invocable: false` before any session starts. |
| 12  | A custom agent whose `skills` lists a skill preloads it as `context-load`.                                                                                                                                                                                                                                                                                            | Pinned      | Never passes `customAgents`. If it ever does, the `getInvoked()` cross-check must exclude `context-load`.                                 |

Keys observed on `skill.invoked`, by trigger. The event is not ephemeral.

| Trigger         | Keys                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `agent-invoked` | `name, path, content, allowedTools, source, description, trigger, model, invokedAtTurn`           |
| `user-invoked`  | `name, path, content, disableModelInvocation, source, description, trigger, invokedAtTurn`        |
| `context-load`  | `name, path, content, disableModelInvocation, source, description, trigger, model, invokedAtTurn` |

`invokedAtTurn` was `0` for the forced and preloaded runs and `4` in both agent-invoked runs, which happened during the first model call. It does not look like a prompt-turn index, its meaning is undocumented, and the tool does not use it.

### 3.4 Runtime behaviour

| #   | Finding                                                                                                                                                                                                                                                                                                                                                                                             | Evidence                                  | What the tool does                                                                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 13  | The RPC namespaces the tool uses, `skills.*`, `commands.*`, `tools.*`, `mcp.*` and `agent.*`, are marked `@experimental` in the type declarations.                                                                                                                                                                                                                                                  | Types                                     | Isolates every call in [sdk-port.ts](../src/runtime/copilot/sdk-port.ts). The doctor warns on version drift and [compat.test.ts](../tests/sdk-smoke/compat.test.ts) is the regression net. |
| 14  | `sendAndWait(prompt, timeoutMs)` only bounds the wait. The declaration says the timeout "does not abort in-flight agent work".                                                                                                                                                                                                                                                                      | Types; the abort path is Pinned           | Enforces its own wall-time limit (prompt to idle), calls `abort()` with a bound, and gives the SDK a timeout 5 s longer as a backstop.                                                     |
| 15  | `tools.getCurrentMetadata()` reports the "currently initialized" tools and is typed as possibly `null`; `tools.initializeAndValidate()` builds the list for callers that need it before `send`. In this configuration the requested tools were already listed right after `createSession`, and `initializeAndValidate()` left them unchanged. The `skill` tool is offered only when a skill exists. | Pinned; Types (nullable)                  | The pre-prompt surface check reads the list and falls back to `initializeAndValidate()` if it is `null`. That fallback has not been exercised against the real runtime.                    |
| 16  | Most events are undocumented, and many are ephemeral (`assistant.usage`, `session.usage_info`, `session.skills_loaded`, `session.mcp_servers_loaded`, `session.tools_updated`, `session.idle`, `model.messages_snapshot` and others). `skill.invoked`, `user.message`, `permission.requested`, `permission.completed`, `session.start` and `session.shutdown` are not.                              | Live                                      | Subscribes through `onEvent` before the session is created. Whether `getEvents()` includes ephemeral events was not tested, so it is not used.                                             |
| 17  | `allowed-tools` frontmatter did not bypass the permission callback. In two probe sessions the runtime parsed the field (`skill.invoked.allowedTools` carried the list) yet sent a `permission.requested` for all 15 file-tool calls, and the handler's 8 denials held. The SDK's type comment says such tools are auto-approved while the skill is active.                                          | Live (2 probe sessions); Types            | Decides every request in its own callback and warns about the field (`ALLOWED_TOOLS_NOT_GRANTED`). A shell was not tested: none is offered.                                                |

### 3.5 Environment

| #   | Finding                                                                                                                                                                                                                                                                               | Evidence                                                | What the tool does                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 18  | `gh` sign-in works only when `gh` is on the PATH the runtime receives. The tool passes an allowlisted environment rather than `process.env`.                                                                                                                                          | Live                                                    | Appends the default `gh` install folders, plus anything in `SKILLFORGE_EXTRA_PATH`, to the runtime's PATH. The doctor reports what it appended.          |
| 19  | Token precedence in this tool is `SKILLFORGE_GITHUB_TOKEN`, then `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`. A token is passed as the SDK's `gitHubToken`, which turns off the logged-in-user fallback.                                                                       | Pinned (rejected token); Live (valid `GH_TOKEN`); Types | Never prints a token. The doctor names only the variable it came from.                                                                                   |
| 20  | The SDK does not export `./package.json`, so the version cannot be imported. The SDK depends on `koffi`, whose install script npm 11 skips unless approved; the stdio transport does not need it and the live suite passes without it. The SDK allows Node `^20.19.0 \|\| >=22.12.0`. | Live; Types                                             | Reads the version from the installed package directory. Declares `engines.node` as `^22.18.0 \|\| ^24.0.0 \|\| >=26.0.0`: 22.18 is the first 22.x release that runs the TypeScript sources without a flag, and odd-numbered releases below 26 are not claimed. |
| 21  | The model sees the isolated sandbox path in its `session_context`, and that path contains the operating-system user name (through `TEMP`).                                                                                                                                            | Live                                                    | Disclosed rather than hidden (§10). Each trial has its own random sandbox path, so the two arms of an A/B run do not see identical paths.                |
| 22  | Without a `connection` option the SDK picks its transport from `COPILOT_SDK_DEFAULT_CONNECTION` in the calling process's environment, not from `env`. `inprocess` selects a transport that rejects the `env` this tool passes; a value other than `stdio` or `inprocess` throws.      | Pinned (`inprocess`); Live (invalid value)              | Passes `RuntimeConnection.forStdio()`, so the variable has no effect. [compat.test.ts](../tests/sdk-smoke/compat.test.ts) tries both values.             |
| 23  | The model's tools (`view`, `glob`, `grep`, `create`, `edit`) can create a file but not a folder: `create` fails with "Parent directory does not exist" and `edit` needs an existing file. Told to write `<name>/SKILL.md` into an empty workspace, the model cannot.                  | Live (18 failed `create` calls, one run; exit 3)        | Creates the folders before the model starts, says so in the prompt, and re-creates them for a repair. The fake port now refuses a missing parent too.    |
| 24  | The runtime sends no permission request for calls into its own session folder, `<home>/session-state/<id>/`. In 42 logs, 11 of 141 successful file-tool calls had none (8 `view`, 3 `create`); all 11 were in authoring sessions and in that folder.                                  | Live (authoring sessions; none in 34 trial logs)        | Matches calls to requests after each turn (`mediation`): a call outside the allowed folders voids the trial, a write into the folder warns (§10).        |
| 25  | The `edit` tool changes a file that was in the workspace before the session started, in place. In a `skillforge edit` session the model called `view` twice, then `edit` on the seeded `<name>/SKILL.md`, then `create` for `changes.md`. Each of the four calls raised a permission request, the policy approved it, and the call succeeded. | Live (one `edit` run, 4 calls)                          | `skillforge edit` seeds the workspace with a copy of the skill without `evals/`, and collects every file in it afterwards, changed or not. Nothing outside `<name>/` and `changes.md` is kept. |
| 26  | Empty mode removes the runtime's `environment_context` section from the system prompt, and that section is the only place the model is told its working directory. The SDK sends `environment_context: { action: "remove" }` unless the app sets that section itself. | Live (one run, then 30 trials with the fix against 30 without); Pinned (live test), plus an offline unit test; Types (`getSystemMessageConfigForMode` in `dist/client.js`) | Passes `systemMessage: { mode: "customize", sections: { environment_context: { action: "preserve" } } }`, which keeps the runtime's own text. A comment in [sdk-port.ts](../src/runtime/copilot/sdk-port.ts) records why. |

**The environment context (row 26).** Before the fix the `system.message` event held no `<environment_context>`. The only absolute path in the prompt was the session folder in `<session_context>`, and the workspace (the `cwd` of `session.start`) never appeared. Models guessed absolute paths instead: §12.2, item 2 records denied reads of `/`, `/home` and `C:\home`, and the only writes outside the workspace on record are the `create` calls into the session folder (row 24). A side-by-side measurement confirmed that the missing working directory was the cause (below). Eval trials send the user's test prompt unchanged, so the prompt cannot carry a workaround. With the fix, one live run (`-t "a skill the model chooses to use"`) showed the runtime's section, 534 characters:

```text
<environment_context>
You are working in the following environment. You do not need to make additional tool calls to verify this.
* Current working directory: <sandbox>\<id>\ws
* Git repository root: Not a git repository
* Operating System: windows
* Available tools: git, curl, gh
CRITICAL: Since you're running on Windows, always use Windows-style paths with backslashes (\) as the path separator. Do not attempt to use forward-slash-separated paths as it will not work.
</environment_context>
```

The working directory is inside the sandbox, so it carries the OS user name, as the session folder already did (row 21). "Available tools" lists programs the runtime found on its `PATH`, not tools the model can call: no shell is offered. The section held no directory listing, account name or repository name. A sandbox root inside a Git work tree was not tried, so whether the section would then name that repository is not observed; empty mode's `enableHostGitOperations: false` (`configDefaultsForMode` in `dist/client.js`; the declaration says it keeps git context out of the system prompt) may already omit it. The default root, `%TEMP%\skillforge`, is not in a work tree. The live test _tells the model its working directory in the system prompt, as a real Copilot session does_ pins the fix, and the offline [sdk-port.test.ts](../tests/unit/sdk-port.test.ts) checks the setting the SDK sends.

**What the fix changed.** On 2026-11-21 the same four commands ran at the same time from two checkouts, one at the commit before the fix and one with it: `eval run` on both example skills (3 repeats for stock-level-report, 1 for release-notes) and `trigger test` on both (1 repeat). That is 30 trials each way, with `claude-haiku-4.5` and concurrency 2, and every trial was valid.

| | Without the fix | With the fix |
| --- | --- | --- |
| `<environment_context>` in the `system.message` event | 0 of 30 | 30 of 30 |
| Trials with a denied request | 14 of 30 | 0 of 30 |
| Denied permission requests | 16 of 89 | 0 of 78 |
| Failed file-tool calls | 16 of 102 | 0 of 92 |
| Model calls per trial (mean) | 4.33 | 3.87 |
| Input tokens per trial (mean) | 21,771 | 20,010 |

All 16 denials were reads the model aimed outside the workspace: `/`, `/home`, a `/home/session-state/<id>` folder, `/inventory.csv`, `/commits.txt` and the benchmark folder. Pass counts and trigger results moved by at most one trial in any arm, which samples this small cannot tell from noise, so the measured gain is fewer wasted calls, not better results. Premium requests are billed per session, so both sides cost the same (9.9).

**Comparing runs.** The original spike, stock-level and release-notes runs (including the §14 loops) predate the fix. Do not compare their denial counts or scores directly with the later version-comparison runs. Dates and SDK versions alone do not identify the setting: read the `content` of the `system.message` event in `events.jsonl` and check for `<environment_context>`. A `doctor` check sends no model prompt.

## 4. The built-in GitHub MCP server

**What happened.** In `mode: "empty"` with an explicit tool allowlist, the runtime still started its bundled `github-mcp-server` at the first turn. The server connected (six tools) using the user's GitHub sign-in. The allowlist held, so the model was never offered its tools, but the runtime injected **948 characters** of the server's usage guidance ("GitHub MCP Server … Tool selection guidance …") into the system prompt. The brief assumed that `mode: "empty"` excludes runtime-bundled defaults. That holds for bundled skills, not for this server.

**Why it matters.** A connected, authenticated server is a surface the tool promises to deny (brief §14), even if the model cannot call it. The guidance was present in both arms of a comparison, so it was not a difference between them, but it made the isolation claim false and added about 250 input tokens to the first call of every run. Whether it changed the model's behaviour was not measured.

**Evidence.** Six scenarios were run before and after the fix. The runtime's second system message was exactly 948 characters shorter in all six (6,302 to 5,354 with a skill; 5,917 to 4,969 for the baseline; 4,836 to 3,888 for the permission-block run). The first system message was unchanged at 4,611 characters (4,605 for the permission-block run). The guidance appeared in three stored events before the fix (`session.mcp_servers_loaded`, `system.message`, `model.messages_snapshot`) and in none after.

| Scenario         | First-call input tokens before | After | Saved |
| ---------------- | ------------------------------ | ----- | ----- |
| positive¹        | 4,874                          | 4,624 | 250   |
| forced           | 5,305                          | 5,052 | 253   |
| slash-text       | 4,856                          | 4,609 | 247   |
| near-miss        | 4,872                          | 4,618 | 254   |
| baseline         | 4,515                          | 4,268 | 247   |
| permission-block | 3,770                          | 3,521 | 249   |

¹ The "before" sample for `positive` is the deliberately sabotaged run shown below, which is equivalent to the old behaviour. These are single samples; the 948-character difference is the exact evidence, and the 247 to 254 token range is consistent with it.

**The fix.** Every session passes `disabledMcpServers: ["github-mcp-server"]` ([`DISABLED_MCP_SERVERS`](../src/runtime/isolation/surface.ts)). Afterwards `mcp.list` reports `{ name: "github-mcp-server", status: "disabled", source: "builtin" }`, `mcp.listTools` fails with "not connected", and the turn completes normally. Version 1.0.34 has no broader switch: the only related session settings are `disabledMcpServers`, `includedBuiltinSkills` and `includedBuiltinAgents` (Types).

**How it is kept true.**

1. **Before any prompt** (`doctor` only): the _Tool and MCP surface_ check reads the tool list and MCP servers. It proves the configuration, not that nothing connects later.
2. **After the turn** (every run except a cancelled one): the server connects lazily, so only a post-turn read can see it. Any server whose status is not `disabled` or `not_configured` turns a `completed` run into `blocked` with `CONTAMINATED_SURFACE` (exit code 5), so it cannot be scored. A failed, timed-out or mid-turn blocked run keeps its status and records the surface, read after the abort; a trigger trial from such a run is scored only if that surface was read and clean. A cancelled run, or one whose abort failed, has no surface. A surface that cannot be read never blocks a completed run; the doctor warns instead.
3. **A future bundled server** fails loudly and names itself; the fix is to extend `DISABLED_MCP_SERVERS`.

Two live tests in [live.test.ts](../tests/sdk-smoke/live.test.ts) pin the fixed behaviour: _ran with exactly the requested tools and no MCP server running_ and _never started the runtime's built-in MCP server, so its guidance never reached the prompt_. The offline runner and preflight tests cover the attestation with a fake runtime.

**Sabotage check.** With the fix switched off (`disabledMcpServers: []` in `sdk-port.ts`), one live run produced this result. The skill activated and the report was written, yet the run was refused as a measurement:

```text
status=blocked verdict=unknown activated=["stock-level-report(agent-invoked)"] wall=13671ms tokens=33828in/1004out premium=0.33 calls=6 error=CONTAMINATED_SURFACE: …MCP server "github-mcp-server" is connected (source builtin); an isolated session must have none running.
```

This was a single recorded run (Live). It is not a committed test, because reproducing it costs a premium request and needs a production-code edit. To repeat it, make that edit and run `npm run test:live -- -t "a skill the model chooses to use"`.

**Prompt composition.** After the fix, across the six scenarios, the stored events contain none of "GitHub MCP Server", "Tool selection guidance", the GitHub account name or the repository name. The system prompt is the runtime's default text with no user instructions, and the only difference between the with-skill and baseline prompts is the `<available_skills>` block. Those runs predate §3.5, row 26: the prompt now also keeps the runtime's `<environment_context>` section.

## 5. Anatomy of a trial

Each trial is one fresh client, one session and one prompt. Cleanup runs on every path and is bounded: disconnect, delete the session, stop the runtime, then `forceStop()` if that fails.

```mermaid
flowchart TD
    S["Start runtime, create session"] -->|"rejected"| B1["blocked: AUTH_MISSING,<br/>POLICY_BLOCKED, ..."]
    S --> C{"Catalog is exactly<br/>the expected skills?"}
    C -->|"no"| B2["blocked: CONTAMINATED_CATALOG<br/>(no prompt sent)"]
    C -->|"yes"| A{"Abort signal<br/>already fired?"}
    A -->|"yes"| K0["cancelled: no prompt sent,<br/>nothing to abort"]
    A -->|"no"| P["Send prompt"]
    P --> E{"How did the turn end?"}
    E -->|"wall-time limit"| T["timed_out, abort sent"]
    E -->|"abort signal"| K["cancelled, abort sent"]
    E -->|"error"| F["failed, or blocked<br/>when classified"]
    E -->|"idle"| M{"MCP server<br/>running?"}
    M -->|"yes"| B3["blocked: CONTAMINATED_SURFACE"]
    M -->|"no"| D["completed: assess activation"]
```

The abort signal is checked once more immediately before the prompt is sent, after the catalog has been attested and, in a forced run, after the skill command has been invoked. A signal that fired during any earlier step therefore ends the trial as `cancelled` without a model request, and the session is not aborted because nothing is in flight. The startup steps themselves are not interrupted; each is bounded only by its own timeout. A catalog that is not the expected set is still reported as `blocked`, whatever the signal did. A live test fires the signal right after the real runtime starts: the trial ended `cancelled` with "Cancelled before the prompt was sent.", the catalog attested, no usage, a clean shutdown, and six events recorded (none of them a `user.message`, `model.*` or `assistant.*` event). The same test against the earlier behaviour, with the check removed in a scratch copy, sent the prompt anyway: the run `completed`, the model made 6 calls and used 0.33 premium requests. A signal that fires during session creation or the catalog read is covered by the fake runtime only (§10).

A missing `skill.invoked` event is a negative only on a `completed` run. On any other status it is `unknown`. Activation is decided by [`assessActivation`](../src/runtime/copilot/activation.ts); the first matching rule wins:

| #   | Condition                                                                                  | Verdict       |
| --- | ------------------------------------------------------------------------------------------ | ------------- |
| 1   | The catalog or the MCP surface was contaminated                                            | `unknown`     |
| 2a  | Without-skill arm: any skill activated                                                     | `unknown`     |
| 2b  | Without-skill arm, nothing activated, run `completed`                                      | `not_invoked` |
| 2c  | Without-skill arm, nothing activated, run not `completed`                                  | `unknown`     |
| 3   | Any activation that is not matching: another name, the same name from another path, or no path | `unknown` |
| 4   | A matching `user-invoked` or `context-load` event                                          | `forced`      |
| 5   | A matching `agent-invoked` event, even if the run later failed, timed out or was cancelled | `invoked`     |
| 6   | A matching event whose `trigger` is missing or unrecognised                                | `unknown`     |
| 7a  | None of the above, run `completed`                                                         | `not_invoked` |
| 7b  | None of the above, run not `completed`                                                     | `unknown`     |

"Matching" means the event's path is the `SKILL.md` of the snapshot this arm was offered: `candidate.snapshot/<name>/` for the skill (the new version in a version comparison), `baseline.snapshot/<name>/` for the previous version. [`attestCatalog`](../src/runtime/copilot/activation.ts) applies the same comparison to the catalog, with the Windows `\\?\` prefix removed. The catalog is accepted only if every expected skill is present, enabled and at the expected path, and nothing else is visible. Rule 3 comes before rules 4 to 6, so a run that activated both the expected skill and anything else is `unknown`, and the grader marks such a with-skill or previous-version trial invalid. Before version comparisons were added, only a same-name activation from another path was ranked this way, and after rules 4 to 6.

That verdict says whether the skill was used at any point; `trigger test` uses it by default. With [`--trigger-rule first-tool`](./evaluation-methodology.md#choosing-the-trigger-rule), the trigger grade instead uses the first-tool verdict returned beside it. Contamination, injection and an unrecognised event trigger still take precedence. [`extractFirstToolCall`](../src/runtime/copilot/events.ts) reads whichever comes first in the stream: the first request of an `assistant.message` that has `toolRequests`, or a `tool.execution_start`:

| First tool call                                                        | First-tool verdict |
| ---------------------------------------------------------------------- | ------------------ |
| `skill` naming the offered skill, with a matching `agent-invoked` event | `invoked`          |
| `skill` naming the candidate, but no matching `agent-invoked` event    | `unknown`          |
| `skill` whose `arguments.skill` is missing, empty or not a string      | `unknown`          |
| `skill` naming another skill, or any other tool                        | `not_invoked`      |
| None, and a matching `agent-invoked` event anyway                      | `unknown`          |
| None, run `completed`                                                  | `not_invoked`      |
| None, run not `completed`                                              | `unknown`          |

Live evidence behind the reading: the `skill` tool's request carries the skill's name as `arguments.skill`, and in the stored trigger trials of the docx description comparison (906 trials run with this tool against the real runtime, outside this repository), every one of the 800 trials that called a tool started its tools in the order the model requested them. The feature branch reported reproducing every stored any-time verdict, validity and outcome on replay. That is evidence about reading events, not a head-to-head comparison of the skills produced by the two creators.

## 6. Observed failure shapes

| Situation                         | What the SDK and runtime did                                                                                                                                                                                                                                      | Tool result                                                                                          | Exit |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---- |
| Rejected token                    | `start()` succeeds. `getAuthStatus()` reports `isAuthenticated: false`. `createSession` rejects (JSON-RPC code −32603): `Request session.create failed with message: Authentication failed: Failed to validate SDK token (401): GitHub returned: Bad credentials` | `blocked` / `AUTH_MISSING`                                                                           | 4    |
| Unsupported model                 | A `session.error` event (`errorType: "query"`, `Execution failed: Model "…" is not available.`) on the first request; no usage                                                                                                                                    | `blocked` / `MODEL_UNAVAILABLE`                                                                      | 4    |
| Wall-time limit                   | The runner calls `abort()`. Events: `abort` (`reason: "user_initiated"`), `agent.interrupted`, `model.call_finished` (`outcome: "cancelled"`), `model.turn_failed`, then `session.shutdown` (`routine`). No usage was reported.                                   | `timed_out` / `TIMEOUT`, verdict `unknown`                                                           | 5    |
| Abort signal                      | The same event sequence. Usage for the model calls that finished before the abort was reported.                                                                                                                                                                   | `cancelled` / `CANCELLED`; the verdict stays `invoked` if an agent-invoked event had already arrived | 5    |
| Permission denied                 | The tool call completes with `success: false` ("The user rejected this tool call. …"). `permission.completed` carries `result.kind: "denied-interactively-by-user"`; an approval carries `approved`.                                                              | The run stays `completed`                                                                            | n/a  |
| Catalog is not the expected set   | Detected before any prompt.                                                                                                                                                                                                                                       | `blocked` / `CONTAMINATED_CATALOG`; no prompt is sent                                                | 5    |
| MCP server running after the turn | The prompt was answered.                                                                                                                                                                                                                                          | `blocked` / `CONTAMINATED_SURFACE`; refused as a measurement                                         | 5    |

Quota, rate-limit and policy failures are classified from the error category the runtime reports (`QUOTA_EXCEEDED`, `RATE_LIMITED`, `POLICY_BLOCKED`), but none has been seen against the real runtime. They are covered only by the fake runtime. The classification and the exit-code table are in [errors.ts](../src/utils/errors.ts).

## 7. Usage and billing

Each model call emits an ephemeral `assistant.usage` event. The four calls of the `positive` run:

| Call      | Input      | Cache read | Cache write | Output  | `cost`             |
| --------- | ---------- | ---------- | ----------- | ------- | ------------------ |
| 1         | 4,624      | 0          | 4,614       | 213     | 0.33               |
| 2         | 5,227      | 4,614      | 603         | 123     | 0.33               |
| 3         | 5,515      | 5,217      | 292         | 334     | 0.33               |
| 4         | 5,875      | 4,150      | 1,719       | 77      | 0.33               |
| **Total** | **21,241** |            |             | **747** | **1.32 if summed** |

- **Never sum `cost`.** Summing gives 1.32, but `session.shutdown` reports `totalPremiumRequests: 0.33`: premium requests are charged per prompt, not per model call. The tool reads `totalPremiumRequests` from `session.shutdown` or `session.usage_checkpoint` ([events.ts](../src/runtime/copilot/events.ts)).
- **`inputTokens` includes the cache tokens.** The usage documentation says so, and every call above is consistent with it (call 2: 4,614 + 603 = 5,217 of 5,227).
- **Absent usage is `null`, never 0.** A timed-out run reported no usage. Whether the server still charged for it is unknown.
- **The model list does not give the multiplier.** `listModels()` reported `billing.multiplier` as undefined for this account, so the 0.33 for `claude-haiku-4.5` comes only from the runtime's own usage events.
- `assistant.usage` also carries account-specific fields (`quotaSnapshots`, `copilotUsage`). Stored events replace them with `"[omitted]"`.

Related reading in the SDK documentation: _Usage and billing metrics_.

## 8. Reference runs

One full live run on 2026-11-15 (04:43 to 04:44 local), after the MCP fix. Each scenario ran once.

| Run                 | Status / verdict                        | Wall time      | Tokens in / out | Model calls |
| ------------------- | --------------------------------------- | -------------- | --------------- | ----------- |
| positive            | `completed` / `invoked` (agent-invoked) | 8,747 ms       | 21,241 / 747    | 4           |
| forced              | `completed` / `forced` (user-invoked)   | 8,159 ms       | 21,764 / 733    | 4           |
| slash-text          | `completed` / `invoked` (agent-invoked) | 10,482 ms      | 37,934 / 829    | 7           |
| near-miss           | `completed` / `not_invoked`             | 6,682 ms       | 19,714 / 585    | 4           |
| baseline (no skill) | `completed` / `not_invoked`             | 11,828 ms      | 23,380 / 1,084  | 5           |
| permission-block    | `completed` / `not_invoked`             | 2,664 ms       | 7,206 / 173     | 2           |
| cancel              | `cancelled` / `invoked`                 | 5,828 ms       | 4,629 / 256     | 1           |
| timeout             | `timed_out` / `unknown`                 | 2,505 ms       | none reported   | none        |
| bad-model           | `blocked` / `MODEL_UNAVAILABLE`         | 353 ms         | none            | none        |
| bad-auth            | `blocked` / `AUTH_MISSING`              | startup 268 ms | none            | none        |

- Every run that reached the model and reported usage cost 0.33 premium requests. Startup took about 164 ms for normal runs.
- Cleanup was graceful in every run (disconnected, session deleted, runtime stopped, no forced stop), except `bad-auth`, which never created a session.
- Prompts ([support.ts](../tests/sdk-smoke/support.ts)):
  - positive: "Our warehouse export is in inventory.csv in this folder. Which items are running low and need reordering? Please put together the report."
  - near-miss: "Convert inventory.csv into a Markdown table I can paste into our wiki. Save it as inventory.md."
- The `slash-text` prompt starts with `/stock-level-report` as plain text. The model then chose the skill itself, which is why the tool never treats such a prompt as a forced activation.
- These are **samples, not statistics.** They show that the measurement path works end to end. They say nothing about how often a model activates the skill. Activation and output quality are separate axes: the baseline wrote `REORDER_REPORT.txt` and never the skill's `stock-report.json`.

**Where the evidence lives.** The live tests write `result.json`, `events.jsonl` and `summary.txt` for each run into `.skillforge/runs/live-smoke/<run>/`. That directory is untracked, and running `npm run test:live` regenerates it with different timings and token counts. `events.jsonl` is sanitised (account-specific fields replaced by `"[omitted]"`, secrets redacted) but still contains local absolute paths. The committed [scenario-a.excerpt.jsonl](../tests/fixtures/events/scenario-a.excerpt.jsonl) is a curated 50-event excerpt of a real run with placeholder paths, replayed offline by [events.test.ts](../tests/unit/events.test.ts).

## 9. Reproducing this report

From `tools\copilot-skill-creator` in PowerShell:

```powershell
npm ci
npm run check                                                  # typecheck, lint, offline tests; no credentials
npm run skillforge -- doctor                                   # free: sends no prompt
npm run test:live -- tests/sdk-smoke/compat.test.ts            # free: the SDK behaviour checks, about 10 s
npm run test:live -- -t "fires during startup"                 # free: a cancel before the prompt sends nothing, about 5 s
npm run test:live -- -t "a skill the model chooses to use"     # 1 model run, about 0.33 premium requests
npm run test:live -- -t "controls"                             # 2 model runs, about 0.66 premium requests
npm run test:live -- tests/sdk-smoke/evaluation.test.ts        # M1: 4 model runs, about 1.3 premium requests, about a minute
npm run test:live                                              # the whole live suite, about 14 model runs
```

The live commands need network access, a `gh` sign-in or one of the token variables (§3.5, row 19), and `gh` reachable by the runtime (default install folders are added automatically; use `SKILLFORGE_EXTRA_PATH` for others). The exit gate for M0 is the two `-t` commands: one live positive activation and one completed negative control.

The exit gate for M1 is [evaluation.test.ts](../tests/sdk-smoke/evaluation.test.ts), which drives the real CLI against the real runtime. Twelve of its thirteen tests share four model sessions (the two trials of `eval run` and the two of `trigger test`). The thirteenth, "a rejected token", sends no prompt, so adding `-t "rejected token"` to the `evaluation.test.ts` command runs it alone, for free. The tests pin what §12 reports: one command runs a paired with/without-skill benchmark; the artifacts hold the exact `skill.invoked` evidence, tied by hash to a snapshot of the skill; the baseline has no candidate-skill event; the skill folder, the sandboxes and the process table are clean afterwards; and no artifact holds a private path or a credential. They also expect the clear positive prompt to be a true positive and the near-miss prompt a true negative, so a failure there can mean the model behaved differently rather than that the tool is broken: read `.skillforge/runs/live-cli/` before deciding. They do not assert whether the model's file passed the execution checks.

[compat.test.ts](../tests/sdk-smoke/compat.test.ts) never sends a prompt. It pins the behaviours in §2 and §3 that can be observed without the model: the constructor guard, the four `enableSkills` cases, `skillDirectories` in both forms, bundled skills in `copilot-cli` mode, the tool list before any prompt, `disabledSkills` with `enable` and `disable`, skill reload, custom-agent preload, forced activation through `commands.invoke` (and its refusal for a `user-invocable: false` skill), that `COPILOT_SDK_DEFAULT_CONNECTION` cannot change the transport (§3.5, row 22), where the runtime finds a skill that `install` placed and that skillforge's own sessions do not find it (§15.1), and that no runtime process is left behind.

**Adopting a new SDK version.** Update the pin, run the doctor, then run the free compat suite: a failure names the behaviour that changed. Run the two `-t` commands and `evaluation.test.ts`, then update `VERIFIED` in [compat.ts](../src/runtime/compat.ts) and this report.

## 10. Known limitations

- **Platform and Node.** Only Windows was exercised, and the live runs used Node 26 only; Node 22 and 24 ran the offline tests (§15.4). Path handling for other platforms is covered by unit tests that pass the platform in, not by a real runtime.
- **One model.** Only `claude-haiku-4.5` was run. Other models may differ in how readily they invoke skills and in how usage is reported.
- **Hung runtime.** `abort()` and `forceStop()` were observed only against a responsive runtime.
- **Failed cleanup.** A runtime that would not stop and a workspace that would not delete were exercised only with a fake runtime and a stubbed file-system error. In the 20 live trials cleanup was complete every time (§12.3). Whether a process really survives a failed stop is unproven: skillforge records that the runtime was not confirmed stopped, warns, and exits 5.
- **Timed-out billing.** A timed-out run reports no usage; whether it consumed a premium request is unknown.
- **`user-invocable` written as a string.** `user-invocable: false` is pinned (§3.3, row 11). A quoted `"false"` is not recognised by skillforge's check, and what the runtime does with it was not tested; if it refuses the command, the trial fails and is invalid.
- **Custom agents.** Prompting a custom agent, `infer` and delegation through sub-agents were not tested.
- **`getEvents()`.** Whether it includes ephemeral events was not tested.
- **Other bundled MCP servers.** Another runtime version, or another name, may bundle more servers. The post-turn surface check is the protection, not a list.
- **Quota, rate-limit and policy errors.** Never seen live (§6).
- **Sample sizes.** Every reference run is a single sample (§8).
- **Privacy.** The model sees the sandbox path, which contains the OS user name (§3.5, row 21). Its environment context also gives the workspace path, the operating system and the names of programs on the runtime's `PATH` (§3.5, row 26). A short fixed sandbox root would avoid the user name; none is implemented.
- **Experimental APIs.** Everything under `skills.*`, `commands.*`, `tools.*`, `mcp.*` and `agent.*` can change without notice (§3.4, row 13).
- **Concurrency above 2.** Never run. The default is 1 and the maximum 8.
- **Interrupts.** No real Ctrl-C, Ctrl-Break or closed console was ever sent to skillforge. On Windows, a signal sent with `process.kill` ends a Node process without calling its listener: [Node's documentation](https://nodejs.org/api/process.html#signal-events) says so, and SIGINT and SIGTERM sent by a process to itself confirmed it (3 of 3). The signal handling in [interrupt.ts](../src/cli/interrupt.ts) is tested offline with a stand-in for `process`: the messages, the exit codes, the 30 s and 8 s waits, and that the workspaces are removed and reported before the process ends. Its wiring in [index.ts](../src/cli/index.ts) is not tested, and neither is `--open` against a real session. The abort path was observed in M0's cancel run, and a live test covers a signal that fires right after the runtime starts (§5). Offline tests cover an already-aborted signal and a signal at each earlier startup step, against the fake runtime only. Quitting at once was measured live without a signal:
  - The runtime is a child process of skillforge. It was gone within 2 s of skillforge ending, whether skillforge exited or was killed (2 of 2 each), so a runtime is not orphaned.
  - Windows refuses to remove a sandbox while its runtime is still working in it (`EPERM`). That held even with retries for about 1.4 s (2 of 2), so the sweep first ends every runtime this process started, with `forceStop()` not awaited, and then retries the removal for up to about 0.4 s. A probe of that order removed the sandbox in 23 to 27 ms (3 of 3), and the live test's sweep took 2, 32 and 33 ms in the three runs that were timed.
  - This relies on SDK 1.0.34 sending the kill in `forceStop()` before its first `await` on the stdio transport (`dist/client.js`). The live test "a process that is cut short…" in [processes.test.ts](../tests/sdk-smoke/processes.test.ts) fails if that stops being true. With the stop removed, the test failed with `EPERM`.
  - A runtime whose `stop()` reported errors stays on the sweep's list. That path is not tested.
- **Failed trials inside a benchmark.** A timed-out or blocked trial inside a benchmark was exercised only against the fake runtime. All 20 live trials completed.
- **Textual scrubbing.** Redaction matches known spellings of the home folder, the benchmark folder and the sandbox root, and the shapes of secrets (§12.2). The spellings include percent-encoded paths and `file:///` URLs, and a drive written the Git Bash (`/c/`) or WSL (`/mnt/c/`) way; the live artifact scan in [leaks.ts](../tests/support/leaks.ts) looks for the same spellings, independently of the scrubber. None of these extra spellings has been seen in a live artifact; they were added after review. Windows 8.3 short names, a space written as `+` and a path encoded twice are not recognised, and the copies in `outputs/` are not redacted.
- **Host settings.** A benchmark's `manifest.json` names the token variable, the passed proxy, certificate, locale, time-zone and XDG variables that were set, the folders appended to `PATH`, and whether the sandbox root was the default. It never records their values, because a proxy URL can carry a password, so two benchmarks with the same names may still have run under different settings. What the runtime and `gh` read from your profile folders, such as the `gh` sign-in, is not recorded. Manifests written before these fields were added have only `os` and `node`.
- **Reserved Windows device names.** Ids, skill names and path segments are refused when they are a name that [Microsoft lists as reserved](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file): `con`, `prn`, `aux`, `nul`, `com1` to `com9` and `lpt1` to `lpt9`, with or without an extension. `com0` and `lpt0` are refused as well, though the list does not include them. The rule applies on every platform. Of the names tried in one probe (Windows 11, build 10.0.26300) only `nul` did harm: Node created a folder with that name, and `rd` and `Remove-Item` could not remove it (Node could). `rd` removed folders called `con`, `prn`, `aux`, `nul.txt`, `com0` to `com9`, `lpt0` to `lpt9`, the superscript spellings, `conin$` and `conout$`, so those names are refused on the strength of the documentation, not of a failure seen here. The superscript spellings the page lists (`COM¹`, `LPT²`), `CONIN$` and `CONOUT$` are not refused in a fixture path; ids and skill names cannot contain those characters.
- **No shell tool.** A skill that needs to run a script cannot be evaluated yet (§12.2).
- **Denied reads.** Before the environment-context fix, the policy rejected 15 of 62 permission requests in runs 1 to 3, in 13 of 16 trials, and the runs cannot say whether any denial changed a result (§12.2). With the fix, 30 measured trials had none (§3.5, row 26).
- **Unasked file-tool calls.** After each turn the tool matches successful `view`, `glob`, `grep`, `create` and `edit` calls to the runtime's `permission.requested` events by tool-call id (§3.5, row 24). It reads the arguments `path` and `paths`, which the recorded calls used (98 `view`, 63 `create`, 25 `glob` and 5 `edit` calls in the 42 logs; no `grep` call is among them, and the one recorded in a probe used `pattern` and `paths`). A pattern that climbs out of its base folder, such as `..\..\*`, is not classified, and one probe of it matched nothing. A denied call is not checked to have failed: the `permission.completed` event carries the tool-call id and the outcome, so the check is possible, but it is not made (none of the 27 denied requests in the 42 logs was followed by a success). The result that `allowed-tools` grants nothing rests on two sessions (§3.4, row 17).
- **Model-dependent live tests.** [evaluation.test.ts](../tests/sdk-smoke/evaluation.test.ts) expects a true positive and a true negative, so it can fail when the model behaves differently (§9).

## 11. Deviations from the brief

| Brief                                                     | What was built                                                                                                                                                                                                                       | Why                                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| §7.2 `AgentRunResult` includes `outputFiles[]`            | The runner returns no output files. [`collectOutputs()`](../src/runtime/isolation/workspace.ts) inventories the workspace (hashed; created, modified or unchanged against the fixture) and the evaluation layer attaches the result. | Keeps file-system policy out of the runner, and the same collector serves fixtures and artifacts. |
| §3 `mode: "empty"` for excluding runtime-bundled defaults | Also disables the bundled MCP server and attests the surface after every run (§4).                                                                                                                                                   | The assumption held only for skills.                                                              |
| `doctor` checks (§8)                                      | An extra _Tool and MCP surface_ check, and a new error code, `CONTAMINATED_SURFACE` (exit code 5).                                                                                                                                   | Same finding.                                                                                     |
| §20 M4 "Version diff, rollback"                           | Built in M2 as the commands `diff` and `apply`. `apply --apply` archives the folder it replaces and prints the command that restores it, and `install --apply --replace` does the same for an installed skill. In M4, `compare` shows the difference between the two tested copies beside the results, and the review page records a review. Neither page can roll back. | Safe editing (M2) needs a way to review a candidate and write it back, and rollback is the same operation with a snapshot as the candidate. A page opened from disk cannot change files, and giving it a script that could would undo its policy of one script that only saves a review. |
| §20 M2 `.github/skills/copilot-skill-creator/SKILL.md`    | The wrapper skill is `skills/copilot-skill-creator/` at the root of this repository, beside its other skills, with a PowerShell launcher that finds the tool ([README](../README.md#use-it-from-copilot-chat)). | This repository installs skills from `skills/`, and its owner chose that place. |
| §12.8 and §13.9 limit "iterations, time, session count and usage budget" | `optimize description` and `improve` limit iterations, and refuse a plan whose worst case exceeds `--max-runs` sessions before any session starts. `optimize description` also takes `--time-limit`, checked between iterations. Neither takes a premium-request budget, and `improve` has no time limit. | The runtime gives no multiplier before a session runs (§7), so a premium-request budget could stop a run only after it had been exceeded. A session count can be checked first. |
| §13.2 classify failures by eight causes | Two steps. [`analyze`](cli.md#skillforge-analyze-run-dir) gives each failing case one cause that the record alone can show: `nonactivation`, `false-activation`, `permission-tool`, `flaky`, `needs-judgement`, `suspect-evaluator` or `not-scored`. The improvement session then diagnoses the cases it is shown as `incorrect-instruction`, `ambiguous-output-contract`, `missing-helper`, `missing-resource`, `invalid-evaluator` or `other`. That diagnosis is kept as the session's account and decides nothing. | Whether an instruction is wrong or an output contract ambiguous cannot be read from pass and fail; it needs judgement. Keeping the measured causes apart from the model's explanation keeps the decision on measurements. |
| §13.6 "full paired evaluation on relevant cases, including negative-trigger cases" | `improve` runs every execution case with the skill only, for the original and each revision, and runs the trigger cases once for the original and once for the winner. Promotion compares versions of the skill with each other, not with no skill. | The question is whether the revision beats the version it replaces. A no-skill arm would double the sessions without bearing on that, and the description, which decides activation, does not change. |
| §11.5 holdout discipline, applied to §13 | `improve` has no holdout: the gain is measured on the cases the sessions were shown, and the output and report say so. The sessions never see a passing case, a trigger case or the suite. | Execution suites are small, often a handful of cases, too few to split. Keeping the description fixed and the trigger check apart is what guards against overfitting activation. |

The brief sets no Node version. The `^22.18.0 || ^24.0.0 || >=26.0.0` range is this tool's choice (§3.5, row 20), not a deviation.

## 12. M1: the evaluation layer against the real runtime

M0 observed the runtime one trial at a time. M1 runs whole benchmarks, `skillforge eval run` and `skillforge trigger test` ([cli.md](./cli.md)), and records every trial as artifacts, so the same runtime was observed again from one level up. This section covers only what that added. Nothing in §1 to §11 was contradicted. The labels from §1 apply: **Pinned** here means [evaluation.test.ts](../tests/sdk-smoke/evaluation.test.ts) re-checks it, and **Live** means it was seen in an M1 run that no committed test re-checks.

### 12.1 What was run

| Run | Command                                                     | Repeats, concurrency | Trials | Made by                                     |
| --- | ----------------------------------------------------------- | -------------------- | ------ | ------------------------------------------- |
| 1   | `eval run`                                                  | 1, 1                 | 2      | By hand                                     |
| 2   | `eval run`                                                  | 3, 2                 | 6      | By hand                                     |
| 3   | `trigger test`                                              | 1, 2                 | 8      | By hand: 4 positive and 4 near-miss prompts |
| 4   | `eval run --seed 7`                                         | 1, 1                 | 2      | The live test; replaced on every run        |
| 5   | `trigger test --case trigger-running-low,near-miss-convert` | 1, 1                 | 2      | The live test; replaced on every run        |

All 20 trials ended `completed`, and each reported 0.33 premium requests (6.60 in all). What runs 1 to 3 showed about the example skill is in [evaluation-methodology.md](./evaluation-methodology.md#what-the-live-runs-showed). These are **samples, not statistics**: they show that the measurement path works end to end and say nothing about how often a model activates a skill. The results folders are untracked, so the figures below come from the author's machine; `npm run test:live -- tests/sdk-smoke/evaluation.test.ts` (§9) makes new ones.

### 12.2 What only the real runtime showed

1. **A private path got through the scrubber inside tool telemetry.** `tool.execution_complete` carries `data.toolTelemetry.restrictedProperties.filePaths`, and `model.tool_execution` carries the same under `data.toolResult`. The value is a JSON array stored as a string, so a Windows path inside it has four backslashes for each separator, a spelling the scrubber did not match. In runs 1 to 3, 15 of the 16 `events.jsonl` files held the home folder and no other file did: they were exactly the 15 trials that created or modified a file. No offline test could have seen it, because the fake events held no nested JSON strings; a scan of the real artifacts found it. [`redactHomePath`](../src/utils/redact.ts) now treats any run of backslashes and slashes as one separator, and the live test scans every artifact for the home folder, the benchmark folder, the sandbox root and token shapes. The first version of that scan used too few spellings and passed on leaking artifacts until a positive control exposed it; [leaks.test.ts](../tests/unit/leaks.test.ts) keeps the control. Runs 1 to 3 predate the fix and still hold the path (they are untracked). Windows 8.3 short names are still not recognised (§10). _Live; the fix is Pinned._
2. **Denied reads are common, and they do not end a trial.** In runs 1 to 3 the policy rejected 15 of 62 permission requests, in 13 of the 16 trials. Every one was a `read`, none was a write, and all had the same reason, "read outside the workspace and skill snapshots". The targets are as the model wrote them: `/` (6), `/home` (4), `/home/session-state/<id>` (3), `C:\home` (1) and `/inventory.csv` (1). Every trial with a denial still completed. The tool records each denial in `run.json`, counts them in `benchmark.json` and raises a `PERMISSION_DENIALS` caveat, and the trial stays valid. The four trials the live test writes add a few more each time it runs (3 of 15 requests in its last run). The runs cannot show whether a denial changed a result; the transcript is where to look. All of this predates the environment-context fix: with it, 30 measured trials had no denial (§3.5, row 26). _Live; the denial mechanics are Pinned (§6)._
3. **A trigger trial is a full run, not a probe.** `trigger test` uses the same permission policy (`sandboxed-write`) and tools as `eval run`: `view`, `glob`, `grep`, `create` and `edit`, plus `skill` ([trial.ts](../src/evals/trial.ts)). Nothing stops a trial when the skill fires, so the model carries on and answers. In run 3, 7 of the 8 trials created or modified a file in their own throwaway workspace. The live test checks that such writes stay there: the skill folder is byte-identical afterwards and the sandbox root is empty. A trigger trial therefore costs as much as an execution trial, and because no shell tool is offered, a skill that needs one cannot be evaluated yet. _Live; the containment is Pinned._
4. **`contentSha256` is the hash of the text the runtime injected, not of `SKILL.md`.** In all 10 activations the hash equals the SHA-256 of the `content` field of the `skill.invoked` event, and none equals the hash of the file: the injected text is the body without the front matter (1,213 characters, against 1,479 bytes for the file). The file's own hash is recorded separately as `skillMdSha256`. So `contentSha256` says which text the model was given, and `skillMdSha256` says which file it came from. The live test asserts both for its with-skill trial and pins the chain from the authored file to the snapshot, the run record and the manifest. _Live (10 of 10); Pinned for the live test's with-skill trial._
5. **A rejected token stops the command before any benchmark exists.** With an invalid `SKILLFORGE_GITHUB_TOKEN`, `trigger test` exits 4 within about a second, names the variable, says how to fix it, creates no results folder or sandbox, and does not print the token. This is the "Rejected token" row of §6 seen from the command line: a pre-flight check asks the runtime, without a prompt, whether trials can run, and stops there. The test sends no prompt and costs nothing. _Pinned._

### 12.3 What the runs confirmed

- **Activation evidence matched every verdict** (20 of 20). Each of the 10 `invoked` trials held exactly one `skill.invoked` event, and each of the 10 `not_invoked` trials held none.
- **The `skill` tool was offered only when a skill existed** (§3.4, row 15). All 15 with-skill trials listed `view`, `create`, `edit`, `skill`, `grep` and `glob`; all 5 baseline trials listed the same without `skill`.
- **Concurrency 2 worked.** In the two runs made with `--concurrency 2`, never more than two trials were in flight, and startup took 150 to 169 ms per trial. Higher values were not tried (the default is 1, the maximum 8).
- **Cleanup was complete in 20 of 20 trials.** The session was disconnected and deleted, the runtime stopped without being forced, no error was reported and the sandbox was removed. The default sandbox root, `%TEMP%\skillforge`, was empty afterwards. The live test's sandbox root, which has a space and a non-ASCII character in its name, worked as well.
- **Billing was 0.33 premium requests per trial,** charged per prompt and not per model call, as in §7. A trial took 6.2 to 15.0 seconds.
- **`--json` printed exactly one document on stdout** for both commands, with progress on stderr, and `skillforge report --json` rebuilt the report from the artifacts without starting a runtime. _Pinned._
- **No quota, rate-limit or policy error appeared** (§6).

## 13. M2: authoring against the real runtime

M2 runs the model as an author rather than as the subject: `create`, `edit` and `eval generate` start throwaway sessions, isolated like trials, and check what they leave behind ([cli.md](./cli.md)). What the first authoring runs showed about the runtime is in §3.5, rows 23 to 25. This section covers the M2 exit check, which went from a plain-English description to both benchmarks; the full account is the [release-notes walkthrough](../examples/release-notes/README.md). Nothing in §1 to §12 was contradicted. No committed test re-runs these sessions, so everything here is **Live**.

### 13.1 What was run

| Step                                      | Sessions or trials | Wall time | Exit |
| ----------------------------------------- | ------------------ | --------- | ---- |
| `create`                                  | 1                  | 25.4 s    | 0    |
| `eval generate`, first suite              | 1                  | 38.8 s    | 0    |
| `trigger test --repeats 1`, first suite   | 10                 | 49.5 s    | 0    |
| `eval generate`, second suite             | 2 (one repair)     | 52.6 s    | 0    |
| `trigger test --repeats 1`, second suite  | 10                 | 49.2 s    | 0    |
| `eval run --repeats 1`, second suite      | 6                  | 52.6 s    | 0    |
| `eval run --repeats 1`, corrected suite   | 6                  | 48.6 s    | 0    |

Every session and trial reported 0.33 premium requests, 11.88 in all, so authoring sessions are billed like trials (§7). In all 20 with-skill trigger trials and all 6 with-skill execution trials, the runtime offered exactly the one expected skill. The corrected suite is the second suite with the four hand corrections described in the walkthrough; on it, `eval run` scored 3 of 3 with the skill and 0 of 3 without.

### 13.2 What the runs showed

1. **A file the prompt names but the workspace lacks changes the trigger result.** In the first suite, four of the five positive prompts named `commits.txt`, and no trigger case had a fixture. The skill was invoked for one of the five, the one prompt that did not name the file. In each of the four misses the model looked for the file with `view` or `glob`, found nothing, asked for it, and said it would use the skill once it had the commits. In the second suite, each positive case had a fixture, and the skill was invoked for three of five. The two suites have different prompts, so this is not a controlled comparison. The model's behaviour, not the SDK's, is what changed the result, but it changes what a trigger trial measures. `eval generate` now sends back a trigger case whose prompt names a data or document file but which has no fixture. _Live._
2. **A prompt that implies an input it does not give is answered with a question.** Both misses in the second suite ask for a changelog from "these commit messages" or "my list of commit messages" and name no file. The model made no tool call: it said it had a skill for the job, asked for the messages, and invoked nothing, though `commits.txt` was in its workspace. The file-name check cannot see this. _Live (2 trials)._
3. **A repair session can fix the wrong side.** In the second `eval generate`, a check expected `- Fix database connection timeout` and failed on the first attempt's reference output, which had `- Database connection timeout`, as the skill's rule gives. The repair changed the reference to match the check. Separately, another check expected a commit count of 3 where the skill's rule gives 4, and two checks meant to show a text was absent passed whenever any one line lacked it. The proof caught none of these: it shows that a check fails on the untouched fixture and passes on its reference, so a check and a reference that agree and are both wrong pass it, and so does a check that no likely output can fail. The repair message now says to work the output out from the skill's steps, and the generation instructions show a pattern for absent text. Neither change has run live. _Live (one run)._
4. **Denied reads continued** as in §12.2, item 2: 3 trials in each trigger test and 5 of the 6 trials in each `eval run` had a `read` denied, and none was made invalid by it. _Live._

## 14. M3: the optimizer and the improvement loop against the real runtime

M3 adds two loops that start model sessions to change a skill and then measure the change: [`optimize description`](cli.md#skillforge-optimize-description-skill-folder---out-folder) changes only the description, and [`improve`](cli.md#skillforge-improve-skill-folder---out-folder) changes the instructions. Each was run once, on the release-notes skill from §13. Nothing in §1 to §13 was contradicted. No committed test re-runs these sessions, so everything here is **Live**. The other M3 features were not run against a model: comparison with `--baseline`, rubric grading, blind comparison and Anthropic's formats rest on offline tests, and forced activation on a live check of the injection that sends no prompt.

### 14.1 What was run

| Run | Command | Settings | Sessions | Premium requests | Wall time | Exit |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `optimize description` on `examples/release-notes/skills/release-notes` | `--repeats 1 --iterations 2` | 23 | 7.59 | 173.9 s | 0 |
| 2 | `improve` on a copy with a seeded defect | `--repeats 1 --iterations 2 --max-repairs 1` | 27 | 8.91 | 172.6 s | 0 |

Both dry runs at the default settings were refused before any session started, at 108 and 93 planned sessions against `--max-runs 60`. The settings above planned at most 31 and 33. Every session reported 0.33 premium requests, the proposer and improvement sessions included, so these are billed like trials (§7).

These are historical runs under the any-time trigger rule. The current description optimizer pins `first-tool`; its results should not be compared directly with these as if the grade were unchanged.

**Run 1.** The split (seed 1898200100) put 4 trigger cases in train, 3 in dev and 3 in the holdout. Each description was run once on train and dev.

| Description | Train | Dev | Dev false positives | Outcome |
| --- | --- | --- | --- | --- |
| original | 3 of 4 | 3 of 3 | 0 of 1 | |
| iteration 1 | 3 of 4 | 2 of 3 | 0 of 1 | Not promoted: worse on dev |
| iteration 2 | 4 of 4 | 3 of 3 | 0 of 1 | Not promoted: a tie on dev |

The search stopped on `patience`, nothing was placed, and the holdout was not run, because nothing beat the original. Both proposals added that the skill is not for editing an existing changelog file, which one train negative asks for, and both rationales were about a request to organize commits by type.

**Run 2.** The defect was seeded by hand, not found: the copy of the skill lost the instructions for the `# Release notes` heading and the "Generated from N commits" line (10 lines removed, 1 changed), and still validated. With it, the skill passed 0 of 3 execution trials. The one improvement session restored both instructions and added a step that counts the commits; `diff` showed `SKILL.md` alone changed (+14 −4) and `evals/` untouched. The revision passed 3 of 3 on its first attempt, so the loop stopped on `perfect` after one iteration. The session classified its three cases as one `ambiguous-output-contract` and two `incorrect-instruction`, which the record keeps as its account and which decided nothing. Trigger accuracy was 7 of 10 for both the original and the winner, with false positives in 0 of 5 negative trials for each, so the winner was placed.

### 14.2 What the runs confirmed

1. **The holdout stayed private.** The proposer's 12 files held each of the 4 train prompts, none of the 3 dev or 3 holdout prompts, and no case id. _Live._
2. **The improvement session saw only what it was meant to.** Its prompt held the 3 failing cases with exactly their 4 failed checks (`has_release_notes_title`, `has_generated_from_line`, `handle_empty_lines`, `correct_commit_count`), and no passing check, trigger prompt or mention of the suite. Its seed folder held only `SKILL.md`. _Live._
3. **A regression on dev was rejected.** Iteration 1 of run 1 scored lower on dev than the original and was not promoted, as the rule requires. _Live._
4. **The skill folders were not changed.** Both commands wrote only to their record and `--out`; afterwards each source `SKILL.md` still had the hash recorded for the original, and git showed the example unchanged. The winner of run 2 has to go through `diff` and `apply` to reach a skill. _Live._

### 14.3 What only the live runs showed

1. **A small dev set is easily saturated.** The original description was already right in all 3 dev trials, so no candidate could be promoted: promotion needs a strictly higher dev accuracy. Iteration 2 was right in every train trial and still lost, on a tie. The two iterations spent 16 sessions that could not have won. The optimizer now stops before an iteration when the best is right in every dev trial (`dev-perfect`), which is the "diminishing returns" stop of the brief's §12.8. Run today, run 1 would stop before proposing anything. A promoted description that reaches a perfect dev score is still checked on the holdout. _Live; the stop is tested offline._
2. **A dry run did not show the split the run used.** Without `--seed`, the dry run drew seed 240689592 and the run drew 1898200100, so the split the dry run printed was not the one run. The dry run now says the seed was drawn at random and to pass `--seed` to run that split. _Live; the message is tested offline._
3. **Trigger results move between runs at 1 repeat.** The same description was right in 6 of 7 train and dev trials in run 1, but was used for only 2 of the 5 prompts that should use it in each trigger check of run 2. The prompts differ, so this is no controlled comparison, but it shows why one repeat is a first look, not a verdict, and why the trigger check in `improve` can hold back a winner that is no worse (the report says so). _Live._
4. **The CLI repeated itself.** The summary printed "not-promoted: Not promoted: …" for each iteration, and in the reports the patience message repeated the line above it. Both are fixed; the patience message now gives the score that was not beaten. _Live; the fixes are tested offline._

## 15. M4: review, comparison, packaging and installing

M4 adds the review page and the `feedback.json` it saves, `improve --feedback`, [`compare`](cli.md#skillforge-compare-before-run-after-run), [`package`](cli.md#skillforge-package-skilldir) and [`install`](cli.md#skillforge-install-source). None of them starts a model session, and nothing in this section spent a premium request. The one place M4 meets the runtime is where it finds an installed skill. That was checked against the real runtime without a prompt, and is **Pinned**. The rest was checked offline, with other tools' files, in a browser, and on copies of the M3 records. Nothing in §1 to §14 was contradicted.

### 15.1 Where the runtime finds an installed skill

`install` writes to `<project>/.github/skills/<name>` by default, or `~/.copilot/skills/<name>` with `--scope personal`. These are places that the [VS Code documentation](https://code.visualstudio.com/docs/agent-customization/agent-skills#_skill-locations) gives for its Copilot harness, and that [GitHub's documentation](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/add-skills) gives for project and personal skills (_Docs_). GitHub also lists `.claude/skills` and `.agents/skills` in the project and `~/.agents/skills` in the home folder; VS Code lists the `.claude` and `.agents` folders for its Claude, Codex and Local harnesses. `install` checks those for a skill of the same name but does not write to them. In the tests below, `install` ran in-process, as from the command line, into a temporary project and a temporary home folder, and the real runtime was then asked for its skill catalog.

| Finding | Evidence | What the tool does |
| --- | --- | --- |
| With `enableConfigDiscovery: true`, the runtime listed the skill installed with `--scope project` as source `project`, at `<project>/.github/skills/<name>/SKILL.md`, and the skill installed with `--scope personal` as source `personal-copilot`, at `<COPILOT_HOME>/skills/<name>/SKILL.md`. Those are the folders `install` wrote. | Pinned | Nothing: this is what the user's own Copilot does, when it starts its next session, with what `install` wrote. |
| Without it, the runtime listed neither skill. The SDK documents the option as `@default false`, and neither mode's defaults (`configDefaultsForMode` in `dist/client.js`) set it. In a probe, `copilot-cli` mode behaved like `empty` mode. | Pinned (`empty` mode); Live (`copilot-cli` mode); Types | Sets `enableConfigDiscovery: false` in every session ([sdk-port.ts](../src/runtime/copilot/sdk-port.ts)). |
| `personal-copilot` is `<COPILOT_HOME>/skills`, and `COPILOT_HOME` is the SDK's `baseDirectory`. It does not come from the user's profile: in the probe, with an isolated `baseDirectory`, none of the 17 skills in the real `~/.copilot/skills` was listed. | Live | Gives each trial its own home (§3.1, row 3). |
| Marking the project folder as trusted, with a `trusted_folders` entry in the runtime's configuration, changed nothing in either mode. | Live | Nothing. |

**Why discovery is turned off explicitly.** It is off in a benchmark only because the runtime defaults it off. A trial's runtime receives the user's profile folders (`USERPROFILE`, `HOME`), so turned on, discovery could add skills that a fixture puts in `.github/skills`, and perhaps skills from the user's `~/.agents/skills`, which was not tested. A compat test now checks that the port's catalog is empty after both installs. With the setting changed to `true` in a scratch edit, that test failed and the catalog listed both skills. The catalog attestation (§3.2) would also have stopped such a trial as `blocked`.

**Not tested.** Whether the runtime reads `.claude/skills` or `.agents/skills`, in the project or in the home folder; and whether VS Code's Agents window lists and uses an installed skill, which is a manual check in [vscode-smoke-test.md](vscode-smoke-test.md).

### 15.2 Packages, and Anthropic's `.skill` files

`package` writes a zip whose entries are stored, not compressed, sorted by name and dated 1980-01-01, so the same files always give the same bytes (offline tests). The reader accepts stored and deflated entries only; ZIP64, encrypted entries and split archives are refused.

Anthropic's packager, `scripts/package_skill.py` from skill-creator at commit `a2e251d9`, was run with Python 3.13 and PyYAML 6.0.3 on the stock-level-report example. It wrote `stock-level-report.skill` with one deflated entry, `stock-level-report/SKILL.md`, leaving `evals/` out. An installed skillforge release previewed it as an archive without a manifest, valid; `install --apply` installed it, and the installed `SKILL.md` was byte-for-byte the source. _Live, once. Offline tests cover zips that other tools make, including deflated entries._

### 15.3 The review page, a review, and a comparison, on real records

**`review.html`** was opened in the VS Code integrated browser from a `file://` URL inside the workspace. The browser refuses `file://` outside it. The script allowed by hash ran with no policy violation and no console error, the embedded images loaded, and a review was exported, loaded again, and pre-filled on a rebuilt page. A file from another benchmark was refused. Then `report` built the page for a copy of the original benchmark of M3 run 2 (§14). There one case and the overall decision were marked "needs work" and exported, again without a console message.

**`improve --feedback`** read that export with `--dry-run`, without a sign-in: `Review: feedback.json from benchmark 00-original, of this version: 1 needing work, 0 good, 2 not reviewed`, and in `--json` `sameVersion: true` with the case under `needsWork`. No improvement session has been given a review, so what a model does with one is untested.

**`compare`** of the two benchmarks of that run (the original and the winner) exited 0. It reported 0 of 3 before and 3 of 3 after, `SKILL.md` changed (+14 −4), the description unchanged, a `LOW_REPEATS` warning and each run's denied-permission warnings. That agrees with §14. `compare.html` opened in the same browser with no console message, no script, nothing loaded from outside the file and no sideways scrolling, and its collapsed diff showed the change.

**Limits.** In the browser, clicks were sent by script, because the automation's own click hung. No download event was seen, so the exported text was read from the page rather than from a saved file. Saving to disk, and other browsers, were not tried.

### 15.4 Node 22 and 24

The offline checks were run on Node 22.23.5 and 24.22.3 from the official Windows zips, and pass, as on 26.13.1: 96 files, 2,507 tests passed, 3 skipped. They found one bug. On Node 22, `rmSync` with `recursive` does not retry `EBUSY` for the folder itself, though the asynchronous `rm` does, so the test of `removeDirSync` failed with `EBUSY` in 3 of 3 runs. `removeDirSync` in [fs-safe.ts](../src/utils/fs-safe.ts) now retries up to 5 times on `EBUSY`, `EPERM`, `ENOTEMPTY`, `EMFILE` and `ENFILE`. No live test has been run on Node 22 or 24.

### 15.5 What M4 has not verified

- **CI.** The [workflow](../../../.github/workflows/copilot-skill-creator.yml) passes actionlint, and its steps passed in a clean copy on Node 26. It has since run on GitHub and passed ([development.md](development.md#ci)).
- **A release's dependencies.** Releases now ship `npm-shrinkwrap.json`, verified byte-for-byte against the source lockfile. A normal tarball install on npm 11.20.0 ignored a controlled transitive pin; extracting the archive, renaming the shrinkwrap to `package-lock.json` and running `npm ci --omit=dev --ignore-scripts` honored it. Other npm versions were not tested. See the verified installation procedure in [development.md](development.md#making-a-release).
- **A live review.** See §15.3.
- **The Agents window and the other skill folders.** See §15.1.

## Appendix A. Event order of real runs

Event names are specific to runtime 1.0.112. The `positive` run produced 112 raw events and the `forced` run 106.

| Phase                              | Events, in observed order                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Startup                            | `session.start`, `session.managed_settings_resolved`, `session.skills_loaded`, `session.indexed_search` ×5, `session.info`, `session.tools_updated`, `pending_messages.modified` ×2, `session.title_changed`, `session.mcp_servers_loaded`, `session.tools_updated`, `instruction.update`, `user.message`, `system.message`                                                   |
| Each model call (four in this run) | `model.turn_started`, `assistant.turn_start`, `session.usage_info`, `model.call_start`, `model.model_call_started`, `model.captured_assignment_context`, `assistant.usage`, `model.call_finished`, `model.model_call_success`, `model.telemetry`, `model.message`, `assistant.message`, then tool events, `model.call_final_result`, `model.turn_ended`, `assistant.turn_end` |
| Tools and permissions              | `tool.execution_start` for `view` and `skill` together, `tool.execution_complete`, **`skill.invoked`** (`agent-invoked`), `model.tool_execution`; later calls add `permission.requested`, `permission.completed` before the matching `tool.execution_complete`                                                                                                                |
| Teardown                           | `prompt_cache_break` (before call 4), `model.messages_snapshot`, `session.usage_checkpoint`, `assistant.idle`, `session.idle`, `session.shutdown`                                                                                                                                                                                                                             |

- **Forced run.** `skill.invoked` (`user-invoked`) arrives right after the first `session.tools_updated`, before `pending_messages.modified`, `user.message` and `system.message`.
- **Preload.** A custom agent that lists the skill produces `session.start`, `subagent.selected`, `session.managed_settings_resolved`, `session.skills_loaded`, `session.indexed_search` ×5, then `skill.invoked` (`context-load`) as the tenth event, with no `user.message` at all.
- **The order is not a contract.** Inside a model call it changes between calls: in the third call of the forced run `assistant.turn_start` precedes `model.turn_started`, and `model.call_finished` follows `model.model_call_success`. The tool relies on what an event says, never on where it sits.

## Appendix B. Doctor output

Healthy machine (paths shortened):

```text
skillforge doctor

[ok]   Node.js               26.13.1 (supported range: ^22.18.0 || ^24.0.0 || >=26.0.0)
[ok]   Platform              win32, the platform this tool was verified on.
[ok]   Copilot SDK           @github/copilot-sdk 1.0.34, the verified version.
[ok]   Copilot runtime       1.0.112, protocol 3, the verified runtime.
[ok]   Authentication        Authenticated via gh-cli.
[ok]   Model                 "claude-haiku-4.5" is available (22 models offered).
[ok]   Isolated session      A session given no skill directories lists no skills, so no-skill baselines stay clean.
[ok]   Tool and MCP surface  Tools offered: view, grep, glob. MCP servers: github-mcp-server disabled.
[ok]   Managed settings      No organization-managed settings apply (source: none).
[ok]   Runtime shutdown      The runtime stopped cleanly.
[ok]   Sandbox               %TEMP%\skillforge is writable, and a file in a folder with a space and non-ASCII characters round-tripped.
[ok]   Artifacts             Run artifacts go under <project>\.skillforge; <project>\.skillforge is writable.
[info] Runtime PATH          Appended to the runtime's PATH so it can find the GitHub CLI: C:\Program Files\GitHub CLI

Ready: no check failed (12 passed, 0 warnings, 0 failed, 1 info, 0 skipped).
```

It exits 0 in about a second and sends no prompt. With `GH_TOKEN` set to a valid token, the authentication line reads `Authenticated via token; the token comes from GH_TOKEN (value not shown).`

A rejected token (exit 4). The other lines match the healthy output:

```text
[FAIL] Authentication        The token read from SKILLFORGE_GITHUB_TOKEN was not accepted.
                             -> Check that SKILLFORGE_GITHUB_TOKEN holds a current token for an account with Copilot access, or unset it to use your `gh` sign-in.
[skip] Model                 Not authenticated.
[skip] Isolated session      Not authenticated.
[skip] Tool and MCP surface  Not authenticated.
[skip] Managed settings      Not authenticated.

Not ready: 1 check failed (7 passed, 0 warnings, 1 failed, 1 info, 4 skipped).
```

A model the account is not offered (`--model no-such-model-xyz`, exit 4):

```text
[FAIL] Model                 Model "no-such-model-xyz" is not offered to this account.
                             -> Choose one with --model. Available: auto, claude-sonnet-5.5, claude-sonnet-5, claude-opus-5.5, claude-haiku-5.5, claude-haiku-4.5, gpt-6.1-sol, gpt-6.1-terra, and 14 more.

Not ready: 1 check failed (11 passed, 0 warnings, 1 failed, 1 info, 0 skipped).
```
