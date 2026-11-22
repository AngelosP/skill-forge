import { marked as parser } from "marked";
import { describe, expect, it } from "vitest";
import { buildAxes } from "../../src/reporting/axes.ts";
import { renderMarkdown } from "../../src/reporting/markdown.ts";
import { triggerTrial } from "../support/records.ts";
import {
  evalInput,
  forcedAndInvalidTriggerInput,
  hostile,
  KINDS,
  marked,
  marker,
  previousVersionInput,
  previousVersionWithInvalidTrialInput,
  type RenderInput,
  sneaky,
  summarizeAgain,
  type Text,
  triggerInput,
  UNSAFE_CHARACTERS,
} from "../support/render-input.ts";

function report(input: RenderInput, summary = input.summary): string {
  return renderMarkdown(summary, input.notes);
}

/**
 * Which characters of a line are live Markdown syntax. A backslash disarms the character after
 * it, and a code span's contents are inert (a backslash is literal in one). A backtick with no
 * partner stays live, because it would open a code span.
 */
function liveness(line: string): boolean[] {
  const live = Array.from({ length: line.length }, () => true);
  for (let at = 0; at < line.length; at++) {
    const char = line.charAt(at);
    if (char === "\\") {
      live.fill(false, at, at + 2);
      at++;
    } else if (char === "`") {
      const end = line.indexOf("`", at + 1);
      if (end === -1) continue;
      live.fill(false, at, end + 1);
      at = end;
    }
  }
  return live;
}

/** The characters that Markdown reads as table, emphasis, link, tag, entity or code syntax. */
const SYNTAX = "|*_~<>[]&`";

function liveSyntax(line: string): string {
  const live = liveness(line);
  return line
    .split("")
    .filter((char, at) => live[at] === true && SYNTAX.includes(char))
    .join("");
}

/** The document reduced to its live syntax, line by line: reports with one structure share it. */
const syntaxOf = (markdown: string) => markdown.split("\n").map(liveSyntax).join("\n");

/** What opens each line, which is where headings, lists, quotes and tables begin. */
const leadsOf = (markdown: string) => markdown.split("\n").map((line) => line.slice(0, 2));

/** One line as a reader sees it: escapes resolved, code spans unwrapped, `\|` back to a pipe. */
function readable(line: string): string {
  return line.replace(
    /`([^`]*)`|\\(.)/g,
    (_match, span: string | undefined, escaped: string | undefined) =>
      span === undefined ? (escaped ?? "") : span.replaceAll("\\|", "|"),
  );
}

/**
 * One table row as the cells a reader sees. GFM cuts a row at every pipe that no backslash
 * escapes, and a code span does not shelter one. A backslash and the character after it go
 * together, so `\|` stays in the cell and `\\|` ends it.
 */
function cellsOf(line: string): string[] {
  const cells: string[] = [];
  let from = 0;
  for (let at = 0; at < line.length; at++) {
    const char = line.charAt(at);
    if (char === "\\") {
      at++;
    } else if (char === "|") {
      cells.push(readable(line.slice(from, at).trim()));
      from = at + 1;
    }
  }
  const last = line.slice(from).trim();
  if (last !== "") cells.push(readable(last));
  return cells.slice(1);
}

const isHeading = (line: string) => /^#{1,6} /.test(line);

/** Every table between a heading and the next one, as the rows a reader sees (no --- row). */
function tablesUnder(markdown: string, heading: string): string[][][] {
  const lines = markdown.split("\n");
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`The report has no ${heading}`);
  const tables: string[][][] = [];
  let open = false;
  for (const line of lines.slice(start + 1)) {
    if (isHeading(line)) break;
    if (line.startsWith("|")) {
      if (!open) tables.push([]);
      open = true;
      tables.at(-1)?.push(cellsOf(line));
    } else {
      open = false;
    }
  }
  return tables.map((rows) => rows.filter((_, index) => index !== 1));
}

function tableUnder(markdown: string, heading: string): string[][] {
  const table = tablesUnder(markdown, heading)[0];
  if (!table) throw new Error(`There is no table under ${heading}`);
  return table;
}

/** The table under the title: what ran, as [name, value] pairs. */
function setupOf(markdown: string): Record<string, string> {
  const title = markdown.split("\n")[0] ?? "";
  const [, ...rows] = tableUnder(markdown, title);
  return Object.fromEntries(rows.map(([name = "", value = ""]) => [name, value]));
}

/** Every table as its lines: a run of lines that start with a pipe. */
function tableLines(markdown: string): string[][] {
  const tables: string[][] = [];
  let open = false;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("|")) {
      if (!open) tables.push([]);
      open = true;
      tables.at(-1)?.push(line);
    } else {
      open = false;
    }
  }
  return tables;
}

/** The headings, without the benchmark id the title carries. */
const headingsOf = (markdown: string) =>
  markdown
    .split("\n")
    .filter(isHeading)
    .map((line) => line.replace(/ `.*$/, ""));

function caveatsOf(markdown: string): { kind: string; text: string }[] {
  const lines = markdown.split("\n");
  const found: { kind: string; text: string }[] = [];
  for (const line of lines.slice(lines.indexOf("## Read this first") + 1)) {
    if (isHeading(line)) break;
    const bullet = /^- \*\*(Warning|Note):\*\* (.*)$/.exec(line);
    if (bullet) found.push({ kind: bullet[1] ?? "", text: readable(bullet[2] ?? "") });
  }
  return found;
}

const severityOf = (severity: string) => (severity === "warning" ? "Warning" : "Note");

/** `canary(label)` as Markdown text: on one line, with every markup character escaped. */
const escapedText = (label: string) =>
  String.raw`\<i onclick="x" data-a='b'\>${label}\</i\> \| \[x\](http://e.example) \*b\* \_c\_ \~d\~ \&amp; \`k\` \\ # injected - item \> quote \| a \| b \| ---`;

/**
 * `canary(label)` in a code span: on one line, with no backtick. In a table each pipe takes a
 * backslash, so that it does not end the cell; anywhere else a code span would print that backslash.
 */
const codedText = (label: string, inTable = true) => {
  const pipe = inTable ? "\\|" : "|";
  return `\`<i onclick="x" data-a='b'>${label}</i> ${pipe} [x](http://e.example) *b* _c_ ~d~ &amp; 'k' \\ # injected - item > quote ${pipe} a ${pipe} b ${pipe} ---\``;
};

describe("a previous-version Markdown report", () => {
  it("identifies the baseline and shows the labelled comparison", () => {
    const markdown = report(previousVersionInput());
    expect(setupOf(markdown)["New version"]).toBe("demo-skill, SKILL.md sha256 bbbbbbbbbbbb");
    expect(setupOf(markdown)["Previous version"]).toBe(
      "demo-skill, store snapshot demo-skill-20261114-abcd, snapshot sha256 cccccccccccc",
    );
    const arms = tableUnder(markdown, "## Evaluation results");
    expect(arms[0]).toEqual(["", "New version", "Previous version"]);
    expect(arms).toContainEqual(["Passed every check", "3/5 (60%)", "2/5 (40%)"]);
    const comparison = tableUnder(markdown, "### New version compared with previous version");
    expect(comparison[0]).toEqual(["", "Difference (new minus previous)"]);
    expect(comparison).toContainEqual(["Pass rate", "+20 pp"]);
    expect(comparison).toContainEqual([
      "Paired (case, trial) comparisons",
      "5 pairs: only the new version passed 2, only the previous version passed 1, both passed 1, neither passed 1; 0 could not be paired",
    ]);
    expect(markdown).toContain("Did the new version beat the previous version?");
    expect(markdown).not.toContain("Without skill");
    expect(tableUnder(markdown, "### By case")[0]).toEqual([
      "Case",
      "New version",
      "Previous version",
      "Difference",
      "Checks that failed (new version)",
      "Prompt",
    ]);
    expect(markdown.split("\n")).toContain(
      "With the new version, by how it was activated: invoked, 3 passed and 2 failed; not invoked, 0 passed and 0 failed; forced, 0 passed and 0 failed.",
    );
  });

  it("uses the version labels in both trial tables, even when the previous trial was invalid", () => {
    const markdown = report(previousVersionWithInvalidTrialInput());
    expect(tableUnder(markdown, "### Invalid trials")).toEqual([
      ["Case", "Arm", "Trial", "Run status", "Why"],
      [
        "stock-report",
        "Previous version",
        "2",
        "completed",
        'an unexpected skill "other-skill" was activated (<sandbox>/other-skill/SKILL.md)',
      ],
    ]);
    const everyTrial = tableUnder(markdown, "### Every trial");
    expect(everyTrial).toContainEqual([
      "stock-report",
      "New version",
      "1",
      "completed",
      "invoked",
      "passed every check",
      "10.0 s",
      "1,200",
    ]);
    expect(everyTrial).toContainEqual([
      "stock-report",
      "Previous version",
      "2",
      "completed",
      "unknown",
      "invalid, not scored",
      "10.0 s",
      "1,200",
    ]);
  });
});

describe("reading Markdown syntax", () => {
  it("counts only what a Markdown reader would treat as live", () => {
    expect(liveSyntax("a \\| b | `c | d *` \\` e")).toBe("|");
    expect(liveSyntax("*_~<>[]&|")).toBe("*_~<>[]&|");
    expect(liveSyntax("an unbalanced ` backtick")).toBe("`");
    expect(liveSyntax("\\\\| after an escaped backslash")).toBe("|");
    expect(liveSyntax("`a\\` | b")).toBe("|");
    expect(liveSyntax("| <i> |")).not.toBe(liveSyntax("| x |"));
  });

  it("splits a row into the cells a reader sees", () => {
    expect(cellsOf("| `a \\| b` | c\\_d | e \\| f |")).toEqual(["a | b", "c_d", "e | f"]);
    expect(cellsOf("| a | b")).toEqual(["a", "b"]);
  });

  it("cuts a row at a pipe in a code span, and at a pipe after an escaped backslash", () => {
    expect(cellsOf("| `a | b` | c |")).toEqual(["`a", "b`", "c"]);
    expect(cellsOf("| a\\\\| b |")).toEqual(["a\\", "b"]);
    expect(cellsOf("| a\\\\\\| b |")).toEqual(["a\\| b"]);
  });
});

describe("the document structure does not depend on the text", () => {
  for (const [name, make] of KINDS) {
    it(`${name}: hostile markup and control characters leave the syntax, headings and lines unchanged`, () => {
      const expected = report(make());
      expect(expected.split("\n").length).toBeGreaterThan(50);
      for (const text of [hostile, sneaky]) {
        const actual = report(make(text));
        expect(syntaxOf(actual)).toBe(syntaxOf(expected));
        expect(leadsOf(actual)).toEqual(leadsOf(expected));
        expect(headingsOf(actual)).toEqual(headingsOf(expected));
      }
    });

    it(`${name}: no emphasis, link, tag, entity or code syntax is live`, () => {
      const markdown = report(make(hostile));
      expect(syntaxOf(markdown)).not.toMatch(/[_~<>[\]&`]/);
    });

    it(`${name}: every row of a table has as many columns as its header`, () => {
      const tables = tableLines(report(make(hostile)));
      expect(tables.length).toBeGreaterThanOrEqual(6);
      for (const table of tables) {
        const columns = table.map((line) => cellsOf(line).length);
        expect(new Set(columns).size, `uneven rows: ${columns.join(", ")}`).toBe(1);
        expect(table[1], "a table's second line separates the header").toMatch(/^(\| --- )+\|$/);
      }
    });

    it(`${name}: ends with one newline, with no trailing spaces or runs of blank lines`, () => {
      for (const text of [undefined, hostile, sneaky]) {
        const markdown = report(make(text));
        expect(markdown.endsWith("\n")).toBe(true);
        expect(markdown.endsWith("\n\n")).toBe(false);
        expect(markdown).not.toMatch(/[ \t]$/m);
        expect(markdown).not.toContain("\n\n\n");
      }
    });
  }
});

describe("a real Markdown parser", () => {
  // marked with GitHub's table and autolink extensions, which pass raw HTML through: the worst case.
  const parse = (markdown: string): string => parser.parse(markdown, { gfm: true, async: false });

  const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', "#39": "'" };

  /** What a reader sees in a piece of HTML: no tags, and the five entities a parser writes undone. */
  const textOf = (html: string): string =>
    html
      .replace(/<[^>]*>/g, "")
      .replace(/&(lt|gt|amp|quot|#39);/g, (_entity, name: string) => ENTITIES[name] ?? "")
      .trim();

  const textsOf = (html: string, pattern: RegExp): string[] =>
    [...html.matchAll(pattern)].map((found) => textOf(found[1] ?? ""));

  /** Each opening and closing tag of a page, in order. */
  const elementsOf = (html: string): string[] => html.match(/<\/?[a-zA-Z][\w-]*/g) ?? [];

  /** Every table of the page as rows of the text in its cells. */
  const tablesOfHtml = (html: string): string[][][] =>
    [...html.matchAll(/<table>([\s\S]*?)<\/table>/g)].map((table) =>
      [...(table[1] ?? "").matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((row) =>
        textsOf(row[1] ?? "", /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g),
      ),
    );

  /** A bare address in the text becomes a link; it is replaced by its text, and returned. */
  function unlinked(html: string) {
    const links: { target: string; text: string }[] = [];
    const rest = html.replace(
      /<a href="([^"]*)">([^<]*)<\/a>/g,
      (_link, href: string, text: string) => {
        links.push({ target: decodeURIComponent(href), text });
        return text;
      },
    );
    return { html: rest, links };
  }

  const VARIANTS: [string, (text?: Text) => RenderInput][] = [
    ["evaluation", (text) => evalInput(text)],
    ["evaluation without a baseline", (text) => evalInput(text, { arms: ["with_skill"] })],
    ["clean evaluation", (text) => evalInput(text, { clean: true, unreported: true })],
    ["previous-version evaluation", previousVersionInput],
    [
      "evaluation compared blind",
      (text) => evalInput(text, { blindCompared: true, modelGraded: true }),
    ],
    ["trigger test", (text) => triggerInput(text)],
  ];

  for (const [name, make] of VARIANTS) {
    it(`${name}: finds the same elements whatever the text is, so no markup got through`, () => {
      const expected = elementsOf(parse(report(make())));
      expect(expected).toContain("<table");
      for (const text of [hostile, sneaky]) {
        const { html, links } = unlinked(parse(report(make(text))));
        expect(elementsOf(html)).toEqual(expected);
        for (const link of links) expect(link.target).toBe(link.text);
      }
    });

    it(`${name}: shows each table cell, the title and each bullet as the hand-written reader does`, () => {
      for (const text of [undefined, hostile, sneaky]) {
        const markdown = report(make(text));
        const html = parse(markdown);
        expect(tablesOfHtml(html)).toEqual(
          tableLines(markdown).map((lines) => lines.filter((_, row) => row !== 1).map(cellsOf)),
        );
        expect(textsOf(html, /<h1[^>]*>([\s\S]*?)<\/h1>/g)).toEqual([
          readable((markdown.split("\n")[0] ?? "").slice(2)),
        ]);
        expect(textsOf(html, /<li>([\s\S]*?)<\/li>/g)).toEqual(
          caveatsOf(markdown).map((caveat) => `${caveat.kind}: ${caveat.text}`),
        );
      }
    });
  }

  it("turns an address in the text into a link that points at the text it shows, and nothing else", () => {
    // A clip can cut an address short; the parser then keeps the ellipsis in the target.
    const { links } = unlinked(parse(report(evalInput(hostile))));
    expect(links.length).toBeGreaterThan(10);
    for (const link of links) {
      expect(link.target).toBe(link.text);
      expect(link.text).toMatch(/^http:\/\/e\.exampl/);
    }
    expect(unlinked(parse(report(evalInput()))).links).toEqual([]);
  });

  it("keeps an identifier with a backslash before a pipe in one table cell", () => {
    const tricky = (label: string, value: string) => (label === "skillName" ? "a\\|b" : value);
    const setup = tablesOfHtml(parse(report(evalInput(tricky))))[0];
    expect(setup?.find((row) => row[0] === "Skill")).toEqual([
      "Skill",
      "a\\|b, SKILL.md sha256 bbbbbbbbbbbb",
    ]);
  });
});

describe("escaping", () => {
  // The compact report leaves case descriptions, assertion details, per-trial warnings, errors,
  // tool use and paths to the HTML report; these are the fields it does print.
  const EVALUATION_FIELDS = [
    "benchmarkId",
    "caseId",
    "checkId",
    "interruptedFolder",
    "invalidReason",
    "model",
    "noteWarning",
    "prompt",
    "runtimeVersion",
    "sdkVersion",
    "selectedTag",
    "skillName",
    "suiteId",
    "toolVersion",
  ];
  const TRIGGER_FIELDS = [
    "benchmarkId",
    "negativeId",
    "negativePrompt",
    "positiveId",
    "positivePrompt",
    "skillName",
    "suiteId",
  ];

  const printed = (input: RenderInput) => {
    const markdown = report(input);
    return input.labels.filter((label) => markdown.includes(marker(label))).sort();
  };

  it("prints the free-text fields of an evaluation that the compact report covers", () => {
    const input = evalInput(marked);
    expect(input.labels.length).toBeGreaterThan(30);
    expect(printed(input)).toEqual(EVALUATION_FIELDS);
  });

  it("prints the free-text fields of a trigger test that the compact report covers", () => {
    const input = triggerInput(marked);
    expect(input.labels.length).toBe(10);
    expect(printed(input)).toEqual(TRIGGER_FIELDS);
  });

  it("prints the comparator, its reasoning and its errors when the outputs were compared blind", () => {
    expect(printed(evalInput(marked, { blindCompared: true }))).toEqual(
      [...EVALUATION_FIELDS, "comparatorModel", "comparisonError", "comparisonReasoning"].sort(),
    );
    const markdown = report(evalInput(hostile, { blindCompared: true }));
    for (const label of ["comparisonReasoning", "comparisonError"]) {
      expect(markdown).toContain(escapedText(label));
    }
    expect(markdown).toContain(codedText("comparatorModel"));
    expect(markdown).toContain(codedText("comparatorModel", false));
  });

  it("writes text on one line with every markup character escaped", () => {
    const markdown = report(evalInput(hostile));
    for (const label of ["sdkVersion", "runtimeVersion", "toolVersion"]) {
      expect(markdown).toContain(escapedText(label));
    }
  });

  it("writes an identifier in a code span, with no backtick that could end it and no loose pipe", () => {
    const markdown = report(evalInput(hostile));
    for (const label of ["skillName", "suiteId", "model", "caseId"]) {
      expect(markdown).toContain(codedText(label));
    }
    for (const label of ["benchmarkId", "interruptedFolder"]) {
      expect(markdown).toContain(codedText(label, false));
    }
  });

  it("writes an identifier with a backslash before a pipe as escaped text, which no parser can misread", () => {
    const tricky = (label: string, value: string) => (label === "skillName" ? "a\\|b" : value);
    const skill = setupOf(report(evalInput(tricky))).Skill;
    expect(skill).toBe("a\\|b, SKILL.md sha256 bbbbbbbbbbbb");
    expect(report(evalInput(tricky))).toContain(String.raw`| Skill | a\\\|b, SKILL.md sha256`);
  });

  it("makes control characters and text-direction overrides visible instead of printing them", () => {
    const input = evalInput(sneaky);
    const markdown = report(input);
    expect(UNSAFE_CHARACTERS.test(markdown)).toBe(false);
    const reader = markdown.split("\n").map(readable).join("\n");
    const tail = "\\u{1b}[31m\\u{202e}\\u{7}\\u{85}end";
    expect(EVALUATION_FIELDS.filter((label) => !reader.includes(`${label}${tail}`))).toEqual([]);
  });

  it("cuts a long prompt so that every row stays on one line", () => {
    const long = (label: string, value: string) => (label === "prompt" ? "Q".repeat(5000) : value);
    const markdown = report(evalInput(long));
    const longest = Math.max(...(markdown.match(/Q+/g) ?? []).map((run) => run.length));
    expect(longest).toBeGreaterThan(100);
    expect(longest).toBeLessThanOrEqual(120);
    expect(leadsOf(markdown)).toEqual(leadsOf(report(evalInput())));
  });

  it("keeps every line short however long the text is, in both kinds of report", () => {
    const long = (label: string) => `${label} ${"_".repeat(10_000)}`;
    for (const [name, make] of KINDS) {
      const lines = report(make(long)).split("\n");
      expect(Math.max(...lines.map((line) => line.length)), name).toBeLessThan(2000);
    }
  });
});

describe("an evaluation report", () => {
  const input = evalInput();
  const markdown = report(input);

  it("has its sections in a fixed order", () => {
    expect(headingsOf(markdown)).toEqual([
      "# Skillforge benchmark",
      "## Read this first",
      "## Six separate questions",
      "## Evaluation results",
      "### With skill compared with without",
      "### By case",
      "## Trials",
      "### Invalid trials",
      "### Every trial",
      "## About these numbers",
    ]);
    expect(markdown.split("\n")[0]).toBe("# Skillforge benchmark `2026-11-15-demo-skill-abc123`");
  });

  it("says what ran, with the skill and suite hashes shortened", () => {
    expect(setupOf(markdown)).toEqual({
      Kind: "A/B evaluation",
      Status: "complete: 6 trials recorded",
      Skill: "demo-skill, SKILL.md sha256 bbbbbbbbbbbb",
      Suite: "demo-suite, sha256 cccccccccccc",
      Model: "claude-haiku-4.5",
      Runtime: "SDK 1.0.34, runtime 1.0.112, protocol 3",
      Settings:
        "3 repeats, seed 7, concurrency 1, timeout 180.0 s, arms with_skill, without_skill, selection cases stock-report; tags report",
      "Premium requests": "1.98 (reported by 6 of 6 trials)",
      Started: "2026-11-15T09:59:00.000Z",
      "Report generated": "2026-11-15T12:00:00.000Z",
      Tool: "skillforge 0.1.0",
    });
  });

  it("says when the skill was injected into the trials", () => {
    const settings = { ...input.summary.settings, activationMode: "forced" as const };
    expect(setupOf(report(input, { ...input.summary, settings })).Settings).toBe(
      "3 repeats, seed 7, concurrency 1, timeout 180.0 s, arms with_skill, without_skill, activation forced, selection cases stock-report; tags report",
    );
  });

  it("lists each caveat with its severity, then what reading the folder turned up", () => {
    expect(input.summary.caveats.map((c) => c.code)).toEqual([
      "INVALID_TRIALS",
      "PERMISSION_DENIALS",
      "DELETED_FIXTURE_FILES",
      "UNPAIRED_TRIALS",
    ]);
    expect(caveatsOf(markdown)).toEqual([
      ...input.summary.caveats.map((c) => ({ kind: severityOf(c.severity), text: c.message })),
      {
        kind: "Warning",
        text: "the trial in stock-report/with_skill/trial-004 started but never finished, so it is not counted.",
      },
      { kind: "Note", text: "A trial folder had an unexpected extra file." },
    ]);
  });

  it("answers the six questions as the summary words them", () => {
    const [header, ...rows] = tableUnder(markdown, "## Six separate questions");
    expect(header).toEqual(["Question", "Answer", "Basis and limits"]);
    expect(rows).toEqual(buildAxes(input.summary).map((a) => [a.question, a.answer, a.evidence]));
    expect(rows).toHaveLength(6);
  });

  it("shows the two arms side by side", () => {
    expect(tableUnder(markdown, "## Evaluation results")).toEqual([
      ["", "With skill", "Without skill"],
      ["Trials", "3", "3"],
      ["Scored (valid)", "2", "3"],
      ["Invalid, not scored", "1", "0"],
      ["Passed every check", "2/2 (100%)", "0/3 (0%)"],
      ["Mean score (share of checks passed)", "1.00", "0.50"],
      ["Mean wall time (scored trials)", "10.0 s", "10.0 s"],
      ["Mean tokens (trials reporting)", "1,200", "1,200"],
      ["Premium requests (all trials)", "0.99", "0.99"],
      [
        "Skill activation (all trials)",
        "invoked 2, not invoked 0, forced 0, unknown 1",
        "invoked 0, not invoked 3, forced 0, unknown 0",
      ],
    ]);
    expect(markdown).toContain(
      "With the skill, by how it was activated: invoked, 2 passed and 0 failed; not invoked, 0 passed and 0 failed; forced, 0 passed and 0 failed.",
    );
  });

  it("shows the difference with its sign, and how the paired trials split", () => {
    expect(tableUnder(markdown, "### With skill compared with without")).toEqual([
      ["", "Difference (with minus without)"],
      ["Pass rate", "+100 pp"],
      ["Mean score", "+0.50"],
      ["Mean wall time", "0.0 s"],
      ["Mean tokens", "0"],
      [
        "Paired (case, trial) comparisons",
        "2 pairs: only the skill passed 2, only the baseline passed 0, both passed 0, neither passed 0; 1 could not be paired",
      ],
    ]);
  });

  it("shows one row per case", () => {
    expect(tableUnder(markdown, "### By case")).toEqual([
      [
        "Case",
        "With skill",
        "Without skill",
        "Difference",
        "Checks that failed (with skill)",
        "Prompt",
      ],
      [
        "stock-report",
        "2/2 (100%)",
        "0/3 (0%)",
        "+100 pp",
        "none",
        "Make the stock report from inventory.csv",
      ],
    ]);
  });

  it("lists the invalid trial apart, and never counts it as a failed check", () => {
    expect(tableUnder(markdown, "### Invalid trials")).toEqual([
      ["Case", "Arm", "Trial", "Run status", "Why"],
      ["stock-report", "With skill", "3", "timed_out", "the run ended as timed_out"],
    ]);
    expect(markdown).toContain(
      "These could not be scored, so they are not counted as failures of the skill.",
    );
    const every = tableUnder(markdown, "### Every trial");
    expect(every.find((row) => row[1] === "With skill" && row[2] === "3")?.[5]).toBe(
      "invalid, not scored",
    );
  });

  it("lists every trial, in the order the summary holds them", () => {
    expect(tableUnder(markdown, "### Every trial")).toEqual([
      ["Case", "Arm", "Trial", "Run status", "Skill activation", "Result", "Wall time", "Tokens"],
      [
        "stock-report",
        "With skill",
        "1",
        "completed",
        "invoked",
        "passed every check",
        "10.0 s",
        "1,200",
      ],
      [
        "stock-report",
        "Without skill",
        "1",
        "completed",
        "not invoked",
        "failed has-report",
        "10.0 s",
        "1,200",
      ],
      [
        "stock-report",
        "With skill",
        "2",
        "completed",
        "invoked",
        "passed every check",
        "10.0 s",
        "1,200",
      ],
      [
        "stock-report",
        "Without skill",
        "2",
        "completed",
        "not invoked",
        "failed has-report",
        "10.0 s",
        "1,200",
      ],
      [
        "stock-report",
        "With skill",
        "3",
        "timed_out",
        "unknown",
        "invalid, not scored",
        "10.0 s",
        "1,200",
      ],
      [
        "stock-report",
        "Without skill",
        "3",
        "completed",
        "not invoked",
        "failed has-report",
        "10.0 s",
        "1,200",
      ],
    ]);
  });

  it("ends by saying how to read the numbers and how to regenerate the report", () => {
    const about = markdown.slice(markdown.indexOf("## About these numbers"));
    expect(about).toContain(input.summary.statisticsNote);
    expect(about).toContain("`skillforge report <run-folder>` regenerates it.");
  });
});

describe("a trigger test report", () => {
  const input = triggerInput();
  const markdown = report(input);

  it("has its sections in a fixed order, with no evaluation results", () => {
    expect(headingsOf(markdown)).toEqual([
      "# Skillforge benchmark",
      "## Read this first",
      "## Six separate questions",
      "## Trigger results",
      "### By case",
      "## Trials",
      "### Every trial",
      "## About these numbers",
    ]);
    expect(markdown).not.toContain("Evaluation results");
  });

  it("says what ran, and that only the skill arm was used", () => {
    expect(setupOf(markdown)).toMatchObject({
      Kind: "Trigger test",
      Status: "complete: 4 trials recorded",
      Settings:
        "2 repeats, seed 7, concurrency 1, timeout 180.0 s, arms with_skill, selection all cases",
      "Premium requests": "1.32 (reported by 4 of 4 trials)",
    });
  });

  it("raises the notes about few repeats and few cases", () => {
    expect(input.summary.caveats.map((c) => c.code)).toEqual(["LOW_REPEATS", "FEW_TRIGGER_CASES"]);
    expect(caveatsOf(markdown)).toEqual(
      input.summary.caveats.map((c) => ({ kind: severityOf(c.severity), text: c.message })),
    );
  });

  it("shows the metrics with their formulas, and the matrix of outcomes", () => {
    const [metrics, matrix] = tablesUnder(markdown, "## Trigger results");
    expect(metrics).toEqual([
      ["Metric", "Value", "Basis"],
      ["Precision", "100%", "TP / (TP + FP) = 1 / 1"],
      ["Recall", "50%", "TP / (TP + FN) = 1 / 2"],
      ["Specificity", "100%", "TN / (TN + FP) = 2 / 2"],
      ["F1", "67%", "2 TP / (2 TP + FP + FN) = 2 / 3"],
    ]);
    expect(matrix).toEqual([
      ["", "Skill invoked", "Skill not invoked"],
      ["Should invoke", "TP 1", "FN 1"],
      ["Should not invoke", "FP 0", "TN 2"],
    ]);
    expect(markdown).toContain(
      "4 of 4 trials were graded. Forced trials (0) and invalid trials (0) are reported but never enter the matrix.",
    );
    expect(markdown).toContain(
      "\n\nA trial counts as invoked only when the model's first tool call loaded the skill.\n\n",
    );
  });

  it("says how many trials loaded the skill too late to count, and which rule older trials used", () => {
    const late = input.trials.map((trial) =>
      trial.run.evalId === "asks-for-report" && trial.run.trial === 2
        ? triggerTrial({
            evalId: "asks-for-report",
            trial: 2,
            outcome: "FN",
            lateLoad: true,
            run: { benchmarkId: input.manifest.benchmarkId },
          })
        : trial,
    );
    expect(report(input, summarizeAgain(input, late))).toContain(
      "A trial counts as invoked only when the model's first tool call loaded the skill. In 1 graded trial the model loaded the skill only after another tool call; it counts as not invoked.",
    );

    const older = input.trials.map((trial) =>
      triggerTrial({
        evalId: trial.run.evalId,
        trial: trial.run.trial,
        outcome: trial.grading.kind === "trigger" ? trial.grading.outcome : "invalid",
        anyTime: true,
        run: { benchmarkId: input.manifest.benchmarkId },
      }),
    );
    expect(report(input, summarizeAgain(input, older))).toContain(
      "These trials were graded by the any-time rule: the skill counted as invoked if it was loaded at any point.",
    );
  });

  it("shows one row per case, and how consistently the skill was invoked", () => {
    expect(tableUnder(markdown, "### By case")).toEqual([
      [
        "Case",
        "Should invoke",
        "Invoked",
        "Not invoked",
        "Forced",
        "Invalid",
        "As expected",
        "Pattern",
        "Prompt",
      ],
      [
        "asks-for-report",
        "yes",
        "1",
        "1",
        "0",
        "0",
        "1/2",
        "mixed",
        "Which SKUs are below their reorder level?",
      ],
      [
        "unrelated",
        "no",
        "0",
        "2",
        "0",
        "0",
        "2/2",
        "never invoked",
        "Write a haiku about Mondays.",
      ],
    ]);
  });

  it("lists each trial with its outcome", () => {
    const rows = tableUnder(markdown, "### Every trial");
    expect(rows.map((row) => [row[0], row[2], row[5]])).toEqual([
      ["Case", "Trial", "Result"],
      ["asks-for-report", "1", "TP"],
      ["asks-for-report", "2", "FN"],
      ["unrelated", "1", "TN"],
      ["unrelated", "2", "TN"],
    ]);
  });

  it("says plainly that the task and baseline questions were not measured", () => {
    const rows = tableUnder(markdown, "## Six separate questions");
    expect(rows[4]?.[0]).toBe("Did it complete the task?");
    expect(rows[4]?.[1]).toMatch(/^Not measured: a trigger test checks activation/);
    expect(rows[5]?.[0]).toBe("Did it do better than no skill?");
    expect(rows[5]?.[1]).toMatch(/^Not measured: a trigger test has no baseline arm/);
  });
});

describe("rubric criteria graded by a model", () => {
  const markdown = report(evalInput(undefined, { modelGraded: true }));

  it("names the grader and what its sessions cost, apart from the trials' cost", () => {
    const setup = setupOf(markdown);
    expect(setup["Model grading"]).toBe(
      "gpt-5-mini: 5 grading sessions, 5 with a usable verdict; 1.65 premium requests (reported by 5 of 5 sessions), not counted in the trials' cost",
    );
    expect(setup["Premium requests"]).toBe("1.98 (reported by 6 of 6 trials)");
    expect(caveatsOf(markdown)).toContainEqual({
      kind: "Note",
      text: expect.stringMatching(
        /^5 rubric verdicts were given by gpt-5-mini, not checked by a program/,
      ),
    });
  });

  it("marks a failed rubric criterion as model-graded", () => {
    expect(tableUnder(markdown, "### By case")[1]?.[4]).toBe("clear-summary (model-graded, 1/2)");
  });

  it("adds no grading row when nothing was graded by a model", () => {
    expect(setupOf(report(evalInput()))).not.toHaveProperty("Model grading");
  });
});

describe("the two arms' outputs compared blind", () => {
  const markdown = report(evalInput(undefined, { blindCompared: true }));
  const COVERAGE =
    "2 pairs scored in both arms: 1 compared, 1 with no usable answer; 2 comparison sessions, 0.66 premium requests (reported by 2 of 2 sessions), not counted in the trials' cost";

  it("names the comparator and what its sessions cost, apart from the trials' cost", () => {
    expect(setupOf(markdown)["Blind comparison"]).toBe(`gpt-5-mini: ${COVERAGE}`);
    expect(caveatsOf(markdown)).toContainEqual({
      kind: "Note",
      text: expect.stringMatching(/^1 pair of outputs was compared blind by gpt-5-mini, /),
    });
  });

  it("follows the evaluation results with what the comparator preferred, by case and pair by pair", () => {
    const headings = headingsOf(markdown);
    const at = headings.indexOf("## Blind comparison");
    expect(headings.slice(at - 1, at + 4)).toEqual([
      "### By case",
      "## Blind comparison",
      "### Preferences by case",
      "### Every pair compared",
      "## Trials",
    ]);
    expect(tableUnder(markdown, "### Preferences by case")).toEqual([
      ["Case", "With skill", "Without skill", "Tie", "No usable answer"],
      ["stock-report", "1", "0", "0", "1"],
    ]);
    expect(tableUnder(markdown, "### Every pair compared")).toEqual([
      ["Case", "Trial", "Shown as A", "Preferred", "Reasoning or error", "Session record"],
      [
        "stock-report",
        "1",
        "Without skill",
        "With skill",
        "Only B's report lists every SKU.",
        "model-grading/sessions/01-compare-stock-report-trial-001",
      ],
      [
        "stock-report",
        "2",
        "With skill",
        "no usable answer",
        "The comparator did not write comparison.json.",
        "model-grading/sessions/02-compare-stock-report-trial-002",
      ],
    ]);
  });

  it("says how the comparator saw the outputs, and that its preference is an estimate", () => {
    const lines = markdown.split("\n");
    expect(readable(lines[lines.indexOf("## Blind comparison") + 2] ?? "")).toBe(
      `The comparator, gpt-5-mini, was shown the final answer and finished folder of both runs in each pair as A and B, in a seeded order, without being told which arm produced which, and chose the one that does the task better, or a tie. A preference is an estimate and does not change pass or fail. ${COVERAGE}.`,
    );
  });

  it("names the earlier version where the baseline is one, and shows a tie", () => {
    const earlier = report(
      evalInput(undefined, {
        blindCompared: true,
        clean: true,
        arms: ["with_skill", "previous_skill"],
      }),
    );
    expect(tableUnder(earlier, "### Preferences by case")).toEqual([
      ["Case", "With skill", "Previous version", "Tie", "No usable answer"],
      ["stock-report", "1", "0", "1", "1"],
    ]);
    expect(tableUnder(earlier, "### Every pair compared")[3]?.slice(1, 4)).toEqual([
      "3",
      "With skill",
      "tie",
    ]);
  });

  it("adds no row or section when nothing was compared blind", () => {
    const plain = report(evalInput());
    expect(setupOf(plain)).not.toHaveProperty("Blind comparison");
    expect(headingsOf(plain)).not.toContain("## Blind comparison");
  });
});

describe("reports that need a caution", () => {
  it("says an incomplete benchmark is incomplete, and lists only the trials that exist", () => {
    const input = evalInput();
    const markdown = report(input, summarizeAgain(input, input.trials.slice(0, 4)));
    expect(setupOf(markdown).Status).toBe(
      "**INCOMPLETE**: 4 of 6 planned trials recorded, 2 missing",
    );
    expect(caveatsOf(markdown)[0]).toEqual({
      kind: "Warning",
      text: "Incomplete: 4 of 6 planned trials have results. The numbers below cover only those.",
    });
    expect(tableUnder(markdown, "### Every trial")).toHaveLength(1 + 4);
    expect(markdown).not.toContain("### Invalid trials");
  });

  it("does not compare with a baseline that did not run", () => {
    const input = evalInput(undefined, { arms: ["with_skill"] });
    const markdown = report(input);
    expect(markdown).not.toContain("With skill compared with without");
    const [, ...rows] = tableUnder(markdown, "## Evaluation results");
    expect(rows).toHaveLength(9);
    expect(rows.map((row) => row[2])).toEqual(Array.from({ length: 9 }, () => "\u2013"));
    expect(tableUnder(markdown, "### By case")[1]).toEqual([
      "stock-report",
      "2/2 (100%)",
      "\u2013",
      "n/a",
      "none",
      "Make the stock report from inventory.csv",
    ]);
    expect(tableUnder(markdown, "## Six separate questions")[5]?.[1]).toBe(
      "Not measured: no without-skill baseline was run.",
    );
  });

  it("raises no caveat for a clean run", () => {
    const markdown = report(evalInput(undefined, { clean: true }));
    expect(caveatsOf(markdown)).toEqual([]);
    expect(markdown).toContain("## Read this first\n\nNo caveats were raised.\n\n## Six separate");
    expect(markdown).not.toContain("### Invalid trials");
    expect(markdown).not.toContain("**Warning:**");
  });

  it("says when the runtime reported no tokens or premium requests, instead of showing zero", () => {
    const markdown = report(evalInput(undefined, { clean: true, unreported: true }));
    expect(setupOf(markdown)["Premium requests"]).toBe("not reported by the runtime");
    const arms = Object.fromEntries(
      tableUnder(markdown, "## Evaluation results").map(([label = "", ...cells]) => [label, cells]),
    );
    expect(arms["Mean tokens (trials reporting)"]).toEqual(["n/a", "n/a"]);
    expect(arms["Premium requests (all trials)"]).toEqual(["not reported", "not reported"]);
    expect(tableUnder(markdown, "### With skill compared with without")[4]).toEqual([
      "Mean tokens",
      "n/a",
    ]);
    const tokens = tableUnder(markdown, "### Every trial")
      .slice(1)
      .map((row) => row[7]);
    expect(tokens).toEqual(Array.from({ length: 6 }, () => "n/a"));
  });

  it("counts forced and invalid trials apart from the matrix, and says when a case has no graded trial", () => {
    const input = forcedAndInvalidTriggerInput();
    const markdown = report(input);
    expect(input.summary.caveats.map((c) => c.code)).toEqual([
      "INVALID_TRIALS",
      "LOW_REPEATS",
      "FORCED_TRIALS",
      "FEW_TRIGGER_CASES",
      "NO_POSITIVE_TRIGGER_TRIALS",
    ]);
    expect(caveatsOf(markdown)).toEqual(
      input.summary.caveats.map((c) => ({ kind: severityOf(c.severity), text: c.message })),
    );
    expect(caveatsOf(markdown).map((c) => c.kind)).toEqual([
      "Warning",
      "Note",
      "Warning",
      "Note",
      "Warning",
    ]);

    const [metrics, matrix] = tablesUnder(markdown, "## Trigger results");
    expect(metrics).toEqual([
      ["Metric", "Value", "Basis"],
      ["Precision", "0%", "TP / (TP + FP) = 0 / 1"],
      ["Recall", "n/a", "TP / (TP + FN) = 0 / 0"],
      ["Specificity", "0%", "TN / (TN + FP) = 0 / 1"],
      ["F1", "n/a", "2 TP / (2 TP + FP + FN) = 0 / 1"],
    ]);
    expect(matrix).toEqual([
      ["", "Skill invoked", "Skill not invoked"],
      ["Should invoke", "TP 0", "FN 0"],
      ["Should not invoke", "FP 1", "TN 0"],
    ]);
    expect(markdown).toContain(
      "1 of 4 trials were graded. Forced trials (2) and invalid trials (1) are reported but never enter the matrix.",
    );
    expect(tableUnder(markdown, "### By case")).toEqual([
      [
        "Case",
        "Should invoke",
        "Invoked",
        "Not invoked",
        "Forced",
        "Invalid",
        "As expected",
        "Pattern",
        "Prompt",
      ],
      [
        "asks-for-report",
        "yes",
        "0",
        "0",
        "2",
        "0",
        "0/0",
        "no graded trials",
        "Which SKUs are below their reorder level?",
      ],
      [
        "unrelated",
        "no",
        "1",
        "0",
        "0",
        "1",
        "0/1",
        "always invoked",
        "Write a haiku about Mondays.",
      ],
    ]);
    expect(tableUnder(markdown, "### Invalid trials")).toEqual([
      ["Case", "Arm", "Trial", "Run status", "Why"],
      ["unrelated", "With skill", "1", "timed_out", "the run ended as timed_out"],
    ]);
    const trials = tableUnder(markdown, "### Every trial");
    expect(trials.map((row) => [row[0], row[2], row[4], row[5]])).toEqual([
      ["Case", "Trial", "Skill activation", "Result"],
      ["asks-for-report", "1", "forced", "forced"],
      ["asks-for-report", "2", "forced", "forced"],
      ["unrelated", "1", "unknown", "invalid, not scored"],
      ["unrelated", "2", "invoked", "FP"],
    ]);
  });

  it("names a trial that started and never finished", () => {
    const input = evalInput(undefined, { clean: true });
    expect(caveatsOf(report(input))).toEqual([]);
    const found = renderMarkdown(input.summary, {
      interrupted: ["stock-report/with_skill/trial-009"],
      warnings: ["A trial folder had an unexpected extra file."],
    });
    expect(caveatsOf(found)).toEqual([
      {
        kind: "Warning",
        text: "the trial in stock-report/with_skill/trial-009 started but never finished, so it is not counted.",
      },
      { kind: "Note", text: "A trial folder had an unexpected extra file." },
    ]);
  });
});

describe("the report is a pure function of its input", () => {
  it("gives the same text twice and leaves the summary and notes alone", () => {
    const input = evalInput(hostile);
    const before = JSON.stringify([input.summary, input.notes]);
    const first = report(input);
    expect(report(input)).toBe(first);
    expect(JSON.stringify([input.summary, input.notes])).toBe(before);
  });
});
