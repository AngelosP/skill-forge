import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { TranscriptText } from "../../src/evals/artifacts.ts";
import { buildAxes } from "../../src/reporting/axes.ts";
import {
  CONTENT_SECURITY_POLICY,
  MAX_EMBEDDED_PREVIEW_CHARS,
  MAX_EMBEDDED_TRANSCRIPT_CHARS,
  renderHtml,
} from "../../src/reporting/html.ts";
import type { OutputPreview, ReviewData } from "../../src/reporting/review-data.ts";
import { REVIEW_SCRIPT, REVIEW_SCRIPT_SOURCE } from "../../src/reporting/review-script.ts";
import type { Arm } from "../../src/schemas/run.ts";
import {
  escapedCanary,
  evalInput,
  forcedAndInvalidTriggerInput,
  hostile,
  KINDS,
  PIXEL_PNG_BASE64,
  previousVersionInput,
  previousVersionWithInvalidTrialInput,
  type RenderInput,
  reviewDataFor,
  sneaky,
  summarizeAgain,
  type Text,
  triggerInput,
  UNSAFE_CHARACTERS,
} from "../support/render-input.ts";

function page(input: RenderInput, summary = input.summary, review?: ReviewData): string {
  return renderHtml({
    summary,
    suite: input.suite,
    trials: input.trials,
    notes: input.notes,
    transcripts: input.transcripts,
    ...(review === undefined ? {} : { review }),
  });
}

/** The page with everything the review adds, with `text` in its free-text fields too. */
function reviewPage(input: RenderInput, text?: Text): string {
  return page(input, input.summary, reviewDataFor(input, text).review);
}

/** Each kind of page, without and with what the review adds. */
const PAGES = KINDS.flatMap(
  ([name, make]) =>
    [
      [name, (text?: Text) => page(make(text))],
      [`${name} with review data`, (text?: Text) => reviewPage(make(text), text)],
    ] as const,
);

/** Every tag with its attributes and none of the text, so pages compare by structure alone. */
function tagsOf(markup: string): string[] {
  return markup.match(/<[^>]*>/g) ?? [];
}

/** Attributes whose value is data from the record, escaped; their values are not structure. */
const DATA_ATTRIBUTES = /\s(data-[\w-]+|alt)="[^"]*"/g;

/**
 * The tags as `tagsOf` gives them, with data attribute values blanked and the links to saved
 * output copies left out: a path that is not a plain relative path gets no link, by design.
 */
function structureOf(markup: string): string[] {
  let inSavedLink = false;
  return tagsOf(markup).flatMap((tag) => {
    if (tag.startsWith('<a href="cases/')) {
      inSavedLink = true;
      return [];
    }
    if (tag === "</a>" && inSavedLink) {
      inSavedLink = false;
      return [];
    }
    return [tag.replace(DATA_ATTRIBUTES, ' $1=""')];
  });
}

function parseTag(tag: string): { closing: boolean; name: string; attributes: string[] } {
  const match = /^<(\/?)([a-zA-Z!][\w-]*)([^>]*)>$/.exec(tag);
  if (!match) throw new Error(`Not a tag: ${tag}`);
  return {
    closing: match[1] === "/",
    name: (match[2] ?? "").toLowerCase(),
    attributes: [...(match[3] ?? "").matchAll(/([\w-]+)(?:="[^"]*")?/g)].map((a) => a[1] ?? ""),
  };
}

function textOf(markup: string): string {
  return markup
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function count(markup: string, needle: string): number {
  return markup.split(needle).length - 1;
}

/** The markup from `start` up to the next `end` (or the last character); fails if `start` is missing. */
function slice(markup: string, start: string, end: string): string {
  const from = markup.indexOf(start);
  if (from === -1) throw new Error(`The page has no ${start}`);
  const to = markup.indexOf(end, from + start.length);
  return markup.slice(from, to === -1 ? undefined : to);
}

const caseSection = (markup: string, caseId: string) =>
  slice(markup, `<h3><code>${caseId}</code> `, "</section>");

const ARM_LABEL: Record<Arm, string> = {
  with_skill: "With skill",
  without_skill: "Without skill",
  previous_skill: "Previous version",
};

const card = (markup: string, arm: Arm, trial: number) =>
  slice(markup, `<h4>${ARM_LABEL[arm]}, trial ${trial} `, "</article>");

/** The <dt>/<dd> pairs in the order they appear. */
function factsOf(markup: string): [string, string][] {
  return [...markup.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/gs)].map((m) => [
    textOf(m[1] ?? ""),
    textOf(m[2] ?? ""),
  ]);
}

/** Each table row as the text of its cells; the header row comes first. */
function rowsOf(markup: string): string[][] {
  return [...markup.matchAll(/<tr>(.*?)<\/tr>/gs)].map((row) =>
    [...(row[1] ?? "").matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map((cell) =>
      textOf(cell[1] ?? ""),
    ),
  );
}

/** The part of a card under one `<h5>` heading, up to the next heading. */
const under = (cardMarkup: string, heading: string) =>
  slice(cardMarkup, `<h5>${heading}</h5>`, "<h5>");

const headline = (cardMarkup: string) => textOf(slice(cardMarkup, "<h4>", "</h4>"));

/** The class and label of the verdict pill in a card's heading; the class is its colour. */
function pillOf(cardMarkup: string): [string, string] {
  const match = /<span class="(pill[^"]*)">(.*?)<\/span>/s.exec(slice(cardMarkup, "<h4>", "</h4>"));
  if (!match) throw new Error("The card heading has no verdict pill");
  return [match[1] ?? "", textOf(match[2] ?? "")];
}

function runIdOf(input: RenderInput, arm: Arm, trial: number): string {
  const found = input.trials.find((t) => t.run.arm === arm && t.run.trial === trial);
  if (!found) throw new Error(`No ${arm} trial ${trial}`);
  return found.run.runId;
}

/** The order cards are embedded in, which is the order the transcript budget is spent in. */
const PAGE_ORDER: [Arm, number][] = [
  ["with_skill", 1],
  ["without_skill", 1],
  ["with_skill", 2],
  ["without_skill", 2],
  ["with_skill", 3],
  ["without_skill", 3],
];

/** Replaces the transcripts of the first trials, in page order. */
function withTranscripts(input: RenderInput, texts: (TranscriptText | null)[]): RenderInput {
  const transcripts = new Map(input.transcripts);
  for (const [index, text] of texts.entries()) {
    const entry = PAGE_ORDER[index];
    if (entry) transcripts.set(runIdOf(input, entry[0], entry[1]), text);
  }
  return { ...input, transcripts };
}

const TRACE = "<summary>Tool and activity trace</summary>";
const OVER_BUDGET = "this report reached its size limit";
const NO_TRANSCRIPT = "No transcript was recorded for this trial.";

function transcriptStates(markup: string): string[] {
  const stock = caseSection(markup, "stock-report");
  return PAGE_ORDER.map(([arm, trial]) => {
    const c = card(stock, arm, trial);
    if (c.includes(TRACE)) return "embedded";
    if (c.includes(OVER_BUDGET)) return "over budget";
    if (c.includes(NO_TRANSCRIPT)) return "none";
    throw new Error(`${arm} trial ${trial} has no transcript block`);
  });
}

const ALLOWED_TAGS = new Set([
  "!doctype",
  "a",
  "article",
  "body",
  "button",
  "code",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "fieldset",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "head",
  "html",
  "img",
  "input",
  "label",
  "legend",
  "li",
  "main",
  "meta",
  "nav",
  "noscript",
  "option",
  "p",
  "pre",
  "script",
  "section",
  "select",
  "span",
  "strong",
  "style",
  "summary",
  "table",
  "tbody",
  "td",
  "textarea",
  "th",
  "thead",
  "title",
  "tr",
  "ul",
]);
const ALLOWED_ATTRIBUTES = new Set([
  "accept",
  "alt",
  "aria-live",
  "charset",
  "class",
  "content",
  "data-benchmark-id",
  "data-case-id",
  "data-review",
  "data-skill",
  "data-snapshot-sha256",
  "for",
  "href",
  "http-equiv",
  "id",
  "lang",
  "maxlength",
  "name",
  "rows",
  "scope",
  "selected",
  "src",
  "type",
  "value",
]);
const VOID_TAGS = new Set(["meta", "!doctype", "img", "input"]);

describe("the page structure does not depend on the text", () => {
  for (const [name, render] of PAGES) {
    it(`${name}: hostile markup and control characters leave the tags and attributes unchanged`, () => {
      const expected = structureOf(render());
      expect(expected.length).toBeGreaterThan(100);
      expect(structureOf(render(hostile))).toEqual(expected);
      expect(structureOf(render(sneaky))).toEqual(expected);
    });

    it(`${name}: uses only a fixed set of tags and attributes`, () => {
      for (const tag of tagsOf(render(hostile)).map(parseTag)) {
        expect(ALLOWED_TAGS.has(tag.name), `<${tag.name}> is not an allowed tag`).toBe(true);
        if (tag.name === "!doctype") continue;
        for (const attribute of tag.attributes) {
          expect(
            ALLOWED_ATTRIBUTES.has(attribute),
            `${attribute} is not an allowed attribute`,
          ).toBe(true);
        }
      }
    });

    it(`${name}: every tag is closed in order`, () => {
      const stack: string[] = [];
      for (const tag of tagsOf(render(hostile)).map(parseTag)) {
        if (VOID_TAGS.has(tag.name)) continue;
        if (!tag.closing) {
          stack.push(tag.name);
          continue;
        }
        expect(stack.pop(), `</${tag.name}> closes a tag that is not open`).toBe(tag.name);
      }
      expect(stack).toEqual([]);
    });

    it(`${name}: links point only at places inside the page or saved copies in its folder`, () => {
      for (const markup of [render(), render(hostile)]) {
        const ids = [...markup.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1]);
        const links = [...markup.matchAll(/\shref="([^"]*)"/g)].map((m) => m[1] ?? "");
        expect(new Set(ids).size, "ids must be unique").toBe(ids.length);
        expect(links.length).toBeGreaterThan(0);
        for (const link of links) {
          if (link.startsWith("#")) {
            expect(ids, `${link} has no target`).toContain(link.slice(1));
            continue;
          }
          const segments = link.split("/");
          expect(segments[0], `${link} leaves the page`).toBe("cases");
          expect(link, `${link} could name a scheme`).not.toContain(":");
          for (const segment of segments.map(decodeURIComponent)) {
            expect(["", ".", ".."], `${link} has an unsafe segment`).not.toContain(segment);
            expect(segment, `${link} has a hidden separator`).not.toMatch(/[\\/]/);
          }
        }
      }
    });
  }
});

describe("escaping", () => {
  it("shows every free-text field of an evaluation, with the five reserved characters escaped", () => {
    const input = evalInput(hostile);
    const markup = page(input);
    const missing = input.labels.filter((label) => !markup.includes(escapedCanary(label)));
    // The snapshot path stays in run.json; it is the one field the page leaves out.
    expect(missing).toEqual(["skillPath"]);
    expect(input.labels.length).toBeGreaterThan(30);
    expect(markup).not.toContain("<i ");
    expect(markup).not.toContain('onclick="x"');
    expect(markup).not.toContain("data-a='b'");
  });

  it("escapes the baseline name and store id without changing markup or admitting controls", () => {
    const baselineOnly = page(
      previousVersionInput((label, value) =>
        label === "baselineName" || label === "storeSnapshotId" ? hostile(label, value) : value,
      ),
    );
    expect(tagsOf(baselineOnly)).toEqual(tagsOf(page(previousVersionInput())));
    const markup = page(previousVersionInput(hostile));
    expect(structureOf(markup)).toEqual(structureOf(page(previousVersionInput())));
    for (const label of ["baselineName", "storeSnapshotId"]) {
      expect(markup).toContain(`<code>${escapedCanary(label)}</code>`);
    }
    const controls = page(previousVersionInput(sneaky));
    expect(UNSAFE_CHARACTERS.test(controls)).toBe(false);
    expect(controls).toContain("storeSnapshotId\\u{1b}[31m\\u{202e}\\u{7}\\u{85}end");
  });

  it("shows every free-text field of a trigger test, escaped", () => {
    const input = triggerInput(hostile);
    const markup = page(input);
    expect(input.labels.filter((label) => !markup.includes(escapedCanary(label)))).toEqual([]);
    expect(markup).not.toContain("<i ");
  });

  it("shows the grader model, the rubric criterion and its verdict, escaped", () => {
    const input = evalInput(hostile, { modelGraded: true });
    const markup = page(input);
    const missing = input.labels.filter((label) => !markup.includes(escapedCanary(label)));
    expect(missing).toEqual(["skillPath"]);
    expect(input.labels).toEqual(
      expect.arrayContaining(["rubricId", "graderModel", "rubricReason"]),
    );
    expect(markup).not.toContain("<i ");
  });

  it("shows the comparator model, its reasoning and its errors, escaped", () => {
    const input = evalInput(hostile, { blindCompared: true });
    const markup = page(input);
    const missing = input.labels.filter((label) => !markup.includes(escapedCanary(label)));
    expect(missing).toEqual(["skillPath"]);
    expect(input.labels).toEqual(
      expect.arrayContaining(["comparatorModel", "comparisonReasoning", "comparisonError"]),
    );
    expect(markup).not.toContain("<i ");
  });

  it("makes control characters and text-direction overrides visible instead of printing them", () => {
    const input = evalInput(sneaky);
    const markup = page(input);
    expect(UNSAFE_CHARACTERS.test(markup)).toBe(false);
    const tail = "\\u{1b}[31m\\u{202e}\\u{7}\\u{85}end";
    const missing = input.labels.filter((label) => !markup.includes(`${label}${tail}`));
    expect(missing).toEqual(["skillPath"]);
  });

  for (const [name, make] of KINDS) {
    it(`${name}: shows every free-text field of the review data, escaped or made visible`, () => {
      const input = make(hostile);
      const { review, labels } = reviewDataFor(input, hostile);
      const markup = page(input, input.summary, review);
      expect(labels.filter((label) => !markup.includes(escapedCanary(label)))).toEqual([]);
      expect(labels.length).toBeGreaterThan(10);
      expect(markup).not.toContain("<i ");

      const quiet = make(sneaky);
      const sneakyMarkup = page(quiet, quiet.summary, reviewDataFor(quiet, sneaky).review);
      expect(UNSAFE_CHARACTERS.test(sneakyMarkup)).toBe(false);
    });
  }
});

describe("the page cannot run anything or reach anywhere", () => {
  it("sets a policy that allows only its own script, inline style and data images, before any content", () => {
    const markup = page(evalInput());
    const directives = Object.fromEntries(
      CONTENT_SECURITY_POLICY.split(";").map((part) => {
        const [name = "", ...sources] = part.trim().split(/\s+/);
        return [name, sources];
      }),
    );
    expect(directives["default-src"]).toEqual(["'none'"]);
    for (const name of ["connect-src", "frame-src", "object-src", "font-src", "worker-src"]) {
      expect(directives[name], `${name} must not be opened up`).toBeUndefined();
    }
    expect(directives["script-src"]).toEqual([REVIEW_SCRIPT_SOURCE]);
    expect(directives["style-src"]).toEqual(["'unsafe-inline'"]);
    expect(directives["img-src"]).toEqual(["data:"]);
    expect(directives["form-action"]).toEqual(["'none'"]);
    expect(directives["base-uri"]).toEqual(["'none'"]);

    const policy = markup.indexOf('<meta http-equiv="Content-Security-Policy"');
    expect(markup.slice(policy)).toContain(`content="${CONTENT_SECURITY_POLICY}">`);
    expect(markup.indexOf('<meta charset="utf-8">')).toBeGreaterThan(-1);
    expect(markup.indexOf('<meta charset="utf-8">')).toBeLessThan(policy);
    expect(policy).toBeLessThan(markup.indexOf("<style>"));
    expect(policy).toBeLessThan(1024);
  });

  it("allows exactly the script it embeds, which cannot end its own element early", () => {
    const digest = createHash("sha256").update(REVIEW_SCRIPT, "utf8").digest("base64");
    expect(REVIEW_SCRIPT_SOURCE).toBe(`'sha256-${digest}'`);
    expect(REVIEW_SCRIPT).not.toMatch(/<\/script|<!--|<script/i);
    expect(REVIEW_SCRIPT).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|import\(/,
    );
  });

  for (const [name, render] of PAGES) {
    it(`${name}: runs only its review script, with no frame, form or external reference`, () => {
      const markup = render();
      const names = tagsOf(markup).map((tag) => parseTag(tag).name);
      for (const forbidden of [
        "link",
        "iframe",
        "object",
        "embed",
        "form",
        "base",
        "svg",
        "video",
        "audio",
      ]) {
        expect(names.includes(forbidden), `<${forbidden}> must not appear`).toBe(false);
      }
      const scripts = [...markup.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
      expect(scripts).toHaveLength(1);
      expect(scripts[0]?.[1]).toBe("");
      expect(scripts[0]?.[2]).toBe(REVIEW_SCRIPT);
      const sources = [...markup.matchAll(/\ssrc="([^"]*)"/g)].map((m) => m[1] ?? "");
      for (const source of sources) {
        expect(source).toMatch(/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/);
      }
      const outsideScript = markup.replace(REVIEW_SCRIPT, "");
      expect(outsideScript).not.toMatch(/https?:\/\/|javascript:|\son[a-z]+=/i);
    });
  }
});

describe("an evaluation page", () => {
  const input = evalInput();
  const markup = page(input);
  const stock = caseSection(markup, "stock-report");

  it("says what ran, with the skill and suite hashes shortened", () => {
    const overview = factsOf(slice(markup, '<dl class="facts">', "</dl>"));
    expect(Object.fromEntries(overview)).toMatchObject({
      Kind: "A/B evaluation",
      Status: "complete: 6 trials recorded",
      Skill: "demo-skill, SKILL.md sha256 bbbbbbbbbbbb",
      Suite: "demo-suite, sha256 cccccccccccc",
      Model: "claude-haiku-4.5",
      Runtime: "SDK 1.0.34, runtime 1.0.112, protocol 3",
      "Premium requests": "1.98 (reported by 6 of 6 trials)",
    });
    expect(overview.map(([key]) => key)).toEqual([
      "Kind",
      "Status",
      "Skill",
      "Suite",
      "Model",
      "Runtime",
      "Settings",
      "Premium requests",
      "Started",
      "Report generated",
      "Tool",
    ]);
  });

  it("says when the skill was injected into the trials", () => {
    const settingsOf = (summary: typeof input.summary) =>
      Object.fromEntries(factsOf(slice(page(input, summary), '<dl class="facts">', "</dl>")))
        .Settings;
    const settings = { ...input.summary.settings, activationMode: "forced" as const };
    expect(settingsOf(input.summary)).not.toContain("activation");
    expect(settingsOf({ ...input.summary, settings })).toBe(
      "3 repeats, seed 7, concurrency 1, timeout 180.0 s, arms with_skill, without_skill, activation forced, selection cases: stock-report; tags: report",
    );
  });

  it("raises each caveat as a notice, warnings apart from notes", () => {
    const notices = [
      ...markup.matchAll(/<div class="(notice[^"]*)"><strong>(Warning|Note):<\/strong>/g),
    ].map((m) => [m[2], m[1]]);
    expect(notices.length).toBeGreaterThanOrEqual(5);
    for (const [label, className] of notices) {
      expect(className).toBe(label === "Warning" ? "notice" : "notice info");
    }
    const text = textOf(slice(markup, '<h2 id="overview">', "<dl"));
    expect(text).toContain("1 of 6 trials was invalid and is left out of every rate");
    expect(text).toContain("1 trial had permission requests denied (shell ×1)");
    expect(text).toContain("1 trial deleted files that were part of the fixture.");
    expect(text).toContain(
      "the trial in stock-report/with_skill/trial-004 started but never finished, so it is not counted.",
    );
    expect(text).toContain("A trial folder had an unexpected extra file.");
  });

  it("shows the six questions separately, each with its answer and its basis", () => {
    const table = rowsOf(slice(markup, '<h2 id="questions">', '<h2 id="results">'));
    const axes = buildAxes(input.summary);
    expect(axes).toHaveLength(6);
    expect(table).toEqual([
      ["Question", "Answer", "Basis and limits"],
      ...axes.map((axis) => [axis.question, axis.answer, axis.evidence]),
    ]);
  });

  it("counts the invalid trial apart from the failures", () => {
    const arms = Object.fromEntries(
      rowsOf(slice(markup, "<h3>Evaluation results</h3>", "<h3>"))
        .slice(1)
        .map(([label, ...cells]) => [label, cells]),
    );
    expect(arms.Trials).toEqual(["3", "3"]);
    expect(arms["Scored (valid)"]).toEqual(["2", "3"]);
    expect(arms["Invalid, not scored"]).toEqual(["1", "0"]);
    expect(arms["Passed every check"]).toEqual(["2/2 (100%)", "0/3 (0%)"]);
    expect(arms["Skill activation (all trials)"]).toEqual([
      "invoked 2, not invoked 0, forced 0, unknown 1",
      "invoked 0, not invoked 3, forced 0, unknown 0",
    ]);

    const invalid = rowsOf(slice(markup, "<h3>Invalid trials</h3>", "<section"));
    expect(invalid).toEqual([
      ["Case", "Arm", "Trial", "Run status", "Why"],
      ["stock-report", "With skill", "3", "timed_out", "the run ended as timed_out"],
    ]);
  });

  it("compares the two arms as differences, with the score difference signed like the others", () => {
    const comparison = Object.fromEntries(
      rowsOf(slice(markup, "<h3>With skill compared with without</h3>", "<h3>")).slice(1),
    );
    expect(comparison["Pass rate"]).toBe("+100 pp");
    expect(comparison["Mean score"]).toBe("+0.50");
    expect(comparison["Paired (case, trial) comparisons"]).toContain("1 could not be paired");
  });

  it("describes the case and what is expected of it", () => {
    const header = slice(stock, "<h3>", "<article");
    expect(tagsOf(header).slice(0, 5)).toEqual([
      "<h3>",
      "<code>",
      "</code>",
      '<span class="pill">',
      "</span>",
    ]);
    expect(textOf(header)).toContain("stock-report execution#report");
    expect(textOf(header)).toContain("Builds the stock report from the inventory.");
    expect(textOf(header)).toContain("Make the stock report from inventory.csv");
    expect(textOf(header)).toContain("produces report.json");
    expect(textOf(header)).toContain(
      "has-report (file-exists) on report.json the report file exists",
    );
    expect(textOf(header)).toContain("Fixture: fixtures/inventory");
  });

  it("puts the two arms of each trial side by side, trial by trial", () => {
    expect(count(stock, '<div class="pair">')).toBe(3);
    const headlines = [...stock.matchAll(/<h4>(.*?)<\/h4>/gs)].map((m) => textOf(m[1] ?? ""));
    expect(headlines).toEqual([
      "With skill, trial 1 ✓ passed every check",
      "Without skill, trial 1 ✗ failed a check",
      "With skill, trial 2 ✓ passed every check",
      "Without skill, trial 2 ✗ failed a check",
      "With skill, trial 3 invalid",
      "Without skill, trial 3 ✗ failed a check",
    ]);
  });

  it("introduces the cards as two arms side by side, judged by the checks alone", () => {
    const intro = textOf(slice(markup, '<h2 id="cases">', "<section>"));
    expect(intro).toContain("The two arms of a trial sit side by side.");
    expect(intro).toContain("a result comes only from the checks");
  });

  it("colours each verdict: green when every check passed, red when one failed, amber when not scored", () => {
    const pills = PAGE_ORDER.map(([arm, trial]) => pillOf(card(stock, arm, trial)));
    expect(pills).toEqual([
      ["pill good", "✓ passed every check"],
      ["pill bad", "✗ failed a check"],
      ["pill good", "✓ passed every check"],
      ["pill bad", "✗ failed a check"],
      ["pill warn", "invalid"],
      ["pill bad", "✗ failed a check"],
    ]);
  });

  describe("a passing trial with the skill", () => {
    const c = card(stock, "with_skill", 1);

    it("uses the singular when there is a single permission request or tool call", () => {
      const trials = input.trials.map((t) =>
        t.run.arm === "with_skill" && t.run.trial === 1
          ? {
              ...t,
              run: {
                ...t.run,
                permissions: { ...t.run.permissions, total: 1, approved: 1, rejected: 0 },
                toolCalls: { total: 1, failed: 1, byTool: { view: 1 } },
              },
            }
          : t,
      );
      const single = card(caseSection(page({ ...input, trials }), "stock-report"), "with_skill", 1);
      expect(textOf(under(single, "Permissions and tools"))).toContain(
        "1 permission request: 1 approved, 0 rejected. 1 tool call, 1 failed: view ×1.",
      );
    });
    it("lists its facts in a fixed order", () => {
      expect(factsOf(c)).toEqual([
        ["Run status", "completed"],
        ["Valid for scoring", "yes"],
        ["Skill activation", "invoked: The model invoked the skill on its own."],
        ["Skill files read", "references/guide.md"],
        ["Result", "2 of 2 checks passed"],
        ["Time, tokens, premium", "10.0 s, 1,200 tokens, 0.33 premium requests"],
        ["Hashes", "prompt cccccccccccc, skill aaaaaaaaaaaa, fixture n/a"],
      ]);
    });

    it("shows the skill.invoked event with its identity, turn and time", () => {
      expect(rowsOf(under(c, "skill.invoked events"))).toEqual([
        ["Skill", "How", "Event", "Turn", "Time", "As expected", "Content sha256"],
        [
          "demo-skill",
          "agent-invoked",
          "evt-1",
          "1",
          "2026-11-15T10:00:03.000Z",
          "yes",
          "bbbbbbbbbbbb",
        ],
      ]);
      expect(textOf(under(c, "skill.invoked events"))).toContain(
        "The runtime's own skill list agrees.",
      );
    });

    it("shows each check with its evidence, the files and the tool use", () => {
      expect(rowsOf(under(c, "Checks"))).toEqual([
        ["Check", "Type", "Result", "Detail"],
        ["artifact:report.json", "expected-artifact", "✓ passed", "report.json was found"],
        ["has-report", "file-exists", "✓ passed", "report.json was found"],
      ]);
      expect(rowsOf(under(c, "Files"))).toEqual([
        ["File", "Status", "Bytes", "sha256"],
        ["report.json", "created", "1,234", "aaaaaaaaaaaa"],
      ]);
      expect(textOf(under(c, "Permissions and tools"))).toContain(
        "3 permission requests: 3 approved, 0 rejected. 3 tool calls, 0 failed: view ×2, create ×1.",
      );
      const problems = [
        ...slice(c, "<h5>Errors and warnings</h5>", "</ul>").matchAll(/<li>(.*?)<\/li>/gs),
      ];
      expect(problems.map((m) => textOf(m[1] ?? ""))).toEqual([
        "warning: an unrequested file was written",
      ]);
    });

    it("embeds the transcript under a collapsed heading", () => {
      expect(c).toContain(`<details>${TRACE}<pre>`);
      expect(textOf(c)).toContain("The model read inventory.csv and wrote report.json.");
    });
  });

  describe("a failing trial without the skill", () => {
    it("has no skill files line, no skill.invoked event, and the failed check with its detail", () => {
      const c = card(stock, "without_skill", 1);
      expect(factsOf(c).map(([key]) => key)).toEqual([
        "Run status",
        "Valid for scoring",
        "Skill activation",
        "Result",
        "Time, tokens, premium",
        "Hashes",
      ]);
      expect(Object.fromEntries(factsOf(c))).toMatchObject({
        "Skill activation": "not invoked: No skill.invoked event was recorded.",
        Result: "1 of 2 checks passed",
      });
      expect(textOf(under(c, "skill.invoked events"))).toContain(
        "No skill.invoked event was recorded.",
      );
      expect(rowsOf(under(c, "Checks"))[2]).toEqual([
        "has-report",
        "file-exists",
        "✗ failed",
        "report.json is missing",
      ]);
      expect(textOf(under(c, "Files"))).toContain("The run created or changed no files.");
    });

    it("lists the permission request that was refused", () => {
      expect(rowsOf(under(card(stock, "without_skill", 1), "Permissions and tools"))).toEqual([
        ["Kind", "Target", "Reason"],
        ["shell", "rm -rf /", "shell commands are not allowed"],
      ]);
    });

    it("names the fixture file it deleted", () => {
      expect(textOf(under(card(stock, "without_skill", 2), "Files"))).toContain(
        "Fixture files deleted: inventory.csv",
      );
    });
  });

  describe("an invalid trial", () => {
    const c = card(stock, "with_skill", 3);

    it("is marked invalid and not scored, never as a failed check", () => {
      expect(headline(c)).toBe("With skill, trial 3 invalid");
      expect(Object.fromEntries(factsOf(c))).toMatchObject({
        "Run status": "timed_out",
        "Valid for scoring": "no: the run ended as timed_out",
        Result: "not scored: the trial is invalid",
        "Skill activation": "unknown: The run ended before the skill could be observed.",
      });
      expect(c).not.toContain("failed a check");
      expect(c).not.toContain("<h5>Checks</h5>");
    });

    it("shows the error and says there was no transcript", () => {
      expect(textOf(under(c, "Errors and warnings"))).toContain(
        "TIMEOUT: the run did not finish in time",
      );
      expect(textOf(c)).toContain(NO_TRANSCRIPT);
    });
  });
});

describe("a previous-version evaluation page", () => {
  it("identifies the baseline and shows the labelled comparison and trial cards", () => {
    const markup = page(previousVersionInput());
    expect(factsOf(markup)).toContainEqual([
      "New version",
      "demo-skill, SKILL.md sha256 bbbbbbbbbbbb",
    ]);
    expect(factsOf(markup)).toContainEqual([
      "Previous version",
      "demo-skill, store snapshot demo-skill-20261114-abcd, snapshot sha256 cccccccccccc",
    ]);
    const arms = rowsOf(slice(markup, "<h3>Evaluation results</h3>", "<h3>"));
    expect(arms[0]).toEqual(["", "New version", "Previous version"]);
    expect(arms).toContainEqual(["Passed every check", "3/5 (60%)", "2/5 (40%)"]);
    const comparison = rowsOf(
      slice(markup, "<h3>New version compared with previous version</h3>", "<h2"),
    );
    expect(comparison[0]).toEqual(["", "Difference (new minus previous)"]);
    expect(comparison).toContainEqual(["Pass rate", "+20 pp"]);
    expect(comparison).toContainEqual([
      "Paired (case, trial) comparisons",
      "5 pairs: only the new version passed 2, only the previous version passed 1, both passed 1, neither passed 1; 0 could not be paired",
    ]);
    expect(markup).toContain("Did the new version beat the previous version?");
    expect(markup).toContain("<h4>New version, trial 1 ");
    expect(markup).toContain("<h4>Previous version, trial 1 ");
    expect(markup).not.toContain("Without skill");
    expect(comparison).toContainEqual([
      "Case",
      "New version",
      "Previous version",
      "Difference",
      "Checks that failed (new version)",
    ]);
    expect(markup).toContain(
      '<p class="muted">The two arms of a trial sit side by side. Nothing here is marked as passed on the strength of a final answer: a result comes only from the checks.</p>',
    );
    const previousCard = card(caseSection(markup, "stock-report"), "previous_skill", 1);
    expect(factsOf(previousCard)).toContainEqual(["Skill files read", "references/guide.md"]);
  });

  it.each([
    ["previous_skill", "Previous version"],
    ["with_skill", "New version"],
  ] as const)("labels an invalid %s trial as %s and gives its reason", (arm, label) => {
    const markup = page(previousVersionWithInvalidTrialInput(arm));
    const invalid = slice(markup, "<h3>Invalid trials</h3>", '<h2 id="cases">');
    expect(rowsOf(invalid)).toEqual([
      ["Case", "Arm", "Trial", "Run status", "Why"],
      [
        "stock-report",
        label,
        "2",
        "completed",
        'an unexpected skill "other-skill" was activated (<sandbox>/other-skill/SKILL.md)',
      ],
    ]);
    expect(invalid).not.toContain("With skill");
  });
});

describe("a trigger test page", () => {
  const input = triggerInput();
  const markup = page(input);

  it("shows the metrics with their formulas, the matrix and a row per case", () => {
    const results = slice(markup, "<h3>Trigger results</h3>", '<h2 id="cases">');
    expect(markup).not.toContain("<h3>Evaluation results</h3>");
    expect(rowsOf(results)).toEqual([
      ["Metric", "Value", "Basis"],
      ["Precision", "100%", "TP / (TP + FP) = 1 / 1"],
      ["Recall", "50%", "TP / (TP + FN) = 1 / 2"],
      ["Specificity", "100%", "TN / (TN + FP) = 2 / 2"],
      ["F1", "67%", "2 TP / (2 TP + FP + FN) = 2 / 3"],
      ["", "Skill invoked", "Skill not invoked"],
      ["Should invoke", "TP 1", "FN 1"],
      ["Should not invoke", "FP 0", "TN 2"],
      [
        "Case",
        "Should invoke",
        "Invoked",
        "Not invoked",
        "Forced",
        "Invalid",
        "As expected",
        "Pattern",
      ],
      ["asks-for-report", "yes", "1", "1", "0", "0", "1/2", "mixed"],
      ["unrelated", "no", "0", "2", "0", "0", "2/2", "never"],
    ]);
  });

  it("explains each trial's outcome and what was expected of the case", () => {
    const positive = caseSection(markup, "asks-for-report");
    expect(textOf(positive)).toContain("Expected: the skill should be invoked.");
    expect(headline(card(positive, "with_skill", 1))).toBe("With skill, trial 1 TP");
    expect(headline(card(positive, "with_skill", 2))).toBe("With skill, trial 2 FN");
    expect(pillOf(card(positive, "with_skill", 1))).toEqual(["pill good", "TP"]);
    expect(pillOf(card(positive, "with_skill", 2))).toEqual(["pill bad", "FN"]);
    expect(Object.fromEntries(factsOf(card(positive, "with_skill", 2)))).toMatchObject({
      Result: "FN: the skill was expected but was not invoked",
    });

    const negative = caseSection(markup, "unrelated");
    expect(textOf(negative)).toContain("Expected: the skill should not be invoked.");
    expect(headline(card(negative, "with_skill", 1))).toBe("With skill, trial 1 TN");
    expect(pillOf(card(negative, "with_skill", 1))).toEqual(["pill good", "TN"]);
    expect(count(markup, "<h4>Without skill")).toBe(0);
    expect(markup).not.toContain("<h5>Checks</h5>");
  });

  it("introduces single trials, judged by the runtime's skill events and not by checks", () => {
    const intro = textOf(slice(markup, '<h2 id="cases">', "<section>"));
    expect(intro).toContain("Each card is one trial.");
    expect(intro).not.toContain("two arms");
    expect(intro).toContain("a trigger result comes only from the runtime's skill.invoked events");
    expect(intro).not.toContain("only from the checks");
  });

  it("leaves out a case that has no recorded trial", () => {
    const some = input.trials.filter((t) => t.run.evalId === "asks-for-report");
    const partial = page(input, summarizeAgain(input, some));
    expect(partial).toContain("<h3><code>asks-for-report</code> ");
    expect(partial).not.toContain("<h3><code>unrelated</code> ");
  });
});

describe("a page with rubric criteria graded by a model", () => {
  const input = evalInput(undefined, { modelGraded: true });
  const markup = page(input);
  const stock = caseSection(markup, "stock-report");

  it("names the grader and what its sessions cost, apart from the trials' cost", () => {
    const overview = Object.fromEntries(factsOf(slice(markup, '<dl class="facts">', "</dl>")));
    expect(overview["Model grading"]).toBe(
      "gpt-5-mini: 5 grading sessions, 5 with a usable verdict; 1.65 premium requests (reported by 5 of 5 sessions), not counted in the trials' cost",
    );
    expect(overview["Premium requests"]).toBe("1.98 (reported by 6 of 6 trials)");
    expect(textOf(markup)).toContain(
      "Note: 5 rubric verdicts were given by gpt-5-mini, not checked by a program",
    );
  });

  it("marks a failed rubric criterion as model-graded, in the case table and in the trial", () => {
    expect(rowsOf(markup)).toContainEqual([
      "stock-report",
      "1/2 (50%)",
      "0/3 (0%)",
      "+50 pp",
      "clear-summary (model-graded, 1/2)",
    ]);
    const failed = card(stock, "with_skill", 2);
    expect(rowsOf(under(failed, "Checks")).at(-1)).toEqual([
      "clear-summary",
      "rubric (model-graded)",
      "\u2717 failed",
      "It has no summary.",
    ]);
  });

  it("names the session that graded a trial, and none for a trial that was not graded", () => {
    const graded = input.trials.find((t) => t.run.arm === "with_skill" && t.run.trial === 2);
    const record =
      graded?.grading.kind === "execution" ? graded.grading.modelGrader?.record : undefined;
    expect(record).toBeDefined();
    const facts = factsOf(card(stock, "with_skill", 2));
    expect(facts.map(([key]) => key)).toEqual([
      "Run status",
      "Valid for scoring",
      "Skill activation",
      "Skill files read",
      "Result",
      "Rubric graded by",
      "Time, tokens, premium",
      "Hashes",
    ]);
    expect(Object.fromEntries(facts)["Rubric graded by"]).toBe(
      `gpt-5-mini in a separate session (completed, verdict used, 2.0 s, 0.33 premium requests); record ${record}`,
    );
    const timedOut = factsOf(card(stock, "with_skill", 3)).map(([key]) => key);
    expect(timedOut).not.toContain("Rubric graded by");
  });

  it("adds no grading fact when nothing was graded by a model", () => {
    expect(markup).toContain("<dt>Model grading</dt>");
    expect(page(evalInput())).not.toContain("Model grading");
  });
});

describe("a page with the two arms' outputs compared blind", () => {
  const markup = page(evalInput(undefined, { blindCompared: true }));
  const COVERAGE =
    "2 pairs scored in both arms: 1 compared, 1 with no usable answer; 2 comparison sessions, 0.66 premium requests (reported by 2 of 2 sessions), not counted in the trials' cost";

  it("names the comparator and what its sessions cost, apart from the trials' cost", () => {
    const overview = Object.fromEntries(factsOf(slice(markup, '<dl class="facts">', "</dl>")));
    expect(overview["Blind comparison"]).toBe(`gpt-5-mini: ${COVERAGE}`);
    expect(textOf(markup)).toContain(
      "Note: 1 pair of outputs was compared blind by gpt-5-mini, which preferred the output with the skill in 1,",
    );
  });

  it("follows the evaluation results with what the comparator preferred, by case and pair by pair", () => {
    const results = slice(markup, '<h2 id="results">', '<h2 id="cases">');
    const section = slice(results, "<h3>Blind comparison</h3>", "<h3>Invalid trials</h3>");
    expect(results.indexOf("<h3>Evaluation results</h3>")).toBeLessThan(
      results.indexOf("<h3>Blind comparison</h3>"),
    );
    expect(textOf(slice(section, "<p>", "</p>"))).toBe(
      `The comparator, gpt-5-mini, was shown the final answer and finished folder of both runs in each pair as A and B, in a seeded order, without being told which arm produced which, and chose the one that does the task better, or a tie. A preference is an estimate and does not change pass or fail. ${COVERAGE}.`,
    );
    expect(rowsOf(section)).toEqual([
      ["Case", "With skill", "Without skill", "Tie", "No usable answer"],
      ["stock-report", "1", "0", "0", "1"],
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

  it("adds no fact or section when nothing was compared blind", () => {
    const plain = page(evalInput());
    expect(plain).not.toContain("Blind comparison");
  });
});

describe("pages that need a caution", () => {
  it("says an incomplete benchmark is incomplete, and shows only the trials that exist", () => {
    const input = evalInput();
    const markup = page(input, summarizeAgain(input, input.trials.slice(0, 4)));
    expect(Object.fromEntries(factsOf(markup))).toMatchObject({
      Status: "INCOMPLETE: 4 of 6 planned trials recorded, 2 missing",
    });
    expect(textOf(slice(markup, "<h1>", "</h1>"))).toBe("Skillforge benchmark incomplete");
    expect(textOf(markup)).toContain(
      "Incomplete: 4 of 6 planned trials have results. The numbers below cover only those.",
    );
    expect(count(markup, '<article class="trial">')).toBe(4);
  });

  it("does not compare with a baseline that did not run", () => {
    const input = evalInput(undefined, { arms: ["with_skill"] });
    const markup = page(input);
    expect(markup).not.toContain("With skill compared with without");
    expect(count(markup, "<h4>Without skill")).toBe(0);
    expect(count(markup, '<article class="trial">')).toBe(3);
    const answer = buildAxes(input.summary)[4];
    expect(answer?.answer).toBe("Not measured: no without-skill baseline was run.");
    expect(textOf(markup)).toContain(answer?.answer ?? "");
    const intro = textOf(slice(markup, '<h2 id="cases">', "<section>"));
    expect(intro).toContain("Each card is one trial.");
    expect(intro).not.toContain("two arms");
    expect(intro).toContain("a result comes only from the checks");
  });

  it("raises no caveat for a clean run", () => {
    const markup = page(evalInput(undefined, { clean: true }));
    expect(textOf(slice(markup, '<h2 id="overview">', "<dl")).trim()).toBe(
      "Read this first\nNo caveats were raised.",
    );
    expect(markup).not.toContain("<h3>Invalid trials</h3>");
    expect(markup).not.toContain("Warning:");
  });

  it("says when the runtime reported no tokens or premium requests, instead of showing zero", () => {
    const markup = page(evalInput(undefined, { clean: true, unreported: true }));
    expect(Object.fromEntries(factsOf(markup))).toMatchObject({
      "Premium requests": "not reported by the runtime",
    });
    const c = card(caseSection(markup, "stock-report"), "with_skill", 1);
    expect(Object.fromEntries(factsOf(c))).toMatchObject({
      "Time, tokens, premium": "10.0 s, tokens not reported, premium requests not reported",
    });
    expect(c).not.toMatch(/\d tokens/);
    expect(c).not.toMatch(/\d premium requests/);
    const arms = Object.fromEntries(
      rowsOf(slice(markup, "<h3>Evaluation results</h3>", "<h3>")).map(([label, ...cells]) => [
        label,
        cells,
      ]),
    );
    expect(arms["Mean tokens (trials reporting)"]).toEqual(["n/a", "n/a"]);
  });

  it("counts forced and invalid trials apart from the matrix, and says when a case has no graded trial", () => {
    const input = forcedAndInvalidTriggerInput();
    const markup = page(input);
    const overview = slice(markup, '<h2 id="overview">', "<dl");
    const notices = [
      ...overview.matchAll(/<div class="(notice[^"]*)"><strong>(Warning|Note):<\/strong>/g),
    ].map((m) => [m[2], m[1]]);
    expect(notices).toEqual([
      ["Warning", "notice"],
      ["Note", "notice info"],
      ["Warning", "notice"],
      ["Note", "notice info"],
      ["Warning", "notice"],
    ]);
    expect(input.summary.caveats).toHaveLength(5);
    for (const caveat of input.summary.caveats) expect(textOf(overview)).toContain(caveat.message);

    const results = slice(markup, "<h3>Trigger results</h3>", "<h3>Invalid trials</h3>");
    expect(textOf(results)).toContain(
      "1 of 4 trials were graded. Forced trials (2) and invalid trials (1) are reported but never enter the matrix.",
    );
    expect(textOf(results)).toContain(
      "A trial counts as invoked only when the model's first tool call loaded the skill.",
    );
    expect(rowsOf(results)).toEqual([
      ["Metric", "Value", "Basis"],
      ["Precision", "0%", "TP / (TP + FP) = 0 / 1"],
      ["Recall", "n/a", "TP / (TP + FN) = 0 / 0"],
      ["Specificity", "0%", "TN / (TN + FP) = 0 / 1"],
      ["F1", "n/a", "2 TP / (2 TP + FP + FN) = 0 / 1"],
      ["", "Skill invoked", "Skill not invoked"],
      ["Should invoke", "TP 0", "FN 0"],
      ["Should not invoke", "FP 1", "TN 0"],
      [
        "Case",
        "Should invoke",
        "Invoked",
        "Not invoked",
        "Forced",
        "Invalid",
        "As expected",
        "Pattern",
      ],
      ["asks-for-report", "yes", "0", "0", "2", "0", "0/0", "no data"],
      ["unrelated", "no", "1", "0", "0", "1", "0/1", "always"],
    ]);
    expect(rowsOf(slice(markup, "<h3>Invalid trials</h3>", '<h2 id="cases">'))).toEqual([
      ["Case", "Arm", "Trial", "Run status", "Why"],
      ["unrelated", "With skill", "1", "timed_out", "the run ended as timed_out"],
    ]);

    const positive = caseSection(markup, "asks-for-report");
    for (const trial of [1, 2]) {
      expect(headline(card(positive, "with_skill", trial))).toBe(
        `With skill, trial ${trial} forced`,
      );
      expect(pillOf(card(positive, "with_skill", trial))).toEqual(["pill warn", "forced"]);
      expect(Object.fromEntries(factsOf(card(positive, "with_skill", trial)))).toMatchObject({
        "Valid for scoring": "yes",
        Result: "forced: the skill was injected, so this is not a trigger measurement",
      });
    }
    const negative = caseSection(markup, "unrelated");
    expect(headline(card(negative, "with_skill", 1))).toBe("With skill, trial 1 invalid");
    expect(pillOf(card(negative, "with_skill", 1))).toEqual(["pill warn", "invalid"]);
    expect(Object.fromEntries(factsOf(card(negative, "with_skill", 1)))).toMatchObject({
      "Run status": "timed_out",
      "Valid for scoring": "no: the run ended as timed_out",
      Result: "not scored: the trial is invalid",
    });
    expect(headline(card(negative, "with_skill", 2))).toBe("With skill, trial 2 FP");
    expect(pillOf(card(negative, "with_skill", 2))).toEqual(["pill bad", "FP"]);
    expect(Object.fromEntries(factsOf(card(negative, "with_skill", 2)))).toMatchObject({
      Result: "FP: the skill was not expected but was invoked",
    });
  });
});

describe("transcripts", () => {
  const MAX = MAX_EMBEDDED_TRANSCRIPT_CHARS;
  const clean = () => evalInput(undefined, { clean: true });
  const plainText = (length: number): TranscriptText => ({
    text: "a".repeat(length),
    truncated: false,
  });

  it("explains a missing transcript, whether the entry is null or absent", () => {
    const input = clean();
    const transcripts = new Map(input.transcripts);
    transcripts.set(runIdOf(input, "with_skill", 1), null);
    transcripts.delete(runIdOf(input, "without_skill", 1));
    const states = transcriptStates(page({ ...input, transcripts }));
    expect(states.slice(0, 3)).toEqual(["none", "none", "embedded"]);
  });

  it("says when a transcript was cut, and only for that trial", () => {
    const input = withTranscripts(clean(), [{ text: "partial", truncated: true }]);
    const markup = page(input);
    expect(
      count(markup, "Cut here for size; transcript.md in the trial folder has the rest."),
    ).toBe(1);
    const first = card(caseSection(markup, "stock-report"), "with_skill", 1);
    expect(first).toContain("Cut here for size");
  });

  it("embeds transcripts until the budget is spent, then points to transcript.md", () => {
    const input = withTranscripts(
      clean(),
      PAGE_ORDER.map(() => plainText(Math.floor(MAX / 3) - 100)),
    );
    const markup = page(input);
    expect(transcriptStates(markup)).toEqual([
      "embedded",
      "embedded",
      "embedded",
      "over budget",
      "over budget",
      "over budget",
    ]);
    expect(textOf(markup)).toContain(
      "The transcript is not embedded because this report reached its size limit. Open transcript.md in the trial folder.",
    );
  });

  it("embeds a transcript that exactly fills the budget and refuses one more character", () => {
    const overhead = "<pre></pre>".length;
    const first = (length: number) =>
      transcriptStates(page(withTranscripts(clean(), [plainText(length)])))[0];
    expect(first(MAX - overhead)).toBe("embedded");
    expect(first(MAX - overhead + 1)).toBe("over budget");
  });

  it("does not spend budget on a transcript it left out", () => {
    const input = withTranscripts(clean(), [
      plainText(MAX + 1),
      plainText(Math.floor(MAX / 2) - 100),
      plainText(Math.floor(MAX / 2) - 100),
    ]);
    expect(transcriptStates(page(input)).slice(0, 3)).toEqual([
      "over budget",
      "embedded",
      "embedded",
    ]);
  });

  it("counts a transcript as it appears in the page, so escaping uses up the budget", () => {
    // Each apostrophe becomes &#39; (five characters), so these are about 40% of the budget each.
    const quotes: TranscriptText = {
      text: "'".repeat(Math.floor((MAX * 0.4) / 5)),
      truncated: false,
    };
    const input = withTranscripts(
      clean(),
      PAGE_ORDER.map(() => quotes),
    );
    const markup = page(input);
    expect(transcriptStates(markup)).toEqual([
      "embedded",
      "embedded",
      "over budget",
      "over budget",
      "over budget",
      "over budget",
    ]);
    const embedded = [
      ...markup.matchAll(/<details><summary>Tool and activity trace<\/summary>(<pre>.*?<\/pre>)/gs),
    ];
    const total = embedded.reduce((sum, match) => sum + (match[1] ?? "").length, 0);
    expect(embedded).toHaveLength(2);
    expect(total).toBeLessThanOrEqual(MAX);
  });
});

describe("the page is a pure function of its input", () => {
  it("renders the same page twice and leaves its input alone", () => {
    for (const [, make] of KINDS) {
      const input = make(hostile);
      const before = structuredClone(input);
      const first = page(input);
      expect(page(input)).toBe(first);
      expect(input).toEqual(before);
    }
  });
});

describe("a review page", () => {
  const input = evalInput();
  const review = reviewDataFor(input).review;
  const markup = page(input, input.summary, review);
  const stock = caseSection(markup, "stock-report");
  const section = (id: string) => slice(markup, `<h2 id="${id}">`, "<h2");

  it("links the sections it adds from the navigation, in page order", () => {
    const nav = slice(markup, "<nav>", "</nav>");
    expect([...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])).toEqual([
      "questions",
      "results",
      "versions",
      "analysis",
      "cases",
      "review",
      "about",
    ]);
    const order = ["versions", "analysis", "cases", "about"].map((id) =>
      markup.indexOf(`<h2 id="${id}">`),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(markup.indexOf('<section id="review"')).toBeLessThan(markup.indexOf('<h2 id="about">'));
    expect(markup.indexOf('<section id="review"')).toBeGreaterThan(
      markup.indexOf('<h2 id="cases">'),
    );
  });

  it("leaves out the version and analysis sections when there is nothing to show", () => {
    const plainPage = page(input);
    expect(plainPage).not.toContain('<h2 id="versions">');
    expect(plainPage).not.toContain('<h2 id="analysis">');
    expect(plainPage).toContain('<section id="review"');
  });

  it("shows how the description and the files changed from the earlier version", () => {
    const versions = section("versions");
    expect(textOf(versions)).toContain(
      "The previous-version arm ran demo-skill-old from snapshot snap-1; the new-version arm ran demo-skill.",
    );
    expect(rowsOf(versions)).toEqual([
      ["Before", "After"],
      ["Summarizes stock.", "Summarizes stock levels."],
    ]);
    expect(textOf(versions)).toContain("1 file changed: 1 modified; 2 unchanged.");
    expect(versions).toContain("<pre>  M SKILL.md  +1 -1</pre>");
    expect(versions).toContain('<span class="file">--- a/SKILL.md</span>');
    expect(versions).toContain('<span class="hunk">@@ -1,2 +1,2 @@</span>');
    expect(versions).toContain('<span class="del">-Old step.</span>');
    expect(versions).toContain('<span class="add">+New step.</span>');
    expect(versions).toContain("\n # Stock report\n");
    expect(versions).not.toContain("more line");
  });

  it("says when the description is unchanged, and how to see a difference it cut", () => {
    const { versions: original } = review;
    const [change] = original?.diff.changes ?? [];
    if (!original || change?.content.kind !== "text") {
      throw new Error("The fixture has no text change");
    }
    const ops = Array.from({ length: 700 }, (_, index) => ({
      kind: "add" as const,
      text: `line ${index + 1}`,
      b: index + 1,
    }));
    const long: ReviewData = {
      ...review,
      versions: {
        before: { ...original.before, description: "Same." },
        after: { ...original.after, description: "Same." },
        diff: {
          ...original.diff,
          changes: [
            {
              ...change,
              content: {
                ...change.content,
                hunks: [{ aStart: 0, aLen: 0, bStart: 1, bLen: 700, ops }],
              },
            },
          ],
        },
      },
    };
    const versions = slice(page(input, input.summary, long), '<h2 id="versions">', "<h2");
    expect(versions).toContain("<p>The description is unchanged.</p><pre>Same.</pre>");
    expect(versions).toContain('<span class="add">+line 597</span>');
    expect(versions).not.toContain("+line 598<");
    expect(textOf(versions)).toContain(
      "103 more lines not shown. In this folder, skillforge diff baseline.snapshot/demo-skill-old candidate.snapshot/demo-skill prints the whole difference.",
    );
  });

  it("explains why each case fell short, what that means and what to test next", () => {
    const failing = evalInput(undefined, { skillFails: true });
    const failingReview = reviewDataFor(failing).review;
    const failingPage = page(failing, failing.summary, failingReview);
    const analysis = slice(failingPage, '<h2 id="analysis">', "<h2");
    const finding = failingReview.analysis?.findings[0];
    if (!finding) throw new Error("The failing fixture has no finding");
    expect(textOf(analysis)).toContain(
      "1 of 1 case with a with-skill trial fell short; 0 passed every check in every scored trial.",
    );
    const [header, row] = rowsOf(analysis);
    expect(header).toEqual(["Cause", "Cases", "What it means", "What to test next"]);
    expect(row?.slice(0, 2)).toEqual([finding.cause, "stock-report"]);
    expect(analysis).toContain('<a href="#case-1"><code>stock-report</code></a>');
    expect(textOf(analysis)).toContain("Next steps");
    expect(textOf(analysis)).toContain("Files SKILL.md mentions that the skill does not have");
    expect(analysis).toContain(
      "<li><code>SKILL.md:7</code>: SKILL.md links to references/missing.md.</li>",
    );
    const notice = slice(
      caseSection(failingPage, "stock-report"),
      '<div class="notice">',
      "</div>",
    );
    expect(textOf(notice)).toContain(`Fell short: ${finding.cause}. ${finding.explanation}`);
    expect(failingPage).toContain('<section id="case-1">');
  });

  it("says when every case met its expectation", () => {
    const analysis = section("analysis");
    expect(textOf(analysis)).toContain(
      "All 1 case with a with-skill trial passed every check in every scored trial.",
    );
    expect(analysis).not.toContain("<table>");
    expect(stock).not.toContain("Fell short");
  });

  it("links each saved output and previews it: text, image, or why there is none", () => {
    const first = card(stock, "with_skill", 1);
    expect(first).toContain(
      '<a href="cases/stock-report/with_skill/trial-001/outputs/report.json"><code>report.json</code></a>',
    );
    expect(first).toContain("<summary>Preview of <code>report.json</code> (json)</summary>");
    expect(first).toContain("<pre>{ &quot;rows&quot;: 3 }</pre>");
    expect(textOf(first)).toContain("Only the first 64 KiB is shown.");
    expect(card(stock, "with_skill", 2)).toContain(
      `<img src="data:image/png;base64,${PIXEL_PNG_BASE64}" alt="report.json">`,
    );
    expect(textOf(card(stock, "with_skill", 3))).toContain(
      "No preview of report.json: the saved copy is missing.",
    );
    expect(card(stock, "without_skill", 1)).not.toContain("Preview of");
  });

  it("says whether a whole JSON file parses, and never links a file that was not saved", () => {
    const runId = runIdOf(input, "with_skill", 1);
    const previews = new Map(review.previews);
    const valid: OutputPreview = {
      kind: "text",
      format: "json",
      text: "{}",
      truncated: false,
      validJson: true,
    };
    const invalid: OutputPreview = { ...valid, text: "{", validJson: false };
    previews.set(runId, new Map([["report.json", valid]]));
    const validCard = card(
      caseSection(page(input, input.summary, { ...review, previews }), "stock-report"),
      "with_skill",
      1,
    );
    expect(textOf(validCard)).toContain("The file is valid JSON.");
    expect(textOf(validCard)).not.toContain("Only the first");
    previews.set(runId, new Map([["report.json", invalid]]));
    const invalidCard = card(
      caseSection(page(input, input.summary, { ...review, previews }), "stock-report"),
      "with_skill",
      1,
    );
    expect(textOf(invalidCard)).toContain("The file is not valid JSON.");

    const unsaved = evalInput();
    for (const trial of unsaved.trials) {
      for (const output of trial.run.outputs) output.saved = false;
    }
    const unsavedPage = page(unsaved, unsaved.summary, reviewDataFor(unsaved).review);
    expect(unsavedPage).not.toContain('href="cases/');
    expect(unsavedPage).not.toContain("Preview of");
  });

  it("stops embedding previews at its size limit and says so", () => {
    const big: OutputPreview = {
      kind: "text",
      format: "text",
      text: "x".repeat(Math.ceil(MAX_EMBEDDED_PREVIEW_CHARS * 0.6)),
      truncated: false,
      validJson: null,
    };
    const previews = new Map(
      [...review.previews.keys()].map((runId) => [runId, new Map([["report.json", big]])]),
    );
    const capped = caseSection(page(input, input.summary, { ...review, previews }), "stock-report");
    expect(card(capped, "with_skill", 1)).toContain("<summary>Preview of");
    expect(textOf(card(capped, "with_skill", 2))).toContain(
      "The preview of report.json is not embedded because this report reached its size limit",
    );
  });

  it("offers a review of each case and of the whole, filled from feedback.json", () => {
    const box = slice(
      stock,
      '<fieldset class="review" data-case-id="stock-report">',
      "</fieldset>",
    );
    expect(box).toContain('<label for="review-case-1-decision">Decision</label>');
    expect(box).toContain('<option value="good" selected>Good</option>');
    expect(box).toContain('<option value="unreviewed">Not reviewed yet</option>');
    expect(box).toContain(
      '<textarea id="review-case-1-comment" rows="3" maxlength="10000">\nKeep this.</textarea>',
    );
    const reviewSection = slice(markup, '<section id="review"', "</section>");
    expect(reviewSection).toContain(
      `data-benchmark-id="${input.summary.benchmarkId}" data-skill="demo-skill" data-snapshot-sha256="${input.summary.skill.snapshotSha256}"`,
    );
    const overall = slice(
      reviewSection,
      '<fieldset class="review" data-review="overall">',
      "</fieldset>",
    );
    expect(overall).toContain('<option value="needs-work" selected>Needs work</option>');
    expect(overall).toContain(">\nShorter summaries.</textarea>");
    expect(textOf(reviewSection)).toContain(
      "the controls are filled from feedback.json in this folder, exported 2026-11-16T09:30:00.000Z (every case reviewed).",
    );
    expect(reviewSection).toContain(
      '<button type="button" id="review-export">Download feedback.json</button>',
    );
    expect(reviewSection).toContain(
      '<input type="file" id="review-load" accept=".json,application/json">',
    );
    expect(reviewSection).toContain('<p id="review-status" class="muted" aria-live="polite"></p>');
    expect(textOf(reviewSection)).toContain("it is never read as approval");
  });

  it("starts every case as not reviewed when there is no feedback, keeping a comment's leading newline", () => {
    const fresh = page(input);
    expect(count(fresh, '<option value="unreviewed" selected>')).toBe(2);
    expect(fresh).not.toContain("the controls are filled from");
    if (!review.feedback) throw new Error("The fixture has no feedback");
    const leading: ReviewData = {
      ...review,
      feedback: { ...review.feedback, overall: { decision: "good", comment: "\nindented" } },
    };
    expect(page(input, input.summary, leading)).toContain(
      'maxlength="10000">\n\nindented</textarea>',
    );
  });

  it("lists what could not be loaded among the notes at the top", () => {
    const overview = slice(markup, '<h2 id="overview">', "<dl");
    expect(textOf(overview)).toContain("Note: feedback.json in this folder is not shown.");
  });
});
