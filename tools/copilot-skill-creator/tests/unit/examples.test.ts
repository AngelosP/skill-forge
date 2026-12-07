import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { appendFile, type FileHandle, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  anchorChars,
  anchorsFitBudget,
  exampleSha256,
  examplesFileSha256,
  loadExamples,
  loadExamplesFile,
  styleNoteSha256,
  validateExamplesFile,
} from "../../src/evals/examples.ts";
import { MAX_EXAMPLES_BYTES } from "../../src/evals/judge-limits.ts";
import type { Example, ExamplesStore } from "../../src/schemas/examples.ts";
import { ExitCode, SkillforgeError } from "../../src/utils/errors.ts";
import { stubFsPromises } from "../support/fs-stub.ts";
import { TempDirs, tryLinkDir, tryLinkFile } from "../support/tmp.ts";

const temp = new TempDirs();
afterAll(() => temp.cleanup());

const LIKED: Example = {
  id: "delay-liked",
  task: "Explain the delay.",
  output: "We will be there by Friday.",
  verdict: "liked",
};
const NOT_ME: Example = {
  ...LIKED,
  id: "delay-stiff",
  output: "We regret to inform you that there is a delay.",
  verdict: "not-me",
  note: "Too formal.",
  source: {
    kind: "review",
    benchmarkId: "20260101-delay",
    evalId: "delay",
    arm: "with_skill",
    trial: 1,
  },
};
const STORE: ExamplesStore = {
  schemaVersion: 1,
  skillName: "plain-english",
  styleNote: "Short sentences. Everyday words.",
  examples: [LIKED, NOT_ME],
};

describe("explicit examples file loader", () => {
  it("returns the hash, raw byte length and validated store from one read of any filename", async () => {
    const root = await temp.make("explicit examples");
    const file = path.join(root, "my-input.json");
    const raw = Buffer.from(`\ufeff${JSON.stringify(STORE, null, 2)}\r\n`);
    await writeFile(file, raw);
    let opens = 0;
    const restore = stubFsPromises("open", (original) => async (...args) => {
      opens += 1;
      return original(...args);
    });
    try {
      await expect(loadExamplesFile(file, STORE.skillName)).resolves.toEqual({
        file,
        sha256: createHash("sha256").update(raw).digest("hex"),
        store: STORE,
        bytes: raw.length,
      });
      expect(opens).toBe(1);
    } finally {
      restore();
    }
  });

  it("shares name and duplicate-id validation, including existing diagnostic wording", async () => {
    const file = path.join(await temp.make(), "input.json");
    await writeFile(file, JSON.stringify({ ...STORE, examples: [LIKED, LIKED] }));
    await expect(loadExamplesFile(file, "other")).rejects.toMatchObject({
      code: "INVALID_EXAMPLES",
      details: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "EXAMPLES_SKILL_MISMATCH",
            message:
              'the examples are for skill "plain-english" but the skill folder is named "other"',
          }),
          expect.objectContaining({ code: "EXAMPLES_DUPLICATE_ID" }),
        ]),
      },
    });
  });

  it("rejects non-UTF-8 JSON without quoting private input", async () => {
    const file = path.join(await temp.make(), "input.json");
    await writeFile(file, Buffer.from([0xff, 0xfe]));
    await expect(loadExamplesFile(file, STORE.skillName)).rejects.toMatchObject({
      code: "INVALID_EXAMPLES",
      details: { diagnostics: [expect.objectContaining({ code: "EXAMPLES_INVALID_JSON" })] },
    });
  });

  it("accepts exactly 5 MiB but refuses one more byte before opening", async () => {
    const file = path.join(await temp.make(), "input.json");
    await writeFile(file, JSON.stringify(STORE).padEnd(MAX_EXAMPLES_BYTES, " "));
    expect((await loadExamplesFile(file, STORE.skillName)).bytes).toBe(MAX_EXAMPLES_BYTES);
    await appendFile(file, " ");
    let opens = 0;
    const restore = stubFsPromises("open", (original) => async (...args) => {
      opens += 1;
      return original(...args);
    });
    try {
      await expect(loadExamplesFile(file, STORE.skillName)).rejects.toMatchObject({
        code: "INVALID_EXAMPLES",
        details: { diagnostics: [expect.objectContaining({ code: "EXAMPLES_TOO_LARGE" })] },
      });
      expect(opens).toBe(0);
    } finally {
      restore();
    }
  });

  it("refuses growth beyond the limit during streaming and closes the handle", async () => {
    const file = path.join(await temp.make(), "input.json");
    await writeFile(file, JSON.stringify(STORE).padEnd(256 * 1024, " "));
    let closed = false;
    const restore = stubFsPromises("open", (original) => async (...args) => {
      const handle = (await original(...args)) as FileHandle;
      const stream = handle.createReadStream.bind(handle);
      handle.createReadStream = (options) => {
        const result = stream(options);
        result.once("data", () => appendFileSync(file, " ".repeat(MAX_EXAMPLES_BYTES)));
        return result;
      };
      const close = handle.close.bind(handle);
      handle.close = async () => {
        closed = true;
        await close();
      };
      return handle;
    });
    try {
      await expect(loadExamplesFile(file, STORE.skillName)).rejects.toMatchObject({
        code: "INVALID_EXAMPLES",
        details: { diagnostics: [expect.objectContaining({ code: "EXAMPLES_TOO_LARGE" })] },
      });
      expect(closed).toBe(true);
    } finally {
      restore();
    }
  });

  it("refuses missing files, directories and a linked ancestor", async ({ skip }) => {
    const root = await temp.make();
    for (const file of [root, path.join(root, "missing.json")]) {
      await expect(loadExamplesFile(file, STORE.skillName)).rejects.toMatchObject({
        code: "INVALID_EXAMPLES",
        details: { diagnostics: [expect.objectContaining({ code: "EXAMPLES_NOT_FILE" })] },
      });
    }
    const target = path.join(root, "target");
    await mkdir(path.join(target, "nested"), { recursive: true });
    await writeFile(path.join(target, "nested", "input.json"), JSON.stringify(STORE));
    const link = path.join(root, "link");
    if (!(await tryLinkDir(target, link))) {
      skip("cannot create a directory link here");
      return;
    }
    await expect(
      loadExamplesFile(path.join(link, "nested", "input.json"), STORE.skillName),
    ).rejects.toMatchObject({
      code: "INVALID_EXAMPLES",
      details: { diagnostics: [expect.objectContaining({ code: "EXAMPLES_LINKED" })] },
    });
  });
});

const fileOf = (skill: string) => path.join(skill, "evals", "examples.json");

async function makeSkill(): Promise<string> {
  const skill = path.join(await temp.make("examples"), STORE.skillName);
  await mkdir(path.dirname(fileOf(skill)), { recursive: true });
  return skill;
}

async function writeStore(skill: string, value: unknown): Promise<void> {
  await writeFile(fileOf(skill), JSON.stringify(value));
}

describe("examples store", () => {
  it("loads a valid store and hashes its original bytes, including the BOM and formatting", async () => {
    const skill = await makeSkill();
    const bytes = Buffer.from(`\ufeff${JSON.stringify(STORE, null, 2)}\r\n`);
    await writeFile(fileOf(skill), bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");

    expect(examplesFileSha256(bytes)).toBe(sha256);
    await expect(loadExamples(skill)).resolves.toEqual({
      file: fileOf(skill),
      sha256,
      store: STORE,
    });
  });

  it("distinguishes the absent optional store from a store required by the caller", async () => {
    const skill = await makeSkill();
    await expect(validateExamplesFile(skill)).resolves.toBeNull();
    await expect(loadExamples(skill)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it.each(["{", ""])("reports invalid JSON without schema errors for %j", async (raw) => {
    const skill = await makeSkill();
    await writeFile(fileOf(skill), raw);

    const result = await validateExamplesFile(skill);
    expect(result).toMatchObject({ ok: false, loaded: null });
    expect(result?.diagnostics).toMatchObject([
      { severity: "error", code: "EXAMPLES_INVALID_JSON", file: "evals/examples.json" },
    ]);
  });

  it("rejects unknown keys and names each invalid field with an array index", async () => {
    const skill = await makeSkill();
    await writeStore(skill, {
      ...STORE,
      schemaVersion: 2,
      skillName: "plain--english",
      styleNote: "  ",
      examples: [
        { ...LIKED, id: "com1", task: "\n", output: " ", verdict: "rejected", extra: true },
        { ...NOT_ME, source: { ...NOT_ME.source, invented: true } },
      ],
      extra: true,
    });

    const result = await validateExamplesFile(skill);
    const fields = [
      "schemaVersion",
      "skillName",
      "styleNote",
      "examples[0].id",
      "examples[0].task",
      "examples[0].output",
      "examples[0].verdict",
      "examples[0]",
      "examples[1].source",
      "the examples store",
    ];
    expect(result?.diagnostics).toHaveLength(fields.length);
    expect(result?.diagnostics).toEqual(
      expect.arrayContaining(
        fields.map((field) =>
          expect.objectContaining({
            severity: "error",
            code: "EXAMPLES_SCHEMA",
            file: "evals/examples.json",
            message: expect.stringContaining(`${field}:`),
          }),
        ),
      ),
    );
  });

  it.each(["../../etc", "nul", "a".repeat(129)])(
    "rejects an unsafe source benchmark id: %s",
    async (benchmarkId) => {
      const skill = await makeSkill();
      await writeStore(skill, {
        ...STORE,
        examples: [LIKED, { ...NOT_ME, source: { ...NOT_ME.source, benchmarkId } }],
      });

      const result = await validateExamplesFile(skill);
      expect(result?.diagnostics).toMatchObject([
        {
          severity: "error",
          code: "EXAMPLES_SCHEMA",
          message:
            "examples[1].source.benchmarkId: must be a safe benchmark id (1-128 letters, digits, '.', '_' or '-')",
        },
      ]);
    },
  );

  it("accepts the field and count limits and reports each exceeded limit in readable terms", async () => {
    const skill = await makeSkill();
    const edge = {
      ...LIKED,
      task: "t".repeat(4000),
      output: "\u{1f331}".repeat(5000),
      note: "n".repeat(1000),
    };
    const styleNote = "s".repeat(2000);
    const rest = Array.from({ length: 298 }, (_, i) => ({
      ...LIKED,
      id: `liked-${i}`,
      output: `Output ${i}`,
    }));
    await writeStore(skill, { ...STORE, styleNote, examples: [edge, NOT_ME, ...rest] });
    await expect(validateExamplesFile(skill)).resolves.toMatchObject({ ok: true, diagnostics: [] });

    await writeStore(skill, {
      ...STORE,
      styleNote: `${styleNote}s`,
      examples: [
        { ...edge, task: `${edge.task}t`, output: `${edge.output}o`, note: `${edge.note}n` },
        NOT_ME,
        ...rest,
      ],
    });
    const result = await validateExamplesFile(skill);
    expect(result?.ok).toBe(false);
    expect(result?.diagnostics.map((d) => d.message).sort()).toEqual([
      "examples[0].note: must be at most 1,000 characters",
      "examples[0].output: must be at most 10,000 characters",
      "examples[0].task: must be at most 4,000 characters",
      "styleNote: must be at most 2,000 characters",
    ]);

    await writeStore(skill, { ...STORE, examples: [edge, NOT_ME, ...rest, LIKED] });
    await expect(validateExamplesFile(skill)).resolves.toMatchObject({
      ok: false,
      diagnostics: [
        { code: "EXAMPLES_SCHEMA", message: "examples: must contain at most 300 examples" },
      ],
    });
  });

  it("rejects duplicate ids and a different skill name, but only warns on duplicate output", async () => {
    const skill = await makeSkill();
    await writeStore(skill, {
      ...STORE,
      skillName: "another-skill",
      examples: [LIKED, { ...NOT_ME, id: LIKED.id, output: LIKED.output }],
    });

    const result = await validateExamplesFile(skill);
    expect(result?.diagnostics).toMatchObject([
      { severity: "error", code: "EXAMPLES_SKILL_MISMATCH" },
      { severity: "error", code: "EXAMPLES_DUPLICATE_ID" },
      { severity: "warning", code: "EXAMPLES_DUPLICATE_OUTPUT" },
    ]);
    const error: unknown = await loadExamples(skill).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(SkillforgeError);
    expect(error).toMatchObject({
      code: "INVALID_EXAMPLES",
      exitCode: ExitCode.Invalid,
      message: expect.stringMatching(
        /\[EXAMPLES_SKILL_MISMATCH\].*\n {2}- \[EXAMPLES_DUPLICATE_ID\]/,
      ),
    });
    expect((error as Error).message).not.toContain("EXAMPLES_DUPLICATE_OUTPUT");
  });

  it.each([
    { examples: [], code: "EXAMPLES_EMPTY" },
    { examples: [LIKED], code: "EXAMPLES_ONE_SIDED" },
  ])("allows a store with the $code warning", async ({ examples, code }) => {
    const skill = await makeSkill();
    await writeStore(skill, { ...STORE, examples });

    const result = await validateExamplesFile(skill);
    expect(result).toMatchObject({ ok: true, loaded: { store: { examples } } });
    expect(result?.diagnostics).toMatchObject([{ severity: "warning", code }]);
  });

  it("caps the store at 5 MiB of bytes, not characters", async () => {
    const skill = await makeSkill();
    const raw = Buffer.from(JSON.stringify({ ...STORE, styleNote: "Caf\u00e9" }));
    await writeFile(
      fileOf(skill),
      Buffer.concat([raw, Buffer.alloc(5 * 1024 * 1024 - raw.length, 0x20)]),
    );
    await expect(validateExamplesFile(skill)).resolves.toMatchObject({ ok: true });

    await appendFile(fileOf(skill), " ");
    const result = await validateExamplesFile(skill);
    expect(result).toMatchObject({ ok: false, sha256: null });
    expect(result?.diagnostics).toMatchObject([{ severity: "error", code: "EXAMPLES_TOO_LARGE" }]);
  });

  it("rejects a directory at the store path", async () => {
    const skill = await makeSkill();
    await mkdir(fileOf(skill));

    const result = await validateExamplesFile(skill);
    expect(result?.diagnostics).toMatchObject([{ severity: "error", code: "EXAMPLES_NOT_FILE" }]);
  });

  it("refuses a linked evals directory", async ({ skip }) => {
    const root = await temp.make("linked evals");
    const skill = path.join(root, STORE.skillName);
    const outside = path.join(root, "outside");
    await mkdir(skill);
    await mkdir(outside);
    await writeFile(path.join(outside, "examples.json"), JSON.stringify(STORE));
    if (!(await tryLinkDir(outside, path.dirname(fileOf(skill)))))
      skip("cannot create a directory link here");

    const result = await validateExamplesFile(skill);
    expect(result).toMatchObject({ ok: false, sha256: null });
    expect(result?.diagnostics).toMatchObject([{ severity: "error", code: "EXAMPLES_LINKED" }]);
  });

  it("treats a linked evals directory without a store as absent", async ({ skip }) => {
    const root = await temp.make("linked evals");
    const skill = path.join(root, STORE.skillName);
    const outside = path.join(root, "outside");
    await mkdir(skill);
    await mkdir(outside);
    await writeFile(path.join(outside, "evals.json"), "{}");
    if (!(await tryLinkDir(outside, path.dirname(fileOf(skill)))))
      skip("cannot create a directory link here");

    await expect(validateExamplesFile(skill)).resolves.toBeNull();
  });

  it("refuses a linked store even if the target remains inside the skill", async ({ skip }) => {
    const skill = await makeSkill();
    const target = path.join(skill, "example-copy.json");
    await writeFile(target, JSON.stringify(STORE));
    if (!(await tryLinkFile(target, fileOf(skill)))) skip("cannot create a file link here");

    const result = await validateExamplesFile(skill);
    expect(result).toMatchObject({ ok: false, sha256: null });
    expect(result?.diagnostics).toMatchObject([{ severity: "error", code: "EXAMPLES_LINKED" }]);
  });
});

describe("examples digests and budget", () => {
  it("hashes task, output, verdict and note but ignores id and provenance", () => {
    const sha256 = createHash("sha256")
      .update('["Explain the delay.","We will be there by Friday.","liked",null]')
      .digest("hex");
    expect(exampleSha256(LIKED)).toBe(sha256);
    expect(exampleSha256({ ...LIKED, id: "renamed", source: NOT_ME.source })).toBe(sha256);
    expect(exampleSha256({ ...LIKED, verdict: "not-me" })).not.toBe(sha256);
    expect(exampleSha256({ ...LIKED, note: "" })).not.toBe(sha256);
  });

  it("hashes the exact style note, returning null when it is absent", () => {
    const styleNote = " Caf\u00e9. \n";
    expect(styleNoteSha256({ ...STORE, styleNote })).toBe(
      createHash("sha256").update(styleNote).digest("hex"),
    );
    expect(styleNoteSha256({ ...STORE, styleNote: undefined })).toBeNull();
  });

  it("budgets anchor text and the style note in UTF-16 units", () => {
    const anchor = {
      task: "t".repeat(4000),
      output: "\u{1f331}".repeat(3500),
      note: "n".repeat(1000),
    };
    const anchors = [anchor, anchor, anchor, anchor];
    const styleNote = "s".repeat(2000);
    expect(anchorChars(anchors, styleNote)).toBe(50_000);
    expect(anchorsFitBudget(anchors, styleNote)).toBe(true);
    expect(
      anchorsFitBudget(
        [{ ...anchor, output: `${anchor.output}o` }, ...anchors.slice(1)],
        styleNote,
      ),
    ).toBe(false);
  });
});
