import { describe, expect, it } from "vitest";
import { parseSkillMd } from "../../src/skills/frontmatter.ts";

const codes = (text: string): string[] => parseSkillMd(text).diagnostics.map((d) => d.code);

describe("parseSkillMd", () => {
  it("parses frontmatter and returns the body with its starting line", () => {
    const parsed = parseSkillMd(
      "---\nname: demo\ndescription: Does demo things for users.\n---\n# Title\n\nBody\n",
    );
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.frontmatter).toEqual({
      name: "demo",
      description: "Does demo things for users.",
    });
    expect(parsed.body).toBe("# Title\n\nBody\n");
    expect(parsed.bodyStartLine).toBe(5);
  });

  it("accepts CRLF line endings", () => {
    const parsed = parseSkillMd(
      "---\r\nname: demo\r\ndescription: Does demo things for users.\r\n---\r\nBody\r\n",
    );
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.frontmatter?.name).toBe("demo");
    expect(parsed.body).toContain("Body");
  });

  it("warns about a byte order mark but still parses", () => {
    const parsed = parseSkillMd(
      "\uFEFF---\nname: demo\ndescription: Does demo things for users.\n---\n",
    );
    expect(parsed.frontmatter?.name).toBe("demo");
    expect(parsed.diagnostics.map((d) => d.code)).toEqual(["BOM"]);
    expect(parsed.diagnostics[0]?.severity).toBe("warning");
  });

  it("reports a missing frontmatter block", () => {
    const parsed = parseSkillMd("# Just markdown\n");
    expect(parsed.frontmatter).toBeNull();
    expect(codes("# Just markdown\n")).toEqual(["FRONTMATTER_MISSING"]);
  });

  it("reports an unclosed frontmatter block", () => {
    expect(codes("---\nname: demo\ndescription: x\n")).toEqual(["FRONTMATTER_UNCLOSED"]);
  });

  it("explains the unquoted 'Use when:' description trap with a line number and a fix", () => {
    const parsed = parseSkillMd(
      "---\nname: demo\ndescription: Use when: the user wants a report\n---\nBody\n",
    );
    expect(parsed.frontmatter).toBeNull();
    const diagnostic = parsed.diagnostics[0];
    expect(diagnostic?.code).toBe("FRONTMATTER_YAML");
    expect(diagnostic?.severity).toBe("error");
    expect(diagnostic?.line).toBe(3);
    expect(diagnostic?.hint).toMatch(/quote|>-/i);
  });

  it("rejects duplicate keys instead of silently taking the last one", () => {
    const parsed = parseSkillMd(
      "---\nname: a\nname: b\ndescription: Some description here.\n---\n",
    );
    expect(parsed.frontmatter).toBeNull();
    expect(parsed.diagnostics[0]?.code).toBe("FRONTMATTER_DUPLICATE_KEY");
    expect(parsed.diagnostics[0]?.line).toBe(3);
  });

  it("rejects tab indentation", () => {
    const parsed = parseSkillMd("---\nname: a\nmetadata:\n\tkey: v\n---\n");
    expect(parsed.frontmatter).toBeNull();
    expect(parsed.diagnostics[0]?.severity).toBe("error");
  });

  it("rejects an empty or non-mapping frontmatter", () => {
    expect(codes("---\n---\nBody")).toEqual(["FRONTMATTER_EMPTY"]);
    expect(codes("---\njust a string\n---\nBody")).toEqual(["FRONTMATTER_NOT_MAPPING"]);
    expect(codes("---\n- a\n- b\n---\nBody")).toEqual(["FRONTMATTER_NOT_MAPPING"]);
  });

  it("keeps YAML 1.2 semantics: 'no' stays a string, folded scalars fold", () => {
    const parsed = parseSkillMd("---\nname: no\ndescription: >\n  line one\n  line two\n---\n");
    expect(parsed.frontmatter?.name).toBe("no");
    expect(parsed.frontmatter?.description).toBe("line one line two\n");
  });
});
