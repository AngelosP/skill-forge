# Developing skillforge

This page is for working on skillforge itself. To use it, start with the [README](../README.md). To set it up on Windows, see [windows.md](windows.md#set-it-up). How the parts fit together is in [architecture.md](architecture.md).

Run everything from `tools\copilot-skill-creator`.

## Scripts

| Command | What it does | Needs a sign-in |
| --- | --- | --- |
| `npm run check` | `typecheck`, then `lint`, then `test`. Run it before every commit. About 40 to 50 s. | No |
| `npm run typecheck` | `tsc` over `src`, `tests`, the configuration files and the release script, without writing anything. | No |
| `npm run lint` | Biome's formatting and lint checks. `npm run format` applies its fixes. Markdown is not checked. | No |
| `npm test` | The offline tests. | No |
| `npm run test:live` | The live tests against the real SDK and runtime. Most of them spend premium requests (see [The live tests](#the-live-tests)). | Yes |
| `npm run build` | Compiles `src` to `dist` with `tsconfig.build.json`. | No |
| `npm run release` | Builds and packs a release tarball with a generated shrinkwrap into `release\` (see [Making a release](#making-a-release)). | No |
| `npm run skillforge -- <command>` | Runs the CLI from source. | Only for commands that start sessions |

Node runs the TypeScript source directly, by stripping the types, so there is no build step during development. That is why `tsconfig.json` sets `erasableSyntaxOnly`: TypeScript-only constructs that emit code, such as `enum`, `namespace` and parameter properties, are type errors. Imports name the `.ts` file, and the build rewrites them to `.js`.

## The tests

| Folder | What it holds | Run by |
| --- | --- | --- |
| [tests/unit/](../tests/unit/) | One module at a time: parsing, validation, grading, the summary and comparisons, redaction, paths, the zip reader and writer, the renderers, the review page's script. | `npm test` |
| [tests/integration/](../tests/integration/) | The commands, through `main()`, on temporary projects. Commands that start sessions run against a fake runtime. | `npm test` |
| [tests/end-to-end/](../tests/end-to-end/) | Several commands in a row, as a user runs them, on the fake runtime. [new-user-path.test.ts](../tests/end-to-end/new-user-path.test.ts) goes from a request to an installed skill: `create`, `validate`, `eval generate`, `trigger test`, `eval run`, a review saved from the page, `improve --feedback`, `apply`, `eval run` again, `compare`, `package` and `install`. | `npm test` |
| [tests/sdk-smoke/](../tests/sdk-smoke/) | The real SDK and runtime. Skipped unless `SKILLFORGE_LIVE=1`, which `vitest.live.config.ts` sets. | `npm run test:live` |
| [tests/support/](../tests/support/) | Shared helpers, not tests. | |
| [tests/fixtures/](../tests/fixtures/) | A curated excerpt of a real run's events, replayed offline. | |

**Offline tests need no credentials and no network.** Tests make their own folders under the system temporary folder, with [`TempDirs`](../tests/support/tmp.ts), and remove them afterwards. `vitest.config.ts` runs two files at a time.

**The fake runtime.** [fake-port.ts](../tests/support/fake-port.ts) implements the same port as the real SDK adapter, [sdk-port.ts](../src/runtime/copilot/sdk-port.ts), so a command that starts sessions runs offline. A test scripts what each session does: the events it emits, the files it writes, how it fails. [project.ts](../tests/support/project.ts) builds a temporary project with a skill and a suite, and [cli.ts](../tests/support/cli.ts) runs a command and captures its output. [improve.ts](../tests/support/improve.ts) and [optimize.ts](../tests/support/optimize.ts) script the two loops.

**Some tests skip themselves.** A test that needs a file or folder link skips when the machine cannot create one; on Windows, a file link needs Developer Mode or an administrator. A few tests run only on Windows, or only elsewhere. On the author's machine, 3 tests skip.

**The review page's script is tested in jsdom.** [review-script.test.ts](../tests/unit/review-script.test.ts) loads a generated `review.html` in jsdom and runs the page's one script. The end-to-end test opens the `review.html` that `eval run` wrote, lets jsdom run the script inline in the page, chooses decisions, and catches the `feedback.json` that *Download feedback.json* makes. happy-dom 21.0.4 was tried first and dropped: it kept the newline after `<textarea>` and `<pre>` that an HTML parser drops, and reported the wrong option as selected when the selected one came third. jsdom is a development dependency only, and its own Node range (`^22.22.2 || ^24.15.0 || >=26`) is narrower than skillforge's. There is no `@types/jsdom`: it would add the DOM library to everything `tsc` checks, so code under `src` could use browser globals without an error. [jsdom.d.ts](../tests/support/jsdom.d.ts) declares the little the tests use.

### The live tests

The live tests start the real runtime. They need network access and a `gh` sign-in or one of the token variables ([cli.md](cli.md#environment-variables)). **Most of them send prompts, and each prompt costs about 0.33 premium requests.** Ask before running any that does.

| Command | Prompts | Cost |
| --- | --- | --- |
| `npm run test:live -- tests/sdk-smoke/compat.test.ts` | None | Free, about 10 s |
| `npm run test:live -- -t "fires during startup"` | None | Free, about 5 s |
| `npm run test:live -- tests/sdk-smoke/evaluation.test.ts -t "rejected token"` | None | Free |
| `npm run test:live -- -t "a skill the model chooses to use"` | 1 | About 0.33 premium requests |
| `npm run test:live -- tests/sdk-smoke/evaluation.test.ts` | 4 | About 1.3 premium requests, about a minute |
| `npm run test:live` | About 14 | About 0.33 premium requests each |

[compat.test.ts](../tests/sdk-smoke/compat.test.ts) is the one to run after any change to the SDK adapter, and after adopting a new SDK version. It checks, without the model, the SDK behaviours the tool relies on: the client and session options, the skill catalog, which installed skills the runtime finds, custom agents, forced activation and the transport. What each live test pins, and how to read a failure, is in [sdk-compatibility.md](sdk-compatibility.md#9-reproducing-this-report).

To run one live command by hand, without vitest:

```powershell
$env:SKILLFORGE_LIVE = "1"
npx vitest run --config vitest.live.config.ts tests/sdk-smoke/compat.test.ts -t "the skill catalog"
```

### Other Node versions

`package.json` allows `^22.18.0 || ^24.0.0 || >=26.0.0`. To run the offline checks on another version without installing it, download the Windows `.zip` of that version from [nodejs.org](https://nodejs.org/en/download), extract it, and put its folder first on `PATH` for one shell:

```powershell
$env:PATH = "$env:TEMP\node-check\node-v22.23.5-win-x64;$env:PATH"
node --version
npm run check
```

Node 22.23.5, 24.22.3 and 26.13.1 pass the offline checks. The live tests have been run on Node 26 only.

## Adding a command

1. Write the command in `src/cli/commands/<name>.ts` as a `Command`: a one-line `summary` and a `run(args, ctx)` that returns an exit code. Take the environment, the current folder and the home folder from `ctx` rather than `process`, write output through `ctx.io`, and get the runtime from `ctx.loadRuntime()`, so tests can replace each of them and `--help` never loads the SDK.
2. Register it in `COMMANDS` in [main.ts](../src/cli/main.ts). A two-word key, such as `"eval run"`, puts it under a group. The top-level `--help` lists it from there.
3. Give it a `--help` text and a `--json` output if it reports a result, and use the exit codes in [errors.ts](../src/utils/errors.ts).
4. Add an integration test in `tests/integration/cli-<name>.test.ts` that checks `--help`, a usage error, the result and the exit code.
5. Document it in [cli.md](cli.md): the overview table at the top, a section with its options and exit codes, and the README's command table.

A command that starts sessions takes `--dry-run`, which shows the plan, starts nothing and needs no sign-in. If the number of sessions grows with the suite, the repeats or the iterations, it also takes `--max-runs` and refuses a larger plan before any session starts.

## Changing a prompt

The instructions given to each kind of model session are Markdown files in [prompts/](../prompts/), with `{{placeholders}}`. `PROMPT_NAMES` in [prompts.ts](../src/authoring/prompts.ts) lists them. Filling a template is strict in both directions: a placeholder with no value and a value with no placeholder are both errors, so a renamed placeholder fails a test instead of sending the model `{{name}}`.

[prompts.test.ts](../tests/unit/prompts.test.ts) checks that every name has a file and every file a name, that each renders with exactly its documented placeholders, that each tells the model to stay out of the shell, and that each says paths are relative to the working directory and only that folder is kept. A new prompt needs its name in `PROMPT_NAMES` and its placeholders in that test. Wording changes are not tested offline; a prompt that changes what a model does needs a live run, after asking.

## CI

[copilot-skill-creator.yml](../../../.github/workflows/copilot-skill-creator.yml) runs on pushes to `main` and on pull requests that touch this folder or the workflow, and by hand. It runs on `windows-latest` with Node 22, 24 and 26: `npm ci --ignore-scripts`, `npm run check`, `npm run build`, and `node dist/cli/index.js --version`. It never signs in to Copilot or runs a live test.

The install skips scripts because the only dependency with one that runs on Windows is `koffi`, which only the SDK's in-process transport loads; skillforge always uses stdio. The actions are pinned by commit, and the job can only read the repository.

The workflow passes [actionlint](https://github.com/rhysd/actionlint) 1.7.12. The same steps were run on Node 26 in a clean copy of the folder that held only files git does not ignore, and passed. The workflow has since run on GitHub, and passed there.

The repository also has a separate [Pages workflow](https://github.com/AngelosP/skill-forge/blob/main/.github/workflows/pages.yml). It checks `site/` links and assets with native Node 26 tests, without package dependencies or model sessions. Only public `main` can deploy, and only `site/` is uploaded. These site checks do not replace the package checks above.

## Making a release

The npm package remains `private: true`, so it is not published to the npm registry. Official releases are [GitHub Releases](https://github.com/AngelosP/skill-forge/releases), starting with **v1.0.0**. Each ships a CLI `.tgz` that npm accepts and its SHA-256 checksums.

For Copilot chat setup, the release's **Source code (zip)** is the primary download: it includes the skill, launcher and `install.ps1`. The `.tgz` is a CLI-only option and does not contain those files. Follow the [chat setup](https://github.com/AngelosP/skill-forge/blob/main/docs/DEPLOY.md#install-the-chat-skill) for the source ZIP.

The tracked `0.1.0` tarball is a historical build. Keep its bytes unchanged; do not overwrite it or treat it as the official v1.0.0 release.

```powershell
npm run release
```

The [release script](../release.ts) checks that the lockfile's root metadata matches `package.json`, copies `package-lock.json` byte-for-byte to `npm-shrinkwrap.json`, then runs `npm pack`. The `prepack` step empties `dist\` and builds it. The tarball goes to `release\copilot-skill-creator-<version>.tgz`; `release\` is git-ignored. The generated shrinkwrap is removed after packing, including when packing fails, so `package-lock.json` remains the only source lockfile. An existing `npm-shrinkwrap.json` is refused and left untouched.

The `files` list in `package.json` explicitly includes `npm-shrinkwrap.json`, alongside the compiled `.js` files, `prompts\`, `docs\`, `examples\` and `NOTICE.md`. npm also adds `LICENSE`, `README.md` and `package.json`. Source maps, `src\`, the release script and the tests stay out. Use **`npm run release`**, not bare `npm pack`: only the release script generates the shrinkwrap.

For a convenient global install (subject to the dependency-lock limitation below):

```powershell
npm install --global release\copilot-skill-creator-1.1.0.tgz
skillforge --version
skillforge doctor
```

For an install that uses the exact locked dependency versions, extract into a new folder and use the shipped lock as a root `package-lock.json`:

```powershell
New-Item -ItemType Directory .\skillforge-release
tar -xf .\release\copilot-skill-creator-1.1.0.tgz -C .\skillforge-release
Set-Location .\skillforge-release\package
Rename-Item .\npm-shrinkwrap.json package-lock.json
npm ci --omit=dev --ignore-scripts
node .\dist\cli\index.js --version
node .\dist\cli\index.js doctor
```

Run the later commands only if the previous one succeeds. No TypeScript build is needed in the extracted package; it already contains `dist\`. Keep that folder to use the installed CLI, calling its `dist\cli\index.js` by its full path from your project's folder.

### Official release gates

Build and verify from the same clean source commit on `main` that the annotated version tag will name. Run the package checks and build, and the repository's `node --test tests\site` checks. Inspect the actual generated tarball, compare its shrinkwrap byte-for-byte with that commit's `package-lock.json`, and perform the extracted-package installation above in a fresh verification folder. Compare installed production dependency versions with the shipped lock, then check the installed CLI's version, help and an offline validation of a packaged example. Do not use a real skills folder.

Generate `SHA256SUMS` from the tested tarball, publish that tarball and checksums on the GitHub release, and verify the downloaded bytes. The release notes must identify the source commit and observed checks. A changed source tree or artifact needs fresh verification; an earlier successful packaging check is not a guarantee about a new release. Preserve all frozen study records, fixtures and the historical `0.1.0` tarball. The full publication checklist is in [DEPLOY.md](https://github.com/AngelosP/skill-forge/blob/main/docs/DEPLOY.md#release-the-cli).

### Earlier packaging evidence

The observations below are historical checks, not verification of the v1.0.0 artifact. Repeat the release gates above for every official release.

- **npm 11 warns** that `koffi`'s install script was not run because `allowScripts` does not cover it. skillforge does not need it (see [CI](#ci)).
- **The tarball ships a lock, but a normal tarball install may ignore it.** On npm 11.20.0, a controlled copy of the release was repacked with `fast-uri` pinned to 3.0.6 in its shrinkwrap, within ajv's `^3.0.1` range. The repacked archive was extracted again and its shrinkwrap checked before installation. Nevertheless, `npm install --global --prefix <scratch> <tarball>` installed 3.1.9, consistent with [npm/cli#7977](https://github.com/npm/cli/issues/7977). Upstream has also removed shrinkwrap loading ([npm/cli#9262](https://github.com/npm/cli/pull/9262)). The extracted-package procedure above uses `package-lock.json` instead: it installed the pinned 3.0.6, all 13 installed production dependencies matched the lock, no development dependencies were installed, and the CLI reported version 0.1.0. This procedure was checked with Node 26.13.1 and npm 11.20.0; other npm versions were not tested.
- **Release verification.** The actual release tarball was extracted and its shrinkwrap matched the source `package-lock.json` byte-for-byte. Its ordinary global install also matched all 13 installed production dependencies and ran `--version`, but this is not proof of lock enforcement: the controlled test above distinguishes that. [release.test.ts](../tests/integration/release.test.ts) checks generation and cleanup, pack failure propagation, refusal to overwrite an existing shrinkwrap, stale dependency metadata and omission from the package's `files` list.
- **What was tried.** The tarball was installed with Node 26 and `npm install --global --prefix` into a scratch folder. From a project outside the repository, `--version` worked through both the PowerShell and `cmd` shims, `validate`, `package`, `install` and `install --apply` exited 0, all 12 prompts loaded from the installed package, and `doctor` passed every check. `npm link` was not tried.

Before a release, set the new version in both `package.json` and `package-lock.json` (`npm version <x.y.z> --no-git-tag-version`; the release script refuses a mismatch), run `npm run check`, and update the verified pair in [compat.ts](../src/runtime/compat.ts) and [sdk-compatibility.md](sdk-compatibility.md) if the SDK changed.
