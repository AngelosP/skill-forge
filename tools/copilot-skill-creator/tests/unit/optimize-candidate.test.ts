import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCandidate, replaceDescription } from "../../src/optimize/candidate.ts";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { hashTree } from "../../src/utils/fs-safe.ts";
import { TempDirs, writeTree } from "../support/tmp.ts";

const NEW = "Use when the user wants a quarterly summary built from a CSV export.";

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SkillforgeError);
    expect((error as SkillforgeError).code).toBe("POLICY_REFUSED");
    return (error as SkillforgeError).message;
  }
  throw new Error("expected a refusal");
}

describe("replaceDescription", () => {
  it("changes only the description line, keeping the BOM, CRLF endings and other keys", () => {
    const before =
      "\uFEFF---\r\nname: demo\r\ndescription: Old text # why\r\nlicense: MIT\r\n---\r\n\r\n# Body\r\n";
    const after = replaceDescription(before, NEW);
    expect(after).toBe(
      `\uFEFF---\r\nname: demo\r\ndescription: ${JSON.stringify(NEW)} # why\r\nlicense: MIT\r\n---\r\n\r\n# Body\r\n`,
    );
  });

  it.each([
    ["a plain scalar over two lines", "description: one\n  two\n  # kept comment\n"],
    ["a quoted scalar over two lines", 'description: "one\n  two" # kept\n'],
    ["a literal block", "description: |\n  one\n\n  two\n\n"],
    ["a folded block", "description: >-\n  one\n  two\n"],
    ["a kept literal block", "description: |+\n  one\n\n\n"],
  ])("replaces %s and nothing else", (_label, entry) => {
    const before = `---\nname: demo\n${entry}metadata:\n  owner: me\n---\nBody line\n`;
    const after = replaceDescription(before, NEW);
    const parsedBefore = parseSkillMd(before);
    const parsedAfter = parseSkillMd(after);
    expect(parsedAfter.frontmatter).toEqual({ ...parsedBefore.frontmatter, description: NEW });
    expect(parsedAfter.body).toBe(parsedBefore.body);
    expect(after.startsWith("---\nname: demo\ndescription: ")).toBe(true);
    expect(after.endsWith("metadata:\n  owner: me\n---\nBody line\n")).toBe(true);
    for (const comment of ["# kept comment", "# kept"]) {
      if (before.includes(comment)) expect(after).toContain(comment);
    }
  });

  it("writes a quoted value that survives colons, hashes, quotes, backslashes and accents", () => {
    const tricky =
      'Use when: the user says "build it" # now \\ caf\u00e9 \u2014 {or} [this] & *that*';
    const after = replaceDescription("---\nname: demo\ndescription: x\n---\n", tricky);
    expect(parseSkillMd(after).frontmatter?.description).toBe(tricky);
  });

  it("refuses frontmatter it cannot edit safely", () => {
    expect(refusal(() => replaceDescription("no frontmatter\n", NEW))).toMatch(/frontmatter/i);
    expect(
      refusal(() => replaceDescription("---\n{name: demo, description: x}\n---\n", NEW)),
    ).toMatch(/block mapping/);
    expect(refusal(() => replaceDescription("---\nname: demo\n---\n", NEW))).toMatch(
      /no description/i,
    );
    const anchored = "---\nname: demo\ndescription: &d shared\nmetadata:\n  copy: *d\n---\n";
    expect(refusal(() => replaceDescription(anchored, NEW))).toMatch(/other fields/);
  });
});

describe("buildCandidate", () => {
  const temp = new TempDirs();
  afterEach(() => temp.cleanup());

  it("copies the whole skill and changes only the description", async () => {
    const root = await temp.make("candidate");
    const source = path.join(root, "source", "demo-skill");
    await writeTree(source, {
      "SKILL.md":
        "---\nname: demo-skill\ndescription: Use when the user asks for a demo report.\n---\n\n# Demo\n",
      "references/guide.md": "# Guide\n",
      "evals/evals.json": "{}\n",
    });
    const destination = path.join(root, "candidates", "01", "demo-skill");
    const candidate = await buildCandidate(source, destination, NEW);
    expect(candidate.description).toBe(NEW);
    expect(candidate.name).toBe("demo-skill");

    const before = await hashTree(source);
    const after = await hashTree(destination);
    const changed = after.files
      .filter((file) => {
        const twin = before.files.find((other) => other.relativePath === file.relativePath);
        return twin?.sha256 !== file.sha256;
      })
      .map((file) => file.relativePath);
    expect(changed).toEqual(["SKILL.md"]);
    expect(after.files.map((file) => file.relativePath)).toEqual(
      before.files.map((file) => file.relativePath),
    );
    expect(await readFile(path.join(destination, "SKILL.md"), "utf8")).toContain(
      `description: ${JSON.stringify(NEW)}\n`,
    );
  });

  it("refuses a description the validator rejects, and a destination that is not empty", async () => {
    const root = await temp.make("candidate-bad");
    const source = path.join(root, "demo-skill");
    await writeTree(source, {
      "SKILL.md": "---\nname: demo-skill\ndescription: Use when the user asks for a demo.\n---\n",
    });
    await expect(
      buildCandidate(source, path.join(root, "a", "demo-skill"), "x".repeat(1025)),
    ).rejects.toMatchObject({ code: "INVALID_SKILL" });
    const taken = path.join(root, "b", "demo-skill");
    await writeTree(taken, { "stray.txt": "x" });
    await expect(buildCandidate(source, taken, NEW)).rejects.toMatchObject({
      code: "ARTIFACT_EXISTS",
    });
  });
});
