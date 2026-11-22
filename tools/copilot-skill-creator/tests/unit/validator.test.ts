import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSkill, snapshotSkill } from "../../src/skills/repository.ts";
import {
  extractResourceRefs,
  isToolSidePath,
  validateSkillDir,
  validateSkillsRoot,
} from "../../src/skills/validator.ts";
import { samePath } from "../../src/utils/paths.ts";
import { TempDirs, tryLinkDir, writeTree } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

const DESC =
  "Use when the user asks for demo reports built from a CSV export. Produces a demo file.";

function skillMd(fields: Record<string, string>, body = "# Demo\n\nDo the demo.\n"): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

/** Creates `<root>/<name>/SKILL.md` plus extra files and returns the skill directory. */
async function makeSkill(
  name: string,
  fields: Record<string, string> = { name, description: DESC },
  body?: string,
  extra: Record<string, string> = {},
): Promise<string> {
  const root = await temp.make("skill");
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "SKILL.md"), skillMd(fields, body));
  await writeTree(dir, extra);
  return dir;
}

async function codesFor(dir: string): Promise<string[]> {
  return (await validateSkillDir(dir)).diagnostics.map((d) => d.code);
}

describe("validateSkillDir: a valid skill", () => {
  it("passes with no errors and returns the skill identity", async () => {
    const dir = await makeSkill("demo-skill");
    const report = await validateSkillDir(dir);
    expect(report.ok).toBe(true);
    expect(report.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(report.skill).toEqual({ name: "demo-skill", description: DESC });
    expect(report.stats.files).toBe(1);
  });

  it("validates the repository's example skill without errors", async () => {
    const example = path.resolve(
      import.meta.dirname,
      "../../examples/stock-level-report/skills/stock-level-report",
    );
    const report = await validateSkillDir(example);
    expect(report.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe("validateSkillDir: name rules", () => {
  it("requires the name to match the folder", async () => {
    const dir = await makeSkill("folder-name", { name: "other-name", description: DESC });
    const report = await validateSkillDir(dir);
    expect(report.ok).toBe(false);
    expect(report.diagnostics.map((d) => d.code)).toContain("NAME_DIR_MISMATCH");
  });

  it.each(["Upper", "under_score", "double--hyphen", "-leading", "trailing-", "has space", "ünï"])(
    "rejects the invalid name %j",
    async (name) => {
      const dir = await makeSkill("placeholder", { name: JSON.stringify(name), description: DESC });
      expect(await codesFor(dir)).toContain("NAME_INVALID");
    },
  );

  it.each(["nul", "con", "aux", "prn", "com1", "lpt1"])(
    "rejects %j, which Windows reserves as a device name, and says why",
    async (name) => {
      const dir = await makeSkill("placeholder", { name, description: DESC });
      const report = await validateSkillDir(dir);
      expect(report.ok).toBe(false);
      const invalid = report.diagnostics.find((d) => d.code === "NAME_INVALID");
      expect(invalid?.message).toContain(`"${name}" is a reserved Windows device name`);
      expect(invalid?.hint).toContain(`"${name}-helper"`);
    },
  );

  it.each(["nul-report", "console", "com10", "a-con"])(
    "accepts %j, which only looks like a device name",
    async (name) => {
      const dir = await makeSkill(name);
      const report = await validateSkillDir(dir);
      expect(report.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      expect(report.ok).toBe(true);
    },
  );

  it("rejects a name longer than 64 characters", async () => {
    const long = "a".repeat(65);
    const dir = await makeSkill(long, { name: long, description: DESC });
    expect(await codesFor(dir)).toContain("NAME_INVALID");
  });

  it("accepts a 64-character name", async () => {
    const ok = "a".repeat(64);
    const dir = await makeSkill(ok, { name: ok, description: DESC });
    expect((await validateSkillDir(dir)).ok).toBe(true);
  });

  it("requires name and description", async () => {
    const noName = await makeSkill("demo", { description: DESC });
    expect(await codesFor(noName)).toContain("NAME_MISSING");
    const noDescription = await makeSkill("demo", { name: "demo" });
    expect(await codesFor(noDescription)).toContain("DESCRIPTION_MISSING");
  });

  it("rejects non-string values rather than coercing them", async () => {
    const numeric = await makeSkill("demo", { name: "demo", description: "123456789012345678" });
    const report = await validateSkillDir(numeric);
    expect(report.ok).toBe(false);
    expect(report.diagnostics.map((d) => d.code)).toContain("FIELD_TYPE");

    const quoted = await makeSkill("demo", { name: "demo", description: '"123456789012345678"' });
    expect((await validateSkillDir(quoted)).ok).toBe(true);
  });
});

describe("validateSkillDir: description rules", () => {
  it("rejects a description over 1024 characters", async () => {
    const dir = await makeSkill("demo", { name: "demo", description: "x".repeat(1025) });
    expect(await codesFor(dir)).toContain("DESCRIPTION_TOO_LONG");
  });

  it("accepts exactly 1024 characters", async () => {
    const dir = await makeSkill("demo", { name: "demo", description: "x".repeat(1024) });
    expect((await codesFor(dir)).includes("DESCRIPTION_TOO_LONG")).toBe(false);
  });

  it("warns about a very short description", async () => {
    const dir = await makeSkill("demo", { name: "demo", description: "Demo." });
    const report = await validateSkillDir(dir);
    expect(report.ok).toBe(true);
    expect(report.diagnostics.map((d) => d.code)).toContain("DESCRIPTION_SHORT");
  });

  it("warns about a multi-line description scalar and reports its line", async () => {
    const root = await temp.make("skill");
    const dir = path.join(root, "demo");
    await mkdir(dir);
    await writeFile(
      path.join(dir, "SKILL.md"),
      `---\nname: demo\ndescription: >-\n  ${DESC}\n---\nBody\n`,
    );
    const warning = (await validateSkillDir(dir)).diagnostics.find(
      (d) => d.code === "DESCRIPTION_MULTILINE",
    );
    expect(warning?.severity).toBe("warning");
    expect(warning?.line).toBe(3);
  });

  it("turns the unquoted-colon trap into a clear, located error", async () => {
    const root = await temp.make("skill");
    const dir = path.join(root, "demo");
    await mkdir(dir);
    await writeFile(
      path.join(dir, "SKILL.md"),
      "---\nname: demo\ndescription: Use when: the user wants a report\n---\nBody\n",
    );
    const report = await validateSkillDir(dir);
    expect(report.ok).toBe(false);
    const error = report.diagnostics.find((d) => d.severity === "error");
    expect(error?.code).toBe("FRONTMATTER_YAML");
    expect(error?.line).toBe(3);
    expect(error?.hint).toBeTruthy();
  });
});

describe("validateSkillDir: runtime-affecting fields", () => {
  it("warns about unknown fields with their line number", async () => {
    const dir = await makeSkill("demo", { name: "demo", description: DESC, version: "1.0" });
    const warning = (await validateSkillDir(dir)).diagnostics.find(
      (d) => d.code === "FIELD_UNKNOWN",
    );
    expect(warning?.message).toContain("version");
    expect(warning?.line).toBe(4);
  });

  it("does not flag the fields the spec and runtime define", async () => {
    const dir = await makeSkill("demo", {
      name: "demo",
      description: DESC,
      license: "MIT",
      compatibility: "any",
      "argument-hint": "[file]",
      "user-invocable": "true",
    });
    expect(await codesFor(dir)).not.toContain("FIELD_UNKNOWN");
  });

  it("warns that allowed-tools gives a skillforge run no extra access", async () => {
    const dir = await makeSkill("demo", {
      name: "demo",
      description: DESC,
      "allowed-tools": "view grep",
    });
    const warning = (await validateSkillDir(dir)).diagnostics.find(
      (d) => d.code === "ALLOWED_TOOLS_NOT_GRANTED",
    );
    expect(warning?.severity).toBe("warning");
  });

  it("warns that disable-model-invocation makes auto-activation impossible", async () => {
    const dir = await makeSkill("demo", {
      name: "demo",
      description: DESC,
      "disable-model-invocation": "true",
    });
    expect(await codesFor(dir)).toContain("MODEL_INVOCATION_DISABLED");
  });
});

describe("validateSkillDir: structure and files", () => {
  it("reports a missing directory and a missing SKILL.md", async () => {
    const root = await temp.make("skill");
    expect((await validateSkillDir(path.join(root, "nope"))).diagnostics[0]?.code).toBe(
      "SKILL_DIR_MISSING",
    );
    const empty = path.join(root, "empty");
    await mkdir(empty);
    expect((await validateSkillDir(empty)).diagnostics[0]?.code).toBe("SKILL_MD_MISSING");
  });

  it("insists on the exact file name SKILL.md", async () => {
    const root = await temp.make("skill");
    const dir = path.join(root, "demo");
    await mkdir(dir);
    await writeFile(path.join(dir, "skill.md"), skillMd({ name: "demo", description: DESC }));
    expect((await validateSkillDir(dir)).diagnostics[0]?.code).toBe("SKILL_MD_CASE");
  });

  it("rejects invalid UTF-8", async () => {
    const root = await temp.make("skill");
    const dir = path.join(root, "demo");
    await mkdir(dir);
    await writeFile(
      path.join(dir, "SKILL.md"),
      Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe, 0x0a]),
    );
    expect((await validateSkillDir(dir)).diagnostics[0]?.code).toBe("ENCODING_INVALID");
  });

  it("refuses a skill that contains a link", async () => {
    const dir = await makeSkill("demo");
    const outside = await temp.make("outside");
    await writeTree(outside, { "secret.md": "nope" });
    expect(await tryLinkDir(outside, path.join(dir, "linked"))).toBe(true);
    const report = await validateSkillDir(dir);
    expect(report.ok).toBe(false);
    expect(report.diagnostics[0]?.code).toBe("LINK_REFUSED");
  });

  it("warns about an empty body and an over-long body", async () => {
    const empty = await makeSkill("demo", undefined, "\n");
    expect(await codesFor(empty)).toContain("BODY_EMPTY");
    const long = await makeSkill("demo", undefined, `${"line\n".repeat(600)}`);
    expect(await codesFor(long)).toContain("BODY_LONG");
  });

  it("warns about bundled executables and notes bundled scripts", async () => {
    const dir = await makeSkill("demo", undefined, undefined, {
      "scripts/run.ps1": "Write-Host hi",
      "scripts/tool.py": "print(1)",
      "bin/helper.exe": "MZ",
    });
    const report = await validateSkillDir(dir);
    expect(report.ok).toBe(true);
    const risky = report.diagnostics.filter((d) => d.code === "EXECUTABLE_BUNDLED");
    expect(risky.map((d) => d.file).sort()).toEqual(["bin/helper.exe", "scripts/run.ps1"]);
    expect(report.stats.scriptFiles).toBe(3);
  });

  it("notes bundled scripts without warning when no executable host files exist", async () => {
    const dir = await makeSkill("demo", undefined, undefined, { "scripts/tool.py": "print(1)" });
    const report = await validateSkillDir(dir);
    expect(report.diagnostics.map((d) => d.code)).toContain("SCRIPTS_BUNDLED");
    expect(report.diagnostics.map((d) => d.code)).not.toContain("EXECUTABLE_BUNDLED");
  });
});

describe("resource references", () => {
  it("extracts firm markdown links and soft path mentions, ignoring URLs and anchors", () => {
    const body = [
      "See [the guide](references/guide.md) and [site](https://example.com/scripts/x.sh).",
      "Run `scripts/check.py` then read ./assets/logo.png, and [top](#top).",
      "Output goes to stock-report.json.",
    ].join("\n");
    const refs = extractResourceRefs(body);
    expect(refs).toContainEqual({ target: "references/guide.md", firm: true });
    expect(refs).toContainEqual({ target: "scripts/check.py", firm: false });
    expect(refs).toContainEqual({ target: "assets/logo.png", firm: false });
    expect(refs.find((r) => r.target.includes("example.com"))).toBeUndefined();
    expect(refs.find((r) => r.target.includes("stock-report"))).toBeUndefined();
    expect(refs).toHaveLength(3);
  });

  it("strips trailing punctuation and fragments", () => {
    const refs = extractResourceRefs("Read references/a.md. Also [x](references/b.md#intro).");
    expect(refs.map((r) => r.target).sort()).toEqual(["references/a.md", "references/b.md"]);
  });

  it("passes when linked resources exist", async () => {
    const dir = await makeSkill("demo", undefined, "See [guide](references/guide.md).\n", {
      "references/guide.md": "# Guide",
    });
    const report = await validateSkillDir(dir);
    expect(report.diagnostics.map((d) => d.code)).not.toContain("RESOURCE_MISSING");
  });

  it("errors on a missing firm link but only warns on a missing soft mention", async () => {
    const firm = await makeSkill("demo", undefined, "See [guide](references/missing.md).\n");
    const firmReport = await validateSkillDir(firm);
    expect(firmReport.ok).toBe(false);
    expect(firmReport.diagnostics.find((d) => d.code === "RESOURCE_MISSING")?.severity).toBe(
      "error",
    );

    const soft = await makeSkill("demo", undefined, "Write results to `assets/out.json`.\n");
    const softReport = await validateSkillDir(soft);
    expect(softReport.ok).toBe(true);
    expect(softReport.diagnostics.find((d) => d.code === "RESOURCE_MISSING")?.severity).toBe(
      "warning",
    );
  });

  it("errors on links that try to leave the skill folder", async () => {
    const dir = await makeSkill(
      "demo",
      undefined,
      "See [x](../other/secret.md) and [y](references/../../z.md).\n",
    );
    const report = await validateSkillDir(dir);
    expect(report.ok).toBe(false);
    expect(
      report.diagnostics.filter((d) => d.code === "RESOURCE_UNSAFE").length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("errors on links to an absolute local path, which break once the skill is installed elsewhere", async () => {
    const absolute = [
      "C:\\Users\\someone\\work\\references\\guide.md",
      "D:/work/references/notes.md",
      "file:///C:/work/references/more.md",
    ];
    const body = [
      `See [guide](${absolute[0]}), [notes](${absolute[1]}) and [more](${absolute[2]}).`,
      "Questions go to [the team](mailto:team@example.com); see [site](https://example.com).",
    ].join("\n");
    const dir = await makeSkill("demo", undefined, `${body}\n`, {
      "references/guide.md": "# Guide",
      "references/notes.md": "# Notes",
      "references/more.md": "# More",
    });
    const report = await validateSkillDir(dir);
    const unsafe = report.diagnostics.filter((d) => d.code === "RESOURCE_UNSAFE");
    expect(report.ok).toBe(false);
    for (const target of absolute) {
      expect(
        unsafe.some((d) => d.severity === "error" && d.message.includes(target)),
        `an error naming ${target}`,
      ).toBe(true);
    }
    expect(unsafe).toHaveLength(absolute.length);
  });

  it("reads every CommonMark link destination form as one firm link", () => {
    const body = [
      "See [a](<references/my guide.md>) and [b](references/b.md 'Guide').",
      "See [c](references/c.md (Guide)), [d](references/d(1).md) and [e](references/my%20notes.md).",
      "See [f] and [g].",
      "",
      "[f]: references/f.md",
      '[g]: <references/g g.md> "Title"',
    ].join("\n");
    const refs = extractResourceRefs(body);
    expect(refs.map((r) => r.target).sort()).toEqual([
      "references/b.md",
      "references/c.md",
      "references/d(1).md",
      "references/f.md",
      "references/g g.md",
      "references/my guide.md",
      "references/my notes.md",
    ]);
    expect(refs.every((r) => r.firm)).toBe(true);
  });

  it("checks links whose destination has spaces or encoded characters", async () => {
    const present = await makeSkill(
      "demo",
      undefined,
      "See [a](<references/my guide.md>), [b](references/a(1).md) and [c](references/my%20notes.md).\n",
      {
        "references/my guide.md": "# Guide",
        "references/a(1).md": "# A",
        "references/my notes.md": "# Notes",
      },
    );
    const presentReport = await validateSkillDir(present);
    expect(presentReport.diagnostics.map((d) => d.code)).not.toContain("RESOURCE_MISSING");
    expect(presentReport.ok).toBe(true);

    const missing = await makeSkill("demo", undefined, "See [a](references/gone.md 'Guide').\n");
    const missingReport = await validateSkillDir(missing);
    expect(missingReport.ok).toBe(false);
    expect(missingReport.diagnostics.find((d) => d.code === "RESOURCE_MISSING")?.severity).toBe(
      "error",
    );

    const unsafeTargets = ["C:\\Users\\John Smith\\guide.md", "../outside dir/secret.md"];
    const unsafe = await makeSkill(
      "demo",
      undefined,
      `See [a](<${unsafeTargets[0]}>), [b](<${unsafeTargets[1]}>) and [c](%2e%2e/secret.md).\n`,
    );
    const unsafeReport = await validateSkillDir(unsafe);
    const errors = unsafeReport.diagnostics.filter(
      (d) => d.code === "RESOURCE_UNSAFE" && d.severity === "error",
    );
    expect(unsafeReport.ok).toBe(false);
    for (const target of unsafeTargets) {
      expect(
        errors.some((d) => d.message.includes(target)),
        `an error naming ${target}`,
      ).toBe(true);
    }
    expect(errors).toHaveLength(3);
  });

  it("reports SKILL.md resource error lines", async () => {
    const body = [
      "# Demo",
      "",
      "[c](references/my%20notes.md)",
      "",
      "[d](%2e%2e/secret.md)",
      "[guide](<references/my guide.md>)",
      "",
    ].join("\n");
    const dir = await makeSkill("demo", undefined, body);
    const { diagnostics } = await validateSkillDir(dir);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "RESOURCE_MISSING", severity: "error", line: 7 }),
        expect.objectContaining({ code: "RESOURCE_UNSAFE", severity: "error", line: 9 }),
        expect.objectContaining({ code: "RESOURCE_MISSING", severity: "error", line: 10 }),
      ]),
    );
  });

  it("requires an opening bracket in the same paragraph", () => {
    const body = "[stray\n\nf(x](references/y.md)\n\n[a [b] c](references/x.md)";
    const firm = extractResourceRefs(body).filter((r) => r.firm);
    expect(firm.map((r) => r.target)).toEqual(["references/x.md"]);
  });

  it("respects reference definition boundaries and continuations", async () => {
    const body = [
      "Some text",
      "[TODO]: fix",
      "",
      "```",
      "[ignored]: fenced.md",
      "```",
      "",
      "More text",
      "",
      "[ok]: references/defined.md",
      "",
      "[r]:",
      "  ../x.md",
      "",
    ].join("\n");
    const firm = extractResourceRefs(body).filter((r) => r.firm);
    expect.soft(firm.map((r) => r.target).sort()).toEqual(["../x.md", "references/defined.md"]);

    const dir = await makeSkill("demo", undefined, body);
    const { diagnostics } = await validateSkillDir(dir);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: "RESOURCE_UNSAFE", severity: "error" }),
    );
  });

  it("rejects inline destinations crossing blank lines", () => {
    const refs = extractResourceRefs("[a](\n\nreferences/x.md)");
    expect(refs.filter((r) => r.firm)).toEqual([]);
  });

  it("rejects network-share destinations", async () => {
    for (const link of [
      "[x](//host/share/x.md)",
      "[y](<//host/share/y.md>)",
      "[r]: //host/share/r.md",
    ]) {
      const dir = await makeSkill("demo", undefined, `${link}\n`);
      const { diagnostics } = await validateSkillDir(dir);
      expect
        .soft(diagnostics, link)
        .toContainEqual(expect.objectContaining({ code: "RESOURCE_UNSAFE", severity: "error" }));
    }
  });

  it("rejects file autolinks but ignores web and mail", async () => {
    expect(extractResourceRefs("<https://example.com/x> <mailto:a@b.c>")).toEqual([]);

    const dir = await makeSkill("demo", undefined, "<file:///C:/x.md>\n");
    const { diagnostics } = await validateSkillDir(dir);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "RESOURCE_UNSAFE",
        severity: "error",
        message: expect.stringContaining("file:///C:/x.md"),
      }),
    );
  });

  it("preserves malformed percent escapes", async () => {
    const body = "[x](references/a%ff.md) [y](references/b%zz.md)\n";
    const firm = extractResourceRefs(body).filter((r) => r.firm);
    expect
      .soft(firm.map((r) => r.target).sort())
      .toEqual(["references/a%ff.md", "references/b%zz.md"]);

    const dir = await makeSkill("demo", undefined, body);
    const { diagnostics } = await validateSkillDir(dir);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: "RESOURCE_MISSING", severity: "error" }),
    );
  });

  it("rejects parent paths and encoded separators", async () => {
    const body = "[a](..) [b](references%2f..%2f..%2fs.md) [c](..%5cs.md) [d](%2fetc%2fpasswd)\n";
    const dir = await makeSkill("demo", undefined, body);
    const { diagnostics } = await validateSkillDir(dir);
    const unsafe = diagnostics.filter((d) => d.code === "RESOURCE_UNSAFE");
    expect(
      unsafe.map((d) => d.severity),
      diagnostics.map((d) => d.message).join("\n"),
    ).toEqual(["error", "error", "error", "error"]);
  });

  it("handles escaped brackets and code spans in link text", async () => {
    const body = ["[a\\]](../esc.md)", "[b `]`](../code.md)", "\\[c](references/x.md)", ""].join(
      "\n\n",
    );
    const targets = ["../code.md", "../esc.md"];
    const firm = extractResourceRefs(body).filter((r) => r.firm);
    expect.soft(firm.map((r) => r.target).sort()).toEqual(targets);

    const dir = await makeSkill("demo", undefined, body);
    const { diagnostics } = await validateSkillDir(dir);
    for (const target of targets) {
      expect.soft(diagnostics, `an unsafe error naming ${target}`).toContainEqual(
        expect.objectContaining({
          code: "RESOURCE_UNSAFE",
          severity: "error",
          message: expect.stringContaining(target),
        }),
      );
    }
  });
});

describe("the evals/ folder is not part of the skill", () => {
  it("describes only what the model is offered", async () => {
    const plain = await validateSkillDir(
      await makeSkill("demo", undefined, undefined, { "references/a.md": "A" }),
    );
    const withEvals = await validateSkillDir(
      await makeSkill("demo", undefined, undefined, {
        "references/a.md": "A",
        "evals/evals.json": "{}",
        "evals/fixtures/run.sh": "echo hi",
        "evals/fixtures/helper.exe": "MZ",
      }),
    );
    expect(withEvals.stats).toEqual(plain.stats);
    expect(withEvals.diagnostics).toEqual(plain.diagnostics);
  });

  it("does not count an oversized evals/ folder against the skill's size limit", async () => {
    const dir = await makeSkill("demo", undefined, undefined, {
      "evals/fixtures/big.csv": "x".repeat(21 * 1024 * 1024),
    });
    const report = await validateSkillDir(dir);
    expect(report.diagnostics.map((d) => d.code)).not.toContain("TREE_LARGE");
    expect(report.stats.files).toBe(1);
  });

  it("neither follows nor refuses a link inside evals/", async () => {
    const dir = await makeSkill("demo");
    const outside = await temp.make("outside");
    await writeTree(outside, { "secret.md": "nope" });
    await mkdir(path.join(dir, "evals"));
    expect(await tryLinkDir(outside, path.join(dir, "evals", "linked"))).toBe(true);
    expect((await validateSkillDir(dir)).ok).toBe(true);
    expect((await loadSkill(dir)).files.map((f) => f.relativePath)).toEqual(["SKILL.md"]);
  });

  it("keeps the skill's identity when only evals/ changes", async () => {
    const dir = await makeSkill("demo", undefined, undefined, { "evals/evals.json": "{}" });
    const before = await loadSkill(dir);
    await writeFile(path.join(dir, "evals", "evals.json"), '{"changed":true}');
    const after = await loadSkill(dir);
    expect(before.files.map((f) => f.relativePath)).toEqual(["SKILL.md"]);
    expect(after.treeSha256).toBe(before.treeSha256);
  });

  it("says why a reference into evals/ does not resolve", async () => {
    const dir = await makeSkill("demo", undefined, "See [data](evals/fixtures/data.csv).\n", {
      "evals/fixtures/data.csv": "a,b\n",
    });
    const report = await validateSkillDir(dir);
    const missing = report.diagnostics.find((d) => d.code === "RESOURCE_MISSING");
    expect(report.ok).toBe(false);
    expect(missing?.hint).toContain("never offered");
  });
});

describe("name collisions", () => {
  it("warns when an installed skill already uses the name", async () => {
    const dir = await makeSkill("demo");
    const installed = await temp.make("installed");
    await mkdir(path.join(installed, "different-folder"));
    await writeFile(
      path.join(installed, "different-folder", "SKILL.md"),
      skillMd({ name: "demo", description: DESC }),
    );
    const report = await validateSkillDir(dir, { collisionRoots: [installed] });
    expect(report.diagnostics.map((d) => d.code)).toContain("NAME_COLLISION");
    expect(report.ok).toBe(true);
  });

  it("does not collide a skill with itself", async () => {
    const dir = await makeSkill("demo");
    const report = await validateSkillDir(dir, { collisionRoots: [path.dirname(dir)] });
    expect(report.diagnostics.map((d) => d.code)).not.toContain("NAME_COLLISION");
  });
});

describe("validateSkillsRoot", () => {
  it("validates each folder and reports a name declared twice", async () => {
    const root = await temp.make("skills");
    for (const folder of ["one", "two"]) {
      await mkdir(path.join(root, folder));
      await writeFile(
        path.join(root, folder, "SKILL.md"),
        skillMd({ name: "same", description: DESC }),
      );
    }
    const result = await validateSkillsRoot(root);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["NAME_DUPLICATE"]);
    expect(result.reports).toHaveLength(2);
  });

  it("passes for a clean root", async () => {
    const root = await temp.make("skills");
    for (const folder of ["alpha", "beta"]) {
      await mkdir(path.join(root, folder));
      await writeFile(
        path.join(root, folder, "SKILL.md"),
        skillMd({ name: folder, description: DESC }),
      );
    }
    const result = await validateSkillsRoot(root);
    expect(result.ok).toBe(true);
    expect(result.reports.map((r) => r.skill?.name)).toEqual(["alpha", "beta"]);
  });
});

describe("loadSkill / snapshotSkill", () => {
  it("returns a canonical identity with stable hashes", async () => {
    const dir = await makeSkill("demo", undefined, undefined, { "references/a.md": "A" });
    const skill = await loadSkill(dir);
    expect(skill.name).toBe("demo");
    expect(samePath(skill.skillMdPath, path.join(dir, "SKILL.md"))).toBe(true);
    expect(skill.skillMdSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(skill.files.map((f) => f.relativePath)).toEqual(["SKILL.md", "references/a.md"]);
    expect((await loadSkill(dir)).treeSha256).toBe(skill.treeSha256);
  });

  it("gives a new hash after an edit", async () => {
    const dir = await makeSkill("demo");
    const before = await loadSkill(dir);
    await writeFile(
      path.join(dir, "SKILL.md"),
      skillMd({ name: "demo", description: `${DESC} More.` }),
    );
    const after = await loadSkill(dir);
    expect(after.skillMdSha256).not.toBe(before.skillMdSha256);
    expect(after.treeSha256).not.toBe(before.treeSha256);
  });

  it("refuses to load an invalid skill and carries the diagnostics", async () => {
    const dir = await makeSkill("demo", { name: "wrong", description: DESC });
    await expect(loadSkill(dir)).rejects.toMatchObject({
      code: "INVALID_SKILL",
      details: { diagnostics: expect.any(Array) },
    });
  });

  it("snapshots into <root>/<name> byte-for-byte and isolates later edits", async () => {
    const dir = await makeSkill("demo", undefined, undefined, { "references/a.md": "A" });
    const source = await loadSkill(dir);
    const snapshotRoot = path.join(await temp.make("snap"), "candidate.snapshot");
    const snapshot = await snapshotSkill(source, snapshotRoot);
    expect(samePath(snapshot.dir, path.join(snapshotRoot, "demo"))).toBe(true);
    expect(snapshot.treeSha256).toBe(source.treeSha256);
    expect(samePath(snapshot.skillMdPath, path.join(snapshotRoot, "demo", "SKILL.md"))).toBe(true);

    await writeFile(
      path.join(dir, "SKILL.md"),
      skillMd({ name: "demo", description: `${DESC} Edited.` }),
    );
    expect((await loadSkill(snapshot.dir)).treeSha256).toBe(source.treeSha256);
  });

  it("leaves tool-side evals/ out of the snapshot, whatever its case", async () => {
    const dir = await makeSkill("demo", undefined, undefined, {
      "references/a.md": "A",
      "evals/evals.json": '{"expected":"secret answer"}',
      "Evals/notes.md": "more answers",
    });
    const source = await loadSkill(dir);
    const snapshotRoot = path.join(await temp.make("snap"), "candidate.snapshot");
    const snapshot = await snapshotSkill(source, snapshotRoot);
    expect(snapshot.files.map((f) => f.relativePath)).toEqual(["SKILL.md", "references/a.md"]);
    expect(source.files.map((f) => f.relativePath)).toEqual(["SKILL.md", "references/a.md"]);
    expect(snapshot.treeSha256).toBe(source.treeSha256);
    expect((await readdir(snapshot.dir)).sort()).toEqual(["SKILL.md", "references"]);
  });

  it("recognises tool-side paths only at the top level", () => {
    expect(isToolSidePath("evals")).toBe(true);
    expect(isToolSidePath("evals/evals.json")).toBe(true);
    expect(isToolSidePath("EVALS/x")).toBe(true);
    expect(isToolSidePath("references/evals/x")).toBe(false);
    expect(isToolSidePath("evals-notes.md")).toBe(false);
  });
});
