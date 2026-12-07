import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPromptTemplate } from "../../src/authoring/prompts.ts";
import { main } from "../../src/cli/main.ts";
import { readBenchmark, trialPaths } from "../../src/evals/artifacts.ts";
import { exampleDigest, partitionExamples } from "../../src/evals/certainty.ts";
import { styleNoteSha256 } from "../../src/evals/examples.ts";
import { loadSuite } from "../../src/evals/suite.ts";
import { improveHoldout, verdictState } from "../../src/improve/taste.ts";
import { loadReviewOutputs, loadVerdicts, pendingVerdicts } from "../../src/reporting/verdicts.ts";
import { type Certainty, wilson95 } from "../../src/schemas/certainty.ts";
import type { ExamplesStore } from "../../src/schemas/examples.ts";
import { loadSkill } from "../../src/skills/repository.ts";
import { ExitCode } from "../../src/utils/errors.ts";
import { sha256Hex } from "../../src/utils/hash.ts";
import { cliHarness } from "../support/cli.ts";
import type { FakeScript } from "../support/fake-port.ts";
import { HEADER, improveSkillMd, NAME } from "../support/improve.ts";
import { DEMO_MODEL, makeProject, type Project } from "../support/project.ts";
import { TempDirs } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const IDS = ["c-a", "c-b", "c-c", "c-d"];
const REVISED = " (revised)";
/** An improvement session that writes an unreadable change summary, so a repair is asked for. */
const BROKEN = "BROKEN";
const promptOf = (id: string) => `Case ${id}: reply briefly and write report.json with total 2.`;
const COPIED =
  "Sorry the parcel is late, I checked the depot and it leaves on the first van tomorrow morning.";
const EXAMPLES: ExamplesStore = {
  schemaVersion: 1,
  skillName: NAME,
  styleNote: "Plain and short.",
  examples: [
    { id: "anchor-liked", task: "Reply to a late parcel.", output: COPIED, verdict: "liked" },
    {
      id: "anchor-not-me",
      task: "Reply to a late parcel.",
      output: "Esteemed patron, our logistics constellation awaits!",
      verdict: "not-me",
    },
    {
      id: "held-one",
      task: "Reply to a missing receipt.",
      output: "HELD_EXAMPLE_OUTPUT copy sent.",
      verdict: "liked",
    },
  ],
};

/** Four execution cases, each with a JSON check and a taste check; one is held aside. */
async function tasteProject(
  ids = IDS,
  examples: ExamplesStore = EXAMPLES,
): Promise<{ project: Project; holdout: string[] }> {
  const project = await makeProject(temp);
  const suite = {
    schemaVersion: 1,
    id: "taste-improve",
    skillName: NAME,
    cases: ids.map((id) => ({
      id,
      kind: "execution",
      prompt: promptOf(id),
      fixture: "fixtures/data",
      assertions: [
        {
          id: "total",
          type: "json-equals",
          path: "report.json",
          pointer: "/total",
          expected: 2,
        },
        { id: "voice", type: "taste" },
      ],
    })),
  };
  await writeFile(project.suiteFile, JSON.stringify(suite));
  await writeFile(path.join(project.skillDir, "evals", "examples.json"), JSON.stringify(examples));
  await writeFile(path.join(project.skillDir, "SKILL.md"), improveSkillMd(""));
  if (ids.length < 2) return { project, holdout: [] };
  const loaded = await loadSuite(project.suiteFile, {
    skillName: NAME,
    skillDir: project.skillDir,
    allowTaste: true,
  });
  return { project, holdout: improveHoldout(loaded).holdout };
}

interface Seen {
  prompts: string[];
  options: string[];
  denied: boolean[];
  /** Text each improvement session writes over the record's copy of the examples. */
  stale?: { text: string };
}

/** Trials pass the JSON check only with HEADER; improvement sessions write the next revision. */
function script(revisions: string[], seen: Seen, project: Project): FakeScript {
  const queue = [...revisions];
  return async (ctx) => {
    ctx.usage();
    if (ctx.prompt.startsWith("Judge whether")) {
      // Only a revised answer is liked; the evidence quotes a saved example, as a judge might.
      const label = ctx.prompt.includes(REVISED) ? "liked" : "not-me";
      await ctx.writeWorkspaceFile(
        "taste.json",
        JSON.stringify({ label, evidence: `Compare "${COPIED}".` }),
      );
      return { finalAnswer: "Judged." };
    }
    if (ctx.options.skillDirectories.length === 0) {
      seen.prompts.push(ctx.prompt);
      seen.options.push(JSON.stringify(ctx.options));
      const record = path.join(project.root, "record");
      seen.denied.push(
        !(await ctx.fileCall("view", { path: path.join(record) })) &&
          !(await ctx.fileCall("view", { path: path.join(project.skillDir, "evals") })),
      );
      if (seen.stale !== undefined) {
        const records = path.join(project.root, "record");
        const [only] = await readdir(records);
        const copied = path.join(records, only ?? "", "source", NAME, "evals", "examples.json");
        await writeFile(copied, seen.stale.text);
      }
      const body = queue.shift();
      if (body === BROKEN) {
        await ctx.writeWorkspaceFile("improvement.json", "not json");
        ctx.assistantSays("Done.");
        return undefined;
      }
      if (body !== undefined)
        await ctx.writeWorkspaceFile(`${NAME}/SKILL.md`, improveSkillMd(body));
      const ids = [...ctx.prompt.matchAll(/^## Task `([^`]+)`/gm)].map((match) => match[1]);
      await ctx.writeWorkspaceFile(
        "improvement.json",
        JSON.stringify({
          diagnosis: ids.map((caseId) => ({
            caseId,
            cause: "incorrect-instruction",
            explanation: "A step was missing.",
          })),
          changes: [{ file: `${NAME}/SKILL.md`, change: "Added the step.", cases: ids }],
        }),
      );
      ctx.assistantSays("Revised the skill.");
      return undefined;
    }
    let body = "";
    for (const root of ctx.options.skillDirectories) {
      body += await readFile(path.join(root, NAME, "SKILL.md"), "utf8").catch(() => "");
    }
    const id = /Case (c-\w)/.exec(ctx.prompt)?.[1] ?? "none";
    ctx.invokeSkill(NAME);
    await ctx.writeWorkspaceFile(
      "report.json",
      JSON.stringify({ total: body.includes(HEADER) ? 2 : 3 }),
    );
    const revised = body.includes(HEADER) ? REVISED : "";
    return { finalAnswer: `Reply for ${id}${revised}: OUTPUT_TEXT_${id}.` };
  };
}

function args(project: Project, extra: string[]): string[] {
  return [
    "improve",
    path.join("skills", NAME),
    "--out",
    path.join("better", NAME),
    "--record",
    "record",
    "--sandbox-root",
    project.sandboxRoot,
    "--iterations",
    "1",
    "--json",
    ...extra,
  ];
}

interface Paused {
  record: string;
  pause?: { file: string; resume: string; awaiting: { runDir: string; pending: number }[] };
  improvement: {
    stop: { reason: string };
    winner: unknown;
    iterations: { outcome: string; reason: string; copyGuard?: { hits: unknown[] } }[];
  };
  holdout?: { train: string[]; holdout: string[] };
  out: string | null;
}

type Verdict = "approved" | "rejected" | null;

/** Saves a person's verdicts on every output of a run, as `review load` would. */
async function decide(
  project: Project,
  runDir: string,
  verdictOf: (evalId: string, trial: number) => Verdict,
  noteOf: (evalId: string) => string = (evalId) => `NOTE_${evalId}`,
): Promise<void> {
  const loaded = await readBenchmark(runDir);
  const outputs = await loadReviewOutputs(loaded);
  const record = pendingVerdicts(loaded.manifest.skill, loaded.manifest.benchmarkId, outputs);
  for (const output of record.outputs) {
    const verdict = verdictOf(output.evalId, output.trial);
    if (verdict !== null) {
      output.verdict = verdict;
      output.note = noteOf(output.evalId);
    }
  }
  const from = path.join(project.root, `verdicts-${path.basename(path.dirname(runDir))}.json`);
  await writeFile(from, JSON.stringify(record));
  await loadVerdicts(runDir, from);
}

async function improve(
  project: Project,
  extra: string[],
  revisions: string[],
  seen: Seen = { prompts: [], options: [], denied: [] },
) {
  const h = cliHarness(project, { runtime: { script: script(revisions, seen, project) } });
  const code = await main(args(project, extra), h.ctx);
  const sendCalls =
    h.fake()?.ports.flatMap((port) => port.calls.filter((call) => call === "sendAndWait")).length ??
    0;
  const out = h.stdout();
  return { code, h, sendCalls, json: (out.trim() === "" ? {} : JSON.parse(out)) as Paused };
}

const HUMAN = ["--taste-judge", "human"];
const isHeld = (runDir: string) => runDir.split(path.sep).includes("holdout");

/** Runs the original to its pause and approves everything it produced. */
async function pausedOriginal(project: Project, repeats = "1") {
  const first = await improve(project, [...HUMAN, "--repeats", repeats], [`${HEADER}\n`]);
  expect(first.code, first.h.stderr()).toBe(ExitCode.Ok);
  expect(first.json.improvement.stop.reason).toBe("awaiting-review");
  for (const entry of first.json.pause?.awaiting ?? []) {
    await decide(project, entry.runDir, () => "approved");
  }
  return first;
}

describe("improve with taste checks", () => {
  it("pauses for human verdicts, resumes without replaying sessions, and promotes once all are decided", async () => {
    const { project, holdout } = await tasteProject();
    expect(holdout).toHaveLength(1);
    const seen: Seen = { prompts: [], options: [], denied: [] };

    const first = await improve(project, [...HUMAN, "--repeats", "1"], [], seen);
    expect(first.code, first.h.stderr()).toBe(ExitCode.Ok);
    expect(first.json.improvement.stop.reason).toBe("awaiting-review");
    expect(first.json.out).toBeNull();
    expect(first.json.holdout?.holdout).toEqual(holdout);
    expect(first.sendCalls).toBe(4);
    expect(first.json.pause?.awaiting).toHaveLength(2);
    expect(first.h.stdout()).toContain("skillforge review load");
    const record = first.json.record;
    expect((await readdir(record)).filter((f) => f.startsWith("pause-"))).toEqual([
      "pause-01.json",
    ]);
    for (const entry of first.json.pause?.awaiting ?? []) {
      await decide(project, entry.runDir, () => "approved");
    }

    const resume = ["--resume", record];
    const second = await improve(
      project,
      [...HUMAN, "--repeats", "1", ...resume],
      [`${HEADER}\n${COPIED}\n`],
      seen,
    );
    expect(second.code, second.h.stderr()).toBe(ExitCode.Ok);
    expect(second.json.improvement.stop.reason).toBe("awaiting-review");
    // One improvement session and the candidate's four trials; the original is not run again.
    expect(second.sendCalls).toBe(5);
    for (const entry of second.json.pause?.awaiting ?? []) {
      await decide(project, entry.runDir, () => "approved");
    }

    const third = await improve(project, [...HUMAN, "--repeats", "1", ...resume], [], seen);
    expect(third.code, third.h.stderr()).toBe(ExitCode.Ok);
    expect(third.sendCalls).toBe(0);
    expect(third.json.pause).toBeUndefined();
    expect(third.json.out).not.toBeNull();
    const [iteration] = third.json.improvement.iterations;
    expect(iteration?.outcome).toBe("promoted");
    // The copied passage is a warning in the record, never a block.
    expect(iteration?.copyGuard?.hits.length).toBeGreaterThan(0);
    expect(await readFile(path.join(record, "report.md"), "utf8")).toMatch(/copied/i);

    // No improvement session saw a held-aside case, a saved example's output, or the record.
    const [held] = holdout;
    expect(seen.prompts).toHaveLength(1);
    for (const text of [...seen.prompts, ...seen.options]) {
      expect(text).not.toContain(promptOf(held ?? ""));
      expect(text).not.toContain(`OUTPUT_TEXT_${held}`);
      expect(text).not.toContain(`NOTE_${held}`);
      expect(text).not.toContain(`\`${held}\``);
      expect(text).not.toContain("HELD_EXAMPLE_OUTPUT");
      expect(text).not.toContain(COPIED);
      expect(text).not.toContain(`${path.sep}holdout`);
    }
    expect(seen.denied).toEqual([true]);
  });

  it("refuses to resume when the inputs changed, and pauses again while verdicts are pending", async () => {
    const { project } = await tasteProject();
    const first = await improve(project, [...HUMAN, "--repeats", "1"], []);
    const awaiting = first.json.pause?.awaiting ?? [];
    const [train] = awaiting.filter((entry) => !isHeld(entry.runDir));
    // Only some outputs are decided: nothing is promoted and nothing runs again.
    await decide(project, train?.runDir ?? "", (id) => (id === "c-a" ? "approved" : null));
    const resume = [...HUMAN, "--repeats", "1", "--resume", first.json.record];

    const again = await improve(project, resume, [`${HEADER}\n`]);
    expect(again.code, again.h.stderr()).toBe(ExitCode.Ok);
    expect(again.json.improvement.stop.reason).toBe("awaiting-review");
    expect(again.sendCalls).toBe(0);
    expect(again.json.out).toBeNull();
    expect((await readdir(first.json.record)).filter((f) => f.startsWith("pause-"))).toEqual([
      "pause-01.json",
      "pause-02.json",
    ]);

    const changed = await improve(
      project,
      [...resume.slice(0, 2), "--repeats", "2", ...resume.slice(4)],
      [],
    );
    expect(changed.code).not.toBe(ExitCode.Ok);
    expect(changed.h.stderr()).toMatch(/settings changed/);
    expect(changed.sendCalls).toBe(0);

    const suite = await readFile(project.suiteFile, "utf8");
    await writeFile(project.suiteFile, suite.replace("reply briefly", "reply shortly"));
    const tampered = await improve(project, resume, []);
    expect(tampered.code).not.toBe(ExitCode.Ok);
    expect(tampered.h.stderr()).toMatch(/Cannot resume/);
    expect(tampered.sendCalls).toBe(0);
  });

  it("blocks a candidate that turns a liked training output into a rejected one", async () => {
    const { project } = await tasteProject();
    const first = await pausedOriginal(project, "2");
    const resume = [...HUMAN, "--repeats", "2", "--resume", first.json.record];
    const second = await improve(project, resume, [`${HEADER}\n`]);
    for (const entry of second.json.pause?.awaiting ?? []) {
      const held = isHeld(entry.runDir);
      await decide(project, entry.runDir, (id, trial) =>
        !held && id === (first.json.holdout?.train[0] ?? "") && trial === 2
          ? "rejected"
          : "approved",
      );
    }
    const third = await improve(project, resume, []);
    expect(third.code, third.h.stderr()).toBe(ExitCode.Ok);
    expect(third.json.out).toBeNull();
    const [iteration] = third.json.improvement.iterations;
    expect(iteration?.outcome).not.toBe("promoted");
    expect(iteration?.reason).toMatch(/liked/i);
  });

  it("blocks a candidate that regresses on the held-aside cases", async () => {
    const { project } = await tasteProject();
    const first = await pausedOriginal(project);
    const resume = [...HUMAN, "--repeats", "1", "--resume", first.json.record];
    const second = await improve(project, resume, [`${HEADER}\n`]);
    for (const entry of second.json.pause?.awaiting ?? []) {
      await decide(project, entry.runDir, () => (isHeld(entry.runDir) ? "rejected" : "approved"));
    }
    const third = await improve(project, resume, []);
    expect(third.code, third.h.stderr()).toBe(ExitCode.Ok);
    expect(third.json.out).toBeNull();
    const [iteration] = third.json.improvement.iterations;
    expect(iteration?.outcome).not.toBe("promoted");
    expect(iteration?.reason).toMatch(/held-aside/i);
  });

  it("refuses a suite too small to hold a case aside", async () => {
    const { project } = await tasteProject(["c-a"]);
    const h = cliHarness(project);
    expect(await main(args(project, [...HUMAN, "--dry-run"]), h.ctx)).toBe(ExitCode.Usage);
    expect(h.loads()).toBe(0);
  });

  it("keeps held-aside feedback and answers out of every session, repairs included, and warns about names", async () => {
    const { project, holdout } = await tasteProject();
    const [held = ""] = holdout;
    const [train = ""] = IDS.filter((id) => id !== held);
    const feedback = {
      schemaVersion: 1,
      benchmarkId: "20260101-120000-demo",
      skill: { name: NAME, snapshotSha256: (await loadSkill(project.skillDir)).treeSha256 },
      exportedAt: "2026-01-01T12:30:00.000Z",
      status: "complete",
      overall: { decision: "unreviewed", comment: "" },
      reviews: [
        { caseId: held, decision: "needs-work", comment: "HELD_FEEDBACK" },
        { caseId: train, decision: "needs-work", comment: "TRAIN_FEEDBACK" },
      ],
    };
    await writeFile(path.join(project.root, "feedback.json"), JSON.stringify(feedback));
    await writeFile(path.join(project.root, "context.md"), `Mind case ${held}.`);
    const extra = [
      ...HUMAN,
      "--repeats",
      "1",
      "--feedback",
      "feedback.json",
      "--context",
      "context.md",
    ];

    const plan = cliHarness(project);
    expect(await main(args(project, [...extra, "--dry-run"]), plan.ctx)).toBe(ExitCode.Ok);
    expect(JSON.parse(plan.stdout())).toMatchObject({ reviewDropped: 1 });
    expect(plan.stderr()).toMatch(/--context names held-aside 1 case/);
    expect(plan.stderr()).toMatch(/1 review entry on held-aside cases was left out/);

    const seen: Seen = { prompts: [], options: [], denied: [] };
    const first = await improve(project, extra, [], seen);
    for (const entry of first.json.pause?.awaiting ?? []) {
      // A reviewer's note on a training answer that names the held-aside case is warned about.
      await decide(
        project,
        entry.runDir,
        () => "approved",
        (id) => `NOTE_${id} unlike ${held}`,
      );
    }
    const second = await improve(
      project,
      [...extra, "--resume", first.json.record],
      [BROKEN, `${HEADER}\n`],
      seen,
    );
    expect(second.code, second.h.stderr()).toBe(ExitCode.Ok);
    expect(second.h.stderr()).toMatch(/reviewer note .* names held-aside case/);
    // The improvement session and at least one repair.
    expect(seen.prompts.length).toBeGreaterThanOrEqual(2);
    expect(seen.prompts[1]).not.toBe(seen.prompts[0]);
    expect(seen.prompts[0]).toContain("TRAIN_FEEDBACK");
    for (const text of [...seen.prompts, ...seen.options]) {
      expect(text).not.toContain("HELD_FEEDBACK");
      expect(text).not.toContain(promptOf(held));
      expect(text).not.toContain(`OUTPUT_TEXT_${held}`);
      expect(text).not.toContain(`NOTE_${held}`);
      expect(text).not.toContain(`${path.sep}holdout`);
    }
  });

  it("refuses to resume a benchmark that recorded fewer trials than the plan", async () => {
    const { project } = await tasteProject();
    const first = await improve(project, [...HUMAN, "--repeats", "1"], []);
    const awaiting = first.json.pause?.awaiting ?? [];
    const train = awaiting.find((entry) => !isHeld(entry.runDir))?.runDir ?? "";
    const gone = first.json.holdout?.train[0] ?? "";
    await rm(trialPaths(train, gone, "with_skill", 1).dir, { recursive: true, force: true });
    // A pause file that agrees with the short record, as a damaged or forged one could.
    const file = path.join(first.json.record, "pause-01.json");
    const pause = JSON.parse(await readFile(file, "utf8")) as {
      evaluations: {
        base: { benchmark: string; planned: number; recorded: number };
        outputsSha256: string;
      }[];
    };
    const entry = pause.evaluations.find((e) => !e.base.benchmark.startsWith("holdout"));
    if (entry === undefined) throw new Error("no training evaluation in the pause");
    entry.base.planned -= 1;
    entry.base.recorded -= 1;
    entry.outputsSha256 = (
      await verdictState(train, entry.base.planned, new Set(IDS))
    ).outputsSha256;
    await chmod(file, 0o666);
    await writeFile(file, JSON.stringify(pause));
    for (const { runDir } of awaiting) await decide(project, runDir, () => "approved");

    const again = await improve(
      project,
      [...HUMAN, "--repeats", "1", "--resume", first.json.record],
      [`${HEADER}\n`],
    );
    expect(again.code).not.toBe(ExitCode.Ok);
    expect(again.h.stderr()).toMatch(/planned 2 trials, but this suite and these settings plan 3/);
    expect(again.sendCalls).toBe(0);
  });

  it("refuses to resume a changed answer, a changed verdict it used, a bad or missing pause, or a finished record", async () => {
    const { project } = await tasteProject();
    const first = await pausedOriginal(project);
    const record = first.json.record;
    const resume = (dir = record) => [...HUMAN, "--repeats", "1", "--resume", dir];
    const second = await improve(project, resume(), [`${HEADER}\n`]);
    expect(second.json.improvement.stop.reason).toBe("awaiting-review");
    const refused = async (dir?: string) => {
      const run = await improve(project, resume(dir), []);
      expect(run.code).not.toBe(ExitCode.Ok);
      expect(run.sendCalls).toBe(0);
      return run.h.stderr();
    };
    const original = (first.json.pause?.awaiting ?? []).find((e) => !isHeld(e.runDir))?.runDir;
    const [train = ""] = first.json.holdout?.train ?? [];

    // A verdict the original's evaluation was judged by is changed after it was used.
    await decide(project, original ?? "", (id) => (id === train ? "rejected" : "approved"));
    expect(await refused()).toMatch(/Cannot resume/);
    await decide(project, original ?? "", () => "approved");

    // A recorded answer is changed.
    const transcript = trialPaths(original ?? "", train, "with_skill", 1).transcriptFile;
    const text = await readFile(transcript, "utf8");
    await chmod(transcript, 0o666);
    await writeFile(transcript, text.replace(`OUTPUT_TEXT_${train}`, "OUTPUT_TEXT_changed"));
    expect(await refused()).toMatch(/Cannot resume/);
    await writeFile(transcript, text);

    const latest = path.join(record, "pause-02.json");
    const saved = await readFile(latest, "utf8");
    await chmod(latest, 0o666);
    await writeFile(latest, "{}");
    expect(await refused()).toMatch(/pause-02\.json/);
    await writeFile(latest, saved);

    const empty = path.join(project.root, "empty");
    await mkdir(empty);
    expect(await refused(empty)).toMatch(/pause/);

    await writeFile(path.join(record, "improve.json"), "{}");
    expect(await refused()).toMatch(/finished|improve\.json/);
  });

  it("plans a resumed run with the sessions already used, and keeps to --max-runs", async () => {
    const { project } = await tasteProject();
    const budget = [...HUMAN, "--repeats", "1", "--max-runs", "40"];
    const first = await improve(project, budget, []);
    expect(first.sendCalls).toBe(4);
    const h = cliHarness(project);
    const code = await main(
      args(project, [...budget, "--resume", first.json.record, "--dry-run"]),
      h.ctx,
    );
    expect(code, h.stderr()).toBe(ExitCode.Ok);
    expect(h.loads()).toBe(0);
    expect(JSON.parse(h.stdout())).toMatchObject({
      resume: { sessionsUsed: 4, remainingRuns: 36 },
    });

    const tight = cliHarness(project);
    const refused = await main(
      args(project, [...HUMAN, "--repeats", "1", "--max-runs", "5", "--dry-run"]),
      tight.ctx,
    );
    expect(refused).toBe(ExitCode.Usage);
    expect(tight.stderr()).toMatch(/--max-runs/);
    expect(tight.loads()).toBe(0);
  });

  it("counts every prospective session in a dry run, judge sessions only with an AI judge", async () => {
    const { project } = await tasteProject();
    const counts: Record<string, { maxSessions: number; tasteSessions: number }> = {};
    for (const judge of ["human", "ai"]) {
      const h = cliHarness(project);
      const certainty = judge === "ai" ? ["--certainty", "certainty.json"] : [];
      const code = await main(
        args(project, ["--taste-judge", judge, ...certainty, "--repeats", "1", "--dry-run"]),
        h.ctx,
      );
      expect(code, h.stderr()).toBe(ExitCode.Ok);
      expect(h.loads()).toBe(0);
      counts[judge] = JSON.parse(h.stdout());
    }
    // Per version: 3 training and 1 held-aside trial (plus as many judge sessions with ai), for
    // the original and one candidate, and up to 3 improvement sessions.
    expect(counts.human).toMatchObject({ maxSessions: 4 * 2 + 3, tasteSessions: 0 });
    expect(counts.ai).toMatchObject({ maxSessions: 8 * 2 + 3, tasteSessions: 3 });
  });

  describe("with an AI judge", () => {
    async function certainty(
      project: Project,
      change?: (record: Certainty) => void,
      store: ExamplesStore = EXAMPLES,
    ) {
      const { anchors, heldAside } = partitionExamples(store);
      const n = heldAside.length;
      const interval = wilson95(n, n);
      const record: Certainty = {
        schemaVersion: 1,
        skill: { name: NAME },
        createdAt: "2026-01-01T00:00:00.000Z",
        judge: { promptSha256: sha256Hex(await loadPromptTemplate("taste-judge")) },
        styleNoteSha256: styleNoteSha256(store),
        anchors: anchors.map(exampleDigest),
        heldAside: heldAside.map((e) => ({ ...exampleDigest(e), verdict: e.verdict })),
        repeats: 1,
        bar: { minHeldAside: 20, minLowerBound: 0.8 },
        results: [
          {
            model: DEMO_MODEL,
            agreed: n,
            total: n,
            ...interval,
            meetsBar: n >= 20 && interval.lowerBound >= 0.8,
            examples: heldAside.map((e) => ({ id: e.id, labels: [e.verdict], agrees: true })),
          },
        ],
      };
      change?.(record);
      const file = path.join(project.root, "certainty.json");
      await writeFile(file, JSON.stringify(record));
      return file;
    }

    it.each([
      ["missing", null],
      ["below the bar", (_: Certainty) => {}],
      [
        "stale",
        (record: Certainty) => {
          record.styleNoteSha256 = "f".repeat(64);
        },
      ],
      [
        "checked against a weaker bar",
        (record: Certainty) => {
          record.bar = { minHeldAside: 1, minLowerBound: 0 };
          if (record.results[0]) record.results[0].meetsBar = true;
        },
      ],
      [
        "without a result for this model",
        (record: Certainty) => {
          record.results = [];
        },
      ],
    ] as const)("stops before any session when the judge is %s", async (_, change) => {
      const { project } = await tasteProject();
      const file =
        change === null ? path.join(project.root, "absent.json") : await certainty(project, change);
      const run = await improve(
        project,
        ["--taste-judge", "ai", "--repeats", "1", "--certainty", file],
        [],
      );
      expect(run.code, run.h.stderr()).toBe(ExitCode.Incomplete);
      expect(run.json.improvement.stop.reason).toBe("judge-not-verified");
      expect(run.json.out).toBeNull();
      expect(run.sendCalls).toBe(0);
    });

    it("never lowers the certainty bar", async () => {
      const { project } = await tasteProject();
      const h = cliHarness(project);
      const code = await main(
        args(project, [
          "--taste-judge",
          "ai",
          "--certainty",
          await certainty(project),
          "--min-held-aside",
          "1",
          "--dry-run",
        ]),
        h.ctx,
      );
      expect(code).toBe(ExitCode.Usage);
      expect(h.stderr()).toMatch(/never lowers the certainty bar/);
    });

    it("refuses an AI judge without a certainty check, before anything is loaded", async () => {
      const { project } = await tasteProject();
      const h = cliHarness(project);
      const code = await main(args(project, ["--taste-judge", "ai", "--dry-run"]), h.ctx);
      expect(code).toBe(ExitCode.Usage);
      expect(h.stderr()).toMatch(/--certainty/);
      expect(h.loads()).toBe(0);
    });

    /** Two anchors and twenty held-aside examples: enough for the default bar. */
    const VERIFIED: ExamplesStore = {
      ...EXAMPLES,
      examples: [
        ...EXAMPLES.examples.slice(0, 2),
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `held-${i}`,
          task: "Reply to a missing receipt.",
          output: `HELD_EXAMPLE_OUTPUT number ${i}.`,
          verdict: i % 2 === 0 ? ("liked" as const) : ("not-me" as const),
        })),
      ],
    };

    it("promotes a candidate with a verified judge, and never shows the judge's words", async () => {
      const { project, holdout } = await tasteProject(IDS, VERIFIED);
      const seen: Seen = { prompts: [], options: [], denied: [] };
      const file = await certainty(project, undefined, VERIFIED);
      const run = await improve(
        project,
        ["--taste-judge", "ai", "--repeats", "1", "--certainty", file],
        [`${HEADER}\n`],
        seen,
      );
      expect(run.code, run.h.stderr()).toBe(ExitCode.Ok);
      expect(run.json.out).not.toBeNull();
      expect(run.json.improvement.iterations[0]?.outcome).toBe("promoted");
      // The original's taste failures reach the session only as the fixed sentence.
      expect(seen.prompts).toHaveLength(1);
      const [prompt] = seen.prompts;
      expect(prompt).toContain("The answer is not the style wanted.");
      expect(prompt).not.toContain(COPIED);
      expect(prompt).not.toContain("Compare");
      expect(prompt).not.toContain("HELD_EXAMPLE_OUTPUT");
      expect(prompt).not.toContain(promptOf(holdout[0] ?? ""));
    });

    it("stops as not verified when the judge's inputs change before the candidate is judged", async () => {
      const { project } = await tasteProject(IDS, VERIFIED);
      const file = await certainty(project, undefined, VERIFIED);
      const seen: Seen = {
        prompts: [],
        options: [],
        denied: [],
        stale: { text: JSON.stringify({ ...VERIFIED, styleNote: "Ornate." }) },
      };
      const run = await improve(
        project,
        ["--taste-judge", "ai", "--repeats", "1", "--certainty", file],
        [`${HEADER}\n`],
        seen,
      );
      expect(run.code, run.h.stderr()).toBe(ExitCode.Incomplete);
      expect(run.json.improvement.stop.reason).toBe("judge-not-verified");
      expect(run.json.out).toBeNull();
      expect(seen.prompts).toHaveLength(1);
    });
  });
});
