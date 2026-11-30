# Architect memory

## Map

- System overview and boundaries: `docs/ARCHITECTURE.md`; CLI internals: `tools/copilot-skill-creator/docs/architecture.md`.
- Recorded decisions: `docs/decisions/` (0001 judge in Copilot, 0002 evaluate without a shell, 0003 own repository keeping the layout, 0004 byte-exact benchmark records).
- Rules and boundaries for agents: `AGENTS.md`; code patterns: `docs/CONVENTIONS.md`.

## Commands

- No package.json at the repository root; npm runs from `tools/copilot-skill-creator` (see `docs/RUN.md`).

## Learned

## Baselines

## Open proposals

## Head-to-head module boundaries

- `head-to-head/operator.mjs` realLaunch and `delivery/operator.mjs` collectDraft both derive the product root from their own module URL. The collector reads that root's `prompts/author.md` to validate recorded prompt bytes. Changing only cwd or only the executable cannot switch guidance correctly.
- `head-to-head/operator-study.mjs` exports single-skill triggerArgs, triggerPreviewProblems and collectTrigger; its own seal/hostFacts and phase loop require the historical Claude host. `run-trigger.mjs` is a different, two-arm prototype (8+4 by default); its loadRequests accepts explicit counts.
- `head-to-head/operator.mjs` collectExecution returns manifest.snapshotMatchesFrozen as a diagnostic; its row-level check compares the offered digest to the run manifest, not directly to the archive receipt. A caller requiring archive custody must check the frozen/snapshot link.
- `head-to-head/operator-study.mjs` importClosure follows literal relative imports. The six computed tasks-study batch imports are included separately by taskModuleFiles(). The old manifest seals inputs, not subsequently generated draft bytes.
