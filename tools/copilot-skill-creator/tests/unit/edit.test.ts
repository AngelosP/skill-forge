import { describe, expect, it } from "vitest";
import { newWarnings } from "../../src/authoring/edit.ts";
import type { Diagnostic } from "../../src/skills/frontmatter.ts";

function warning(code: string, message: string): Diagnostic {
  return { severity: "warning", code, message };
}

const BEFORE_ROOT = "C:/record/source/demo-skill";
const AFTER_ROOT = "C:/record/attempts/1/demo-skill";

function fresh(after: Diagnostic[], before: Diagnostic[]): Diagnostic[] {
  return newWarnings(
    { diagnostics: after, root: AFTER_ROOT },
    { diagnostics: before, root: BEFORE_ROOT },
    "demo-skill",
  );
}

describe("newWarnings", () => {
  it("leaves out a warning the source already had", () => {
    const old = warning("FIELD_UNKNOWN", 'Unknown frontmatter field "owner".');

    expect(fresh([old], [{ ...old }])).toEqual([]);
  });

  it("returns a warning the source did not have", () => {
    const added = warning("BODY_EMPTY", "The body is empty.");

    expect(fresh([added], [])).toEqual([added]);
  });

  it("counts each warning once: a second one of the same kind is new, and it is the new text", () => {
    const owner = warning("FIELD_UNKNOWN", 'Unknown frontmatter field "owner".');
    const version = warning("FIELD_UNKNOWN", 'Unknown frontmatter field "version".');

    expect(fresh([version, owner], [owner])).toEqual([version]);
  });

  it("still knows an old warning whose text changed, such as a body that grew", () => {
    const before = warning("BODY_LONG", "The body is 612 lines; keep it under 500.");
    const after = warning("BODY_LONG", "The body is 618 lines; keep it under 500.");

    expect(fresh([after], [before])).toEqual([]);
  });

  it("compares paths as the model sees them, not where each copy is kept", () => {
    const before = warning("LINK_BROKEN", `${BEFORE_ROOT}/references/a.md is missing.`);
    const after = warning("LINK_BROKEN", `${AFTER_ROOT}/references/a.md is missing.`);
    const other = warning("LINK_BROKEN", `${AFTER_ROOT}/references/b.md is missing.`);

    expect(fresh([other, after], [before])).toEqual([other]);
  });

  it("returns warnings only: errors and notes are not its business", () => {
    const error: Diagnostic = { severity: "error", code: "NAME_MISMATCH", message: "x" };
    const info: Diagnostic = { severity: "info", code: "SCRIPTS_BUNDLED", message: "y" };

    expect(fresh([error, info], [])).toEqual([]);
  });
});
