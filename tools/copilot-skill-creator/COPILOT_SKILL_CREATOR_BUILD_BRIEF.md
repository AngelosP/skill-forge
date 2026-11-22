# Copilot Skill Creator — Engineering Brief & Build Specification

**Status:** Build-ready project brief  
**Date:** 2026-11-15  
**Intended reader:** A coding agent starting in a new, empty repository  
**Working name:** `copilot-skill-creator`  
**Primary platform:** Windows 11, PowerShell, GitHub Copilot CLI, and VS Code Copilot Agents  
**Implementation preference:** TypeScript on Node.js, using the official `@github/copilot-sdk`

> **Instruction to the coding agent:** Treat this file as the product contract and implementation kickoff. Build the application in this repository. Do not merely paraphrase the brief or stop after scaffolding. Verify the official SDK APIs against the installed package/current documentation before using them, build iteratively, run tests, and report completed work and honest blockers. Start with the M0 integration spike, then deliver an executable M1 vertical slice. The ultimate scope includes all milestones described below. Do not invent SDK capabilities; if a capability is missing, implement a narrowly scoped adapter or mark it unavailable with evidence.

---

## 1. Executive decision

Build a **first-class, Copilot-native skill-creation and evaluation system** inspired by Anthropic's official `skill-creator`. Do **not** build an Anthropic/Claude wrapper, and do not merely replace the `claude` executable with `copilot` in existing Python scripts.

Use Anthropic's implementation as a **feature reference, source of evaluation ideas, and potential source of components** where licensing permits, but design the runtime around the GitHub Copilot SDK and its real skill behavior. The user should need **Copilot, not Claude Code**. A Claude model may be selected *within Copilot*, but that does not turn Copilot into Claude Code and is not a requirement.

**Top-level outcome:** From a short description or an existing `SKILL.md`, a user can create a robust skill, measure whether Copilot automatically selects it, evaluate whether it improves task outcomes, inspect results, iterate on the skill and its description, and install or package the finished skill for Copilot/VS Code.

**Non-negotiable distinction:** skill *discovery and invocation* is a different metric from *following the skill and accomplishing the task*. Both must be tested and reported separately.

---

## 2. User context and goals

The user works primarily in VS Code's **Agents window** and runs Copilot sessions. The primary development environment is Windows. An earlier initiative uses multiple Windows gaming PCs as separate development hosts, but remote/distributed workers are **future work**, not a prerequisite for this repository.

The user wants to:

1. Author skills that Copilot uses natively, particularly through VS Code and Copilot CLI.
2. Reuse the best workflows from Anthropic's skill-creator rather than reinventing ideas that already work.
3. Avoid requiring a Claude Code runtime or Anthropic API subscription for creation, tests, or optimization.
4. Verify that skills **actually trigger** in Copilot, not merely that a model can follow the text after it is forcibly injected.
5. Compare performance with and without a skill, including negative and edge-case triggering.
6. Iterate scientifically instead of hand-editing descriptions based on intuition alone.
7. Produce practical, portable agent-skill directories suitable for source control, sharing, and installation.
8. Eventually run large numbers of independent tests in parallel on Windows hosts.

The first release must run locally on a Windows 11 development installation. Do not require Docker, WSL, Linux, Python, a cloud service, or a database server. It is acceptable to introduce optional technologies after a working Windows-native solution exists.

### Definition of a great experience

A user should be able to say:

> Create a skill for reviewing Azure REST API changes. It should trigger for API compatibility reviews, verify breaking-change policy, and produce a review report. Test whether Copilot actually uses it and improve it based on the failures.

The system should interview them only for material missing details, build the skill, generate realistic tests, run the tests in isolated Copilot sessions, show useful comparisons, propose revisions, and produce a validated installable skill. This should be a guided workflow, not an assortment of low-level scripts the user must stitch together.

---

## 3. Authoritative references — read first

These references establish the intended baseline and actual SDK behavior. They must be consulted before implementation and included in the repository's documentation. The GitHub Copilot SDK is evolving; **pin and record the tested SDK version**, rather than assuming API examples stay unchanged.

### Anthropic reference implementation (exact requested revision)

- [Anthropic skill-creator at the referenced commit](https://github.com/anthropics/claude-plugins-official/tree/a2e251d9b97b909bf728b3e84fc8d17e6aba0063/plugins/skill-creator)
- [Pinned skill-creator `SKILL.md`](https://raw.githubusercontent.com/anthropics/claude-plugins-official/a2e251d9b97b909bf728b3e84fc8d17e6aba0063/plugins/skill-creator/skills/skill-creator/SKILL.md)
- [Pinned eval artifact schemas](https://raw.githubusercontent.com/anthropics/claude-plugins-official/a2e251d9b97b909bf728b3e84fc8d17e6aba0063/plugins/skill-creator/skills/skill-creator/references/schemas.md)
- [Pinned Claude-specific triggering evaluator](https://raw.githubusercontent.com/anthropics/claude-plugins-official/a2e251d9b97b909bf728b3e84fc8d17e6aba0063/plugins/skill-creator/skills/skill-creator/scripts/run_eval.py)
- [Pinned license](https://raw.githubusercontent.com/anthropics/claude-plugins-official/a2e251d9b97b909bf728b3e84fc8d17e6aba0063/plugins/skill-creator/LICENSE) — Apache License 2.0; retain required notices for any copied/adapted code or assets.

### Official Copilot implementation guidance

- [GitHub Copilot SDK repository](https://github.com/github/copilot-sdk)
- [Copilot SDK Node.js/TypeScript README](https://github.com/github/copilot-sdk/blob/main/nodejs/README.md)
- [Copilot SDK skill configuration and skill reload](https://github.com/github/copilot-sdk/blob/main/docs/features/skills.md)
- [Copilot SDK streaming events, including `skill.invoked`](https://github.com/github/copilot-sdk/blob/main/docs/features/streaming-events.md)
- [Copilot SDK permission handling](https://github.com/github/copilot-sdk/blob/main/nodejs/README.md#permission-handling)
- [VS Code Agent Skills and supported locations](https://code.visualstudio.com/docs/agent-customization/agent-skills)
- [Agent Skills open specification](https://agentskills.io/specification)

### Confirmed technical facts as of the brief

- The SDK can manage Copilot agent sessions and subscribe to typed session events.
- `skill.invoked` is a documented event with `name`, `path`, `content` and optional additional fields. This can measure **actual runtime activation**, not just a guessed activation inferred from transcript text.
- Session configuration supports skill directories and disabled skills. The documentation also describes skill catalog reloads and `mode: "empty"` for excluding runtime-bundled defaults.
- Skills may be discovered/loaded differently depending on session configuration, VS Code, CLI, extension- or plugin-provided skills and eagerly preloaded custom-agent skills. **Do not confuse eager loading with automatic selection.**
- The SDK provides a per-session working directory, model selection, event handlers, and permission callbacks.
- The original Anthropic evaluator's `run_eval.py` runs `claude -p`, registers a `.claude/commands` file, and detects a `Skill`/`Read` call. **Do not port that detection mechanism**: test the actual Copilot skill mechanism and real `skill.invoked` events.

**Research spike requirement:** Verify the installed SDK's current signatures for `CopilotClient`, `createSession`, `skillDirectories`, `disabledSkills`, `mode`, `workingDirectory`, skill reload, event callbacks, completion/timeout handling, session teardown, permissions, auth, token/usage reporting and custom agents. Record any discrepancy in `docs/sdk-compatibility.md` and adapt the implementation, not the product goals.

---

## 4. Product principles

1. **Copilot-first:** Copilot SDK is the primary execution engine, including the authoring, executor and grader sessions. No `claude` binary or Anthropic API requirement.
2. **Measure reality:** Use events and saved artifacts to distinguish offered, invoked, executed, completed, graded, failed, timed-out and unknown states.
3. **Controlled comparisons:** With-skill and baseline runs must use matched prompts, fixtures, model, tools, environment and grading criteria.
4. **Isolation by design:** Untrusted skills may contain scripts and behavioral instructions. Treat execution as untrusted; never silently run arbitrary code on the user's main machine.
5. **Windows-first:** All supported MVP commands work from PowerShell on Windows, including paths with spaces.
6. **Reproducible records:** Every test and revision produces versioned, inspectable artifacts. Never overwrite previous benchmark results.
7. **Human-visible quality:** Show actual outputs, evidence and tradeoffs, not only a single score.
8. **Composable boundaries:** Authoring, SDK execution, grading, optimization, artifact persistence and UI must be separate modules.
9. **Useful without a GUI:** CLI and machine-readable artifacts come first. A browser-based review dashboard can follow.
10. **No fake success:** A denied permission, missing `skill.invoked` event, auth failure or failed test cannot be reported as a pass.

---

## 5. Supported workflows

### A. Create a skill

- Given a natural-language goal, ask only for missing critical context: what the skill should accomplish, when it should be selected, required tools/references, observable successful outputs and important failure cases.
- If the prompt or repo already answers a question, do not ask again.
- Draft a valid Agent Skill directory with `SKILL.md` (YAML frontmatter with `name` and `description`), plus optional `references/`, `scripts/`, `assets/` and tests.
- Prefer progressive disclosure: concise high-value skill instructions and link out to details/resources when needed.
- Validate before the first test, then propose a test suite and run it.

### B. Improve an existing skill

- Import an existing skill directory, preserving the name and supporting resources.
- Snapshot the original; never rewrite the user's source tree until explicit `apply`/`install`.
- Explain obvious issues, create regression tests, compare original vs candidate, and keep all versions.
- Support rollback to any previously accepted candidate.

### C. Test automatic triggering

- Build **positive**, **negative near-miss**, and **ambiguous** user requests.
- Test prompts without explicitly mentioning the skill name unless the case intentionally tests explicit invocation.
- Use ordinary auto-selection, not custom agent `skills` preloading or direct insertion of skill body into the system prompt.
- Capture `skill.invoked` and confirm both skill name and canonical path belong to the candidate under test.
- Report precision, recall, false positives, false negatives and per-query activation rates across repeated independent sessions.

### D. Evaluate task quality

- Run a prompt with the skill available and a matched baseline without it.
- Capture final answers, modified files, tool use, diagnostics and work products.
- Use deterministic assertions first, model-assisted grading when inherently subjective, and human review for high-stakes or aesthetic judgments.
- Report whether the skill materially improves outcomes, not merely whether it activated.

### E. Optimize

- Generate and evaluate description candidates, keeping skill body frozen for description-only experiments.
- Separately revise skill body/resources based on execution failures, keeping description stable when isolating that cause.
- Use a training/dev split and a **held-out final test set** never shown to the optimizer during candidate selection.
- Maintain an explicit best-known version; stop at budget, diminishing returns or regression.

### F. Review, package and install

- Provide a local review surface with transcript, files, activation traces, grading evidence, failures, with/without comparison and feedback.
- Package a complete validated skill directory as an archive (optionally `.skill` package when supported by its consumers); installing a folder is primary for Copilot.
- Support installing into the user's selected supported workspace skill location, such as `.github/skills/<name>/`, and document other supported Copilot locations.
- Do not overwrite an existing skill without a preview and explicit confirmation.

---

## 6. Functional requirements and identifiers

### Feature groups

| ID | Feature | Must deliver |
|---|---|---|
| F01 | Skill authoring | Create a valid new skill from a description |
| F02 | Import/edit | Import existing skill, snapshot and propose changes |
| F03 | Structural validation | Frontmatter, resource resolution, paths, encoding, name collisions and policy warnings |
| F04 | Test generation | Positive/negative/ambiguous trigger cases and realistic task cases |
| F05 | Actual activation events | Record Copilot `skill.invoked` with normalized identity |
| F06 | Trigger analytics | Precision, recall, false positives/negatives, repeated-query activation |
| F07 | Isolated sessions | Independent workspaces, state, skill catalogs and deterministic fixture setup |
| F08 | Baseline A/B | With skill vs no skill and new vs old skill |
| F09 | Grading | Deterministic checks, model rubric and human evaluation |
| F10 | Benchmark | Aggregate per-test and overall results; timing and tokens when actually available |
| F11 | Description tuning | Optimize metadata based on real Copilot activation |
| F12 | Skill improvement | Improve content/resources from failures with guarded retests |
| F13 | Review UI | Local reports, transcript/artifact browsing, human feedback |
| F14 | Packaging and install | Validated skill archive and safe supported-directory installation |
| F15 | Repeatability | Versioned runs, environment snapshots, reproducible inputs and diagnostics |
| F16 | Secure execution | Default-deny risky tool permissions and bounded sandbox execution |

### Nonfunctional requirements

- Windows 11 with PowerShell 7 or built-in PowerShell where feasible; Node LTS and npm/pnpm. Avoid POSIX shell assumptions.
- Support paths containing spaces and Unicode; never concatenate shell commands with user-supplied paths.
- Good error messages and stable exit codes for scripting.
- Clean shutdown of clients, sessions, child processes and temporary workspaces.
- Configurable concurrency with a conservative default of 1-2 sessions; respect rate limits and budget ceilings.
- Structured JSON logs and human-readable summaries.
- Local-only by default; no telemetry service required.
- Sensitive data redaction and opt-in retention for raw prompts/transcripts.
- Full unit tests work **without** a live Copilot subscription; integration tests opt in and explain auth prerequisites.

---

## 7. Proposed architecture

Implement a **TypeScript monorepo or a single well-structured package**; do not add distributed infrastructure prematurely.

```text
CLI / conversational authoring entry point
           |
      Application services
       /       |       \
 Skill author  Eval orchestrator  Packaging/installation
       |       |                    |
 Skill files   |                 Target repo
               v
         SDK runner adapter
               |
        Copilot SDK client
               |
      Copilot agent runtime
               |
      isolated workspace(s)
               |
    events, output files, logs
               |
       graders + analytics
               |
     persisted run artifacts
               |
        static review UI
```

### 7.1 Core modules

- `SkillRepository`: drafts, imports, snapshots, versions, resource references, provenance and safe application.
- `SkillValidator`: format checks, resource existence, naming rules, packaging checks and warnings.
- `SkillAuthor`: Copilot authoring sessions; prompt templates for interviewing, drafting and improving skills.
- `EvalSuiteRepository`: suite creation, editing, validation, deterministic fixtures and held-out set splits.
- `CopilotRunner`: the **only** module interacting with SDK sessions; model selection, skill catalog, events, prompt submission, cancellation, permissions and cleanup.
- `RunIsolator`: copies fixtures, creates one workspace per run, builds skill-visible and skill-free variants, manages sandbox boundaries.
- `ActivationObserver`: consumes `skill.invoked` and normalizes name/path/content hash, event timestamp and source.
- `ArtifactCollector`: inventories outputs and captures transcripts, tool activity, elapsed time, usage and errors.
- `Grader`: deterministic assertion plugins first; LLM-based rubric as an explicitly labeled second pass.
- `BenchmarkAggregator`: paired comparisons, distributions, activation metrics, regressions, caveats.
- `SkillOptimizer`: proposes candidates and invokes evaluator; protects test holdout and keeps best.
- `ReviewRenderer`: generates a self-contained HTML report or local review web app.
- `Installer`: previews, packages and installs validated skill folders with conflict handling.

### 7.2 SDK runner interface (design contract, not a claim about the SDK API)

```ts
interface AgentRunRequest {
  runId: string;
  prompt: string;
  workspaceDir: string;
  model: string;
  skillPaths: string[];
  expectedSkill?: string;
  maxWallTimeMs: number;
  permissionPolicy: "read-only" | "sandboxed-write" | "trusted-full";
  toolsProfile: string;
}

interface AgentRunResult {
  runId: string;
  status: "completed" | "failed" | "timed_out" | "cancelled" | "blocked";
  activatedSkills: Array<{
    name: string;
    path: string;
    contentSha256: string;
    timestamp: string;
  }>;
  messages: unknown[];
  toolEvents: unknown[];
  finalAnswer?: string;
  outputFiles: Array<{ relativePath: string; sha256: string; bytes: number }>;
  wallTimeMs: number;
  tokenUsage?: { input?: number; output?: number; total?: number };
  error?: { code: string; message: string };
}
```

Keep the storage/SDK event payloads separately as raw data for debugging. Do not record an absent token count as `0`: use `null`/unknown.

### 7.3 SDK-specific implementation guidance

1. Start a `CopilotClient` with the isolated/defaulting configuration appropriate for tests (investigate SDK `mode: "empty"`), preserving authentication separately from user skills and instructions.
2. Use a fresh isolated session per test trial. Prefer separate runtime processes/client base directories when necessary to prevent cached skill catalogs or global instructions from crossing arms.
3. Use `workingDirectory` for the dedicated fixture workspace. Avoid trusting the whole machine's directories.
4. Provide only the candidate skill in with-skill runs; supply none in no-skill runs. The baseline must not accidentally see globally installed skills, repo customizations or bundled default skills.
5. Subscribe to `skill.invoked` before submitting the prompt; also capture relevant session, message and tool events.
6. Use the SDK's documented session-completion mechanism and timeouts; always disconnect and stop resources in `finally`.
7. Do not assume an explicit frontmatter `allowed-tools` value grants permission automatically in SDK sessions; use a permission policy that respects managed policy.
8. On edits to a skill, create a fresh session/runtime or explicitly invoke skill catalog reload as documented. Avoid testing a stale in-memory skill.
9. Record runtime version, SDK version, model, run configuration, skill hashes, fixture hashes and permission mode for every trial.
10. For test runs where the goal is **automatic triggering**, do **not** enumerate a target skill as a custom agent's eagerly preloaded `skills` list; that measures forced injection, not discovery.
11. Include a smoke test for permissions, for expected and unexpected skill invocations, and for disabled/built-in skill leakage before enabling many parallel tests.

**Important nuance:** Per-session `disabledSkills` is useful but not proof of a clean no-skill baseline by itself. A run may inherit workspace instructions, runtime-bundled skills or skills from other locations. The runner must test and attest its isolation, or mark its evidence as invalid/contaminated.

---

## 8. Concrete CLI experience

Create a Windows-friendly CLI executable named `skillforge` (working CLI name; can change later). Examples show desired UX, **not pre-existing implemented commands**.

```powershell
# First-time configuration / runtime verification
skillforge doctor

# Draft from a description and produce a skill folder
skillforge create "Review Azure REST API changes for breaking compatibility" --out .\skills\api-review

# Import an existing skill and check it
skillforge validate .\skills\api-review

# Generate realistic eval prompts, including near-miss negatives
skillforge eval generate .\skills\api-review --out .\skills\api-review\evals\evals.json

# Measure automatic skill selection, without doing full task evaluations
skillforge trigger test .\skills\api-review --suite .\skills\api-review\evals\triggers.json --repeats 3

# Run execution-quality comparisons against a clean no-skill baseline
skillforge eval run .\skills\api-review --suite .\skills\api-review\evals\evals.json --baseline none --repeats 3

# Compare current candidate to a previous snapshot
skillforge eval run .\skills\api-review --baseline .\snapshots\api-review-v1 --repeats 3

# Automatically propose and evaluate description candidates
skillforge optimize description .\skills\api-review --train .\evals\train.json --holdout .\evals\holdout.json --iterations 5

# Review reports (can generate static HTML; no web server required)
skillforge report .\runs\<run-id> --open

# Package/install with preview and conflict checking
skillforge package .\skills\api-review --out .\dist
skillforge install .\skills\api-review --target .\.github\skills --dry-run
skillforge install .\skills\api-review --target .\.github\skills --apply
```

The CLI should have `--json` outputs for automation, `--help` for all commands, clear dry-run support, and informative nonzero exit codes. `doctor` must check the locally available Node version, CLI/SDK runtime compatibility, authentication readiness, model availability, Windows environment, and appropriate filesystem permissions; it must **not** print credentials.

### Conversational experience

In addition to CLI subcommands, author a small `SKILL.md` **for using Skill Creator itself from Copilot**. It should explain how to invoke the CLI, organize a skill creation session, suggest relevant tests and interpret results. This is a user interface layer, not an alternate evaluation engine. Do not create a recursive evaluation dependency that forces the tool to test itself in order to start.

---

## 9. Proposed repository layout

```text
copilot-skill-creator/
├── README.md
├── COPILOT_SKILL_CREATOR_BUILD_BRIEF.md
├── package.json
├── pnpm-lock.yaml                 # or npm lockfile; choose and pin one manager
├── tsconfig.json
├── vitest.config.ts
├── LICENSE                        # choose project license; preserve third-party notices
├── NOTICE.md                      # copied/adapted third-party code if applicable
├── .github/
│   ├── workflows/ci.yml
│   └── skills/
│       └── copilot-skill-creator/
│           └── SKILL.md
├── src/
│   ├── cli/
│   ├── app/
│   ├── skills/
│   ├── authoring/
│   ├── evals/
│   ├── runtime/copilot/
│   ├── runtime/isolation/
│   ├── grading/
│   ├── benchmarks/
│   ├── optimization/
│   ├── reporting/
│   ├── packaging/
│   ├── schemas/
│   └── utils/
├── prompts/
│   ├── author.md
│   ├── improve.md
│   ├── generate-evals.md
│   ├── grader.md
│   ├── comparator.md
│   └── analyzer.md
├── tests/
│   ├── unit/
│   ├── fixtures/
│   ├── sdk-smoke/                  # explicit opt-in live tests
│   ├── integration/
│   └── end-to-end/
├── examples/
│   ├── sample-skill/
│   │   ├── SKILL.md
│   │   └── evals/evals.json
│   └── trigger-evals.json
├── docs/
│   ├── architecture.md
│   ├── sdk-compatibility.md
│   ├── evaluation-methodology.md
│   ├── security.md
│   ├── cli.md
│   └── development.md
└── .skillforge/                    # generated locally; ignored by Git
    ├── snapshots/
    ├── runs/
    └── cache/
```

This is a suggested layout, not a demand for empty placeholder files. Create folders as the implementation requires them; avoid an elaborate scaffold with no working vertical slice.

---

## 10. Data formats and artifact contracts

### 10.1 Input skill structure

```text
my-skill/
├── SKILL.md
├── references/   (optional)
├── scripts/      (optional)
├── assets/       (optional)
└── evals/        (tool-side evaluation metadata; not needed in published package)
```

Example:

```markdown
---
name: api-compatibility-review
description: Review REST API and OpenAPI changes for backward compatibility. Use for API versioning reviews, breaking-change analysis, and contract migrations.
---

# API compatibility review

Read `references/compatibility-policy.md` for the rules.
Compare the previous and proposed contracts, report potential breaking changes,
and give a location and severity for each finding.
```

Ensure generated frontmatter and paths meet the open Agent Skills specification and the target Copilot harness's supported subset. Avoid frontmatter fields unsupported by the target without surfacing a warning.

### 10.2 Evaluation suite (project-native schema)

Internally use a versioned schema with explicit **trigger-only** and **execution** cases. Support import/export of Anthropic's `evals.json` when feasible; do not silently overwrite or mutate its fields.

```json
{
  "schemaVersion": 1,
  "skillName": "api-compatibility-review",
  "cases": [
    {
      "id": "trigger-001",
      "kind": "trigger",
      "prompt": "Can you check whether the new OpenAPI spec breaks old clients?",
      "shouldInvoke": true,
      "tags": ["positive", "paraphrase"]
    },
    {
      "id": "trigger-002",
      "kind": "trigger",
      "prompt": "Please format this API reference page's headings.",
      "shouldInvoke": false,
      "tags": ["negative", "near-miss"]
    },
    {
      "id": "execution-001",
      "kind": "execution",
      "prompt": "Compare old.yaml and new.yaml and write a breaking-change report.",
      "fixture": "fixtures/api-breaking-change",
      "expectedArtifacts": ["compatibility-report.md"],
      "assertions": [
        { "id": "file", "type": "file-exists", "path": "compatibility-report.md" },
        { "id": "breaking-change", "type": "file-contains", "path": "compatibility-report.md", "match": "breaking" }
      ]
    }
  ]
}
```

The example assertions are deliberately simple. Real quality checks should verify **correct identification** of contract changes, not simply that the word "breaking" appears.

### 10.3 Canonical run manifest

Every session trial writes `run.json`. The schema must be validated (e.g., with Zod) and contain at least:

```json
{
  "schemaVersion": 1,
  "runId": "2026-11-15T12-00-00Z_eval-001_with-skill_trial-1",
  "suiteId": "api-review-v1",
  "evalId": "execution-001",
  "arm": "with_skill",
  "trial": 1,
  "status": "completed",
  "model": "<actual model id>",
  "sdkVersion": "<actual installed package version>",
  "runtimeVersion": "<actual runtime version or null>",
  "skillSha256": "<hash or null>",
  "fixtureSha256": "<hash>",
  "promptSha256": "<hash>",
  "startedAt": "<ISO timestamp>",
  "finishedAt": "<ISO timestamp>",
  "wallTimeMs": 12345,
  "activatedSkills": [
    { "name": "api-compatibility-review", "path": "<canonical skill path>", "contentSha256": "<hash>" }
  ],
  "tokenUsage": null,
  "permissionsProfile": "sandboxed-write",
  "environment": { "os": "windows", "node": "<version>", "isolation": "workspace+restricted-permissions" },
  "errors": []
}
```

Store raw events in JSONL separately; be careful not to leak passwords, environment secrets or tokens. Redact personal and secret data before sharing.

### 10.4 Artifact directory structure

```text
.skillforge/runs/<benchmark-id>/
├── manifest.json
├── suite.snapshot.json
├── candidate.snapshot/
├── baseline.snapshot/                 # when previous-version comparison
├── benchmark.json
├── benchmark.md
├── review.html
├── feedback.json                     # created only if feedback provided
└── cases/
    └── <case-id>/
        ├── with_skill/
        │   └── trial-001/
        │       ├── run.json
        │       ├── events.jsonl
        │       ├── transcript.md
        │       ├── outputs/
        │       └── grading.json
        └── without_skill/
            └── trial-001/
                ├── run.json
                ├── events.jsonl
                ├── transcript.md
                ├── outputs/
                └── grading.json
```

Keep **original Anthropic format compatibility** as an explicit import/export adapter. The pinned source uses `evals/evals.json`, `grading.json`, `timing.json`, `benchmark.json`, `comparison.json`, `analysis.json`, and history artifacts. Its viewer depends on exact field names such as `grading.expectations[].{text,passed,evidence}` and `benchmark.runs[].configuration`. Preserve these when offering Anthropic-compatible export; do not conflate that schema with the project-native one.

---

## 11. Evaluation engine design

### 11.1 Activation test algorithm

For every trigger case and repetition:

1. Create a fresh isolated session with the candidate skill discoverable but not forcibly loaded.
2. Record a clean initial state and identity/hash of that candidate.
3. Subscribe to **all** relevant events before submitting the exact user prompt.
4. Send the prompt without words that artificially instruct the agent to use the skill unless the test explicitly asks that.
5. Observe `skill.invoked` events for the expected skill's canonical path and name.
6. Mark `invoked = true` only when that expected skill is actually activated.
7. Mark `invoked = false` only after a **successful, completed** run with no matching invocation; never convert infrastructure errors or timeouts into false negatives.
8. Save raw evidence and close the session.

Calculate:

- `TP`: expected and invoked.
- `FN`: expected and not invoked in a valid run.
- `FP`: not expected but invoked.
- `TN`: not expected and not invoked in a valid run.
- `precision = TP / (TP + FP)` (undefined when denominator zero).
- `recall = TP / (TP + FN)` (undefined when denominator zero).
- `specificity = TN / (TN + FP)` (undefined when denominator zero).
- F1 when defined.
- Per-query invocation probability estimated from completed trials.
- Invalid/blocked/timeout counts **reported separately**.

A skill preloaded by an explicit custom-agent configuration is **not** counted as automatic triggering. Track eager loading as a separate test mode if supported.

### 11.2 A/B execution algorithm

For each task case and trial:

1. Copy identical fixture inputs to separate clean directories, with hash verification.
2. Select the same model and tools, with matched permission policies, budgets and instructions.
3. In arm A, offer the candidate skill. In arm B, offer no candidate skill (or the old version for an explicit revision baseline).
4. Create independent Copilot sessions, ideally alternate/randomize A/B execution order to reduce time- or load-related bias.
5. Collect outputs and tool events. Keep all output paths local to that arm's workspace.
6. Grade the outputs using the same deterministic checks and rubric; optionally blind the arm identities when invoking an LLM comparator.
7. Aggregate over repeated paired trials; show both success-rate difference and runtime/token costs, with available sample counts and uncertainty.
8. Flag contaminated baselines (any unexpected skill invocation, shared workspace changes, inherited instructions) as **invalid**, never as successful baselines.

Include a config option for tests where skills' own scripts need execution. They may only run inside explicitly approved sandbox/trusted environments, not by default on the host.

### 11.3 Grading tiers

**Tier 1 — deterministic:** file existence, JSON schema, exact values, unit tests, command exit code, structured AST checks, golden-file comparisons, expected image/document metadata, and custom assertion plugins. These are the default when appropriate.

**Tier 2 — model-assisted:** rubric-grading of subjective answers and blind comparison; use a separate Copilot session with a grader prompt that does not know which variant is candidate vs baseline. Save rubric and evidence. Treat model grades as estimates, not hard facts.

**Tier 3 — human:** readable artifact comparison and explicit notes/acceptance. Capture feedback in machine-readable `feedback.json` and include it in subsequent optimization. Never interpret missing human feedback as implicit approval.

### 11.4 Distinguish these quality questions

- Was the skill advertised/discoverable? (catalog presence/controlled setup)
- Was the skill actually invoked? (`skill.invoked`)
- Did it use the intended resources/scripts? (observable tool/file evidence)
- Did it complete the task successfully? (assertion/rubric results)
- Did it outperform the baseline? (paired A/B results)
- Did it introduce side effects or security problems? (audit/permissions)

The report should display these **as separate axes**, not collapse them into one misleading quality score.

### 11.5 Reproducibility and statistical discipline

- Use fixed, versioned test prompts and fixtures for each benchmark.
- Default to >=3 independent trials per configuration for meaningful exploratory comparisons; allow 1 for the M1 smoke test.
- Report observed counts and variance. Do not claim statistical significance from 2-3 runs.
- For repeated-trigger testing, default toward ~20 mixed positive/negative cases, including difficult near-misses, as inspired by Anthropic's optimizer.
- Avoid training on held-out tests, including inadvertently passing those prompts to authoring/optimizer agents.
- Write one manifest per trial with SHA-256 hashes; never overwrite manifests.
- Track timeouts, permission denials, SDK errors and rate limits as invalid/blocked, not model failures.
- Usage/pricing is only reported when provided by the runtime or verifiable source; no fabricated token counts or cost.

---

## 12. Description optimizer

Description optimization is a **separate controlled experiment** from skill-body editing:

1. Extract current YAML frontmatter name and description.
2. Produce ~20 realistic trigger queries, with hard negative near-misses. Allow user review/edit.
3. Split into training/development and held-out test groups with a recorded seed. Keep the holdout private from optimization prompts.
4. Evaluate current description over multiple Copilot trials.
5. Have a Copilot authoring session propose improved descriptions based on **training failures only**.
6. Change **only** the description field. Do not mutate scripts, references, name or body.
7. Re-evaluate candidate descriptions under the same conditions; promote only if development performance improves without unacceptable false-positive regression.
8. Limit iterations, time, session count and usage budget. Detect diminishing returns and stop.
9. After selecting a candidate, run **one final holdout evaluation** and report that as unbiased final-check evidence; do not keep tuning against it.
10. Keep the original and all candidates, with exact hashes, scores, prompts and event evidence.

Do not score a descriptor by whether the model *claims* it would use a skill. Score it by actual Copilot activation in the target session mode.

---

## 13. Skill-content improvement loop

1. Gather concrete failures from valid execution tests and the user's notes.
2. Classify by cause: nonactivation, incorrect instruction, missing resource, missing deterministic helper, ambiguous output contract, permission/tool issue, flaky test or invalid evaluator.
3. Propose the smallest targeted skill change, explaining what it is intended to fix.
4. Snapshot existing skill; generate candidate without overwriting accepted source.
5. Validate the candidate skill structurally and run focused regression tests.
6. Run full paired evaluation on relevant cases, including negative-trigger cases.
7. Promote only after checking both task quality and trigger regression. Keep the best existing version otherwise.
8. Request human review for subjective tradeoffs.
9. Continue until agreed quality threshold, hard iteration limit or no measurable improvement.

Promote reusable scripts to bundled `scripts/` only when repeated test evidence shows they save work or improve reliability. Include dependencies, deterministic CLI contracts and tests for such scripts.

---

## 14. Security and isolation

This application deliberately asks agents to follow untrusted skill text and possibly execute bundled code. Security is a **core feature**, not a later add-on.

### Minimum MVP protections

- Always create a dedicated workspace for each evaluation run; refuse to run from repository root or arbitrary system directories.
- Restrict file writes to the dedicated sandbox workspace through permission handling and observed paths.
- Default to denying shell commands, external URLs, MCP tools and custom tool calls unless an appropriate profile explicitly enables them.
- Never use blanket `approveAll` in the production evaluator; it may be acceptable for a disposable SDK smoke test where permissions are deliberately audited, but not for user-provided skills.
- Respect `managedApprovalRequired` and other organizational policies. The SDK's `allowedTools` metadata does not override permission policy.
- Block workspace escape through `..`, symlink/junction traversal and absolute paths. Audit resolved canonical paths, not just strings.
- Disallow executing arbitrary `.ps1`, `.exe`, `.cmd`, `.bat`, npm scripts or other skill-bundled programs without explicit approval and a hardened execution boundary.
- Make the distinction between **workspace isolation** (file organization) and **security sandboxing** (OS-enforced restrictions) explicit. A folder plus permission callback is **not automatically a secure OS sandbox**.
- When proper OS-enforced isolation is unavailable, permit read-only/mock-tool evaluations and explicitly refuse unsafe automatic execution; offer later optional disposable Windows VMs or Windows Sandbox for trusted evaluation modes.
- Sanitize test artifact rendering and escape HTML; never execute HTML/JS embedded in generated artifacts.
- Do not store or display auth tokens, secrets or sensitive prompt contents without explicit opt-in.
- Isolate candidate input from baseline arm and grader context to avoid prompt contamination.

### Future hardened execution

Add a pluggable `ExecutionEnvironment` with `local-restricted`, `windows-sandbox` and `windows-vm` modes, if the corresponding isolation can be implemented and tested. Windows Sandbox has lifecycle limitations and is not a substitute for a persistent agent environment. Never pretend a plain local worktree is safely sandboxed for arbitrary code.

---

## 15. Review and reporting UI

Start with **static HTML** output that opens locally. No service or auth infrastructure is required for MVP. Later, consider a Vite/React local app only if the static viewer becomes limiting.

The review experience must show:

- Test case prompt, expected behavior, fixture description and case tags.
- With-skill vs baseline outputs side by side.
- Actual skill invocation event(s), including identity and timestamps.
- Structured tool/activity trace and error messages, collapsible.
- Produced files and previews for text/JSON/Markdown; safe download links for other files.
- Assertion pass/fail with evidence, and optionally blind-model/human rubric score.
- Repeated-run distribution, pass-rate delta, time/usage if available.
- Previous iteration snapshots and clear diff of `SKILL.md` and descriptions.
- Human comment/decision controls; export feedback to `feedback.json` without requiring a backend.
- An aggregate report with failures grouped by root-cause category and suggested next tests.

Never mark a test green merely because the agent sent a final answer; task success requires relevant assertions or human evaluation.

---

## 16. Publishing and interoperability

- Install the complete skill folder, not only `SKILL.md`. Include referenced files and scripts.
- Prefer a project-local supported Copilot skill destination such as `.github/skills/<skill-name>/`. Validate current target support from the official VS Code and Copilot CLI documentation.
- Offer `--dry-run` to preview created files, conflicts and removed/overwritten files.
- No overwrite without explicit `--apply` or interactive approval.
- Package a zip-compatible archive with paths normalized relative to skill root, checksums and a manifest; optionally produce a `.skill` archive following consumer expectations.
- Do not package eval logs, local secrets or private fixtures unless explicitly requested.
- Validate all symlinks/path traversal in archive contents; deterministic package layout when practical.
- Provide an `evals.json` import/export adapter for original Anthropic test suites and preserve compatible grading/benchmark fields when exporting to that ecosystem.
- Document compatibility boundaries: Agent Skills specification portability does not guarantee identical activation semantics across Copilot, Claude, Codex, VS Code harnesses or versions.

---

## 17. Milestones and exact acceptance criteria

### M0 — SDK feasibility spike (do this first)

**Goal:** prove actual Copilot skill activation can be programmatically observed on this Windows machine.

Deliver:

1. Build/runtime tooling installs and `skillforge doctor` checks auth and SDK runtime.
2. A tiny sample valid skill plus a positive prompt and a near-miss negative prompt.
3. A minimal SDK runner that starts a real session, sets a dedicated working directory, offers one skill, sends a prompt, subscribes to `skill.invoked`, and records events.
4. Independent no-skill session showing the candidate is not loaded.
5. One captured raw event transcript and a short compatibility report describing observed SDK versions and exact APIs.
6. Permission callback and cancellation/timeout demonstrated in a smoke test.

**Exit gate:** One live positive invocation and one completed negative control are reproducibly documented. If no activation event is received, investigate skill directory layout, SDK mode, cache, runtime version and docs; do not pretend the experiment passed or quietly substitute transcript keyword matching. The user may need to authenticate or enable live tests. Unit tests can still proceed without it.

### M1 — Minimum viable evaluator (first useful deliverable)

Deliver:

- Working TypeScript CLI with `doctor`, `validate`, `trigger test`, `eval run` and `report`.
- Skills loaded by Copilot SDK in isolated workspaces; controlled with-skill and no-skill arms.
- JSON/JSONL run artifacts with activation evidence, completion status and SHA hashes.
- Test suite schema and 2+ assertion types (file exists, file contains; ideally JSON schema).
- Repeat trials, timeouts and error classification.
- CLI benchmark summary plus self-contained HTML report.
- Unit tests using a fake runner, plus optional live SDK smoke suite.

**Exit gate:** On Windows PowerShell, one command runs a paired with/without-skill test for a sample skill; a reviewer can inspect actual artifacts and exact `skill.invoked` evidence. The baseline has no candidate skill event and no shared filesystem effects. CI tests don't need Copilot credentials.

### M2 — Authoring and importing

Deliver:

- `create` workflow using Copilot authoring sessions, with minimal interview, `SKILL.md` generation and supporting folders.
- `import`, `validate`, version snapshots and safe editing of existing skills.
- `eval generate` with realistic task prompts, positives, negatives and near-misses.
- Skill author's own Copilot-compatible `.github/skills/copilot-skill-creator/SKILL.md` invoking the local tool.
- User-friendly docs and a full example skill.

**Exit gate:** A new user can describe a skill in plain English and obtain a valid directory plus generated tests and a successful initial benchmark, without Claude Code.

### M3 — Full evaluation and optimizer parity

Deliver:

- Multi-trial quality benchmark with original-vs-improved baselines.
- Deterministic and model-graded assertions, blind comparisons and evidence.
- Trigger precision/recall, false positives, difficult negatives and description-only optimization.
- Training/dev/holdout separation and reproducible promotion logic.
- Root-cause analysis and automatic skill-content revision suggestions.
- Compatible import/export for Anthropic's core eval and benchmark formats.

**Exit gate:** A generated skill can undergo at least two explicit iterations, with measured improvement or correctly rejected regression, clear evidence and no holdout leakage.

### M4 — Review, packaging, documentation and release

Deliver:

- Improved review interface, useful previews and per-test feedback export.
- Version diff, rollback and report comparison.
- `package` and `install` with safe conflict handling, correct Copilot paths and bundled resources.
- Full Windows instructions, architecture and security docs, CI and release packaging.
- Live test in VS Code's Agents window as a separate smoke test for compatibility differences from SDK tests.

**Exit gate:** End-to-end workflow can create, validate, test, improve, package and install a Copilot skill through a coherent developer experience, with sufficient documentation for a new user.

### M5 — Optional future extensions (not part of first build)

- Distribute eval jobs to multiple Windows agent hosts over LAN/SSH.
- Reusable Windows VM/Sandbox workers for executing untrusted code.
- VS Code extension/UI integration beyond a Copilot skill wrapper.
- Multi-model evaluation matrices and harness compatibility adapters.
- CI regression checks on published skill repositories.
- Rich artifact previewers and shared/team evaluation results.

Do not spend the initial development budget on M5.

---

## 18. Tests the coding agent must write

These tests should drive development, not be deferred until the end:

### Unit tests (no Copilot credential needed)

- Parse valid frontmatter; reject malformed YAML, missing required fields, unsafe paths and duplicate names.
- Validate references/resources in `SKILL.md` and portable archive layout.
- Translate Anthropic `evals.json` into the native schema and back without losing meaningful data.
- Normalize Windows paths and the expected `skill.invoked` identity using a mocked event stream.
- Ensure an unrelated skill invocation does not count as a candidate activation.
- Ensure no event on a **completed** trial is negative; missing events on a **failed** trial are unknown.
- Correct confusion-matrix math, undefined denominators and multiple trials.
- Deterministic grading with positive, negative, malformed-file and missing-file fixtures.
- Baseline workspace generation cannot expose candidate skills or copied outputs.
- Cancellation, retry logic, timeout, cleanup and run-artifact immutability.
- Refuse to follow symlinks/junctions outside workspace and reject dangerous archive paths.
- Confirm install dry-run never writes files and apply never silently overwrites.

### Live SDK integration tests (explicit opt in)

- Authoritative `skill.invoked` event appears for a known positive invocation.
- Known negative near-miss does not invoke it (over repeated trials, allowing stochastic behavior and reporting observed probability).
- Forced/eager skill injection is identified and not scored as auto-selection.
- Candidate is not visible in the no-skill baseline.
- Editing a skill results in a new skill hash and fresh/reloaded runtime context.
- Permission handler blocks an unsafe tool request.
- Events, final answer, filesystem changes and completion are correlated to the same session.
- SDK fails clearly on bad auth or unsupported model; does not emit false success.

### End-to-end example

Build a tiny deterministic sample skill that, when relevant, creates a JSON report with known schema from a fixture. Test (1) positive trigger, (2) negative near-miss, (3) with-vs-without task grading, (4) one description revision, (5) HTML report, and (6) packaged output. Keep the fixture small enough that integration testing is cheap.

---

## 19. Engineering risks and how to handle them

| Risk | Required treatment |
|---|---|
| SDK evolves | Pin SDK version, isolate behind runner adapter, check current docs, keep live compatibility test |
| Skill catalog inherits global data | Use minimal SDK runtime mode, dedicated workspaces/state, inspect events, invalidation test |
| Invoked skill isn't followed | Separate activation, resource usage and output quality metrics |
| Forced preload masquerades as discovery | Never use preloaded custom-agent skills in trigger benchmarks |
| Agent nondeterminism | Repetitions, matched baselines, sample counts and variance; don't promise deterministic scores |
| Permissions/security | Deny by default; require OS isolation before running untrusted code |
| Rate limits or usage costs | Concurrency limits, optional budgets, clear retries and status classifications |
| Grader bias | Deterministic checks first, blind model grading, human evidence and rubrics |
| Overfitting optimizer | Locked holdout, bounded iterations, candidate provenance, separate final test |
| Hidden test contamination | Avoid feeding holdout prompts to generating/optimizing agent |
| Difference from VS Code | Final smoke test in actual VS Code Agents window; distinguish harnesses in reports |
| Windows path/shell bugs | Use Node filesystem APIs, subprocess argument arrays, canonical paths, native Windows CI |
| Source reuse/license | Apache-2.0 notices for Anthropic code; verify license of each reused dependency |

---

## 20. Execution instructions for the new-repo coding assistant

**Follow this sequence without waiting for an additional planning prompt:**

1. Read this entire brief and the authoritative references in §3, beginning with the exact Anthropic revision and the current Copilot SDK README/skills/events documentation.
2. Inspect the empty/new repository, installed Node and Copilot tooling, and the current Copilot SDK TypeScript type definitions. Check the supported integration API, rather than guessing.
3. Create a lean `README.md` with the vision, developer prerequisites, roadmap and initial commands. Put this brief at the repo root.
4. Create the TypeScript project, tests, formatting/linting and Windows-friendly scripts; select and pin one package manager.
5. Implement **M0 first**. Use a minimal real sample skill and verify activation via a real `skill.invoked` event. Save evidence to a generated untracked run directory. If live authentication is unavailable, implement the fake runner and unit tests, then explicitly report the live blocker.
6. Implement **M1 vertical slice** end-to-end: suite JSON → two isolated SDK runs → invocation data → file artifacts → deterministic grading → benchmark → HTML report. Prefer an executable thin slice over a large unfinished architecture.
7. Add unit tests for event classification, baseline isolation, validation, grading and cleanup, and run them.
8. Continue to M2-M4 in the order above, only expanding abstractions when the next feature requires them. Keep source/provenance and build evidence.
9. Write `docs/sdk-compatibility.md` stating exact tested SDK/runtime versions, known limitations and any mismatches from this brief.
10. End each development milestone with: files changed, commands executed, test results, demonstrated behavior, outstanding limitations, and the next concrete work item.

### Developer autonomy

- Make reasonable implementation choices without asking about trivial project preferences.
- Do not ask for a separate feature specification; this document supplies it.
- Ask only for genuine external blockers (e.g., GitHub authentication, missing repository permissions or unsafe command execution approval).
- Do not require Claude, Anthropic credentials, Linux, Docker, WSL or paid third-party services.
- Do not fabricate passing live benchmarks. Distinguish mocked tests from real Copilot sessions.
- Never access unrelated user files, delete external data or mutate the host outside the designated repository and scratch directories without permission.

### What to show me first

Within the initial implementation, demonstrate a **real** Copilot skill trigger event in a disposable session and a corresponding no-skill baseline, then provide the command that reproduces it. That evidence is the critical proof that this project is genuinely Copilot-native rather than a rewritten Claude-specific evaluation harness.

---

## 21. Definition of done

The project is complete when a Windows user with GitHub Copilot access can:

- [ ] Run setup/doctor without a Claude installation.
- [ ] Describe a desired skill and receive a valid, reviewable `SKILL.md` plus resources.
- [ ] Import and version an existing skill without destroying the original.
- [ ] Generate or edit realistic trigger and task-quality tests.
- [ ] Observe true Copilot skill activation through documented SDK events.
- [ ] See valid baseline comparisons uncontaminated by globally loaded skills.
- [ ] Inspect work artifacts and evidence, not just summary scores.
- [ ] Optimize the description without modifying the body in that experiment.
- [ ] Improve the body with regression testing and rollback.
- [ ] View a local review report and export feedback.
- [ ] Package/install the result into a supported Copilot skill location safely.
- [ ] Run all offline tests without cloud credentials, and optional live tests when authenticated.
- [ ] Reproduce the workflow from documented PowerShell commands.

**Success criterion:** The system builds and validates **skills for Copilot's real execution harness**, not merely skills that read well in an LLM prompt.

---

## Appendix A — Where this differs from Anthropic's implementation

| Aspect | Anthropic pinned `skill-creator` | Copilot-native implementation |
|---|---|---|
| Runtime | Claude Code and subagents | Copilot SDK / Copilot agent runtime |
| Trigger test | `claude -p`, temporary command, inspected tool calls | Real SDK `skill.invoked` event, isolated skill catalog |
| Models | Claude-centric evaluator | Model selection available through Copilot |
| Skill packaging | Claude skill package tooling | Agent Skills folder + compatible package/install targets |
| Baselines | With/without and original-vs-revision | Same comparisons under Copilot conditions |
| Test schemas | Anthropic `evals.json`, grading, benchmark | Native typed formats plus import/export compatibility |
| Review | Generated HTML reviewer | Local HTML viewer (possibly reuse licensed parts) |
| Description optimization | Claude-specific testing loop | Copilot trigger precision/recall + held-out tests |
| Windows | Original workflows often assume Unix/Python | Windows/PowerShell first, TypeScript/Node |
| Security | Depends on Claude agent and tool context | Explicit permission profiles; OS sandbox for untrusted code |

Keep the proven ideas: progressive disclosure, realistic test cases, with/without runs, benchmarks, blind comparison, human review and iterative improvement. Replace the runtime-specific assumptions from the foundation up.

## Appendix B — Versioning and references disclaimer

This is an engineering specification, not a claim that all suggested CLI commands or interfaces are already implemented. The feature/CLI names here are project design targets. The official Copilot SDK's `skill.invoked` event, `skillDirectories`, permissions and session configuration were verified against official documentation available when this brief was authored; implementation must validate exact APIs for its pinned version. The original referenced Anthropic source and schemas were inspected at the exact supplied revision. Newer revisions may differ.
